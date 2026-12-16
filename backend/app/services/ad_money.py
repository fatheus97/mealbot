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

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.models.admin_schemas import AdCountRow
from app.models.db_models import AccessRequest, LlmUsage, SaleRecord, SaleRefund, User
from app.services.llm_cost import cost_of
from app.services.revenue_service import refund_counts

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


def _tagged_users() -> tuple[ColumnElement[bool], ...]:
    """Tagged signups, same population as the funnel: only accounts the
    paywall applies to."""
    return (
        col(User.signup_utm_content).is_not(None),
        col(User.is_demo).is_(False),
        col(User.is_admin).is_(False),
        col(User.is_comped).is_(False),
    )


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

    tagged = _tagged_users()
    users = await session.execute(
        select(
            col(User.signup_utm_content), col(User.created_at), col(User.stripe_subscription_id)
        ).where(*tagged)
    )
    for tag, created_at, subscription in users.all():
        ad = row(str(tag))
        ad.signups += 1
        if subscription is not None:
            ad.trials += 1
        if created_at <= cutoff:
            ad.judged += 1

    # Money: judged signups only, and only payments made in their first window.
    # Grouped by tag in SQL, so the cohort never travels as an id list.
    ad_tag = col(User.signup_utm_content)
    judged = (*tagged, col(User.created_at) <= cutoff)
    sale_in_window = col(SaleRecord.occurred_at) < col(User.created_at) + window
    paid = await session.execute(
        select(ad_tag, func.sum(col(SaleRecord.amount_cents)))
        .join(User, col(User.id) == col(SaleRecord.user_id))
        .where(*judged, func.lower(col(SaleRecord.currency)) == "eur", sale_in_window)
        .group_by(ad_tag)
    )
    for tag, cents in paid.all():
        row(str(tag)).paid_cents += int(cents)

    # A refund nets out of the sale it reverses, whenever it happens: a payment
    # inside the window refunded on day 70 is still money that went back. A
    # failed or canceled refund returned nothing (the ledger's own rule).
    refunded = await session.execute(
        select(ad_tag, func.sum(col(SaleRefund.amount_cents)))
        .join(SaleRecord, col(SaleRecord.stripe_invoice_id) == col(SaleRefund.stripe_invoice_id))
        .join(User, col(User.id) == col(SaleRecord.user_id))
        .where(
            *judged,
            func.lower(col(SaleRefund.currency)) == "eur",
            sale_in_window,
            refund_counts(),
        )
        .group_by(ad_tag)
    )
    for tag, cents in refunded.all():
        row(str(tag)).refunded_cents += int(cents)

    usage = await session.execute(
        select(
            ad_tag,
            col(LlmUsage.provider),
            col(LlmUsage.model),
            func.sum(col(LlmUsage.prompt_tokens)),
            func.sum(col(LlmUsage.total_tokens)),
        )
        .join(User, col(User.id) == col(LlmUsage.user_id))
        .where(*judged, col(LlmUsage.created_at) < col(User.created_at) + window)
        .group_by(ad_tag, col(LlmUsage.provider), col(LlmUsage.model))
    )
    # cost_of is linear in tokens (per-token rates), so pricing the sums is exact.
    for tag, provider, model, prompt, total in usage.all():
        row(str(tag)).ai_cost_eur += cost_of(int(prompt), int(total), str(provider), str(model))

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


async def ad_counts(
    session: AsyncSession, *, ads: list[str], start: datetime, end: datetime
) -> list[AdCountRow]:
    """Access requests and tagged signups created in [start, end) for each of
    ``ads``, in that order, zeros included: counts only, for the marketing
    repo's daily results (app/api/feed.py).

    Only tags the caller names come back. utm_content is whatever a visitor
    typed into a link, so returning every tag could carry a name or a phone
    number out; returning only the ad ids the caller already knows cannot.

    A handled or dismissed access request is deleted 30 days after it closed
    (sweep_closed_access_requests), so a range further back counts fewer: the
    marketing job keeps each day's reading for that reason."""
    rows = {ad: AdCountRow(ad=ad, access_requests=0, signups=0) for ad in ads}
    requests = await session.execute(
        select(col(AccessRequest.utm_content), func.count())
        .where(
            col(AccessRequest.utm_content).in_(list(rows)),
            col(AccessRequest.created_at) >= start,
            col(AccessRequest.created_at) < end,
        )
        .group_by(col(AccessRequest.utm_content))
    )
    for tag, n in requests.all():
        rows[str(tag)].access_requests = int(n)
    signups = await session.execute(
        select(col(User.signup_utm_content), func.count())
        .where(
            *_tagged_users(),
            col(User.signup_utm_content).in_(list(rows)),
            col(User.created_at) >= start,
            col(User.created_at) < end,
        )
        .group_by(col(User.signup_utm_content))
    )
    for tag, n in signups.all():
        rows[str(tag)].signups = int(n)
    return list(rows.values())
