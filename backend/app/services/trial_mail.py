"""The one mail before a trial without a card ends: when, that nothing is charged,
and how to go on. Sent by the daily job (scripts/confirm_reminder)."""

import asyncio
import logging
from datetime import datetime, timedelta

import stripe
from sqlalchemy.exc import IntegrityError
from sqlmodel import col, select

from app.core.config import settings
from app.core.email_copy import COPY
from app.core.i18n import format_date, locale_for_language, render
from app.db import async_session_factory
from app.models.db_models import EmailCampaignSend, User
from app.services import stripe_service
from app.services.email_service import send_transactional, transactional_configured

logger = logging.getLogger(__name__)

CAMPAIGN = "trial-ending"
#: The app's banner starts on the same day (SubscriptionBanner's REMIND_DAYS).
BEFORE_THE_END = timedelta(days=3)
PACE_SECONDS = 1.0
#: Seam for tests, as in email_verification.
session_factory = async_session_factory


async def _has_card(subscription_id: str) -> bool:
    """A trial with a card was cancelled by its owner, who needs no mail about it."""
    sub = await stripe_service.retrieve_subscription(subscription_id)
    return bool(sub.get("default_payment_method"))


async def remind_ending_trials(now: datetime) -> int:
    """Mail everybody whose trial ends by itself within three days, once ever.
    Returns how many went out. The claim comes before the send, as in
    email_verification.remind_unconfirmed, so nobody gets it twice."""
    if not transactional_configured():
        return 0
    async with session_factory() as session:
        due = (
            await session.execute(
                select(User.id, User.stripe_subscription_id)
                .where(
                    col(User.subscription_status) == "trialing",
                    col(User.cancel_at_period_end).is_(True),
                    col(User.is_active).is_(True),
                    col(User.is_comped).is_(False),
                    col(User.email_verified_at).is_not(None),
                    col(User.current_period_end) > now,
                    col(User.current_period_end) <= now + BEFORE_THE_END,
                )
                .order_by(col(User.id))
            )
        ).all()

    sent = 0
    for user_id, subscription_id in due:
        try:
            if subscription_id is None or await _has_card(subscription_id):
                continue
        except (stripe.StripeError, RuntimeError):
            # Nothing is claimed yet, so tomorrow's run asks again.
            logger.exception("trial_mail_check_failed user_id=%s", user_id)
            continue
        async with session_factory() as session:
            user = await session.get(User, user_id)
            if user is None or not stripe_service.trial_runs_out(user) or user.current_period_end is None:
                continue  # deleted, or subscribed, since the list was read
            if (await stripe_service.household_access(session, user)).other is not None:
                # Nothing ends for them yet, and nothing would be sold to them. When
                # the other one is in a trial too, that one gets the mail.
                continue
            claim = EmailCampaignSend(campaign=CAMPAIGN, user_id=user_id, claimed_at=now)
            to, ends = user.email, user.current_period_end
            locale = locale_for_language(user.language)
            session.add(claim)
            try:
                await session.commit()
            except IntegrityError:
                await session.rollback()
                continue
            values = {
                "date": format_date(locale, ends),
                "link": f"{settings.frontend_base_url}/app/settings/subscription",
            }
            if await send_transactional(
                to,
                render(COPY[locale]["trial_ending_subject"], **values),
                render(COPY[locale]["trial_ending_body"], **values),
            ):
                claim.sent_at = now
                session.add(claim)
                await session.commit()
                sent += 1
        await asyncio.sleep(PACE_SECONDS)
    return sent
