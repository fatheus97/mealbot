"""Google Play: the third source of entitlement, next to Stripe and Apple.

A subscription bought in the Android app is sold, charged, renewed, refunded and
cancelled by Google. This server only mirrors its state onto the account it
belongs to (``User.google_*``), so that ``stripe_service.is_entitled`` stays a
local read. Nothing here sells or charges. The one thing it changes at Google is
``stop_renewal``, when an account goes away or no longer has to pay.

A purchase token says which subscription it is and nothing else. Whoever brings
one, the signed-in app or a notification, Google is asked for the state, see
``sync``. So neither has to be believed about anything.

Google refunds a purchase nobody acknowledges within three days. It is
acknowledged only once an account of ours has it, so money for nothing goes back
by itself. Every charge we hear about is kept in ``GoogleOrder``, see
``record_orders``.
"""

import asyncio
import base64
import contextlib
import contextvars
import json
import logging
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Final, Literal, NamedTuple
from urllib.parse import quote
from uuid import UUID, uuid4

import requests
from google.auth import jwt as google_jwt
from google.auth.exceptions import GoogleAuthError, TransportError
from google.auth.transport.requests import AuthorizedSession, Request
from google.oauth2 import id_token, service_account
from pydantic import BaseModel, ValidationError
from sqlalchemy import func, or_, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.models.db_models import GoogleCountryRule, GoogleOrder, User
from app.services.owner_alert import alert_owner

logger = logging.getLogger(__name__)

_API: Final = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications"
_SCOPE: Final = "https://www.googleapis.com/auth/androidpublisher"
_TIMEOUT_SECONDS: Final = 15

# After a declined renewal Google tries again for at least a day before it says
# so, with the state still ACTIVE and the paid period over. Until then a
# subscription set to renew keeps its access this long past the end we know.
RENEWAL_LEEWAY: Final = timedelta(days=2)
# Google moves the end of a grace period on without telling us, and says so when it
# is over. So access goes on past the end we know, for the longest there can be.
GRACE_LEEWAY: Final = timedelta(days=30)
# How long Google can keep trying to collect after the end we know, if we hear nothing.
RECOVERY_WINDOW: Final = timedelta(days=60)

GoogleStatus = Literal["active", "canceled", "in_grace_period", "on_hold", "paused", "expired"]
GooglePlan = Literal["monthly", "annual"]

_STATUS: Final[dict[str, GoogleStatus]] = {
    "SUBSCRIPTION_STATE_ACTIVE": "active",
    "SUBSCRIPTION_STATE_CANCELED": "canceled",  # paid to the end, then over
    "SUBSCRIPTION_STATE_IN_GRACE_PERIOD": "in_grace_period",
    "SUBSCRIPTION_STATE_ON_HOLD": "on_hold",
    "SUBSCRIPTION_STATE_PAUSED": "paused",
    "SUBSCRIPTION_STATE_EXPIRED": "expired",  # also after a refund
}
# Not paid yet, or never will be. There is nothing to put on an account.
_UNPAID: Final = frozenset({
    "SUBSCRIPTION_STATE_PENDING",
    "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED",
})


class NotFromGoogle(Exception):
    """Not a purchase Google knows for this app, or not a message Google sent us."""


class GoogleUnavailable(Exception):
    """Not settled now; the same request may work later."""


class _Superseded(Exception):
    """An answer asked for later is already stored. Ask again."""


class GoogleState(NamedTuple):
    """What Google says about one subscription, as of ``asked_ms``."""

    purchase_token: str
    #: The tokens this one took over from: a plan change, or bought again.
    replaces: tuple[str, ...]
    account_token: UUID | None
    base_plan_id: str | None
    status: GoogleStatus
    expires_at: datetime
    auto_renew: bool
    is_test: bool
    acknowledged: bool
    started_at: datetime | None
    asked_ms: int
    #: The last charge that went through, by its order number.
    orders: tuple[str, ...] = ()


class Synced(NamedTuple):
    state: GoogleState
    #: Whose it is, which need not be who asked. None: no account of ours.
    account: User | None


# --- Configuration and the local reads ---


def configured() -> bool:
    """Whether the Google endpoints exist on this server."""
    return all((
        settings.google_play_package_name,
        settings.google_play_product_id,
        settings.google_play_base_plan_monthly,
        settings.google_play_service_account,
        settings.google_play_push_audience,
        settings.google_play_push_email,
    ))


def plan_of(base_plan_id: str | None) -> GooglePlan | None:
    if base_plan_id is None:
        return None
    if base_plan_id == settings.google_play_base_plan_annual:
        return "annual"
    return "monthly" if base_plan_id == settings.google_play_base_plan_monthly else None


def _may_have(user_id: int | None, *, is_test: bool) -> bool:
    """A test purchase is free, so it counts on the one account set for it. Every
    read and every write goes by this, not by what is stored."""
    return not is_test or (user_id is not None and user_id == settings.google_play_test_user_id)


def _runs_until(user: User, extra: timedelta) -> bool:
    return (
        _may_have(user.id, is_test=user.google_is_test)
        and user.google_expires_at is not None
        and datetime.now(UTC) < user.google_expires_at + extra
    )


def has_access(user: User) -> bool:
    """Whether a Google Play subscription gives this account access now.

    Active, cancelled and grace period do, up to the end Google gives and a leeway
    where that end can move. On hold, paused and expired (also: refunded) do not.
    """
    if user.google_status == "active":
        return _runs_until(user, RENEWAL_LEEWAY if user.google_auto_renew else timedelta())
    if user.google_status == "in_grace_period":
        return _runs_until(user, GRACE_LEEWAY)
    return user.google_status == "canceled" and _runs_until(user, timedelta())


def is_live(user: User) -> bool:
    """Whether the subscription runs, or Google may still collect for it: one on
    hold or paused gives no access and starts again by itself. Until we hear that
    it ended, no second one is sold."""
    if user.google_status in ("on_hold", "paused"):
        # Their end is in the past, by months after a pause, so it says nothing.
        return _may_have(user.id, is_test=user.google_is_test)
    may_still_collect = user.google_status == "in_grace_period" or (
        user.google_status == "active" and user.google_auto_renew
    )
    return has_access(user) or (may_still_collect and _runs_until(user, RECOVERY_WINDOW))


def will_charge(user: User) -> bool:
    """Whether Google goes on charging unless the customer cancels it there."""
    return is_live(user) and user.google_auto_renew


# --- Asking Google ---


class _AutoRenewingPlan(BaseModel):
    autoRenewEnabled: bool = False


class _OfferDetails(BaseModel):
    basePlanId: str | None = None


class _LineItem(BaseModel):
    productId: str | None = None
    expiryTime: datetime | None = None
    autoRenewingPlan: _AutoRenewingPlan | None = None
    offerDetails: _OfferDetails | None = None
    latestSuccessfulOrderId: str | None = None


class _AccountIdentifiers(BaseModel):
    obfuscatedExternalAccountId: str | None = None


class _OutOfAppPurchase(BaseModel):
    expiredExternalAccountIdentifiers: _AccountIdentifiers | None = None
    expiredPurchaseToken: str | None = None


class _Subscription(BaseModel):
    """The fields we use of a SubscriptionPurchaseV2. Google says not to parse
    strictly, so whatever else is in there is ignored."""

    subscriptionState: str
    lineItems: list[_LineItem] = []
    startTime: datetime | None = None
    linkedPurchaseToken: str | None = None
    acknowledgementState: str | None = None
    externalAccountIdentifiers: _AccountIdentifiers | None = None
    outOfAppPurchaseContext: _OutOfAppPurchase | None = None
    # An empty object. That it is there at all is what counts.
    testPurchase: dict[str, object] | None = None


@lru_cache(maxsize=1)
def _credentials(key_file: str) -> service_account.Credentials:
    # Kept: it holds on to its access token, which is good for an hour.
    credentials: service_account.Credentials = (
        service_account.Credentials.from_service_account_info(  # type: ignore[no-untyped-call]
            json.loads(key_file), scopes=[_SCOPE]
        )
    )
    return credentials


def _call(
    method: Literal["GET", "POST"], path: str, body: dict[str, object] | None = None
) -> requests.Response:
    """One call to the Play Developer API. The purchase token is in the address,
    and requests puts the address into its errors, so none of them goes on."""
    try:
        key = _credentials(settings.google_play_service_account or "")
        with AuthorizedSession(key) as session:  # type: ignore[no-untyped-call]
            response: requests.Response = session.request(  # type: ignore[no-untyped-call]
                method,
                f"{_API}/{quote(settings.google_play_package_name or '', safe='')}/{path}",
                json=(body or {}) if method == "POST" else None,
                timeout=_TIMEOUT_SECONDS,
            )
            return response
    except (OSError, GoogleAuthError) as exc:  # requests' errors are OSErrors
        raise GoogleUnavailable(f"Play Developer API: {type(exc).__name__}") from None
    except ValueError:
        raise GoogleUnavailable("the service account key is not usable") from None


def _read(purchase_token: str) -> GoogleState | None:
    """The subscription as it is now, or None while it is not paid."""
    # ponytail: our own clock on both sides, so it only has to run forward.
    asked_ms = int(time.time() * 1000)
    response = _call("GET", f"purchases/subscriptionsv2/tokens/{quote(purchase_token, safe='')}")
    if response.status_code in (400, 404, 410):
        raise NotFromGoogle(f"HTTP {response.status_code}")
    if response.status_code != 200:
        raise GoogleUnavailable(f"Play Developer API: HTTP {response.status_code}")
    try:
        found = _Subscription.model_validate_json(response.content)
    except ValidationError:
        raise GoogleUnavailable("Google's answer is not readable") from None
    if found.subscriptionState in _UNPAID:
        return None
    status = _STATUS.get(found.subscriptionState)
    if status is None:
        raise GoogleUnavailable(f"unknown state {found.subscriptionState}")

    ours = [i for i in found.lineItems if i.productId == settings.google_play_product_id]
    if not ours:
        # Somebody paid for it, so this is our settings, not their purchase.
        logger.error("google_unknown_product products=%s", [i.productId for i in found.lineItems])
        raise GoogleUnavailable("the product is not in the settings")
    # A plan change at the next renewal lists the coming plan too, without an end.
    ends = [(i.expiryTime, i) for i in ours if i.expiryTime is not None]
    if not ends:
        raise GoogleUnavailable("Google's answer has no end date")
    expires_at, item = max(ends, key=lambda end: end[0])

    before = found.outOfAppPurchaseContext or _OutOfAppPurchase()
    names = [found.externalAccountIdentifiers, before.expiredExternalAccountIdentifiers]
    replaces = (found.linkedPurchaseToken, before.expiredPurchaseToken)
    return GoogleState(
        purchase_token=purchase_token,
        replaces=tuple(token for token in replaces if token),
        account_token=next(
            (t for n in names if n and (t := _uuid(n.obfuscatedExternalAccountId))), None
        ),
        base_plan_id=item.offerDetails.basePlanId if item.offerDetails else None,
        status=status,
        expires_at=expires_at,
        # Any of them: before a change at the next renewal the coming plan renews and
        # the current one does not. While a payment is missing Google may leave the flag
        # out, and still collects: one that was cancelled has a state of its own.
        auto_renew=status in ("in_grace_period", "on_hold", "paused")
        or any(i.autoRenewingPlan is not None and i.autoRenewingPlan.autoRenewEnabled for i in ours),
        is_test=found.testPurchase is not None,
        acknowledged=found.acknowledgementState == "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
        started_at=found.startTime,
        asked_ms=asked_ms,
        orders=tuple({i.latestSuccessfulOrderId for i in ours if i.latestSuccessfulOrderId}),
    )


def _uuid(value: str | None) -> UUID | None:
    # The app sets it, so a changed app can put anything there. That is a purchase
    # without a name on it, not a reason to refuse one that was paid.
    try:
        return UUID(value) if value else None
    except ValueError:
        return None


def _acknowledge(purchase_token: str) -> None:
    product = quote(settings.google_play_product_id or "", safe="")
    token = quote(purchase_token, safe="")
    response = _call("POST", f"purchases/subscriptions/{product}/tokens/{token}:acknowledge")
    if response.ok:
        return
    # The app and the notification come at the same moment, and Google does not say
    # what the second acknowledgement gets. What counts is that there is one.
    now = _read(purchase_token)
    if now is None or not now.acknowledged:
        raise GoogleUnavailable(f"not acknowledged: HTTP {response.status_code}")


def _stop_renewal(purchase_token: str) -> str:
    try:
        found = _read(purchase_token)
    except NotFromGoogle:
        return "not_found"
    if found is None or found.status == "expired" or not found.auto_renew:
        return "already_ending"
    response = _call(
        "POST",
        f"purchases/subscriptionsv2/tokens/{quote(purchase_token, safe='')}:cancel",
        # The customer cannot take this one back in Google Play. The other kind would
        # let them start the payments again for an account that is gone.
        {"cancellationContext": {"cancellationType": "DEVELOPER_REQUESTED_STOP_PAYMENTS"}},
    )
    if response.ok:
        return "renewal_stopped"
    # They may have cancelled it themselves in between. What counts is that it ends.
    now = _read(purchase_token)
    if now is not None and now.auto_renew and now.status != "expired":
        raise GoogleUnavailable(f"not cancelled: HTTP {response.status_code}")
    return "already_ending"


# Not asyncio.to_thread: its pool also checks passwords, so a Google that hangs
# would hold up every login.
_threads: Final = ThreadPoolExecutor(max_workers=2, thread_name_prefix="google-play")


async def _in_thread[T](call: Callable[[str], T], argument: str) -> T:
    # In a copy of the context, as to_thread does: log lines keep the request id.
    context = contextvars.copy_context()
    return await asyncio.get_running_loop().run_in_executor(_threads, context.run, call, argument)


async def stop_renewal(user: User) -> str | None:
    """Have Google stop charging for this account's subscription. What was paid for
    runs to its end, and nothing is refunded. Says how it went, or None when there
    is nothing to stop. ``GoogleUnavailable`` when it may still charge.

    Google is asked what is true, not our copy of it: a notification can be late.
    """
    if user.google_purchase_token is None or not is_live(user):
        return None
    done = await _in_thread(_stop_renewal, user.google_purchase_token)
    if done == "not_found":
        logger.warning("google_stop_not_found user_id=%s", user.id)
    user.google_auto_renew = False  # the admin sees it before the notification comes
    return done


# --- Who sent the notification ---


def _google_request(url: str, method: str = "GET", **options: object) -> object:
    return Request()(url, method=method, timeout=_TIMEOUT_SECONDS, **options)


def _check_sender(bearer: str) -> None:
    try:
        # What it says first, who signed it second: the second check asks Google for
        # its keys every time, so what does not even claim to be ours stops here.
        claims = google_jwt.decode(bearer, verify=False)  # type: ignore[no-untyped-call]
        if (
            claims.get("aud") != settings.google_play_push_audience
            or claims.get("email") != settings.google_play_push_email
            or claims.get("email_verified") is not True
        ):
            raise NotFromGoogle("not addressed to us, or from someone else")
        id_token.verify_oauth2_token(  # type: ignore[no-untyped-call]
            bearer, _google_request, audience=settings.google_play_push_audience
        )
    except TransportError:
        raise GoogleUnavailable("could not get Google's keys") from None
    except (ValueError, GoogleAuthError) as exc:
        raise NotFromGoogle(type(exc).__name__) from None


async def check_sender(authorization: str | None) -> None:
    """Raise unless Pub/Sub sent this for our subscription. Anybody can get a token
    from Google, so its audience and its e-mail have to be the ones we set."""
    scheme, _, bearer = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not bearer or not configured():
        raise NotFromGoogle("no token")
    await _in_thread(_check_sender, bearer)


class Named(NamedTuple):
    purchase_token: str
    #: The charge that was given back, or None when it is about something else.
    voided_order: str | None = None


class _Purchase(BaseModel):
    purchaseToken: str
    productType: int | None = None
    orderId: str | None = None


class _DeveloperNotification(BaseModel):
    packageName: str
    subscriptionNotification: _Purchase | None = None
    voidedPurchaseNotification: _Purchase | None = None


def purchase_named_in(data: str) -> Named | None:
    """The purchase a notification is about, or None when it is about nothing of
    ours: a test, a one-time product, another app. Its type is not read, because
    the answer to every one is to ask Google. Call it after ``check_sender``."""
    try:
        about = _DeveloperNotification.model_validate_json(base64.b64decode(data, validate=True))
    except ValueError:  # a broken base64 and a ValidationError both are one
        # Not refused: it would come back broken for a week.
        logger.error("google_notification_unreadable")
        return None
    if about.packageName != settings.google_play_package_name:
        logger.warning("google_notification_other_app")
        return None
    if about.subscriptionNotification is not None:
        return Named(about.subscriptionNotification.purchaseToken)
    voided = about.voidedPurchaseNotification
    if voided is None or voided.productType != 1:
        return None
    return Named(voided.purchaseToken, voided.orderId)


# --- The ledger ---


class _Money(BaseModel):
    # Google writes the units as a string and leaves out what is zero.
    currencyCode: str | None = None
    units: int = 0
    nanos: int = 0

    @property
    def milliunits(self) -> int:
        return self.units * 1000 + self.nanos // 1_000_000


class _RefundDetails(BaseModel):
    total: _Money = _Money()


class _OrderEvent(BaseModel):
    eventTime: datetime | None = None
    refundDetails: _RefundDetails = _RefundDetails()


class _PartialRefund(BaseModel):
    state: str | None = None
    processTime: datetime | None = None
    refundDetails: _RefundDetails = _RefundDetails()


class _OrderHistory(BaseModel):
    processedEvent: _OrderEvent | None = None
    refundEvent: _OrderEvent | None = None
    partialRefundEvents: list[_PartialRefund] = []


class _BuyerAddress(BaseModel):
    # There can be more of the address. It is not read, so it cannot be kept.
    buyerCountry: str | None = None


class _OrderPlan(BaseModel):
    basePlanId: str | None = None
    offerId: str | None = None
    servicePeriodEndTime: datetime | None = None


class _OrderLine(BaseModel):
    productId: str | None = None
    subscriptionDetails: _OrderPlan | None = None


class _Order(BaseModel):
    purchaseToken: str | None = None
    state: str
    createTime: datetime
    lastEventTime: datetime | None = None
    total: _Money
    tax: _Money | None = None
    developerRevenueInBuyerCurrency: _Money | None = None
    lineItems: list[_OrderLine] = []
    buyerAddress: _BuyerAddress = _BuyerAddress()
    orderHistory: _OrderHistory = _OrderHistory()


def _read_order(order_id: str) -> GoogleOrder:
    asked_ms = int(time.time() * 1000)
    response = _call("GET", f"orders/{quote(order_id, safe='')}")
    # Also when Google does not know it: it named the order itself, so it may only
    # be too early.
    if response.status_code != 200:
        raise GoogleUnavailable(f"order: HTTP {response.status_code}")
    try:
        order = _Order.model_validate_json(response.content)
    except ValidationError:
        raise GoogleUnavailable("Google's order is not readable") from None
    history = order.orderHistory
    refunds = [
        (r.refundDetails.total.milliunits, r.processTime)
        for r in history.partialRefundEvents
        if r.state == "PROCESSED_SUCCESSFULLY"
    ]
    if history.refundEvent is not None:
        # The whole order, whatever was given back before.
        amount = history.refundEvent.refundDetails.total.milliunits or order.total.milliunits
        refunds = [(amount, history.refundEvent.eventTime)]
    item = next((i for i in order.lineItems if i.subscriptionDetails), _OrderLine())
    plan = item.subscriptionDetails or _OrderPlan()
    revenue = order.developerRevenueInBuyerCurrency
    answer: dict[str, object] = json.loads(response.content)
    answer["buyerAddress"] = order.buyerAddress.model_dump()
    return GoogleOrder(
        order_id=order_id,
        purchase_token=order.purchaseToken,
        product_id=item.productId,
        base_plan_id=plan.basePlanId,
        offer_id=plan.offerId,
        paid_until=plan.servicePeriodEndTime,
        charged_at=(history.processedEvent and history.processedEvent.eventTime) or order.createTime,
        total_milliunits=order.total.milliunits,
        tax_milliunits=order.tax.milliunits if order.tax else None,
        revenue_milliunits=revenue.milliunits if revenue else None,
        currency=order.total.currencyCode,
        country=order.buyerAddress.buyerCountry,
        state=order.state,
        last_event_at=order.lastEventTime,
        refunded_milliunits=sum(amount for amount, _ in refunds),
        refunded_at=max((at for _, at in refunds if at is not None), default=None),
        asked_ms=asked_ms,
        answer=json.dumps(answer, ensure_ascii=False),
    )


async def settle_orders(session: AsyncSession) -> None:
    """Write onto each charge who sold it and who pays its VAT, by the rule for its
    country and day. Changes nothing where that is there already. Does not commit."""
    day = func.date(func.timezone("Europe/Prague", col(GoogleOrder.charged_at)))
    in_force = (
        select(func.max(col(GoogleCountryRule.valid_from)))
        .where(
            col(GoogleCountryRule.country) == col(GoogleOrder.country),
            col(GoogleCountryRule.valid_from) <= day,
        )
        .correlate(GoogleOrder)
        .scalar_subquery()
    )
    await session.execute(
        update(GoogleOrder)
        .where(
            col(GoogleCountryRule.country) == col(GoogleOrder.country),
            col(GoogleCountryRule.valid_from) == in_force,
            or_(
                col(GoogleOrder.seller).is_distinct_from(col(GoogleCountryRule.seller)),
                col(GoogleOrder.vat_payer).is_distinct_from(col(GoogleCountryRule.vat_payer)),
            ),
        )
        .values(seller=GoogleCountryRule.seller, vat_payer=GoogleCountryRule.vat_payer)
        .execution_options(synchronize_session=False)
    )


async def record_orders(
    session: AsyncSession, state: GoogleState | None, account: User | None, voided: str | None
) -> None:
    """Keep the charges a notification was about, for the account that has the
    subscription, and commit. One we have is not asked about again, unless it is
    ``voided``. ``GoogleUnavailable`` when Google has to be asked later.
    """
    named = set(state.orders) if state is not None else set()
    known = (
        await session.execute(select(GoogleOrder.order_id).where(col(GoogleOrder.order_id).in_(named)))
    ).scalars().all()
    await session.commit()  # gives the connection back while Google answers
    is_test = state is not None and state.is_test
    for order_id in sorted(named.difference(known) | ({voided} if voided else set())):
        try:
            order = await _in_thread(_read_order, order_id)
        except GoogleUnavailable as exc:
            if not is_test:
                raise
            # Google does not say whether it keeps an order for a free test.
            logger.warning("google_test_order_not_recorded reason=%s", exc)
            continue
        new = insert(GoogleOrder).values(
            **order.model_dump(exclude={"id", "user_id", "is_test", "account_token"}),
            user_id=account.id if account is not None else None,
            is_test=is_test,
            account_token=state.account_token if state is not None else None,
        )
        await session.execute(
            new.on_conflict_do_update(
                index_elements=[col(GoogleOrder.order_id)],
                set_={
                    "state": new.excluded.state,
                    "refunded_milliunits": new.excluded.refunded_milliunits,
                    "refunded_at": new.excluded.refunded_at,
                    "revenue_milliunits": new.excluded.revenue_milliunits,
                    "last_event_at": new.excluded.last_event_at,
                    "asked_ms": new.excluded.asked_ms,
                    "answer": new.excluded.answer,
                    # A charge stays with the account that had it.
                    "user_id": func.coalesce(col(GoogleOrder.user_id), new.excluded.user_id),
                },
                where=col(GoogleOrder.asked_ms) <= new.excluded.asked_ms,
            )
        )
        await settle_orders(session)
        seller = (
            await session.execute(
                select(GoogleOrder.seller).where(col(GoogleOrder.order_id) == order_id)
            )
        ).scalar_one()
        await session.commit()
        if seller is None and not is_test and order.total_milliunits > 0:
            logger.error("google_charge_without_rule country=%s", order.country)
            alert_owner(
                "google-sale-no-rule",
                f"Country: {order.country}. Google Play charged somebody there and no rule says "
                "who sells and who pays the VAT. Switch the country off in the Play Console, "
                "then settle its tax.",
            )


# --- Writing it onto an account ---


async def sync(
    session: AsyncSession, purchase_token: str, *, for_user: int | None = None, move: bool = False
) -> Synced | None:
    """Ask Google about a purchase, mirror the answer onto its account, commit, and
    then acknowledge it. None while it is not paid.

    Do not come with a transaction open: Google can take its time.
    """
    synced = await _sync(session, purchase_token, for_user=for_user, move=move)
    if synced is None:
        return None
    state, account = synced
    if account is None or state.status == "expired":
        return synced
    held = account.google_purchase_token
    if held is None or held == purchase_token:
        return synced
    # The account keeps another subscription that runs, by what we know. It may be
    # one this came from, two plan changes back, and the notification that it ended
    # is still on its way. So ask about that one before refusing this one.
    with contextlib.suppress(NotFromGoogle):
        await _sync(session, held)
    if not is_live(account):
        return await _sync(session, purchase_token, for_user=for_user, move=move)
    logger.error(
        "google_two_subscriptions user_id=%s had_status=%s other_status=%s kept=had",
        account.id, account.google_status, state.status,
    )
    return synced


async def _sync(
    session: AsyncSession, purchase_token: str, *, for_user: int | None = None, move: bool = False
) -> Synced | None:
    """``sync`` for this one purchase, whatever else the account has."""
    for _ in range(3):
        state = await _in_thread(_read, purchase_token)
        if state is None:
            return None
        if for_user is not None and not _may_have(for_user, is_test=state.is_test):
            raise NotFromGoogle("a test purchase")
        try:
            account = await _apply(session, state, for_user=for_user, move=move)
        except _Superseded:
            await session.commit()  # nothing written, gives the locks back
            continue
        await session.commit()
        if (
            account is not None
            and account.google_purchase_token == purchase_token
            and not state.acknowledged
            and state.status != "expired"
        ):
            await _in_thread(_acknowledge, purchase_token)
        return Synced(state, account)
    raise GoogleUnavailable("newer answers kept coming in")


def _unlink(user: User) -> None:
    user.google_purchase_token = None
    user.google_base_plan_id = None
    user.google_is_test = False
    user.google_status = None
    user.google_expires_at = None
    user.google_auto_renew = False
    user.google_asked_ms = None


async def _apply(
    session: AsyncSession, state: GoogleState, *, for_user: int | None, move: bool
) -> User | None:
    """Put ``state`` on the one account it entitles and return that account.

    Whose it is goes by the same order as for Apple (``apple_service.apply_state``):
    the signed-in person who asked to ``move`` it, the account it is live on, the
    account that bought it, the account it was on, whoever is signed in. When it
    moves, the buyer's token goes with it, because Google goes on naming the buyer.
    A new purchase that took over from an older one is the buyer's: two people can
    use one phone, and Google counts by the phone's Google account.

    An account with a running subscription keeps it when a second one turns up. The
    second is not acknowledged, so Google gives the money back.
    """
    tokens = (state.purchase_token, *state.replaces)
    # Two posts of one new purchase from two accounts lock different rows, so first
    # take a lock named after the subscription. Sorted: a plan change has two.
    for token in sorted(set(tokens)):
        await session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:subscription, 0))"),
            {"subscription": f"google:{token}"},
        )
    rows = (
        await session.execute(
            select(User)
            .where(
                or_(
                    col(User.google_purchase_token).in_(tokens),
                    col(User.google_account_token) == state.account_token,
                    col(User.id) == for_user,
                )
            )
            .order_by(col(User.id))
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalars().all()
    linked = next(
        (u for token in tokens for u in rows if u.google_purchase_token == token), None
    )
    if linked is not None and state.asked_ms < (linked.google_asked_ms or 0):
        raise _Superseded

    may_have_it = [u for u in rows if _may_have(u.id, is_test=state.is_test)]
    buyer = next((u for u in may_have_it if u.google_account_token == state.account_token), None)
    asking = next((u for u in may_have_it if u.id == for_user), None)
    # One that is over gives nothing, and moving it would take the buyer's token, and
    # with it whatever they buy next.
    move = move and state.status != "expired"
    if move and asking is not None:
        account: User | None = asking
    elif (
        linked is not None
        and linked in may_have_it
        and linked.google_purchase_token == state.purchase_token
        and is_live(linked)
    ):
        account = linked
    else:
        before = next((u for u in may_have_it if u is linked), None)
        account = buyer or before or asking
    if account is None:
        return None

    if account is not linked and is_live(account):
        if has_access(account) or state.status not in ("active", "canceled", "in_grace_period"):
            return account
        logger.error(
            "google_two_subscriptions user_id=%s had_status=%s other_status=%s kept=other",
            account.id, account.google_status, state.status,
        )

    if linked is not None and linked is not account:
        logger.warning(
            "google_moved from_user_id=%s to_user_id=%s asked=%s", linked.id, account.id, move
        )
        _unlink(linked)
        await session.flush()  # before the UNIQUE token lands on the other row
    if move and asking is not None and buyer is not None and buyer is not asking:
        token_of_buyer = buyer.google_account_token
        buyer.google_account_token = uuid4()
        await session.flush()  # UNIQUE as well
        asking.google_account_token = token_of_buyer

    account.google_purchase_token = state.purchase_token
    account.google_base_plan_id = state.base_plan_id
    account.google_is_test = state.is_test
    account.google_status = state.status
    account.google_expires_at = state.expires_at
    account.google_auto_renew = state.auto_renew
    account.google_asked_ms = state.asked_ms
    await session.flush()
    logger.info(
        "google_sync user_id=%s test=%s status=%s expires=%s renews=%s",
        account.id, state.is_test, state.status, state.expires_at.isoformat(), state.auto_renew,
    )
    return account
