"""Gate B of the trial-abuse guard: one free trial per card, across accounts.

Only for a trial that Checkout starts with a card (``trial_without_card`` off, or a
tab that is older than it). One without a card never comes through here: that one
is one per address, see ``stripe_service.start_trial``.

On ``checkout.session.completed`` we can finally see the card (it's entered on
Stripe-hosted pages, so it isn't knowable at session-creation time — that's why
Gate A in stripe_service.create_checkout_session uses the DB ``has_used_trial``
flag instead). Here we (1) burn the account's one-trial allotment, (2) record an
HMAC of the card fingerprint (one row per physical card), and (3) if THIS card
already started a trial on a DIFFERENT account, refuse the new trial: cancel the
subscription with no invoice, so nothing is charged, and tell the person why.

Refuse, never charge. Checkout showed this person "0,00 € today" and their bank's
3-D Secure prompt showed no amount; billing them seconds later (what ending the
trial at once used to do) is a charge they never agreed to, and a dispute.
Honest people land here too: a household member paying with the same card, or
someone back on a new account. They get a plain no-trial Checkout from the
paywall (Gate A), where Stripe shows the price before they pay.

Ordering: the durable fraud state (has_used_trial, then the fingerprint row) is
COMMITTED BEFORE the Stripe cancel, so a cancel failure can never roll back "this
account has used its trial". Anything that leaves the check unfinished (Stripe
or the database briefly down, the cancel refused, the refusal not recorded)
raises ``TrialRefusalFailed`` so the webhook answers non-2xx and Stripe
redelivers. The retry finds the subscription either still trialing (cancel
again) or cancelled with our marker but never recorded (record it and tell the
person). Any other failure is logged and swallowed (the webhook still ACKs).

Runs twice for most checkouts: from the webhook, and from /billing/checkout/confirm
when the browser returns, so the app never shows a refused trial as running. The
claim on ``User.trial_refused_subscription_id`` makes the notice and its email
happen once however many runs get there.

KNOWN CEILING (documented, not a wall): the key is Stripe's *card* fingerprint, so
this does NOT catch a farmer using disposable/virtual cards (each a distinct PAN) or
alternating typed-entry vs Apple Pay / Google Pay (a device DPAN yields a different
fingerprint than the same card typed). This gate is FRICTION; the real backstop
against trial value-extraction is the per-user monthly LLM cost cap
(settings.usage_cap_trial_eur). Link / wallets are kept enabled for conversion
rather than forcing card-only entry.
"""

import logging
from datetime import datetime, timedelta
from typing import Any

import stripe
from sqlalchemy import delete, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.core.email_copy import COPY
from app.core.i18n import locale_for_language, render
from app.models.db_models import TrialFingerprint, User
from app.services import email_service, stripe_service

logger = logging.getLogger(__name__)

# Cards are issued for up to about five years, so an older row matches no card
# that still pays. The privacy policy names the period ("How long we keep things").
CARD_RETENTION_DAYS = 5 * 365


async def sweep_old_fingerprints(session: AsyncSession, now: datetime) -> int:
    """Delete card hashes past CARD_RETENTION_DAYS, account or no account.
    Returns how many; the caller commits."""
    result = await session.execute(
        delete(TrialFingerprint)
        .where(col(TrialFingerprint.created_at) < now - timedelta(days=CARD_RETENTION_DAYS))
        .returning(col(TrialFingerprint.id))
    )
    return len(result.scalars().all())


class TrialRefusalFailed(Exception):
    """The check did not finish (a transient error, or a refusal that was not
    cancelled or not recorded). The caller should make Stripe redeliver (non-2xx)."""


# Worth a retry. Anything else (a 4xx from Stripe, a bug) would fail the same way
# on every redelivery, so it is logged and the webhook ACKs.
_TRANSIENT = (
    stripe.APIConnectionError,
    stripe.RateLimitError,
    stripe.APIError,
    OperationalError,
)


def _card_fingerprint(payment_method: object) -> str | None:
    """Extract ``card.fingerprint`` from an expanded PaymentMethod dict. None for a
    non-card method (Link/SEPA/wallet) or when the field isn't expanded/present."""
    if not isinstance(payment_method, dict):
        return None
    card = payment_method.get("card")
    if not isinstance(card, dict):
        return None
    fingerprint = card.get("fingerprint")
    return fingerprint if isinstance(fingerprint, str) and fingerprint else None


async def capture_and_enforce(
    session: AsyncSession, checkout_session: dict[str, Any]
) -> None:
    """Consume the account's trial allotment, record the card fingerprint, and
    refuse (cancel, uncharged) a trial on a card another account already used.
    No-op when the guard is disabled. Raises only ``TrialRefusalFailed``."""
    if not settings.trial_abuse_guard_enabled:
        return
    try:
        reuse = await _record_trial(session, checkout_session)
    except _TRANSIENT as exc:
        # Failing open here would let a reused card keep its trial, which the
        # Checkout page told them would not happen. Every step is idempotent.
        await session.rollback()
        logger.exception("trial_guard_check_failed, asking for a retry")
        raise TrialRefusalFailed(str(checkout_session.get("subscription"))) from exc
    except Exception:
        await session.rollback()
        logger.exception(
            "trial_guard capture_and_enforce failed — acking webhook anyway"
        )
        return
    if reuse is not None:
        await _refuse_trial(session, *reuse)


async def _record_trial(
    session: AsyncSession, checkout_session: dict[str, Any]
) -> tuple[User, str, dict[str, Any], int | None] | None:
    """Steps (1) and (2). Returns ``(user, subscription_id, subscription,
    first_user_id)`` when the trial must be refused, else None."""
    customer_id = checkout_session.get("customer")
    subscription_id = checkout_session.get("subscription")
    if not isinstance(customer_id, str) or not isinstance(subscription_id, str):
        return None  # not a subscription checkout we can act on

    user = (
        (
            await session.execute(
                select(User).where(col(User.stripe_customer_id) == customer_id)
            )
        )
        .scalars()
        .first()
    )
    if user is None or user.id is None:
        return None

    sub = await stripe_service.retrieve_subscription(subscription_id)
    details = sub.get("cancellation_details")
    if (
        sub.get("status") == "canceled"
        and isinstance(details, dict)
        and details.get("comment") == stripe_service.TRIAL_REFUSED_COMMENT
        and user.trial_refused_subscription_id != subscription_id
        and user.stripe_subscription_id in (None, subscription_id)
    ):
        # An earlier run cancelled it but never recorded it (its commit or its
        # reply was lost): finish the refusal, or the person is never told.
        return user, subscription_id, sub, None
    if sub.get("status") != "trialing":
        # No free trial was granted (Gate A denied it), or it is already
        # refused and cancelled (a redelivery): nothing to do.
        return None

    metadata = sub.get("metadata")
    if isinstance(metadata, dict) and metadata.get(stripe_service.FOLLOWS_TRIAL):
        # Bought during a trial without a card, which it goes on with. They are
        # paying, not starting another trial, so their card is not looked at.
        await stripe_service.end_replaced_trial(customer_id, subscription_id)
        return None

    # (1) Burn this account's one-trial allotment and COMMIT it first — before
    # any fingerprinting or cancel, and regardless of payment-method type — so a
    # later fingerprint miss / cancel failure can never roll it back. Gate A must
    # always deny this account's next attempt once a trial has started.
    user.has_used_trial = True
    session.add(user)
    await session.commit()

    # (2) Card fingerprint (absent for Link/SEPA/wallet): the subscription's
    # default PM, falling back to the customer's invoice_settings default
    # (Checkout may set only the latter, or the sub-level attach can lag at
    # completion). No card fingerprint → allow (can't prove cross-account reuse).
    fingerprint_raw = _card_fingerprint(sub.get("default_payment_method"))
    if fingerprint_raw is None:
        customer = await stripe_service.retrieve_customer(customer_id)
        invoice_settings = customer.get("invoice_settings")
        if isinstance(invoice_settings, dict):
            fingerprint_raw = _card_fingerprint(
                invoice_settings.get("default_payment_method")
            )
    if fingerprint_raw is None:
        return None

    fingerprint_hash = stripe_service.hmac_fingerprint(fingerprint_raw)
    # Atomic upsert — only the FIRST card-user's row survives; a repeat card
    # no-ops here. ON CONFLICT DO NOTHING keeps this safe under Stripe's
    # at-least-once, out-of-order delivery and the confirm endpoint running
    # alongside the webhook. Then read back first_user_id to tell a replay from a
    # cross-account reuse. NOTE: relies on Postgres READ COMMITTED (the default)
    # — under a stricter isolation level the concurrent upsert could raise a
    # serialization error (caught by the caller → retry on Stripe redelivery).
    await session.execute(
        pg_insert(TrialFingerprint)
        .values(
            fingerprint_hash=fingerprint_hash,
            first_user_id=user.id,
            stripe_customer_id=customer_id,
        )
        .on_conflict_do_nothing(index_elements=["fingerprint_hash"])
    )
    first_user_id = (
        await session.execute(
            select(col(TrialFingerprint.first_user_id)).where(
                col(TrialFingerprint.fingerprint_hash) == fingerprint_hash
            )
        )
    ).scalar_one_or_none()
    await session.commit()

    # A DIFFERENT account (or a STALE first_user_id left by a hard-deleted
    # original — bare id, no FK) first used this card.
    if first_user_id == user.id:
        return None
    return user, subscription_id, sub, first_user_id


async def _refuse_trial(
    session: AsyncSession,
    user: User,
    subscription_id: str,
    sub: dict[str, Any],
    first_user_id: int | None,
) -> None:
    """Step (3): cancel without charging, then record it and tell the person, once."""
    user_id = user.id  # a rollback below expires `user`; logging must not reload it
    canceled = sub
    if sub.get("status") != "canceled":
        try:
            canceled = await stripe_service.cancel_refused_trial(subscription_id)
        except Exception as exc:
            logger.exception(
                "trial_refusal_cancel_failed user_id=%s sub=%s", user.id, subscription_id
            )
            raise TrialRefusalFailed(subscription_id) from exc
    logger.info(
        "trial_refused user_id=%s first_user_id=%s sub=%s",
        user.id,
        first_user_id,
        subscription_id,
    )

    try:
        # One winner however many runs got here: only the run whose UPDATE sets
        # the id mirrors the cancel and sends the email.
        claimed = (
            await session.execute(
                update(User)
                .where(
                    col(User.id) == user.id,
                    col(User.trial_refused_subscription_id).is_distinct_from(
                        subscription_id
                    ),
                )
                .values(trial_refused_subscription_id=subscription_id)
                .returning(col(User.id))
                .execution_options(synchronize_session=False)
            )
        ).scalar_one_or_none()
        if claimed is None:
            await session.rollback()
            return
        # The claim holds the row lock now; re-read it, so the mirror below sees
        # what a webhook committed since this run loaded the user.
        await session.refresh(user)
        # Mirror the cancel now, so the profile the app reads next already says
        # "cancelled". Only over this subscription or none: never over a newer one.
        if user.stripe_subscription_id in (None, subscription_id):
            stripe_service.apply_subscription(user, canceled)
        session.add(user)
        await session.commit()
    except Exception as exc:
        # Cancelled and not charged, but not recorded: without a retry the
        # person is never told. The retry finds our marker and finishes this.
        await session.rollback()
        logger.exception(
            "trial_refusal_record_failed user_id=%s sub=%s (cancelled, not charged)",
            user_id,
            subscription_id,
        )
        raise TrialRefusalFailed(subscription_id) from exc

    locale = locale_for_language(user.language)
    try:
        await email_service.send_transactional(
            user.email,
            COPY[locale]["trial_refused_subject"],
            render(
                COPY[locale]["trial_refused_body"],
                app_link=f"{settings.frontend_base_url}/app",
            ),
        )
    except Exception:
        # send_transactional swallows its own errors; this keeps a mail problem
        # from ever touching the committed refusal.
        logger.exception("trial_refused email failed user_id=%s", user.id)
