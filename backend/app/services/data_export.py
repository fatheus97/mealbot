"""Assemble a user's self-service data export.

One SELECT per section and no joins — each table is fetched flat and the export nests
nothing, so `meals` carries `plan_id` and the reader can reassemble. A join would
duplicate every plan blob once per meal, and plan blobs are the biggest thing
here by an order of magnitude.

Separate from the API layer so the shape is testable without HTTP, and so
`api/user.py` does not grow a query per section.
"""
import json
import logging
from datetime import UTC, datetime

from pydantic import JsonValue
from sqlalchemy import and_, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.models.db_models import (
    AppleTransaction,
    DietaryProfile,
    FeedbackReport,
    GoogleOrder,
    HealthConsentEvent,
    MealEntry,
    MealPlan,
    PantryStaple,
    PlanHealth,
    SaleRecord,
    SaleRefund,
    StockItem,
    User,
    WasteRecord,
)
from app.models.export_schemas import (
    ExportedAccount,
    ExportedApplePurchase,
    ExportedAppleTransaction,
    ExportedConsentEvent,
    ExportedFeedback,
    ExportedFridgeItem,
    ExportedGoogleOrder,
    ExportedGooglePurchase,
    ExportedInvoice,
    ExportedMeal,
    ExportedPerson,
    ExportedPlan,
    ExportedRefund,
    ExportedShoppingTick,
    ExportedSignupAttribution,
    ExportedWasteRecord,
    UserDataExport,
)
from app.models.feedback_schemas import parse_context
from app.models.user_schemas import UserRead
from app.services.health_consent import merged_request_json, plan_health_rows, profile_read
from app.services.kitchen import Kitchen, household_members, unheld_draft
from app.services.people import diet_read, people_with_own_diets
from app.services.shopping import live_ticks, shared_shopping_list, stored_ticks, ticks_by_line

logger = logging.getLogger(__name__)

#: Named in the payload itself (``UserDataExport.excluded``) so the person
#: holding the file can see what is not in it. Keep this list HONEST — if a
#: section is added above, delete its line here.
_EXCLUDED = [
    "Password (stored only as a bcrypt hash, which cannot be exported, by design).",
    "Login sessions and reset, verification and invite tokens (stored only as "
    "SHA-256 hashes).",
    "Model-performance telemetry: copies of what was sent to the AI (without "
    "your diets, allergies or ingredients to avoid) and what it returned, which "
    "generated fields you edited, and the token/cost accounting for your "
    "generations. Ask us if you want it.",
    "Advisory AI triage notes on your feedback reports, and which admin "
    "reviewed them: internal moderation state about the report, not your data.",
    "Records of the service emails we sent you, such as policy-change notices "
    "(which notice, and when). Ask us if you want them.",
    "The admin action log entries about your account (which admin changed what, "
    "and when), kept for accountability. Ask us if you want them.",
    "A one-way fingerprint of the address or card used for a free trial, kept so "
    "the same one cannot start a second trial. It cannot be turned back into either.",
    "Other household members' diets, allergies and ingredients to avoid on "
    "plans you share, what they typed into plans they made, and their drafts: "
    "they are theirs to export. A plan you repeat is yours, with the preferences "
    "it carried.",
    "Open household invites: the address invited and a hash of the code. Every "
    "member can see them in Settings, and they are deleted once they expire.",
    "What other household members saved about the diets and allergies of the "
    "people you cook for: it is theirs to export.",
    "Which other household member's access covers you, and the members' email "
    "addresses: you can see them in Settings.",
    "The plans, meals, fridge and staples of a household you have left: they stay "
    "with its members, and your diets and allergies were removed from them. Ask us "
    "if you want what you typed into those plans.",
]


#: Named in the payload when someone else is in the household, so the person
#: holding the file can tell these sections are not theirs alone.
_SHARED_KITCHEN = (
    "You share a household: the plans, meals, fridge, staples and shopping ticks here "
    "belong to all its members, and any of them can change them."
)


def _loads(raw: str | None) -> JsonValue:
    """Parse a stored JSON blob for readability, keeping the raw string if it
    will not parse. A legacy or truncated row must not fail the whole export."""
    if raw is None:
        return None
    try:
        parsed: JsonValue = json.loads(raw)
    except (json.JSONDecodeError, ValueError):
        logger.warning("data_export_unparsable_blob len=%s", len(raw))
        return raw
    return parsed


async def build_export(session: AsyncSession, user: User, profile: UserRead) -> UserDataExport:
    """Collect everything this user owns into one serialisable payload.

    ``profile`` is passed in rather than derived here so the export shows exactly
    the same profile shape the API returns elsewhere (``_to_read`` applies the
    day-layout sanitisation), with no second mapping to drift.
    """
    user_id = user.id
    if user_id is None:  # pragma: no cover — a persisted user always has one
        raise ValueError("user is not persisted")
    kitchen = Kitchen.of(user)

    # The plans of the household this person is in now, and their meals; not a
    # kitchen they have left, or its later edits. Another member's draft only if
    # it holds their health data, also when this person un-confirmed it and the
    # app shows it to them: the privacy policy leaves the rest to its maker.
    # Once the maker has left or is deleted, it is this person's alone.
    # A plan's request shows its health data as the planhealth rows this person
    # entered or is the subject of (Art. 15(4)), and on a plan someone else made
    # nothing else of it (merged_request_json). The fridge and staples are the
    # household's, the same for every member.
    theirs = select(col(PlanHealth.meal_plan_id)).where(
        or_(
            col(PlanHealth.entered_by_user_id) == user_id,
            col(PlanHealth.subject_user_id) == user_id,
        ),
        # An empty row only says who eats (health_consent._eater_profiles): it
        # is no health data, so it does not open someone else's draft.
        or_(
            col(PlanHealth.diet_types) != [],
            col(PlanHealth.allergens) != [],
            col(PlanHealth.avoid_ingredients) != [],
        ),
    )
    whole = or_(
        col(MealPlan.confirmed_at).is_not(None),
        col(MealPlan.created_by_user_id) == user_id,
        and_(col(MealPlan.unconfirmed_by_user_id) == user_id, unheld_draft(user_id)),
    )
    plan_rows = (
        await session.execute(
            select(MealPlan, whole)
            .where(
                col(MealPlan.household_id) == kitchen.household_id,
                or_(whole, col(MealPlan.id).in_(theirs)),
            )
            .order_by(col(MealPlan.created_at))
        )
    ).all()
    plans = [p for p, _ in plan_rows]
    health = await plan_health_rows(session, [p.id for p in plans if p.id is not None])
    meals = (
        await session.execute(
            select(MealEntry)
            .where(col(MealEntry.meal_plan_id).in_([p.id for p in plans]))
            .order_by(col(MealEntry.meal_plan_id), col(MealEntry.day_index), col(MealEntry.meal_index))
        )
    ).scalars().all()
    fridge = (
        await session.execute(
            select(StockItem)
            .where(col(StockItem.household_id) == kitchen.household_id)
            .order_by(col(StockItem.name))
        )
    ).scalars().all()
    staples = (
        await session.execute(
            select(PantryStaple)
            .where(col(PantryStaple.household_id) == kitchen.household_id)
            .order_by(col(PantryStaple.name))
        )
    ).scalars().all()
    reports = (
        await session.execute(
            select(FeedbackReport)
            .where(col(FeedbackReport.user_id) == user_id)
            .order_by(col(FeedbackReport.created_at))
        )
    ).scalars().all()
    # SaleRecord.user_id is SET NULL on delete, so a row here is only ever the
    # live user's. Reads from OUR ledger, not from Stripe: no external call, so
    # the export cannot be broken by a payment-provider outage.
    sales = (
        await session.execute(
            select(SaleRecord)
            .where(col(SaleRecord.user_id) == user_id)
            .order_by(col(SaleRecord.occurred_at))
        )
    ).scalars().all()
    # A refund has no user column: it is this user's through its sale, so it is
    # selected by the invoice ids just read, never by anything else.
    refunds = (
        await session.execute(
            select(SaleRefund)
            .where(col(SaleRefund.stripe_invoice_id).in_([s.stripe_invoice_id for s in sales]))
            .order_by(col(SaleRefund.occurred_at))
        )
    ).scalars().all()
    apple_transactions = (
        await session.execute(
            select(AppleTransaction)
            .where(col(AppleTransaction.user_id) == user_id)
            .order_by(col(AppleTransaction.purchased_at))
        )
    ).scalars().all()
    google_orders = (
        await session.execute(
            select(GoogleOrder)
            .where(col(GoogleOrder.user_id) == user_id)
            .order_by(col(GoogleOrder.charged_at))
        )
    ).scalars().all()
    waste = (
        await session.execute(
            select(WasteRecord)
            .where(col(WasteRecord.user_id) == user_id)
            .order_by(col(WasteRecord.created_at), col(WasteRecord.id))
        )
    ).scalars().all()
    consent_events = (
        await session.execute(
            select(HealthConsentEvent)
            .where(col(HealthConsentEvent.user_id) == user_id)
            .order_by(col(HealthConsentEvent.created_at), col(HealthConsentEvent.id))
        )
    ).scalars().all()

    shopping = await shared_shopping_list(
        session, kitchen.household_id, users_today(user_date_var.get())
    )
    ticks = live_ticks(shopping, await stored_ticks(session, kitchen.household_id))

    return UserDataExport(
        exported_at=datetime.now(UTC),
        profile=profile,
        account=ExportedAccount(
            registered_at=user.created_at,
            terms_version=user.terms_version,
            terms_accepted_at=user.terms_accepted_at,
            stripe_customer_id=user.stripe_customer_id,
            stripe_subscription_id=user.stripe_subscription_id,
        ),
        plans=[
            ExportedPlan(
                id=p.id,  # type: ignore[arg-type]  # persisted row
                kind=p.kind,
                created_at=p.created_at,
                start_date=p.start_date,
                days=p.days,
                meals_per_day=p.meals_per_day,
                people_count=p.people_count,
                confirmed_at=p.confirmed_at,
                finished_at=p.finished_at,
                request=_loads(
                    merged_request_json(p, health.get(p.id or 0, []), shown_to=user_id)
                ),
                # Another member's draft is theirs to export (see above).
                response=_loads(p.response_json) if shown else None,
            )
            for p, shown in plan_rows
        ],
        meals=[
            ExportedMeal(
                id=m.id,  # type: ignore[arg-type]  # persisted row
                plan_id=m.meal_plan_id,
                day_index=m.day_index,
                meal_index=m.meal_index,
                name=m.name,
                meal_type=m.meal_type,
                created_at=m.created_at,
                cooked_at=m.cooked_at,
                is_favorite=m.is_favorite,
                rest_portions=m.rest_portions,
                rest_until=m.rest_until,
                detail=_loads(m.meal_json),
            )
            for m in meals
        ],
        fridge=[
            ExportedFridgeItem(
                name=f.name,
                quantity_grams=f.quantity_grams,
                need_to_use=f.need_to_use,
                expiration_date=f.expiration_date,
                date_kind=f.date_kind,
                unit=f.unit,
                piece_grams=f.piece_grams,
                opened_on=f.opened_on,
                pack_grams=f.pack_grams,
            )
            for f in fridge
        ],
        pantry_staples=[s.name for s in staples],
        # The live ticks of the list as it stands, not the stored ones: a
        # stored tick can be left from a line the reader cannot see (a
        # partner's plan since deleted, a time before they joined).
        shopping_ticks=[
            ExportedShoppingTick(name=name, quantity_grams=tick.missing_grams)
            for name, tick in sorted(ticks_by_line(shopping, ticks).items())
        ],
        feedback_reports=[
            ExportedFeedback(
                kind=r.kind,
                message=r.message,
                page=r.page,
                status=r.status,
                created_at=r.created_at,
                screenshot_base64=r.screenshot_base64,
                screenshot_content_type=r.screenshot_content_type,
                context=parse_context(r.context_json),
                ai_consent=r.ai_consent,
            )
            for r in reports
        ],
        invoices=[
            ExportedInvoice(
                stripe_invoice_id=s.stripe_invoice_id,
                amount_cents=s.amount_cents,
                currency=s.currency,
                country=s.country,
                is_business=s.is_business,
                occurred_at=s.occurred_at,
            )
            for s in sales
        ],
        refunds=[
            ExportedRefund(
                stripe_refund_id=r.stripe_refund_id,
                stripe_invoice_id=r.stripe_invoice_id,
                amount_cents=r.amount_cents,
                currency=r.currency,
                status=r.status,
                occurred_at=r.occurred_at,
            )
            for r in refunds
        ],
        apple_purchase=ExportedApplePurchase(
            account_token=user.apple_app_account_token,
            original_transaction_id=user.apple_original_transaction_id,
            product_id=user.apple_product_id,
            environment=user.apple_environment,
            status=user.apple_status,
            expires_at=user.apple_expires_at,
            auto_renew=user.apple_auto_renew,
            reported_at=(
                None
                if user.apple_signed_ms is None
                else datetime.fromtimestamp(user.apple_signed_ms / 1000, UTC)
            ),
        ),
        apple_transactions=[
            ExportedAppleTransaction(
                transaction_id=a.transaction_id,
                product_id=a.product_id,
                purchased_at=a.purchased_at,
                price_milliunits=a.price_milliunits,
                currency=a.currency,
                storefront=a.storefront,
                revoked_at=a.revoked_at,
                signed_confirmation=a.signed_payload,
            )
            for a in apple_transactions
        ],
        google_purchase=ExportedGooglePurchase(
            account_token=user.google_account_token,
            purchase_token=user.google_purchase_token,
            base_plan_id=user.google_base_plan_id,
            test_purchase=user.google_is_test,
            status=user.google_status,
            expires_at=user.google_expires_at,
            auto_renew=user.google_auto_renew,
            reported_at=(
                None
                if user.google_asked_ms is None
                else datetime.fromtimestamp(user.google_asked_ms / 1000, UTC)
            ),
        ),
        google_orders=[
            ExportedGoogleOrder(
                order_id=g.order_id,
                purchase_token=g.purchase_token,
                account_token=g.account_token,
                product_id=g.product_id,
                base_plan_id=g.base_plan_id,
                offer_id=g.offer_id,
                test_purchase=g.is_test,
                charged_at=g.charged_at,
                paid_until=g.paid_until,
                total_milliunits=g.total_milliunits,
                tax_milliunits=g.tax_milliunits,
                currency=g.currency,
                country=g.country,
                state=g.state,
                refunded_milliunits=g.refunded_milliunits,
                refunded_at=g.refunded_at,
            )
            for g in google_orders
        ],
        health_consent_history=[
            ExportedConsentEvent(granted=e.granted, version=e.version, created_at=e.created_at)
            for e in consent_events
        ],
        signup_attribution=(
            ExportedSignupAttribution(
                utm_source=user.signup_utm_source,
                utm_medium=user.signup_utm_medium,
                utm_campaign=user.signup_utm_campaign,
                utm_content=user.signup_utm_content,
                referrer=user.signup_referrer,
            )
            if any((
                user.signup_utm_source,
                user.signup_utm_medium,
                user.signup_utm_campaign,
                user.signup_utm_content,
                user.signup_referrer,
            ))
            else None
        ),
        waste_records=[
            ExportedWasteRecord(
                name=w.name,
                quantity_grams=w.quantity_grams,
                expiration_date=w.expiration_date,
                date_kind=w.date_kind,
                reason=w.reason,
                source=w.source,
                created_at=w.created_at,
            )
            for w in waste
        ],
        shared_kitchen=(
            _SHARED_KITCHEN if len(await household_members(session, kitchen)) > 1 else None
        ),
        dietary_profile=profile_read(await session.get(DietaryProfile, user_id)),
        household_people=[
            ExportedPerson(
                name=person.name,
                born=person.born,
                created_at=person.created_at,
                diet=diet_read(diet) if diet is not None else None,
            )
            for person, diet in await people_with_own_diets(session, kitchen)
        ],
        excluded=list(_EXCLUDED),
    )
