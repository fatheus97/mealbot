"""What AI costs, in crowns, by month and provider (owner, 2026-12-29: one place
to look instead of signing in at Google and OpenAI)."""

from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import Date, and_, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.config import settings
from app.models.db_models import LlmUsage, ProviderBill
from app.services.llm_cost import cost_of


@dataclass
class MonthCost:
    month: date
    provider: str
    app_czk: float = 0.0
    app_czk_since_bill: float = 0.0  # the part of it after the day the bill was read
    billed_czk: Decimal | None = None
    billed_on: date | None = None

    @property
    def final(self) -> bool:
        """The bill was read after the month had ended, so it is the whole of it."""
        return self.billed_on is not None and self.billed_on >= next_month(self.month)

    @property
    def tests_czk(self) -> float | None:
        """What of the bill the app had not used when it was read: our own tests."""
        if self.billed_czk is None:
            return None
        return max(0.0, float(self.billed_czk) - (self.app_czk - self.app_czk_since_bill))


def next_month(month: date) -> date:
    return date(month.year + month.month // 12, month.month % 12 + 1, 1)


async def cost_by_month(session: AsyncSession, first: date) -> list[MonthCost]:
    """From the month that starts on ``first``, newest first, the dearest provider of
    a month first. What the app used is worked out from its recorded calls at list
    prices, so it can differ a little from the bill (LlmUsage says what is missing)."""
    since = datetime(first.year, first.month, 1, tzinfo=UTC)
    month = func.date_trunc("month", col(LlmUsage.created_at), "UTC")
    after = func.coalesce(cast(func.timezone("UTC", col(LlmUsage.created_at)), Date) > col(ProviderBill.read_on), False)
    used = await session.execute(
        select(
            month,
            col(LlmUsage.provider),
            col(LlmUsage.model),
            func.coalesce(func.sum(col(LlmUsage.prompt_tokens)), 0),
            func.coalesce(func.sum(col(LlmUsage.total_tokens)), 0),
            after,
        )
        .join(ProviderBill, and_(
            cast(func.timezone("UTC", month), Date) == col(ProviderBill.month), col(ProviderBill.provider) == col(LlmUsage.provider),
        ), isouter=True)
        .where(col(LlmUsage.created_at) >= since)
        .group_by(month, col(LlmUsage.provider), col(LlmUsage.model), after)
    )
    rows: dict[tuple[date, str], MonthCost] = {}
    for at, provider, model, prompt, total, since_bill in used.all():
        key = (at.date(), provider)
        row = rows.setdefault(key, MonthCost(*key))
        czk = cost_of(prompt, total, provider, model) * settings.eur_czk_rate
        row.app_czk += czk
        row.app_czk_since_bill += czk if since_bill else 0.0
    bills = await session.execute(select(ProviderBill).where(col(ProviderBill.month) >= since.date()))
    for bill in bills.scalars():
        row = rows.setdefault((bill.month, bill.provider), MonthCost(bill.month, bill.provider))
        row.billed_czk, row.billed_on = bill.czk, bill.read_on
    return sorted(
        rows.values(),
        key=lambda r: (-r.month.toordinal(), -max(r.app_czk, float(r.billed_czk or 0)), r.provider),
    )
