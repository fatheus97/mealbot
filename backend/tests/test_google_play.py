"""Google Play as the third source of entitlement.

Through the real endpoints and Google's own login library; see fake_google for
what is not real.
"""

import asyncio
import importlib.util
import json
import logging
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from itertools import chain, repeat
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest
import requests
from httpx import AsyncClient, Response
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlmodel import col, delete, select

from app.core.config import Settings, settings
from app.core.email_normalize import normalize_email
from app.models.db_models import AdminAuditLog, GoogleCountryRule, GoogleOrder, User
from app.scripts.google_books import _arguments, set_rule
from app.services import google_play_service, stripe_service, usage_budget
from app.services.google_play_service import GoogleState, GoogleStatus
from app.services.revenue_service import EU_COUNTRIES
from tests import fake_google, fake_stripe
from tests.conftest import TEST_EMAIL, TEST_PASSWORD
from tests.fake_google import (
    ANNUAL,
    MONTHLY,
    PRODUCT,
    TOKEN,
    FakeGoogle,
    Payload,
    about,
    bearer,
    renewed,
    voided,
)
from tests.test_household_eaters import _member

PURCHASE = "/api/billing/google/purchase"
NOTIFICATIONS = "/api/billing/google/notifications"
OTHER_TOKEN = "purchase-token/2"
DAY = timedelta(days=1)


@pytest.fixture
def google(monkeypatch: pytest.MonkeyPatch) -> FakeGoogle:
    return fake_google.install(monkeypatch)


@pytest.fixture
async def other(db_session: AsyncSession) -> User:
    user = User(
        email="other@example.com",
        normalized_email=normalize_email("other@example.com"),
        hashed_password="x",
        email_verified_at=datetime.now(UTC),
    )
    db_session.add(user)
    await db_session.flush()
    return user


async def _post(client: AsyncClient, token: str = TOKEN, move: bool = False) -> Response:
    return await client.post(PURCHASE, json={"purchase_token": token, "move": move})


async def _notify(
    client: AsyncClient, body: Payload | None = None, headers: dict[str, str] | None = None
) -> Response:
    return await client.post(
        NOTIFICATIONS,
        json=renewed() if body is None else body,
        headers=bearer() if headers is None else headers,
    )


async def _profile(client: AsyncClient) -> dict[str, Any]:
    body: dict[str, Any] = (await client.get("/api/users")).json()
    return body


# --- Off until configured ---


async def test_without_google_in_the_settings_neither_route_exists(
    unauthed_client: AsyncClient,
) -> None:
    for path, body in ((PURCHASE, {"purchase_token": "x" * 10}), (NOTIFICATIONS, renewed())):
        resp = await unauthed_client.post(path, json=body)
        assert (resp.status_code, resp.json()) == (404, {"detail": "Not Found"})


@pytest.mark.parametrize(
    "missing",
    [
        "google_play_package_name",
        "google_play_product_id",
        "google_play_base_plan_monthly",
        "google_play_service_account",
        "google_play_push_audience",
        "google_play_push_email",
    ],
)
async def test_one_missing_value_keeps_it_off(
    client: AsyncClient, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch, missing: str
) -> None:
    monkeypatch.setattr(settings, missing, None)
    google.purchase()
    assert (await _post(client)).status_code == 404
    assert (await _notify(client)).status_code == 404
    assert (await _profile(client))["google_account_token"] is None


def test_blank_values_in_the_env_file_read_as_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("PACKAGE_NAME", "SERVICE_ACCOUNT", "PUSH_EMAIL", "TEST_USER_ID"):
        monkeypatch.setenv(f"GOOGLE_PLAY_{name}", " ")
    loaded = Settings(secret_key=settings.secret_key, database_url=settings.database_url)
    assert loaded.google_play_package_name is None
    assert loaded.google_play_service_account is None
    assert loaded.google_play_push_email is None
    assert loaded.google_play_test_user_id is None


# --- A purchase ---


async def test_a_purchase_gives_access_at_once_and_is_acknowledged(
    client: AsyncClient, test_user: User, google: FakeGoogle
) -> None:
    before = await _profile(client)
    assert before["is_subscribed"] is False
    assert before["google_subscription"] is None
    assert before["google_account_token"] == str(test_user.google_account_token)
    assert (before["google_product_id"], before["google_base_plan_ids"]) == (
        PRODUCT, [MONTHLY, ANNUAL]
    )

    google.purchase(account=test_user.google_account_token, plan=ANNUAL, ends_in=365 * DAY)
    assert (await _post(client)).status_code == 204
    assert google.acknowledged == [TOKEN]

    after = await _profile(client)
    assert after["is_subscribed"] is True
    # Nothing more to sell.
    assert after["google_account_token"] is None
    assert (after["google_product_id"], after["google_base_plan_ids"]) == (None, [])
    shown = after["google_subscription"]
    assert (shown["plan"], shown["will_renew"], shown["payment_failed"]) == ("annual", True, False)
    left = datetime.fromisoformat(shown["expires_at"]) - datetime.now(UTC)
    assert 364 * DAY < left < 366 * DAY
    assert stripe_service.is_paying(test_user)

    # The app posts it at every launch. Once acknowledged is enough.
    assert (await _post(client)).status_code == 204
    assert google.acknowledged == [TOKEN]


async def test_one_that_waits_for_its_payment_gives_nothing_yet(
    client: AsyncClient, test_user: User, google: FakeGoogle
) -> None:
    google.purchase(state="PENDING", account=test_user.google_account_token, lineItems=[])
    assert (await _post(client)).status_code == 202
    assert (await _notify(client)).status_code == 200
    assert google.acknowledged == []
    assert test_user.google_purchase_token is None

    google.purchase(account=test_user.google_account_token)
    assert (await _notify(client, renewed(kind=4))).status_code == 200
    assert google.acknowledged == [TOKEN]
    assert google_play_service.has_access(test_user)


@pytest.mark.parametrize(
    "named", [None, "somebody", str(uuid4())], ids=["no-name", "junk", "unknown"]
)
async def test_a_purchase_without_our_name_goes_to_whoever_posts_it(
    client: AsyncClient, test_user: User, google: FakeGoogle, named: str | None
) -> None:
    google.purchase(account=named)
    assert (await _post(client)).status_code == 204
    assert test_user.google_purchase_token == TOKEN


async def test_a_session_is_needed(unauthed_client: AsyncClient, google: FakeGoogle) -> None:
    google.purchase()
    assert (await _post(unauthed_client)).status_code == 401


# --- Google does not know it, or does not answer ---


@pytest.mark.parametrize("status", [400, 404, 410])
async def test_a_purchase_google_does_not_know_is_refused(
    client: AsyncClient, test_user: User, google: FakeGoogle, status: int
) -> None:
    google.status = status
    resp = await _post(client)
    assert (resp.status_code, resp.json()["detail"]) == (
        400, "Google Play did not confirm this purchase."
    )
    # A notification about it would come back for a week.
    assert (await _notify(client)).status_code == 200
    assert test_user.google_purchase_token is None


@pytest.mark.parametrize("status", [401, 403, 429, 500, 503])
async def test_a_refusal_to_answer_is_not_a_verdict(
    client: AsyncClient, google: FakeGoogle, status: int
) -> None:
    google.purchase()
    google.status = status
    assert (await _post(client)).status_code == 502
    assert (await _notify(client)).status_code == 503
    google.status = None
    assert (await _post(client)).status_code == 204


async def test_a_line_that_is_down_never_puts_the_purchase_in_the_log(
    client: AsyncClient, google: FakeGoogle, caplog: pytest.LogCaptureFixture
) -> None:
    # What requests really says, with the whole address in it.
    google.error = requests.ConnectionError(f"Max retries exceeded with url: /tokens/{TOKEN}")
    with caplog.at_level(logging.DEBUG):
        assert (await _post(client)).status_code == 502
    assert "google_purchase_not_settled" in caplog.text
    assert "ConnectionError" in caplog.text
    assert TOKEN not in caplog.text


@pytest.mark.parametrize(
    "broken",
    [
        {"subscriptionState": "SUBSCRIPTION_STATE_SOMETHING_NEW"},
        {"subscriptionState": None},
        {"lineItems": []},
        {"lineItems": [{"productId": "another", "expiryTime": "2030-01-01T00:00:00Z"}]},
        {"lineItems": [{"productId": PRODUCT}]},
    ],
)
async def test_an_answer_we_cannot_use_is_asked_for_again(
    client: AsyncClient, test_user: User, google: FakeGoogle, broken: Payload
) -> None:
    google.purchase(**broken)  # type: ignore[arg-type]
    assert (await _post(client)).status_code == 502
    assert (await _notify(client)).status_code == 503
    assert test_user.google_purchase_token is None
    assert google.acknowledged == []


@pytest.mark.parametrize("key_file", ["not json", "{}", '{"type": "service_account"}'])
async def test_an_unusable_key_file_is_our_problem(
    client: AsyncClient, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch, key_file: str
) -> None:
    monkeypatch.setattr(settings, "google_play_service_account", key_file)
    google.purchase()
    assert (await _post(client)).status_code == 502


# --- Acknowledging ---


async def test_access_stands_when_the_acknowledgement_fails_and_it_is_tried_again(
    client: AsyncClient, test_user: User, google: FakeGoogle
) -> None:
    google.purchase(account=test_user.google_account_token)
    google.ack_status = 500
    assert (await _post(client)).status_code == 502
    assert (await _profile(client))["is_subscribed"] is True
    assert (await _notify(client)).status_code == 503  # so Pub/Sub sends it again
    google.ack_status = None
    assert (await _notify(client)).status_code == 200
    assert google.acknowledged == [TOKEN]


async def test_a_second_acknowledgement_that_google_refuses_is_fine(
    client: AsyncClient, test_user: User, google: FakeGoogle
) -> None:
    google.purchase(account=test_user.google_account_token)
    google.ack_status = 400

    def acknowledged_meanwhile() -> None:
        if google.reads == 2:
            google.purchase(account=test_user.google_account_token, acknowledged=True)

    google.before_answer = acknowledged_meanwhile
    assert (await _post(client)).status_code == 204


async def test_a_purchase_nobody_here_has_is_not_acknowledged(
    client: AsyncClient, google: FakeGoogle, caplog: pytest.LogCaptureFixture
) -> None:
    # So Google gives the money back.
    google.purchase(account=uuid4())
    with caplog.at_level(logging.WARNING):
        assert (await _notify(client)).status_code == 200
    assert "google_sync_no_account test=False status=active renews=True" in caplog.text
    assert google.acknowledged == []


# --- What each state means ---


@pytest.mark.parametrize(
    ("state", "ends_in", "renews", "access", "live"),
    [
        ("ACTIVE", DAY, True, True, True),
        ("ACTIVE", -DAY, True, True, True),  # Google tries the card again and says nothing yet
        ("ACTIVE", -3 * DAY, True, False, True),
        ("ACTIVE", -DAY, False, False, False),
        ("CANCELED", DAY, False, True, True),
        ("CANCELED", -DAY, False, False, False),
        ("IN_GRACE_PERIOD", DAY, True, True, True),
        ("IN_GRACE_PERIOD", -29 * DAY, True, True, True),  # its end moved on since
        ("IN_GRACE_PERIOD", -31 * DAY, True, False, True),
        ("ON_HOLD", -DAY, True, False, True),
        ("ON_HOLD", -90 * DAY, True, False, True),  # declined at the end of a long pause
        ("PAUSED", -80 * DAY, True, False, True),
        ("EXPIRED", -DAY, False, False, False),
        ("EXPIRED", DAY, False, False, False),  # refunded in the middle of the period
    ],
)
async def test_access_follows_googles_state(
    client: AsyncClient,
    test_user: User,
    google: FakeGoogle,
    monkeypatch: pytest.MonkeyPatch,
    state: str,
    ends_in: timedelta,
    renews: bool,
    access: bool,
    live: bool,
) -> None:
    google.purchase(state=state, ends_in=ends_in, renews=renews)
    assert (await _post(client)).status_code == 204
    profile = await _profile(client)
    assert profile["is_subscribed"] is access
    assert (profile["google_subscription"] is not None) is live
    assert (profile["google_account_token"] is None) is live
    assert stripe_service.has_live_subscription(test_user) is live
    assert google_play_service.will_charge(test_user) is (live and renews)

    stripe = fake_stripe.install(monkeypatch)
    monkeypatch.setattr(settings, "stripe_price_id", "price_m")
    if live:
        resp = await client.post("/api/billing/checkout", json={})
        assert (resp.status_code, "through Google Play" in resp.json()["detail"]) == (409, True)
        assert stripe.names() == []


async def test_the_plan_that_comes_at_the_next_renewal_is_not_the_plan_yet(
    client: AsyncClient, google: FakeGoogle
) -> None:
    # The current one does not renew any more, the coming one will.
    google.purchase(plan=ANNUAL, renews=False)
    items = google.purchases[TOKEN]["lineItems"]
    assert isinstance(items, list)
    items.append({
        "productId": PRODUCT,
        "offerDetails": {"basePlanId": MONTHLY},
        "autoRenewingPlan": {"autoRenewEnabled": True},
    })
    assert (await _post(client)).status_code == 204
    shown = (await _profile(client))["google_subscription"]
    assert (shown["plan"], shown["will_renew"]) == ("annual", True)


# --- Who may send a notification ---


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Authorization": "Bearer junk"},
        {"Authorization": "Bearer "},
        {"Authorization": bearer()["Authorization"].replace("Bearer", "Basic")},
        bearer(aud="https://example.com/another"),
        bearer(email="stranger@example.iam.gserviceaccount.com"),
        bearer(email_verified=False),
        bearer(iss="https://example.com"),
        bearer(iat=1_700_000_000, exp=1_700_003_600),
        bearer(signed_by="a stranger"),
        bearer(alg="ES256"),
    ],
    ids=[
        "none", "junk", "empty", "scheme", "audience", "sender", "unverified", "issuer",
        "expired", "forged", "algorithm",
    ],
)
async def test_a_notification_from_anybody_else_is_refused(
    client: AsyncClient, test_user: User, google: FakeGoogle, headers: dict[str, str]
) -> None:
    google.purchase(account=test_user.google_account_token)
    assert (await _notify(client, headers=headers)).status_code == 401
    assert google.reads == 0
    assert test_user.google_purchase_token is None


async def test_what_is_not_even_addressed_to_us_does_not_get_as_far_as_google(
    client: AsyncClient, google: FakeGoogle
) -> None:
    await _notify(client, headers=bearer(signed_by="a stranger", aud="https://example.com/x"))
    assert google.key_requests == 0


async def test_a_notification_we_cannot_check_now_comes_again(
    client: AsyncClient, google: FakeGoogle
) -> None:
    google.purchase()
    google.error = requests.ConnectionError("down")
    assert (await _notify(client)).status_code == 503


@pytest.mark.parametrize(
    "body",
    [
        about({"testNotification": {"version": "1.0"}}),
        about({"oneTimeProductNotification": {"purchaseToken": TOKEN, "sku": "x"}}),
        about({"voidedPurchaseNotification": {"purchaseToken": TOKEN, "productType": 2}}),
        about({"subscriptionNotification": {"purchaseToken": TOKEN}}, package="com.example.x"),
        about({"subscriptionNotification": {}}),
        {"message": {"data": "%%%", "messageId": "1"}},
        {"message": {"messageId": "1"}},
    ],
    ids=["test", "one-time", "voided-one-time", "other-app", "no-token", "not-base64", "empty"],
)
async def test_notifications_about_nothing_of_ours_are_acknowledged(
    client: AsyncClient, google: FakeGoogle, body: Payload
) -> None:
    google.purchase()
    assert (await _notify(client, body)).status_code == 200
    assert google.reads == 0


async def test_a_refund_takes_access_away(
    client: AsyncClient, test_user: User, google: FakeGoogle
) -> None:
    google.purchase()
    await _post(client)
    google.purchase(state="EXPIRED", renews=False, acknowledged=True)
    voided = about({
        "voidedPurchaseNotification": {
            "purchaseToken": TOKEN, "orderId": "GPA.1", "productType": 1, "refundType": 1
        }
    })
    assert (await _notify(client, voided)).status_code == 200
    assert (await _profile(client))["is_subscribed"] is False


async def test_a_renewal_on_a_deactivated_account_is_loud(
    client: AsyncClient,
    db_session: AsyncSession,
    other: User,
    google: FakeGoogle,
    caplog: pytest.LogCaptureFixture,
) -> None:
    google.purchase(account=other.google_account_token)
    other.is_active = False
    await db_session.flush()
    assert (await _notify(client)).status_code == 200
    assert f"google_sync_inactive_user_renewing user_id={other.id}" in caplog.text


# --- Answers out of order ---


def _clock(monkeypatch: pytest.MonkeyPatch, *times: float) -> None:
    ticks = chain(times, repeat(times[-1]))
    monkeypatch.setattr(google_play_service, "time", SimpleNamespace(time=lambda: next(ticks)))


async def test_an_answer_older_than_the_stored_one_is_asked_for_again(
    client: AsyncClient, test_user: User, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    google.purchase()
    _clock(monkeypatch, 2000, 1000, 3000)
    await _post(client)
    google.purchase(state="EXPIRED", acknowledged=True)
    assert (await _notify(client)).status_code == 200
    assert google.reads == 3
    assert (test_user.google_status, test_user.google_asked_ms) == ("expired", 3_000_000)


async def test_one_that_stays_older_is_not_settled(
    client: AsyncClient, test_user: User, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    google.purchase()
    _clock(monkeypatch, 2000, 1000)
    await _post(client)
    google.purchase(state="EXPIRED", acknowledged=True)
    assert (await _notify(client)).status_code == 503
    assert test_user.google_status == "active"


# --- A new token for the same subscription ---


async def test_a_plan_change_replaces_the_old_token(
    client: AsyncClient, test_user: User, google: FakeGoogle, caplog: pytest.LogCaptureFixture
) -> None:
    google.purchase()
    await _post(client)
    google.purchase(OTHER_TOKEN, plan=ANNUAL, linkedPurchaseToken=TOKEN)
    google.purchase(state="EXPIRED", acknowledged=True, account=test_user.google_account_token)
    assert (await _post(client, OTHER_TOKEN)).status_code == 204
    # The old one ends now, and its last word changes nothing.
    assert (await _notify(client, renewed(TOKEN, 13))).status_code == 200
    assert test_user.google_purchase_token == OTHER_TOKEN
    assert (await _profile(client))["google_subscription"]["plan"] == "annual"
    assert google.acknowledged == [TOKEN, OTHER_TOKEN]
    assert "google_two_subscriptions" not in caplog.text


async def test_bought_again_in_google_play_itself_it_finds_its_account(
    client: AsyncClient, test_user: User, other: User, google: FakeGoogle
) -> None:
    google.purchase()
    await _post(client)
    google.purchase(state="EXPIRED", ends_in=-DAY, acknowledged=True)
    await _notify(client)
    assert not google_play_service.has_access(test_user)
    google.purchase(OTHER_TOKEN, outOfAppPurchaseContext={"expiredPurchaseToken": TOKEN})
    assert (await _notify(client, renewed(OTHER_TOKEN, 4))).status_code == 200
    assert google_play_service.has_access(test_user)
    # The other way Google names it.
    google.purchase(
        "purchase-token/3",
        outOfAppPurchaseContext={
            "expiredPurchaseToken": "purchase-token/0",
            "expiredExternalAccountIdentifiers": {
                "obfuscatedExternalAccountId": str(other.google_account_token)
            },
        },
    )
    assert (await _notify(client, renewed("purchase-token/3", 4))).status_code == 200
    assert google_play_service.has_access(other)


async def test_a_plan_change_whose_predecessor_we_have_not_heard_of_yet(
    client: AsyncClient, test_user: User, google: FakeGoogle, caplog: pytest.LogCaptureFixture
) -> None:
    # Changed twice while Google did not answer: we know the first token, not the second.
    google.purchase()
    await _post(client)
    google.purchase(state="EXPIRED", acknowledged=True)
    google.purchase(OTHER_TOKEN, state="EXPIRED", linkedPurchaseToken=TOKEN)
    google.purchase("purchase-token/3", linkedPurchaseToken=OTHER_TOKEN)
    assert (await _post(client, "purchase-token/3")).status_code == 204
    # The one in the middle comes last and changes nothing.
    assert (await _notify(client, renewed(OTHER_TOKEN, 4))).status_code == 200
    assert test_user.google_purchase_token == "purchase-token/3"
    assert google_play_service.has_access(test_user)
    assert google.acknowledged == [TOKEN, "purchase-token/3"]
    assert "google_two_subscriptions" not in caplog.text


# --- One subscription, one account at a time ---


@pytest.mark.parametrize("named", [True, False])
async def test_bought_on_a_phone_where_another_account_has_one_it_is_the_buyers(
    client: AsyncClient, test_user: User, other: User, google: FakeGoogle, named: bool
) -> None:
    # Google counts by its own account on the phone, so it takes this for a plan change.
    google.purchase(account=other.google_account_token)
    await _notify(client)
    google.purchase(state="EXPIRED", account=other.google_account_token, acknowledged=True)
    buyer = test_user.google_account_token if named else None
    google.purchase(OTHER_TOKEN, plan=ANNUAL, account=buyer, linkedPurchaseToken=TOKEN)
    assert (await _notify(client, renewed(OTHER_TOKEN, 4))).status_code == 200
    # Without a name on it, it stays where the old one was.
    assert google_play_service.has_access(test_user) is named
    assert google_play_service.has_access(other) is not named


async def test_one_that_is_over_moves_nothing(
    client: AsyncClient, test_user: User, other: User, google: FakeGoogle
) -> None:
    bought_by = other.google_account_token
    google.purchase(state="EXPIRED", account=bought_by, acknowledged=True)
    google.purchase(OTHER_TOKEN, account=bought_by)
    await _notify(client, renewed(OTHER_TOKEN, 4))
    assert (await _post(client, move=True)).status_code == 409
    assert other.google_account_token == bought_by
    # So what they buy next is still theirs.
    google.purchase(OTHER_TOKEN, state="EXPIRED", account=bought_by, acknowledged=True)
    await _notify(client, renewed(OTHER_TOKEN, 13))
    google.purchase("purchase-token/3", account=bought_by)
    await _notify(client, renewed("purchase-token/3", 4))
    assert google_play_service.has_access(other)
    assert test_user.google_purchase_token is None


async def test_somebody_elses_purchase_is_refused_until_moved_and_then_stays(
    client: AsyncClient, test_user: User, other: User, google: FakeGoogle
) -> None:
    bought_by = other.google_account_token
    google.purchase(account=bought_by)
    await _notify(client)
    resp = await _post(client)
    assert (resp.status_code, "another Mealbot account" in resp.json()["detail"]) == (409, True)
    assert not google_play_service.has_access(test_user)

    assert (await _post(client, move=True)).status_code == 204
    assert google_play_service.has_access(test_user)
    assert not google_play_service.has_access(other)
    # Google goes on naming the buyer.
    assert test_user.google_account_token == bought_by
    assert other.google_account_token != bought_by
    google.purchase(state="ON_HOLD", ends_in=-DAY, account=bought_by, acknowledged=True)
    await _notify(client, renewed(kind=5))
    google.purchase(account=bought_by, acknowledged=True)
    await _notify(client, renewed(kind=1))
    assert google_play_service.has_access(test_user)
    assert other.google_purchase_token is None


async def test_a_second_subscription_is_left_for_google_to_refund(
    client: AsyncClient, test_user: User, google: FakeGoogle, caplog: pytest.LogCaptureFixture
) -> None:
    google.purchase()
    await _post(client)
    google.purchase(OTHER_TOKEN)
    for move in (False, True):
        resp = await _post(client, OTHER_TOKEN, move=move)
        assert (resp.status_code, "already has another" in resp.json()["detail"]) == (409, True)
    assert f"google_two_subscriptions user_id={test_user.id}" in caplog.text
    assert test_user.google_purchase_token == TOKEN
    assert google.acknowledged == [TOKEN]


async def test_one_that_runs_replaces_one_whose_payment_failed(
    client: AsyncClient, test_user: User, google: FakeGoogle
) -> None:
    google.purchase(state="ON_HOLD", ends_in=-DAY, acknowledged=True)
    await _post(client)
    google.purchase(OTHER_TOKEN)
    assert (await _post(client, OTHER_TOKEN)).status_code == 204
    assert test_user.google_purchase_token == OTHER_TOKEN


# --- Test purchases are free ---


async def test_a_test_purchase_counts_on_the_test_account_only(
    client: AsyncClient, test_user: User, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    google.purchase(account=test_user.google_account_token, test=True)
    assert (await _post(client)).status_code == 400
    assert (await _notify(client)).status_code == 200
    assert test_user.google_purchase_token is None
    assert google.acknowledged == []

    monkeypatch.setattr(settings, "google_play_test_user_id", test_user.id)
    assert (await _post(client)).status_code == 204
    assert (await _profile(client))["is_subscribed"] is True

    # Access goes with the setting, and a real one can be bought afterwards.
    monkeypatch.setattr(settings, "google_play_test_user_id", None)
    profile = await _profile(client)
    assert (profile["is_subscribed"], profile["google_subscription"]) == (False, None)
    google.purchase(OTHER_TOKEN)
    assert (await _post(client, OTHER_TOKEN)).status_code == 204
    assert (await _profile(client))["is_subscribed"] is True


# --- Two requests at once, each on its own connection ---


@pytest.fixture
async def two_accounts(test_engine: AsyncEngine) -> AsyncGenerator[tuple[int, int]]:
    ids: list[int] = []
    async with AsyncSession(test_engine, expire_on_commit=False) as s:
        for name in ("google-race-a", "google-race-b"):
            user = User(
                email=f"{name}@example.com",
                normalized_email=f"{name}@example.com",
                hashed_password="x",
            )
            s.add(user)
            await s.flush()
            assert user.id is not None
            ids.append(user.id)
        await s.commit()
    yield ids[0], ids[1]
    async with AsyncSession(test_engine) as s:
        await s.execute(delete(User).where(col(User.id).in_(ids)))
        await s.commit()


def _state(token: str, *replaces: str, status: GoogleStatus = "active") -> GoogleState:
    return GoogleState(
        purchase_token=token,
        replaces=replaces,
        account_token=None,
        base_plan_id=MONTHLY,
        status=status,
        expires_at=datetime.now(UTC) + 9 * DAY,
        auto_renew=True,
        is_test=False,
        acknowledged=True,
        started_at=None,
        asked_ms=1,
    )


async def _second_waits(
    engine: AsyncEngine, first: tuple[GoogleState, int], second: tuple[GoogleState, int]
) -> User | None:
    """Apply ``second`` while ``first`` is applied but not yet committed."""
    async with (
        AsyncSession(engine, expire_on_commit=False) as a,
        AsyncSession(engine, expire_on_commit=False) as b,
    ):
        await google_play_service._apply(a, first[0], for_user=first[1], move=False)
        waiting = asyncio.create_task(
            google_play_service._apply(b, second[0], for_user=second[1], move=False)
        )
        done, _ = await asyncio.wait({waiting}, timeout=0.5)
        assert not done
        await a.commit()
        account = await waiting
        await b.commit()
        return account


async def test_of_two_accounts_posting_one_new_purchase_only_one_gets_it(
    test_engine: AsyncEngine, google: FakeGoogle, two_accounts: tuple[int, int]
) -> None:
    first, second = two_accounts
    account = await _second_waits(
        test_engine, (_state("race"), first), (_state("race"), second)
    )
    assert account is not None
    assert account.id == first


async def test_a_plan_change_and_the_old_token_do_not_pass_each_other(
    test_engine: AsyncEngine, google: FakeGoogle, two_accounts: tuple[int, int]
) -> None:
    first, second = two_accounts
    account = await _second_waits(
        test_engine, (_state("race"), first), (_state("race-2", "race"), second)
    )
    assert account is not None
    assert (account.id, account.google_purchase_token) == (first, "race-2")


# --- Not paying twice, and account changes ---


async def _subscribed(session: AsyncSession, user: User, renews: bool = True) -> None:
    user.google_purchase_token = TOKEN
    user.google_base_plan_id = MONTHLY
    user.google_status = "active"
    user.google_expires_at = datetime.now(UTC) + 9 * DAY
    user.google_auto_renew = renews
    user.google_asked_ms = 1_700_000_000_000
    await session.flush()


@pytest.mark.parametrize(
    ("change", "sold"),
    [
        ({}, True),
        ({"subscription_status": "unpaid"}, False),
        ({"apple_status": "billing_retry", "apple_environment": "Production",
          "apple_expires_at": datetime.now(UTC)}, False),
        ({"is_comped": True}, False),
        ({"email_verified_at": None}, False),
    ],
)
async def test_the_app_is_told_when_not_to_sell(
    client: AsyncClient, test_user: User, google: FakeGoogle, change: Payload, sold: bool
) -> None:
    for name, value in change.items():
        setattr(test_user, name, value)
    assert ((await _profile(client))["google_account_token"] is not None) is sold


@pytest.mark.parametrize("renews", [True, False])
async def test_one_bought_in_the_app_covers_the_household(
    client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    google: FakeGoogle,
    monkeypatch: pytest.MonkeyPatch,
    renews: bool,
) -> None:
    """Also one started again in Google Play itself, where the app posts nothing."""
    stripe = fake_stripe.install(monkeypatch)
    buyer = await _member(db_session, test_user.household_id, "buyer")
    test_user.stripe_customer_id = "cus_1"
    stripe.add_checkout("cs_mine", "cus_1")

    google.purchase(account=buyer.google_account_token, renews=renews)
    assert (await _notify(client, renewed(kind=4))).status_code == 200

    profile = await _profile(client)
    assert (profile["is_subscribed"], profile["household_access_email"]) == (True, buyer.email)
    assert profile["household_access_lasts"] is renews
    assert profile["google_account_token"] is None
    assert stripe.checkouts["cs_mine"]["status"] == "expired"


async def test_buying_in_google_play_itself_closes_the_buyers_own_stripe_page(
    client: AsyncClient, test_user: User, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    stripe = fake_stripe.install(monkeypatch)
    test_user.stripe_customer_id = "cus_1"
    stripe.add_checkout("cs_mine", "cus_1")
    google.purchase(account=test_user.google_account_token)
    assert (await _notify(client, renewed(kind=4))).status_code == 200
    assert stripe.checkouts["cs_mine"]["status"] == "expired"


async def test_a_failed_acknowledgement_does_not_leave_the_households_page_open(
    client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    google: FakeGoogle,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    partner = await _member(db_session, test_user.household_id, "partner")
    partner.stripe_customer_id = "cus_2"
    await db_session.flush()
    stripe = fake_stripe.install(monkeypatch)
    stripe.add_checkout("cs_theirs", "cus_2")
    google.purchase()
    google.ack_status = 500
    assert (await _post(client)).status_code == 502
    google.ack_status = None
    assert (await _post(client)).status_code == 204
    assert stripe.checkouts["cs_theirs"]["status"] == "expired"


async def test_a_stripe_trial_next_to_a_paid_subscription_does_not_lower_the_ai_budget(
    db_session: AsyncSession, test_user: User
) -> None:
    test_user.subscription_status = "trialing"
    test_user.current_period_end = datetime.now(UTC) + DAY
    assert usage_budget.resolve_budget(test_user).tier == usage_budget.TIER_TRIAL
    await _subscribed(db_session, test_user)
    assert usage_budget.resolve_budget(test_user).tier == usage_budget.TIER_PAID


async def test_the_funnel_counts_a_subscription_bought_in_an_app(
    client: AsyncClient, db_session: AsyncSession, test_user: User, other: User
) -> None:
    test_user.is_admin = True

    async def subscribed() -> int:
        await db_session.flush()
        stages = (await client.get("/api/admin/stats/funnel")).json()["stages"]
        return next(int(s["count"]) for s in stages if s["key"] == "subscribed")

    assert await subscribed() == 0
    await _subscribed(db_session, other)
    assert await subscribed() == 1
    other.google_is_test = True  # free
    assert await subscribed() == 0
    other.apple_original_transaction_id, other.apple_environment = "1", "Sandbox"
    assert await subscribed() == 0
    other.apple_environment = "Production"
    assert await subscribed() == 1


async def test_paying_at_both_is_reported(
    client: AsyncClient, test_user: User, google: FakeGoogle, caplog: pytest.LogCaptureFixture
) -> None:
    test_user.subscription_status = "active"
    test_user.stripe_subscription_id = "sub_1"
    google.purchase()
    assert (await _post(client)).status_code == 204
    assert f"billing_in_two_shops user_id={test_user.id} shops=stripe+google" in caplog.text


@pytest.mark.parametrize(
    ("state", "flag"),
    [
        ("ACTIVE", True),
        ("IN_GRACE_PERIOD", True),
        ("ON_HOLD", True),
        # As in Google's own example of one on hold: the flag is not there.
        ("ON_HOLD", False),
        ("PAUSED", False),
    ],
)
async def test_stop_billing_ends_the_payments_at_google(
    db_session: AsyncSession, test_user: User, google: FakeGoogle, state: str, flag: bool
) -> None:
    google.purchase(
        account=test_user.google_account_token, state=state, renews=flag, acknowledged=True
    )
    await google_play_service.sync(db_session, TOKEN)
    assert google_play_service.will_charge(test_user)
    had_access = google_play_service.has_access(test_user)

    assert await stripe_service.stop_billing(test_user, "cancel_now") == "google=renewal_stopped"
    assert google.cancelled == [TOKEN]
    assert not google_play_service.will_charge(test_user)
    if state == "ACTIVE":  # what they paid for stays
        assert had_access and google_play_service.has_access(test_user)


async def test_stop_billing_goes_by_google_and_not_by_our_copy(
    db_session: AsyncSession, test_user: User, google: FakeGoogle
) -> None:
    # Cancelled by the customer a moment ago: nothing to cancel.
    google.purchase(account=test_user.google_account_token, acknowledged=True)
    await _subscribed(db_session, test_user)
    google.ends_by_itself()
    assert await stripe_service.stop_billing(test_user, "cancel_now") == "google=already_ending"
    # Taken back a moment ago: our copy says it ends, and Google would charge.
    google.purchase(account=test_user.google_account_token, acknowledged=True)
    assert await stripe_service.stop_billing(test_user, "cancel_now") == "google=renewal_stopped"
    # Google has forgotten it.
    google.purchases.clear()
    assert await stripe_service.stop_billing(test_user, "cancel_now") == "google=not_found"


async def test_stop_billing_asks_google_nothing_about_one_that_is_over(
    db_session: AsyncSession, test_user: User, google: FakeGoogle
) -> None:
    await _subscribed(db_session, test_user)
    test_user.google_status = "expired"
    google.error = OSError("not to be asked")
    assert await stripe_service.stop_billing(test_user, "cancel_now") == "none"


async def test_a_cancel_refused_because_it_was_cancelled_meanwhile_is_fine(
    db_session: AsyncSession, test_user: User, google: FakeGoogle
) -> None:
    google.purchase(account=test_user.google_account_token, acknowledged=True)
    await _subscribed(db_session, test_user)
    google.cancel_status = 400

    def second_read() -> None:
        if google.reads == 2:
            google.ends_by_itself()

    google.before_answer = second_read
    assert await stripe_service.stop_billing(test_user, "cancel_now") == "google=already_ending"


@pytest.mark.parametrize("failure", ["no answer", "no permission"])
async def test_nothing_is_deleted_while_google_may_still_charge(
    unauthed_client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    google: FakeGoogle,
    failure: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    google.purchase(account=test_user.google_account_token, acknowledged=True)
    test_user.stripe_customer_id = "cus_1"
    await _subscribed(db_session, test_user)
    if failure == "no answer":
        google.error = requests.ConnectionError("down")
    else:
        google.cancel_status = 403
    at_stripe = Mock(return_value=[])
    monkeypatch.setattr(stripe_service, "_stop_billing_sync", at_stripe)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    await unauthed_client.post(
        "/api/auth/login", json={"email": TEST_EMAIL, "password": TEST_PASSWORD}
    )
    resp = await unauthed_client.post(
        "/api/auth/delete-account", json={"current_password": TEST_PASSWORD}
    )
    assert resp.status_code == 503
    assert "stopped before deleting anything" in resp.json()["detail"]
    at_stripe.assert_not_called()  # it comes first, see stop_billing
    assert await db_session.get(User, test_user.id, populate_existing=True) is not None

    # Cancelled in Google Play, and the account can go.
    google.error = google.cancel_status = None
    google.ends_by_itself()
    resp = await unauthed_client.post(
        "/api/auth/delete-account", json={"current_password": TEST_PASSWORD}
    )
    assert resp.status_code == 204
    at_stripe.assert_called_once()


async def test_deleting_an_account_ends_its_subscription_at_google(
    unauthed_client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    google: FakeGoogle,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await _subscribed(db_session, test_user)
    google.purchase(account=test_user.google_account_token, acknowledged=True)
    await unauthed_client.post(
        "/api/auth/login", json={"email": TEST_EMAIL, "password": TEST_PASSWORD}
    )
    with caplog.at_level(logging.INFO):
        resp = await unauthed_client.post(
            "/api/auth/delete-account", json={"current_password": TEST_PASSWORD}
        )
    assert resp.status_code == 204
    assert google.cancelled == [TOKEN]
    assert "billing=google=renewal_stopped" in caplog.text
    # What Google still says about it finds nobody, and is not sent again for a week.
    assert (await _notify(unauthed_client)).status_code == 200
    assert "google_sync_no_account" in caplog.text


@pytest.mark.parametrize("change", [{"is_comped": True}, {"is_active": False}, None])
async def test_an_admin_ends_the_payments_too(
    client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    other: User,
    google: FakeGoogle,
    change: dict[str, bool] | None,
) -> None:
    test_user.is_admin = True
    google.purchase(account=other.google_account_token, acknowledged=True)
    await _subscribed(db_session, other)
    users = (await client.get("/api/admin/users")).json()["users"]
    assert {u["id"]: u["google_will_charge"] for u in users} == {
        test_user.id: False,
        other.id: True,
    }

    async def change_it() -> Response:
        url = f"/api/admin/users/{other.id}"
        return await (client.delete(url) if change is None else client.patch(url, json=change))

    google.cancel_status = 503
    refused = await change_it()
    assert refused.status_code == 503
    assert "Google Play didn't confirm" in refused.json()["detail"]
    assert google.cancelled == []

    google.cancel_status = None
    changed = await change_it()
    assert changed.status_code == (204 if change is None else 200)
    if change is not None:
        assert changed.json()["google_will_charge"] is False
    assert google.cancelled == [TOKEN]
    logged = (await db_session.execute(select(AdminAuditLog))).scalars().all()
    assert ["google=renewal_stopped" in str(entry.detail) for entry in logged] == [True]


async def test_the_export_has_what_we_store_about_the_purchase(
    client: AsyncClient, db_session: AsyncSession, test_user: User
) -> None:
    empty = (await client.get("/api/users/export")).json()["google_purchase"]
    assert UUID(empty["account_token"]) == test_user.google_account_token
    assert empty["purchase_token"] is None
    await _subscribed(db_session, test_user)
    full = (await client.get("/api/users/export")).json()["google_purchase"]
    assert full["purchase_token"] == TOKEN
    assert full["reported_at"] == "2023-11-14T22:13:20Z"
    # Every google_ column is in it: a new one has to be added there too.
    assert len(full) == sum(a.key.startswith("google_") for a in inspect(User).column_attrs)


async def test_only_googles_own_route_is_csrf_exempt(
    client: AsyncClient, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "csrf_enabled", True)
    google.purchase()
    assert (await _post(client)).status_code == 403
    assert (await _notify(client, about({"testNotification": {}}))).status_code == 200


# --- The ledger ---


async def _orders(session: AsyncSession) -> list[GoogleOrder]:
    return list(
        (
            await session.execute(
                select(GoogleOrder)
                .order_by(col(GoogleOrder.order_id))
                .execution_options(populate_existing=True)
            )
        ).scalars().all()
    )


async def test_every_charge_is_kept_once_with_what_was_paid(
    client: AsyncClient, db_session: AsyncSession, test_user: User, google: FakeGoogle
) -> None:
    google.purchase(account=test_user.google_account_token)
    assert (await _notify(client)).status_code == 200
    [first] = await _orders(db_session)
    assert (first.order_id, first.purchase_token, first.user_id) == ("GPA.1", TOKEN, test_user.id)
    assert (first.total_milliunits, first.tax_milliunits, first.currency) == (119_900, 20_810, "CZK")
    assert (first.country, first.base_plan_id, first.state) == ("CZ", MONTHLY, "PROCESSED")
    assert (first.is_test, first.refunded_milliunits, first.refunded_at) == (False, 0, None)
    assert datetime.now(UTC) - first.charged_at < timedelta(minutes=5)
    assert (first.product_id, first.offer_id, first.revenue_milliunits) == (PRODUCT, "none-yet", 84_230)
    assert first.account_token == test_user.google_account_token
    assert first.paid_until is not None and first.paid_until - first.charged_at > timedelta(days=29)
    assert first.last_event_at is not None and first.answer is not None
    # The whole answer is kept, but of the address only the country.
    assert json.loads(first.answer)["buyerAddress"] == {"buyerCountry": "CZ"}
    assert json.loads(first.answer)["total"]["units"] == "119"

    # Google tells us several things about one charge. It is asked about it once.
    assert (await _notify(client, renewed(kind=3))).status_code == 200
    assert google.order_reads == ["GPA.1"]

    google.purchase(account=test_user.google_account_token, acknowledged=True, order="GPA.1..0")
    assert (await _notify(client)).status_code == 200
    assert [o.order_id for o in await _orders(db_session)] == ["GPA.1", "GPA.1..0"]
    exported = (await client.get("/api/users/export")).json()["google_orders"]
    assert [(o["order_id"], o["total_milliunits"]) for o in exported] == [
        ("GPA.1", 119_900), ("GPA.1..0", 119_900)
    ]


@pytest.mark.parametrize(
    ("history", "state", "refunded"),
    [
        (
            {"refundEvent": {
                "eventTime": "2026-12-20T10:00:00Z",
                "refundDetails": {"total": {"currencyCode": "CZK", "units": "119", "nanos": 900000000}},
            }},
            "REFUNDED", 119_900,
        ),
        # Without the amount: the whole order all the same.
        ({"refundEvent": {"eventTime": "2026-12-20T10:00:00Z"}}, "REFUNDED", 119_900),
        (
            {"partialRefundEvents": [
                {
                    "state": "PROCESSED_SUCCESSFULLY", "processTime": "2026-12-20T10:00:00Z",
                    "refundDetails": {"total": {"currencyCode": "CZK", "units": "50"}},
                },
                {"state": "PENDING", "refundDetails": {"total": {"units": "10"}}},
            ]},
            "PARTIALLY_REFUNDED", 50_000,
        ),
    ],
)
async def test_a_refund_gets_onto_its_charge(
    client: AsyncClient, db_session: AsyncSession, test_user: User, google: FakeGoogle,
    history: Payload, state: str, refunded: int,
) -> None:
    google.purchase(account=test_user.google_account_token)
    assert (await _notify(client)).status_code == 200
    google.orders["GPA.1"] |= {"state": state, "orderHistory": history}
    # Months later: Google has forgotten the subscription, not the charge.
    google.purchases.clear()
    assert (await _notify(client, voided())).status_code == 200
    [order] = await _orders(db_session)
    assert (order.state, order.refunded_milliunits) == (state, refunded)
    assert order.refunded_at == datetime(2026, 12, 20, 10, tzinfo=UTC)
    assert order.user_id == test_user.id


async def test_a_charge_nobody_here_has_is_kept_too(
    client: AsyncClient, db_session: AsyncSession, test_user: User, google: FakeGoogle
) -> None:
    google.purchase(account=uuid4())
    assert (await _notify(client)).status_code == 200
    [order] = await _orders(db_session)
    assert order.user_id is None
    # Put on an account later, as Restore does, and refunded after that.
    google.purchase(account=test_user.google_account_token)
    assert (await _notify(client, voided())).status_code == 200
    [order] = await _orders(db_session)
    assert order.user_id == test_user.id


async def test_a_charge_google_does_not_give_yet_is_asked_for_again(
    client: AsyncClient, db_session: AsyncSession, test_user: User, google: FakeGoogle,
    caplog: pytest.LogCaptureFixture,
) -> None:
    google.purchase(account=test_user.google_account_token)
    google.order_status = 404
    assert (await _notify(client)).status_code == 503
    assert "google_charge_not_recorded" in caplog.text
    # Only the record waits, not what they paid for.
    assert (await _profile(client))["is_subscribed"] is True
    assert google.acknowledged == [TOKEN]
    google.order_status = None
    assert (await _notify(client)).status_code == 200
    assert len(await _orders(db_session)) == 1


async def test_a_free_test_purchase_never_waits_for_its_order(
    client: AsyncClient, db_session: AsyncSession, test_user: User, google: FakeGoogle,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "google_play_test_user_id", test_user.id)
    google.purchase(account=test_user.google_account_token, test=True)
    google.order_status = 404
    assert (await _notify(client)).status_code == 200
    assert await _orders(db_session) == []
    google.order_status = None
    assert (await _notify(client)).status_code == 200
    assert [o.is_test for o in await _orders(db_session)] == [True]


# --- Who sold it and who pays the VAT ---


def _pings(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    pings: list[tuple[str, str]] = []
    monkeypatch.setattr(
        google_play_service, "alert_owner", lambda kind, body: pings.append((kind, body))
    )
    return pings


async def _bought(client: AsyncClient, google: FakeGoogle, user: User, order: str, at: str) -> None:
    google.purchase(account=user.google_account_token, acknowledged=True, order=order)
    google.orders[order]["orderHistory"] = {"processedEvent": {"eventTime": at}}
    assert (await _notify(client)).status_code == 200


async def test_each_charge_goes_by_the_rule_of_its_own_day(
    client: AsyncClient, db_session: AsyncSession, test_user: User, google: FakeGoogle,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pings = _pings(monkeypatch)
    for since, seller in ((date(2026, 1, 1), "google"), (date(2027, 3, 1), "developer")):
        db_session.add(
            GoogleCountryRule(country="CZ", valid_from=since, seller=seller, vat_payer="google")
        )
    # Another country's rule says nothing about this one.
    db_session.add(
        GoogleCountryRule(
            country="DE", valid_from=date(2026, 6, 1), seller="developer", vat_payer="developer"
        )
    )
    await db_session.flush()
    # One subscription: the renewal goes by its own day. 23:30 UTC is 1 March in Prague.
    await _bought(client, google, test_user, "GPA.1", "2027-02-28T22:30:00Z")
    await _bought(client, google, test_user, "GPA.1..0", "2027-02-28T23:30:00Z")
    assert [(o.seller, o.vat_payer) for o in await _orders(db_session)] == [
        ("google", "google"), ("developer", "google")
    ]
    assert pings == []

    # A rule that turns out different is put right on the charges it covers, and only there.
    await set_rule(
        db_session,
        GoogleCountryRule(
            country="CZ", valid_from=date(2027, 3, 1), seller="developer", vat_payer="developer"
        ),
    )
    assert [(o.seller, o.vat_payer) for o in await _orders(db_session)] == [
        ("google", "google"), ("developer", "developer")
    ]


async def test_a_charge_in_a_country_without_a_rule_is_kept_and_reported(
    client: AsyncClient, db_session: AsyncSession, test_user: User, google: FakeGoogle,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pings = _pings(monkeypatch)
    # A rule that starts later is no rule yet.
    db_session.add(
        GoogleCountryRule(
            country="CZ", valid_from=date(2027, 3, 1), seller="google", vat_payer="google"
        )
    )
    await db_session.flush()
    await _bought(client, google, test_user, "GPA.1", "2027-02-01T10:00:00Z")
    [order] = await _orders(db_session)
    assert (order.seller, order.vat_payer) == (None, None)
    [(kind, body)] = pings
    assert kind == "google-sale-no-rule" and body.startswith("Country: CZ.")

    # A free test purchase is no sale.
    monkeypatch.setattr(settings, "google_play_test_user_id", test_user.id)
    google.purchase(account=test_user.google_account_token, test=True, order="GPA.2")
    google.orders["GPA.2"]["orderHistory"] = {"processedEvent": {"eventTime": "2027-02-01T10:00:00Z"}}
    assert (await _notify(client)).status_code == 200
    assert len(await _orders(db_session)) == 2
    assert len(pings) == 1


def test_the_first_rules_cover_the_eu_and_nothing_else() -> None:
    path = Path(__file__).parents[1] / "alembic/versions/google_rules_01.py"
    spec = importlib.util.spec_from_file_location("google_rules_01", path)
    assert spec is not None and spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    assert {r["country"] for r in migration.RULES} == EU_COUNTRIES
    assert len(migration.RULES) == 2 * len(EU_COUNTRIES)
    assert {(r["valid_from"], r["seller"], r["vat_payer"]) for r in migration.RULES} == {
        (date(2026, 1, 1), "google", "google"), (date(2027, 3, 1), "developer", "google")
    }


@pytest.mark.parametrize("wrong", [
    ["rule", "Germany", "2027-03-01", "google", "google"],
    ["rule", "DE", "1.3.2027", "google", "google"],
    ["rule", "DE", "2027-03-01", "nobody", "google"],
])
def test_a_mistyped_rule_is_refused(wrong: list[str]) -> None:
    with pytest.raises(SystemExit):
        _arguments(wrong)
