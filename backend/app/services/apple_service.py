"""Apple In-App Purchase: the second source of entitlement, next to Stripe.

A subscription bought in the iPhone app is sold, charged, renewed, refunded and
cancelled by Apple. This server only mirrors its state onto the account it
belongs to (``User.apple_*``), so that ``stripe_service.is_entitled`` stays a
local read. Nothing here sells, charges or cancels, and nothing goes into our
``SaleRecord`` ledger: Apple is the seller (docs/mobile-apps.md). Each charge we
hear about is kept in ``AppleTransaction``, see ``record_transactions``.

Two things bring the state in, both through ``_state`` and ``apply_state``: the
signed-in app posting a transaction, and Apple's notifications. Both carry data
Apple signed. Apple's own library checks the signature, the certificate chain up
to Apple's root, the bundle id and the environment.

The library is synchronous and does network I/O (revocation checks, the API), so
it runs in threads of its own, see ``_in_thread``.
"""

import asyncio
import contextvars
import logging
import ssl
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Final, Literal, NamedTuple
from uuid import UUID, uuid4

import requests  # what the library calls Apple with
from appstoreserverlibrary.api_client import APIException, AppStoreServerAPIClient
from appstoreserverlibrary.models.AutoRenewStatus import AutoRenewStatus
from appstoreserverlibrary.models.Environment import Environment
from appstoreserverlibrary.models.JWSTransactionDecodedPayload import (
    JWSTransactionDecodedPayload,
)
from appstoreserverlibrary.models.NotificationTypeV2 import NotificationTypeV2
from appstoreserverlibrary.models.Status import Status
from appstoreserverlibrary.models.StatusResponse import StatusResponse
from appstoreserverlibrary.models.Type import Type
from appstoreserverlibrary.signed_data_verifier import (
    SignedDataVerifier,
    VerificationException,
    VerificationStatus,
)
from sqlalchemy import or_, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.models.db_models import AppleTransaction, User

logger = logging.getLogger(__name__)

# Apple Root CA - G3, the only root the App Store signs with. Public, from
# https://www.apple.com/certificateauthority/ ; its SHA-256 fingerprint, pinned in
# tests/test_apple.py, is the one Apple lists at support.apple.com/121672.
APPLE_ROOT_CA: Final = ssl.PEM_cert_to_DER_cert("""\
-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----
""")

# A renewal is charged up to a day before the period ends, but its notification
# can be late (Apple retries after 1 and then 12 more hours). Until then a
# subscription set to renew keeps its access this long past the end we know.
RENEWAL_LEEWAY: Final = timedelta(days=1)
# How long Apple keeps retrying a failed renewal before it gives up.
BILLING_RETRY_WINDOW: Final = timedelta(days=60)

# These name the transaction a refund is about, which can be an older period than
# the one running now. Their payload is no answer to "does it give access".
_ABOUT_ANY_PERIOD: Final = frozenset({
    NotificationTypeV2.CONSUMPTION_REQUEST,
    NotificationTypeV2.REFUND,
    NotificationTypeV2.REFUND_DECLINED,
    NotificationTypeV2.REFUND_REVERSED,
})

ApplePlan = Literal["monthly", "annual"]
AppleEnvironment = Literal["Production", "Sandbox"]


class NotFromApple(Exception):
    """Not something Apple signed for this app and this environment."""


class AppleUnavailable(Exception):
    """Not settled now; the same request may work later."""


class AppleState(NamedTuple):
    """What Apple says about one subscription, as of ``signed_ms``."""

    original_transaction_id: str
    account_token: UUID | None
    product_id: str
    status: Status
    expires_at: datetime
    auto_renew: bool
    environment: AppleEnvironment
    signed_ms: int
    charged_at: datetime | None = None
    #: Every charge read on the way here, for record_transactions.
    transactions: tuple[AppleTransaction, ...] = ()


# --- Configuration and the local reads ---


def configured() -> bool:
    """Whether the Apple endpoints exist on this server."""
    return all((
        settings.apple_bundle_id,
        settings.apple_app_id,
        settings.apple_product_id_monthly,
        settings.apple_issuer_id,
        settings.apple_key_id,
        settings.apple_private_key,
    ))


def plan_of(product_id: str | None) -> ApplePlan | None:
    if product_id is None:
        return None
    if product_id == settings.apple_product_id_annual:
        return "annual"
    return "monthly" if product_id == settings.apple_product_id_monthly else None


def environments() -> tuple[AppleEnvironment, ...]:
    """The App Stores whose purchases count here now: the server's own, and the
    sandbox while ``apple_accept_sandbox`` is on. Sandbox purchases are free, so
    every read and every write goes by this, not by what is stored."""
    if settings.apple_accept_sandbox and settings.apple_environment != "Sandbox":
        return (settings.apple_environment, "Sandbox")
    return (settings.apple_environment,)


def _runs_until(user: User, extra: timedelta) -> bool:
    return (
        user.apple_environment in environments()
        and user.apple_expires_at is not None
        and datetime.now(UTC) < user.apple_expires_at + extra
    )


def has_access(user: User) -> bool:
    """Whether an Apple subscription gives this account access now.

    Active and grace period do, as Apple asks. Billing retry, expired and
    revoked (refunded) do not. Cancelled means it will not renew: access runs to
    the end of the paid period.
    """
    if user.apple_status == "active":
        return _runs_until(user, RENEWAL_LEEWAY if user.apple_auto_renew else timedelta())
    return user.apple_status == "billing_grace_period" and _runs_until(user, timedelta())


def is_live(user: User) -> bool:
    """Whether the subscription runs, or Apple may still collect for it: one in
    billing retry gives no access and starts again once the payment goes through.

    The same goes for a grace period or a renewal that is past its date without a
    word from Apple: until we hear that it ended, no second one is sold. If we
    never do, that holds for as long as Apple can still collect. Not for a sandbox
    one on a production server: nothing is collected there, each message is sent
    once, and a lost one must not keep a reviewer from buying again.
    """
    may_still_collect = user.apple_environment == settings.apple_environment and (
        user.apple_status in ("billing_retry", "billing_grace_period")
        or (user.apple_status == "active" and user.apple_auto_renew)
    )
    return has_access(user) or (may_still_collect and _runs_until(user, BILLING_RETRY_WINDOW))


def will_charge(user: User) -> bool:
    """Whether Apple goes on charging unless the customer cancels it there."""
    return is_live(user) and user.apple_auto_renew


# --- Reading what Apple signed ---


@lru_cache(maxsize=4)
def _verifier(
    root: bytes, bundle_id: str, app_id: int, environment: AppleEnvironment, *, online: bool
) -> SignedDataVerifier:
    # One object of each kind for the process: an online one asks Apple whether a
    # certificate was revoked, and remembers the answer for 15 minutes.
    return SignedDataVerifier(
        [root],
        enable_online_checks=online,
        environment=Environment(environment),
        bundle_id=bundle_id,
        app_apple_id=app_id,
    )


def _verified[T](
    decode: Callable[[SignedDataVerifier, str], T],
    signed: str,
    environment: AppleEnvironment,
    *,
    online: bool = False,
) -> T:
    """What Apple signed in this environment, or an exception.

    Offline, the certificates are checked as of the day of the signature, so a
    purchase outlives the certificate that signed it. ``online`` checks them as of
    now as well, and asks Apple whether they were revoked. That comes second: the
    library asks and remembers before it looks at the signature, so a stranger
    could make it call Apple, and fill its memory, with any junk.
    """
    if settings.apple_bundle_id is None or settings.apple_app_id is None:
        raise AppleUnavailable("Apple is not configured")
    ours = (APPLE_ROOT_CA, settings.apple_bundle_id, settings.apple_app_id, environment)
    try:
        payload = decode(_verifier(*ours, online=False), signed)
        return decode(_verifier(*ours, online=True), signed) if online else payload
    except VerificationException as exc:
        if exc.status == VerificationStatus.RETRYABLE_VERIFICATION_FAILURE:
            raise AppleUnavailable("could not check Apple's certificates") from exc
        raise NotFromApple(exc.status.name) from exc
    except Exception as exc:
        # The signature held, or the library would have said so above: Apple
        # sent something this version of the library cannot read.
        raise AppleUnavailable("signed by Apple, but not readable") from exc


def _utc(epoch_ms: int) -> datetime:
    return datetime.fromtimestamp(epoch_ms / 1000, UTC)


def _ledger_row(
    transaction: JWSTransactionDecodedPayload, signed: str, environment: AppleEnvironment
) -> tuple[AppleTransaction, ...]:
    """The charge as we keep it, or nothing: a purchase must not fail on its record."""
    if (
        transaction.transactionId is None
        or transaction.originalTransactionId is None
        or transaction.productId is None
        or transaction.purchaseDate is None
        or transaction.signedDate is None
    ):
        logger.error("apple_transaction_not_recorded id=%s", transaction.transactionId)
        return ()
    return (
        AppleTransaction(
            environment=environment,
            transaction_id=transaction.transactionId,
            original_transaction_id=transaction.originalTransactionId,
            product_id=transaction.productId,
            purchased_at=_utc(transaction.purchaseDate),
            price_milliunits=transaction.price,
            currency=transaction.currency,
            storefront=transaction.storefront,
            revoked_at=_utc(transaction.revocationDate) if transaction.revocationDate else None,
            signed_ms=transaction.signedDate,
            signed_payload=signed,
        ),
    )


def _state(
    environment: AppleEnvironment,
    status: Status | None,
    signed_transaction: str | None,
    signed_renewal: str | None,
    signed_ms: int | None,
) -> AppleState:
    """The state out of the three values the API and a notification both carry."""
    if status is None or signed_transaction is None:
        raise AppleUnavailable("Apple's answer has no status or transaction")
    transaction = _verified(
        SignedDataVerifier.verify_and_decode_signed_transaction, signed_transaction, environment
    )
    renewal = (
        _verified(SignedDataVerifier.verify_and_decode_renewal_info, signed_renewal, environment)
        if signed_renewal
        else None
    )
    expires_ms = transaction.expiresDate
    if status is Status.BILLING_GRACE_PERIOD and renewal is not None:
        expires_ms = renewal.gracePeriodExpiresDate or expires_ms
    if transaction.originalTransactionId is None or expires_ms is None or signed_ms is None:
        raise AppleUnavailable("Apple's answer has no id or dates")
    if plan_of(transaction.productId) is None or transaction.productId is None:
        # Somebody paid for it, so this is our settings, not their purchase.
        logger.error("apple_unknown_product product=%s", transaction.productId)
        raise AppleUnavailable(f"product {transaction.productId} is not in the settings")
    try:
        token = UUID(transaction.appAccountToken) if transaction.appAccountToken else None
    except ValueError as exc:
        raise AppleUnavailable("the account token is not a UUID") from exc
    return AppleState(
        original_transaction_id=transaction.originalTransactionId,
        account_token=token,
        product_id=transaction.productId,
        status=status,
        expires_at=_utc(expires_ms),
        auto_renew=renewal is not None and renewal.autoRenewStatus is AutoRenewStatus.ON,
        environment=environment,
        signed_ms=signed_ms,
        charged_at=_utc(transaction.purchaseDate) if transaction.purchaseDate else None,
        transactions=_ledger_row(transaction, signed_transaction, environment),
    )


def _ask_apple(original_transaction_id: str, environment: AppleEnvironment) -> StatusResponse:
    """Get All Subscription Statuses. Asked again once, and only when the line or
    Apple's server broke. Not after the 30 seconds the library gives it, nor after
    an answer that will be the same (401, 404) or asks us to slow down (429)."""
    for last_try in (False, True):
        try:
            return AppStoreServerAPIClient(
                (settings.apple_private_key or "").replace("\\n", "\n").encode(),
                settings.apple_key_id or "",
                settings.apple_issuer_id or "",
                settings.apple_bundle_id or "",
                Environment(environment),
            ).get_all_subscription_statuses(original_transaction_id)
        except (OSError, APIException) as exc:  # requests' errors are OSErrors
            if isinstance(exc, APIException):
                broke = exc.http_status_code >= 500
                why = f"HTTP {exc.http_status_code}, code {exc.raw_api_error}"
            else:
                broke = isinstance(exc, requests.ConnectionError) and not isinstance(
                    exc, requests.Timeout
                )
                why = type(exc).__name__
            if last_try or not broke:
                raise AppleUnavailable(f"App Store Server API failed, {why}") from exc
        except Exception as exc:
            raise AppleUnavailable("App Store Server API: unusable key or answer") from exc
    raise AssertionError("unreachable")


def _current_state(original_transaction_id: str, environment: AppleEnvironment) -> AppleState:
    # The answer is as of now. The transaction in it may have been signed long ago,
    # before a notification that is already here.
    # ponytail: our clock against Apple's. If ours runs ahead, a notification signed
    # within that difference is ignored, and the next one puts it right.
    asked_ms = int(time.time() * 1000)
    for group in _ask_apple(original_transaction_id, environment).data or []:
        for item in group.lastTransactions or []:
            if item.originalTransactionId == original_transaction_id:
                return _state(
                    environment,
                    item.status,
                    item.signedTransactionInfo,
                    item.signedRenewalInfo,
                    asked_ms,
                )
    raise AppleUnavailable("Apple does not list this subscription")


def _read_purchase(signed_transaction: str, environment: AppleEnvironment) -> AppleState:
    transaction = _verified(
        SignedDataVerifier.verify_and_decode_signed_transaction, signed_transaction, environment
    )
    if (
        transaction.type is not Type.AUTO_RENEWABLE_SUBSCRIPTION
        or transaction.originalTransactionId is None
    ):
        raise NotFromApple(f"not a subscription: {transaction.rawType}")
    current = _current_state(transaction.originalTransactionId, environment)
    posted = _ledger_row(transaction, signed_transaction, environment)
    return current._replace(transactions=posted + current.transactions)


# Not asyncio.to_thread: its pool also checks passwords, so an Apple that hangs
# would hold up every login.
_threads: Final = ThreadPoolExecutor(max_workers=2, thread_name_prefix="apple")


async def _in_thread[T](read: Callable[[], T]) -> T:
    # In a copy of the context, as to_thread does: log lines keep the request id.
    context = contextvars.copy_context()
    return await asyncio.get_running_loop().run_in_executor(_threads, context.run, read)


def _where_it_counts[T](read: Callable[[str, AppleEnvironment], T], signed: str) -> T:
    """Read it as one of the server's own App Store, or else as a sandbox one if
    those count here."""
    own, *others = environments()
    try:
        return read(signed, own)
    except NotFromApple:
        if not others:
            raise
        return read(signed, others[0])


async def read_purchase(signed_transaction: str) -> AppleState:
    """The current state of the subscription behind a transaction the app sent, if
    it was bought where it counts here (``environments``).

    The transaction only proves which subscription it is. It was signed at some
    point in the past and says nothing about a later refund, so Apple is asked.
    """
    return await _in_thread(lambda: _where_it_counts(_read_purchase, signed_transaction))


def _notified(signed_payload: str, environment: AppleEnvironment) -> AppleState | None:
    payload = _verified(
        SignedDataVerifier.verify_and_decode_notification, signed_payload, environment, online=True
    )
    data = payload.data
    if data is None or data.rawStatus is None:
        return None  # a test, a summary, or nothing about a subscription
    state = _state(
        environment,
        data.status,
        data.signedTransactionInfo,
        data.signedRenewalInfo,
        payload.signedDate,
    )
    if payload.notificationType in _ABOUT_ANY_PERIOD:
        current = _current_state(state.original_transaction_id, environment)
        # The refund is on the transaction the notification names, not on this one.
        return current._replace(transactions=state.transactions + current.transactions)
    return state


async def read_notification(signed_payload: str) -> AppleState | None:
    """The subscription state an App Store Server Notification (V2) brings, or
    None when it is not about one."""
    return await _in_thread(lambda: _where_it_counts(_notified, signed_payload))


# --- The ledger ---


async def record_transactions(
    session: AsyncSession, state: AppleState, account: User | None
) -> None:
    """Keep every charge ``state`` was read from, for the account it went to.

    Call it after ``apply_state``, whose lock on the subscription keeps two of
    these apart. A payload signed later replaces an earlier one, which is how a
    refund, or its reversal, gets onto the row. The caller commits.
    """
    for row in state.transactions:
        new = insert(AppleTransaction).values(**row.model_dump(exclude={"id", "user_id"}))
        await session.execute(
            new.on_conflict_do_update(
                constraint="uq_appletransaction_env_id",
                set_={
                    "revoked_at": new.excluded.revoked_at,
                    "signed_ms": new.excluded.signed_ms,
                    "signed_payload": new.excluded.signed_payload,
                },
                where=col(AppleTransaction.signed_ms) < new.excluded.signed_ms,
            )
        )
    if account is not None:
        # Not in the insert: a renewal can be known before its account is, and a
        # charge stays with the account that had it when the subscription moves.
        await session.execute(
            update(AppleTransaction)
            .where(
                col(AppleTransaction.environment) == state.environment,
                col(AppleTransaction.transaction_id).in_(
                    [row.transaction_id for row in state.transactions]
                ),
                col(AppleTransaction.user_id).is_(None),
            )
            .values(user_id=account.id)
        )


# --- Writing it onto an account ---


def _unlink(user: User) -> None:
    user.apple_original_transaction_id = None
    user.apple_product_id = None
    user.apple_environment = None
    user.apple_status = None
    user.apple_expires_at = None
    user.apple_auto_renew = False
    user.apple_signed_ms = None


async def apply_state(
    session: AsyncSession, state: AppleState, *, for_user: int | None = None, move: bool = False
) -> User | None:
    """Mirror ``state`` onto the one account it entitles and return that account,
    which need not be ``for_user``. None when no account has it. The caller commits.

    Whose it is, in this order:

    1. ``for_user``, the signed-in person, if they asked to ``move`` it here;
    2. the account it is on, while it is live there;
    3. the account that bought it (``appAccountToken``);
    4. the account it was on before it ended;
    5. ``for_user``.

    Moving takes it off the other account at once: one subscription, one account at
    a time. Apple goes on naming the buyer for as long as the subscription lives,
    so the buyer's token moves with it, and the buyer gets a new one. A subscription
    that ended and was bought again from another account goes to that one.

    A state from an App Store that does not count here (``environments``) goes to
    nobody, whoever asks and whatever token it carries.

    An account with a running subscription keeps it when a second one turns up. One
    that only might still be collected gives way to one that gives access. Between a
    real one and a sandbox one, the real one stays or takes over.

    ponytail: an account is the unit of the monthly AI budget, so a subscription
    moved around has a budget on each account. Nothing brakes that, the route's
    rate limit counts every receiving account by itself. The ``apple_moved`` line
    in the log is how we would notice; count the moves per month if anyone does it.
    """
    # Two posts of the same new purchase from two accounts lock different rows,
    # so first take a lock named after the subscription.
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:subscription, 0))"),
        {"subscription": f"apple:{state.original_transaction_id}"},
    )
    rows = (
        await session.execute(
            select(User)
            .where(
                or_(
                    col(User.apple_original_transaction_id) == state.original_transaction_id,
                    col(User.apple_app_account_token) == state.account_token,
                    col(User.id) == for_user,
                )
            )
            .order_by(col(User.id))
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalars().all()
    linked = next(
        (u for u in rows if u.apple_original_transaction_id == state.original_transaction_id), None
    )
    if linked is not None and linked.apple_environment != state.environment:
        # Not known to happen. Better stuck than a paid one lost to a sandbox one.
        raise AppleUnavailable("the other environment has a subscription of the same id")
    if state.environment not in environments():
        return None
    real = state.environment == settings.apple_environment
    buyer = next(
        (u for u in rows if u.apple_app_account_token == state.account_token), None
    )
    asking = next((u for u in rows if u.id == for_user), None)
    if move and asking is not None:
        account: User | None = asking
    elif linked is not None and is_live(linked):
        account = linked
    else:
        account = buyer or linked or asking
    if account is None:
        return None

    if linked is not None and state.signed_ms < (linked.apple_signed_ms or 0):
        if account is linked:
            return account  # late or repeated: newer state is already here
        raise AppleUnavailable("newer state arrived meanwhile, read it again")

    if account is not linked and is_live(account):
        # Two Apple IDs. Only the customer can cancel either.
        runs = state.status in (Status.ACTIVE, Status.BILLING_GRACE_PERIOD)
        if account.apple_environment == state.environment:
            keep = has_access(account) or not runs
        else:
            keep = not (real and runs)
        logger.error(
            "apple_two_subscriptions user_id=%s had=%s other=%s other_status=%s kept=%s",
            account.id, account.apple_original_transaction_id,
            state.original_transaction_id, state.status.name, "had" if keep else "other",
        )
        if keep:
            return account

    if linked is not None and linked is not account:
        logger.warning(
            "apple_moved subscription=%s from_user_id=%s to_user_id=%s asked=%s",
            state.original_transaction_id, linked.id, account.id, move,
        )
        _unlink(linked)
        await session.flush()  # before the UNIQUE id lands on the other row
    # Not with a sandbox one: the buyer may have a real one that carries the token.
    if real and move and asking is not None and buyer is not None and buyer is not asking:
        token = buyer.apple_app_account_token
        buyer.apple_app_account_token = uuid4()
        await session.flush()  # UNIQUE as well
        asking.apple_app_account_token = token

    account.apple_original_transaction_id = state.original_transaction_id
    account.apple_product_id = state.product_id
    account.apple_environment = state.environment
    account.apple_status = state.status.name.lower()
    account.apple_expires_at = state.expires_at
    account.apple_auto_renew = state.auto_renew
    account.apple_signed_ms = state.signed_ms
    await session.flush()
    logger.info(
        "apple_sync user_id=%s subscription=%s environment=%s status=%s expires=%s renews=%s",
        account.id, state.original_transaction_id, state.environment, account.apple_status,
        state.expires_at.isoformat(), state.auto_renew,
    )
    return account
