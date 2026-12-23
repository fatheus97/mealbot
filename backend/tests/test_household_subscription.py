"""One subscription covers a household (docs/household-design.md, Phase 2).

Pinned here:
* any active member's access opens the paid features for all of them, and only
  while they share the household;
* they share one AI allowance, the payer's, and it cannot be refilled by moving;
* a covered person is sold nothing, on a page opened earlier or later;
* nothing is cancelled or refunded by itself when two of them pay.
"""

import logging
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import text, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.config import settings
from app.models.db_models import LlmUsage, User
from app.services import llm_cost, stripe_service, usage_budget
from app.services.feedback_intake import may_send_feedback
from tests.fake_stripe import FakeStripe
from tests.test_household_eaters import _member
from tests.test_household_join import URL as JOIN
from tests.test_household_join import _invite
from tests.test_household_join import households_on as households_on
from tests.test_one_subscription import NOW, _checkout, _created, _deliver
from tests.test_one_subscription import fake as fake

TWO_PAYERS = "billing_two_payers_in_household"


@pytest.fixture
async def partner(db_session: AsyncSession, test_user: User, fake: FakeStripe) -> User:
    """Shares ``test_user``'s household. Nobody has access; billing is on."""
    partner = await _member(db_session, test_user.household_id, "partner")
    partner.stripe_customer_id = "cus_2"
    fake.customers.add("cus_2")
    await db_session.flush()
    return partner


async def _access(db: AsyncSession, user: User) -> tuple[str | None, str | None]:
    access = await stripe_service.household_access(db, user)
    return (
        None if access.by is None else access.by.email,
        None if access.other is None else access.other.email,
    )


async def _gate(client: AsyncClient) -> int:
    """402 at the subscription gate; 422 once past it, over the empty body."""
    return (await client.post("/api/recipe/generate", json={})).status_code


def _spend(user_id: int | None, household_id: int | None, eur: float) -> LlmUsage:
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash").output_eur_per_token
    return LlmUsage(
        user_id=user_id,
        household_id=household_id,
        surface="meal_plan",
        provider="gemini",
        model="gemini-2.5-flash",
        prompt_tokens=0,
        completion_tokens=0,
        total_tokens=round(eur / rate),
    )


class TestAccess:
    @pytest.mark.parametrize(
        "how",
        [
            {"subscription_status": "active"},
            {"subscription_status": "trialing"},
            {"subscription_status": "past_due"},
            {"is_comped": True},
            {"is_admin": True},
        ],
    )
    async def test_a_members_access_covers_the_other(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_user: User,
        partner: User,
        how: dict[str, str | bool],
    ) -> None:
        profile = (await client.get("/api/users")).json()
        assert (profile["is_subscribed"], profile["household_access_email"]) == (False, None)
        for field, value in how.items():
            setattr(partner, field, value)

        profile = (await client.get("/api/users")).json()

        assert (profile["is_subscribed"], profile["household_access_email"]) == (
            True,
            partner.email,
        )
        # Whose it is stays clear: nothing here is theirs to manage.
        assert (profile["subscription_status"], profile["is_comped"]) == ("none", False)
        assert await _access(db_session, partner) == (partner.email, None)

    async def test_the_paid_features_open_with_it_and_close_with_it(
        self, client: AsyncClient, partner: User
    ) -> None:
        assert await _gate(client) == 402
        partner.subscription_status = "active"
        assert await _gate(client) == 422
        partner.subscription_status = "canceled"
        assert await _gate(client) == 402

    async def test_only_an_active_member_of_the_same_household_counts(
        self, db_session: AsyncSession, test_user: User, partner: User
    ) -> None:
        partner.subscription_status = "active"
        partner.is_active = False
        assert await _access(db_session, test_user) == (None, None)
        partner.is_active = True
        partner.household_id = (await _member(db_session, None, "stranger")).household_id
        assert await _access(db_session, test_user) == (None, None)

    async def test_the_household_is_the_one_they_are_in_now(
        self, db_session: AsyncSession, test_user: User, fake: FakeStripe
    ) -> None:
        """A request that read its account before a join elsewhere finished."""
        payer = await _member(db_session, None, "payer")
        payer.subscription_status = "active"
        await db_session.flush()
        await db_session.execute(
            update(User)
            .where(col(User.id) == test_user.id)
            .values(household_id=payer.household_id)
            .execution_options(synchronize_session=False)
        )
        assert test_user.household_id != payer.household_id
        assert await _access(db_session, test_user) == (payer.email, payer.email)

    async def test_the_best_allowance_first_then_their_own(
        self, db_session: AsyncSession, test_user: User, partner: User
    ) -> None:
        test_user.subscription_status = partner.subscription_status = "trialing"
        assert await _access(db_session, test_user) == (test_user.email, partner.email)
        assert await _access(db_session, partner) == (partner.email, test_user.email)
        partner.subscription_status = "active"
        assert await _access(db_session, test_user) == (partner.email, partner.email)
        assert await _access(db_session, partner) == (partner.email, test_user.email)

    async def test_it_says_whether_the_others_access_goes_on(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User, partner: User
    ) -> None:
        """"One subscription is enough, you can cancel" is only true while it does."""

        async def _lasts() -> object:
            return (await client.get("/api/users")).json()["household_access_lasts"]

        assert await _lasts() is False
        for status, ending, lasts in (
            ("active", False, True),
            ("trialing", False, True),
            ("active", True, False),
            ("past_due", False, False),
        ):
            partner.subscription_status, partner.cancel_at_period_end = status, ending
            assert await _lasts() is lasts
        # A third member's is enough, whoever is named.
        partner.subscription_status, partner.cancel_at_period_end = "active", True
        third = await _member(db_session, test_user.household_id, "third")
        third.is_comped = True
        assert await _lasts() is True

    async def test_with_billing_off_nobody_covers_anybody(
        self, client: AsyncClient, partner: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "billing_enabled", False)
        partner.subscription_status = "active"
        profile = (await client.get("/api/users")).json()
        assert (profile["is_subscribed"], profile["household_access_email"]) == (True, None)

    async def test_the_export_leaves_the_other_members_address_out(
        self, client: AsyncClient, partner: User
    ) -> None:
        partner.subscription_status = "active"
        exported = await client.get("/api/users/export")
        assert exported.status_code == 200
        assert exported.json()["profile"]["household_access_email"] is None

    async def test_the_feedback_audience_counts_them_as_paying(
        self,
        db_session: AsyncSession,
        test_user: User,
        partner: User,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(settings, "feedback_audience", "paying")
        for status, may in (("trialing", False), ("active", True)):
            partner.subscription_status = status
            access = await stripe_service.household_access(db_session, test_user)
            assert may_send_feedback(test_user, access) is may


class TestAllowance:
    async def _used(self, db: AsyncSession, user: User) -> tuple[str, float, bool]:
        status = await usage_budget.get_budget_status(db, user)
        return status.tier, round(status.used_eur, 2), status.shared

    async def test_it_is_the_payers_and_everyone_spends_from_it(
        self, db_session: AsyncSession, test_user: User, partner: User
    ) -> None:
        test_user.subscription_status = "trialing"
        test_user.current_period_end = datetime.now(UTC) + timedelta(days=5)
        partner.subscription_status = "active"
        stranger = await _member(db_session, None, "stranger")
        db_session.add_all(
            [
                _spend(test_user.id, test_user.household_id, 0.25),
                _spend(partner.id, partner.household_id, 0.5),
                # A member who has deleted their account since.
                _spend(None, partner.household_id, 0.1),
                # The payer's from before they shared it: moving refills nothing.
                _spend(partner.id, None, 0.2),
                # The other's from then was never this subscription's.
                _spend(test_user.id, None, 0.7),
                _spend(stranger.id, stranger.household_id, 1.5),
            ]
        )
        await db_session.flush()

        for member in (test_user, partner):
            assert await self._used(db_session, member) == ("paid", 1.05, True)
        assert (await self._used(db_session, stranger))[1:] == (1.5, False)

    async def test_a_spent_one_stops_everybody_and_says_why(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_user: User,
        partner: User,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(settings, "usage_cap_enabled", True)
        monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
        partner.subscription_status = "active"
        db_session.add(_spend(partner.id, partner.household_id, 2.5))
        await db_session.commit()

        for lang, sentence in (
            ("en", "Everyone in your household shares it."),
            ("cs", "Limit máte společný pro celou domácnost."),
        ):
            resp = await client.post(
                "/api/plan?days=1",
                json={"days": 1, "meals_per_day": 1},
                headers={"accept-language": lang},
            )
            assert resp.status_code == 429
            assert sentence in resp.json()["detail"]["user_detail"]


class TestNothingIsSoldToACoveredPerson:
    async def test_checkout_refuses(
        self, client: AsyncClient, test_user: User, partner: User, fake: FakeStripe
    ) -> None:
        partner.subscription_status = "trialing"
        for lang, sentence in (
            ("en", "Someone in your household already has access"),
            ("cs", "Někdo z vaší domácnosti už přístup má"),
        ):
            resp = await _checkout(client, lang=lang)
            assert resp.status_code == 403
            assert sentence in resp.json()["detail"]
        assert _created(fake) == 0

    async def test_a_page_already_open_closes_when_a_member_subscribes(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_user: User,
        partner: User,
        fake: FakeStripe,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        fake.add_checkout("cs_mine")
        fake.add_checkout("cs_theirs", "cus_2")
        fake.add_sub("sub_1", "cus_2", status="trialing")

        await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50, "created")

        assert fake.checkouts["cs_mine"]["status"] == "expired"
        # Theirs is the one they paid on.
        assert fake.checkouts["cs_theirs"]["status"] == "open"
        # A renewal changes nothing for anyone, so Stripe is not asked about it.
        fake.calls.clear()
        fake.subs["sub_1"]["status"] = "active"
        await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 10)
        assert fake.calls == []

    async def test_it_closes_when_a_late_webhook_is_caught_up_with(
        self,
        client: AsyncClient,
        test_user: User,
        partner: User,
        fake: FakeStripe,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """They paid, nothing told us, and they click Subscribe again."""
        fake.add_checkout("cs_theirs", "cus_2")
        fake.add_sub("sub_1", "cus_1")

        assert (await _checkout(client)).status_code == 409

        assert test_user.subscription_status == "active"
        assert fake.checkouts["cs_theirs"]["status"] == "expired"

    async def test_a_lock_that_times_out_does_not_fail_what_was_committed(
        self,
        client: AsyncClient,
        partner: User,
        fake: FakeStripe,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        async def _times_out(session: AsyncSession, user_id: int) -> None:
            raise OperationalError("SELECT pg_advisory_xact_lock", {}, Exception("timeout"))

        monkeypatch.setattr(stripe_service, "lock_billing", _times_out)
        fake.add_sub("sub_1", "cus_2")
        assert await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50, "created") == 200
        assert "open_checkouts_not_closed" in caplog.text

    async def test_it_closes_when_the_payers_browser_is_back_before_the_webhook(
        self,
        client: AsyncClient,
        test_user: User,
        partner: User,
        fake: FakeStripe,
    ) -> None:
        fake.add_checkout("cs_mine", status="complete", subscription="sub_1")
        fake.add_checkout("cs_theirs", "cus_2")
        fake.add_sub("sub_1", "cus_1")

        resp = await client.post(
            "/api/billing/checkout/confirm", json={"session_id": "cs_mine"}
        )

        assert resp.status_code == 204
        assert test_user.subscription_status == "active"
        assert fake.checkouts["cs_theirs"]["status"] == "expired"

    async def test_their_first_page_being_opened_meanwhile_closes_too(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_user: User,
        partner: User,
        fake: FakeStripe,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """The member had no Stripe customer when the subscription started: the
        checkout holding their billing lock creates it."""
        test_user.stripe_customer_id = None
        await db_session.flush()
        fake.add_checkout("cs_mine")
        lock = stripe_service.lock_billing

        async def _once_it_is_open(session: AsyncSession, user_id: int) -> None:
            await lock(session, user_id)
            await session.execute(
                text('UPDATE "user" SET stripe_customer_id = :c WHERE id = :id'),
                {"c": "cus_1", "id": user_id},
            )

        monkeypatch.setattr(stripe_service, "lock_billing", _once_it_is_open)
        fake.add_sub("sub_1", "cus_2")
        await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50, "created")
        assert fake.checkouts["cs_mine"]["status"] == "expired"

    async def test_stripe_being_down_does_not_fail_the_webhook(
        self,
        client: AsyncClient,
        partner: User,
        fake: FakeStripe,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        fake.add_checkout("cs_mine")
        fake.stuck_checkout = "cs_mine"
        fake.add_sub("sub_1", "cus_2")
        assert await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50, "created") == 200
        assert partner.subscription_status == "active"

    @pytest.mark.usefixtures("households_on")
    async def test_a_page_already_open_closes_when_they_join(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User, fake: FakeStripe
    ) -> None:
        fake.add_checkout("cs_mine")
        payer = await _member(db_session, None, "payer")
        payer.subscription_status = "active"
        code = await _invite(db_session, payer, test_user.email)

        assert (await client.post(JOIN, json={"code": code})).status_code == 204

        assert fake.checkouts["cs_mine"]["status"] == "expired"
        assert await _access(db_session, test_user) == (payer.email, payer.email)

    async def test_a_page_already_open_closes_when_a_member_gets_free_access(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_user: User,
        fake: FakeStripe,
    ) -> None:
        test_user.is_admin = True
        friend = await _member(db_session, None, "friend")
        other = await _member(db_session, friend.household_id, "other")
        other.stripe_customer_id = "cus_3"
        await db_session.flush()
        fake.add_checkout("cs_3", "cus_3")

        resp = await client.patch(f"/api/admin/users/{friend.id}", json={"is_comped": True})

        assert resp.status_code == 200
        assert fake.checkouts["cs_3"]["status"] == "expired"

    async def test_one_free_trial_per_household(
        self, client: AsyncClient, test_user: User, partner: User, fake: FakeStripe
    ) -> None:
        assert (await client.get("/api/users")).json()["trial_available"] is True
        partner.has_used_trial = True
        partner.subscription_status = "canceled"
        assert (await client.get("/api/users")).json()["trial_available"] is False

        assert (await _checkout(client)).status_code == 200
        [sold] = [kw for name, _, kw in fake.calls if name == "checkout.Session.create"]
        assert "subscription_data" not in sold


    @pytest.mark.parametrize("had_it", ["leaver", "stayer"])
    async def test_a_split_gives_neither_side_a_new_trial(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_user: User,
        partner: User,
        had_it: str,
    ) -> None:
        (test_user if had_it == "leaver" else partner).has_used_trial = True
        await db_session.commit()

        assert (await client.post("/api/household/leave")).status_code == 204

        for user in (test_user, partner):
            await db_session.refresh(user)
            access = await stripe_service.household_access(db_session, user)
            assert (access.shared, stripe_service.trial_available(access)) == (False, False)

    async def test_a_split_leaves_an_unused_trial_alone(
        self, client: AsyncClient, test_user: User, partner: User
    ) -> None:
        assert (await client.post("/api/household/leave")).status_code == 204
        assert (await client.get("/api/users")).json()["trial_available"] is True


class TestTwoWhoPay:
    async def test_it_is_loud_and_nothing_is_cancelled(
        self,
        client: AsyncClient,
        test_user: User,
        partner: User,
        fake: FakeStripe,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        test_user.subscription_status = "active"
        fake.add_sub("sub_2", "cus_2")
        with caplog.at_level(logging.ERROR):
            await _deliver(client, monkeypatch, fake.subs["sub_2"], NOW - 10, "created")
        [record] = [r for r in caplog.records if TWO_PAYERS in r.getMessage()]
        assert str(test_user.id) in record.getMessage()
        assert not {"Subscription.cancel", "Subscription.modify"} & set(fake.names())

    async def test_free_access_beside_a_subscription_is_not_two(
        self,
        client: AsyncClient,
        test_user: User,
        partner: User,
        fake: FakeStripe,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        test_user.is_comped = True
        fake.add_sub("sub_2", "cus_2")
        with caplog.at_level(logging.ERROR):
            await _deliver(client, monkeypatch, fake.subs["sub_2"], NOW - 10, "created")
        assert TWO_PAYERS not in caplog.text


@pytest.mark.usefixtures("households_on")
async def test_a_covered_member_can_invite(
    client: AsyncClient, test_user: User, partner: User
) -> None:
    body = {"email": "x@example.com"}
    assert (await client.post("/api/household/invites", json=body)).status_code == 402
    partner.subscription_status = "active"
    assert (await client.post("/api/household/invites", json=body)).status_code == 201
