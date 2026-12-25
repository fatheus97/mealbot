"""Feedback credit (6b) — the €1 launch-discount grant logic, Stripe mocked.

The money-critical properties: grant only when eligible (enabled + billing + a customer
+ NOT annual), never twice (idempotent per report), never past the rolling rate cap or
the never-€0 outstanding floor, and never raise (a Stripe failure leaves the row
uncredited + retryable).
"""

from contextlib import AbstractContextManager
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.db_models import FeedbackReport, User
from app.services import feedback_credit
from tests.test_household_eaters import _member

_NOW = datetime(2026, 7, 25, 12, 0, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def _enable_credit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "feedback_credit_enabled", True)
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "feedback_credit_eur", 1.0)
    monkeypatch.setattr(settings, "feedback_credit_window_days", 30)
    monkeypatch.setattr(settings, "feedback_credit_max_per_window", 3)
    monkeypatch.setattr(settings, "feedback_credit_max_outstanding_eur", 3.0)
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_annual")
    monkeypatch.setattr(settings, "stripe_price_ids_annual_legacy", None)


async def _add_report(
    session: AsyncSession,
    user_id: int,
    *,
    credit_granted_at: datetime | None = None,
) -> FeedbackReport:
    report = FeedbackReport(
        user_id=user_id,
        kind="bug",
        message="something broke",
        status="accepted",
        credit_cents=100 if credit_granted_at else None,
        credit_granted_at=credit_granted_at,
        created_at=_NOW,
    )
    session.add(report)
    await session.flush()
    return report


def _mock_stripe(
    *, pending: int = 0, balance: int = 0, grant: AsyncMock | None = None
) -> tuple[AbstractContextManager[Any], AsyncMock]:
    """Patch the Stripe calls feedback_credit makes: BOTH never-€0 floor reads (pending
    feedback invoice items + customer-balance credit) and the invoice-item grant.
    ``pending``/``balance`` = minor units of each. Returns the grant mock."""
    grant = grant or AsyncMock()
    return patch.multiple(
        "app.services.feedback_credit.stripe_service",
        pending_feedback_credit_cents=AsyncMock(return_value=pending),
        customer_credit_balance_cents=AsyncMock(return_value=balance),
        apply_feedback_invoice_credit=grant,
    ), grant


async def _prep_user(db_session: AsyncSession, test_user: User, **over: object) -> User:
    test_user.stripe_customer_id = "cus_1"
    test_user.subscription_status = "active"
    for k, v in over.items():
        setattr(test_user, k, v)
    db_session.add(test_user)
    await db_session.flush()
    return test_user


class TestGrants:
    async def test_grants_on_the_real_clock(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        """Accept in the admin panel passes no ``now``, so the grant reads the real
        clock. credit_granted_at refuses a naive time, and the rate-cap window is
        compared with it in SQL, so a naive default would fail every Accept."""
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe(pending=0)
        before = datetime.now(UTC)
        with ctx:
            ok = await feedback_credit.maybe_grant_credit(db_session, report, test_user)
        assert ok is True
        grant.assert_awaited_once()
        await db_session.flush()
        await db_session.refresh(report)
        assert report.credit_granted_at is not None
        assert report.credit_granted_at >= before - timedelta(seconds=1)

    async def test_grants_when_eligible(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe(pending=0)
        with ctx:
            ok = await feedback_credit.maybe_grant_credit(
                db_session, report, test_user, now=_NOW
            )
        assert ok is True
        assert report.credit_cents == 100
        assert report.credit_granted_at == _NOW
        grant.assert_awaited_once()
        # apply_feedback_invoice_credit(customer_id, amount_cents, idempotency_key=...,
        #                               description=..., metadata=...)
        assert grant.await_args is not None
        args, kwargs = grant.await_args
        assert args[0] == "cus_1"  # customer id
        assert args[1] == 100  # amount cents
        assert kwargs["idempotency_key"] == f"feedback_credit_{report.id}"
        assert "Feedback reward" in kwargs["description"]  # the labeled, transparent line
        assert kwargs["metadata"]["kind"] == "feedback_credit"  # floor read finds it
        assert kwargs["metadata"]["feedback_report_id"] == str(report.id)


class TestHousehold:
    """One subscription covers a household: the credit goes where the invoice does."""

    async def test_a_covered_members_report_is_credited_to_the_payer(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        payer = await _member(db_session, test_user.household_id, "payer")
        payer.stripe_customer_id, payer.subscription_status = "cus_payer", "active"
        # An old customer of ours, with no invoice coming.
        await _prep_user(db_session, test_user, subscription_status="canceled")
        assert test_user.id is not None and payer.id is not None
        for who in (test_user.id, payer.id):
            await _add_report(db_session, who, credit_granted_at=_NOW - timedelta(days=1))
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW)
        assert grant.await_args is not None
        assert grant.await_args.args[0] == "cus_payer"
        # Two Accepts at once, on reports of two members, wait for each other.
        held = await db_session.execute(
            text("SELECT objid FROM pg_locks WHERE locktype = 'advisory' AND classid = :ns"),
            {"ns": feedback_credit._CREDIT_LOCK_NAMESPACE},
        )
        assert held.scalars().all() == [payer.id]

        # The cap is that subscription's, whoever reports.
        await db_session.flush()
        for reporter in (test_user, payer):
            assert reporter.id is not None
            another = await _add_report(db_session, reporter.id)
            with ctx:
                assert not await feedback_credit.maybe_grant_credit(
                    db_session, another, reporter, now=_NOW
                )
        grant.assert_awaited_once()

    async def test_their_own_subscription_first(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        other = await _member(db_session, test_user.household_id, "other")
        other.stripe_customer_id, other.subscription_status = "cus_other", "active"
        await _prep_user(db_session, test_user, subscription_status="trialing")
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW)
        assert grant.await_args is not None
        assert grant.await_args.args[0] == "cus_1"


class TestIneligible:
    async def test_no_running_subscription(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        """No invoice is coming, so the thank-you mail would promise a line on none."""
        await _prep_user(db_session, test_user, subscription_status="canceled")
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    async def test_disabled(
        self, db_session: AsyncSession, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "feedback_credit_enabled", False)
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    async def test_billing_off(
        self, db_session: AsyncSession, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "billing_enabled", False)
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    async def test_already_granted_is_idempotent(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id, credit_granted_at=_NOW - timedelta(days=1))
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    async def test_no_stripe_customer(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        await _prep_user(db_session, test_user, stripe_customer_id=None)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    @pytest.mark.parametrize("store", ["apple", "google"])
    async def test_paying_through_an_app_store_excluded(
        self, db_session: AsyncSession, test_user: User, store: str
    ) -> None:
        # A Stripe customer from before, who now pays there: no invoice is coming.
        await _prep_user(
            db_session,
            test_user,
            apple_environment="Production",
            **{
                f"{store}_status": "active",
                f"{store}_expires_at": datetime.now(UTC) + timedelta(days=9),
            },
        )
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    async def test_annual_excluded(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        await _prep_user(db_session, test_user, subscription_price_id="price_annual")
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    async def test_annual_legacy_price_excluded(
        self, db_session: AsyncSession, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # A grandfathered annual sub on a RETIRED price id is still excluded.
        monkeypatch.setattr(settings, "stripe_price_ids_annual_legacy", "price_old_annual")
        await _prep_user(db_session, test_user, subscription_price_id="price_old_annual")
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    async def test_rate_cap(self, db_session: AsyncSession, test_user: User) -> None:
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        # 3 already granted within the window → at the cap.
        for _ in range(3):
            await _add_report(db_session, test_user.id, credit_granted_at=_NOW - timedelta(days=1))
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe()
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    async def test_rate_cap_ignores_out_of_window(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        # 3 grants but all OLDER than the 30-day window → don't count → still eligible.
        for _ in range(3):
            await _add_report(db_session, test_user.id, credit_granted_at=_NOW - timedelta(days=40))
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe(pending=0)
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is True

    async def test_over_outstanding_floor(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        # Pending invoice-item credit €2.50 + €1 = €3.50 > €3 max → refuse (never-€0 floor).
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe(pending=250)
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()

    async def test_floor_counts_customer_balance_not_just_invoice_items(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        # The transition gap: an OLD balance-path grant (or a proration) sits on
        # customer.balance, INVISIBLE to the invoice-item sum, but Stripe still applies it
        # to the next invoice. With ZERO pending items but €2.50 on the balance, the floor
        # must still refuse (€2.50 + €1 = €3.50 > €3) so new items can't stack on top of it
        # and zero the invoice.
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        ctx, grant = _mock_stripe(pending=0, balance=250)
        with ctx:
            assert await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW) is False
        grant.assert_not_awaited()


class TestFailuresNeverRaise:
    async def test_grant_stripe_failure_leaves_uncredited(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        failing = AsyncMock(side_effect=RuntimeError("stripe down"))
        ctx, _ = _mock_stripe(pending=0, grant=failing)
        with ctx:
            ok = await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW)
        assert ok is False
        assert report.credit_granted_at is None  # retryable
        assert report.credit_cents is None

    async def test_floor_check_failure_refuses(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        grant = AsyncMock()
        with patch.multiple(
            "app.services.feedback_credit.stripe_service",
            pending_feedback_credit_cents=AsyncMock(side_effect=RuntimeError("stripe down")),
            customer_credit_balance_cents=AsyncMock(return_value=0),
            apply_feedback_invoice_credit=grant,
        ):
            ok = await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW)
        assert ok is False
        grant.assert_not_awaited()  # never grant blind
        assert report.credit_granted_at is None

    async def test_balance_read_failure_refuses(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        # The floor's OTHER read (customer balance) failing must ALSO refuse — never grant
        # blind to how much credit is already headed for the invoice.
        await _prep_user(db_session, test_user)
        assert test_user.id is not None
        report = await _add_report(db_session, test_user.id)
        grant = AsyncMock()
        with patch.multiple(
            "app.services.feedback_credit.stripe_service",
            pending_feedback_credit_cents=AsyncMock(return_value=0),
            customer_credit_balance_cents=AsyncMock(side_effect=RuntimeError("stripe down")),
            apply_feedback_invoice_credit=grant,
        ):
            ok = await feedback_credit.maybe_grant_credit(db_session, report, test_user, now=_NOW)
        assert ok is False
        grant.assert_not_awaited()
        assert report.credit_granted_at is None
