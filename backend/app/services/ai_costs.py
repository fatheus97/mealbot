"""What AI costs, in crowns, by month and provider (owner, 2026-12-29: one place
to look instead of signing in at Google and OpenAI)."""

from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.config import settings
from app.models.db_models import LlmUsage, ProviderBill
from app.services.llm_cost import cost_of

#: The current month and the eleven before it.
MONTHS = 12


@dataclass
class MonthCost:
    month: date
    provider: str
    app_czk: float = 0.0
    billed_czk: Decimal | None = None
    billed_on: date | None = None


async def cost_by_month(session: AsyncSession, today: date) -> list[MonthCost]:
    """Newest month first, the dearest provider of a month first. What the app
    used is worked out from its recorded calls, so it is a little under the bill
    (LlmUsage says what is missing)."""
    index = today.year * 12 + today.month - MONTHS
    since = datetime(index // 12, index % 12 + 1, 1, tzinfo=UTC)
    month = func.date_trunc("month", col(LlmUsage.created_at), "UTC")
    used = await session.execute(
        select(
            month,
            col(LlmUsage.provider),
            col(LlmUsage.model),
            func.coalesce(func.sum(col(LlmUsage.prompt_tokens)), 0),
            func.coalesce(func.sum(col(LlmUsage.total_tokens)), 0),
        )
        .where(month >= since)
        .group_by(month, col(LlmUsage.provider), col(LlmUsage.model))
    )
    rows: dict[tuple[date, str], MonthCost] = {}
    for at, provider, model, prompt, total in used.all():
        key = (at.date(), provider)
        row = rows.setdefault(key, MonthCost(*key))
        row.app_czk += cost_of(prompt, total, provider, model) * settings.eur_czk_rate
    bills = await session.execute(select(ProviderBill).where(col(ProviderBill.month) >= since.date()))
    for bill in bills.scalars():
        row = rows.setdefault((bill.month, bill.provider), MonthCost(bill.month, bill.provider))
        row.billed_czk, row.billed_on = bill.czk, bill.read_on
    return sorted(
        rows.values(),
        key=lambda r: (-r.month.toordinal(), -max(r.app_czk, float(r.billed_czk or 0)), r.provider),
    )
