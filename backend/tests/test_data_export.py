"""Self-service data export: GET /api/users/export.

Two things are being tested, and the second matters more than the first:

1. everything the user owns is in the file, and
2. things that are NOT theirs are not — another account's rows, credential
   hashes, and the internal moderation state attached to their feedback reports.

(2) is the one that can leak, and it is exactly what a "just dump the table
models" implementation gets wrong, so the negative assertions name the columns
rather than testing the shape in the abstract.
"""
import json
from datetime import UTC, date, datetime
from typing import Any

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import SQLModel

from app.core.email_normalize import normalize_email
from app.core.security import get_password_hash
from app.models.db_models import (
    FeedbackReport,
    MealEntry,
    MealPlan,
    PantryStaple,
    SaleRecord,
    SaleRefund,
    StockItem,
    User,
    WasteRecord,
)
from app.models.export_schemas import UserDataExport

ENDPOINT = "/api/users/export"


async def _seed(db_session: AsyncSession, user: User) -> None:
    uid = user.id
    hid = user.household_id
    assert uid is not None and hid is not None
    plan = MealPlan(
        household_id=hid,
        created_by_user_id=uid,
        days=2,
        meals_per_day=1,
        people_count=2,
        start_date=date(2026, 8, 1),
        request_json=json.dumps({"days": 2, "note": "my request"}),
        response_json=json.dumps({"plan": [{"name": "Goulash"}]}),
        confirmed_at=datetime.now(UTC),
    )
    db_session.add(plan)
    await db_session.flush()
    assert plan.id is not None
    db_session.add_all(
        [
            MealEntry(
                household_id=hid,
                meal_plan_id=plan.id,
                day_index=1,
                meal_index=1,
                name="Goulash",
                meal_type="lunch",
                meal_json=json.dumps({"ingredients": ["beef", "paprika"]}),
                is_favorite=True,
            ),
            StockItem(
                household_id=hid,
                name="carrot",
                quantity_grams=250.0,
                need_to_use=True,
                expiration_date=date(2026, 8, 10),
                date_kind="best_before",
                unit="ks",
                piece_grams=125.0,
                opened_on=date(2026, 8, 1),
                pack_grams=250,
            ),
            PantryStaple(household_id=hid, name="salt"),
            FeedbackReport(
                user_id=uid,
                kind="bug",
                message="the button is upside down",
                page="settings",
                triage_summary="INTERNAL: reporter seems confused",
                reviewed_by_admin_id=4242,
            ),
            SaleRecord(
                stripe_invoice_id=f"in_export_{uid}",
                user_id=uid,
                amount_cents=499,
                currency="eur",
                country="CZ",
                occurred_at=datetime.now(UTC),
            ),
            WasteRecord(
                user_id=uid,
                name="milk",
                quantity_grams=200.0,
                expiration_date=date(2026, 8, 3),
                date_kind="use_by",
                reason="thrown_out",
                source="fridge_delete",
                created_at=datetime(2026, 8, 6, tzinfo=UTC),
            ),
            SaleRefund(
                stripe_refund_id=f"re_export_{uid}",
                stripe_invoice_id=f"in_export_{uid}",
                amount_cents=200,
                currency="eur",
                status="succeeded",
                occurred_at=datetime(2026, 8, 5, tzinfo=UTC),
            ),
        ]
    )
    await db_session.flush()


async def _fetch(client: AsyncClient) -> tuple[Any, str]:
    resp = await client.get(ENDPOINT)
    assert resp.status_code == 200, resp.text
    return resp.json(), resp.text


def _leaves(node: object) -> list[object]:
    """Every scalar value in a parsed JSON document."""
    if isinstance(node, dict):
        return [leaf for value in node.values() for leaf in _leaves(value)]
    if isinstance(node, list):
        return [leaf for value in node for leaf in _leaves(value)]
    return [node]


class TestExportDelivery:
    async def test_is_served_as_a_download(
        self, client: AsyncClient, test_user: User
    ) -> None:
        resp = await client.get(ENDPOINT)
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("application/json")
        disposition = resp.headers["content-disposition"]
        assert disposition.startswith("attachment;")
        assert "mealbot-export-" in disposition and disposition.endswith('.json"')
        assert resp.headers["cache-control"] == "no-store"

    async def test_requires_authentication(self, unauthed_client: AsyncClient) -> None:
        assert (await unauthed_client.get(ENDPOINT)).status_code == 401


class TestExportContents:
    async def test_contains_everything_the_user_owns(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _seed(db_session, test_user)
        test_user.terms_version = "2026-12-01"
        test_user.stripe_customer_id = "cus_export"
        await db_session.commit()
        body, _ = await _fetch(client)

        assert body["profile"]["email"] == test_user.email
        assert body["account"]["registered_at"]
        assert body["account"]["terms_version"] == "2026-12-01"
        assert body["account"]["stripe_customer_id"] == "cus_export"
        assert len(body["plans"]) == 1
        plan = body["plans"][0]
        assert plan["days"] == 2
        assert plan["start_date"] == "2026-08-01"
        # Blobs are re-parsed, not handed back as escaped strings.
        assert plan["request"]["note"] == "my request"
        assert plan["response"]["plan"][0]["name"] == "Goulash"
        # Per-plan ticks went with B9; the household's are in shopping_ticks.
        assert "shopping_ticked" not in plan

        assert len(body["meals"]) == 1
        meal = body["meals"][0]
        assert meal["plan_id"] == plan["id"]
        assert meal["is_favorite"] is True
        assert meal["detail"]["ingredients"] == ["beef", "paprika"]

        assert body["fridge"] == [
            {
                "name": "carrot",
                "quantity_grams": 250.0,
                "need_to_use": True,
                "expiration_date": "2026-08-10",
                "date_kind": "best_before",
                "unit": "ks",
                "piece_grams": 125.0,
                "opened_on": "2026-08-01",
                "pack_grams": 250.0,
            }
        ]
        assert body["pantry_staples"] == ["salt"]
        assert body["feedback_reports"][0]["message"] == "the button is upside down"
        assert body["feedback_reports"][0]["ai_consent"] is False
        assert body["invoices"][0]["amount_cents"] == 499
        assert body["invoices"][0]["currency"] == "eur"
        # A refund has no user column; it is theirs through the invoice it refunds.
        assert body["refunds"] == [
            {
                "stripe_refund_id": f"re_export_{test_user.id}",
                "stripe_invoice_id": f"in_export_{test_user.id}",
                "amount_cents": 200,
                "currency": "eur",
                "status": "succeeded",
                "occurred_at": "2026-08-05T00:00:00Z",
            }
        ]

    async def test_contains_the_waste_records(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Write-only for the app, but the user's own declarations all the same.
        await _seed(db_session, test_user)
        body, _ = await _fetch(client)
        assert body["waste_records"] == [
            {
                "name": "milk",
                "quantity_grams": 200.0,
                "expiration_date": "2026-08-03",
                "date_kind": "use_by",
                "reason": "thrown_out",
                "source": "fridge_delete",
                "created_at": "2026-08-06T00:00:00Z",
            }
        ]

    async def test_contains_the_signup_attribution(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Stored with the account at signup and disclosed in the privacy policy
        # ("Which link brought you"), so it belongs in "a copy of your data".
        test_user.signup_utm_source = "meta"
        test_user.signup_utm_campaign = "mb-w49"
        test_user.signup_utm_content = "c-0012"
        test_user.signup_referrer = "https://example.com/post"
        db_session.add(test_user)
        await db_session.flush()
        body, _ = await _fetch(client)
        assert body["signup_attribution"] == {
            "utm_source": "meta",
            "utm_medium": None,
            "utm_campaign": "mb-w49",
            "utm_content": "c-0012",
            "referrer": "https://example.com/post",
        }

    async def test_signup_attribution_is_null_when_nothing_was_recorded(
        self, client: AsyncClient, test_user: User
    ) -> None:
        body, _ = await _fetch(client)
        assert body["signup_attribution"] is None

    async def test_names_what_it_leaves_out(
        self, client: AsyncClient, test_user: User
    ) -> None:
        # An export that silently omits a category reads as complete. The privacy
        # policy points at this payload for what "a copy of your data" means, so
        # the omissions have to be visible to the person holding the file.
        body, _ = await _fetch(client)
        assert body["excluded"], "the export must state what it does not contain"

    async def test_survives_an_unparsable_stored_blob(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Legacy/truncated rows exist. One bad blob must not fail the whole
        # export — the fallback keeps it as the raw string.
        uid = test_user.id
        assert uid is not None and test_user.household_id is not None
        db_session.add(
            MealPlan(
                household_id=test_user.household_id,
                created_by_user_id=uid,
                days=1,
                meals_per_day=1,
                people_count=1,
                request_json="{not json",
                response_json="{}",
            )
        )
        await db_session.flush()

        body, _ = await _fetch(client)
        assert body["plans"][0]["request"] == "{not json"


class TestExportLeaksNothing:
    async def test_omits_credential_material(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _seed(db_session, test_user)
        _, raw = await _fetch(client)
        for forbidden in ("hashed_password", "normalized_email", "token_version"):
            assert forbidden not in raw, forbidden
        assert test_user.hashed_password not in raw

    async def test_omits_internal_moderation_state(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The user's own words and attachment are theirs. The advisory LLM triage
        # notes and which admin reviewed them are state ABOUT the report.
        await _seed(db_session, test_user)
        data, raw = await _fetch(client)
        assert "INTERNAL: reporter seems confused" not in raw
        assert "triage_summary" not in raw
        assert "reviewed_by_admin_id" not in raw
        # Compare values, not text: "4242" also turns up inside a timestamp or
        # an id now and then, which made this test fail at random.
        assert not [leaf for leaf in _leaves(data) if leaf in (4242, "4242")]

    async def test_omits_other_users_rows(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        stranger = User(
            email="stranger@example.com",
            normalized_email=normalize_email("stranger@example.com"),
            hashed_password=get_password_hash("Whatever123"),
        )
        db_session.add(stranger)
        await db_session.flush()
        assert stranger.id is not None and stranger.household_id is not None
        db_session.add_all(
            [
                StockItem(
                    household_id=stranger.household_id, name="not-yours", quantity_grams=1.0
                ),
                PantryStaple(household_id=stranger.household_id, name="stranger-staple"),
                SaleRecord(
                    stripe_invoice_id="in_stranger",
                    user_id=stranger.id,
                    amount_cents=999,
                    currency="eur",
                    occurred_at=datetime.now(UTC),
                ),
                # Reached only through the stranger's invoice id, so this is the
                # row a sloppy refund SELECT (no invoice filter) would leak.
                SaleRefund(
                    stripe_refund_id="re_stranger",
                    stripe_invoice_id="in_stranger",
                    amount_cents=999,
                    currency="eur",
                    status="succeeded",
                    occurred_at=datetime.now(UTC),
                ),
            ]
        )
        await db_session.flush()

        _, raw = await _fetch(client)
        for forbidden in ("not-yours", "stranger-staple", "in_stranger", "re_stranger"):
            assert forbidden not in raw, forbidden


# Where each table linked to a user by foreign keys goes in the export: a section
# of the payload, or "excluded" when a line of the payload's own `excluded` list
# names it. Linked means an FK path to "user" or to "household": the kitchen
# tables reach a user only through the household, and a meal only through its
# plan. A new linked table fails the test below until it is placed here, so it
# cannot drop out of the export unnoticed. AdminAuditLog and TrialFingerprint
# hold user ids by value, not by FK, so this cannot see them; `excluded` names
# both.
_TABLE_COVERAGE = {
    "mealplan": "plans",
    # A plan's health data, inside its request (the requester's rows only).
    "planhealth": "plans",
    "mealentry": "meals",
    "stockitem": "fridge",
    "pantrystaple": "pantry_staples",
    "wasterecord": "waste_records",
    "feedbackreport": "feedback_reports",
    "salerecord": "invoices",
    "appletransaction": "apple_transactions",
    "googleorder": "google_orders",
    "healthconsentevent": "health_consent_history",
    "dietaryprofile": "dietary_profile",
    "householdperson": "household_people",
    "persondiet": "household_people",
    "authsession": "excluded",
    "passwordresettoken": "excluded",
    "emailverificationtoken": "excluded",
    "invitetoken": "excluded",
    "householdinvite": "excluded",
    "machinegeneration": "excluded",
    "llmusage": "excluded",
    "machinecorrection": "excluded",
    "emailcampaignsend": "excluded",
}


def test_every_table_linked_to_a_user_is_exported_or_excluded() -> None:
    tables = SQLModel.metadata.tables.values()
    roots = {"user", "household"}
    linked: set[str] = set()
    frontier = set(roots)
    while frontier:
        frontier = {
            table.name
            for table in tables
            if table.name not in linked | roots
            and any(fk.column.table.name in frontier for fk in table.foreign_keys)
        }
        linked |= frontier
    assert linked == set(_TABLE_COVERAGE)
    sections = set(UserDataExport.model_fields)
    for table, where in _TABLE_COVERAGE.items():
        assert where == "excluded" or where in sections, (table, where)
