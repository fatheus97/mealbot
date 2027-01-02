"""Billing API — the free trial, Stripe Checkout, Customer Portal, and the webhook sink.

Checkout/Portal are authenticated user actions that return a redirect URL. The
webhook is a public, signature-verified endpoint Stripe posts to (CSRF-exempt in
app.core.csrf) — it's the writer of the mirrored subscription state on the user,
so entitlement checks elsewhere stay a local read. Three endpoints write it too,
with what they have just read from Stripe: /trial, which starts one,
/checkout/confirm, for a new subscription the webhook has not yet brought, and
/trial and /checkout, when they refuse because Stripe knows a live subscription
the mirror does not.
"""

import logging
import time
from collections.abc import Awaitable
from typing import Any

import stripe
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.api.deps import get_current_user, require_verified_email
from app.core.config import settings
from app.core.errors import LocalizedHTTPException
from app.core.i18n import Locale, locale_from_accept_language
from app.core.rate_limit import limiter, user_id_key_func
from app.db import get_session
from app.models.billing_schemas import (
    BillingUrlResponse,
    CheckoutConfirmRequest,
    CheckoutRequest,
    WebhookAck,
)
from app.models.db_models import User
from app.services import (
    apple_service,
    google_play_service,
    revenue_service,
    stripe_service,
    trial_guard,
)
from app.services.owner_alert import alert_owner

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/billing", tags=["billing"])


def _require_billing_available() -> None:
    if not settings.billing_enabled or not stripe_service.billing_configured():
        raise LocalizedHTTPException(503, "billing_unavailable")


def _checkout_locale(request: Request) -> Locale:
    """The locale for Stripe's hosted Checkout and Portal pages.

    Read from Accept-Language, which ``authFetch`` sets to the SPA's chosen UI
    locale on every request. Only the SPA starts a checkout, so the account's
    language (``core/errors.resolve_locale``'s fallback) is not needed here.
    """
    return locale_from_accept_language(request.headers.get("accept-language"))


async def _lock_customer(session: AsyncSession, customer_id: str) -> User | None:
    """The customer's user, re-read under its row lock.

    FOR UPDATE: every writer of the mirror (the webhook, Gate B's refusal, the
    two endpoints below) takes it. Never hold it across a call to Stripe.
    """
    result = await session.execute(
        select(User)
        .where(col(User.stripe_customer_id) == customer_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalars().first()


def _refuse_covered(user: User) -> None:
    """A dialog left open from before the grant or the purchase: nothing to sell."""
    if user.is_comped:
        raise LocalizedHTTPException(403, "billing_free_access")
    if apple_service.is_live(user):
        logger.info("checkout_refused_apple_subscription user_id=%s", user.id)
        raise LocalizedHTTPException(409, "billing_apple_subscribed")
    if google_play_service.is_live(user):
        logger.info("checkout_refused_google_subscription user_id=%s", user.id)
        raise LocalizedHTTPException(409, "billing_google_subscribed")


async def _or_say_why[T](start: Awaitable[T], current_user: User, session: AsyncSession) -> T:
    """What both ways to a subscription answer when there is none to be had."""
    try:
        return await start
    except stripe_service.HouseholdCovered:
        # A paywall left open from before the other member subscribed, or before
        # they joined: nothing to sell them.
        logger.info("checkout_refused_household_covered user_id=%s", current_user.id)
        raise LocalizedHTTPException(403, "billing_household_covered") from None
    except stripe_service.CheckoutBlocked:
        # Not an outage: an admin locked the account out or made its access free,
        # or it was deleted, while this request waited on the billing lock.
        logger.warning("checkout_refused_account_changed user_id=%s", current_user.id)
        raise LocalizedHTTPException(502, "billing_checkout_failed") from None
    except stripe_service.AlreadySubscribed as exc:
        # They were offered a subscription they have, so the mirror is behind.
        # Catch it up: the app reads the profile next, and shows it and the Portal.
        user = await _lock_customer(session, str(current_user.stripe_customer_id))
        if user is not None and stripe_service.apply_listed(user, exc.listed, exc.read_at):
            session.add(user)
        await session.commit()
        logger.info("checkout_refused_already_subscribed user_id=%s", current_user.id)
        # The webhook that comes late is older than this read, and closes nothing.
        await stripe_service.close_unneeded_checkouts(session, current_user)
        raise LocalizedHTTPException(409, "billing_already_subscribed") from None
    except (stripe_service.TrialUsed, stripe_service.TooManyTrials):
        raise
    except Exception:
        logger.exception("Checkout creation failed for user %s", current_user.id)
        raise LocalizedHTTPException(502, "billing_checkout_failed") from None


@router.post("/trial", status_code=204)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def start_trial(
    request: Request,
    # The address is all that says this is a person, and the mail before the end
    # of the trial goes there.
    current_user: User = Depends(require_verified_email),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Start the free trial without a card. It ends by itself."""
    _require_billing_available()
    if not settings.trial_without_card:
        # A tab from before it was switched off; its reload offers Checkout.
        raise LocalizedHTTPException(403, "billing_trial_needs_card")
    _refuse_covered(current_user)
    try:
        customer_id, subscription = await _or_say_why(
            stripe_service.start_trial(current_user, session, _checkout_locale(request)),
            current_user,
            session,
        )
    except stripe_service.TrialUsed:
        raise LocalizedHTTPException(403, "billing_trial_used") from None
    except stripe_service.TooManyTrials:
        logger.error("trials_without_card_full user_id=%s", current_user.id)
        alert_owner(
            "trials-full",
            f"{settings.trials_without_card_per_day} free trials have started in a day, so no more do. "
            "Real people: raise TRIALS_WITHOUT_CARD_PER_DAY. A script: look at the new accounts first.",
        )
        raise LocalizedHTTPException(503, "billing_trials_full") from None
    user = await _lock_customer(session, customer_id)
    if user is not None and stripe_service.apply_subscription(user, subscription):
        session.add(user)
        logger.info("trial_started user_id=%s", user.id)
    await session.commit()
    if user is not None:
        await stripe_service.close_unneeded_checkouts(session, user)
    return Response(status_code=204)


@router.post("/checkout", response_model=BillingUrlResponse)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def create_checkout(
    request: Request,
    body: CheckoutRequest = CheckoutRequest(),
    # Gated on a confirmed address: nobody should be able to start paying us on
    # an inbox we can't reach — receipts, dunning and password reset all go
    # there, and an unreachable paying customer is a support problem that
    # starts with money already taken.
    current_user: User = Depends(require_verified_email),
    session: AsyncSession = Depends(get_session),
) -> BillingUrlResponse:
    """Start a subscription Checkout for the chosen plan."""
    _require_billing_available()
    _refuse_covered(current_user)
    # Reject an annual request when annual isn't configured — a client-side error
    # (400), distinct from a Stripe outage (502 below). Never silently fall back to
    # monthly and charge the wrong plan.
    if body.plan == "annual" and not stripe_service.annual_available():
        raise LocalizedHTTPException(400, "billing_annual_unavailable")
    url = await _or_say_why(
        stripe_service.create_checkout_session(
            current_user, session, body.plan, _checkout_locale(request)
        ),
        current_user,
        session,
    )
    return BillingUrlResponse(url=url)


@router.post("/portal", response_model=BillingUrlResponse)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def create_portal(
    request: Request,
    current_user: User = Depends(get_current_user),
) -> BillingUrlResponse:
    """Open the Stripe Customer Portal (update card, cancel, invoices)."""
    _require_billing_available()
    if not current_user.stripe_customer_id:
        raise LocalizedHTTPException(400, "billing_no_account")
    try:
        url = await stripe_service.create_portal_session(current_user, _checkout_locale(request))
    except Exception:
        logger.exception("Portal creation failed for user %s", current_user.id)
        raise LocalizedHTTPException(502, "billing_portal_failed") from None
    return BillingUrlResponse(url=url)


@router.post("/webhook", response_model=WebhookAck)
async def stripe_webhook(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> WebhookAck:
    """Sync mirrored subscription state from Stripe events.

    Events the Dashboard endpoint must send (any other is ACKed and ignored):
    ``customer.subscription.created`` / ``.updated`` / ``.deleted``,
    ``invoice.paid``, ``checkout.session.completed``, and ``refund.created`` /
    ``.updated`` / ``.failed``. Keep .env.example's copy of this list in step.

    Replays of the same event are safe (applying a subscription object is
    idempotent), and out-of-order delivery of *different* events is guarded by
    the monotonic ``event_created`` watermark in apply_subscription — Stripe does
    not guarantee delivery order.

    A subscription event that could mean a second subscription
    (``must_ask_stripe``) is settled by listing the customer's subscriptions. If
    that fails the answer is a 503, so Stripe delivers the event again.
    """
    payload = await request.body()
    sig_header = request.headers.get("stripe-signature", "")
    try:
        event = stripe_service.construct_event(payload, sig_header)
    except (ValueError, stripe.SignatureVerificationError):
        # Bad/absent signature — reject so a forged POST can't mutate state.
        raise HTTPException(status_code=400, detail="Invalid webhook signature.") from None
    except Exception:
        logger.exception("Webhook construction failed")
        raise HTTPException(status_code=400, detail="Invalid webhook.") from None

    # stripe>=15: Event/StripeObject no longer subclasses dict, so .get() and
    # dict(stripe_obj) raise at runtime (AttributeError / TypeError). to_dict()
    # returns a fully-native, recursively-converted dict — verified against
    # stripe 15.3.0 that nested data.object also becomes a plain dict — so read
    # everything off that. Preserves .get() default-when-absent semantics.
    event_dict = event.to_dict()
    event_type = str(event_dict.get("type", ""))
    created = event_dict.get("created")
    event_created = created if isinstance(created, int) else None

    if event_type.startswith("customer.subscription."):
        obj = event_dict["data"]["object"]
        customer_id = obj.get("customer")
        if customer_id:
            # Locked: Gate B's refusal writes this row too. Without the lock a
            # "trialing" event read before the refusal committed could write the
            # trial back over it.
            user = await _lock_customer(session, str(customer_id))
            listed: list[dict[str, Any]] | None = None
            read_at = 0
            if user is not None and stripe_service.must_ask_stripe(user, obj, event_created):
                await session.commit()  # release the row while Stripe answers
                read_at = int(time.time())
                try:
                    listed = await stripe_service.list_subscriptions(str(customer_id))
                except (stripe.StripeError, RuntimeError):
                    logger.exception("billing_sync_list_failed customer=%s", customer_id)
                    raise HTTPException(
                        status_code=503, detail="Subscriptions not read, retry later."
                    ) from None
                user = await _lock_customer(session, str(customer_id))
            live = obj.get("status") not in stripe_service.FINISHED_STATUSES
            if user is None and live:
                # A live subscription with no account behind it: the stop that
                # should have ended it was missed. Not cancelled from here (the
                # Stripe account may bill other things), so make it loud.
                logger.error(
                    "billing_sync_orphan_subscription customer=%s sub=%s status=%s event=%s",
                    customer_id, obj.get("id"), obj.get("status"), event_type,
                )
            if user is not None:
                if (
                    not user.is_active
                    and live
                    and not stripe_service.subscription_already_ending(obj)
                ):
                    logger.error(
                        "billing_sync_inactive_user_renewing user_id=%s sub=%s status=%s",
                        user.id, obj.get("id"), obj.get("status"),
                    )
                had_access = stripe_service.is_entitled(user)
                applied = (
                    stripe_service.apply_subscription(
                        user, dict(obj), event_created=event_created
                    )
                    if listed is None
                    else stripe_service.apply_listed(
                        user, listed, max(read_at, event_created or 0), dict(obj)
                    )
                )
                if applied:
                    session.add(user)
                    await session.commit()
                    logger.info(
                        "billing_sync user_id=%s status=%s event=%s",
                        user.id, user.subscription_status, event_type,
                    )
                    stripe_service.report_double_subscription(user)
                    if stripe_service.is_entitled(user) and not had_access:
                        await stripe_service.close_unneeded_checkouts(session, user)
                else:
                    # An older event than the last applied, or a refused trial.
                    logger.info(
                        "billing_sync_skip user_id=%s event=%s created=%s",
                        user.id, event_type, event_created,
                    )
    elif event_type == "invoice.paid":
        # Record actual revenue for VAT-threshold tracking (idempotent on the
        # invoice id, so replays are safe). Read off event_dict for the same
        # stripe>=15 reason as the subscription branch above: the raw
        # StripeObject is no longer a dict, so dict(invoice) / invoice.get()
        # raise — but to_dict() already gave us a fully-native, recursive dict.
        invoice = event_dict["data"]["object"]
        recorded = await revenue_service.record_sale_from_invoice(
            session, dict(invoice), event_created=event_created
        )
        if recorded:
            new_country = await revenue_service.new_country_outside_eu(session, invoice["id"])
            await session.commit()
            logger.info("sale_recorded invoice=%s", invoice.get("id"))
            if new_country is not None:
                alert_owner(
                    "sale-outside-eu",
                    f"Country: {new_country}. On the website nobody handles the tax there for you. "
                    "Look up its rules for foreign sellers before the next sale.",
                )
    elif event_type.startswith("refund."):
        # refund.created / .updated / .failed all carry the whole Refund, so one
        # path serves them: insert once (idempotent on the refund id), then mirror
        # the status, so a failed refund stops netting out of revenue.
        refund = dict(event_dict["data"]["object"])
        try:
            recorded = await revenue_service.record_refund(session, refund)
        except (stripe.StripeError, RuntimeError):
            # Tying a refund to its sale takes one Stripe read. ACKing without it
            # would lose the refund for good; a non-2xx makes Stripe redeliver.
            logger.exception("refund_record_failed refund=%s", refund.get("id"))
            raise HTTPException(
                status_code=503, detail="Refund not recorded, retry later."
            ) from None
        if recorded:
            await session.commit()
            logger.info(
                "refund_recorded refund=%s status=%s", refund.get("id"), refund.get("status")
            )
    elif event_type == "checkout.session.completed":
        # Trial-abuse guard, Gate B: capture the card fingerprint now that Checkout
        # has run and refuse (cancel, uncharged) a trial on a card another account
        # already used. trial_guard owns its own transaction and raises only when
        # the check did not finish, which a redelivery can complete.
        try:
            await trial_guard.capture_and_enforce(
                session, dict(event_dict["data"]["object"])
            )
        except trial_guard.TrialRefusalFailed:
            raise HTTPException(
                status_code=503, detail="Trial check not finished, retry later."
            ) from None

    return WebhookAck(received=True)


@router.post("/checkout/confirm", status_code=204)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def confirm_checkout(
    request: Request,
    body: CheckoutConfirmRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Run Gate B for the Checkout the browser has just come back from, and
    mirror its subscription.

    The success page can load before the webhooks have run, and until then a
    card that already had a trial reads as a trial in progress, and someone who
    has just paid reads as not subscribed, over a button that opens a second,
    full-price Checkout. Doing both here means the profile the SPA reads next
    is the final answer. The webhook still covers a browser that
    never comes back. Errors are English: the SPA ignores them and re-reads the
    profile either way.
    """
    _require_billing_available()
    try:
        checkout = await stripe_service.retrieve_checkout_session(body.session_id)
    except stripe.InvalidRequestError:
        raise HTTPException(status_code=404, detail="Checkout session not found.") from None
    except Exception:
        logger.exception("checkout_confirm_lookup_failed user_id=%s", current_user.id)
        raise HTTPException(status_code=502, detail="Could not reach Stripe.") from None
    # Read before Gate B: if that fails it rolls back, which expires current_user.
    customer_id = current_user.stripe_customer_id
    # Only the caller's own Checkout: the id comes from the URL, so it is untrusted.
    if not customer_id or checkout.get("customer") != customer_id:
        raise HTTPException(status_code=404, detail="Checkout session not found.")
    try:
        await trial_guard.capture_and_enforce(session, checkout)
    except trial_guard.TrialRefusalFailed:
        raise HTTPException(status_code=502, detail="Could not reach Stripe.") from None
    subscription_id = checkout.get("subscription")
    if isinstance(subscription_id, str):
        await _mirror_new_subscription(session, customer_id, subscription_id)
    return Response(status_code=204)


async def _mirror_new_subscription(
    session: AsyncSession, customer_id: str, subscription_id: str
) -> None:
    """Mirror a running subscription the webhook has not brought yet.

    Only a new one: once the webhook has written about this subscription, or
    another one is running, the mirror knows more than this read does.
    """
    try:
        # Read after Gate B, so a trial it refused arrives here as canceled.
        subscription = await stripe_service.retrieve_subscription(subscription_id)
    except Exception:
        logger.exception("checkout_confirm_subscription_failed customer=%s", customer_id)
        raise HTTPException(status_code=502, detail="Could not reach Stripe.") from None
    if subscription.get("status") not in stripe_service.ENTITLED_STATUSES:
        return
    # Re-read under the lock: the webhook may have run meanwhile.
    user = await _lock_customer(session, customer_id)
    if (
        user is not None
        and user.stripe_subscription_id != subscription_id
        and (
            user.subscription_status not in stripe_service.ENTITLED_STATUSES
            or stripe_service.trial_runs_out(user)
        )
        and stripe_service.apply_subscription(user, subscription)
    ):
        session.add(user)
        logger.info(
            "billing_sync user_id=%s status=%s event=checkout_confirm",
            user.id, user.subscription_status,
        )
        await session.commit()
        await stripe_service.close_unneeded_checkouts(session, user)
    await session.commit()
