"""Tests for Stripe billing: the entitlement gate, the checkout/portal/webhook
router, and the subscription-state mirror.

No real Stripe calls are made — the service's network functions and
``construct_event`` are monkeypatched. What we assert is *our* logic: who is
entitled, what status codes the router returns, and that a webhook event mutates
the mirrored state on the right user.
"""

import time
from collections.abc import Iterator
from datetime import datetime
from typing import Any

import pytest
import stripe
from fastapi import HTTPException
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_active_subscription
from app.core.config import settings
from app.core.csrf import _CSRF_EXEMPT_PATHS
from app.core.email_normalize import normalize_email
from app.models.db_models import User
from app.services import stripe_service
from tests import fake_stripe


# --------------------------------------------------------------------------- #
# is_entitled — the single source of truth for the paywall
# --------------------------------------------------------------------------- #
def _user(
    *,
    is_admin: bool = False,
    is_demo: bool = False,
    is_comped: bool = False,
    subscription_status: str = "none",
    subscription_price_id: str | None = None,
    subscription_event_ts: int | None = None,
) -> User:
    email = "e@example.com"
    return User(
        email=email,
        normalized_email=normalize_email(email),
        hashed_password="x",
        is_admin=is_admin,
        is_demo=is_demo,
        is_comped=is_comped,
        subscription_status=subscription_status,
        subscription_price_id=subscription_price_id,
        subscription_event_ts=subscription_event_ts,
    )


def test_is_entitled_billing_off_allows_everyone(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", False)
    # Even an unsubscribed, non-privileged user is entitled while billing is off.
    assert stripe_service.is_entitled(_user(subscription_status="none")) is True


def test_is_entitled_admin_bypasses_paywall(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    assert stripe_service.is_entitled(_user(is_admin=True)) is True


def test_is_entitled_demo_bypasses_paywall(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    assert stripe_service.is_entitled(_user(is_demo=True)) is True


def test_is_entitled_comped_bypasses_paywall(monkeypatch: pytest.MonkeyPatch) -> None:
    # Comped ("friendlist"/grandfathered) users keep access without subscribing.
    monkeypatch.setattr(settings, "billing_enabled", True)
    assert stripe_service.is_entitled(_user(is_comped=True)) is True


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        ("trialing", True),
        ("active", True),
        ("past_due", True),
        ("none", False),
        ("canceled", False),
        ("unpaid", False),
        ("incomplete", False),
        ("incomplete_expired", False),
    ],
)
def test_is_entitled_by_status(monkeypatch: pytest.MonkeyPatch, status: str, expected: bool) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    assert stripe_service.is_entitled(_user(subscription_status=status)) is expected


# --------------------------------------------------------------------------- #
# apply_subscription — mirroring a Stripe Subscription object
# --------------------------------------------------------------------------- #
def test_apply_subscription_mirrors_top_level_fields() -> None:
    user = _user()
    stripe_service.apply_subscription(
        user,
        {"id": "sub_1", "status": "active", "current_period_end": 1893456000},
    )
    assert user.stripe_subscription_id == "sub_1"
    assert user.subscription_status == "active"
    assert user.current_period_end is not None
    assert user.current_period_end.year == 2030


def test_apply_subscription_mirrors_cancel_at_period_end() -> None:
    user = _user()
    stripe_service.apply_subscription(
        user, {"id": "s", "status": "trialing", "cancel_at_period_end": True}
    )
    assert user.cancel_at_period_end is True
    # Reactivating (un-canceling) in the portal flips it back.
    stripe_service.apply_subscription(
        user, {"id": "s", "status": "trialing", "cancel_at_period_end": False}
    )
    assert user.cancel_at_period_end is False


def test_apply_subscription_mirrors_a_flexible_billing_cancel() -> None:
    """The Portal on flexible billing mode sets ``cancel_at`` to the period end
    and leaves the flag false. Unread, a person who had just cancelled was still
    told that the trial turns into a paid subscription."""
    user = _user()
    sub = {"id": "s", "status": "trialing", "current_period_end": 1893456000}
    stripe_service.apply_subscription(
        user, {**sub, "cancel_at_period_end": False, "cancel_at": 1893456000}
    )
    assert user.cancel_at_period_end is True
    # Renewed in the Portal: the date is cleared.
    stripe_service.apply_subscription(
        user, {**sub, "cancel_at_period_end": False, "cancel_at": None}
    )
    assert user.cancel_at_period_end is False
    # An end date past this period still renews once.
    stripe_service.apply_subscription(
        user, {**sub, "cancel_at_period_end": False, "cancel_at": 1893456000 + 86_400}
    )
    assert user.cancel_at_period_end is False


def test_apply_subscription_reads_item_level_period_end() -> None:
    """Stripe's 2025 'basil' API moved current_period_end onto the item."""
    user = _user()
    stripe_service.apply_subscription(
        user,
        {
            "id": "sub_2",
            "status": "trialing",
            # no top-level current_period_end
            "items": {"data": [{"current_period_end": 1893456000}]},
        },
    )
    assert user.subscription_status == "trialing"
    assert user.current_period_end is not None
    assert user.current_period_end.year == 2030


def test_apply_subscription_missing_period_end_leaves_none() -> None:
    user = _user()
    stripe_service.apply_subscription(user, {"id": "sub_3", "status": "active"})
    assert user.subscription_status == "active"
    assert user.current_period_end is None


def test_apply_subscription_ignores_non_string_status() -> None:
    user = _user(subscription_status="active")
    stripe_service.apply_subscription(user, {"id": "sub_4", "status": None})
    # A malformed event must not clobber a known-good status.
    assert user.subscription_status == "active"


def test_apply_subscription_ignores_stale_out_of_order_event() -> None:
    """A later-arriving but OLDER event must not overwrite newer mirrored state."""
    user = _user()
    # Newer event (created=200): subscription got canceled.
    applied = stripe_service.apply_subscription(
        user, {"id": "s", "status": "canceled"}, event_created=200
    )
    assert applied is True
    assert user.subscription_status == "canceled"
    assert user.subscription_event_ts == 200

    # Stale event (created=100, e.g. a delayed pre-cancellation 'active') arrives
    # second — must be ignored so the canceled user stays locked out.
    applied = stripe_service.apply_subscription(
        user, {"id": "s", "status": "active"}, event_created=100
    )
    assert applied is False
    assert user.subscription_status == "canceled"  # unchanged
    assert user.subscription_event_ts == 200  # watermark not moved backwards


def test_apply_subscription_applies_newer_event() -> None:
    user = _user()
    stripe_service.apply_subscription(user, {"id": "s", "status": "active"}, event_created=100)
    applied = stripe_service.apply_subscription(
        user, {"id": "s", "status": "canceled"}, event_created=200
    )
    assert applied is True
    assert user.subscription_status == "canceled"
    assert user.subscription_event_ts == 200


def test_apply_subscription_equal_timestamp_still_applies() -> None:
    """Equal timestamps (idempotent redelivery) apply — the guard is strict-older."""
    user = _user()
    stripe_service.apply_subscription(user, {"id": "s", "status": "active"}, event_created=100)
    applied = stripe_service.apply_subscription(
        user, {"id": "s", "status": "active"}, event_created=100
    )
    assert applied is True
    assert user.subscription_status == "active"


async def test_ensure_customer_uses_stable_idempotency_key(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The Customer create must carry a per-user idempotency key so two racing
    /checkout calls resolve to the same Customer (no orphaned duplicate)."""
    captured: dict[str, Any] = {}

    class _FakeCustomer:
        id = "cus_fake"

    def _fake_create(**kwargs: Any) -> _FakeCustomer:
        captured.update(kwargs)
        return _FakeCustomer()

    monkeypatch.setattr(stripe.Customer, "create", _fake_create)

    cid = await stripe_service._ensure_customer(test_user, db_session)

    assert cid == "cus_fake"
    assert test_user.stripe_customer_id == "cus_fake"
    assert captured["idempotency_key"] == f"customer_create_user_{test_user.id}"
    assert captured["metadata"] == {"user_id": str(test_user.id)}


async def test_ensure_customer_returns_existing_without_create(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A user that already has a customer id must not hit Stripe again."""
    test_user.stripe_customer_id = "cus_existing"

    def _boom(**kwargs: Any) -> None:
        raise AssertionError("Customer.create must not be called")

    monkeypatch.setattr(stripe.Customer, "create", _boom)
    cid = await stripe_service._ensure_customer(test_user, db_session)
    assert cid == "cus_existing"


async def test_create_checkout_forwards_configured_trial_period(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Checkout must forward settings.trial_period_days into subscription_data
    verbatim — the trial length is a config knob, not a hardcoded literal. Uses a
    sentinel (7) that differs from any shipped default, so it guards the *wiring*
    (config → Stripe), not a specific number; this is the regression guard for the
    14→10 change and any future tuning."""
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")
    monkeypatch.setattr(settings, "trial_period_days", 7)  # sentinel ≠ default
    # Avoid Customer.create + the SDK global mutations leaking across tests.
    test_user.stripe_customer_id = "cus_existing"
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)

    captured: dict[str, Any] = {}

    class _FakeSession:
        url = "https://checkout.stripe.test/session/abc"

    def _fake_session_create(**kwargs: Any) -> _FakeSession:
        captured.update(kwargs)
        return _FakeSession()

    monkeypatch.setattr(stripe.checkout.Session, "create", _fake_session_create)
    fake_stripe.nothing_running(monkeypatch)

    url = await stripe_service.create_checkout_session(test_user, db_session)

    assert url == "https://checkout.stripe.test/session/abc"
    assert captured["subscription_data"] == {"trial_period_days": 7}
    # /app, not the root — the SPA's namespace since the landing-page split
    # (docs/landing-page-plan.md); the root now hosts a marketing page with
    # no billing-return handler.
    # Stripe fills in the session id; the SPA hands it to /billing/checkout/confirm.
    assert captured["success_url"] == (
        f"{settings.frontend_base_url}/app?billing=success&session_id={{CHECKOUT_SESSION_ID}}"
    )
    assert captured["cancel_url"] == f"{settings.frontend_base_url}/app?billing=cancel"


async def test_create_portal_session_points_at_app_namespace(
    test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    """create_portal_session's return_url must target /app, same rationale as
    the checkout success/cancel URLs above."""
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    test_user.stripe_customer_id = "cus_existing"
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)

    captured: dict[str, Any] = {}

    class _FakePortalSession:
        url = "https://billing.stripe.test/portal/xyz"

    def _fake_portal_create(**kwargs: Any) -> _FakePortalSession:
        captured.update(kwargs)
        return _FakePortalSession()

    monkeypatch.setattr(stripe.billing_portal.Session, "create", _fake_portal_create)

    url = await stripe_service.create_portal_session(test_user)

    assert url == "https://billing.stripe.test/portal/xyz"
    assert captured["return_url"] == f"{settings.frontend_base_url}/app?billing=managed"


def test_require_stripe_configures_timeout_and_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    """_require_stripe sets the API key + an explicit timeout/retry policy so
    outbound calls don't silently inherit the SDK's 80s default."""
    # setattr registers the originals for auto-restore, so this can't leak state.
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_max_retries", 3)
    monkeypatch.setattr(settings, "stripe_timeout_seconds", 12)

    stripe_service._require_stripe()

    assert stripe.api_key == "sk_test_x"
    assert stripe.max_network_retries == 3
    assert stripe.default_http_client is not None


def test_require_stripe_raises_without_secret_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_secret_key", None)
    with pytest.raises(RuntimeError):
        stripe_service._require_stripe()


def test_billing_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_secret_key", None)
    monkeypatch.setattr(settings, "stripe_price_id", None)
    assert stripe_service.billing_configured() is False
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")
    assert stripe_service.billing_configured() is True


# --------------------------------------------------------------------------- #
# require_active_subscription — the FastAPI gate dependency
# --------------------------------------------------------------------------- #
async def test_gate_allows_entitled_user(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    user = _user(subscription_status="active")
    assert await require_active_subscription(current_user=user) is user


async def test_gate_blocks_unentitled_user(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    user = _user(subscription_status="none")
    with pytest.raises(HTTPException) as exc:
        await require_active_subscription(current_user=user)
    assert exc.value.status_code == 402


# --------------------------------------------------------------------------- #
# Gate wiring — the actual generation routes reject an unentitled caller with 402
# --------------------------------------------------------------------------- #
async def test_recipe_generate_gated_402(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    resp = await client.post("/api/recipe/generate", json={"meal_type": "main_course"})
    assert resp.status_code == 402


async def test_plan_gated_402(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    resp = await client.post("/api/plan?days=2", json={})
    assert resp.status_code == 402


async def test_regenerate_gated_402(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    resp = await client.post("/api/plan/1/regenerate", json={})
    assert resp.status_code == 402


async def test_fridge_scan_gated_402(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    resp = await client.post(
        "/api/fridge/scan",
        files={"file": ("r.jpg", b"not-a-real-image", "image/jpeg")},
    )
    assert resp.status_code == 402


# --------------------------------------------------------------------------- #
# Checkout / Portal router
# --------------------------------------------------------------------------- #
async def test_checkout_503_when_billing_disabled(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", False)
    resp = await client.post("/api/billing/checkout")
    assert resp.status_code == 503


async def test_checkout_503_when_enabled_but_unconfigured(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", None)
    monkeypatch.setattr(settings, "stripe_price_id", None)
    resp = await client.post("/api/billing/checkout")
    assert resp.status_code == 503


async def test_checkout_403_for_demo(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")
    test_user.is_demo = True

    async def _boom(*a: Any, **k: Any) -> None:  # must never be reached
        raise AssertionError("checkout must not start for a demo user")

    monkeypatch.setattr(stripe_service, "create_checkout_session", _boom)
    resp = await client.post("/api/billing/checkout")
    assert resp.status_code == 403


async def test_checkout_returns_url(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")

    async def _fake_checkout(
        user: User, session: AsyncSession, plan: str = "monthly", locale: str = "en"
    ) -> str:
        return "https://checkout.stripe.test/session/abc"

    monkeypatch.setattr(stripe_service, "create_checkout_session", _fake_checkout)
    resp = await client.post("/api/billing/checkout")
    assert resp.status_code == 200
    assert resp.json()["url"] == "https://checkout.stripe.test/session/abc"


async def test_checkout_refused_mid_request_logs_apart_from_an_outage(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Deactivated or deleted while the Checkout waited on the billing lock: same
    502 for the client, but a log line an outage alert won't count."""
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")

    async def _blocked(
        user: User, session: AsyncSession, plan: str = "monthly", locale: str = "en"
    ) -> str:
        raise stripe_service.CheckoutBlocked("locked out meanwhile")

    monkeypatch.setattr(stripe_service, "create_checkout_session", _blocked)
    resp = await client.post("/api/billing/checkout")

    assert resp.status_code == 502
    assert "checkout_refused_account_changed" in caplog.text
    assert "Checkout creation failed" not in caplog.text


# --------------------------------------------------------------------------- #
# Plan selection (monthly / annual) + annual detection — the reprice PR
# --------------------------------------------------------------------------- #
def test_price_id_for_plan_resolves_each_plan(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_price_id", "price_monthly")
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_annual")
    assert stripe_service._price_id_for_plan("monthly") == "price_monthly"
    assert stripe_service._price_id_for_plan("annual") == "price_annual"


def test_price_id_for_plan_annual_unconfigured_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_price_id", "price_monthly")
    monkeypatch.setattr(settings, "stripe_price_id_annual", None)
    with pytest.raises(RuntimeError):
        stripe_service._price_id_for_plan("annual")


def test_annual_available_reflects_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_price_id_annual", None)
    assert stripe_service.annual_available() is False
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_annual")
    assert stripe_service.annual_available() is True


async def test_create_checkout_uses_annual_price(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """plan='annual' must put the ANNUAL price id in the Checkout line item — the
    regression guard against silently charging the monthly price for an annual pick."""
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_monthly")
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_annual")
    test_user.stripe_customer_id = "cus_existing"
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)

    captured: dict[str, Any] = {}

    class _FakeSession:
        url = "https://checkout.stripe.test/session/annual"

    def _fake_session_create(**kwargs: Any) -> _FakeSession:
        captured.update(kwargs)
        return _FakeSession()

    monkeypatch.setattr(stripe.checkout.Session, "create", _fake_session_create)
    fake_stripe.nothing_running(monkeypatch)

    url = await stripe_service.create_checkout_session(test_user, db_session, "annual")
    assert url == "https://checkout.stripe.test/session/annual"
    assert captured["line_items"] == [{"price": "price_annual", "quantity": 1}]


def test_apply_subscription_stores_price_id() -> None:
    user = _user()
    stripe_service.apply_subscription(
        user,
        {
            "id": "sub_a",
            "status": "active",
            "items": {"data": [{"price": {"id": "price_annual"}}]},
        },
    )
    assert user.subscription_price_id == "price_annual"


def test_apply_subscription_keeps_price_id_when_payload_lacks_items() -> None:
    # A payload without items (or without a price) must NOT blank a known price id.
    user = _user(subscription_price_id="price_monthly")
    stripe_service.apply_subscription(user, {"id": "s", "status": "active"})
    assert user.subscription_price_id == "price_monthly"


def test_apply_subscription_reads_bare_string_price() -> None:
    # Tolerate items[0].price being the bare id string (unexpanded) — the _extract_
    # price_id str branch, so a differently-expanded webhook still mirrors the plan.
    user = _user()
    stripe_service.apply_subscription(
        user,
        {"id": "s", "status": "active", "items": {"data": [{"price": "price_annual"}]}},
    )
    assert user.subscription_price_id == "price_annual"


def test_apply_subscription_plan_switch_overwrites_price_id() -> None:
    # A Customer-Portal switch monthly→annual arrives as a NEWER event and must
    # update the mirrored price id (so is_annual/6b sees the new plan).
    user = _user(subscription_price_id="price_monthly", subscription_event_ts=100)
    applied = stripe_service.apply_subscription(
        user,
        {"id": "s", "status": "active", "items": {"data": [{"price": {"id": "price_annual"}}]}},
        event_created=200,
    )
    assert applied is True
    assert user.subscription_price_id == "price_annual"


def test_apply_subscription_stale_event_does_not_clobber_price_id() -> None:
    # The monotonic guard: a STALE event (older than the last applied) is skipped
    # wholesale, so it can never overwrite the price id with an out-of-order plan —
    # the money-critical interaction 6b's annual detection depends on.
    user = _user(subscription_price_id="price_annual", subscription_event_ts=200)
    applied = stripe_service.apply_subscription(
        user,
        {"id": "s", "status": "active", "items": {"data": [{"price": {"id": "price_monthly"}}]}},
        event_created=100,  # older than 200 → skipped
    )
    assert applied is False
    assert user.subscription_price_id == "price_annual"  # unchanged


def test_is_annual(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_annual")
    assert stripe_service.is_annual(_user(subscription_price_id="price_annual")) is True
    assert stripe_service.is_annual(_user(subscription_price_id="price_monthly")) is False
    assert stripe_service.is_annual(_user(subscription_price_id=None)) is False
    # Annual not configured → nobody is "annual".
    monkeypatch.setattr(settings, "stripe_price_id_annual", None)
    assert stripe_service.is_annual(_user(subscription_price_id="price_annual")) is False


async def test_checkout_annual_400_when_unconfigured(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_monthly")
    monkeypatch.setattr(settings, "stripe_price_id_annual", None)

    async def _boom(*a: Any, **k: Any) -> None:  # must never be reached — the 400 fires first
        raise AssertionError("checkout must not start for an unavailable annual plan")

    monkeypatch.setattr(stripe_service, "create_checkout_session", _boom)
    resp = await client.post("/api/billing/checkout", json={"plan": "annual"})
    assert resp.status_code == 400


async def test_checkout_forwards_selected_plan(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_monthly")
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_annual")

    captured: dict[str, Any] = {}

    async def _fake_checkout(
        user: User, session: AsyncSession, plan: str = "monthly", locale: str = "en"
    ) -> str:
        captured["plan"] = plan
        return "https://checkout.stripe.test/session/x"

    monkeypatch.setattr(stripe_service, "create_checkout_session", _fake_checkout)
    resp = await client.post("/api/billing/checkout", json={"plan": "annual"})
    assert resp.status_code == 200
    assert captured["plan"] == "annual"


async def test_checkout_invalid_plan_422(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_monthly")
    resp = await client.post("/api/billing/checkout", json={"plan": "weekly"})
    assert resp.status_code == 422


async def test_config_exposes_annual_availability(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_annual")
    resp = await client.get("/api/config")
    assert resp.status_code == 200
    assert resp.json()["annual_billing_available"] is True
    monkeypatch.setattr(settings, "stripe_price_id_annual", None)
    resp = await client.get("/api/config")
    assert resp.json()["annual_billing_available"] is False


async def test_checkout_502_on_stripe_error(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")

    async def _fail(user: User, session: AsyncSession) -> str:
        raise RuntimeError("stripe down")

    monkeypatch.setattr(stripe_service, "create_checkout_session", _fail)
    resp = await client.post("/api/billing/checkout")
    assert resp.status_code == 502


async def test_portal_400_when_no_customer(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")
    test_user.stripe_customer_id = None
    resp = await client.post("/api/billing/portal")
    assert resp.status_code == 400


async def test_portal_returns_url(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")
    test_user.stripe_customer_id = "cus_abc"

    async def _fake_portal(user: User, locale: str = "en") -> str:
        return "https://billing.stripe.test/portal/xyz"

    monkeypatch.setattr(stripe_service, "create_portal_session", _fake_portal)
    resp = await client.post("/api/billing/portal")
    assert resp.status_code == 200
    assert resp.json()["url"] == "https://billing.stripe.test/portal/xyz"


# --------------------------------------------------------------------------- #
# Webhook
# --------------------------------------------------------------------------- #
def test_construct_event_does_not_require_api_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """Webhook signature verification is pure HMAC over the webhook secret — it
    must NOT depend on STRIPE_SECRET_KEY. A partially-configured env (webhook
    secret set, API key missing) must still reach signature verification (and
    fail there on a bad signature), not raise a 'key missing' RuntimeError."""
    monkeypatch.setattr(settings, "stripe_secret_key", None)
    monkeypatch.setattr(settings, "stripe_webhook_secret", "whsec_test_secret")
    with pytest.raises(stripe.SignatureVerificationError):
        stripe_service.construct_event(b"{}", "t=1,v1=deadbeef")


async def test_webhook_400_on_bad_signature(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def _raise(payload: bytes, sig: str) -> stripe.Event:
        raise ValueError("bad signature")

    monkeypatch.setattr(stripe_service, "construct_event", _raise)
    resp = await client.post(
        "/api/billing/webhook",
        content=b"{}",
        headers={"stripe-signature": "t=1,v1=deadbeef"},
    )
    assert resp.status_code == 400


def _stripe_event(payload: dict[str, Any]) -> stripe.Event:
    """Wrap a webhook payload in a real ``stripe.Event`` (a stripe>=15
    ``StripeObject``, NOT a plain dict) so these tests exercise the actual SDK
    runtime. Plain-dict fixtures hide that v15 dropped the dict methods from
    ``StripeObject`` (``.get()`` raises AttributeError, ``dict(obj)`` raises
    TypeError) — the mocked-path blind spot that let the jsonref outage ship.
    ``id``/``object`` are defaulted so callers specify only the fields under test.
    """
    payload.setdefault("id", "evt_test")
    payload.setdefault("object", "event")
    return stripe.Event.construct_from(payload, "sk_test")


async def test_webhook_updates_subscription_state(
    client: AsyncClient, test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_user.stripe_customer_id = "cus_hook"
    await db_session.flush()

    event = _stripe_event({
        "type": "customer.subscription.updated",
        "data": {
            "object": {
                "id": "sub_hook",
                "customer": "cus_hook",
                "status": "active",
                "current_period_end": 1893456000,
            }
        },
    })
    monkeypatch.setattr(stripe_service, "construct_event", lambda p, s: event)

    resp = await client.post(
        "/api/billing/webhook",
        content=b"{}",
        headers={"stripe-signature": "sig"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"received": True}

    await db_session.refresh(test_user)
    assert test_user.subscription_status == "active"
    assert test_user.stripe_subscription_id == "sub_hook"


async def test_webhook_out_of_order_delivery_does_not_resurrect_access(
    client: AsyncClient, test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The revenue-leak scenario from the adversarial review: a terminal
    'canceled' event processed first, then a delayed pre-cancellation 'active'
    event. The stale event must NOT re-grant access."""
    fake = fake_stripe.install(monkeypatch)
    fake.add_sub("sub_r", customer="cus_race", status="canceled")
    test_user.stripe_customer_id = "cus_race"
    await db_session.flush()

    cancel_event = _stripe_event({
        "type": "customer.subscription.deleted",
        "created": 200,
        "data": {"object": {"id": "sub_r", "customer": "cus_race", "status": "canceled"}},
    })
    stale_active_event = _stripe_event({
        "type": "customer.subscription.updated",
        "created": 100,  # generated BEFORE the cancellation, delivered AFTER
        "data": {"object": {"id": "sub_r", "customer": "cus_race", "status": "active"}},
    })

    # Cancellation lands first.
    monkeypatch.setattr(stripe_service, "construct_event", lambda p, s: cancel_event)
    resp = await client.post(
        "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
    )
    assert resp.status_code == 200
    await db_session.refresh(test_user)
    assert test_user.subscription_status == "canceled"

    # Stale 'active' lands second — must be ignored.
    monkeypatch.setattr(stripe_service, "construct_event", lambda p, s: stale_active_event)
    resp = await client.post(
        "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
    )
    assert resp.status_code == 200
    await db_session.refresh(test_user)
    assert test_user.subscription_status == "canceled"  # access stays revoked


async def test_webhook_unknown_customer_is_noop(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    event = _stripe_event({
        "type": "customer.subscription.updated",
        "data": {"object": {"id": "sub_x", "customer": "cus_nobody", "status": "active"}},
    })
    monkeypatch.setattr(stripe_service, "construct_event", lambda p, s: event)
    resp = await client.post(
        "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
    )
    # No matching user — accepted (2xx) so Stripe doesn't retry a benign event.
    assert resp.status_code == 200


async def test_webhook_ignores_unrelated_event(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_user.stripe_customer_id = "cus_hook"
    event = _stripe_event({
        "type": "invoice.paid",
        "data": {"object": {"customer": "cus_hook"}},
    })
    monkeypatch.setattr(stripe_service, "construct_event", lambda p, s: event)
    resp = await client.post(
        "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
    )
    assert resp.status_code == 200
    # Non-subscription events don't touch the mirror.
    assert test_user.subscription_status == "none"


# --------------------------------------------------------------------------- #
# UserRead contract — the SPA gates paid UI on is_subscribed
# --------------------------------------------------------------------------- #
def test_user_to_read_exposes_subscription(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.models.user_schemas import user_to_read

    monkeypatch.setattr(settings, "billing_enabled", True)
    u = _user(subscription_status="active")
    u.id = 1
    u.cancel_at_period_end = True
    read = user_to_read(u)
    assert read.subscription_status == "active"
    assert read.is_subscribed is True
    assert read.cancel_at_period_end is True
    assert read.is_comped is False


def test_user_to_read_exposes_is_comped(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.models.user_schemas import user_to_read

    u = _user(is_comped=True)
    u.id = 2
    read = user_to_read(u)
    assert read.is_comped is True


@pytest.mark.parametrize(
    ("customer_id", "expected"),
    [(None, False), ("", False), ("cus_123", True)],
)
def test_user_to_read_exposes_has_stripe_customer(customer_id: str | None, expected: bool) -> None:
    """A comped account still billed by Stripe gets a Portal button only when
    the Portal can open: the same truthiness test POST /billing/portal applies."""
    from app.models.user_schemas import user_to_read

    u = _user(is_comped=True, subscription_status="active")
    u.id = 3
    u.stripe_customer_id = customer_id
    assert user_to_read(u).has_stripe_customer is expected


def test_user_to_read_exposes_subscription_plan(monkeypatch: pytest.MonkeyPatch) -> None:
    """Settings' state line names the plan by the same is_annual() the
    monthly-only feedback credit uses, a retired annual Price included."""
    from app.models.user_schemas import user_to_read

    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_annual")
    monkeypatch.setattr(settings, "stripe_price_ids_annual_legacy", "price_annual_old")
    cases = {
        None: None,
        "price_monthly": "monthly",
        "price_annual": "annual",
        "price_annual_old": "annual",
    }
    for i, (price_id, plan) in enumerate(cases.items(), start=1):
        u = _user(subscription_status="active", subscription_price_id=price_id)
        u.id = i
        assert user_to_read(u).subscription_plan == plan, price_id


# --------------------------------------------------------------------------- #
# Regression guard: the webhook must stay CSRF-exempt (Stripe can't send our token)
# --------------------------------------------------------------------------- #
def test_webhook_path_is_csrf_exempt() -> None:
    assert "/api/billing/webhook" in _CSRF_EXEMPT_PATHS


# --------------------------------------------------------------------------- #
# Feedback credit (6b) — labeled invoice-item credit helpers. The SIGN is money-
# critical: a credit is a NEGATIVE invoice item; a flip would CHARGE the user.
# --------------------------------------------------------------------------- #
async def test_apply_feedback_invoice_credit_posts_negative_item(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)
    captured: dict[str, Any] = {}

    def _fake_create(**kwargs: Any) -> object:
        captured.update(kwargs)
        return object()

    monkeypatch.setattr(stripe.InvoiceItem, "create", _fake_create)
    await stripe_service.apply_feedback_invoice_credit(
        "cus_1",
        100,
        idempotency_key="k1",
        description="Feedback reward (thanks for your report!)",
        metadata={"feedback_report_id": "42", "kind": "feedback_credit"},
    )
    assert captured["customer"] == "cus_1"
    assert captured["amount"] == -100  # NEGATIVE = credit (not a charge)
    assert captured["currency"] == "eur"
    assert captured["idempotency_key"] == "k1"
    assert captured["description"] == "Feedback reward (thanks for your report!)"
    assert captured["metadata"] == {"feedback_report_id": "42", "kind": "feedback_credit"}


class _FakeItem:
    def __init__(self, d: dict[str, Any]) -> None:
        self._d = d

    def to_dict(self) -> dict[str, Any]:
        return self._d


class _FakeItems:
    """Mimics a Stripe ListObject: iterated via ``auto_paging_iter`` (as the code does)."""

    def __init__(self, data: list[dict[str, Any]]) -> None:
        self._data = data

    def auto_paging_iter(self) -> Iterator[_FakeItem]:
        return iter([_FakeItem(d) for d in self._data])


async def test_pending_feedback_credit_cents_sums_only_our_negative_items(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)

    data = [
        {"amount": -100, "metadata": {"kind": "feedback_credit"}},  # counted
        {"amount": -150, "metadata": {"kind": "feedback_credit"}},  # counted
        {"amount": -200, "metadata": {"kind": "other"}},  # ignored — not our credit
        {"amount": 300, "metadata": {"kind": "feedback_credit"}},  # ignored — positive (a charge)
        {"amount": -50, "metadata": {}},  # ignored — no marker
    ]
    monkeypatch.setattr(stripe.InvoiceItem, "list", lambda **kwargs: _FakeItems(data))
    # Only the two feedback-kind negative items count: 100 + 150 = 250.
    assert await stripe_service.pending_feedback_credit_cents("cus_1") == 250


async def test_pending_feedback_credit_cents_empty_is_zero(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)
    monkeypatch.setattr(stripe.InvoiceItem, "list", lambda **kwargs: _FakeItems([]))
    assert await stripe_service.pending_feedback_credit_cents("cus_1") == 0


def _stripe_offline(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)


@pytest.mark.parametrize(
    ("txns", "expected"),
    [
        ([{"type": "charge", "fee": 45, "amount": 499}], True),
        ([{"type": "stripe_fee", "fee": 0, "amount": -120}], True),
        # A payout moves money but costs nothing; a POSITIVE stripe_fee is a fee refund.
        ([{"type": "payout", "fee": 0, "amount": -5000}, {"type": "stripe_fee", "fee": 0, "amount": 30}], False),
        ([], False),
    ],
    ids=["fee-on-a-charge", "fee-transaction", "no-fee-charged", "no-transactions"],
)
async def test_stripe_fees_charged(
    monkeypatch: pytest.MonkeyPatch, txns: list[dict[str, Any]], expected: bool
) -> None:
    _stripe_offline(monkeypatch)
    monkeypatch.setattr(stripe.BalanceTransaction, "list", lambda **kwargs: _FakeItems(txns))
    assert await stripe_service.stripe_fees_charged(datetime(2026, 9, 1), datetime(2026, 10, 1)) is expected


async def test_stripe_fees_charged_reads_a_naive_window_as_utc(monkeypatch: pytest.MonkeyPatch) -> None:
    """The billing job passes naive UTC. ``naive.timestamp()`` reads it as the HOST's
    local time, so on a non-UTC host the month window would shift by the offset.
    Forcing a non-UTC zone is what makes this test able to fail."""
    _stripe_offline(monkeypatch)
    captured: dict[str, Any] = {}

    def fake_list(**kwargs: Any) -> _FakeItems:
        captured.update(kwargs)
        return _FakeItems([])

    monkeypatch.setattr(stripe.BalanceTransaction, "list", fake_list)
    monkeypatch.setenv("TZ", "America/New_York")
    time.tzset()
    try:
        await stripe_service.stripe_fees_charged(datetime(2026, 9, 1), datetime(2026, 10, 1))
    finally:
        monkeypatch.undo()
        time.tzset()
    # 2026-09-01T00:00Z and 2026-10-01T00:00Z.
    assert captured["created"] == {"gte": 1788220800, "lt": 1790812800}


async def test_stripe_fees_charged_requires_a_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_secret_key", None)
    with pytest.raises(RuntimeError):
        await stripe_service.stripe_fees_charged(datetime(2026, 9, 1), datetime(2026, 10, 1))


@pytest.mark.parametrize(
    ("balance", "expected"),
    [(-250, 250), (-1, 1), (0, 0), (100, 0), (None, 0)],
)
async def test_customer_credit_balance_cents_sign(
    monkeypatch: pytest.MonkeyPatch, balance: int | None, expected: int
) -> None:
    # The OTHER never-€0 floor term. SIGN is money-critical: a negative balance is a
    # CREDIT (magnitude returned), a positive balance is DEBT (returns 0, not a credit).
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)

    class _FakeCustomer:
        def to_dict(self) -> dict[str, int | None]:
            return {"balance": balance}

    monkeypatch.setattr(stripe.Customer, "retrieve", lambda cid: _FakeCustomer())
    assert await stripe_service.customer_credit_balance_cents("cus_1") == expected


# --- Locale: Stripe's hosted pages follow the APP's language, not the browser's ---


async def test_checkout_pins_the_locale_instead_of_letting_stripe_guess(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The Checkout session must carry an explicit ``locale``.

    Stripe's default is "auto", which resolves from the browser/IP — so the page
    came up Czech for a Czech-based user no matter which language they had picked
    in the app. Owner-reported. This asserts the pin, not a particular language.
    """
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")
    test_user.stripe_customer_id = "cus_existing"
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)

    captured: dict[str, Any] = {}

    class _FakeSession:
        url = "https://checkout.stripe.test/session/cs"

    def _fake_session_create(**kwargs: Any) -> _FakeSession:
        captured.update(kwargs)
        return _FakeSession()

    monkeypatch.setattr(stripe.checkout.Session, "create", _fake_session_create)
    fake_stripe.nothing_running(monkeypatch)

    await stripe_service.create_checkout_session(test_user, db_session, "monthly", "cs")
    assert captured["locale"] == "cs"

    captured.clear()
    await stripe_service.create_checkout_session(test_user, db_session, "monthly", "en")
    assert captured["locale"] == "en"


async def test_portal_pins_the_locale_too(
    test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The Portal is where a subscription gets cancelled — the worst place to be
    reading a language you did not choose."""
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    test_user.stripe_customer_id = "cus_existing"
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)

    captured: dict[str, Any] = {}

    class _FakePortal:
        url = "https://portal.stripe.test/session/cs"

    def _fake_portal_create(**kwargs: Any) -> _FakePortal:
        captured.update(kwargs)
        return _FakePortal()

    monkeypatch.setattr(stripe.billing_portal.Session, "create", _fake_portal_create)

    await stripe_service.create_portal_session(test_user, "cs")
    assert captured["locale"] == "cs"


def test_price_id_falls_back_when_no_locale_override_is_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Unconfigured locale overrides must be inert — a Czech user still checks out,
    just against the default Product's copy. This is what lets the feature ship
    before the operator creates the Czech Product in Stripe."""
    monkeypatch.setattr(settings, "stripe_price_id", "price_base")
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_base_annual")
    monkeypatch.setattr(settings, "stripe_price_id_cs", None)
    monkeypatch.setattr(settings, "stripe_price_id_annual_cs", None)

    assert stripe_service._price_id_for_plan("monthly", "cs") == "price_base"
    assert stripe_service._price_id_for_plan("annual", "cs") == "price_base_annual"


def test_price_id_uses_the_locale_override_when_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Czech gets the Czech Product's Price; English is untouched by its existence."""
    monkeypatch.setattr(settings, "stripe_price_id", "price_base")
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_base_annual")
    monkeypatch.setattr(settings, "stripe_price_id_cs", "price_cs")
    monkeypatch.setattr(settings, "stripe_price_id_annual_cs", "price_cs_annual")

    assert stripe_service._price_id_for_plan("monthly", "cs") == "price_cs"
    assert stripe_service._price_id_for_plan("annual", "cs") == "price_cs_annual"
    assert stripe_service._price_id_for_plan("monthly", "en") == "price_base"
    assert stripe_service._price_id_for_plan("annual", "en") == "price_base_annual"


def test_czech_annual_price_counts_as_annual(monkeypatch: pytest.MonkeyPatch) -> None:
    """THE money test for this feature.

    A Czech annual subscriber sits on a DIFFERENT Price id than an English one. If
    ``annual_price_ids()`` doesn't know it, ``is_annual`` reads them as monthly and
    the launch feedback credit — which is monthly-only because annual is already
    discounted — grants them real euros they shouldn't get. Same failure shape as
    the rotation blind spot the legacy allow-list exists for.
    """
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_base_annual")
    monkeypatch.setattr(settings, "stripe_price_id_annual_cs", "price_cs_annual")
    monkeypatch.setattr(settings, "stripe_price_ids_annual_legacy", None)

    ids = stripe_service.annual_price_ids()
    assert "price_cs_annual" in ids
    assert "price_base_annual" in ids

    cs_annual = User(
        email="cs@example.com",
        normalized_email=normalize_email("cs@example.com"),
        hashed_password="x",
    )
    cs_annual.subscription_price_id = "price_cs_annual"
    assert stripe_service.is_annual(cs_annual) is True

    monthly = User(
        email="m@example.com",
        normalized_email=normalize_email("m@example.com"),
        hashed_password="x",
    )
    monthly.subscription_price_id = "price_base"
    assert stripe_service.is_annual(monthly) is False


def test_annual_price_ids_still_works_with_no_locale_override(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The complement: adding the per-locale lookup must not have broken the
    baseline, and must not inject a None into the set."""
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_base_annual")
    monkeypatch.setattr(settings, "stripe_price_id_annual_cs", None)
    monkeypatch.setattr(settings, "stripe_price_ids_annual_legacy", "price_old")

    assert stripe_service.annual_price_ids() == frozenset({"price_base_annual", "price_old"})


async def test_checkout_endpoint_forwards_the_accept_language_locale(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The endpoint must read the SPA's locale off Accept-Language and hand it on.

    Covers the wiring the service-level tests structurally cannot: those call
    create_checkout_session directly, so they would still pass if the endpoint
    never read the header at all.

    Accept-Language, not request.state.locale, is deliberate — see
    billing._checkout_locale. request.state.locale comes from User.language, the
    RECIPE language, which is a different question from what language to render
    the checkout chrome in.
    """
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")
    captured: dict[str, Any] = {}

    async def _fake_checkout(
        user: User, session: AsyncSession, plan: str = "monthly", locale: str = "en"
    ) -> str:
        captured["locale"] = locale
        return "https://checkout.stripe.test/session/x"

    monkeypatch.setattr(stripe_service, "create_checkout_session", _fake_checkout)

    resp = await client.post("/api/billing/checkout", headers={"Accept-Language": "cs"})
    assert resp.status_code == 200
    assert captured["locale"] == "cs"

    resp = await client.post("/api/billing/checkout", headers={"Accept-Language": "en"})
    assert resp.status_code == 200
    assert captured["locale"] == "en"

    # No header at all → the default, not a crash.
    resp = await client.post("/api/billing/checkout")
    assert resp.status_code == 200
    assert captured["locale"] == "en"


@pytest.mark.parametrize(("status", "logged"), [("active", True), ("canceled", False)])
async def test_webhook_logs_a_live_subscription_with_no_account(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    status: str,
    logged: bool,
) -> None:
    """A live subscription whose customer maps to no user means a billing stop
    was missed: it must be loud. The cancel that follows our own stop is not."""
    event = _stripe_event({
        "type": "customer.subscription.updated",
        "data": {"object": {"id": "sub_orphan", "customer": "cus_gone", "status": status}},
    })
    monkeypatch.setattr(stripe_service, "construct_event", lambda p, s: event)

    resp = await client.post(
        "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
    )

    assert resp.status_code == 200
    assert ("billing_sync_orphan_subscription" in caplog.text) is logged


@pytest.mark.parametrize(
    ("ending", "logged"),
    [
        ({}, True),
        ({"cancel_at_period_end": True}, False),
        # A Portal cancel on flexible billing: cancel_at at the period end.
        ({"cancel_at": 1_900_000_000, "current_period_end": 1_900_000_000}, False),
    ],
    ids=["renewing", "cancel-at-period-end", "cancel-at"],
)
async def test_webhook_logs_an_inactive_user_still_renewing(
    client: AsyncClient,
    test_user: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    ending: dict[str, object],
    logged: bool,
) -> None:
    test_user.stripe_customer_id = "cus_locked"
    test_user.is_active = False
    await db_session.flush()
    event = _stripe_event({
        "type": "customer.subscription.created",
        "data": {
            "object": {"id": "sub_new", "customer": "cus_locked", "status": "active", **ending}
        },
    })
    monkeypatch.setattr(stripe_service, "construct_event", lambda p, s: event)

    resp = await client.post(
        "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
    )

    assert resp.status_code == 200
    assert ("billing_sync_inactive_user_renewing" in caplog.text) is logged
