"""One person never holds two live subscriptions, and never loses access because
one of two ended.

Through the real endpoints: ``/billing/checkout`` (which asks Stripe before it
sells) and ``/billing/webhook`` (which keeps the local mirror). Stripe is the
in-memory ``fake_stripe``; nothing here may cancel or refund on its own.
"""

import logging
import time
from typing import Any

import pytest
import stripe
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.db_models import User
from app.services import stripe_service
from tests import fake_stripe
from tests.fake_stripe import FakeStripe

NOW = int(time.time())
LATER = NOW + 30 * 86_400
TWO_LIVE = "billing_two_live_subscriptions"


@pytest.fixture
async def fake(
    monkeypatch: pytest.MonkeyPatch, test_user: User, db_session: AsyncSession
) -> FakeStripe:
    fake = fake_stripe.install(monkeypatch)
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_price_id", "price_m")
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_y")
    fake.customers.add("cus_1")
    test_user.stripe_customer_id = "cus_1"
    await db_session.flush()
    return fake


def _down() -> Exception:
    return stripe.APIConnectionError("down")  # type: ignore[no-untyped-call]


# --------------------------------------------------------------------------- #
# Checkout
# --------------------------------------------------------------------------- #
async def _checkout(client: AsyncClient, plan: str = "monthly", lang: str = "en") -> Response:
    return await client.post(
        "/api/billing/checkout", json={"plan": plan}, headers={"accept-language": lang}
    )


def _created(fake: FakeStripe) -> int:
    return fake.names().count("checkout.Session.create")


@pytest.mark.parametrize("status", ["trialing", "active", "past_due", "unpaid"])
async def test_checkout_refuses_while_a_subscription_is_live_at_stripe(
    client: AsyncClient, test_user: User, fake: FakeStripe, status: str
) -> None:
    # The mirror knows nothing of it: its webhook is late, or was lost.
    fake.add_sub("sub_1", status=status, current_period_end=LATER)

    resp = await _checkout(client)

    assert resp.status_code == 409
    assert resp.json()["detail"] == (
        "You already have a subscription, so we did not start another one."
    )
    assert _created(fake) == 0
    # The app reads the profile next, and has to find the subscription there.
    profile = (await client.get("/api/users")).json()
    assert profile["subscription_status"] == status
    assert profile["is_subscribed"] is (status != "unpaid")
    assert test_user.stripe_subscription_id == "sub_1"
    assert "Subscription.cancel" not in fake.names()


async def test_checkout_refusal_is_in_czech_for_a_czech_reader(
    client: AsyncClient, fake: FakeStripe
) -> None:
    fake.add_sub("sub_1")
    resp = await _checkout(client, lang="cs")
    assert resp.json()["detail"] == "Předplatné už máte, proto jsme další nezačali."


@pytest.mark.parametrize("status", ["canceled", "incomplete", "incomplete_expired"])
async def test_checkout_starts_when_nothing_is_live(
    client: AsyncClient, fake: FakeStripe, status: str
) -> None:
    fake.add_sub("sub_old", status=status)
    resp = await _checkout(client)
    assert resp.status_code == 200
    assert _created(fake) == 1


@pytest.mark.parametrize(
    "call", ["checkout.Session.list", "checkout.Session.expire", "Subscription.list"]
)
async def test_checkout_does_not_sell_blind(
    client: AsyncClient, fake: FakeStripe, call: str
) -> None:
    fake.add_checkout("cs_old")
    fake.fail[call] = _down()
    resp = await _checkout(client)
    assert resp.status_code == 502
    assert resp.json()["detail"] == "Could not start checkout."
    assert _created(fake) == 0


async def test_a_second_checkout_closes_the_first(client: AsyncClient, fake: FakeStripe) -> None:
    first = (await _checkout(client, "monthly")).json()["url"]
    second = (await _checkout(client, "annual")).json()["url"]
    assert first != second
    assert {c["url"]: c["status"] for c in fake.checkouts.values()} == {
        first: "expired", second: "open",
    }


async def test_a_double_click_opens_one_checkout(client: AsyncClient, fake: FakeStripe) -> None:
    """The second click must not close the page the first one is opening."""
    first = await _checkout(client)
    second = await _checkout(client)
    assert first.json() == second.json()
    assert _created(fake) == 1
    assert [c["status"] for c in fake.checkouts.values()] == ["open"]


async def test_an_open_checkout_is_not_reused_when_it_sells_something_else(
    client: AsyncClient, test_user: User, db_session: AsyncSession, fake: FakeStripe
) -> None:
    await _checkout(client)
    test_user.has_used_trial = True  # its page still promises a trial
    await db_session.commit()
    await _checkout(client)
    assert [c["status"] for c in fake.checkouts.values()] == ["expired", "open"]


async def test_an_open_checkout_is_not_reused_just_before_it_runs_out(
    client: AsyncClient, fake: FakeStripe
) -> None:
    await _checkout(client)
    fake.checkouts["cs_1"]["expires_at"] = int(time.time()) + 60
    await _checkout(client)
    assert [c["status"] for c in fake.checkouts.values()] == ["expired", "open"]


async def test_a_checkout_paid_while_the_next_one_starts_is_seen(
    client: AsyncClient, fake: FakeStripe
) -> None:
    """The customer pays in the first tab just as the second asks for its page."""
    await _checkout(client, "monthly")

    def _pay(cs_id: str) -> None:
        fake.checkouts[cs_id]["status"] = "complete"
        fake.add_sub("sub_1", status="trialing")

    fake.before["checkout.Session.expire"] = _pay
    resp = await _checkout(client, "annual")
    assert resp.status_code == 409
    assert _created(fake) == 1


async def test_a_live_subscription_also_closes_a_checkout_that_would_be_reused(
    client: AsyncClient, fake: FakeStripe
) -> None:
    await _checkout(client)
    fake.add_sub("sub_1")  # e.g. made by hand in the Stripe Dashboard
    resp = await _checkout(client)
    assert resp.status_code == 409
    assert [c["status"] for c in fake.checkouts.values()] == ["expired"]


# --------------------------------------------------------------------------- #
# The mirror
# --------------------------------------------------------------------------- #
async def _deliver(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    sub: dict[str, Any],
    created: int,
    kind: str = "updated",
) -> int:
    event = stripe.Event.construct_from(
        {
            "id": "evt", "object": "event", "type": f"customer.subscription.{kind}",
            "created": created, "data": {"object": dict(sub)},
        },
        "sk_test",
    )
    monkeypatch.setattr(stripe_service, "construct_event", lambda payload, sig: event)
    resp = await client.post(
        "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
    )
    return resp.status_code


def _mirrored(user: User) -> tuple[str | None, str]:
    return user.stripe_subscription_id, user.subscription_status


async def test_one_subscription_needs_no_call_to_stripe(
    client: AsyncClient, test_user: User, fake: FakeStripe, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake.add_sub("sub_1", status="trialing")
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50, "created")
    fake.subs["sub_1"]["status"] = "active"
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 40)
    # The next one, after it has ended, is ordinary too.
    test_user.subscription_status = "canceled"
    fake.add_sub("sub_2")
    await _deliver(client, monkeypatch, fake.subs["sub_2"], NOW - 30, "created")
    assert _mirrored(test_user) == ("sub_2", "active")
    assert fake.calls == []


@pytest.mark.parametrize(
    ("kind", "status"),
    [("deleted", "canceled"), ("updated", "unpaid"), ("updated", "incomplete_expired")],
)
async def test_another_subscription_ending_leaves_the_running_one(
    client: AsyncClient,
    test_user: User,
    fake: FakeStripe,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    status: str,
) -> None:
    fake.add_sub("sub_paid", current_period_end=LATER)
    fake.add_sub("sub_trial", status=status, current_period_end=NOW)
    await _deliver(client, monkeypatch, fake.subs["sub_paid"], NOW - 50)
    for _ in range(2):  # and a replay changes nothing
        assert await _deliver(client, monkeypatch, fake.subs["sub_trial"], NOW - 10, kind) == 200
        assert _mirrored(test_user) == ("sub_paid", "active")


@pytest.mark.parametrize(("kind", "status"), [("deleted", "canceled"), ("updated", "unpaid")])
async def test_the_mirrored_one_ending_moves_to_the_one_that_runs(
    client: AsyncClient,
    test_user: User,
    fake: FakeStripe,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    status: str,
) -> None:
    fake.add_sub("sub_trial", status="trialing", current_period_end=NOW)
    await _deliver(client, monkeypatch, fake.subs["sub_trial"], NOW - 50)
    fake.add_sub("sub_paid", status="past_due", current_period_end=LATER)
    fake.subs["sub_trial"]["status"] = status

    assert await _deliver(client, monkeypatch, fake.subs["sub_trial"], NOW - 10, kind) == 200

    assert _mirrored(test_user) == ("sub_paid", "past_due")
    assert test_user.current_period_end is not None
    assert int(test_user.current_period_end.timestamp()) == LATER
    # An older word about it, late or replayed, is not news: Stripe was just asked.
    stale = {**fake.subs["sub_paid"], "status": "incomplete"}
    await _deliver(client, monkeypatch, stale, NOW - 5)
    assert _mirrored(test_user) == ("sub_paid", "past_due")


async def test_the_newest_running_one_is_taken(
    client: AsyncClient, test_user: User, fake: FakeStripe, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake.add_sub("sub_1")
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50)
    fake.add_sub("sub_older", created=NOW - 900)
    fake.add_sub("sub_newer", created=NOW - 800)
    fake.add_sub("sub_unpaid", status="unpaid", created=NOW - 700)
    fake.subs["sub_1"]["status"] = "canceled"
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 10, "deleted")
    assert _mirrored(test_user) == ("sub_newer", "active")


async def test_the_last_one_ending_ends_access(
    client: AsyncClient, test_user: User, fake: FakeStripe, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake.add_sub("sub_1")
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50)
    fake.subs["sub_1"]["status"] = "canceled"
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 10, "deleted")
    assert _mirrored(test_user) == ("sub_1", "canceled")
    # Its last "active" arrives after the end: access stays closed.
    await _deliver(client, monkeypatch, {**fake.subs["sub_1"], "status": "active"}, NOW - 20)
    assert _mirrored(test_user) == ("sub_1", "canceled")


async def test_an_end_that_never_arrived_does_not_leave_access_open(
    client: AsyncClient, test_user: User, fake: FakeStripe, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The mirror still says sub_1 runs; Stripe, asked because sub_2 ended, says
    nothing does."""
    fake.add_sub("sub_1")
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50)
    fake.subs["sub_1"]["status"] = "canceled"
    fake.add_sub("sub_2", status="canceled")
    await _deliver(client, monkeypatch, fake.subs["sub_2"], NOW - 10, "deleted")
    assert test_user.subscription_status == "canceled"


@pytest.mark.parametrize("status", ["trialing", "past_due"])
async def test_two_live_ones_are_logged_for_the_owner_and_left_alone(
    client: AsyncClient,
    test_user: User,
    fake: FakeStripe,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    status: str,
) -> None:
    fake.add_sub("sub_1", status=status)
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50)
    fake.add_sub("sub_2")
    with caplog.at_level(logging.ERROR):
        assert await _deliver(client, monkeypatch, fake.subs["sub_2"], NOW - 10, "created") == 200
    [record] = [r for r in caplog.records if TWO_LIVE in r.getMessage()]
    assert f"sub_1={status}" in record.getMessage()
    assert "sub_2=active" in record.getMessage()
    # Which one to refund is a person's decision.
    assert set(fake.names()) == {"Subscription.list"}
    # The paid one shows, not the trial (less AI) or the failed card beside it.
    assert _mirrored(test_user) == ("sub_2", "active")
    # Once both are paid, it stays with the one it shows.
    fake.subs["sub_1"].update(status="active", created=NOW)
    for _ in range(2):
        await _deliver(client, monkeypatch, fake.subs["sub_1"], LATER)
        assert _mirrored(test_user) == ("sub_2", "active")


async def test_two_live_ones_are_logged_when_their_events_swap(
    client: AsyncClient,
    test_user: User,
    fake: FakeStripe,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Two tabs each finish a Checkout, and the second one's event comes first."""
    fake.add_sub("sub_1", status="trialing")
    fake.add_sub("sub_2", status="trialing")
    await _deliver(client, monkeypatch, fake.subs["sub_2"], NOW - 10, "created")
    with caplog.at_level(logging.ERROR):
        await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 12, "created")
    assert TWO_LIVE in caplog.text
    assert _mirrored(test_user) == ("sub_2", "trialing")


async def test_a_second_one_is_no_error_once_the_first_has_ended(
    client: AsyncClient,
    test_user: User,
    fake: FakeStripe,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The new subscription's event overtakes the old one's end."""
    fake.add_sub("sub_1")
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50)
    fake.subs["sub_1"]["status"] = "canceled"
    fake.add_sub("sub_2")
    with caplog.at_level(logging.ERROR):
        await _deliver(client, monkeypatch, fake.subs["sub_2"], NOW - 10, "created")
        await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 20, "deleted")
    assert _mirrored(test_user) == ("sub_2", "active")
    assert TWO_LIVE not in caplog.text


async def test_stripe_is_asked_again_when_it_does_not_answer(
    client: AsyncClient, test_user: User, fake: FakeStripe, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake.add_sub("sub_1")
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50)
    fake.add_sub("sub_2")
    fake.subs["sub_1"]["status"] = "canceled"
    fake.fail["Subscription.list"] = _down()
    # Not an ACK: Stripe delivers it again.
    assert await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 10, "deleted") == 503
    assert _mirrored(test_user) == ("sub_1", "active")
    fake.fail.clear()
    assert await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 10, "deleted") == 200
    assert _mirrored(test_user) == ("sub_2", "active")


async def test_a_customer_deleted_at_stripe_still_ends(
    client: AsyncClient, test_user: User, fake: FakeStripe, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake.add_sub("sub_1")
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50)
    fake.subs["sub_1"]["status"] = "canceled"
    fake.customers.clear()
    assert await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 10, "deleted") == 200
    assert _mirrored(test_user) == ("sub_1", "canceled")


async def test_a_refused_trial_is_never_taken_up(
    client: AsyncClient, test_user: User, fake: FakeStripe, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Stripe can still list it as trialing while Gate B's cancel goes through."""
    fake.add_sub("sub_1")
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 50)
    fake.add_sub("sub_refused", status="trialing")
    test_user.trial_refused_subscription_id = "sub_refused"
    fake.subs["sub_1"]["status"] = "canceled"
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 10, "deleted")
    assert _mirrored(test_user) == ("sub_1", "canceled")


async def test_a_stale_event_does_not_call_stripe(
    client: AsyncClient, test_user: User, fake: FakeStripe, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake.add_sub("sub_1")
    await _deliver(client, monkeypatch, fake.subs["sub_1"], NOW - 10)
    old = {**fake.subs["sub_1"], "id": "sub_0", "status": "canceled"}
    assert await _deliver(client, monkeypatch, old, NOW - 50, "deleted") == 200
    assert _mirrored(test_user) == ("sub_1", "active")
    assert fake.calls == []
