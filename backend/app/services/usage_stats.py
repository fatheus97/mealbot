"""The AI the app used in a window, in tokens and in crowns, cut every way the
admin's Usage tab shows it (owner, 2026-12-30)."""

from collections import defaultdict
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import ColumnElement, and_, case, exists, func, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.config import settings
from app.models.cost_schemas import (
    Granularity,
    OwnTestsCost,
    PersonUsage,
    UsageBucket,
    UsageShare,
    UsageStatsResponse,
    UsageTotals,
)
from app.models.db_models import LlmUsage, SaleRecord, SaleRefund, User
from app.services.ai_costs import cost_by_month
from app.services.llm_cost import cost_of
from app.services.revenue_service import refund_counts

_TOP = 20


def _at(day: date) -> datetime:
    return datetime(day.year, day.month, day.day, tzinfo=UTC)


def ever_subscribed(user: type[User]) -> ColumnElement[bool]:
    """At Stripe or in an app store, now or before. Free test purchases do not count."""
    return or_(
        col(user.stripe_subscription_id).is_not(None),
        and_(
            col(user.apple_original_transaction_id).is_not(None),
            col(user.apple_environment) == "Production",
        ),
        and_(col(user.google_purchase_token).is_not(None), not_(col(user.google_is_test))),
    )


def pays_now(now: datetime) -> ColumnElement[bool]:
    """SQL condition: this account pays for itself. No trial, nobody we let in for
    free, no test purchase, and at Stripe not one whose every payment went back."""
    refunded = (
        select(func.coalesce(func.sum(col(SaleRefund.amount_cents)), 0))
        .where(col(SaleRefund.stripe_invoice_id) == col(SaleRecord.stripe_invoice_id), refund_counts())
        .correlate(SaleRecord).scalar_subquery()
    )
    kept = exists().where(col(SaleRecord.user_id) == col(User.id), col(SaleRecord.amount_cents) > refunded)
    return and_(
        col(User.is_admin).is_(False), col(User.is_comped).is_(False),
        or_(
            and_(col(User.subscription_status) == "active", kept),
            and_(
                col(User.apple_status) == "active", col(User.apple_environment) == "Production",
                col(User.apple_expires_at) > now,
            ),
            and_(
                col(User.google_status).in_(("active", "canceled")), col(User.google_is_test).is_(False),
                col(User.google_expires_at) > now,
            ),
        ),
    )


def _payer(now: datetime) -> ColumnElement[str]:
    """Who stands behind a call, by what the account is today: we ourselves and the
    people we let in for free, a paying customer, a trial, an account that does not
    pay now (it ended, the card failed, or somebody of the household pays), our
    nightly job, or an account that was deleted."""
    return case(
        (col(LlmUsage.surface) == "food_lookup", "job"),
        (col(LlmUsage.user_id).is_(None), "gone"),
        (or_(col(User.is_admin), col(User.is_comped)), "ours"),
        (pays_now(now), "paying"),
        (col(User.subscription_status) == "trialing", "trial"),
        else_="free",
    )


def _add(to: UsageTotals, calls: int, prompt: int, total: int, czk: float) -> None:
    to.calls += calls
    to.prompt_tokens += prompt
    to.total_tokens += total
    to.czk += czk


def _start_of(day: date, granularity: Granularity) -> date:
    """As Postgres' date_trunc: a week starts on Monday."""
    if granularity == "week":
        return day - timedelta(days=day.weekday())
    return day.replace(day=1) if granularity == "month" else day


def _periods(from_d: date, to_d: date, granularity: Granularity) -> list[date]:
    out = [_start_of(from_d, granularity)]
    step = {"day": 1, "week": 7, "month": 31}[granularity]
    while (after := _start_of(out[-1] + timedelta(days=step), granularity)) <= to_d:
        out.append(after)
    return out


async def usage_stats(
    session: AsyncSession, from_d: date, to_d: date, granularity: Granularity,
) -> UsageStatsResponse:
    """Days are UTC days, both ends included."""
    since, until = _at(from_d), _at(to_d + timedelta(days=1))
    sums = (
        func.count(),
        func.coalesce(func.sum(col(LlmUsage.prompt_tokens)), 0),
        func.coalesce(func.sum(col(LlmUsage.total_tokens)), 0),
    )
    period = func.date_trunc(granularity, col(LlmUsage.created_at), "UTC")
    payer = _payer(datetime.now(UTC))
    model = (col(LlmUsage.provider), col(LlmUsage.model))
    in_window = and_(col(LlmUsage.created_at) >= since, col(LlmUsage.created_at) < until)

    totals, previous = UsageTotals(), UsageTotals()
    series = {day: UsageBucket(period=day) for day in _periods(from_d, to_d, granularity)}
    shares: dict[str, dict[str, UsageShare]] = {"surface": {}, "model": {}, "payer": {}}

    rows = await session.execute(
        select(period, payer, col(LlmUsage.surface), *model, *sums)
        .join(User, col(User.id) == col(LlmUsage.user_id), isouter=True)
        .where(in_window)
        .group_by(period, payer, col(LlmUsage.surface), *model)
    )
    for at, who, surface, provider, name, calls, prompt, total in rows.all():
        czk = cost_of(prompt, total, provider, name) * settings.eur_czk_rate
        _add(totals, calls, prompt, total, czk)
        _add(series[at.date()], calls, prompt, total, czk)
        for part, key in (("surface", surface), ("model", name), ("payer", who)):
            _add(shares[part].setdefault(key, UsageShare(key=key)), calls, prompt, total, czk)

    before = await session.execute(
        select(*model, *sums)
        .where(col(LlmUsage.created_at) >= since - (until - since), col(LlmUsage.created_at) < since)
        .group_by(*model)
    )
    for provider, name, calls, prompt, total in before.all():
        _add(previous, calls, prompt, total, cost_of(prompt, total, provider, name) * settings.eur_czk_rate)

    people: dict[int, PersonUsage] = {}
    who_rows = await session.execute(
        select(col(User.id), col(User.email), payer, *model, *sums)
        .join(User, col(User.id) == col(LlmUsage.user_id))
        .where(in_window)
        .group_by(col(User.id), col(User.email), payer, *model)
    )
    for user_id, email, who, provider, name, calls, prompt, total in who_rows.all():
        person = people.setdefault(
            int(user_id or 0),
            PersonUsage.model_validate({"user_id": user_id, "email": email, "payer": who}),
        )
        _add(person, calls, prompt, total, cost_of(prompt, total, provider, name) * settings.eur_czk_rate)

    def ranked(part: str) -> list[UsageShare]:
        return sorted(shares[part].values(), key=lambda s: (-s.czk, -s.total_tokens, s.key))

    return UsageStatsResponse(
        from_date=from_d, to_date=to_d, granularity=granularity, totals=totals, previous=previous,
        people=len(people), series=list(series.values()),
        by_surface=ranked("surface"), by_model=ranked("model"), by_payer=ranked("payer"),
        top_people=sorted(people.values(), key=lambda p: (-p.czk, p.email))[:_TOP],
        tests=[
            OwnTestsCost(month=m.month, provider=m.provider, czk=m.tests_czk or 0.0, read_on=m.billed_on)
            for m in await cost_by_month(session, from_d) if m.billed_on is not None and m.month <= to_d
        ],
    )


async def ai_czk_per_household(session: AsyncSession, now: datetime) -> float:
    """What the AI cost for one paying household over the last 30 days (one
    subscription covers a household). While nobody pays: for any that used it."""
    spent: defaultdict[int, float] = defaultdict(float)
    rows = await session.execute(
        select(
            col(LlmUsage.household_id), col(LlmUsage.provider), col(LlmUsage.model),
            func.coalesce(func.sum(col(LlmUsage.prompt_tokens)), 0),
            func.coalesce(func.sum(col(LlmUsage.total_tokens)), 0),
        )
        .where(col(LlmUsage.household_id).is_not(None), col(LlmUsage.created_at) >= now - timedelta(days=30))
        .group_by(col(LlmUsage.household_id), col(LlmUsage.provider), col(LlmUsage.model))
    )
    for household_id, provider, name, prompt, total in rows.all():
        spent[int(household_id or 0)] += cost_of(prompt, total, provider, name) * settings.eur_czk_rate
    paying = (await session.execute(select(col(User.household_id)).where(pays_now(now)).distinct())).scalars().all()
    if paying:
        return sum(spent[int(household or 0)] for household in paying) / len(paying)
    return sum(spent.values()) / len(spent) if spent else 0.0
