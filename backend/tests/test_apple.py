"""Apple In-App Purchase as the second source of entitlement.

Through the real endpoints and Apple's own library; see fake_apple for the three
things that are not real.
"""

import asyncio
import hashlib
import logging
import threading
from base64 import b64encode
from collections.abc import AsyncGenerator, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import requests
from appstoreserverlibrary.models.Status import Status
from httpx import AsyncClient, Response
from sqlalchemy import func, inspect
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlmodel import col, delete, select, update
from stripe import APIConnectionError

from app.core.config import Settings, settings
from app.core.email_normalize import normalize_email
from app.core.log_config import request_id_var
from app.models.db_models import AdminAuditLog, AppleTransaction, SaleRecord, User
from app.services import apple_service, stripe_service
from app.services.apple_service import AppleState
from tests import fake_apple, fake_stripe
from tests.conftest import TEST_EMAIL, TEST_PASSWORD
from tests.fake_apple import (
    ANNUAL,
    APP_ID,
    BUNDLE,
    DAY_MS,
    MONTHLY,
    FakeApple,
    Payload,
    now_ms,
    sign,
)
from tests.test_household_eaters import _member

TRANSACTION = "/api/billing/apple/transaction"
NOTIFICATIONS = "/api/billing/apple/notifications"


@pytest.fixture
def apple(monkeypatch: pytest.MonkeyPatch) -> FakeApple:
    return fake_apple.install(monkeypatch)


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


async def _post(client: AsyncClient, signed: str, move: bool = False, lang: str = "en") -> Response:
    return await client.post(
        TRANSACTION,
        json={"signed_transaction": signed, "move": move},
        headers={"accept-language": lang},
    )


async def _notify(client: AsyncClient, payload: str) -> Response:
    return await client.post(NOTIFICATIONS, json={"signedPayload": payload})


async def _profile(client: AsyncClient) -> dict[str, Any]:
    body: dict[str, Any] = (await client.get("/api/users")).json()
    return body


# --- Off until configured ---


async def test_without_apple_in_the_settings_neither_route_exists(
    unauthed_client: AsyncClient,
) -> None:
    for path, body in (
        (TRANSACTION, {"signed_transaction": "x"}),
        (NOTIFICATIONS, {"signedPayload": "x"}),
    ):
        resp = await unauthed_client.post(path, json=body)
        assert (resp.status_code, resp.json()) == (404, {"detail": "Not Found"})


@pytest.mark.parametrize(
    "missing",
    [
        "apple_bundle_id",
        "apple_app_id",
        "apple_product_id_monthly",
        "apple_issuer_id",
        "apple_key_id",
        "apple_private_key",
    ],
)
async def test_one_missing_value_keeps_it_off(
    client: AsyncClient, apple: FakeApple, monkeypatch: pytest.MonkeyPatch, missing: str
) -> None:
    monkeypatch.setattr(settings, missing, None)
    apple.subscription()
    assert (await _post(client, apple.purchase())).status_code == 404
    assert (await _profile(client))["apple_purchase_token"] is None


def _loaded() -> Settings:
    return Settings(secret_key=settings.secret_key, database_url=settings.database_url)


def test_blank_values_in_the_env_file_read_as_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("BUNDLE_ID", "APP_ID", "PRODUCT_ID_MONTHLY", "PRIVATE_KEY", "ACCEPT_SANDBOX"):
        monkeypatch.setenv(f"APPLE_{name}", " ")
    loaded = _loaded()
    assert loaded.apple_bundle_id is None
    assert loaded.apple_app_id is None
    assert loaded.apple_accept_sandbox is False
    assert loaded.apple_private_key is None


def test_the_unchecked_environments_of_the_library_are_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("APPLE_ENVIRONMENT", "LocalTesting")
    with pytest.raises(ValueError, match="apple_environment"):
        _loaded()


def test_the_trusted_root_is_apples() -> None:
    # The fingerprint Apple publishes: https://support.apple.com/121672
    assert hashlib.sha256(apple_service.APPLE_ROOT_CA).hexdigest() == (
        "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179"
    )


# --- A purchase ---


async def test_a_purchase_gives_access_at_once(
    client: AsyncClient, test_user: User, db_session: AsyncSession, apple: FakeApple
) -> None:
    before = await _profile(client)
    assert before["is_subscribed"] is False
    assert before["apple_subscription"] is None
    assert before["apple_purchase_token"] == str(test_user.apple_app_account_token)

    expires = now_ms() + 365 * DAY_MS
    apple.subscription(
        token=test_user.apple_app_account_token, productId=ANNUAL, expiresDate=expires
    )
    assert (await _post(client, apple.purchase())).status_code == 204

    after = await _profile(client)
    assert after["is_subscribed"] is True
    assert after["apple_purchase_token"] is None  # nothing more to sell
    shown = after["apple_subscription"]
    assert (shown["plan"], shown["will_renew"], shown["payment_failed"]) == ("annual", True, False)
    assert datetime.fromisoformat(shown["expires_at"]).timestamp() * 1000 == pytest.approx(expires)
    assert stripe_service.is_paying(test_user)
    # Apple is the seller: none of this is our sale.
    assert (await db_session.execute(select(func.count()).select_from(SaleRecord))).scalar() == 0


async def test_a_purchase_without_our_token_goes_to_whoever_posts_it(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    apple.subscription()
    assert (await _post(client, apple.purchase())).status_code == 204
    assert test_user.apple_original_transaction_id == "1000"


async def test_a_demo_account_cannot_post_one(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    apple.subscription()
    test_user.is_demo = True
    resp = await _post(client, apple.purchase())
    assert (resp.status_code, resp.json()["detail"]) == (403, "Demo accounts cannot subscribe.")
    assert apple.api_calls == 0


async def test_a_session_is_needed(unauthed_client: AsyncClient, apple: FakeApple) -> None:
    apple.subscription()
    assert (await _post(unauthed_client, apple.purchase())).status_code == 401


# --- Not from Apple, or not for us ---


def _tampered(payload: Payload) -> str:
    head, _, signature = sign(payload).split(".")
    body = sign(payload | {"signedDate": 1}).split(".")[1]
    return ".".join((head, body, signature))


_UNMARKED = "a certificate Apple issued for something else"
_FOREIGN: dict[str, Callable[[Payload], str]] = {
    "another certificate chain": lambda p: sign(p, fake_apple.chain("mallory")),
    _UNMARKED: lambda p: sign(p, fake_apple.chain("unmarked", marked=False)),
    "a changed payload": _tampered,
    "no certificate": lambda p: sign(p, fake_apple.chain()._replace(x5c=[])),
    "Apple's certificates over another key": lambda p: sign(
        p, fake_apple.chain()._replace(key=fake_apple.chain("mallory").key)
    ),
    "not a token": lambda p: "x",
}


def _trust(how: str, monkeypatch: pytest.MonkeyPatch) -> None:
    if how == _UNMARKED:  # the chain is good, only its purpose is not
        monkeypatch.setattr(
            apple_service, "APPLE_ROOT_CA", fake_apple.chain("unmarked", marked=False).root
        )


@pytest.mark.parametrize("how", _FOREIGN)
async def test_a_forged_transaction_is_refused(
    client: AsyncClient,
    test_user: User,
    apple: FakeApple,
    monkeypatch: pytest.MonkeyPatch,
    how: str,
) -> None:
    _trust(how, monkeypatch)
    apple.subscription()
    resp = await _post(client, _FOREIGN[how](apple.transaction()))
    assert resp.status_code == 400
    assert resp.json()["detail"] == "The App Store did not confirm this purchase."
    assert apple.api_calls == 0
    assert test_user.apple_status is None


@pytest.mark.parametrize("how", _FOREIGN)
async def test_a_forged_notification_is_refused(
    client: AsyncClient,
    test_user: User,
    apple: FakeApple,
    monkeypatch: pytest.MonkeyPatch,
    how: str,
) -> None:
    _trust(how, monkeypatch)
    data = apple.subscription(token=test_user.apple_app_account_token)
    payload: Payload = {
        "notificationType": "SUBSCRIBED",
        "signedDate": now_ms(),
        "data": {"bundleId": BUNDLE, "appAppleId": APP_ID, "environment": "Production"} | data,
    }
    assert (await _notify(client, _FOREIGN[how](payload))).status_code == 400
    assert test_user.apple_status is None


async def test_a_forged_notification_never_gets_as_far_as_apple(
    unauthed_client: AsyncClient, apple: FakeApple
) -> None:
    # Apple's certificates are public, so anybody can send them, with junk in place
    # of the root, which the library keeps in its cache key without reading it.
    real = fake_apple.chain()
    x5c = [*real.x5c[:2], b64encode(b"junk").decode()]
    forged = sign(
        {"notificationType": "TEST", "signedDate": now_ms()},
        real._replace(x5c=x5c, key=fake_apple.chain("mallory").key),
    )
    assert (await _notify(unauthed_client, forged)).status_code == 400
    assert apple.revocation_checks == 0
    online = apple_service._verifier(
        apple_service.APPLE_ROOT_CA, BUNDLE, APP_ID, "Production", online=True
    )
    assert online._chain_verifier.verified_certificates_cache == {}


async def test_a_purchase_outlives_the_certificate_that_signed_it(
    client: AsyncClient, test_user: User, apple: FakeApple, monkeypatch: pytest.MonkeyPatch
) -> None:
    expired = fake_apple.chain("expired", days_left=-1)
    monkeypatch.setattr(fake_apple, "chain", lambda: expired)
    monkeypatch.setattr(apple_service, "APPLE_ROOT_CA", expired.root)
    apple.subscription(signedDate=now_ms() - 2 * DAY_MS)
    assert (await _post(client, apple.purchase())).status_code == 204
    assert stripe_service.is_entitled(test_user)
    # Signed with it after its end: not Apple.
    assert (await _post(client, sign(apple.transaction()))).status_code == 400


async def test_a_genuine_envelope_around_a_forged_transaction_is_refused(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    data = apple.subscription(token=test_user.apple_app_account_token)
    forged = sign(
        apple.transaction(appAccountToken=str(test_user.apple_app_account_token)),
        fake_apple.chain("mallory"),
    )
    payload = apple.notification(data | {"signedTransactionInfo": forged})
    assert (await _notify(client, payload)).status_code == 400
    assert test_user.apple_status is None


@pytest.mark.parametrize(
    "change",
    [
        {"bundleId": "com.example.other"},
        {"environment": "Sandbox"},
        {"environment": "Xcode"},
        {"type": "Consumable"},
    ],
)
async def test_a_transaction_not_for_this_server_is_refused(
    client: AsyncClient, test_user: User, apple: FakeApple, change: Payload
) -> None:
    apple.subscription()
    resp = await _post(client, sign(apple.transaction() | change))
    assert resp.status_code == 400
    assert test_user.apple_status is None


@pytest.mark.parametrize(
    "change",
    [{"bundleId": "com.example.other"}, {"appAppleId": 1}, {"environment": "Sandbox"}],
)
async def test_a_notification_not_for_this_server_is_refused(
    client: AsyncClient, test_user: User, apple: FakeApple, change: Payload
) -> None:
    data = apple.subscription(token=test_user.apple_app_account_token)
    assert (await _notify(client, apple.notification(data | change))).status_code == 400
    assert test_user.apple_status is None


async def test_a_sandbox_purchase_never_unlocks_production(
    client: AsyncClient, test_user: User, apple: FakeApple, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A test server buys with sandbox money...
    monkeypatch.setattr(settings, "apple_environment", "Sandbox")
    apple.subscription(token=test_user.apple_app_account_token)
    assert (await _post(client, apple.purchase())).status_code == 204
    assert stripe_service.is_entitled(test_user)
    # ...and the same row counts for nothing once the server is a production one.
    monkeypatch.setattr(settings, "apple_environment", "Production")
    assert not stripe_service.is_entitled(test_user)
    assert not apple_service.is_live(test_user)


async def test_an_old_transaction_does_not_bring_back_a_refunded_subscription(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    token = test_user.apple_app_account_token
    apple.subscription(token=token)
    kept = apple.purchase()  # genuine, signed while it was paid for
    apple.subscription(token=token, status=5, revocationDate=now_ms())
    assert (await _post(client, kept)).status_code == 204
    assert test_user.apple_status == "revoked"
    assert not stripe_service.is_entitled(test_user)


async def test_the_same_purchase_posted_twice_is_one_subscription(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    """The app relies on it: a purchase it could not finish at Apple comes back at
    every launch, and two screens may post the same one at once."""
    apple.subscription(token=test_user.apple_app_account_token)
    signed = apple.purchase()
    assert (await _post(client, signed)).status_code == 204
    first = (test_user.apple_original_transaction_id, test_user.apple_status)
    assert (await _post(client, signed)).status_code == 204
    assert (test_user.apple_original_transaction_id, test_user.apple_status) == first
    assert stripe_service.is_entitled(test_user)


# --- Apple not answering ---


@pytest.mark.parametrize(
    ("broken", "lang", "api_calls"),
    [
        ("api", "en", 2),
        ("api hangs", "en", 1),  # not tried again: that would hang twice as long
        ("503", "cs", 2),
        # Asking again at once would change nothing, or make it worse.
        ("429", "en", 1),
        ("401", "en", 1),
        ("unknown subscription", "cs", 1),
        ("key", "cs", 0),
    ],
)
async def test_a_purchase_that_cannot_be_checked_now_can_be_posted_again(
    client: AsyncClient,
    test_user: User,
    apple: FakeApple,
    monkeypatch: pytest.MonkeyPatch,
    broken: str,
    lang: str,
    api_calls: int,
) -> None:
    apple.subscription()
    signed = apple.purchase()
    with monkeypatch.context() as m:
        if broken == "api":
            apple.api_error = requests.ConnectionError
        elif broken == "api hangs":
            apple.api_error = requests.ReadTimeout
        elif broken.isdigit():
            apple.api_status = int(broken)
        elif broken == "unknown subscription":
            apple.subscriptions.clear()
        else:
            m.setattr(settings, "apple_private_key", "nonsense")
        resp = await _post(client, signed, lang=lang)
    assert resp.status_code == 502
    assert ("nothing is lost" if lang == "en" else "o nic nepřijdete") in resp.json()["detail"]
    assert apple.api_calls == api_calls

    apple.api_error = apple.api_status = None
    apple.subscription()
    assert (await _post(client, signed)).status_code == 204
    assert stripe_service.is_entitled(test_user)


async def test_a_slow_apple_holds_up_nobody_else(
    client: AsyncClient, db_session: AsyncSession, apple: FakeApple, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[tuple[bool, str, bool]] = []

    def answer(method: str, url: str, **kw: object) -> requests.Response:
        seen.append((
            db_session.in_transaction(),
            threading.current_thread().name.split("_")[0],
            request_id_var.get() is not None,
        ))
        return apple.answer(method, url, **kw)

    monkeypatch.setattr("appstoreserverlibrary.api_client.requests.request", answer)
    apple.subscription()
    assert (await _post(client, apple.purchase())).status_code == 204
    # No database connection, not a thread of the pool logins need, and its log
    # lines still name the request.
    assert seen == [(False, "apple", True)]


async def test_a_notification_that_cannot_be_checked_is_not_acknowledged(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    data = apple.subscription(token=test_user.apple_app_account_token)
    apple.revocation_check_down = True
    assert (await _notify(client, apple.notification(data))).status_code == 503


async def test_a_token_that_is_none_of_ours_is_not_a_crash(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    unreadable = sign(apple.transaction(appAccountToken="nonsense"))
    data = apple.subscription() | {"signedTransactionInfo": unreadable}
    assert (await _notify(client, apple.notification(data))).status_code == 503


async def test_a_product_missing_from_the_settings_is_our_problem(
    client: AsyncClient, test_user: User, apple: FakeApple, caplog: pytest.LogCaptureFixture
) -> None:
    data = apple.subscription(token=test_user.apple_app_account_token, productId="mealbot.weekly")
    with caplog.at_level(logging.ERROR):
        assert (await _post(client, apple.purchase())).status_code == 502
        assert (await _notify(client, apple.notification(data))).status_code == 503
    assert caplog.text.count("apple_unknown_product product=mealbot.weekly") == 2


# --- What each state means ---

ACTIVE, EXPIRED, RETRY, GRACE, REVOKED = 1, 2, 3, 4, 5


@pytest.mark.parametrize(
    ("status", "ends_in_days", "renews", "access", "live"),
    [
        (ACTIVE, 10, True, True, True),
        (ACTIVE, 10, False, True, True),  # cancelled, and paid for until then
        (ACTIVE, -0.5, True, True, True),  # the renewal's notification is late
        (ACTIVE, -2, True, False, True),  # not heard of for days: Apple may still collect
        (ACTIVE, -61, True, False, False),
        (ACTIVE, -0.5, False, False, False),
        (EXPIRED, -1, False, False, False),
        (EXPIRED, 1, False, False, False),
        (RETRY, -10, True, False, True),  # could still start again by itself
        (RETRY, -61, True, False, False),
        (REVOKED, 10, False, False, False),
    ],
)
async def test_access_follows_apples_status(
    client: AsyncClient,
    test_user: User,
    apple: FakeApple,
    status: int,
    ends_in_days: float,
    renews: bool,
    access: bool,
    live: bool,
) -> None:
    data = apple.subscription(
        token=test_user.apple_app_account_token,
        status=status,
        renews=renews,
        expiresDate=now_ms() + int(ends_in_days * DAY_MS),
    )
    assert (await _notify(client, apple.notification(data))).status_code == 200
    assert stripe_service.is_entitled(test_user) is access
    profile = await _profile(client)
    assert profile["is_subscribed"] is access
    assert (profile["apple_subscription"] is not None) is live
    # While it can still charge, neither shop sells another one.
    assert (profile["apple_purchase_token"] is None) is live
    assert apple_service.will_charge(test_user) is (live and renews)


@pytest.mark.parametrize(("grace_days", "access"), [(6, True), (-1, False)])
async def test_the_grace_period_gives_access_to_its_own_end(
    client: AsyncClient, test_user: User, apple: FakeApple, grace_days: int, access: bool
) -> None:
    data = apple.subscription(
        token=test_user.apple_app_account_token,
        status=GRACE,
        expiresDate=now_ms() - 2 * DAY_MS,
        grace_until=now_ms() + grace_days * DAY_MS,
    )
    await _notify(client, apple.notification(data, "DID_FAIL_TO_RENEW"))
    assert stripe_service.is_entitled(test_user) is access
    assert not stripe_service.is_paying(test_user)  # like past_due at Stripe
    # Over or not, Apple goes on trying the card: no second subscription meanwhile.
    profile = await _profile(client)
    assert profile["apple_subscription"]["payment_failed"] is True
    assert profile["apple_purchase_token"] is None


async def test_an_upgrade_counts_now_and_a_downgrade_at_the_next_renewal(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    token = test_user.apple_app_account_token
    await _notify(client, apple.notification(apple.subscription(token=token)))
    up = apple.subscription(token=token, productId=ANNUAL, renews_as=ANNUAL)
    await _notify(client, apple.notification(up, "DID_CHANGE_RENEWAL_PREF"))
    assert (await _profile(client))["apple_subscription"]["plan"] == "annual"
    down = apple.subscription(token=token, productId=ANNUAL, renews_as=MONTHLY)
    await _notify(client, apple.notification(down, "DID_CHANGE_RENEWAL_PREF"))
    assert (await _profile(client))["apple_subscription"]["plan"] == "annual"


# --- Notifications in any order ---


async def test_a_late_or_repeated_notification_changes_nothing(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    token, now = test_user.apple_app_account_token, now_ms()
    bought = apple.notification(apple.subscription(token=token), "SUBSCRIBED", now - 5000)
    revoked = apple.notification(
        apple.subscription(token=token, status=REVOKED), "REVOKE", now - 1000
    )
    for payload in (revoked, bought, revoked, bought):
        assert (await _notify(client, payload)).status_code == 200
    assert test_user.apple_status == "revoked"
    assert test_user.apple_signed_ms == now - 1000


async def test_a_refund_of_an_older_period_leaves_the_running_one(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    token = test_user.apple_app_account_token
    running_until = now_ms() + 20 * DAY_MS
    old = apple.subscription(
        token=token, expiresDate=now_ms() - 10 * DAY_MS, revocationDate=now_ms()
    )
    apple.subscription(token=token, expiresDate=running_until)
    assert (await _notify(client, apple.notification(old, "REFUND"))).status_code == 200
    assert stripe_service.is_entitled(test_user)
    assert test_user.apple_expires_at is not None
    assert test_user.apple_expires_at.timestamp() * 1000 == pytest.approx(running_until)


async def test_a_refund_takes_access_away_and_a_reversed_refund_gives_it_back(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    token = test_user.apple_app_account_token
    await _notify(client, apple.notification(apple.subscription(token=token)))
    gone = apple.subscription(token=token, status=REVOKED, revocationDate=now_ms())
    await _notify(client, apple.notification(gone, "REFUND"))
    assert not stripe_service.is_entitled(test_user)
    back = apple.subscription(token=token)
    await _notify(client, apple.notification(back, "REFUND_REVERSED"))
    assert stripe_service.is_entitled(test_user)


async def test_a_refund_waits_for_apple_to_answer(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    token = test_user.apple_app_account_token
    gone = apple.subscription(token=token, status=REVOKED, revocationDate=now_ms())
    apple.api_error = requests.ConnectionError
    assert (await _notify(client, apple.notification(gone, "REFUND"))).status_code == 503
    assert test_user.apple_status is None


async def test_notifications_about_nothing_of_ours_are_acknowledged(
    client: AsyncClient, test_user: User, apple: FakeApple, caplog: pytest.LogCaptureFixture
) -> None:
    assert (await _notify(client, apple.notification(None, "TEST"))).json() == {"received": True}
    # Bought without our token, or by an account that has been deleted here.
    stranger = apple.notification(apple.subscription("2000"))
    with caplog.at_level(logging.WARNING):
        assert (await _notify(client, stranger)).status_code == 200
    assert "apple_sync_no_account subscription=2000" in caplog.text
    assert test_user.apple_status is None


async def test_a_renewal_on_a_deactivated_account_is_loud(
    client: AsyncClient, test_user: User, apple: FakeApple, caplog: pytest.LogCaptureFixture
) -> None:
    test_user.is_active = False
    data = apple.subscription(token=test_user.apple_app_account_token)
    with caplog.at_level(logging.ERROR):
        await _notify(client, apple.notification(data))
    assert f"apple_sync_inactive_user_renewing user_id={test_user.id}" in caplog.text


# --- One subscription, one account at a time ---


async def test_somebody_elses_purchase_is_refused_until_moved(
    client: AsyncClient, test_user: User, other: User, apple: FakeApple
) -> None:
    token = other.apple_app_account_token
    apple.subscription(token=token)
    resp = await _post(client, apple.purchase(), lang="cs")
    assert resp.status_code == 409
    assert "patří k jinému účtu" in resp.json()["detail"]
    # It went to the account that paid, whose notification may still be on its way.
    assert stripe_service.is_entitled(other)
    assert other.apple_app_account_token == token
    assert not stripe_service.is_entitled(test_user)

    assert (await _post(client, apple.purchase(), move=True)).status_code == 204
    assert stripe_service.is_entitled(test_user)
    assert not stripe_service.is_entitled(other)
    assert other.apple_original_transaction_id is None


async def test_a_moved_subscription_stays_moved_when_it_renews(
    client: AsyncClient, test_user: User, other: User, apple: FakeApple
) -> None:
    token = other.apple_app_account_token
    apple.subscription(token=token)
    await _post(client, apple.purchase(), move=True)
    # Apple goes on naming the account that bought it.
    renewed = apple.subscription(token=token, expiresDate=now_ms() + 60 * DAY_MS)
    await _notify(client, apple.notification(renewed))
    assert stripe_service.is_entitled(test_user)
    assert other.apple_original_transaction_id is None
    # The other account can buy again, under a name of its own.
    assert other.apple_app_account_token not in (token, test_user.apple_app_account_token)


@pytest.mark.parametrize("named", [True, False])
async def test_a_moved_subscription_stays_moved_when_it_ends_and_starts_again(
    client: AsyncClient, test_user: User, other: User, apple: FakeApple, named: bool
) -> None:
    bought_with = other.apple_app_account_token
    over = now_ms() - 1000
    apple.subscription(token=bought_with, renews=False, expiresDate=over)
    assert (await _post(client, apple.purchase(), move=True)).status_code == 204
    ended = apple.subscription(
        token=bought_with, status=EXPIRED, renews=False, expiresDate=over
    )
    await _notify(client, apple.notification(ended, "EXPIRED"))
    assert (test_user.apple_status, other.apple_status) == ("expired", None)
    # Subscribed again on Apple's own page, which may or may not repeat the name.
    again = apple.subscription(token=bought_with if named else None)
    await _notify(client, apple.notification(again, "SUBSCRIBED"))
    assert stripe_service.is_entitled(test_user)
    assert other.apple_original_transaction_id is None


async def test_a_moved_subscription_stays_moved_through_a_failed_payment(
    client: AsyncClient, test_user: User, other: User, apple: FakeApple
) -> None:
    bought_with = other.apple_app_account_token
    paid_until = now_ms() - 16 * DAY_MS
    apple.subscription(
        token=bought_with, status=GRACE, expiresDate=paid_until, grace_until=now_ms() - 1000
    )
    assert (await _post(client, apple.purchase(), move=True)).status_code == 204
    for status, kind, until in (
        (RETRY, "GRACE_PERIOD_EXPIRED", paid_until),
        (ACTIVE, "DID_RENEW", now_ms() + 30 * DAY_MS),
    ):
        data = apple.subscription(token=bought_with, status=status, expiresDate=until)
        await _notify(client, apple.notification(data, kind))
        assert other.apple_original_transaction_id is None
    assert stripe_service.is_entitled(test_user)


async def test_a_move_does_not_depend_on_when_apple_signed_the_transaction(
    client: AsyncClient, test_user: User, other: User, apple: FakeApple
) -> None:
    # The notification wraps the transaction, so it is signed later, and nothing
    # says that the API signs the transaction anew when it is asked.
    data = apple.subscription(
        token=other.apple_app_account_token, signedDate=now_ms() - 60_000
    )
    await _notify(client, apple.notification(data, "SUBSCRIBED"))
    assert stripe_service.is_entitled(other)
    assert (await _post(client, apple.purchase(), move=True)).status_code == 204
    assert stripe_service.is_entitled(test_user)


async def test_the_account_that_bought_it_does_not_take_it_back_unasked(
    client: AsyncClient, db_session: AsyncSession, test_user: User, other: User, apple: FakeApple
) -> None:
    apple.subscription(token=test_user.apple_app_account_token)
    state = await apple_service.read_purchase(apple.purchase())
    await apple_service.apply_state(db_session, state, for_user=other.id, move=True)
    # The app posts what the Apple ID owns at every launch, without `move`.
    assert (await _post(client, apple.purchase())).status_code == 409
    # Nor by switching to the other product from here, which names this account.
    apple.subscription(token=test_user.apple_app_account_token, productId=ANNUAL)
    assert (await _post(client, apple.purchase())).status_code == 409
    assert stripe_service.is_entitled(other)
    assert not stripe_service.is_entitled(test_user)


async def test_bought_again_from_another_account_it_belongs_to_that_one(
    client: AsyncClient, test_user: User, other: User, apple: FakeApple
) -> None:
    ended = apple.subscription(
        token=other.apple_app_account_token,
        status=EXPIRED,
        renews=False,
        expiresDate=now_ms() - 9 * DAY_MS,
    )
    await _notify(client, apple.notification(ended, "EXPIRED", now_ms() - 8 * DAY_MS))
    assert other.apple_status == "expired"
    # The same Apple ID subscribes again: Apple keeps the original id for good.
    apple.subscription(token=test_user.apple_app_account_token)
    assert (await _post(client, apple.purchase())).status_code == 204
    assert stripe_service.is_entitled(test_user)
    assert other.apple_original_transaction_id is None


async def test_a_second_subscription_does_not_replace_a_running_one(
    client: AsyncClient, test_user: User, apple: FakeApple, caplog: pytest.LogCaptureFixture
) -> None:
    token = test_user.apple_app_account_token
    apple.subscription("1000", token=token)
    await _post(client, apple.purchase("1000"))
    apple.subscription("2000", token=token, status=EXPIRED)
    with caplog.at_level(logging.ERROR):
        resp = await _post(client, apple.purchase("2000"), lang="cs")
    # Not a 204: the app would finish a purchase that is not here.
    assert resp.status_code == 409
    assert "už má jiné předplatné" in resp.json()["detail"]
    assert test_user.apple_original_transaction_id == "1000"
    assert stripe_service.is_entitled(test_user)
    assert "apple_two_subscriptions" in caplog.text


@pytest.mark.parametrize("move", [True, False])
async def test_one_that_runs_replaces_one_whose_payment_failed(
    client: AsyncClient,
    test_user: User,
    other: User,
    apple: FakeApple,
    caplog: pytest.LogCaptureFixture,
    move: bool,
) -> None:
    token = test_user.apple_app_account_token
    failed = apple.subscription("1000", token=token, status=RETRY)
    await _notify(client, apple.notification(failed, "DID_FAIL_TO_RENEW"))
    running = apple.subscription("2000", token=other.apple_app_account_token if move else token)
    if move:
        await _notify(client, apple.notification(running, "SUBSCRIBED"))
    with caplog.at_level(logging.ERROR):
        assert (await _post(client, apple.purchase("2000"), move=move)).status_code == 204
    assert stripe_service.is_entitled(test_user)
    assert other.apple_original_transaction_id is None
    assert "apple_two_subscriptions" in caplog.text


# --- App Review buys in the sandbox, on any account it registers ---


@pytest.fixture
def reviewer(test_user: User, apple: FakeApple, monkeypatch: pytest.MonkeyPatch) -> User:
    monkeypatch.setattr(settings, "apple_accept_sandbox", True)
    return test_user


def _in_sandbox(apple: FakeApple, user: User, id_: str = "1000", **changes: Any) -> Payload:
    return apple.subscription(
        id_, token=user.apple_app_account_token, environment="Sandbox", **changes
    )


async def test_the_sandbox_counts_for_nobody_until_it_is_switched_on(
    client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    apple: FakeApple,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = _in_sandbox(apple, test_user)
    for move in (False, True):
        assert (await _post(client, apple.purchase(), move=move)).status_code == 400
    assert (await _notify(client, apple.notification(data))).status_code == 400
    # Nor if the route let it through.
    monkeypatch.setattr(settings, "apple_accept_sandbox", True)
    state = await apple_service.read_purchase(apple.purchase())
    monkeypatch.setattr(settings, "apple_accept_sandbox", False)
    assert state.environment == "Sandbox"
    assert await apple_service.apply_state(db_session, state, for_user=test_user.id, move=True) is None
    assert test_user.apple_original_transaction_id is None


async def test_a_reviewer_buys_in_the_sandbox(
    client: AsyncClient, reviewer: User, apple: FakeApple
) -> None:
    _in_sandbox(apple, reviewer)
    assert (await _post(client, apple.purchase())).status_code == 204
    assert (reviewer.apple_environment, stripe_service.is_entitled(reviewer)) == ("Sandbox", True)


async def test_what_happens_in_the_sandbox_reaches_the_account(
    client: AsyncClient, reviewer: User, apple: FakeApple
) -> None:
    for status, kind, access in ((ACTIVE, "SUBSCRIBED", True), (EXPIRED, "EXPIRED", False)):
        data = _in_sandbox(apple, reviewer, status=status)
        assert (await _notify(client, apple.notification(data, kind))).status_code == 200
        assert stripe_service.is_entitled(reviewer) is access
    # Asked about in the sandbox, too.
    data = _in_sandbox(apple, reviewer)
    assert (await _notify(client, apple.notification(data, "REFUND_REVERSED"))).status_code == 200
    assert stripe_service.is_entitled(reviewer)


async def test_real_customers_buy_as_before_while_it_is_on(
    client: AsyncClient, reviewer: User, apple: FakeApple
) -> None:
    data = apple.subscription(token=reviewer.apple_app_account_token)
    assert (await _post(client, apple.purchase())).status_code == 204
    assert (await _notify(client, apple.notification(data))).status_code == 200
    assert (reviewer.apple_environment, stripe_service.is_entitled(reviewer)) == ("Production", True)


async def test_what_apple_did_not_sign_for_us_is_still_refused_while_it_is_on(
    client: AsyncClient, reviewer: User, apple: FakeApple
) -> None:
    _in_sandbox(apple, reviewer, bundleId="com.example.other")
    assert (await _post(client, apple.purchase())).status_code == 400
    assert reviewer.apple_status is None


@pytest.mark.parametrize("status", [ACTIVE, RETRY])
async def test_a_free_purchase_never_pushes_out_a_paid_one(
    client: AsyncClient, reviewer: User, apple: FakeApple, status: int
) -> None:
    # In billing retry it gives no access, and Apple may still collect for it.
    paid = apple.subscription(token=reviewer.apple_app_account_token, status=status)
    await _notify(client, apple.notification(paid))
    _in_sandbox(apple, reviewer, "2000")
    for move in (False, True):
        assert (await _post(client, apple.purchase("2000"), move=move)).status_code == 409
    assert reviewer.apple_original_transaction_id == "1000"
    assert reviewer.apple_environment == "Production"


async def test_a_paid_one_takes_over_from_a_free_one(
    client: AsyncClient, reviewer: User, apple: FakeApple
) -> None:
    _in_sandbox(apple, reviewer, "2000")
    assert (await _post(client, apple.purchase("2000"))).status_code == 204
    # One that has ended does not.
    ended = apple.subscription(token=reviewer.apple_app_account_token, status=EXPIRED)
    await _notify(client, apple.notification(ended, "EXPIRED"))
    assert (reviewer.apple_environment, stripe_service.is_entitled(reviewer)) == ("Sandbox", True)
    apple.subscription(token=reviewer.apple_app_account_token)
    assert (await _post(client, apple.purchase())).status_code == 204
    assert reviewer.apple_original_transaction_id == "1000"
    assert (reviewer.apple_environment, stripe_service.is_entitled(reviewer)) == ("Production", True)


async def test_one_free_purchase_is_on_one_account_at_a_time(
    client: AsyncClient, reviewer: User, other: User, apple: FakeApple
) -> None:
    token = other.apple_app_account_token
    await _notify(client, apple.notification(_in_sandbox(apple, other)))
    assert (await _post(client, apple.purchase())).status_code == 409
    assert (await _post(client, apple.purchase(), move=True)).status_code == 204
    assert stripe_service.is_entitled(reviewer)
    assert not stripe_service.is_entitled(other)
    # The other account may have a real one that carries its token.
    assert other.apple_app_account_token == token


async def test_sandbox_access_ends_with_the_switch(
    client: AsyncClient, reviewer: User, apple: FakeApple, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = _in_sandbox(apple, reviewer)
    await _notify(client, apple.notification(data))
    assert stripe_service.is_entitled(reviewer)
    monkeypatch.setattr(settings, "apple_accept_sandbox", False)
    assert not stripe_service.is_entitled(reviewer)
    assert not apple_service.is_live(reviewer)
    assert (await _notify(client, apple.notification(data))).status_code == 400
    assert (await _post(client, apple.purchase())).status_code == 400
    assert not stripe_service.is_entitled(reviewer)


async def test_the_next_reviewer_can_use_the_same_apple_id(
    client: AsyncClient, reviewer: User, other: User, apple: FakeApple
) -> None:
    # Bought on another account, and it has run out there.
    long_ago = now_ms() - 2 * DAY_MS
    ended = _in_sandbox(apple, other, status=EXPIRED, expiresDate=long_ago)
    await _notify(client, apple.notification(ended, "EXPIRED"))
    assert not stripe_service.is_entitled(other)
    # Bought again, the same subscription, now with this account's token.
    _in_sandbox(apple, reviewer)
    assert (await _post(client, apple.purchase())).status_code == 204
    assert stripe_service.is_entitled(reviewer)
    assert other.apple_original_transaction_id is None


async def test_the_sandbox_never_touches_a_real_subscription_of_the_same_number(
    client: AsyncClient, reviewer: User, other: User, apple: FakeApple
) -> None:
    real = apple.subscription(token=other.apple_app_account_token)
    await _notify(client, apple.notification(real))
    _in_sandbox(apple, reviewer)
    assert (await _post(client, apple.purchase(), move=True)).status_code == 502
    assert stripe_service.is_entitled(other)


@pytest.mark.parametrize("status", [ACTIVE, RETRY])
async def test_a_lost_sandbox_message_does_not_stop_the_next_reviewer_from_buying(
    client: AsyncClient, reviewer: User, apple: FakeApple, status: int
) -> None:
    # Apple sends each of them once. With real money this would be "may still be
    # charged", and nothing would be sold for 60 days.
    data = _in_sandbox(apple, reviewer, status=status, expiresDate=now_ms() - 2 * DAY_MS)
    await _notify(client, apple.notification(data))
    assert reviewer.apple_status is not None
    assert (await _profile(client))["apple_purchase_token"] is not None


# --- Two requests at once, each on its own connection ---


@pytest.fixture
async def two_accounts(test_engine: AsyncEngine) -> AsyncGenerator[tuple[int, int]]:
    ids: list[int] = []
    async with AsyncSession(test_engine, expire_on_commit=False) as s:
        for name in ("apple-race-a", "apple-race-b"):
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


def _at(signed_ms: int, status: Status) -> AppleState:
    return AppleState(
        original_transaction_id="race",
        account_token=None,
        product_id=MONTHLY,
        status=status,
        expires_at=datetime.now(UTC) + timedelta(days=9),
        auto_renew=True,
        environment="Production",
        signed_ms=signed_ms,
    )


async def _second_waits(
    engine: AsyncEngine, first: tuple[AppleState, int], second: tuple[AppleState, int]
) -> User | None:
    """Apply ``second`` while ``first`` is applied but not yet committed."""
    async with (
        AsyncSession(engine, expire_on_commit=False) as a,
        AsyncSession(engine, expire_on_commit=False) as b,
    ):
        await apple_service.apply_state(a, first[0], for_user=first[1])
        waiting = asyncio.create_task(apple_service.apply_state(b, second[0], for_user=second[1]))
        done, _ = await asyncio.wait({waiting}, timeout=0.5)
        assert not done
        await a.commit()
        account = await waiting
        await b.commit()
        return account


async def test_of_two_notifications_at_once_the_newer_wins(
    test_engine: AsyncEngine, apple: FakeApple, two_accounts: tuple[int, int]
) -> None:
    uid = two_accounts[0]
    async with AsyncSession(test_engine) as s:
        await apple_service.apply_state(s, _at(1, Status.ACTIVE), for_user=uid)
        await s.commit()
    account = await _second_waits(
        test_engine, (_at(3, Status.REVOKED), uid), (_at(2, Status.ACTIVE), uid)
    )
    assert account is not None
    assert (account.apple_status, account.apple_signed_ms) == ("revoked", 3)


async def test_of_two_accounts_posting_one_new_purchase_only_one_gets_it(
    test_engine: AsyncEngine, apple: FakeApple, two_accounts: tuple[int, int]
) -> None:
    first, second = two_accounts
    state = _at(1, Status.ACTIVE)
    account = await _second_waits(test_engine, (state, first), (state, second))
    assert account is not None
    assert account.id == first


async def test_of_two_subscriptions_landing_on_one_account_the_first_stays(
    test_engine: AsyncEngine, apple: FakeApple, two_accounts: tuple[int, int]
) -> None:
    uid = two_accounts[0]
    state = _at(1, Status.ACTIVE)
    account = await _second_waits(
        test_engine, (state, uid), (state._replace(original_transaction_id="race-2"), uid)
    )
    assert account is not None
    assert account.apple_original_transaction_id == "race"


# --- Not paying twice ---


async def test_checkout_is_refused_with_a_live_apple_subscription(
    client: AsyncClient, test_user: User, apple: FakeApple, monkeypatch: pytest.MonkeyPatch
) -> None:
    stripe = fake_stripe.install(monkeypatch)
    monkeypatch.setattr(settings, "stripe_price_id", "price_m")
    apple.subscription(token=test_user.apple_app_account_token, status=RETRY)
    await _post(client, apple.purchase())
    for lang, words in (("en", "through the App Store"), ("cs", "přes App Store")):
        resp = await client.post(
            "/api/billing/checkout", json={}, headers={"accept-language": lang}
        )
        assert resp.status_code == 409
        assert words in resp.json()["detail"]
    assert stripe.names() == []


@pytest.mark.parametrize(
    ("change", "sold"),
    [
        ({}, True),
        ({"subscription_status": "canceled"}, True),
        ({"subscription_status": "trialing"}, False),
        ({"subscription_status": "unpaid"}, False),
        ({"is_comped": True}, False),
        ({"is_admin": True}, False),
        ({"is_demo": True}, False),
        ({"email_verified_at": None}, False),
    ],
)
async def test_the_app_is_told_when_not_to_sell(
    client: AsyncClient, test_user: User, apple: FakeApple, change: Payload, sold: bool
) -> None:
    for name, value in change.items():
        setattr(test_user, name, value)
    profile = await _profile(client)
    assert (profile["apple_purchase_token"] is not None) is sold
    # What to ask the App Store for comes with the token, and only with it.
    assert profile["apple_product_ids"] == ([MONTHLY, ANNUAL] if sold else [])


async def test_without_an_annual_product_the_app_is_told_of_the_monthly_one_only(
    client: AsyncClient, apple: FakeApple, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "apple_product_id_annual", None)
    assert (await _profile(client))["apple_product_ids"] == [MONTHLY]


async def test_one_bought_in_the_app_covers_the_household(
    client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    apple: FakeApple,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Also one started again in the App Store itself, where the app posts nothing."""
    stripe = fake_stripe.install(monkeypatch)
    buyer = await _member(db_session, test_user.household_id, "buyer")
    test_user.stripe_customer_id = "cus_1"
    stripe.add_checkout("cs_mine", "cus_1")
    assert (await _profile(client))["apple_purchase_token"] is not None

    data = apple.subscription(token=buyer.apple_app_account_token)
    await _notify(client, apple.notification(data, "SUBSCRIBED"))

    profile = await _profile(client)
    assert (profile["is_subscribed"], profile["household_access_email"]) == (True, buyer.email)
    assert (profile["apple_purchase_token"], profile["apple_product_ids"]) == (None, [])
    assert stripe.checkouts["cs_mine"]["status"] == "expired"


async def test_buying_in_the_app_store_itself_closes_the_buyers_own_payment_page(
    client: AsyncClient, test_user: User, apple: FakeApple, monkeypatch: pytest.MonkeyPatch
) -> None:
    stripe = fake_stripe.install(monkeypatch)
    test_user.stripe_customer_id = "cus_1"
    stripe.add_checkout("cs_mine", "cus_1")
    data = apple.subscription(token=test_user.apple_app_account_token)
    await _notify(client, apple.notification(data, "SUBSCRIBED"))
    assert stripe.checkouts["cs_mine"]["status"] == "expired"


async def test_an_older_one_moved_here_closes_the_households_payment_pages(
    client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    other: User,
    apple: FakeApple,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Apple charged for it days ago; the household has it since now."""
    stripe = fake_stripe.install(monkeypatch)
    member = await _member(db_session, test_user.household_id, "member")
    member.stripe_customer_id = "cus_2"
    await db_session.commit()
    stripe.add_checkout("cs_theirs", "cus_2")
    apple.subscription(
        token=other.apple_app_account_token, purchaseDate=now_ms() - 3 * 86_400_000
    )

    assert (await _post(client, apple.purchase(), move=True)).status_code == 204
    assert stripe.checkouts["cs_theirs"]["status"] == "expired"

    # The app posts it again at every launch.
    stripe.calls.clear()
    assert (await _post(client, apple.purchase())).status_code == 204
    assert stripe.names() == []


@pytest.mark.parametrize("stripe_trouble", [None, "down", "refuses"])
async def test_a_payment_page_left_open_is_closed_by_a_purchase_in_the_app(
    client: AsyncClient,
    test_user: User,
    apple: FakeApple,
    monkeypatch: pytest.MonkeyPatch,
    stripe_trouble: str | None,
) -> None:
    stripe = fake_stripe.install(monkeypatch)
    stripe.add_checkout("cs_old", "cus_1")
    down = APIConnectionError("down")  # type: ignore[no-untyped-call]
    stripe.fail["checkout.Session.list"] = down
    test_user.stripe_customer_id = "cus_1"
    data = apple.subscription(token=test_user.apple_app_account_token)
    # Apple's own message can be here before the app's, with Stripe down just then.
    await _notify(client, apple.notification(data, "SUBSCRIBED"))
    assert stripe.checkouts["cs_old"]["status"] == "open"
    if stripe_trouble != "down":
        del stripe.fail["checkout.Session.list"]
    if stripe_trouble == "refuses":
        stripe.stuck_checkout = "cs_old"
    assert (await _post(client, apple.purchase())).status_code == 204
    assert stripe.checkouts["cs_old"]["status"] == ("open" if stripe_trouble else "expired")

    # Such a page lives for a day, so later launches of the app leave Stripe alone.
    stripe.calls.clear()
    apple.subscription(
        token=test_user.apple_app_account_token, purchaseDate=now_ms() - 2 * DAY_MS
    )
    assert (await _post(client, apple.purchase())).status_code == 204
    assert stripe.names() == []


async def test_paying_at_both_is_reported(
    client: AsyncClient, test_user: User, apple: FakeApple, caplog: pytest.LogCaptureFixture
) -> None:
    test_user.subscription_status = "active"
    test_user.stripe_subscription_id = "sub_1"
    apple.subscription(token=test_user.apple_app_account_token)
    with caplog.at_level(logging.ERROR):
        assert (await _post(client, apple.purchase())).status_code == 204
    assert (
        f"billing_in_two_shops user_id={test_user.id} shops=stripe+apple stripe=sub_1 apple=1000"
        in caplog.text
    )


# --- Account changes: we cannot stop Apple ---


async def _subscribed(session: AsyncSession, user: User, renews: bool = True) -> None:
    user.apple_original_transaction_id = "1000"
    user.apple_status = "active"
    user.apple_environment = "Production"
    user.apple_product_id = MONTHLY
    user.apple_expires_at = datetime.now(UTC) + timedelta(days=9)
    user.apple_auto_renew = renews
    user.apple_signed_ms = 1_700_000_000_000
    await session.flush()


NOT_STOPPED = "apple=NOT_stopped_customer_must_cancel_at_apple"


@pytest.mark.parametrize(("renews", "summary"), [(True, NOT_STOPPED), (False, "none")])
async def test_stop_billing_says_that_apple_goes_on(
    db_session: AsyncSession, test_user: User, renews: bool, summary: str
) -> None:
    await _subscribed(db_session, test_user, renews)
    assert await stripe_service.stop_billing(test_user, "cancel_now") == summary


async def test_stop_billing_stops_stripe_and_names_apple(
    db_session: AsyncSession, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    stripe = fake_stripe.install(monkeypatch)
    stripe.customers.add("cus_1")
    stripe.add_sub("sub_1", status="active")
    test_user.stripe_customer_id = "cus_1"
    await _subscribed(db_session, test_user)
    summary = await stripe_service.stop_billing(test_user, "cancel_now")
    assert "sub_1=" in summary
    assert NOT_STOPPED in summary


async def test_an_account_can_be_deleted_with_apple_still_charging(
    unauthed_client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    apple: FakeApple,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await _subscribed(db_session, test_user)
    uid, token = test_user.id, test_user.apple_app_account_token
    await unauthed_client.post(
        "/api/auth/login", json={"email": TEST_EMAIL, "password": TEST_PASSWORD}
    )
    with caplog.at_level(logging.INFO):
        resp = await unauthed_client.post(
            "/api/auth/delete-account", json={"current_password": TEST_PASSWORD}
        )
    assert resp.status_code == 204
    assert f"account_delete_billing_stopped user_id={uid} billing={NOT_STOPPED}" in caplog.text
    # Its renewals find nobody, and are not retried for days.
    renewal = apple.notification(apple.subscription(token=token))
    assert (await _notify(unauthed_client, renewal)).status_code == 200


async def test_deleting_sees_a_purchase_made_while_it_waited(
    unauthed_client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await unauthed_client.post(
        "/api/auth/login", json={"email": TEST_EMAIL, "password": TEST_PASSWORD}
    )

    async def _lock(session: AsyncSession, user_id: int) -> None:
        await session.execute(
            update(User)
            .where(col(User.id) == user_id)
            .values(
                apple_original_transaction_id="1000",
                apple_status="active",
                apple_environment="Production",
                apple_expires_at=datetime.now(UTC) + timedelta(days=9),
                apple_auto_renew=True,
            )
            .execution_options(synchronize_session=False)
        )

    monkeypatch.setattr(stripe_service, "lock_billing", _lock)
    with caplog.at_level(logging.INFO):
        resp = await unauthed_client.post(
            "/api/auth/delete-account", json={"current_password": TEST_PASSWORD}
        )
    assert resp.status_code == 204
    assert NOT_STOPPED in caplog.text


async def test_after_a_new_registration_the_purchase_can_be_restored(
    client: AsyncClient, db_session: AsyncSession, test_user: User, other: User, apple: FakeApple
) -> None:
    await _notify(
        client, apple.notification(apple.subscription(token=other.apple_app_account_token))
    )
    assert stripe_service.is_entitled(other)
    await db_session.execute(delete(User).where(col(User.id) == other.id))
    assert (await _post(client, apple.purchase())).status_code == 204
    assert stripe_service.is_entitled(test_user)


async def test_the_admin_sees_that_apple_goes_on_charging(
    client: AsyncClient, db_session: AsyncSession, test_user: User, other: User
) -> None:
    test_user.is_admin = True
    await _subscribed(db_session, other)
    users = (await client.get("/api/admin/users")).json()["users"]
    assert {u["id"]: u["apple_will_charge"] for u in users} == {
        test_user.id: False,
        other.id: True,
    }
    free = await client.patch(f"/api/admin/users/{other.id}", json={"is_comped": True})
    assert free.json()["apple_will_charge"] is True
    assert (await client.delete(f"/api/admin/users/{other.id}")).status_code == 204
    logged = (await db_session.execute(select(AdminAuditLog))).scalars().all()
    assert [NOT_STOPPED in str(entry.detail) for entry in logged] == [True, True]


# --- The ledger ---


async def _ledger(session: AsyncSession) -> list[AppleTransaction]:
    return list(
        (
            await session.execute(
                select(AppleTransaction)
                .order_by(col(AppleTransaction.purchased_at))
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )


async def test_each_charge_is_one_row_and_a_renewal_another(
    client: AsyncClient, db_session: AsyncSession, test_user: User, apple: FakeApple
) -> None:
    token = test_user.apple_app_account_token
    bought = now_ms() - 30 * DAY_MS
    price: dict[str, Any] = {"price": 4990, "currency": "EUR", "storefront": "CZE"}
    apple.subscription(token=token, transactionId="1000", purchaseDate=bought, **price)
    for _ in range(2):  # the app posts it at every launch
        assert (await _post(client, apple.purchase())).status_code == 204
    renewed = apple.subscription(token=token, transactionId="1001", **price)
    for _ in range(2):  # Apple repeats itself too
        await _notify(client, apple.notification(renewed))

    first, second = await _ledger(db_session)
    assert (first.transaction_id, second.transaction_id) == ("1000", "1001")
    assert first.original_transaction_id == second.original_transaction_id == "1000"
    assert first.user_id == second.user_id == test_user.id
    assert (first.price_milliunits, first.currency, first.storefront) == (4990, "EUR", "CZE")
    assert first.purchased_at.timestamp() * 1000 == pytest.approx(bought)
    assert first.signed_payload.count(".") == 2  # as Apple signed it
    assert first.revoked_at is None

    body = (await client.get("/api/users/export")).json()
    assert [t["transaction_id"] for t in body["apple_transactions"]] == ["1000", "1001"]
    assert body["apple_transactions"][0]["signed_confirmation"] == first.signed_payload


async def test_a_refund_is_written_on_the_charge_it_is_about(
    client: AsyncClient, db_session: AsyncSession, test_user: User, apple: FakeApple
) -> None:
    token = test_user.apple_app_account_token
    then, now = now_ms() - 30 * DAY_MS, now_ms()
    bought: dict[str, Any] = {"transactionId": "1000", "purchaseDate": then}
    apple.subscription(token=token, signedDate=then, **bought)
    await _post(client, apple.purchase())
    refunded = apple.subscription(token=token, signedDate=now, revocationDate=now, **bought)
    # What runs now is the renewal, and that is what the API answers with.
    apple.subscription(token=token, transactionId="1001", signedDate=now)
    await _notify(client, apple.notification(refunded, "REFUND"))

    first, second = await _ledger(db_session)
    assert first.revoked_at is not None and second.revoked_at is None

    # The app still holds the transaction from before the refund.
    late = sign(apple.transaction(appAccountToken=str(token), signedDate=then, **bought))
    assert (await _post(client, late)).status_code == 204
    assert (await _ledger(db_session))[0].revoked_at is not None

    back = apple.transaction(appAccountToken=str(token), signedDate=now + 1, **bought)
    data = apple.subscriptions["1000"] | {"signedTransactionInfo": sign(back)}
    await _notify(client, apple.notification(data, "REFUND_REVERSED"))
    assert [row.revoked_at for row in await _ledger(db_session)] == [None, None]


async def test_a_charge_nobody_here_made_is_kept_and_finds_its_account_later(
    client: AsyncClient, db_session: AsyncSession, test_user: User, apple: FakeApple
) -> None:
    await _notify(client, apple.notification(apple.subscription()))
    assert [row.user_id for row in await _ledger(db_session)] == [None]
    await _post(client, apple.purchase())
    assert [row.user_id for row in await _ledger(db_session)] == [test_user.id]


async def test_a_moved_subscription_leaves_the_old_charges_where_they_were(
    client: AsyncClient, db_session: AsyncSession, test_user: User, other: User, apple: FakeApple
) -> None:
    bought = now_ms() - 30 * DAY_MS
    sold = apple.subscription(token=other.apple_app_account_token, purchaseDate=bought)
    await _notify(client, apple.notification(sold))
    assert (await _post(client, apple.purchase(), move=True)).status_code == 204
    renewed = apple.subscription(token=test_user.apple_app_account_token, transactionId="1001")
    await _notify(client, apple.notification(renewed))
    assert [row.user_id for row in await _ledger(db_session)] == [other.id, test_user.id]


async def test_a_sandbox_charge_says_so(
    client: AsyncClient, db_session: AsyncSession, reviewer: User, apple: FakeApple
) -> None:
    _in_sandbox(apple, reviewer)
    assert (await _post(client, apple.purchase())).status_code == 204
    assert [row.environment for row in await _ledger(db_session)] == ["Sandbox"]


async def test_the_export_has_what_we_store_about_the_purchase(
    client: AsyncClient, db_session: AsyncSession, test_user: User
) -> None:
    empty = (await client.get("/api/users/export")).json()["apple_purchase"]
    assert empty["account_token"] == str(test_user.apple_app_account_token)
    assert empty["original_transaction_id"] is None
    await _subscribed(db_session, test_user)
    full = (await client.get("/api/users/export")).json()["apple_purchase"]
    assert full["original_transaction_id"] == "1000"
    assert full["reported_at"] == "2023-11-14T22:13:20Z"
    # Every apple_ column is in it: a new one has to be added there too.
    assert len(full) == sum(a.key.startswith("apple_") for a in inspect(User).column_attrs)


# --- CSRF ---


async def test_only_apples_own_route_is_csrf_exempt(
    client: AsyncClient, apple: FakeApple, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "csrf_enabled", True)
    apple.subscription()
    assert (await _post(client, apple.purchase())).status_code == 403
    assert (await _notify(client, apple.notification(None, "TEST"))).status_code == 200
