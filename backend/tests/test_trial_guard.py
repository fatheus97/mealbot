"""Tests for the trial-abuse guard (card-fingerprint dedup).

Gate A (stripe_service.create_checkout_session): a repeat account (has_used_trial)
gets NO trial. Gate B (trial_guard.capture_and_enforce): on
checkout.session.completed, record the card fingerprint and refuse a
cross-account reuse by cancelling it uncharged. Stripe is mocked at the
stripe_service seam (and, for the cancel itself, at the SDK) — no real calls.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import stripe
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.config import settings
from app.core.email_copy import COPY
from app.core.email_normalize import normalize_email
from app.core.i18n import UI_LOCALES
from app.models.db_models import TrialFingerprint, User
from app.models.user_schemas import user_to_read
from app.services import email_service, stripe_service, trial_guard
from app.services.stripe_service import access_in
from tests import fake_stripe


def _sub(status: str = "trialing", fingerprint: str | None = "fp_card") -> dict[str, Any]:
    """A retrieved-subscription dict shaped like stripe_service.retrieve_subscription."""
    pm = {"card": {"fingerprint": fingerprint}} if fingerprint is not None else None
    return {"id": "sub_x", "status": status, "default_payment_method": pm}


async def _make_user(
    session: AsyncSession, email: str, customer_id: str, language: str = "English"
) -> User:
    u = User(
        email=email,
        normalized_email=normalize_email(email),
        hashed_password="h",
        stripe_customer_id=customer_id,
        language=language,
    )
    session.add(u)
    await session.flush()
    return u


class _Stripe:
    """Records what Gate B asked of Stripe and of the mailer."""

    def __init__(self) -> None:
        self.cancels: list[str] = []
        self.mails: list[tuple[str, str, str]] = []


def _patch_stripe(
    monkeypatch: pytest.MonkeyPatch,
    sub: dict[str, Any],
    *,
    customer: dict[str, Any] | None = None,
) -> _Stripe:
    rec = _Stripe()

    async def _retrieve_subscription(subscription_id: str) -> dict[str, Any]:
        return sub

    async def _retrieve_customer(customer_id: str) -> dict[str, Any]:
        return customer or {"invoice_settings": {"default_payment_method": None}}

    async def _cancel(subscription_id: str) -> dict[str, Any]:
        rec.cancels.append(subscription_id)
        return {"id": subscription_id, "status": "canceled", "cancel_at_period_end": False}

    async def _send(to: str, subject: str, html: str) -> bool:
        rec.mails.append((to, subject, html))
        return True

    def _no_charge_path(*a: Any, **k: Any) -> Any:
        raise AssertionError("Gate B must never modify (end the trial of) a subscription")

    monkeypatch.setattr(stripe_service, "retrieve_subscription", _retrieve_subscription)
    monkeypatch.setattr(stripe_service, "retrieve_customer", _retrieve_customer)
    monkeypatch.setattr(stripe_service, "cancel_refused_trial", _cancel)
    monkeypatch.setattr(email_service, "send_transactional", _send)
    monkeypatch.setattr(stripe.Subscription, "modify", _no_charge_path)
    return rec


async def _rows(session: AsyncSession) -> list[TrialFingerprint]:
    return list((await session.execute(select(TrialFingerprint))).scalars().all())


async def _seed_card(session: AsyncSession, raw: str, first_user_id: int | None) -> None:
    # A card first used by ANOTHER account is seeded with a negative id. A positive
    # constant can equal the id the database hands the test's own user (ids come
    # from a sequence shared by the whole suite), and then the guard rightly sees
    # the same account and keeps the trial: the test failed only when the counts
    # lined up. The guard compares ids for equality only, so any other id will do.
    session.add(
        TrialFingerprint(
            fingerprint_hash=stripe_service.hmac_fingerprint(raw),
            first_user_id=first_user_id,
            stripe_customer_id="cus_first",
        )
    )
    await session.flush()


async def test_a_card_hash_goes_after_five_years(db_session: AsyncSession) -> None:
    now = datetime(2032, 1, 1, tzinfo=UTC)
    kept = timedelta(days=trial_guard.CARD_RETENTION_DAYS)
    for raw, age in (("old", kept + timedelta(days=1)), ("young", kept - timedelta(days=1))):
        await _seed_card(db_session, raw, first_user_id=-1)
        row = (await _rows(db_session))[-1]
        row.created_at = now - age
    await db_session.flush()
    assert await trial_guard.sweep_old_fingerprints(db_session, now) == 1
    assert [r.fingerprint_hash for r in await _rows(db_session)] == [stripe_service.hmac_fingerprint("young")]


# --------------------------------------------------------------------------- #
# Gate B — capture_and_enforce
# --------------------------------------------------------------------------- #
async def test_new_card_records_fingerprint_and_keeps_trial(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    rec = _patch_stripe(monkeypatch, _sub(fingerprint="fp_new"))
    user = await _make_user(db_session, "a@example.com", "cus_a")

    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_a", "subscription": "sub_x"}
    )

    rows = await _rows(db_session)
    assert len(rows) == 1
    assert rows[0].first_user_id == user.id
    assert user.has_used_trial is True
    assert rec.cancels == [] and rec.mails == []  # an honest first trial is left alone
    assert user.trial_refused_subscription_id is None
    assert user_to_read(user, access_in(user, [user])).trial_refused is False


async def test_same_card_second_account_cancels_without_charge(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The owner's 2026-12-16 test: Checkout said 0,00 € today, then end_trial_now
    # billed 4,99 € seconds later. Now: cancelled, nothing charged, told why.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    first = await _make_user(db_session, "first@example.com", "cus_1")
    await _seed_card(db_session, "fp_shared", first.id)
    second = await _make_user(db_session, "second@example.com", "cus_2")
    rec = _patch_stripe(monkeypatch, _sub(fingerprint="fp_shared"))

    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_2", "subscription": "sub_2"}
    )

    assert rec.cancels == ["sub_2"]
    assert not hasattr(stripe_service, "end_trial_now")  # the charging path is gone
    assert second.has_used_trial is True  # Gate A still denies the next trial
    assert len(await _rows(db_session)) == 1  # no duplicate fingerprint row
    # In-app state: the cancel is mirrored and the notice is on.
    assert second.trial_refused_subscription_id == "sub_2"
    assert second.stripe_subscription_id == "sub_2"
    assert second.subscription_status == "canceled"
    read = user_to_read(second, access_in(second, [second]))
    assert read.trial_refused is True
    assert read.trial_available is False
    # One email, to this person.
    assert [m[0] for m in rec.mails] == ["second@example.com"]
    assert rec.mails[0][1] == COPY["en"]["trial_refused_subject"]


async def test_refusal_email_is_in_the_users_language(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    monkeypatch.setattr(settings, "frontend_base_url", "https://app.test")
    await _seed_card(db_session, "fp_cs", -424242)
    await _make_user(db_session, "cs@example.com", "cus_cs", language="Czech")
    rec = _patch_stripe(monkeypatch, _sub(fingerprint="fp_cs"))

    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_cs", "subscription": "sub_cs"}
    )

    (_, subject, html), = rec.mails
    assert subject == COPY["cs"]["trial_refused_subject"]
    assert 'href="https://app.test/app"' in html


async def test_orphaned_first_user_still_refuses(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Original account hard-deleted → stale first_user_id (no live user); a reuse on
    # a brand-new account must still be caught (bare-id, no-FK decoupling).
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    await _seed_card(db_session, "fp_orphan", -999999)
    await _make_user(db_session, "new@example.com", "cus_new")
    rec = _patch_stripe(monkeypatch, _sub(fingerprint="fp_orphan"))

    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_new", "subscription": "sub_new"}
    )
    assert rec.cancels == ["sub_new"]


async def test_redelivery_after_refusal_does_nothing_more(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Stripe redelivers checkout.session.completed; the sub is now cancelled.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    await _seed_card(db_session, "fp_rc", -111)
    user = await _make_user(db_session, "rc@example.com", "cus_rc")
    payload = {"customer": "cus_rc", "subscription": "sub_rc"}

    rec = _patch_stripe(monkeypatch, _sub(status="trialing", fingerprint="fp_rc"))
    await trial_guard.capture_and_enforce(db_session, payload)
    rec2 = _patch_stripe(monkeypatch, _sub(status="canceled", fingerprint="fp_rc"))
    await trial_guard.capture_and_enforce(db_session, payload)

    assert rec.cancels == ["sub_rc"] and len(rec.mails) == 1
    assert rec2.cancels == [] and rec2.mails == []
    assert user.has_used_trial is True
    assert user.trial_refused_subscription_id == "sub_rc"


async def test_two_runs_that_both_see_trialing_mail_once(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The webhook and the success-page confirm can both read "trialing" before
    # either cancels. Both cancel (Stripe treats the second as done); one mails.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    await _seed_card(db_session, "fp_race", -222)
    await _make_user(db_session, "race@example.com", "cus_race")
    rec = _patch_stripe(monkeypatch, _sub(status="trialing", fingerprint="fp_race"))
    payload = {"customer": "cus_race", "subscription": "sub_race"}

    await trial_guard.capture_and_enforce(db_session, payload)
    await trial_guard.capture_and_enforce(db_session, payload)

    assert rec.cancels == ["sub_race", "sub_race"]
    assert len(rec.mails) == 1


async def test_cancel_failure_raises_for_redelivery_and_keeps_the_flag(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    await _seed_card(db_session, "fp_down", -333)
    user = await _make_user(db_session, "down@example.com", "cus_down")
    rec = _patch_stripe(monkeypatch, _sub(fingerprint="fp_down"))

    async def _down(subscription_id: str) -> dict[str, Any]:
        raise stripe.APIConnectionError("stripe down")  # type: ignore[no-untyped-call]

    monkeypatch.setattr(stripe_service, "cancel_refused_trial", _down)

    with pytest.raises(trial_guard.TrialRefusalFailed):
        await trial_guard.capture_and_enforce(
            db_session, {"customer": "cus_down", "subscription": "sub_down"}
        )
    assert user.has_used_trial is True  # committed before the cancel
    assert user.trial_refused_subscription_id is None  # not claimed: retry will
    assert rec.mails == []


async def test_a_refusal_that_was_not_recorded_asks_for_a_retry(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Cancelled at Stripe, then the record failed. ACKing that would leave the
    # person untold for good: every later run sees "canceled" and stops.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    await _seed_card(db_session, "fp_lost", -555)
    await _make_user(db_session, "lost@example.com", "cus_lost")
    rec = _patch_stripe(monkeypatch, _sub(fingerprint="fp_lost"))

    def _db_blip(*a: Any, **k: Any) -> bool:
        raise RuntimeError("commit lost")

    monkeypatch.setattr(stripe_service, "apply_subscription", _db_blip)
    with pytest.raises(trial_guard.TrialRefusalFailed):  # so Stripe redelivers
        await trial_guard.capture_and_enforce(
            db_session, {"customer": "cus_lost", "subscription": "sub_lost"}
        )
    assert rec.cancels == ["sub_lost"]
    assert rec.mails == []
    # (The harness rolls the whole test transaction back here, so the state
    # the retry finds is set up by the next test.)


async def test_a_retry_finishes_a_refusal_that_was_cancelled_but_not_recorded(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    user = await _make_user(db_session, "lost@example.com", "cus_lost")
    user.has_used_trial = True
    sub = _sub(status="canceled", fingerprint="fp_lost")
    sub["id"] = "sub_lost"
    sub["cancellation_details"] = {"comment": stripe_service.TRIAL_REFUSED_COMMENT}
    rec = _patch_stripe(monkeypatch, sub)

    for _ in range(2):  # the redelivery, then one more: one notice, one mail
        await trial_guard.capture_and_enforce(
            db_session, {"customer": "cus_lost", "subscription": "sub_lost"}
        )
    assert rec.cancels == []  # already cancelled: not again
    assert user.trial_refused_subscription_id == "sub_lost"
    assert user.subscription_status == "canceled"
    assert user_to_read(user, access_in(user, [user])).trial_refused is True
    assert len(rec.mails) == 1


async def test_a_cancel_that_is_not_gate_bs_is_left_alone(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A subscription the person (or the owner) cancelled: no notice, no mail.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    await _seed_card(db_session, "fp_own", -666)
    user = await _make_user(db_session, "own@example.com", "cus_own")
    sub = _sub(status="canceled", fingerprint="fp_own")
    sub["cancellation_details"] = {"comment": None, "reason": "cancellation_requested"}
    rec = _patch_stripe(monkeypatch, sub)
    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_own", "subscription": "sub_x"}
    )
    assert rec.cancels == [] and rec.mails == []
    assert user.trial_refused_subscription_id is None


@pytest.mark.parametrize(
    "error",
    [
        stripe.APIConnectionError("network"),  # type: ignore[no-untyped-call]
        stripe.RateLimitError("slow down"),
        stripe.APIError("stripe 500"),
    ],
)
async def test_a_transient_stripe_error_asks_for_a_retry(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    # Failing open would let a reused card keep the trial the Checkout page said
    # it would not get, and an ACKed webhook is never redelivered.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)

    async def _down(subscription_id: str) -> dict[str, Any]:
        raise error

    monkeypatch.setattr(stripe_service, "retrieve_subscription", _down)
    await _make_user(db_session, "t@example.com", "cus_t")
    with pytest.raises(trial_guard.TrialRefusalFailed):
        await trial_guard.capture_and_enforce(
            db_session, {"customer": "cus_t", "subscription": "sub_t"}
        )


async def test_late_trialing_event_cannot_revive_a_refused_trial(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # customer.subscription.created (trialing) delivered after the refusal, even
    # with a newer timestamp than the watermark: still cancelled.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    await _seed_card(db_session, "fp_late", -444)
    user = await _make_user(db_session, "late@example.com", "cus_late")
    _patch_stripe(monkeypatch, _sub(fingerprint="fp_late"))
    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_late", "subscription": "sub_late"}
    )

    applied = stripe_service.apply_subscription(
        user, {"id": "sub_late", "status": "trialing"}, event_created=2_000_000_000
    )
    assert applied is False
    assert user.subscription_status == "canceled"
    # A later, different subscription (they paid) applies and ends the notice.
    assert stripe_service.apply_subscription(
        user, {"id": "sub_paid", "status": "active"}, event_created=2_000_000_001
    )
    assert user_to_read(user, access_in(user, [user])).trial_refused is False


async def test_customer_fallback_fingerprint(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # subscription.default_payment_method is null but the customer default is set.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    _patch_stripe(
        monkeypatch,
        _sub(fingerprint=None),
        customer={
            "invoice_settings": {
                "default_payment_method": {"card": {"fingerprint": "fp_cust"}}
            }
        },
    )
    user = await _make_user(db_session, "c@example.com", "cus_c")

    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_c", "subscription": "sub_c"}
    )
    rows = await _rows(db_session)
    assert len(rows) == 1 and rows[0].first_user_id == user.id


async def test_no_card_fingerprint_burns_allotment_no_refusal(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Link/SEPA/wallet — no card fingerprint anywhere. The started trial still BURNS
    # the account's one-trial allotment (has_used_trial=True → no same-account
    # re-trial), but there's nothing to record and nothing to refuse.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    rec = _patch_stripe(monkeypatch, _sub(fingerprint=None))
    user = await _make_user(db_session, "n@example.com", "cus_n")

    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_n", "subscription": "sub_n"}
    )
    assert await _rows(db_session) == []  # no fingerprint recorded
    assert rec.cancels == [] and rec.mails == []
    assert user.has_used_trial is True  # allotment consumed
    assert user.trial_refused_subscription_id is None


async def test_webhook_route_invokes_guard_on_checkout_completed(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # End-to-end route wiring for the money path: a real stripe.Event of type
    # checkout.session.completed must reach capture_and_enforce with the
    # extracted object payload (guards the event-type string + to_dict()/dict() path).
    captured: dict[str, Any] = {}

    async def _spy(session: AsyncSession, checkout_session: dict[str, Any]) -> None:
        captured["obj"] = checkout_session

    monkeypatch.setattr(trial_guard, "capture_and_enforce", _spy)
    monkeypatch.setattr(stripe_service, "construct_event", lambda p, s: _completed_event())

    resp = await client.post(
        "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
    )
    assert resp.status_code == 200
    assert captured["obj"] == {"customer": "cus_z", "subscription": "sub_z"}


def _completed_event() -> stripe.Event:
    return stripe.Event.construct_from(
        {
            "id": "evt_x",
            "object": "event",
            "type": "checkout.session.completed",
            "data": {"object": {"customer": "cus_z", "subscription": "sub_z"}},
        },
        "sk_test",
    )


async def test_webhook_asks_for_redelivery_when_the_cancel_failed(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def _fail(session: AsyncSession, checkout_session: dict[str, Any]) -> None:
        raise trial_guard.TrialRefusalFailed("sub_z")

    monkeypatch.setattr(trial_guard, "capture_and_enforce", _fail)
    monkeypatch.setattr(stripe_service, "construct_event", lambda p, s: _completed_event())

    resp = await client.post(
        "/api/billing/webhook", content=b"{}", headers={"stripe-signature": "sig"}
    )
    assert resp.status_code == 503  # Stripe retries; the retry cancels again


async def test_non_trialing_subscription_is_noop(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Gate A already denied the trial (status active) → guard does nothing.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    rec = _patch_stripe(monkeypatch, _sub(status="active", fingerprint="fp_active"))
    user = await _make_user(db_session, "act@example.com", "cus_act")

    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_act", "subscription": "sub_act"}
    )
    assert await _rows(db_session) == []
    assert user.has_used_trial is False
    assert rec.cancels == []


async def test_guard_disabled_is_full_noop(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", False)

    async def _boom(*a: Any, **k: Any) -> Any:
        raise AssertionError("stripe must not be called when the guard is disabled")

    monkeypatch.setattr(stripe_service, "retrieve_subscription", _boom)
    user = await _make_user(db_session, "d@example.com", "cus_d")

    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_d", "subscription": "sub_d"}
    )
    assert await _rows(db_session) == []
    assert user.has_used_trial is False


async def test_a_permanent_error_does_not_raise(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)

    async def _boom(subscription_id: str) -> dict[str, Any]:
        raise RuntimeError("stripe down")

    monkeypatch.setattr(stripe_service, "retrieve_subscription", _boom)
    await _make_user(db_session, "e@example.com", "cus_e")

    # Not transient, so a redelivery would fail the same way: log and ACK.
    await trial_guard.capture_and_enforce(
        db_session, {"customer": "cus_e", "subscription": "sub_e"}
    )
    assert await _rows(db_session) == []


# --------------------------------------------------------------------------- #
# The Stripe call itself: cancel, never invoice, never end the trial
# --------------------------------------------------------------------------- #
def _stripe_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)


async def test_cancel_refused_trial_cancels_without_invoice_or_proration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _stripe_key(monkeypatch)
    calls: list[tuple[str, dict[str, Any]]] = []

    def _cancel(sid: str, **kwargs: Any) -> stripe.Subscription:
        calls.append((sid, kwargs))
        return stripe.Subscription.construct_from({"id": sid, "status": "canceled"}, "sk")

    def _modify(*a: Any, **k: Any) -> Any:
        raise AssertionError("modify(trial_end=now) bills the first period")

    monkeypatch.setattr(stripe.Subscription, "cancel", _cancel)
    monkeypatch.setattr(stripe.Subscription, "modify", _modify)

    result = await stripe_service.cancel_refused_trial("sub_1")

    assert result["status"] == "canceled"
    ((sid, kwargs),) = calls
    assert sid == "sub_1"
    assert kwargs["invoice_now"] is False
    assert kwargs["prorate"] is False


async def test_cancel_refused_trial_treats_already_cancelled_as_done(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _stripe_key(monkeypatch)

    def _cancel(sid: str, **kwargs: Any) -> stripe.Subscription:
        raise stripe.InvalidRequestError("already canceled", "id")  # type: ignore[no-untyped-call]

    def _retrieve(sid: str, **kwargs: Any) -> stripe.Subscription:
        return stripe.Subscription.construct_from({"id": sid, "status": "canceled"}, "sk")

    monkeypatch.setattr(stripe.Subscription, "cancel", _cancel)
    monkeypatch.setattr(stripe.Subscription, "retrieve", _retrieve)

    assert (await stripe_service.cancel_refused_trial("sub_1"))["status"] == "canceled"


async def test_cancel_refused_trial_raises_when_still_trialing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _stripe_key(monkeypatch)

    def _cancel(sid: str, **kwargs: Any) -> stripe.Subscription:
        raise stripe.InvalidRequestError("refused", "id")  # type: ignore[no-untyped-call]

    def _retrieve(sid: str, **kwargs: Any) -> stripe.Subscription:
        return stripe.Subscription.construct_from({"id": sid, "status": "trialing"}, "sk")

    monkeypatch.setattr(stripe.Subscription, "cancel", _cancel)
    monkeypatch.setattr(stripe.Subscription, "retrieve", _retrieve)

    with pytest.raises(stripe.InvalidRequestError):
        await stripe_service.cancel_refused_trial("sub_1")


# --------------------------------------------------------------------------- #
# /billing/checkout/confirm — Gate B on the browser's return
# --------------------------------------------------------------------------- #
def _billing_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")


async def test_confirm_runs_the_guard_for_the_callers_checkout(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    _billing_on(monkeypatch)
    test_user.stripe_customer_id = "cus_me"
    checkout = {"id": "cs_test_abc", "customer": "cus_me", "subscription": "sub_me"}
    seen: list[dict[str, Any]] = []

    async def _retrieve(session_id: str) -> dict[str, Any]:
        assert session_id == "cs_test_abc"
        return checkout

    async def _spy(session: AsyncSession, checkout_session: dict[str, Any]) -> None:
        seen.append(checkout_session)

    async def _subscription(subscription_id: str) -> dict[str, Any]:
        assert subscription_id == "sub_me"
        return _sub("canceled")

    monkeypatch.setattr(stripe_service, "retrieve_checkout_session", _retrieve)
    monkeypatch.setattr(stripe_service, "retrieve_subscription", _subscription)
    monkeypatch.setattr(trial_guard, "capture_and_enforce", _spy)

    resp = await client.post(
        "/api/billing/checkout/confirm", json={"session_id": "cs_test_abc"}
    )
    assert resp.status_code == 204
    assert seen == [checkout]


def _paid_checkout(monkeypatch: pytest.MonkeyPatch, sub: dict[str, Any]) -> None:
    """The caller is back from a paid Checkout whose subscription is ``sub``."""
    _billing_on(monkeypatch)
    # The mirroring is not part of the guard: it must work with the guard off.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", False)

    async def _checkout(session_id: str) -> dict[str, Any]:
        return {"id": session_id, "customer": "cus_me", "subscription": sub["id"]}

    async def _subscription(subscription_id: str) -> dict[str, Any]:
        assert subscription_id == sub["id"]
        return sub

    monkeypatch.setattr(stripe_service, "retrieve_checkout_session", _checkout)
    monkeypatch.setattr(stripe_service, "retrieve_subscription", _subscription)


@pytest.mark.parametrize("status", ["trialing", "active"])
async def test_confirm_shows_the_subscription_before_the_webhook(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    # Until the webhook landed, someone who had just paid read "subscribe to keep
    # generating" over a button that opened a second, full-price Checkout.
    test_user.stripe_customer_id = "cus_me"
    _paid_checkout(
        monkeypatch, {**_sub(status), "id": "sub_me", "current_period_end": 1893456000}
    )

    resp = await client.post(
        "/api/billing/checkout/confirm", json={"session_id": "cs_test_abc"}
    )

    assert resp.status_code == 204
    profile = (await client.get("/api/users")).json()
    assert profile["subscription_status"] == status
    assert profile["is_subscribed"] is True
    assert profile["current_period_end"].startswith("2030-01-01")
    # Event ordering stays the webhook's: no watermark from a read.
    assert test_user.subscription_event_ts is None


@pytest.mark.parametrize("status", ["incomplete", "unpaid", "canceled"])
async def test_confirm_mirrors_only_a_subscription_that_runs(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    test_user.stripe_customer_id = "cus_me"
    _paid_checkout(monkeypatch, {**_sub(status), "id": "sub_me"})

    resp = await client.post(
        "/api/billing/checkout/confirm", json={"session_id": "cs_test_abc"}
    )

    assert resp.status_code == 204
    assert test_user.subscription_status == "none"
    assert test_user.stripe_subscription_id is None


@pytest.mark.parametrize(
    ("mirrored_id", "mirrored_status"),
    [
        # The webhook got here first, and has since said it ended.
        ("sub_me", "canceled"),
        # Another subscription is the current one; an old success link is not news.
        ("sub_newer", "active"),
    ],
)
async def test_confirm_never_overwrites_what_the_webhook_said(
    client: AsyncClient,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
    mirrored_id: str,
    mirrored_status: str,
) -> None:
    test_user.stripe_customer_id = "cus_me"
    test_user.stripe_subscription_id = mirrored_id
    test_user.subscription_status = mirrored_status
    _paid_checkout(monkeypatch, {**_sub("trialing"), "id": "sub_me"})

    resp = await client.post(
        "/api/billing/checkout/confirm", json={"session_id": "cs_test_abc"}
    )

    assert resp.status_code == 204
    assert test_user.stripe_subscription_id == mirrored_id
    assert test_user.subscription_status == mirrored_status


async def test_confirm_survives_a_guard_that_rolled_back(
    client: AsyncClient,
    test_user: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A guard that fails rolls the session back and answers; the rollback
    expires the caller's row, so nothing after it may read that row."""
    test_user.stripe_customer_id = "cus_me"
    await db_session.flush()
    _paid_checkout(monkeypatch, {**_sub("canceled"), "id": "sub_me"})

    async def _rolled_back(session: AsyncSession, checkout_session: dict[str, Any]) -> None:
        session.expire_all()

    monkeypatch.setattr(trial_guard, "capture_and_enforce", _rolled_back)
    resp = await client.post(
        "/api/billing/checkout/confirm", json={"session_id": "cs_test_abc"}
    )
    assert resp.status_code == 204


async def test_confirm_asks_for_a_retry_when_the_subscription_cannot_be_read(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_user.stripe_customer_id = "cus_me"
    _paid_checkout(monkeypatch, {**_sub("trialing"), "id": "sub_me"})

    async def _down(subscription_id: str) -> dict[str, Any]:
        raise stripe.APIConnectionError("down")  # type: ignore[no-untyped-call]

    monkeypatch.setattr(stripe_service, "retrieve_subscription", _down)
    resp = await client.post(
        "/api/billing/checkout/confirm", json={"session_id": "cs_test_abc"}
    )
    assert resp.status_code == 502
    assert test_user.subscription_status == "none"


async def test_confirm_refuses_someone_elses_checkout(
    client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    _billing_on(monkeypatch)
    test_user.stripe_customer_id = "cus_me"

    async def _retrieve(session_id: str) -> dict[str, Any]:
        return {"customer": "cus_other", "subscription": "sub_other"}

    async def _spy(session: AsyncSession, checkout_session: dict[str, Any]) -> None:
        raise AssertionError("must not run the guard on another customer's checkout")

    monkeypatch.setattr(stripe_service, "retrieve_checkout_session", _retrieve)
    monkeypatch.setattr(trial_guard, "capture_and_enforce", _spy)

    resp = await client.post(
        "/api/billing/checkout/confirm", json={"session_id": "cs_test_other"}
    )
    assert resp.status_code == 404


@pytest.mark.parametrize("session_id", ["", "sub_123", "cs_test_<script>", "cs_" + "a" * 300])
async def test_confirm_rejects_a_malformed_session_id(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, session_id: str
) -> None:
    _billing_on(monkeypatch)

    async def _retrieve(sid: str) -> dict[str, Any]:
        raise AssertionError("a malformed id must not reach Stripe")

    monkeypatch.setattr(stripe_service, "retrieve_checkout_session", _retrieve)
    resp = await client.post("/api/billing/checkout/confirm", json={"session_id": session_id})
    assert resp.status_code == 422


# --------------------------------------------------------------------------- #
# Gate A — create_checkout_session omits the trial for a repeat account
# --------------------------------------------------------------------------- #
def _patch_checkout(monkeypatch: pytest.MonkeyPatch, captured: dict[str, Any]) -> None:
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_id", "price_x")
    monkeypatch.setattr(stripe, "api_key", None)
    monkeypatch.setattr(stripe, "default_http_client", None)
    monkeypatch.setattr(stripe, "max_network_retries", 0)

    class _FakeSession:
        url = "https://checkout.stripe.test/x"

    def _create(**kwargs: Any) -> _FakeSession:
        captured.update(kwargs)
        return _FakeSession()

    monkeypatch.setattr(stripe.checkout.Session, "create", _create)
    fake_stripe.nothing_running(monkeypatch)


async def test_gate_a_repeat_user_gets_no_trial(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    captured: dict[str, Any] = {}
    _patch_checkout(monkeypatch, captured)
    test_user.stripe_customer_id = "cus_existing"
    test_user.has_used_trial = True

    url = await stripe_service.create_checkout_session(test_user, db_session)
    assert url == "https://checkout.stripe.test/x"
    assert "subscription_data" not in captured  # Gate A: no free window for a repeat


async def test_gate_a_first_time_user_gets_trial(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    monkeypatch.setattr(settings, "trial_period_days", 10)
    captured: dict[str, Any] = {}
    _patch_checkout(monkeypatch, captured)
    test_user.stripe_customer_id = "cus_existing"
    test_user.has_used_trial = False

    await stripe_service.create_checkout_session(test_user, db_session)
    assert captured["subscription_data"] == {"trial_period_days": 10}


async def test_gate_a_disabled_grants_trial_even_for_repeat(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Kill switch off → the flag is ignored, trial always granted (safe fallback).
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", False)
    monkeypatch.setattr(settings, "trial_period_days", 10)
    captured: dict[str, Any] = {}
    _patch_checkout(monkeypatch, captured)
    test_user.stripe_customer_id = "cus_existing"
    test_user.has_used_trial = True

    await stripe_service.create_checkout_session(test_user, db_session)
    assert captured["subscription_data"] == {"trial_period_days": 10}


async def test_trial_checkout_says_one_trial_per_card_in_its_locale(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Belt and braces: the trial Checkout itself says what Gate B may do.
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    test_user.stripe_customer_id = "cus_existing"
    for locale in ("en", "cs"):
        captured: dict[str, Any] = {}
        _patch_checkout(monkeypatch, captured)
        await stripe_service.create_checkout_session(test_user, db_session, locale=locale)
        assert captured["locale"] == locale
        assert captured["custom_text"] == {
            "submit": {"message": stripe_service.TRIAL_CARD_NOTICE[locale]}
        }
        # The success page hands this id to /billing/checkout/confirm.
        assert captured["success_url"].endswith("&session_id={CHECKOUT_SESSION_ID}")


async def test_no_trial_checkout_carries_no_trial_notice(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "trial_abuse_guard_enabled", True)
    captured: dict[str, Any] = {}
    _patch_checkout(monkeypatch, captured)
    test_user.stripe_customer_id = "cus_existing"
    test_user.has_used_trial = True

    await stripe_service.create_checkout_session(test_user, db_session)
    assert "custom_text" not in captured
    assert user_to_read(test_user, access_in(test_user, [test_user])).trial_available is False


def test_trial_card_notice_covers_every_ui_locale() -> None:
    assert set(stripe_service.TRIAL_CARD_NOTICE) == set(UI_LOCALES)
    for text in stripe_service.TRIAL_CARD_NOTICE.values():
        assert 0 < len(text) <= 1200  # Stripe's custom_text limit
        assert "\u2014" not in text and "\u2013" not in text

