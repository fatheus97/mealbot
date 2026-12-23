"""Tests for the activation funnel: GET /api/admin/stats/funnel and the UTM
capture that feeds it.

The funnel derives every post-signup milestone from existing tables, so the
tests build the real artifacts (generations, confirmed plans, cooked entries,
sale records) and assert the aggregation — not a mock.
"""
from datetime import UTC, datetime
from unittest.mock import patch

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.config import settings
from app.core.email_normalize import normalize_email
from app.core.security import get_password_hash
from app.models.db_models import (
    MachineGeneration,
    MealEntry,
    MealPlan,
    SaleRecord,
    User,
)
from tests.conftest import TEST_PASSWORD


async def _make_admin(db_session: AsyncSession, test_user: User) -> int:
    test_user.is_admin = True
    db_session.add(test_user)
    await db_session.flush()
    assert test_user.id is not None
    return test_user.id


async def _user(
    db_session: AsyncSession,
    email: str,
    *,
    utm_source: str | None = None,
    is_demo: bool = False,
    is_admin: bool = False,
    is_comped: bool = False,
    verified: bool = False,
    subscription_id: str | None = None,
) -> int:
    u = User(
        email=email,
        normalized_email=normalize_email(email),
        hashed_password=get_password_hash("Password123"),
        signup_utm_source=utm_source,
        is_demo=is_demo,
        is_admin=is_admin,
        is_comped=is_comped,
        email_verified_at=datetime.now(UTC) if verified else None,
        stripe_subscription_id=subscription_id,
    )
    db_session.add(u)
    await db_session.flush()
    assert u.id is not None
    return u.id


def _gen(uid: int, surface: str = "meal_plan") -> MachineGeneration:
    return MachineGeneration(user_id=uid, surface=surface, output_json="{}")


async def _plan(db_session: AsyncSession, uid: int, *, confirmed: bool) -> MealPlan:
    """A plan in the user's household, created by them: the funnel counts a
    plan's person through ``created_by_user_id``."""
    user = await db_session.get(User, uid)
    assert user is not None
    assert user.household_id is not None
    return MealPlan(
        household_id=user.household_id,
        created_by_user_id=uid,
        days=1,
        meals_per_day=1,
        people_count=1,
        request_json="{}",
        response_json="{}",
        confirmed_at=datetime.now(UTC) if confirmed else None,
    )


def _cooked_entry(plan: MealPlan) -> MealEntry:
    assert plan.id is not None
    return MealEntry(
        household_id=plan.household_id,
        meal_plan_id=plan.id,
        day_index=0,
        meal_index=0,
        name="Soup",
        meal_type="hot_dinner",
        meal_json="{}",
        cooked_at=datetime.now(UTC),
    )


def _sale(uid: int, invoice: str) -> SaleRecord:
    return SaleRecord(
        stripe_invoice_id=invoice,
        stripe_customer_id=f"cus_{uid}",
        user_id=uid,
        amount_cents=1000,
        currency="eur",
    )


class TestFunnelGate:
    async def test_non_admin_gets_403(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        assert resp.status_code == 403


class TestFunnelAggregation:
    async def test_overall_stages_and_by_source(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        # test_user is only the admin making the request — admins are excluded
        # from the funnel, so a separate regular user D provides the "direct"
        # (no-UTM) row.
        await _make_admin(db_session, test_user)

        # A — google, full funnel: generated → confirmed → cooked → paid.
        a = await _user(db_session, "a@x.com", utm_source="google")
        a_plan = await _plan(db_session, a, confirmed=True)
        db_session.add_all([_gen(a), a_plan])
        await db_session.flush()
        db_session.add_all([_cooked_entry(a_plan), _sale(a, "inv_a")])

        # B — google, generated + a live subscription but NO paid invoice. This
        # is every user in a launch cohort's first 10 days: the trial-opening
        # invoice is zero-amount and the ledger rejects it by design.
        b = await _user(db_session, "b@x.com", utm_source="google", subscription_id="sub_b")
        db_session.add(_gen(b))

        # C — facebook, generated + confirmed (not cooked, not paid).
        c = await _user(db_session, "c@x.com", utm_source="facebook")
        db_session.add_all([_gen(c), await _plan(db_session, c, confirmed=True)])

        # D — a regular direct signup (no UTM) who verified their email and then
        # did nothing else, so `verified` is exercised on its own rather than
        # only via the rollup from a later stage.
        await _user(db_session, "d@x.com", verified=True)

        # A demo user with a FULL funnel — must be excluded everywhere.
        demo = await _user(db_session, "demo@x.com", utm_source="google", is_demo=True)
        demo_plan = await _plan(db_session, demo, confirmed=True)
        db_session.add_all([_gen(demo), demo_plan])
        await db_session.flush()
        db_session.add_all([_cooked_entry(demo_plan), _sale(demo, "inv_demo")])
        await db_session.flush()

        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        assert resp.status_code == 200
        body = resp.json()

        stages = {s["key"]: s["count"] for s in body["stages"]}
        # A + B + C + D = 4 signups; demo and the admin (test_user) are excluded.
        assert stages == {
            "signed_up": 4,
            "verified": 4,    # D explicitly; A, B, C by rollup from a later stage
            "generated": 3,   # A, B, C
            "confirmed": 2,   # A, C
            "cooked": 1,      # A
            "subscribed": 2,  # B explicitly; A by rollup from its paid invoice
            "paid": 1,        # A
        }
        # Order preserved.
        assert [s["key"] for s in body["stages"]] == [
            "signed_up", "verified", "generated", "confirmed",
            "cooked", "subscribed", "paid",
        ]
        # The label on `paid` used to read "Subscribed" while counting invoices.
        labels = {s["key"]: s["label"] for s in body["stages"]}
        assert labels["subscribed"] == "Started a subscription"
        assert labels["paid"] == "Paid an invoice"

        by_source = {s["source"]: s for s in body["by_source"]}
        assert by_source["google"] == {
            "source": "google", "signed_up": 2, "verified": 2, "generated": 2,
            "confirmed": 1, "cooked": 1, "subscribed": 2, "paid": 1,
        }
        assert by_source["facebook"] == {
            "source": "facebook", "signed_up": 1, "verified": 1, "generated": 1,
            "confirmed": 1, "cooked": 0, "subscribed": 0, "paid": 0,
        }
        # D has no UTM → the "direct" bucket: verified, nothing after.
        assert by_source["direct"] == {
            "source": "direct", "signed_up": 1, "verified": 1, "generated": 0,
            "confirmed": 0, "cooked": 0, "subscribed": 0, "paid": 0,
        }
        # The demo user's "google" milestones must not have leaked in.
        assert "demo@x.com" not in {s["source"] for s in body["by_source"]}

    async def test_funnel_is_monotonic_when_generation_telemetry_is_missing(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """THE bug the rollup exists for. `generated` is best-effort telemetry
        that postdates the app; `confirmed`/`cooked` are durable columns. A user
        who confirmed AND cooked but has NO MachineGeneration row (generated
        before telemetry existed, or the write was dropped) must still count as
        `generated` — otherwise the funnel dips then rises, which is impossible.
        """
        await _make_admin(db_session, test_user)
        # Regular user: confirmed + cooked, but deliberately NO _gen(...) row.
        u = await _user(db_session, "legacy@x.com", utm_source="google")
        plan = await _plan(db_session, u, confirmed=True)
        db_session.add(plan)
        await db_session.flush()
        db_session.add(_cooked_entry(plan))
        await db_session.flush()

        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        stages = {s["key"]: s["count"] for s in resp.json()["stages"]}
        # The confirmed+cooked user rolls up into generated despite no telemetry.
        assert stages["generated"] == 1
        assert stages["confirmed"] == 1
        assert stages["cooked"] == 1
        # And the funnel is non-increasing across the product-flow stages.
        counts = [
            stages["signed_up"],
            stages["verified"],
            stages["generated"],
            stages["confirmed"],
            stages["cooked"],
        ]
        assert counts == sorted(counts, reverse=True)

    async def test_a_trialing_cohort_reads_as_converted_not_as_zero(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """The blind spot `subscribed` exists for.

        `revenue_service` rejects the zero-amount trial-opening invoice by
        design, so for the first 10 days of any cohort NOBODY can have a
        SaleRecord row. With `paid` as the only conversion stage, a launch where
        every single signup started a subscription and a launch where none did
        produce the identical number — 0 — through exactly the window the launch
        is judged on.
        """
        await _make_admin(db_session, test_user)
        for i in range(3):
            await _user(
                db_session,
                f"trial{i}@x.com",
                utm_source="launch",
                verified=True,
                subscription_id=f"sub_{i}",
            )
        await db_session.flush()

        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        stages = {s["key"]: s["count"] for s in resp.json()["stages"]}
        assert stages["signed_up"] == 3
        assert stages["subscribed"] == 3
        assert stages["paid"] == 0

    @pytest.mark.parametrize("how", ["subscription", "free"])
    async def test_somebody_a_household_member_covers_is_not_an_unpaid_one(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
        how: str,
    ) -> None:
        await _make_admin(db_session, test_user)
        has_it = await db_session.get(
            User,
            await _user(
                db_session,
                "has-it@x.com",
                is_comped=how == "free",
                subscription_id="sub_1" if how == "subscription" else None,
            ),
        )
        covered = await db_session.get(User, await _user(db_session, "covered@x.com"))
        assert has_it is not None and covered is not None
        alone = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        covered.household_id = has_it.household_id
        await db_session.flush()
        shared = await client.get("/api/admin/stats/funnel", headers=auth_headers)

        signed_up = [resp.json()["stages"][0]["count"] for resp in (alone, shared)]
        assert signed_up == ([1, 0] if how == "free" else [2, 1])
        # Whoever subscribed stays, also once two of them have.
        if how == "subscription":
            covered.stripe_subscription_id = "sub_2"
            await db_session.flush()
            both = await client.get("/api/admin/stats/funnel", headers=auth_headers)
            assert both.json()["stages"][0]["count"] == 2

    async def test_verified_rolls_up_for_a_user_with_no_verification_stamp(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """Same class of bug as the generation rollup above, different column.

        `require_verified_email` gates generation, so a user WITH a generation
        and a NULL `email_verified_at` is a data anomaly — an operator-created
        account, or a row predating the stamp. Counting `verified` literally
        would render it BELOW `generated`, i.e. a funnel that widens.
        """
        await _make_admin(db_session, test_user)
        u = await _user(db_session, "unstamped@x.com", utm_source="google")
        db_session.add(_gen(u))
        await db_session.flush()

        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        stages = {s["key"]: s["count"] for s in resp.json()["stages"]}
        assert stages["verified"] == 1
        assert stages["generated"] == 1

    async def test_multi_row_user_is_counted_once(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """Pins the `.distinct()` on the milestone subqueries: a user with TWO
        generations and TWO sales (a renewal invoice) must count once, and must
        not fan out the joins to inflate signed_up. Without .distinct() the
        LEFT JOINs multiply this user's row and every count balloons."""
        await _make_admin(db_session, test_user)
        u = await _user(db_session, "heavy@x.com", utm_source="google")
        db_session.add_all([
            _gen(u),
            _gen(u),                 # second generation
            _sale(u, "inv_1"),
            _sale(u, "inv_2"),       # renewal — second sale for the same user
        ])
        await db_session.flush()

        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        stages = {s["key"]: s["count"] for s in resp.json()["stages"]}
        assert stages["signed_up"] == 1   # not 2 or 4 from fan-out
        assert stages["generated"] == 1
        assert stages["paid"] == 1
        google = next(s for s in resp.json()["by_source"] if s["source"] == "google")
        assert google["signed_up"] == 1
        assert google["paid"] == 1

    async def test_receipt_scan_is_not_activation(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """A user whose only generation is a receipt scan has NOT activated —
        scanning a receipt is a fridge action, not meal creation."""
        await _make_admin(db_session, test_user)
        scanner = await _user(db_session, "scan@x.com", utm_source="google")
        db_session.add(_gen(scanner, surface="receipt_scan"))
        await db_session.flush()

        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        stages = {s["key"]: s["count"] for s in resp.json()["stages"]}
        assert stages["signed_up"] == 1   # just scanner; admin excluded
        assert stages["generated"] == 0   # the receipt scan does not count

    async def test_demo_admin_and_comped_users_are_excluded(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """Only paywall-subject users count. Demo/admin/comped are structurally
        exempt from paying, so including them would depress every conversion
        rate. Each here has a full funnel and must appear NOWHERE."""
        await _make_admin(db_session, test_user)
        # Spelled out rather than **kwargs: `_user` no longer takes only bools,
        # so a dict[str, bool] splat is a mypy arg-type error under strict.
        for email, is_demo, is_admin, is_comped in [
            ("demo2@x.com", True, False, False),
            ("admin2@x.com", False, True, False),
            ("comped@x.com", False, False, True),
        ]:
            uid = await _user(
                db_session,
                email,
                utm_source="google",
                is_demo=is_demo,
                is_admin=is_admin,
                is_comped=is_comped,
            )
            plan = await _plan(db_session, uid, confirmed=True)
            db_session.add_all([_gen(uid), plan])
            await db_session.flush()
            db_session.add_all([_cooked_entry(plan), _sale(uid, f"inv_{email}")])
        await db_session.flush()

        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        stages = {s["key"]: s["count"] for s in resp.json()["stages"]}
        assert stages == {
            "signed_up": 0, "verified": 0, "generated": 0, "confirmed": 0,
            "cooked": 0, "subscribed": 0, "paid": 0,
        }
        assert resp.json()["by_source"] == []

    async def test_source_rows_are_capped_with_an_other_bucket(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """Once registration opens, unbounded/sprayed utm_source values must not
        grow the response one-row-per-value: keep the top 20 and fold the rest
        into "other", without losing anyone from the overall totals."""
        from app.api.admin import _MAX_FUNNEL_SOURCES

        await _make_admin(db_session, test_user)
        n = _MAX_FUNNEL_SOURCES + 5  # 25 distinct sources, one signup each
        for i in range(n):
            await _user(db_session, f"src{i}@x.com", utm_source=f"campaign{i}")
        await db_session.flush()

        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        body = resp.json()

        # Top 20 real rows + exactly one "other".
        assert len(body["by_source"]) == _MAX_FUNNEL_SOURCES + 1
        other = next(s for s in body["by_source"] if s["source"] == "other")
        assert other["signed_up"] == 5  # the 5-source tail
        # The fold is lossless: the overall total still counts everyone.
        stages = {s["key"]: s["count"] for s in body["stages"]}
        assert stages["signed_up"] == n

    async def test_detached_sale_does_not_inflate_paid(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """A SaleRecord whose user_id went NULL on account deletion must be
        ignored — with a genuine payer alongside it, so `paid == 1` actually
        distinguishes the NULL-filter working from it being absent."""
        await _make_admin(db_session, test_user)
        payer = await _user(db_session, "payer@x.com", utm_source="google")
        db_session.add_all([
            _gen(payer),
            _sale(payer, "inv_real"),
            SaleRecord(  # orphaned: user was deleted, sale detached
                stripe_invoice_id="inv_orphan",
                user_id=None,
                amount_cents=1000,
                currency="eur",
            ),
        ])
        await db_session.flush()

        resp = await client.get("/api/admin/stats/funnel", headers=auth_headers)
        assert resp.status_code == 200
        stages = {s["key"]: s["count"] for s in resp.json()["stages"]}
        assert stages["paid"] == 1   # the real payer; the orphan does not inflate


class TestSignupAttributionCapture:
    async def test_register_persists_utm_and_referrer(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        with patch.object(settings, "registration_enabled", True):
            resp = await unauthed_client.post(
                "/api/users/register",
                json={
                    "email": "new@x.com",
                    "password": TEST_PASSWORD,
                    "accept_terms": True,
                    "utm_source": "google",
                    "utm_medium": "cpc",
                    "utm_campaign": "launch",
                    "utm_content": "C-0012",
                    "referrer": "https://news.example.com/article",
                },
            )
        assert resp.status_code == 201
        user = (
            await db_session.execute(select(User).where(col(User.email) == "new@x.com"))
        ).scalar_one()
        assert user.signup_utm_source == "google"
        assert user.signup_utm_medium == "cpc"
        assert user.signup_utm_campaign == "launch"
        assert user.signup_utm_content == "c-0012"  # lower-cased like the other tags
        # Only the referring site: a path or query can carry a per-click id.
        assert user.signup_referrer == "https://news.example.com"

    async def test_register_without_utm_leaves_attribution_null(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        with patch.object(settings, "registration_enabled", True):
            resp = await unauthed_client.post(
                "/api/users/register",
                json={"email": "direct@x.com", "accept_terms": True, "password": TEST_PASSWORD},
            )
        assert resp.status_code == 201
        user = (
            await db_session.execute(select(User).where(col(User.email) == "direct@x.com"))
        ).scalar_one()
        assert user.signup_utm_source is None
        assert user.signup_referrer is None


class TestAttributionCleaning:
    """UserCreate cleans attribution before it ever reaches the DB."""

    def test_blank_and_whitespace_become_none(self) -> None:
        from app.models.user_schemas import UserCreate

        u = UserCreate.model_validate(
            {"email": "a@b.com", "password": TEST_PASSWORD, "accept_terms": True,
             "utm_source": "   ", "utm_medium": ""}
        )
        assert u.utm_source is None
        assert u.utm_medium is None

    def test_values_are_trimmed(self) -> None:
        from app.models.user_schemas import UserCreate

        u = UserCreate.model_validate(
            {"email": "a@b.com", "password": TEST_PASSWORD, "accept_terms": True, "utm_source": "  google  "}
        )
        assert u.utm_source == "google"

    def test_utm_is_lowercased_and_referrer_cut_to_its_origin(self) -> None:
        """UTM tags are case-normalized so Google/google don't fragment the
        funnel; the referrer keeps only its scheme and host."""
        from app.models.user_schemas import UserCreate

        u = UserCreate.model_validate(
            {
                "email": "a@b.com",
                "password": TEST_PASSWORD,
                "accept_terms": True,
                "utm_source": "Google",
                "utm_campaign": "Summer-LAUNCH",
                "referrer": "https://News.example.com/Article",
            }
        )
        assert u.utm_source == "google"
        assert u.utm_campaign == "summer-launch"
        assert u.referrer == "https://news.example.com"

    def test_overlong_values_are_truncated_not_rejected(self) -> None:
        """An attacker controls the URL, so an over-long referrer must never 422
        an otherwise-valid signup — and must fit the String(n) column."""
        from app.models.user_schemas import UserCreate

        u = UserCreate.model_validate(
            {
                "email": "a@b.com",
                "password": TEST_PASSWORD,
                "accept_terms": True,
                "utm_source": "s" * 500,       # cap 200
                "referrer": "https://" + "r" * 900 + ".com/x",  # cap 500
            }
        )
        assert len(u.utm_source or "") == 200
        assert len(u.referrer or "") == 500

    def test_truncation_comes_after_lowercasing(self) -> None:
        """"İ".lower() is two code points, so slicing first let a crafted
        tag come out 400 long and overflow VARCHAR(200): a 500 on the public
        access-request endpoint."""
        from app.models.user_schemas import UserCreate

        u = UserCreate.model_validate(
            {"email": "a@b.com", "password": TEST_PASSWORD, "accept_terms": True,
             "utm_source": "İ" * 300}
        )
        assert len(u.utm_source or "") == 200

    def test_referrer_never_keeps_a_path_or_query(self) -> None:
        """The privacy policy promises no per-click id (fbclid) is stored."""
        from app.models.user_schemas import UserCreate

        u = UserCreate.model_validate(
            {"email": "a@b.com", "password": TEST_PASSWORD, "accept_terms": True,
             "referrer": "https://blog.example.com:8443/post?fbclid=IwAR0abc#x"}
        )
        assert u.referrer == "https://blog.example.com:8443"

    def test_referrer_that_is_not_a_url_is_dropped(self) -> None:
        from app.models.user_schemas import UserCreate

        for junk in (
            "not a url",
            "//no-scheme.example.com",
            "https://",
            "http://a.com:99999/x",  # .port raises "Port out of range"
            "http://a.com:abc",      # .port raises on a non-number
        ):
            u = UserCreate.model_validate(
                {"email": "a@b.com", "password": TEST_PASSWORD, "accept_terms": True,
                 "referrer": junk}
            )
            assert u.referrer is None, junk

    def test_ipv6_referrer_keeps_its_brackets(self) -> None:
        from app.models.user_schemas import UserCreate

        u = UserCreate.model_validate(
            {"email": "a@b.com", "password": TEST_PASSWORD, "accept_terms": True,
             "referrer": "http://[::1]:8080/path?q=1"}
        )
        assert u.referrer == "http://[::1]:8080"

    def test_nul_is_dropped(self) -> None:
        """Postgres rejects NUL in text, which would be a 500."""
        from app.models.user_schemas import UserCreate

        u = UserCreate.model_validate(
            {"email": "a@b.com", "password": TEST_PASSWORD, "accept_terms": True,
             "utm_campaign": "mb\x00-w49"}
        )
        assert u.utm_campaign == "mb-w49"

    def test_non_string_is_dropped(self) -> None:
        from app.models.user_schemas import UserCreate

        u = UserCreate.model_validate(
            {"email": "a@b.com", "password": TEST_PASSWORD, "accept_terms": True, "utm_source": ["array"]}
        )
        assert u.utm_source is None
