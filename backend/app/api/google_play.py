"""Google Play: what the Android app and Google post to this server.

Two ways to the same mirrored state (``google_play_service``). The app posts the
purchase token Play Billing gave it, so access is there the moment the purchase
is done; Google's notifications bring everything after that: renewals, failed
payments, cancellations, refunds. Without Google in the settings both routes
answer 404.
"""

import logging

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.errors import LocalizedHTTPException
from app.core.rate_limit import limiter, user_id_key_func
from app.db import get_session
from app.models.billing_schemas import GoogleNotification, GooglePurchaseRequest, WebhookAck
from app.models.db_models import User
from app.services import google_play_service, stripe_service

logger = logging.getLogger(__name__)


def _require_google() -> None:
    if not google_play_service.configured():
        raise HTTPException(status_code=404, detail="Not Found")


router = APIRouter(
    prefix="/billing/google", tags=["billing"], dependencies=[Depends(_require_google)]
)


@router.post("/purchase", status_code=204)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def post_purchase(
    request: Request,
    body: GooglePurchaseRequest,
    # Not gated on a confirmed address, unlike Checkout: the money is already
    # taken. The app is not given an account token before the address is confirmed.
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Put a purchase or a restore on the signed-in account.

    204: it is there and acknowledged at Google, read the profile.
    202: Google waits for the payment (cash, a slow bank). Access comes by itself
    once it is paid, through a notification.
    409: it belongs to another account of ours. After the person has confirmed
    that the other account loses access, post it again with ``move``. Or this
    account already has another Google Play subscription, and ``move`` changes
    nothing. The message says which.
    400: Google does not know this purchase; posting it again will not help.
    502: not settled now; post it again.
    """
    if current_user.is_demo:
        raise LocalizedHTTPException(403, "billing_demo_cannot_subscribe")
    user_id = current_user.id
    had_access = stripe_service.is_entitled(current_user)
    # Gives the database connection back while Google answers.
    await session.commit()
    try:
        synced = await google_play_service.sync(
            session, body.purchase_token, for_user=user_id, move=body.move
        )
    except google_play_service.NotFromGoogle as exc:
        logger.warning("google_purchase_refused user_id=%s reason=%s", user_id, exc)
        raise LocalizedHTTPException(400, "google_purchase_invalid") from None
    except google_play_service.GoogleUnavailable:
        logger.exception("google_purchase_not_settled user_id=%s", user_id)
        raise LocalizedHTTPException(502, "google_unreachable") from None
    if synced is None:
        return Response(status_code=202)
    state, account = synced
    if account is None or account.id != user_id:
        logger.info("google_purchase_of_other_account user_id=%s", user_id)
        raise LocalizedHTTPException(409, "google_used_elsewhere")
    if account.google_purchase_token != state.purchase_token:
        raise LocalizedHTTPException(409, "google_second_subscription")
    stripe_service.report_double_subscription(account)
    # Not only "if there was no access before": Google's notification can be here
    # first, or an earlier post that stopped at the acknowledgement.
    if await stripe_service.close_own_checkouts(account, state.started_at) or not had_access:
        await stripe_service.close_unneeded_checkouts(session, account)
    return Response(status_code=204)


@router.post("/notifications", response_model=WebhookAck)
async def google_notifications(
    body: GoogleNotification,
    authorization: str | None = Header(default=None),
    session: AsyncSession = Depends(get_session),
) -> WebhookAck:
    """Real-time developer notifications, pushed by Pub/Sub.

    Public, and CSRF exempt in app.core.csrf: the token in the Authorization
    header proves the sender. Late, repeated and swapped ones are harmless, because
    each only makes us ask Google for the state as it is now. Anything but a 2xx
    makes Pub/Sub send it again, for a week as it is set up by default, so a 503
    here loses nothing.
    """
    try:
        await google_play_service.check_sender(authorization)
    except google_play_service.NotFromGoogle as exc:
        logger.warning("google_notification_refused reason=%s", exc)
        raise HTTPException(status_code=401, detail="Invalid token.") from None
    except google_play_service.GoogleUnavailable:
        logger.exception("google_notification_not_settled")
        raise HTTPException(status_code=503, detail="Not settled, retry later.") from None
    named = google_play_service.purchase_named_in(body.message.data)
    if named is None:
        return WebhookAck(received=True)
    synced = None
    try:
        synced = await google_play_service.sync(session, named.purchase_token)
        if synced is not None:
            await _after_sync(session, *synced)
    except google_play_service.NotFromGoogle as exc:
        # Google told us about it and does not know it: over for more than 60 days.
        logger.error("google_notification_unknown_purchase reason=%s", exc)
    except google_play_service.GoogleUnavailable:
        logger.exception("google_notification_not_settled")
        raise HTTPException(status_code=503, detail="Not settled, retry later.") from None
    # Last, and also for one that is long over: a bank can take money back months later.
    state, account = synced or (None, None)
    try:
        await google_play_service.record_orders(session, state, account, named.voided_order)
    except google_play_service.GoogleUnavailable:
        logger.exception("google_charge_not_recorded")
        raise HTTPException(status_code=503, detail="Not settled, retry later.") from None
    return WebhookAck(received=True)


async def _after_sync(
    session: AsyncSession, state: google_play_service.GoogleState, account: User | None
) -> None:
    if account is None:
        # Bought without our token, or its account was deleted here while the
        # subscription runs on. A new one is not acknowledged, so Google gives the
        # money back; an older one only the customer can cancel, or put on an
        # account with Restore in the app.
        logger.warning(
            "google_sync_no_account test=%s status=%s renews=%s acknowledged=%s",
            state.is_test, state.status, state.auto_renew, state.acknowledged,
        )
        return
    if not account.is_active and google_play_service.will_charge(account):
        logger.error("google_sync_inactive_user_renewing user_id=%s", account.id)
    stripe_service.report_double_subscription(account)
    # Somebody can subscribe again in Google Play itself, without the app.
    if account.google_purchase_token == state.purchase_token:
        await stripe_service.close_own_checkouts(account, state.started_at)
    await stripe_service.close_unneeded_checkouts(session, account)
