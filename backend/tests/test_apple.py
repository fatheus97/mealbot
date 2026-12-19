"""Apple In-App Purchase as the second source of entitlement.

Through the real endpoints and Apple's own library; see fake_apple for the three
things that are not real.
"""

import asyncio
import hashlib
import logging
from collections.abc import AsyncGenerator, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from appstoreserverlibrary.models.Status import Status
from httpx import AsyncClient, Response
from sqlalchemy import func, inspect
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlmodel import col, delete, select, update

from app.core.config import Settings, settings
from app.core.email_normalize import normalize_email
from app.models.db_models import AdminAuditLog, SaleRecord, User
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
    for name in ("BUNDLE_ID", "APP_ID", "PRODUCT_ID_MONTHLY", "PRIVATE_KEY"):
        monkeypatch.setenv(f"APPLE_{name}", " ")
    loaded = _loaded()
    assert loaded.apple_bundle_id is None
    assert loaded.apple_app_id is None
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


# --- Apple not answering ---


@pytest.mark.parametrize(
    ("broken", "lang", "api_calls"),
    [
        ("api", "en", 2),
        ("unknown subscription", "cs", 2),
        ("revocation check", "en", 0),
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
            apple.api_down = True
        elif broken == "unknown subscription":
            apple.subscriptions.clear()
        elif broken == "revocation check":
            apple.revocation_check_down = True
        else:
            m.setattr(settings, "apple_private_key", "nonsense")
        resp = await _post(client, signed, lang=lang)
    assert resp.status_code == 502
    assert ("nothing is lost" if lang == "en" else "o nic nepřijdete") in resp.json()["detail"]
    assert apple.api_calls == api_calls

    apple.api_down = apple.revocation_check_down = False
    apple.subscription()
    assert (await _post(client, signed)).status_code == 204
    assert stripe_service.is_entitled(test_user)


async def test_a_notification_that_cannot_be_checked_is_not_acknowledged(
    client: AsyncClient, test_user: User, apple: FakeApple
) -> None:
    data = apple.subscription(token=test_user.apple_app_account_token)
    apple.revocation_check_down = True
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
        (ACTIVE, -2, True, False, False),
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
    if access:
        assert (await _profile(client))["apple_subscription"]["payment_failed"] is True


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
    apple.api_down = True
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
    apple.subscription(token=other.apple_app_account_token)
    resp = await _post(client, apple.purchase(), lang="cs")
    assert resp.status_code == 409
    assert "patří k jinému účtu" in resp.json()["detail"]
    # It went to the account that paid, whose notification may still be on its way.
    assert stripe_service.is_entitled(other)
    assert not stripe_service.is_entitled(test_user)

    assert (await _post(client, apple.purchase(), move=True)).status_code == 204
    assert stripe_service.is_entitled(test_user)
    assert not stripe_service.is_entitled(other)
    assert other.apple_original_transaction_id is None


async def test_a_moved_subscription_stays_moved_when_it_renews(
    client: AsyncClient, test_user: User, other: User, apple: FakeApple
) -> None:
    apple.subscription(token=other.apple_app_account_token)
    await _post(client, apple.purchase(), move=True)
    # Apple goes on naming the account that bought it.
    renewed = apple.subscription(
        token=other.apple_app_account_token, expiresDate=now_ms() + 60 * DAY_MS
    )
    await _notify(client, apple.notification(renewed))
    assert stripe_service.is_entitled(test_user)
    assert other.apple_original_transaction_id is None


async def test_the_account_that_bought_it_does_not_take_it_back_unasked(
    client: AsyncClient, db_session: AsyncSession, test_user: User, other: User, apple: FakeApple
) -> None:
    apple.subscription(token=test_user.apple_app_account_token)
    state = await apple_service.read_purchase(apple.purchase())
    await apple_service.apply_state(db_session, state, for_user=other.id, move=True)
    # The app posts what the Apple ID owns at every launch, without `move`.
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
        assert (await _post(client, apple.purchase("2000"))).status_code == 204
    assert test_user.apple_original_transaction_id == "1000"
    assert stripe_service.is_entitled(test_user)
    assert "apple_two_subscriptions" in caplog.text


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
    assert ((await _profile(client))["apple_purchase_token"] is not None) is sold


async def test_paying_at_both_is_reported(
    client: AsyncClient, test_user: User, apple: FakeApple, caplog: pytest.LogCaptureFixture
) -> None:
    test_user.subscription_status = "active"
    test_user.stripe_subscription_id = "sub_1"
    apple.subscription(token=test_user.apple_app_account_token)
    with caplog.at_level(logging.ERROR):
        assert (await _post(client, apple.purchase())).status_code == 204
    assert f"billing_stripe_and_apple user_id={test_user.id} stripe=sub_1 apple=1000" in caplog.text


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


NOT_STOPPED = "apple:1000=NOT_stopped_customer_must_cancel_at_apple"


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
