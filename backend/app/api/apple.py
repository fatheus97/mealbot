"""Apple In-App Purchase: what the iPhone app and Apple post to this server.

Two ways to the same mirrored state (``apple_service``). The app posts the
transaction StoreKit gave it, so access is there the moment the purchase is done;
Apple's notifications bring everything after that: renewals, failed payments,
cancellations, refunds. Without Apple in the settings both routes answer 404.
"""

import logging
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.errors import LocalizedHTTPException
from app.core.rate_limit import limiter, user_id_key_func
from app.db import get_session
from app.models.billing_schemas import AppleNotification, AppleTransactionRequest, WebhookAck
from app.models.db_models import User
from app.services import apple_service, stripe_service

logger = logging.getLogger(__name__)


def _require_apple() -> None:
    if not apple_service.configured():
        raise HTTPException(status_code=404, detail="Not Found")


router = APIRouter(
    prefix="/billing/apple", tags=["billing"], dependencies=[Depends(_require_apple)]
)


@router.post("/transaction", status_code=204)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def post_transaction(
    request: Request,
    body: AppleTransactionRequest,
    # Not gated on a confirmed address, unlike Checkout: the money is already
    # taken. The app is not given a purchase token before the address is confirmed.
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Put a purchase or a restore on the signed-in account.

    204: it is there, read the profile and finish the StoreKit transaction.
    409: it belongs to another account of ours. After the person has confirmed
    that the other account loses access, post it again with ``move``. Or this
    account already has another App Store subscription, and ``move`` changes
    nothing. The message says which.
    400: Apple did not sign this for us; posting it again will not help.
    502: not settled now; keep the transaction unfinished and post it again.
    """
    if current_user.is_demo:
        raise LocalizedHTTPException(403, "billing_demo_cannot_subscribe")
    user_id = current_user.id
    environment = apple_service.environment_for(current_user)
    had_access = stripe_service.is_entitled(current_user)
    # Gives the database connection back while Apple answers.
    await session.commit()
    try:
        state = await apple_service.read_purchase(body.signed_transaction, environment)
        account = await apple_service.apply_state(
            session, state, for_user=user_id, move=body.move
        )
        await apple_service.record_transactions(session, state, account)
    except apple_service.NotFromApple as exc:
        logger.warning("apple_transaction_refused user_id=%s reason=%s", user_id, exc)
        raise LocalizedHTTPException(400, "apple_purchase_invalid") from None
    except apple_service.AppleUnavailable:
        logger.exception("apple_transaction_not_settled user_id=%s", user_id)
        raise LocalizedHTTPException(502, "apple_unreachable") from None
    await session.commit()
    if account is None or account.id != user_id:
        # Committed all the same: the account that has it now has the latest state.
        logger.info(
            "apple_transaction_of_other_account user_id=%s subscription=%s",
            user_id, state.original_transaction_id,
        )
        raise LocalizedHTTPException(409, "apple_used_elsewhere")
    if account.apple_original_transaction_id != state.original_transaction_id:
        raise LocalizedHTTPException(409, "apple_second_subscription")
    if state.charged_at and datetime.now(UTC) - state.charged_at < timedelta(days=1):
        # A Stripe page opened before the purchase stays payable for a day. Not
        # "if it was not live before": Apple's notification can be here first.
        await stripe_service.expire_open_checkouts(account)
    stripe_service.report_double_subscription(account)
    if not had_access:
        # However old the charge: one moved here from another account is new to the
        # household. The app posts at every launch, so not each time.
        await stripe_service.close_unneeded_checkouts(session, account)
    return Response(status_code=204)


@router.post("/notifications", response_model=WebhookAck)
async def apple_notifications(
    body: AppleNotification, session: AsyncSession = Depends(get_session)
) -> WebhookAck:
    """App Store Server Notifications, version 2.

    Public, and CSRF exempt in app.core.csrf: the payload proves itself. Late and
    repeated ones are harmless, because state signed earlier than what is stored
    is ignored. Anything but a 2xx makes Apple post it again after 1, 12, 24, 48
    and 72 hours, so a 503 here loses nothing. Those retries happen in production
    only; a sandbox notification comes once.
    """
    try:
        state = await apple_service.read_notification(body.signedPayload)
        account = None
        if state is not None:
            account = await apple_service.apply_state(session, state)
            await apple_service.record_transactions(session, state, account)
    except apple_service.NotFromApple as exc:
        logger.warning("apple_notification_refused reason=%s", exc)
        raise HTTPException(status_code=400, detail="Invalid notification.") from None
    except apple_service.AppleUnavailable:
        logger.exception("apple_notification_not_settled")
        raise HTTPException(status_code=503, detail="Not settled, retry later.") from None
    if state is None:
        return WebhookAck(received=True)
    await session.commit()
    if account is None:
        # Bought without our token, or its account was deleted here while the
        # subscription runs on. Only the customer can cancel it. It is linked once
        # they post it from an account (Restore in the app).
        logger.warning(
            "apple_sync_no_account subscription=%s environment=%s status=%s renews=%s",
            state.original_transaction_id, state.environment, state.status.name, state.auto_renew,
        )
        return WebhookAck(received=True)
    if not account.is_active and apple_service.will_charge(account):
        logger.error(
            "apple_sync_inactive_user_renewing user_id=%s subscription=%s",
            account.id, state.original_transaction_id,
        )
    stripe_service.report_double_subscription(account)
    # Somebody can subscribe again in the App Store itself, without the app.
    await stripe_service.close_unneeded_checkouts(session, account)
    return WebhookAck(received=True)
