"""Stripe integration for subscription billing.

All Stripe SDK calls are funnelled through here. The stripe-python SDK is
synchronous (blocking HTTP), so network calls are offloaded with
``asyncio.to_thread`` to avoid stalling the event loop (same pattern as the
bcrypt/embedding offloads). ``construct_event`` is pure HMAC (no network) so it
stays sync.

Entitlement is a **local** read on ``user.subscription_status`` — kept current by
the webhook handler — so gating never round-trips to Stripe. Stripe remains the
source of truth; the mirror is eventually-consistent. A subscription bought in
the iPhone app is the second source, mirrored by ``apple_service``, the Android app
the third, mirrored by ``google_play_service``.
"""

import asyncio
import hashlib
import hmac
import json
import logging
import math
import time
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any, Final, Literal, NamedTuple
from uuid import UUID

import stripe
from sqlalchemy import func, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.core.i18n import DEFAULT_LOCALE, Locale
from app.models.db_models import TrialFingerprint, User
from app.services import apple_service, google_play_service

logger = logging.getLogger(__name__)

# Subscription statuses that grant access. ``past_due`` is included so a single
# failed charge doesn't instantly lock the user out mid-dunning — Stripe retries,
# and moves the sub to ``canceled`` only once retries are exhausted.
ENTITLED_STATUSES = frozenset({"trialing", "active", "past_due"})
# A subscription that exists and can charge again. ``unpaid`` gives no access, but
# it waits for its open invoice and runs on once that is paid.
LIVE_STATUSES = ENTITLED_STATUSES | {"unpaid"}
# A subscription whose current period is paid for. ``trialing`` is entitled but
# has paid nothing, and ``past_due`` is a charge that failed (after a trial, the
# first one), so neither counts as paying.
PAYING_STATUSES = frozenset({"active"})

# The plans a user can subscribe to. "annual" is only offered when
# stripe_price_id_annual is configured; "monthly" is the always-present baseline.
BillingPlan = Literal["monthly", "annual"]


def billing_configured() -> bool:
    """True when the Stripe secret + MONTHLY price are set (independent of the flag).
    Annual is additive — its absence never makes billing 'unconfigured'."""
    return bool(settings.stripe_secret_key and settings.stripe_price_id)


def annual_available() -> bool:
    """Whether the annual plan is offered (its Price id is configured)."""
    return bool(settings.stripe_price_id_annual)


def _price_id_for_plan(plan: BillingPlan, locale: Locale = DEFAULT_LOCALE) -> str:
    """Resolve the configured Stripe Price id for a plan, in the caller's locale.

    Raises when the requested plan isn't configured (annual is optional — a request
    for it must fail loudly, not silently fall back to monthly and charge the wrong
    amount).

    A locale override applies only when one is configured for that locale;
    otherwise the baseline Price is used, so an unconfigured locale keeps working
    and merely shows the default Product's copy. PLAN AVAILABILITY is still decided
    by the baseline id — a locale override cannot conjure an annual plan the
    account does not otherwise offer, which keeps ``annual_available()`` the single
    answer to "can anyone buy annual".
    """
    if plan == "annual":
        if not settings.stripe_price_id_annual:
            raise RuntimeError("Annual plan is not configured (STRIPE_PRICE_ID_ANNUAL missing)")
        localized = settings.stripe_price_id_annual_cs if locale == "cs" else None
        return localized or settings.stripe_price_id_annual
    if not settings.stripe_price_id:
        raise RuntimeError("STRIPE_PRICE_ID not configured")
    localized = settings.stripe_price_id_cs if locale == "cs" else None
    return localized or settings.stripe_price_id


def _require_stripe() -> None:
    """Set the API key + network policy for outbound (API-key) Stripe calls.

    Configures an explicit request timeout and retry count (per
    .claude/rules/fastapi.md — every external call needs both). The SDK's 80s
    default timeout is far longer than any other external call in this app; a
    hung Stripe request would otherwise pin an asyncio.to_thread worker for over
    a minute. The http client is built once (default_http_client starts None).
    """
    if not settings.stripe_secret_key:
        raise RuntimeError("Stripe is not configured (STRIPE_SECRET_KEY missing)")
    stripe.api_key = settings.stripe_secret_key
    stripe.max_network_retries = settings.stripe_max_retries
    if stripe.default_http_client is None:
        stripe.default_http_client = stripe.new_default_http_client(
            timeout=settings.stripe_timeout_seconds
        )


def is_entitled(user: User) -> bool:
    """Whether the user may use paid (generation) features.

    Billing off → everyone in (paywall not enforced). Admins and comped users
    always bypass. Otherwise entitlement follows the mirrored subscription, at
    Stripe, at Apple or at Google.
    """
    if not settings.billing_enabled:
        return True
    # Admins and comped ("friendlist"/grandfathered) users bypass
    # the paywall regardless of subscription state.
    if user.is_admin or user.is_comped:
        return True
    return (
        user.subscription_status in ENTITLED_STATUSES
        or apple_service.has_access(user)
        or google_play_service.has_access(user)
    )


def is_paying(user: User) -> bool:
    """Whether the user pays, or is let in as if they did (comped, admin).

    Unlike ``is_entitled``, a free trial does not count. With
    billing off nobody can pay, so everyone counts rather than no one.
    """
    if not settings.billing_enabled:
        return True
    if user.is_admin or user.is_comped:
        return True
    # The app stores' "active" is a paid period too: we offer no free trial there.
    # Google calls one that will not renew "canceled", also while it is paid for.
    return (
        user.subscription_status in PAYING_STATUSES
        or (user.apple_status == "active" and apple_service.has_access(user))
        or (user.google_status in ("active", "canceled") and google_play_service.has_access(user))
    )


def trial_runs_out(user: User) -> bool:
    """In a free trial that ends by itself, so nothing will be charged: one started
    without a card, or cancelled. A subscription can still follow it."""
    return user.subscription_status == "trialing" and user.cancel_at_period_end


def has_live_subscription(user: User) -> bool:
    """One that can charge them again, at Stripe, Apple or Google, whether or not it
    gives access right now."""
    return (
        user.subscription_status in LIVE_STATUSES
        or apple_service.is_live(user)
        or google_play_service.is_live(user)
    )


def access_lasts(user: User) -> bool:
    """Whether what this account has by itself goes on past the current period."""
    return (
        user.is_admin
        or user.is_comped
        or (user.subscription_status in ("trialing", "active") and not user.cancel_at_period_end)
        or (apple_service.has_access(user) and user.apple_auto_renew)
        or (google_play_service.has_access(user) and user.google_auto_renew)
    )


class HouseholdAccess(NamedTuple):
    """One subscription covers a household (docs/household-design.md, Phase 2):
    whose access this person uses. Read ``is_entitled`` only for what one account
    has by itself."""

    #: The best access in the household, their own included; None: nobody has any.
    by: User | None
    #: The best access among the others. It covers this person without their own,
    #: so nothing is sold to them.
    other: User | None
    #: One of the others' goes on. Until then, "one is enough" is no advice to give.
    other_lasts: bool
    #: Somebody in the household, or this person, has had the free trial.
    trial_used: bool
    #: They share the household with someone.
    shared: bool


def access_in(user: User, members: Sequence[User]) -> HouseholdAccess:
    """``household_access`` over members already read, ``user`` included."""
    trial_used = any(member.has_used_trial for member in (user, *members))
    shared = len(members) > 1
    if not settings.billing_enabled:
        return HouseholdAccess(user, None, False, trial_used, shared)
    # The best allowance first (usage_budget.resolve_budget), then their own.
    best = sorted(
        (member for member in members if member.is_active and is_entitled(member)),
        key=lambda m: (not m.is_admin, not is_paying(m), m.id != user.id, m.id),
    )
    others = [member for member in best if member.id != user.id]
    return HouseholdAccess(
        by=next(iter(best), None),
        other=next(iter(others), None),
        other_lasts=any(access_lasts(member) for member in others),
        trial_used=trial_used,
        shared=shared,
    )


async def members_now(session: AsyncSession, user: User) -> Sequence[User]:
    # The household as it is in the database: ``user`` was read at the start of
    # the request, and may have joined or left one since.
    household = select(col(User.household_id)).where(col(User.id) == user.id).scalar_subquery()
    return (
        (await session.execute(select(User).where(col(User.household_id) == household)))
        .scalars()
        .all()
    )


async def household_access(session: AsyncSession, user: User) -> HouseholdAccess:
    """Whose access ``user`` uses. A local read, like ``is_entitled``."""
    return access_in(user, await members_now(session, user))


def _app_may_sell(user: User, access: HouseholdAccess) -> bool:
    """Not when the household already has access, or the account a subscription
    that can still charge (``unpaid`` at Stripe, billing retry at Apple, on hold at
    Google), or it could not start a Stripe Checkout either (unconfirmed
    address)."""
    return not (
        user.email_verified_at is None
        or access.by is not None
        or has_live_subscription(user)
    )


def apple_purchase_token(user: User, access: HouseholdAccess) -> UUID | None:
    """What the iPhone app passes to Apple with a purchase, or None when it must
    not sell one. None on every server without Apple in its settings."""
    if not apple_service.configured() or not _app_may_sell(user, access):
        return None
    return user.apple_app_account_token


def google_account_token(user: User, access: HouseholdAccess) -> UUID | None:
    """The same for the Android app and Google."""
    if not google_play_service.configured() or not _app_may_sell(user, access):
        return None
    return user.google_account_token


def report_double_subscription(user: User) -> None:
    """Make it loud when one account pays in two shops. Each of them
    checks before it sells, so this takes a race, a purchase made for another
    account, or a payment page that ``expire_open_checkouts`` could not close.
    Nothing is cancelled here: which one to keep is the customer's call."""
    shops = {
        "stripe": user.subscription_status in LIVE_STATUSES,
        "apple": apple_service.is_live(user),
        "google": google_play_service.is_live(user),
    }
    paid = [shop for shop, live in shops.items() if live]
    if len(paid) > 1:
        logger.error(
            "billing_in_two_shops user_id=%s shops=%s stripe=%s apple=%s",
            user.id, "+".join(paid), user.stripe_subscription_id,
            user.apple_original_transaction_id,
        )


def _extract_period_end(subscription: dict[str, Any]) -> int | None:
    """Pull the current-period-end epoch, tolerating both Subscription shapes.

    Stripe's 2025-03-31 ``basil`` API moved ``current_period_end`` off the
    top-level Subscription and onto each subscription *item*. Webhook payloads are
    pinned to whatever API version the endpoint was created under, so we can't
    assume one shape — read the top level first, then fall back to the item.
    """
    top = subscription.get("current_period_end")
    if isinstance(top, int):
        return top
    items = subscription.get("items")
    data = items.get("data") if isinstance(items, dict) else None
    if isinstance(data, list) and data and isinstance(data[0], dict):
        item_end = data[0].get("current_period_end")
        if isinstance(item_end, int):
            return item_end
    return None


def _extract_price_id(subscription: dict[str, Any]) -> str | None:
    """Pull the Price id from a Subscription's first item — the plan the user is on.

    ``price`` is normally the expanded object (read ``.id``), but tolerate it being
    the bare id string too. Returns None when no item/price is present."""
    items = subscription.get("items")
    data = items.get("data") if isinstance(items, dict) else None
    if isinstance(data, list) and data and isinstance(data[0], dict):
        price = data[0].get("price")
        if isinstance(price, dict):
            pid = price.get("id")
            return pid if isinstance(pid, str) and pid else None
        if isinstance(price, str) and price:
            return price
    return None


def annual_price_ids() -> frozenset[str]:
    """Every Price id that counts as ANNUAL: the current annual id, its per-locale
    counterparts, and any retired ones in ``stripe_price_ids_annual_legacy``
    (comma-separated). The allow-list is what makes annual detection rotation-safe.

    The per-locale ids belong here for the same reason the legacy ones do, and the
    consequence is the same shape of bug: a Czech annual subscriber is on a
    DIFFERENT Price id than an English one, so leaving it out would read them as
    monthly and grant them the monthly-only feedback credit. Real money, silently.
    """
    ids: set[str] = set()
    if settings.stripe_price_id_annual:
        ids.add(settings.stripe_price_id_annual)
    if settings.stripe_price_id_annual_cs:
        ids.add(settings.stripe_price_id_annual_cs)
    if settings.stripe_price_ids_annual_legacy:
        ids.update(
            p.strip() for p in settings.stripe_price_ids_annual_legacy.split(",") if p.strip()
        )
    return frozenset(ids)


def is_annual(user: User) -> bool:
    """Whether the user's active subscription is on the ANNUAL plan (vs monthly).

    Used to exclude annual subscribers from the monthly-only launch feedback credit
    (6b) — an annual plan is already the discounted tier. False when no annual Price is
    configured, or the user's mirrored price id is unknown/monthly.

    ROTATION-SAFE: compares against the current annual id AND the historical allow-list
    (``stripe_price_ids_annual_legacy``), so replacing the annual Price never
    reclassifies grandfathered annual subscribers (still on the old id) as monthly —
    which would wrongly grant them the monthly-only credit. Monthly rotation is
    harmless; nothing compares against ``stripe_price_id``."""
    price_id = user.subscription_price_id
    return price_id is not None and price_id in annual_price_ids()


def _is_stale(user: User, event_created: int | None) -> bool:
    """Older than what the mirror already shows."""
    return (
        event_created is not None
        and user.subscription_event_ts is not None
        and event_created < user.subscription_event_ts
    )


def apply_subscription(
    user: User, subscription: dict[str, Any], event_created: int | None = None
) -> bool:
    """Mirror a Stripe Subscription object onto the user (called from webhooks).

    ``event_created`` is the Stripe *event's* ``created`` epoch. Stripe does not
    guarantee webhook delivery order, so we advance the mirror **monotonically**:
    an event older than the last one we applied is ignored. Without this, a
    delayed pre-cancellation ``active`` event arriving after a ``deleted`` event
    would resurrect a canceled user's access (and the inverse would lock out a
    payer). Returns True if applied, False if skipped as stale.
    """
    if _is_stale(user, event_created):
        return False
    # A subscription Gate B cancelled stays cancelled here. Its "created" event
    # can land after the cancel, even in the same second (so the watermark above
    # lets it through), and would hand back the trial that was just refused.
    if (
        user.trial_refused_subscription_id is not None
        and subscription.get("id") == user.trial_refused_subscription_id
        and subscription.get("status") not in FINISHED_STATUSES
    ):
        return False

    user.stripe_subscription_id = str(subscription.get("id") or "") or None
    status = subscription.get("status")
    if isinstance(status, str):
        user.subscription_status = status
    user.cancel_at_period_end = subscription_already_ending(subscription)
    period_end = _extract_period_end(subscription)
    if period_end is not None:
        user.current_period_end = datetime.fromtimestamp(period_end, tz=UTC)
    # Mirror the plan's Price id for monthly-vs-annual detection. Only overwrite when
    # the payload actually carries one, so a shape without items can't blank a known
    # value; a genuine plan switch (monthly↔annual via the Portal) updates it here.
    price_id = _extract_price_id(subscription)
    if price_id is not None:
        user.subscription_price_id = price_id
    if status == "trialing":
        user.has_used_trial = True
    if event_created is not None:
        user.subscription_event_ts = event_created
    return True


def must_ask_stripe(
    user: User, subscription: dict[str, Any], event_created: int | None
) -> bool:
    """Whether this event alone cannot say what the mirror should show.

    A customer can hold two subscriptions, and the mirror has room for one. So
    when one ends or stops giving access, another may still run; and news about
    one that is not mirrored must not push out a live one that is. Both are
    rare, and Stripe's own list settles both (``apply_listed``). Everything else
    is mirrored from the event, without a call.
    """
    status = subscription.get("status")
    beside_a_live_one = (
        user.stripe_subscription_id not in (None, subscription.get("id"))
        and user.subscription_status in LIVE_STATUSES
    )
    if _is_stale(user, event_created):
        # Not news, unless it tells of a second live one the owner must hear about.
        return beside_a_live_one and status in LIVE_STATUSES
    # "incomplete" has not given access yet, so it takes none away.
    access_lost = status not in ENTITLED_STATUSES and status != "incomplete"
    return access_lost or beside_a_live_one


def apply_listed(
    user: User,
    listed: list[dict[str, Any]],
    read_at: int,
    event_subscription: dict[str, Any] | None = None,
) -> bool:
    """Mirror the subscription that counts among all of a customer's, as Stripe
    lists them: one that gives access before one that is unpaid, a paid one before
    a trial (a smaller AI allowance) or a failed charge, one that goes on before a
    trial that ends by itself, the one already mirrored before another, then the
    newest. With none live, the event's own.

    ``read_at`` (our clock, taken before the read) becomes the watermark: the
    list is newer than any event created before it, whichever subscription that
    event is about. Never cancels or refunds: two live ones are logged for the
    owner, who decides which to keep.
    """
    live = [
        s
        for s in listed
        if s.get("status") in LIVE_STATUSES
        # Stripe can still show a trial Gate B refused while its cancel lands.
        and s.get("id") != user.trial_refused_subscription_id
    ]
    # A trial that ends by itself beside the subscription bought during it is
    # expected (end_replaced_trial), and charges nothing.
    charging = [s for s in live if not _ending_trial(s)]
    if len(charging) > 1:
        logger.error(
            "billing_two_live_subscriptions user_id=%s customer=%s subs=%s",
            user.id,
            user.stripe_customer_id,
            ",".join(f"{s.get('id')}={s.get('status')}" for s in charging),
        )
    current = max(
        live,
        key=lambda s: (
            s.get("status") in ENTITLED_STATUSES,
            s.get("status") in PAYING_STATUSES,
            not _ending_trial(s),
            s.get("id") == user.stripe_subscription_id,
            s.get("created") or 0,
        ),
        default=None,
    )
    if current is None and event_subscription is not None:
        # Stripe's copy of it, which can be newer than the event's.
        event_id = event_subscription.get("id")
        current = next((s for s in listed if s.get("id") == event_id), event_subscription)
    return current is not None and apply_subscription(user, current, event_created=read_at)


def _list_subscriptions_sync(customer_id: str) -> list[dict[str, Any]]:
    """Every subscription of the customer, finished ones included."""
    return [
        s.to_dict()
        for s in stripe.Subscription.list(
            customer=customer_id, status="all", limit=100
        ).auto_paging_iter()
    ]


async def list_subscriptions(customer_id: str) -> list[dict[str, Any]]:
    """Every subscription of the customer, finished ones included; none for a
    customer Stripe does not know. Raises like every call here."""
    _require_stripe()
    try:
        return await asyncio.to_thread(_list_subscriptions_sync, customer_id)
    except stripe.InvalidRequestError as exc:
        if exc.code != "resource_missing":
            raise
        return []


async def _ensure_customer(user: User, session: AsyncSession) -> str:
    """Return the user's Stripe customer id, creating the customer on first use.

    The check-then-act below can race (two concurrent /checkout calls — double
    click, two tabs), so the create is keyed by user id with an idempotency key:
    a duplicate create returns the SAME Customer instead of orphaning a second
    one in the Stripe dashboard.
    """
    if user.stripe_customer_id:
        return user.stripe_customer_id
    customer = await asyncio.to_thread(
        stripe.Customer.create,
        email=user.email,
        metadata={"user_id": str(user.id)},
        idempotency_key=f"customer_create_user_{user.id}",
    )
    user.stripe_customer_id = customer.id
    session.add(user)
    await session.commit()
    return customer.id


async def sync_customer_email(customer_id: str, new_email: str) -> None:
    """Point an existing Stripe customer at the account's new address.

    ``_ensure_customer`` sets ``email`` once, at creation, and nothing updated it
    afterwards — so before this existed, changing the account email left Stripe
    mailing invoices, receipts and dunning notices to the address the user had
    just told us they no longer use. The billing portal showed the stale address
    too, which is the sort of thing that reads as "you charged the wrong person".

    Best-effort by construction: takes the id and address as plain arguments (no
    session, nothing to commit) and swallows every Stripe error. The account
    email is already changed and committed by the time this runs; a Stripe
    outage must not undo it or surface as a failure to the user. A desynced
    customer is repairable from the dashboard, a half-applied email change is
    not.
    """
    if not billing_configured():
        return
    try:
        # _require_stripe() is where stripe.api_key gets set — it is not set at
        # import. Skipping it (as this function first did) meant the call
        # authenticated with no key on any process that had not yet run a
        # checkout or portal request, raised, and was swallowed by the except
        # below: a sync that silently never happened. It also installs the
        # request timeout and retry count, without which this would inherit the
        # SDK's 80s default and pin an asyncio.to_thread worker.
        _require_stripe()
        await asyncio.to_thread(stripe.Customer.modify, customer_id, email=new_email)
        logger.info("stripe_customer_email_synced customer_id=%s", customer_id)
    except Exception:
        logger.exception("stripe_customer_email_sync_failed customer_id=%s", customer_id)


def trial_available(access: HouseholdAccess) -> bool:
    """Whether this person's Checkout offers the free trial. Gate A of the
    trial-abuse guard: one trial per account, ever, and one per household, which
    a trial covers as a subscription does."""
    return not (settings.trial_abuse_guard_enabled and access.trial_used)


#: Shown beside the button of a trial Checkout, in the session's locale.
TRIAL_CARD_NOTICE: Final[dict[Locale, str]] = {
    "en": (
        "One free trial per payment card. If this card has already had one, "
        "no trial starts and nothing is charged."
    ),
    "cs": (
        "Zkušební období zdarma je jen jedno na platební kartu. Pokud už byla "
        "tato karta pro zkušební období použita, žádné nezačne a nic vám "
        "nenaúčtujeme."
    ),
}


class TrialUsed(Exception):
    """This account or its household has had its free trial."""


class TooManyTrials(Exception):
    """``trials_without_card_per_day`` have started already."""


class AlreadySubscribed(Exception):
    """The customer has a live subscription at Stripe, so nothing more is sold.

    Carries what Stripe listed, and when: the mirror may not know it yet.
    """

    def __init__(self, listed: list[dict[str, Any]], read_at: int) -> None:
        super().__init__("the customer already has a live subscription")
        self.listed = listed
        self.read_at = read_at


# An open Checkout page is handed out again only with this much of its 24 hours
# left, so nobody is sent to one that closes while they look for their card.
_CHECKOUT_REUSE_MIN_SECONDS = 3600


def _open_checkouts_sync(customer_id: str) -> list[dict[str, Any]]:
    return [
        c.to_dict()
        for c in stripe.checkout.Session.list(
            customer=customer_id, status="open", limit=100
        ).auto_paging_iter()
    ]


def _start_checkout_sync(customer_id: str, params: dict[str, Any]) -> str | None:
    """Open the customer's one Checkout page and return its URL; one thread hop.

    Runs under the billing lock, so two requests take turns. An open page that
    sells exactly the same is handed out again: a double click must not close
    the page its first click is opening. Any other is expired BEFORE the
    subscriptions are listed, so one that is paid in between shows up there.
    """
    offer = hashlib.sha256(json.dumps(params, sort_keys=True).encode()).hexdigest()
    reusable: dict[str, Any] | None = None
    for checkout in _open_checkouts_sync(customer_id):
        if (
            reusable is None
            and (checkout.get("metadata") or {}).get("offer") == offer
            and checkout.get("url")
            and (checkout.get("expires_at") or 0) > time.time() + _CHECKOUT_REUSE_MIN_SECONDS
        ):
            reusable = checkout
        else:
            _expire_checkout_sync(str(checkout["id"]))

    read_at = int(time.time())
    listed = _list_subscriptions_sync(customer_id)
    if any(s.get("status") in LIVE_STATUSES and not _ending_trial(s) for s in listed):
        if reusable is not None:
            _expire_checkout_sync(str(reusable["id"]))
        raise AlreadySubscribed(listed, read_at)
    if reusable is not None:
        return str(reusable["url"])
    return stripe.checkout.Session.create(
        customer=customer_id, metadata={"offer": offer}, **params
    ).url


async def _lock_for_sale(user: User, session: AsyncSession) -> tuple[str, HouseholdAccess]:
    """Take the billing lock and check that this person may still be given a
    subscription. Returns their Stripe customer and whose access they use."""
    customer_id = await _ensure_customer(user, session)
    # Wait out an account change already stopping this user's billing, then
    # refuse if it locked them out, deleted them or made their access free (see
    # lock_billing).
    assert user.id is not None  # a persisted user: _ensure_customer committed it
    await lock_billing(session, user.id)
    may_buy = (
        await session.execute(
            select(col(User.id)).where(
                col(User.id) == user.id,
                col(User.is_active).is_(True),
                col(User.is_comped).is_(False),
            )
        )
    ).scalar_one_or_none()
    if may_buy is None:
        raise CheckoutBlocked(
            f"user {user.id} was deactivated, deleted or given free access while starting checkout"
        )
    # The request we waited for may have started or ended a trial of theirs.
    await session.refresh(user)
    # Under the lock too: close_unneeded_checkouts takes it after a member's
    # subscription has started, so it either is seen here or closes this page.
    access = await household_access(session, user)
    if access.other is not None:
        raise HouseholdCovered(f"user {user.id} is covered by member {access.other.id}")
    return customer_id, access


def address_code(user: User) -> str:
    """What is kept of an address that has had the trial: a one-way code, beside the
    ones of cards. ``has_used_trial`` goes with a deleted account; this stays."""
    return hmac_fingerprint(f"address:{user.normalized_email}")


async def _trial_of_address(session: AsyncSession, user: User) -> TrialFingerprint | None:
    return (
        await session.execute(
            select(TrialFingerprint).where(col(TrialFingerprint.fingerprint_hash) == address_code(user))
        )
    ).scalar_one_or_none()


async def _trials_started_today(session: AsyncSession) -> int:
    """Free trials of the last 24 hours, of accounts deleted since too."""
    return (
        await session.execute(
            select(func.count())
            .select_from(TrialFingerprint)
            .where(col(TrialFingerprint.created_at) > datetime.now(UTC) - timedelta(days=1))
        )
    ).scalar_one()


def _start_trial_sync(customer_id: str, price_id: str) -> dict[str, Any]:
    # A payment page left open would sell them a second one.
    for checkout in _open_checkouts_sync(customer_id):
        _expire_checkout_sync(str(checkout["id"]))
    read_at = int(time.time())
    listed = _list_subscriptions_sync(customer_id)
    if any(s.get("status") in LIVE_STATUSES for s in listed):
        raise AlreadySubscribed(listed, read_at)
    return stripe.Subscription.create(
        customer=customer_id,
        items=[{"price": price_id}],
        trial_period_days=settings.trial_period_days,
        # Two locks on one door. It ends with the trial; and if somebody takes
        # that back on Stripe's own page, it still ends unless there is a card.
        cancel_at_period_end=True,
        trial_settings={"end_behavior": {"missing_payment_method": "cancel"}},
    ).to_dict()


async def start_trial(
    user: User, session: AsyncSession, locale: Locale = DEFAULT_LOCALE
) -> tuple[str, dict[str, Any]]:
    """Start the free trial at once: no Checkout, no card, and it ends by itself.
    Returns the customer and the subscription, for the caller to mirror while the
    billing lock is still held. Raises like ``create_checkout_session``, and
    ``TrialUsed`` or ``TooManyTrials``."""
    _require_stripe()
    # The plan is chosen when they subscribe; Stripe wants a price all the same.
    price_id = _price_id_for_plan("monthly", locale)
    customer_id, access = await _lock_for_sale(user, session)
    if not trial_available(access):
        raise TrialUsed(f"user {user.id}")
    known = await _trial_of_address(session, user)
    if known is not None and known.first_user_id != user.id:
        # A deleted account with this address had it. The flag makes the page say so.
        user.has_used_trial = True
        session.add(user)
        await session.commit()
        raise TrialUsed(f"user {user.id}, by their address")
    if await _trials_started_today(session) >= settings.trials_without_card_per_day:
        raise TooManyTrials(f"user {user.id}")
    subscription = await asyncio.to_thread(_start_trial_sync, customer_id, price_id)
    if known is None:
        session.add(
            TrialFingerprint(
                fingerprint_hash=address_code(user), first_user_id=user.id, stripe_customer_id=customer_id
            )
        )
    return customer_id, subscription


#: On the subscription bought during a trial that ends by itself (trial_guard).
FOLLOWS_TRIAL: Final = "follows_trial"


def trial_days_left(subscriptions: list[dict[str, Any]]) -> int | None:
    """Whole days, the started one included, left of the customer's FIRST trial. The
    subscription bought during it starts to charge only after them. Not counted from
    the newest one: bought, cancelled and bought again each day, that would add a day
    every time and never end."""
    starts = [s["trial_start"] for s in subscriptions if s.get("trial_start")]
    if not starts:
        return None
    left = math.ceil((min(starts) - time.time()) / 86_400 + settings.trial_period_days)
    return left if left > 0 else None


async def create_checkout_session(
    user: User,
    session: AsyncSession,
    plan: BillingPlan = "monthly",
    locale: Locale = DEFAULT_LOCALE,
) -> str:
    """Create a subscription Checkout session for the chosen plan (monthly |
    annual) and return its URL. During a trial that ends by itself the first
    payment waits for its end; ``trial_without_card`` off, a first one starts here.

    Raises ``AlreadySubscribed`` when Stripe says the customer has a live
    subscription. Stripe is asked each time, not the mirror, which can be
    behind; if it cannot be asked, this raises and nothing is sold."""
    _require_stripe()
    price_id = _price_id_for_plan(plan, locale)
    customer_id, access = await _lock_for_sale(user, session)
    # Gate A of the trial-abuse guard: a repeat account or household gets NO
    # trial, so Checkout shows the full price due today and charges it at
    # completion. Gate B (cross-account card reuse) runs after completion; see
    # services.trial_guard.
    trial_kwargs: dict[str, Any] = {}
    days_left = None
    if trial_runs_out(user):
        days_left = trial_days_left(
            await asyncio.to_thread(_list_subscriptions_sync, customer_id)
        )
    if days_left is not None:
        trial_kwargs["subscription_data"] = {
            "trial_period_days": days_left,
            "metadata": {FOLLOWS_TRIAL: "yes"},
        }
    elif trial_available(access) and await _trial_of_address(session, user) is None:
        trial_kwargs["subscription_data"] = {
            "trial_period_days": settings.trial_period_days
        }
        if settings.trial_abuse_guard_enabled:
            # Next to the button, because Gate B can only see the card after
            # this page: it may still refuse the trial, and then charges nothing.
            trial_kwargs["custom_text"] = {"submit": {"message": TRIAL_CARD_NOTICE[locale]}}
    params: dict[str, Any] = dict(
        mode="subscription",
        line_items=[{"price": price_id, "quantity": 1}],
        # Let EU business customers enter a VAT ID (B2B); we don't collect tax
        # ourselves (neplátce) so automatic_tax stays off.
        tax_id_collection={"enabled": True},
        billing_address_collection="required",
        customer_update={"address": "auto", "name": "auto"},
        # Reserved for the Phase-B feedback discounts.
        allow_promotion_codes=True,
        # /app, not the root — the SPA's namespace since the landing-page
        # split (docs/landing-page-plan.md); the root now hosts (or will
        # host) the marketing page, which has no billing-return handler.
        # Stripe fills in {CHECKOUT_SESSION_ID}; the SPA hands it to
        # /billing/checkout/confirm so Gate B has run before it reads the profile.
        success_url=(
            f"{settings.frontend_base_url}/app?billing=success"
            "&session_id={CHECKOUT_SESSION_ID}"
        ),
        cancel_url=f"{settings.frontend_base_url}/app?billing=cancel",
        # Pinned, NOT Stripe's "auto". Auto resolves from the browser/IP, so the
        # page came up Czech for a Czech-based user no matter which language they
        # had picked in the app — the same follow-the-browser bug fixed across the
        # frontend in #414/#417, in the one place the frontend cannot reach.
        locale=locale,
        **trial_kwargs,
    )
    url = await asyncio.to_thread(_start_checkout_sync, customer_id, params)
    if not url:
        raise RuntimeError("Stripe returned a Checkout session without a URL")
    return url


async def create_portal_session(user: User, locale: Locale = DEFAULT_LOCALE) -> str:
    """Create a Customer Portal session (manage/cancel) and return its URL."""
    _require_stripe()
    if not user.stripe_customer_id:
        raise ValueError("user has no Stripe customer")
    portal = await asyncio.to_thread(
        stripe.billing_portal.Session.create,
        customer=user.stripe_customer_id,
        # ?billing=managed lets the SPA re-sync the profile on return (a cancel /
        # card update just happened) instead of showing stale state until reload.
        # /app, not the root — see create_checkout_session above.
        return_url=f"{settings.frontend_base_url}/app?billing=managed",
        # Same reasoning as Checkout: the Portal is where a subscription is
        # cancelled, which is the worst place to be reading a language you did
        # not choose.
        locale=locale,
    )
    return portal.url


def construct_event(payload: bytes, sig_header: str) -> stripe.Event:
    """Verify the Stripe-Signature and parse the event (raises on bad signature).

    Signature verification is pure HMAC over the webhook secret — it needs
    neither the API key nor a network call. So we deliberately do NOT route
    through _require_stripe(): a partially-configured env (webhook secret set,
    API key missing/typo'd) must still verify webhooks, or Stripe would
    eventually auto-disable an endpoint that fails every delivery.
    """
    if not settings.stripe_webhook_secret:
        raise RuntimeError("STRIPE_WEBHOOK_SECRET not configured")
    # stripe ANNOTATED Webhook.construct_event in 15.5.0, so the
    # `# type: ignore[no-untyped-call]` this line used to carry became an
    # unused-ignore error under `warn_unused_ignores` — exactly what the old
    # comment here predicted would happen on a bump.
    #
    # The declared local stays. It is not redundant with the annotation: it is
    # what makes a FUTURE widening of stripe's return type a local error here
    # rather than an `Any` leaking out of a function that promises stripe.Event.
    event: stripe.Event = stripe.Webhook.construct_event(
        payload, sig_header, settings.stripe_webhook_secret
    )
    return event


# --- Trial-abuse guard (Gate B) Stripe helpers -----------------------------------


def hmac_fingerprint(raw_fingerprint: str) -> str:
    """HMAC-SHA256 hex of a Stripe card fingerprint.

    Domain-separated by ``trial_fingerprint_hmac_secret`` when set (else
    ``secret_key``): the raw fingerprint is never stored, only this one-way hash,
    so a leaked DB dump can't be matched against a known fingerprint without the
    key — and the key rotates independently of the auth secret.
    """
    key = (settings.trial_fingerprint_hmac_secret or settings.secret_key).encode(
        "utf-8"
    )
    return hmac.new(key, raw_fingerprint.encode("utf-8"), hashlib.sha256).hexdigest()


async def retrieve_subscription(subscription_id: str) -> dict[str, Any]:
    """Retrieve a Subscription with its default payment method expanded, as a
    native dict (``to_dict`` — stripe>=15 StripeObjects aren't dicts, so ``.get()``
    / ``dict()`` raise; ``to_dict`` returns a fully-native recursive dict)."""
    _require_stripe()
    sub = await asyncio.to_thread(
        stripe.Subscription.retrieve,
        subscription_id,
        expand=["default_payment_method"],
    )
    return sub.to_dict()


async def invoice_id_for_payment_intent(payment_intent_id: str) -> str | None:
    """The invoice a PaymentIntent paid, or None when it paid none.

    How a refund finds its sale. A Refund names only its charge and
    PaymentIntent, and since API 2025-03-31 (basil) neither of those carries
    ``invoice`` any more; the InvoicePayment that joins them is the link left.
    Raises like every call here; the webhook turns that into a retry."""
    _require_stripe()
    page = await asyncio.to_thread(
        stripe.InvoicePayment.list,
        payment={"type": "payment_intent", "payment_intent": payment_intent_id},
        limit=1,
    )
    for payment in page.to_dict().get("data", []):
        invoice = payment.get("invoice")
        if isinstance(invoice, str) and invoice:
            return invoice
    return None


async def retrieve_customer(customer_id: str) -> dict[str, Any]:
    """Retrieve a Customer with ``invoice_settings.default_payment_method``
    expanded, as a native dict — the fallback fingerprint source when the
    subscription-level default isn't attached yet at completion."""
    _require_stripe()
    customer = await asyncio.to_thread(
        stripe.Customer.retrieve,
        customer_id,
        expand=["invoice_settings.default_payment_method"],
    )
    return customer.to_dict()


# A subscription in one of these statuses can never charge again.
FINISHED_STATUSES = frozenset({"canceled", "incomplete_expired"})

# First half of the (namespace, user_id) advisory-lock key, so it can't collide
# with any other pg_advisory lock on the database. "BILL".
_BILLING_LOCK_NAMESPACE = 0x42494C4C


class CheckoutBlocked(Exception):
    """The user was deactivated, deleted or given free access while their
    Checkout was starting.

    Typed so the log can tell this apart from a Stripe outage; the client gets
    the same "checkout failed" either way, since a locked-out user can't act on it.
    """


class HouseholdCovered(Exception):
    """Another member's access covers this person's household: nothing to sell."""


async def lock_billing(session: AsyncSession, user_id: int) -> None:
    """Serialize starting a Checkout with stopping this user's billing.

    stop_billing expires the open Checkout sessions it can see. Without this
    lock, a Checkout the user starts while an admin's Deactivate/Delete (or
    their own delete) is in flight is created after that listing and before the
    account change commits, stays open for 24 hours, and can start a
    subscription on an account that is locked out or gone.

    So both sides take it: the account change BEFORE reading the user's Stripe
    ids, held to its commit; create_checkout_session after creating the
    customer, held across Session.create, re-checking that the user is still
    active and has no free access. Whichever goes second sees the other's result.
    A transaction-scoped Postgres advisory lock: it blocks only this user's other
    billing paths, not webhooks or logins touching the same row.
    """
    await session.execute(
        text("SELECT pg_advisory_xact_lock(CAST(:ns AS integer), CAST(:uid AS integer))"),
        {"ns": _BILLING_LOCK_NAMESPACE, "uid": user_id},
    )


# How an account change stops billing: deletion cancels now (no account is left
# to keep access to, the paid period is forfeited, as the Terms say of
# cancellation); deactivation only stops renewal, because it is reversible; free
# access keeps the period already paid for and collects nothing more.
BillingStopMode = Literal["cancel_now", "end_at_period_end", "end_with_paid_period"]


class BillingStopFailed(Exception):
    """Billing could not be stopped, so the account change must NOT happen.

    Deleting or locking out a customer whose subscription is still live leaves
    them billed with no way into the billing portal to cancel. ``reason`` tells
    the caller what would help:

    - ``unreachable``: a Stripe/network error. Retrying may work.
    - ``refused``: Stripe answered but would not stop something that can still
      charge. Someone has to look at it in the Stripe dashboard.
    - ``unconfigured``: no secret key on this deployment, but the user holds a
      subscription the local mirror still shows as live.
    - ``google``: Google Play did not confirm that its subscription ends.
    """

    def __init__(
        self,
        stripe_id: str | None,
        reason: Literal["unreachable", "refused", "unconfigured", "google"],
    ) -> None:
        super().__init__(f"{reason}: {stripe_id}")
        self.stripe_id = stripe_id
        self.reason = reason


def _recheck_failed(stripe_id: str, exc: stripe.StripeError) -> BillingStopFailed:
    """A recheck that itself fails proves nothing: fail closed, naming the object
    that was being rechecked rather than whatever the caller started from."""
    reason: Literal["refused", "unreachable"] = (
        "refused" if isinstance(exc, stripe.InvalidRequestError) else "unreachable"
    )
    return BillingStopFailed(stripe_id, reason)


def _expire_checkout_sync(checkout_id: str) -> bool:
    """Expire an open Checkout session; False if it closed on its own meanwhile."""
    try:
        stripe.checkout.Session.expire(checkout_id)
    except stripe.InvalidRequestError as exc:
        # Fine if it completed or expired meanwhile (a completion shows up in
        # the subscription listing that runs after this). Not if it's still open.
        try:
            still_open = stripe.checkout.Session.retrieve(checkout_id).status == "open"
        except stripe.StripeError as recheck_exc:
            raise _recheck_failed(checkout_id, recheck_exc) from recheck_exc
        if still_open:
            raise BillingStopFailed(checkout_id, "refused") from exc
        return False
    return True


async def expire_open_checkouts(user: User) -> None:
    """Close the payment pages this customer has open, once there is nothing left
    to pay for. Best effort: whatever made them needless stands if Stripe is down."""
    customer_id = user.stripe_customer_id
    if not customer_id or not settings.stripe_secret_key:
        return

    def _expire_sync() -> None:
        for checkout in _open_checkouts_sync(customer_id):
            _expire_checkout_sync(str(checkout["id"]))

    try:
        _require_stripe()
        await asyncio.to_thread(_expire_sync)
    except (stripe.StripeError, BillingStopFailed):
        logger.warning("open_checkouts_not_closed user_id=%s", user.id, exc_info=True)


async def close_own_checkouts(user: User, bought_at: datetime | None) -> bool:
    """After a purchase in an app store. A payment page ``user`` opened here before it
    stays payable for a day, so close it if the purchase is that new. Says whether it
    is."""
    new = bought_at is not None and datetime.now(UTC) - bought_at < timedelta(days=1)
    if new:
        await expire_open_checkouts(user)
    return new


async def close_unneeded_checkouts(session: AsyncSession, user: User) -> None:
    """Call after committing what gave ``user``'s household its access: a
    subscription that started, free access, a join. A payment page stays open for
    a day, so another member could still pay on one opened before. Commits, to let
    go of each member's billing lock. Best effort, like expire_open_checkouts: what
    the caller committed stands. Read no loaded account afterwards without a refresh:
    a lock that timed out was rolled back.

    Two members who both pay already are only made loud: which one to cancel is
    theirs to say, and Settings tells them that one is enough."""
    members = await members_now(session, user)
    payers = [member.id for member in members if has_live_subscription(member)]
    if len(payers) > 1:
        logger.error(
            "billing_two_payers_in_household household_id=%s user_ids=%s", user.household_id, payers
        )
    # One with access of their own has no page open: every way to it closes them.
    covered = [
        member.id
        for member in members
        if member.id is not None
        and not is_entitled(member)
        and access_in(member, members).other is not None
    ]
    for member_id in covered:
        try:
            # Waits for a page being opened now, which may be their first: read
            # again for the Stripe customer it was opened for.
            await lock_billing(session, member_id)
            now = await session.get(User, member_id, populate_existing=True)
            if now is not None:
                await expire_open_checkouts(now)
            await session.commit()
        except DBAPIError:
            await session.rollback()
            logger.warning("open_checkouts_not_closed user_id=%s", member_id, exc_info=True)


def subscription_already_ending(sub: dict[str, Any]) -> bool:
    """Set to end no later than its current period: no further charge is coming.

    The Customer Portal on flexible billing mode cancels by setting ``cancel_at``
    to the period end and leaving ``cancel_at_period_end`` false, so both count.
    A ``cancel_at`` beyond the period end still renews once, so it does not.
    """
    if sub.get("cancel_at_period_end"):
        return True
    cancel_at = sub.get("cancel_at")
    period_end = _extract_period_end(sub)
    return isinstance(cancel_at, int) and period_end is not None and cancel_at <= period_end


def _ending_trial(sub: dict[str, Any]) -> bool:
    """``trial_runs_out`` for a subscription as Stripe tells it."""
    return sub.get("status") == "trialing" and subscription_already_ending(sub)


def _stop_subscription_sync(sub: dict[str, Any], mode: BillingStopMode) -> str:
    """Stop one live subscription; return what was done."""
    sub_id = str(sub["id"])
    status = sub.get("status")
    # The current period was never paid for, and ending the subscription with it
    # leaves Stripe retrying the card until then. Only a cancel stops that.
    unpaid_period = mode == "end_with_paid_period" and status in ("past_due", "unpaid")
    try:
        if mode == "cancel_now" or unpaid_period or status == "incomplete":
            # An incomplete subscription was never paid for, and Stripe allows
            # no update on it but metadata, so cancelling is the only stop.
            stripe.Subscription.cancel(sub_id)
            return "cancelled"
        if subscription_already_ending(sub):
            return "already_ending"  # read from Stripe just now, not the mirror
        schedule = sub.get("schedule")
        if schedule:
            # Stripe rejects cancel_at_period_end on a schedule-managed
            # subscription. Releasing the schedule drops the phases queued for
            # after this period (e.g. a plan switch), which ending it makes moot.
            # preserve_cancel_date: release would otherwise also drop a cancel
            # date the schedule set, and a failed modify below would then leave
            # a subscription renewing that was set to end.
            stripe.SubscriptionSchedule.release(
                schedule if isinstance(schedule, str) else str(schedule["id"]),
                preserve_cancel_date=True,
            )
        stripe.Subscription.modify(sub_id, cancel_at_period_end=True)
        return "renewal_stopped"
    except stripe.InvalidRequestError as exc:
        # Stripe refused. Walk away only from a subscription that has meanwhile
        # finished, or (when stopping renewal) is already set to end.
        try:
            current = stripe.Subscription.retrieve(sub_id).to_dict()
        except stripe.StripeError as recheck_exc:
            raise _recheck_failed(sub_id, recheck_exc) from recheck_exc
        if current.get("status") in FINISHED_STATUSES:
            return "already_gone"
        if mode != "cancel_now" and subscription_already_ending(current):
            return "already_ending"
        raise BillingStopFailed(sub_id, "refused") from exc


def _stop_billing_sync(
    customer_id: str | None, subscription_id: str | None, mode: BillingStopMode
) -> list[str]:
    """Everything ``stop_billing`` does at Stripe, in one thread hop."""
    try:
        open_checkouts = _open_checkouts_sync(customer_id) if customer_id else []
    except stripe.InvalidRequestError as exc:
        if exc.code != "resource_missing":
            raise
        # No such customer under this key: nothing on this Stripe account can
        # be charging them. (A key from the wrong mode or account lands here
        # too, but would break checkout and webhooks just as visibly.)
        return ["not_found"]

    done: list[str] = []
    # Expire open Checkout sessions BEFORE listing subscriptions: one completed
    # in between still shows up in the listing, while one left open could start
    # a subscription on a locked-out or deleted account.
    for checkout_id in (str(c["id"]) for c in open_checkouts):
        if _expire_checkout_sync(checkout_id):
            done.append(f"{checkout_id}=checkout_expired")

    if customer_id:
        # Every subscription on the customer, not just the mirrored id: a second
        # one (two checkout tabs) or one whose webhook hasn't landed yet bills
        # just the same.
        try:
            subs = _list_subscriptions_sync(customer_id)
        except stripe.InvalidRequestError as exc:
            # The same first-lookup rule as the Checkout listing above, in case
            # that listing filtered an unknown customer to nothing instead of
            # rejecting it.
            if exc.code != "resource_missing":
                raise
            return [*done, "not_found"]
    elif subscription_id:
        # Can't arise through the app (the customer is created before Checkout),
        # but a stored subscription must never be skipped.
        subs = [stripe.Subscription.retrieve(subscription_id).to_dict()]
    else:
        subs = []
    for sub in subs:
        if sub.get("status") not in FINISHED_STATUSES:
            done.append(f"{sub['id']}={_stop_subscription_sync(sub, mode)}")
    return done


async def stop_billing(user: User, mode: BillingStopMode) -> str:
    """Stop everything Stripe or Google Play could still charge ``user`` for, before
    an account change that leaves them no way to stop it themselves, or nothing to
    pay for.

    Shared by self-service ``delete-account`` and the admin hard delete
    (``cancel_now``), an admin granting free access (``end_with_paid_period``: as
    deactivation, except that a subscription whose last payment failed is
    cancelled now), and admin deactivation (``end_at_period_end``: the period
    already paid for is kept, a trial ends without converting, and reactivating
    does NOT resume renewal, since that could override the user's own
    cancellation; they can resume it in the billing portal). Stopping renewal
    does not void an invoice already open for the current period, so a
    ``past_due`` one may still be collected.

    Stripe is the source of truth here, never the local mirror: the customer's
    subscriptions are listed fresh, so a second subscription or one whose
    webhook hasn't arrived is stopped too, and open Checkout sessions are
    expired so none can start a new one afterwards.

    An Apple subscription cannot be stopped from here, only by the customer at
    Apple. The summary says that it is still running, and nobody is blocked over
    it: Apple asks that an account can be deleted with a subscription running.
    Google lets us stop the renewal, and it comes first: should Stripe fail after
    it, the customer still has all they paid for, which is not so the other way
    round. Whatever the ``mode``, the paid period stays.

    Returns a short summary for the audit log ("none" when there was nothing to
    stop). Raises ``BillingStopFailed`` when the caller must not proceed.
    """
    customer_id = user.stripe_customer_id
    subscription_id = user.stripe_subscription_id
    # Without an id: the admin log outlives the account, the rest of it does not.
    stores: list[str] = []
    if apple_service.will_charge(user):
        stores.append("apple=NOT_stopped_customer_must_cancel_at_apple")
    try:
        if google := await google_play_service.stop_renewal(user):
            stores.append(f"google={google}")
    except google_play_service.GoogleUnavailable as exc:
        raise BillingStopFailed(None, "google") from exc
    if not customer_id and not subscription_id:
        return ",".join(stores) or "none"  # never reached Checkout
    if not settings.stripe_secret_key:
        # Billing was dropped from this deployment. The mirror is all there is
        # to go on, and anything it still shows as live could be charging.
        if subscription_id and user.subscription_status not in FINISHED_STATUSES:
            raise BillingStopFailed(subscription_id, "unconfigured")
        return ",".join(stores) or "none"
    try:
        _require_stripe()
        done = await asyncio.to_thread(_stop_billing_sync, customer_id, subscription_id, mode)
    except stripe.InvalidRequestError as exc:
        # Raised outside the paths that judge a refusal themselves, so nothing
        # here proves the subscription is stopped.
        raise BillingStopFailed(subscription_id, "refused") from exc
    except stripe.StripeError as exc:
        raise BillingStopFailed(subscription_id, "unreachable") from exc
    if "not_found" in done:
        logger.warning("billing_stop_customer_not_found user_id=%s", user.id)
    if any(
        f"{subscription_id}={how}" in done for how in ("renewal_stopped", "already_ending", "cancelled")
    ):
        user.cancel_at_period_end = True  # admin view is right before the webhook
    return ",".join([*done, *stores]) or "none"


# Left on a subscription Gate B cancelled, so a later run can tell its own
# unfinished refusal (cancelled, but never recorded) from any other cancel.
TRIAL_REFUSED_COMMENT: Final = "Trial refused: card already had a free trial."


async def cancel_refused_trial(subscription_id: str) -> dict[str, Any]:
    """Cancel a trialing subscription now WITHOUT billing anything: Gate B's
    answer to a card that already had a trial on another account.

    ``invoice_now=False`` and ``prorate=False`` are Stripe's defaults, pinned
    because they are the point: no final invoice and no proration item, and
    with both false Stripe also drops pending prorations. A trial has paid
    nothing, so it ends having paid nothing. Never ``trial_end="now"``: that
    bills the first period on the spot, after Checkout told the customer
    nothing was due today.

    A subscription that is already cancelled (a second delivery racing this
    one) counts as done. Anything else raises, so the caller can retry.
    Returns the subscription as it now stands, as a native dict.
    """
    _require_stripe()

    def _cancel() -> dict[str, Any]:
        try:
            return stripe.Subscription.cancel(
                subscription_id,
                invoice_now=False,
                prorate=False,
                cancellation_details={"comment": TRIAL_REFUSED_COMMENT},
            ).to_dict()
        except stripe.InvalidRequestError:
            current = stripe.Subscription.retrieve(subscription_id).to_dict()
            if current.get("status") == "canceled":
                return current
            raise

    return await asyncio.to_thread(_cancel)


async def end_replaced_trial(customer_id: str, subscription_id: str) -> None:
    """The subscription bought during a trial has started, so end the trial it
    follows. Best effort: left alone it ends by itself and charges nothing."""
    try:
        for sub in await list_subscriptions(customer_id):
            if sub.get("id") != subscription_id and _ending_trial(sub):
                await asyncio.to_thread(stripe.Subscription.cancel, str(sub["id"]))
    except (stripe.StripeError, RuntimeError):
        logger.warning("replaced_trial_not_ended customer=%s", customer_id, exc_info=True)


async def retrieve_checkout_session(session_id: str) -> dict[str, Any]:
    """Retrieve a Checkout Session as a native dict (``customer`` and
    ``subscription`` stay ids). Raises like every call here."""
    _require_stripe()
    checkout = await asyncio.to_thread(stripe.checkout.Session.retrieve, session_id)
    return checkout.to_dict()


# --- Feedback credit (6b): labeled credit line on the next invoice ---------------

# Marks OUR feedback invoice items among a customer's pending items, so the floor read
# only counts feedback credits (not unrelated proration/one-off items Stripe may queue).
FEEDBACK_CREDIT_ITEM_KIND = "feedback_credit"


async def apply_feedback_invoice_credit(
    customer_id: str,
    amount_cents: int,
    idempotency_key: str,
    description: str,
    metadata: dict[str, str] | None = None,
) -> None:
    """Queue a labeled CREDIT of ``amount_cents`` (minor units, positive) as a NEGATIVE
    invoice item on the customer's next invoice.

    We deliberately use an invoice item, NOT a customer-balance credit: a negative invoice
    item renders as its own clearly-labeled line (``description``, e.g. "Feedback reward")
    on the upcoming subscription invoice and in the billing portal — the transparency the
    opaque "Applied balance" lacked. It also STACKS naturally (one line per accepted
    report), unlike a single per-subscription coupon which a second grant would overwrite.

    Stripe stores a credit as a negative amount, so we post ``-abs(amount)``. The
    ``idempotency_key`` (one per feedback report) makes a retry a no-op within Stripe's
    ~24h window (returns the same item instead of a duplicate line). ``metadata`` MUST
    carry ``kind=FEEDBACK_CREDIT_ITEM_KIND`` so the pending-credit floor can find it.
    Raises on a Stripe error (the caller decides to surface or swallow)."""
    _require_stripe()
    await asyncio.to_thread(
        lambda: stripe.InvoiceItem.create(
            customer=customer_id,
            amount=-abs(amount_cents),
            currency="eur",
            description=description,
            metadata=metadata or {},
            idempotency_key=idempotency_key,
        )
    )


async def pending_feedback_credit_cents(customer_id: str) -> int:
    """Sum (>= 0, minor units) of feedback-credit invoice items already queued on the
    customer's next invoice but NOT yet invoiced.

    ONE of the two never-€0 floor terms; the other is ``customer_credit_balance_cents``
    (credit sitting on the customer balance — old balance-path grants, prorations,
    goodwill — which Stripe applies to the next invoice ON TOP of these items). The floor
    must sum both or it could stack credit past the invoice total. Counts ONLY our own
    feedback items (``metadata.kind`` marker) so an unrelated pending proration can't
    spuriously trip the floor. Paginates via ``auto_paging_iter`` — Stripe can't filter by
    metadata server-side, so ``limit=100`` bounds items PER PAGE, not feedback grants.
    Reads via ``to_dict()`` (stripe>=15 objects aren't dicts)."""
    _require_stripe()

    def _collect() -> list[dict[str, Any]]:
        items = stripe.InvoiceItem.list(customer=customer_id, pending=True, limit=100)
        return [item.to_dict() for item in items.auto_paging_iter()]

    total = 0
    for item in await asyncio.to_thread(_collect):
        if item.get("metadata", {}).get("kind") != FEEDBACK_CREDIT_ITEM_KIND:
            continue
        amount = item.get("amount")
        if isinstance(amount, int) and amount < 0:
            total += -amount
    return total


async def customer_credit_balance_cents(customer_id: str) -> int:
    """The customer's current CREDIT balance in minor units (>= 0) — the OTHER never-€0
    floor term alongside pending feedback invoice items.

    Stripe applies a negative ``customer.balance`` to the next invoice IN ADDITION to any
    negative invoice items, so the floor must see BOTH or credit could stack past the
    invoice total — e.g. a grant made under the OLD balance path (before this swap) or a
    proration credit, invisible to the invoice-item sum. ``customer.balance`` is negative
    for a credit and positive when the customer owes; return the credit magnitude (0 when
    they owe / have none). Reads via ``to_dict()`` (stripe>=15 objects aren't dicts)."""
    _require_stripe()
    customer = await asyncio.to_thread(stripe.Customer.retrieve, customer_id)
    balance = customer.to_dict().get("balance")
    if not isinstance(balance, int):
        return 0
    return -balance if balance < 0 else 0
