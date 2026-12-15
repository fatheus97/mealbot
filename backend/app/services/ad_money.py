"""Per-ad money report: what each ad brought in, judged on money (owner, Q62).

An ad is its ``utm_content`` tag (the batch pack writes one per creative). For
each ad this counts the access requests and signups it brought and the trials
they opened, and, for signups old enough to judge, the money: payments minus
refunds minus the AI cost of those users, all inside the first ``window_days``
after signup. Ad spend lives in Meta, not here, so "per euro" is divided out
where the spend is known (the marketing pipeline); this gives the numerator.

Everything comes from our own tables. There is no pixel and no Meta callback.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.models.db_models import AccessRequest, LlmUsage, SaleRecord, SaleRefund, User
from app.services.llm_cost import cost_of

# utm_content is visitor-controlled, so a crafted link could mint any number
# of "ads". Past this many, the smallest fold into one "other" row.
MAX_ADS = 50
OTHER = "other"


@dataclass
class AdMoney:
    ad: str
    access_requests: int = 0
    signups: int = 0
    trials: int = 0
    # Signups older than the window: only these carry money figures, so a
    # fresh cohort's zero revenue never reads as a loss.
    judged: int = 0
    paid_cents: int = 0
    refunded_cents: int = 0
    ai_cost_eur: float = 0.0

    @property
    def net_eur(self) -> float:
        return (self.paid_cents - self.refunded_cents) / 100 - self.ai_cost_eur


async def ad_money_report(
    session: AsyncSession, *, window_days: int, now: datetime | None = None
) -> list[AdMoney]:
    now = now or datetime.now(UTC)
    cutoff = now - timedelta(days=window_days)
    window = timedelta(days=window_days)
    ads: dict[str, AdMoney] = {}

    def row(tag: str) -> AdMoney:
        return ads.setdefault(tag, AdMoney(ad=tag))

    requests = await session.execute(
        select(col(AccessRequest.utm_content), func.count())
        .where(col(AccessRequest.utm_content).is_not(None))
        .group_by(col(AccessRequest.utm_content))
    )
    for tag, n in requests.all():
        row(str(tag)).access_requests = int(n)

    # Same population as the funnel: only accounts the paywall applies to.
    users = await session.execute(
        select(
            col(User.id),
            col(User.signup_utm_content),
            col(User.created_at),
            col(User.stripe_subscription_id),
        ).where(
            col(User.signup_utm_content).is_not(None),
            col(User.is_demo).is_(False),
            col(User.is_admin).is_(False),
            col(User.is_comped).is_(False),
        )
    )
    judged_ids: dict[int, str] = {}
    for user_id, tag, created_at, subscription in users.all():
        ad = row(str(tag))
        ad.signups += 1
        if subscription is not None:
            ad.trials += 1
        if created_at <= cutoff:
            ad.judged += 1
            if user_id is not None:  # a primary key; mypy cannot know
                judged_ids[user_id] = ad.ad

    if judged_ids:
        judged = col(User.id).in_(list(judged_ids))
        paid = await session.execute(
            select(col(SaleRecord.user_id), func.sum(col(SaleRecord.amount_cents)))
            .join(User, col(User.id) == col(SaleRecord.user_id))
            .where(
                judged,
                func.lower(col(SaleRecord.currency)) == "eur",
                col(SaleRecord.occurred_at) < col(User.created_at) + window,
            )
            .group_by(col(SaleRecord.user_id))
        )
        for user_id, cents in paid.all():
            if user_id is not None:  # the join on User rules it out
                ads[judged_ids[user_id]].paid_cents += int(cents)

        refunded = await session.execute(
            select(col(SaleRecord.user_id), func.sum(col(SaleRefund.amount_cents)))
            .join(
                SaleRecord, col(SaleRecord.stripe_invoice_id) == col(SaleRefund.stripe_invoice_id)
            )
            .join(User, col(User.id) == col(SaleRecord.user_id))
            .where(
                judged,
                func.lower(col(SaleRefund.currency)) == "eur",
                col(SaleRefund.occurred_at) < col(User.created_at) + window,
            )
            .group_by(col(SaleRecord.user_id))
        )
        for user_id, cents in refunded.all():
            if user_id is not None:
                ads[judged_ids[user_id]].refunded_cents += int(cents)

        usage = await session.execute(
            select(
                col(LlmUsage.user_id),
                col(LlmUsage.provider),
                col(LlmUsage.model),
                func.sum(col(LlmUsage.prompt_tokens)),
                func.sum(col(LlmUsage.total_tokens)),
            )
            .join(User, col(User.id) == col(LlmUsage.user_id))
            .where(judged, col(LlmUsage.created_at) < col(User.created_at) + window)
            .group_by(col(LlmUsage.user_id), col(LlmUsage.provider), col(LlmUsage.model))
        )
        for user_id, provider, model, prompt, total in usage.all():
            ads[judged_ids[int(user_id)]].ai_cost_eur += cost_of(
                int(prompt), int(total), str(provider), str(model)
            )

    ranked = sorted(ads.values(), key=lambda a: (-a.signups, -a.access_requests, a.ad))
    if len(ranked) <= MAX_ADS:
        return ranked
    head, tail = ranked[: MAX_ADS - 1], ranked[MAX_ADS - 1 :]
    other = AdMoney(ad=OTHER)
    for a in tail:
        other.access_requests += a.access_requests
        other.signups += a.signups
        other.trials += a.trials
        other.judged += a.judged
        other.paid_cents += a.paid_cents
        other.refunded_cents += a.refunded_cents
        other.ai_cost_eur += a.ai_cost_eur
    return [*head, other]
