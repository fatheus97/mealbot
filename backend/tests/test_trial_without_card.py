"""The free trial without a card: it starts with one request, ends by itself, can be
followed by a subscription whose first payment waits for its end, and is told about
once by mail. Stripe is the in-memory stand-in (fake_stripe), no real calls."""

import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import stripe
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.api import billing
from app.core.config import settings
from app.core.email_normalize import normalize_email
from app.models.db_models import EmailCampaignSend, TrialFingerprint, User
from app.services import stripe_service, trial_guard, trial_mail
from tests import fake_stripe
from tests.fake_stripe import FakeStripe

DAY = 86_400
# stripe ships its exception constructors untyped, hence the ignore.
_DOWN = stripe.APIConnectionError("down")  # type: ignore[no-untyped-call]


@pytest.fixture
def shop(monkeypatch: pytest.MonkeyPatch) -> FakeStripe:
    fake = fake_stripe.install(monkeypatch)
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_price_id", "price_m")
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_y")
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    monkeypatch.setattr(settings, "trial_without_card", True)
    fake.customers.add("cus_1")
    return fake


@pytest.fixture
async def me(shop: FakeStripe, test_user: User, db_session: AsyncSession) -> User:
    test_user.stripe_customer_id = "cus_1"
    db_session.add(test_user)
    await db_session.commit()
    return test_user


def _created(shop: FakeStripe) -> list[dict[str, Any]]:
    return [kw for name, _, kw in shop.calls if name == "Subscription.create"]


async def test_one_request_starts_it_without_a_card(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    profile = (await client.get("/api/users")).json()
    assert (profile["trial_available"], profile["trial_without_card"]) == (True, True)

    assert (await client.post("/api/billing/trial")).status_code == 204

    (asked,) = _created(shop)
    assert asked["trial_period_days"] == settings.trial_period_days
    assert asked["cancel_at_period_end"] is True
    assert asked["trial_settings"] == {"end_behavior": {"missing_payment_method": "cancel"}}
    await db_session.refresh(me)
    assert me.has_used_trial and stripe_service.trial_runs_out(me) and stripe_service.is_entitled(me)
    assert not stripe_service.access_lasts(me)
    profile = (await client.get("/api/users")).json()
    assert (profile["is_subscribed"], profile["cancel_at_period_end"]) == (True, True)
    assert profile["trial_available"] is False


async def test_a_second_tap_starts_nothing_more(client: AsyncClient, me: User, shop: FakeStripe) -> None:
    assert (await client.post("/api/billing/trial")).status_code == 204
    again = await client.post("/api/billing/trial")
    assert again.status_code == 403  # "already had it"; the app reads the profile again
    assert len(_created(shop)) == 1


async def test_a_trial_the_mirror_missed_is_caught_up(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    shop.add_sub("sub_lost", status="trialing", current_period_end=int(time.time()) + 5 * DAY)
    assert (await client.post("/api/billing/trial")).status_code == 409
    assert _created(shop) == []
    await db_session.refresh(me)
    assert me.stripe_subscription_id == "sub_lost" and me.has_used_trial


async def test_one_for_the_account_even_after_it_ended(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    me.has_used_trial, me.subscription_status = True, "canceled"
    await db_session.commit()
    answer = await client.post("/api/billing/trial", headers={"accept-language": "cs"})
    assert answer.status_code == 403 and "zkušební období" in answer.json()["detail"]
    assert _created(shop) == []


async def test_an_open_payment_page_is_closed_first(client: AsyncClient, me: User, shop: FakeStripe) -> None:
    shop.add_checkout("cs_old")
    assert (await client.post("/api/billing/trial")).status_code == 204
    assert shop.checkouts["cs_old"]["status"] == "expired"


async def test_stripe_down_leaves_the_trial_unused(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    shop.fail["Subscription.create"] = _DOWN
    assert (await client.post("/api/billing/trial")).status_code == 502
    await db_session.refresh(me)
    assert not me.has_used_trial and me.subscription_status == "none"


async def test_not_without_a_confirmed_address_nor_when_switched_off(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_without_card", False)
    # Not 409: the app reads that as "you have a subscription".
    assert (await client.post("/api/billing/trial")).status_code == 403
    assert (await client.get("/api/users")).json()["trial_without_card"] is False
    monkeypatch.setattr(settings, "trial_without_card", True)
    me.email_verified_at = None
    await db_session.commit()
    assert (await client.post("/api/billing/trial")).status_code == 403
    assert _created(shop) == []


async def test_free_access_has_nothing_to_start(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    me.is_comped = True
    await db_session.commit()
    assert (await client.post("/api/billing/trial")).status_code == 403
    assert _created(shop) == []


def _somebody(number: int, **fields: Any) -> User:
    email = f"trial{number}@example.com"
    return User(
        email=email, normalized_email=normalize_email(email), hashed_password="h",
        stripe_customer_id=f"cus_t{number}", stripe_subscription_id=f"sub_t{number}", **fields,
    )


async def test_so_many_in_a_day_and_no_more(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    rung: list[str] = []
    monkeypatch.setattr(billing, "alert_owner", lambda kind, body: rung.append(kind))
    monkeypatch.setattr(settings, "trials_without_card_per_day", 2)
    now = datetime.now(UTC)

    def _started(number: int, hours_ago: float) -> TrialFingerprint:
        # No account behind it: deleting one does not make room for the next.
        return TrialFingerprint(
            fingerprint_hash=f"h{number}", first_user_id=-number, created_at=now - timedelta(hours=hours_ago)
        )

    db_session.add_all([_started(1, 1), _started(2, 23), _started(3, 25)])
    await db_session.commit()
    assert (await client.post("/api/billing/trial")).status_code == 503
    assert rung == ["trials-full"] and _created(shop) == []
    await db_session.refresh(me)
    assert not me.has_used_trial

    monkeypatch.setattr(settings, "trials_without_card_per_day", 3)
    assert (await client.post("/api/billing/trial")).status_code == 204


async def test_deleting_the_account_does_not_bring_another(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    gone = TrialFingerprint(fingerprint_hash=stripe_service.address_code(me), first_user_id=-1)
    db_session.add(gone)
    await db_session.commit()
    assert me.normalized_email not in gone.fingerprint_hash
    assert (await client.post("/api/billing/trial")).status_code == 403
    assert _created(shop) == []
    # The page offers a subscription now, not the same trial again.
    assert (await client.get("/api/users")).json()["trial_available"] is False
    # Nor does the payment page, asked first by a tab from before.
    me.has_used_trial = False
    await db_session.commit()
    assert (await client.post("/api/billing/checkout", json={"plan": "monthly"})).status_code == 200
    (asked,) = [kw for name, _, kw in shop.calls if name == "checkout.Session.create"]
    assert "subscription_data" not in asked


async def test_what_is_kept_of_the_address_is_written_with_the_trial(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    code, user_id = stripe_service.address_code(me), me.id
    assert (await client.post("/api/billing/trial")).status_code == 204
    row = (await db_session.execute(select(TrialFingerprint))).scalars().one()
    assert (row.fingerprint_hash, row.first_user_id) == (code, user_id)


async def _in_trial(me: User, session: AsyncSession, shop: FakeStripe, left: timedelta) -> None:
    end = datetime.now(UTC) + left
    shop.add_sub(
        "sub_free", status="trialing", cancel_at_period_end=True, current_period_end=int(end.timestamp()),
        trial_start=int(end.timestamp()) - settings.trial_period_days * DAY,
    )
    me.stripe_subscription_id, me.subscription_status = "sub_free", "trialing"
    me.cancel_at_period_end, me.current_period_end, me.has_used_trial = True, end, True
    session.add(me)
    await session.commit()


@pytest.mark.parametrize(("hours", "days"), [(5 * 24 - 1, 5), (1, 1), (10 * 24 - 0.1, 10)])
async def test_a_subscription_bought_in_it_starts_to_charge_after_it(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession, hours: float, days: int
) -> None:
    await _in_trial(me, db_session, shop, timedelta(hours=hours))
    answer = await client.post("/api/billing/checkout", json={"plan": "annual"})
    assert answer.status_code == 200
    (sent,) = [kw for name, _, kw in shop.calls if name == "checkout.Session.create"]
    assert sent["line_items"] == [{"price": "price_y", "quantity": 1}]
    assert sent["subscription_data"] == {"trial_period_days": days, "metadata": {stripe_service.FOLLOWS_TRIAL: "yes"}}
    # One trial per card is said only where a trial starts.
    assert "custom_text" not in sent


@pytest.mark.parametrize(("hours", "sent"), [(30, 2), (-1, None)])
async def test_bought_cancelled_and_bought_again_adds_no_days(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession, hours: float, sent: int | None
) -> None:
    """Counted from the newest one it would add a day every day, and never charge."""
    await _in_trial(me, db_session, shop, timedelta(hours=hours))
    shop.subs["sub_free"]["status"] = "canceled"
    end = datetime.now(UTC) + timedelta(hours=hours + 20)
    shop.add_sub(
        "sub_second", status="trialing", cancel_at_period_end=True, current_period_end=int(end.timestamp()),
        trial_start=int(time.time()) - DAY, metadata={stripe_service.FOLLOWS_TRIAL: "yes"},
    )
    me.stripe_subscription_id, me.current_period_end = "sub_second", end
    await db_session.commit()
    assert (await client.post("/api/billing/checkout", json={"plan": "monthly"})).status_code == 200
    (asked,) = [kw for name, _, kw in shop.calls if name == "checkout.Session.create"]
    assert (asked.get("subscription_data") or {}).get("trial_period_days") == sent


async def test_once_the_trial_is_over_the_first_payment_is_today(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    await _in_trial(me, db_session, shop, timedelta(hours=-1))
    shop.subs["sub_free"]["status"] = "canceled"
    assert (await client.post("/api/billing/checkout", json={"plan": "monthly"})).status_code == 200
    (sent,) = [kw for name, _, kw in shop.calls if name == "checkout.Session.create"]
    assert "subscription_data" not in sent


async def test_back_from_stripe_the_subscription_takes_over(
    client: AsyncClient, me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    await _in_trial(me, db_session, shop, timedelta(days=5))
    end = int(time.time()) + 5 * DAY
    shop.add_sub(
        "sub_paid", status="trialing", current_period_end=end, metadata={stripe_service.FOLLOWS_TRIAL: "yes"},
        default_payment_method={"card": {"fingerprint": "fp_used_elsewhere"}},
    )
    shop.add_checkout("cs_done", status="complete", subscription="sub_paid")
    # The same card had a trial on another account: they are paying, so it is no matter.
    db_session.add(TrialFingerprint(
        fingerprint_hash=stripe_service.hmac_fingerprint("fp_used_elsewhere"), first_user_id=-1, stripe_customer_id="cus_x",
    ))
    await db_session.commit()

    assert (await client.post("/api/billing/checkout/confirm", json={"session_id": "cs_done"})).status_code == 204

    await db_session.refresh(me)
    assert (me.stripe_subscription_id, me.subscription_status, me.cancel_at_period_end) == ("sub_paid", "trialing", False)
    assert me.trial_refused_subscription_id is None
    assert shop.subs["sub_free"]["status"] == "canceled" and shop.subs["sub_paid"]["status"] == "trialing"


def test_the_one_that_goes_on_counts_while_both_are_there(caplog: pytest.LogCaptureFixture) -> None:
    user = _somebody(1, subscription_status="trialing", cancel_at_period_end=True)
    user.id = 7
    free = {"id": "sub_t1", "status": "trialing", "cancel_at_period_end": True, "created": 2}
    paid = {"id": "sub_new", "status": "trialing", "cancel_at_period_end": False, "created": 1}
    assert stripe_service.apply_listed(user, [free, paid], 10)
    assert user.stripe_subscription_id == "sub_new"
    assert "billing_two_live_subscriptions" not in caplog.text
    assert stripe_service.apply_listed(user, [paid, {**paid, "id": "sub_other"}], 11)
    assert "billing_two_live_subscriptions" in caplog.text


async def test_a_trial_that_could_not_be_ended_asks_for_no_retry(
    me: User, shop: FakeStripe, db_session: AsyncSession
) -> None:
    await _in_trial(me, db_session, shop, timedelta(days=5))
    shop.add_sub("sub_paid", status="trialing", metadata={stripe_service.FOLLOWS_TRIAL: "yes"})
    shop.fail["Subscription.cancel"] = _DOWN
    await trial_guard.capture_and_enforce(db_session, {"customer": "cus_1", "subscription": "sub_paid"})
    assert shop.subs["sub_free"]["status"] == "trialing"  # ends by itself


# --- The mail before the end ---------------------------------------------------

Mails = list[tuple[str, str, str]]


@pytest.fixture
def mails(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> Mails:
    sent: Mails = []

    @asynccontextmanager
    async def _session() -> AsyncIterator[AsyncSession]:
        yield db_session

    async def _send(to: str, subject: str, html: str) -> bool:
        sent.append((to, subject, html))
        return True

    monkeypatch.setattr(trial_mail, "session_factory", _session)
    monkeypatch.setattr(trial_mail, "send_transactional", _send)
    monkeypatch.setattr(trial_mail, "transactional_configured", lambda: True)
    monkeypatch.setattr(trial_mail, "PACE_SECONDS", 0)
    return sent


async def test_told_once_three_days_before(
    me: User, shop: FakeStripe, db_session: AsyncSession, mails: Mails
) -> None:
    me.language, address = "Czech", me.email
    await _in_trial(me, db_session, shop, timedelta(days=4))
    now = datetime.now(UTC)
    assert await trial_mail.remind_ending_trials(now) == 0
    assert await trial_mail.remind_ending_trials(now + timedelta(days=1, minutes=1)) == 1
    assert await trial_mail.remind_ending_trials(now + timedelta(days=2)) == 0
    ((to, subject, html),) = mails
    assert to == address and "končí" in subject and "nic vám nestrhneme" in html
    assert f"{settings.frontend_base_url}/app/settings/subscription" in html
    row = (await db_session.execute(select(EmailCampaignSend))).scalars().one()
    assert row.campaign == trial_mail.CAMPAIGN and row.sent_at is not None


def _change(**fields: Any) -> Callable[[User], None]:
    def _apply(user: User) -> None:
        for name, value in fields.items():
            setattr(user, name, value)
    return _apply


@pytest.mark.parametrize("change", [
    _change(cancel_at_period_end=False),  # they have subscribed
    _change(subscription_status="canceled"),
    _change(is_active=False),
    _change(is_comped=True),
    _change(email_verified_at=None),  # changed it, perhaps to somebody else's
    _change(current_period_end=datetime.now(UTC) - timedelta(hours=1)),
])
async def test_nobody_else_gets_it(
    me: User, shop: FakeStripe, db_session: AsyncSession, mails: Mails, change: Callable[[User], None]
) -> None:
    await _in_trial(me, db_session, shop, timedelta(days=2))
    change(me)
    await db_session.commit()
    assert await trial_mail.remind_ending_trials(datetime.now(UTC)) == 0 and mails == []


async def test_not_to_somebody_whose_household_pays(
    me: User, shop: FakeStripe, db_session: AsyncSession, mails: Mails
) -> None:
    await _in_trial(me, db_session, shop, timedelta(days=2))
    payer = _somebody(1, subscription_status="active", household_id=me.household_id)
    db_session.add(payer)
    await db_session.commit()
    assert await trial_mail.remind_ending_trials(datetime.now(UTC)) == 0 and mails == []


async def test_who_cancelled_a_trial_with_a_card_knows_already(
    me: User, shop: FakeStripe, db_session: AsyncSession, mails: Mails
) -> None:
    await _in_trial(me, db_session, shop, timedelta(days=2))
    shop.subs["sub_free"]["default_payment_method"] = {"card": {}}
    assert await trial_mail.remind_ending_trials(datetime.now(UTC)) == 0 and mails == []


async def test_stripe_down_waits_for_the_next_evening(
    me: User, shop: FakeStripe, db_session: AsyncSession, mails: Mails
) -> None:
    await _in_trial(me, db_session, shop, timedelta(days=2))
    shop.fail["Subscription.retrieve"] = _DOWN
    assert await trial_mail.remind_ending_trials(datetime.now(UTC)) == 0
    shop.fail.clear()
    assert await trial_mail.remind_ending_trials(datetime.now(UTC)) == 1
