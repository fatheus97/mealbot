"""Admin Deactivate / Delete / free access stop the user's Stripe billing first.

A deactivated user can't sign in and a deleted one doesn't exist, so neither can
reach the billing portal to cancel; before this, both kept being charged.
Deactivate stops renewal at the period end (reversible); Delete cancels now,
like self-service deletion. Free access (``is_comped``) ends the subscription
with the period already paid for, so nobody pays for what they were given. All
fail CLOSED: if billing can't be stopped, the account change does not happen.

What ``stop_billing`` tells Stripe is covered in test_stripe_stop_billing.py.
Here: that the endpoints call it at the right moment with the right mode, act on
its failure, and record its summary. A few tests run end to end through
``FakeStripe`` to prove the wiring.
"""
from typing import Any

import pytest
import stripe
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select, update

from app.core.config import settings
from app.core.email_normalize import normalize_email
from app.core.security import get_password_hash
from app.models.db_models import AdminAuditLog, User
from app.services import stripe_service
from app.services.stripe_service import BillingStopFailed, BillingStopMode
from tests import fake_stripe
from tests.conftest import TEST_PASSWORD


async def _make_admin(db_session: AsyncSession, test_user: User) -> None:
    test_user.is_admin = True
    db_session.add(test_user)
    await db_session.flush()


async def _seed_payer(
    db_session: AsyncSession, email: str, *, is_active: bool = True, is_comped: bool = False
) -> User:
    u = User(
        email=email,
        normalized_email=normalize_email(email),
        hashed_password=get_password_hash(TEST_PASSWORD),
        stripe_customer_id="cus_1",
        stripe_subscription_id="sub_1",
        subscription_status="active",
        is_active=is_active,
        is_comped=is_comped,
    )
    db_session.add(u)
    await db_session.flush()
    return u


async def _audit(db_session: AsyncSession, target_id: int, action: str) -> list[AdminAuditLog]:
    return list(
        (
            await db_session.execute(
                select(AdminAuditLog).where(
                    col(AdminAuditLog.target_user_id) == target_id,
                    col(AdminAuditLog.action) == action,
                )
            )
        ).scalars().all()
    )


async def _user_exists(db_session: AsyncSession, uid: int) -> bool:
    found = (await db_session.execute(select(User).where(col(User.id) == uid))).scalars().first()
    return found is not None


async def _must_not_run(user: User, mode: BillingStopMode) -> str:
    raise AssertionError("billing must not be touched here")


def _failing(reason: str) -> object:
    async def _fail(user: User, mode: BillingStopMode) -> str:
        raise BillingStopFailed("sub_1", reason)  # type: ignore[arg-type]

    return _fail


REASONS = [
    ("unreachable", "couldn't be reached"),
    ("refused", "Stripe refused to stop sub_1"),
    ("unconfigured", "isn't configured"),
]


class TestDeactivate:
    async def test_stops_renewal_while_the_account_is_still_active(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "payer@example.com")
        seen: list[tuple[int | None, str, bool]] = []

        async def _stop(user: User, mode: BillingStopMode) -> str:
            seen.append((user.id, mode, user.is_active))
            return "sub_1=renewal_stopped"

        monkeypatch.setattr(stripe_service, "stop_billing", _stop)

        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_active": False})

        assert resp.status_code == 200
        assert seen == [(target.id, "end_at_period_end", True)]
        await db_session.refresh(target)
        assert target.is_active is False
        rows = await _audit(db_session, target.id, "user.deactivate")  # type: ignore[arg-type]
        assert [r.detail for r in rows] == [
            {"is_active": "False", "billing": "sub_1=renewal_stopped"}
        ]

    @pytest.mark.parametrize(("reason", "says"), REASONS)
    async def test_failure_changes_nothing(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
        reason: str,
        says: str,
    ) -> None:
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "down@example.com")
        old_tv = target.token_version
        monkeypatch.setattr(stripe_service, "stop_billing", _failing(reason))

        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_active": False})

        assert resp.status_code == 503
        detail = resp.json()["detail"]
        assert "not deactivated" in detail and says in detail
        await db_session.refresh(target)
        assert target.is_active is True
        assert target.token_version == old_tv  # no lockout half-applied
        assert await _audit(db_session, target.id, "user.deactivate") == []  # type: ignore[arg-type]

    async def test_failure_also_drops_other_changes_in_the_same_request(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "combo@example.com")
        monkeypatch.setattr(stripe_service, "stop_billing", _failing("unreachable"))

        resp = await client.patch(
            f"/api/admin/users/{target.id}", json={"is_comped": True, "is_active": False}
        )

        assert resp.status_code == 503
        await db_session.refresh(target)
        assert target.is_comped is False
        assert await _audit(db_session, target.id, "user.grant_comp") == []  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        ("body", "starts_active"),
        [({"is_active": True}, False), ({"is_comped": False}, True)],
        ids=["reactivate", "un-comp"],
    )
    async def test_taking_it_back_does_not_restart_billing(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
        body: dict[str, bool],
        starts_active: bool,
    ) -> None:
        await _make_admin(db_session, test_user)
        target = await _seed_payer(
            db_session, "alone@example.com", is_active=starts_active, is_comped=True
        )
        monkeypatch.setattr(stripe_service, "stop_billing", _must_not_run)

        resp = await client.patch(f"/api/admin/users/{target.id}", json=body)
        assert resp.status_code == 200

    async def test_end_to_end_through_stripe(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        fake = fake_stripe.install(monkeypatch)
        fake.add_sub("sub_1")
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "e2e@example.com")

        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_active": False})

        assert resp.status_code == 200
        assert ("Subscription.modify", "sub_1", {"cancel_at_period_end": True}) in fake.calls
        await db_session.refresh(target)
        assert target.is_active is False
        assert target.cancel_at_period_end is True


class TestFreeAccess:
    """Granting ``is_comped`` to somebody who pays, through ``FakeStripe``."""

    @pytest.fixture
    def fake(self, monkeypatch: pytest.MonkeyPatch) -> fake_stripe.FakeStripe:
        return fake_stripe.install(monkeypatch)

    @pytest.mark.parametrize("status", ["active", "trialing"])
    async def test_the_subscription_ends_with_its_period(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        fake: fake_stripe.FakeStripe,
        status: str,
    ) -> None:
        """Kept to the end of the period, then no charge: a trial never converts."""
        fake.add_sub("sub_1", status=status)
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "friend@example.com")
        target.subscription_status = status
        await db_session.flush()

        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_comped": True})

        assert resp.status_code == 200, resp.text
        assert resp.json()["is_comped"] is True
        assert resp.json()["cancel_at_period_end"] is True  # before any webhook
        assert fake.subs["sub_1"]["status"] == status
        assert fake.subs["sub_1"]["cancel_at_period_end"] is True
        await db_session.refresh(target)
        assert (target.is_comped, target.cancel_at_period_end) == (True, True)
        assert target.subscription_status == status
        rows = await _audit(db_session, target.id, "user.grant_comp")  # type: ignore[arg-type]
        assert [r.detail for r in rows] == [
            {"is_comped": "True", "billing": "sub_1=renewal_stopped"}
        ]

    @pytest.mark.parametrize("ending", [False, True], ids=["renewing", "already-ending"])
    async def test_a_failed_payment_is_not_collected_any_more(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        fake: fake_stripe.FakeStripe,
        ending: bool,
    ) -> None:
        """No period is paid for, and stopping renewal alone would leave Stripe
        retrying the card: up to a whole year charged for free access."""
        fake.add_sub("sub_1", status="past_due", cancel_at_period_end=ending)
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "failed@example.com")

        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_comped": True})

        assert resp.status_code == 200, resp.text
        assert fake.subs["sub_1"]["status"] == "canceled"

    @pytest.mark.parametrize("has_customer", [True, False], ids=["already-ending", "never-paid"])
    async def test_nothing_changes_at_stripe_when_nothing_would_renew(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        fake: fake_stripe.FakeStripe,
        has_customer: bool,
    ) -> None:
        fake.add_sub("sub_1", cancel_at_period_end=True)
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "quiet@example.com")
        if not has_customer:
            target.stripe_customer_id = target.stripe_subscription_id = None
            target.subscription_status = "none"
            await db_session.flush()

        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_comped": True})

        assert resp.status_code == 200, resp.text
        assert resp.json()["is_comped"] is True
        assert resp.json()["cancel_at_period_end"] is has_customer
        assert not {"Subscription.modify", "Subscription.cancel"} & set(fake.names())
        if not has_customer:
            assert fake.calls == []

    async def test_a_second_grant_does_nothing_twice(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        fake: fake_stripe.FakeStripe,
    ) -> None:
        fake.add_sub("sub_1")
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "twice@example.com")
        url = f"/api/admin/users/{target.id}"
        assert (await client.patch(url, json={"is_comped": True})).status_code == 200
        calls = list(fake.calls)

        again = await client.patch(url, json={"is_comped": True})

        assert again.status_code == 400
        assert fake.calls == calls
        assert len(await _audit(db_session, target.id, "user.grant_comp")) == 1  # type: ignore[arg-type]

    async def test_of_two_admins_at_once_the_second_sees_the_first(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """The other admin commits while this request waits on the billing lock, so
        the user has to be read after it, and afresh."""
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "race@example.com")

        async def _lock(session: AsyncSession, user_id: int) -> None:
            await db_session.execute(
                update(User).where(col(User.id) == user_id).values(is_comped=True),
                execution_options={"synchronize_session": False},
            )

        monkeypatch.setattr(stripe_service, "lock_billing", _lock)
        monkeypatch.setattr(stripe_service, "stop_billing", _must_not_run)

        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_comped": True})

        assert resp.status_code == 400
        assert await _audit(db_session, target.id, "user.grant_comp") == []  # type: ignore[arg-type]

    @pytest.mark.parametrize(("reason", "says"), REASONS)
    async def test_failure_grants_nothing(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
        reason: str,
        says: str,
    ) -> None:
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "nogrant@example.com")
        monkeypatch.setattr(stripe_service, "stop_billing", _failing(reason))

        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_comped": True})

        assert resp.status_code == 503
        detail = resp.json()["detail"]
        assert "free access was not given" in detail and says in detail
        await db_session.refresh(target)
        assert target.is_comped is False
        assert await _audit(db_session, target.id, "user.grant_comp") == []  # type: ignore[arg-type]

    async def test_stripe_down_end_to_end(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        fake: fake_stripe.FakeStripe,
    ) -> None:
        fake.add_sub("sub_1")
        fake.fail["Subscription.modify"] = stripe.APIConnectionError("down")  # type: ignore[no-untyped-call]
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "down-comp@example.com")

        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_comped": True})

        assert resp.status_code == 503
        await db_session.refresh(target)
        assert (target.is_comped, target.cancel_at_period_end) == (False, False)

    async def test_granted_while_deactivating_stops_billing_once(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        fake: fake_stripe.FakeStripe,
    ) -> None:
        fake.add_sub("sub_1")
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "both@example.com")

        resp = await client.patch(
            f"/api/admin/users/{target.id}", json={"is_comped": True, "is_active": False}
        )

        assert resp.status_code == 200, resp.text
        assert (resp.json()["is_comped"], resp.json()["is_active"]) == (True, False)
        assert fake.names().count("Subscription.list") == 1
        for action in ("user.grant_comp", "user.deactivate"):
            (row,) = await _audit(db_session, target.id, action)  # type: ignore[arg-type]
            assert row.detail is not None
            assert row.detail["billing"] == "sub_1=renewal_stopped"

    async def test_the_webhooks_that_follow_leave_free_access_alone(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        fake: fake_stripe.FakeStripe,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """Stripe confirms the stop (updated), then ends the period (deleted)."""
        monkeypatch.setattr(settings, "billing_enabled", True)
        fake.add_sub("sub_1")
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "after@example.com")
        resp = await client.patch(f"/api/admin/users/{target.id}", json={"is_comped": True})
        assert resp.status_code == 200, resp.text

        for created, kind, status in ((100, "updated", "active"), (200, "deleted", "canceled")):
            fake.subs["sub_1"]["status"] = status
            payload: dict[str, Any] = {
                "id": "evt_1",
                "object": "event",
                "type": f"customer.subscription.{kind}",
                "created": created,
                "data": {"object": dict(fake.subs["sub_1"])},
            }
            event = stripe.Event.construct_from(payload, "sk_test")
            monkeypatch.setattr(stripe_service, "construct_event", lambda p, s, e=event: e)
            hook = await client.post(
                "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
            )
            assert hook.status_code == 200
            await db_session.refresh(target)
            assert target.subscription_status == status
            assert target.is_comped is True
            assert stripe_service.is_entitled(target)


class TestDelete:
    async def test_cancels_before_the_row_goes(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "victim@example.com")
        uid = target.id
        assert uid is not None
        seen: list[str] = []

        async def _stop(user: User, mode: BillingStopMode) -> str:
            assert await _user_exists(db_session, uid)
            seen.append(mode)
            return "sub_1=cancelled"

        monkeypatch.setattr(stripe_service, "stop_billing", _stop)

        resp = await client.delete(f"/api/admin/users/{uid}")

        assert resp.status_code == 204
        assert seen == ["cancel_now"]
        assert not await _user_exists(db_session, uid)
        rows = await _audit(db_session, uid, "user.delete")
        assert [r.detail for r in rows] == [
            {"email": "victim@example.com", "billing": "sub_1=cancelled"}
        ]

    @pytest.mark.parametrize(("reason", "says"), REASONS)
    async def test_failure_keeps_the_user(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
        reason: str,
        says: str,
    ) -> None:
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "keep@example.com")
        uid = target.id
        assert uid is not None
        monkeypatch.setattr(stripe_service, "stop_billing", _failing(reason))

        resp = await client.delete(f"/api/admin/users/{uid}")

        assert resp.status_code == 503
        detail = resp.json()["detail"]
        assert "not deleted" in detail and says in detail
        assert await _user_exists(db_session, uid)
        assert await _audit(db_session, uid, "user.delete") == []

    async def test_end_to_end_through_stripe(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        fake = fake_stripe.install(monkeypatch)
        fake.add_sub("sub_1")
        fake.add_sub("sub_2", status="trialing")  # the mirror never saw this one
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "e2edel@example.com")
        uid = target.id
        assert uid is not None

        resp = await client.delete(f"/api/admin/users/{uid}")

        assert resp.status_code == 204
        assert {s["status"] for s in fake.subs.values()} == {"canceled"}
        assert not await _user_exists(db_session, uid)

    async def test_missing_key_end_to_end_keeps_the_user(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, "nokey@example.com")
        uid = target.id
        assert uid is not None
        monkeypatch.setattr(settings, "stripe_secret_key", "")

        resp = await client.delete(f"/api/admin/users/{uid}")

        assert resp.status_code == 503
        assert "isn't configured" in resp.json()["detail"]
        assert await _user_exists(db_session, uid)


class TestBillingStopsOnlyAfterTheGuards:
    """A rejected request must not have stopped anyone's billing first."""

    @pytest.mark.parametrize("case", ["missing", "demo", "self"])
    async def test_rejected_delete_leaves_billing_alone(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
        case: str,
    ) -> None:
        await _make_admin(db_session, test_user)
        test_user.stripe_customer_id = "cus_admin"
        test_user.stripe_subscription_id = "sub_admin"
        if case == "missing":
            target_id = 999_999
        elif case == "demo":
            demo = await _seed_payer(db_session, "demo-payer@example.com")
            demo.is_demo = True
            await db_session.flush()
            target_id = demo.id  # type: ignore[assignment]
        else:
            target_id = test_user.id  # type: ignore[assignment]
        monkeypatch.setattr(stripe_service, "stop_billing", _must_not_run)

        resp = await client.delete(f"/api/admin/users/{target_id}")

        assert resp.status_code in (400, 404, 409)

    @pytest.mark.parametrize("case", ["missing", "demo", "self"])
    async def test_rejected_deactivate_leaves_billing_alone(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
        case: str,
    ) -> None:
        await _make_admin(db_session, test_user)
        test_user.stripe_customer_id = "cus_admin"
        test_user.stripe_subscription_id = "sub_admin"
        if case == "missing":
            target_id = 999_999
        elif case == "demo":
            demo = await _seed_payer(db_session, "demo-payer@example.com")
            demo.is_demo = True
            await db_session.flush()
            target_id = demo.id  # type: ignore[assignment]
        else:
            target_id = test_user.id  # type: ignore[assignment]
        monkeypatch.setattr(stripe_service, "stop_billing", _must_not_run)

        resp = await client.patch(f"/api/admin/users/{target_id}", json={"is_active": False})

        assert resp.status_code in (400, 404, 409)


    async def test_free_access_beside_a_rejected_self_disable(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        await _make_admin(db_session, test_user)
        other = await _seed_payer(db_session, "other-admin@example.com")
        other.is_admin = True  # past the last-admin 409, so the self-guard decides
        await db_session.flush()
        monkeypatch.setattr(stripe_service, "stop_billing", _must_not_run)

        resp = await client.patch(
            f"/api/admin/users/{test_user.id}", json={"is_comped": True, "is_active": False}
        )

        assert resp.status_code == 409
        assert "your own account" in resp.json()["detail"]


class TestBillingLockOrder:
    """lock_billing must come before the Stripe ids are read and stop_billing runs,
    so a Checkout started meanwhile is either seen or refused."""

    @pytest.mark.parametrize("action", ["deactivate", "comp", "delete"])
    async def test_admin_action_locks_before_stopping(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
        action: str,
    ) -> None:
        await _make_admin(db_session, test_user)
        target = await _seed_payer(db_session, f"lock-{action}@example.com")
        order: list[str] = []

        async def _lock(session: AsyncSession, user_id: int) -> None:
            order.append(f"lock:{user_id}")

        async def _stop(user: User, mode: BillingStopMode) -> str:
            order.append("stop")
            return "none"

        monkeypatch.setattr(stripe_service, "lock_billing", _lock)
        monkeypatch.setattr(stripe_service, "stop_billing", _stop)

        if action == "delete":
            resp = await client.delete(f"/api/admin/users/{target.id}")
        else:
            body = {"is_active": False} if action == "deactivate" else {"is_comped": True}
            resp = await client.patch(f"/api/admin/users/{target.id}", json=body)

        assert resp.status_code in (200, 204)
        assert order == [f"lock:{target.id}", "stop"]


class TestCheckoutWaitsForTheStop:
    @pytest.mark.parametrize(
        "change", [{"is_active": False}, {"is_comped": True}], ids=["deactivated", "free access"]
    )
    async def test_checkout_refuses_an_account_changed_meanwhile(
        self,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
        change: dict[str, bool],
    ) -> None:
        """The account change committed while this request waited on the lock:
        the fresh re-read sees it, and no Checkout session is created."""
        fake_stripe.install(monkeypatch)
        monkeypatch.setattr(settings, "stripe_price_id", "price_x")
        test_user.stripe_customer_id = "cus_existing"
        await db_session.flush()
        await db_session.execute(
            update(User).where(col(User.id) == test_user.id).values(**change)
        )

        def _must_not_create(**kwargs: object) -> object:
            raise AssertionError("no Checkout for this user")

        monkeypatch.setattr(stripe.checkout.Session, "create", _must_not_create)

        with pytest.raises(stripe_service.CheckoutBlocked):
            await stripe_service.create_checkout_session(test_user, db_session)

    async def test_free_access_is_sold_nothing(
        self,
        client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """A paywall still open from before the grant says why nothing starts."""
        fake = fake_stripe.install(monkeypatch)
        monkeypatch.setattr(settings, "billing_enabled", True)
        monkeypatch.setattr(settings, "stripe_price_id", "price_x")
        test_user.is_comped = True
        await db_session.flush()

        resp = await client.post("/api/billing/checkout", headers={"accept-language": "cs"})

        assert resp.status_code == 403
        assert "zdarma" in resp.json()["detail"]
        assert fake.calls == []

    async def test_checkout_takes_the_billing_lock_before_creating(
        self, test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        fake = fake_stripe.install(monkeypatch)
        fake.customers.add("cus_existing")
        monkeypatch.setattr(settings, "stripe_price_id", "price_x")
        test_user.stripe_customer_id = "cus_existing"
        await db_session.flush()
        order: list[str] = []
        fake.before["checkout.Session.list"] = lambda _: order.append("look")
        real_lock = stripe_service.lock_billing

        async def _lock(session: AsyncSession, user_id: int) -> None:
            order.append("lock")
            await real_lock(session, user_id)

        class _Session:
            url = "https://checkout.stripe.test/s"

        def _create(**kwargs: object) -> _Session:
            order.append("create")
            return _Session()

        monkeypatch.setattr(stripe_service, "lock_billing", _lock)
        monkeypatch.setattr(stripe.checkout.Session, "create", _create)

        await stripe_service.create_checkout_session(test_user, db_session)

        assert order == ["lock", "look", "create"]
