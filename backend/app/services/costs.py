"""What Mealbot costs and what it earns, month by month, and how many customers
would cover it (owner, 2026-12-30).

As the money moved: a yearly fee stands whole in the month it was paid, and so does
a yearly subscription somebody bought. His tax records are kept that way too. The AI
is the exception, it is counted when it was used, not when the credit was topped up.
Only ``fixed_a_month`` spreads the yearly fees, to say what a month needs.

Not here yet: what Apple and Google pay out. SaleRecord holds Stripe's payments only.
"""

import calendar
import math
from datetime import UTC, date, datetime
from typing import Final

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.config import settings
from app.models.cost_schemas import (
    AiCostRow,
    BreakEven,
    CostItemRead,
    CostMonth,
    CostStatsResponse,
    Plan,
    PlanMargin,
)
from app.models.db_models import CostItem, LlmUsage, MoneyGoal, ProviderBill, User
from app.services.ai_costs import MonthCost, cost_by_month, next_month
from app.services.revenue_service import sales_ledger
from app.services.stripe_service import annual_price_ids
from app.services.usage_stats import ai_czk_per_household, pays_now

FIXED: Final = ("servers", "tools", "accounts", "other")
#: The web's prices, how many months one payment covers. Also on every price page.
_PLANS: Final[tuple[tuple[Plan, float, int], ...]] = (("monthly", 4.99, 1), ("yearly", 35.88, 12))
#: Stripe in Czechia, a card from the EEA: 1.5 % + 6.50 CZK, and 0.7 % for Billing
#: (stripe.com/en-cz/pricing and /billing/pricing, read 2026-12-30). A refund does
#: not bring it back.
_FEE_SHARE: Final = 0.022
_FEE_CZK: Final = 6.5


APPLE_YEARLY: Final = "mealbot.annual"


def month_of(day: date) -> date:
    return day.replace(day=1)


def is_paid_in(item: CostItem, month: date, today: date) -> bool:
    """Whether ``item`` was paid in the month that starts on ``month``: always on the
    same day of the month, not after ``ends`` and not in the days still to come."""
    if item.every == "once":
        return month == month_of(item.starts) and item.starts <= today
    if item.every == "year" and month.month != item.starts.month:
        return False
    last = calendar.monthrange(month.year, month.month)[1]
    paid = month.replace(day=min(item.starts.day, last))
    return item.starts <= paid <= min(item.ends or today, today)


def fixed_a_month(items: list[CostItem], today: date) -> float:
    """The fixed costs that go on, a yearly one as a twelfth."""
    share = {"month": 1.0, "year": 1 / 12, "once": 0.0}
    return sum(
        float(i.czk) * share[i.every] for i in items
        if i.category in FIXED and i.starts <= today and (i.ends is None or i.ends >= today)
    )


def fee_on(czk: float) -> float:
    return czk * _FEE_SHARE + _FEE_CZK


def _break_even(fixed: float, ai_czk: float, paying: dict[Plan, int], goal: date | None) -> BreakEven:
    plans = []
    covered = 0.0
    for plan, eur, months in _PLANS:
        payment = eur * settings.eur_czk_rate
        price, fee = payment / months, fee_on(payment) / months
        plans.append(PlanMargin(
            plan=plan, price_czk=price, fee_czk=fee, ai_czk=ai_czk, left_czk=price - fee - ai_czk,
            needed=None, missing=None,
        ))
        covered += paying[plan] * plans[-1].left_czk
    for margin in plans:
        if margin.left_czk > 0:
            margin.needed = math.ceil(fixed / margin.left_czk)
            margin.missing = max(0, math.ceil((fixed - covered) / margin.left_czk))
    return BreakEven(
        fixed_czk=fixed, plans=plans, paying=sum(paying.values()), covered_czk=covered, in_profit_by=goal,
    )


async def _paying(session: AsyncSession, now: datetime) -> dict[Plan, int]:
    """Who pays now, by plan. What an account bought elsewhere before stays on it, so
    the plan is read where the subscription runs. ponytail: a yearly one at Google counts as monthly, the
    account does not say which it is; read it from the purchase once we sell there."""
    yearly = or_(
        and_(col(User.subscription_status) == "active", col(User.subscription_price_id).in_(annual_price_ids())),
        and_(
            col(User.apple_status) == "active", col(User.apple_expires_at) > now,
            col(User.apple_product_id) == APPLE_YEARLY,
        ),
    )
    both = await session.execute(select(func.count(), func.count().filter(yearly)).select_from(User).where(pays_now(now)))
    everybody, by_the_year = both.one()
    return {"monthly": everybody - by_the_year, "yearly": by_the_year}


async def _earned(session: AsyncSession) -> tuple[dict[date, float], dict[date, float], int]:
    """Revenue less refunds and the fees on it, by month, and how many sales were in
    a currency we have no rate for."""
    rate = {"eur": settings.eur_czk_rate, "czk": 1.0}
    sales = sales_ledger()
    month = func.date_trunc("month", sales.c.occurred_at, "UTC")
    revenue: dict[date, float] = {}
    fees: dict[date, float] = {}
    unknown = 0
    rows = await session.execute(select(month, sales.c.currency, sales.c.amount, sales.c.sales))
    for at, currency, cents, is_sale in rows.all():
        if (currency or "").lower() not in rate:
            unknown += is_sale
            continue
        day, czk = at.date(), cents / 100 * rate[currency.lower()]
        revenue[day] = revenue.get(day, 0.0) + czk
        if is_sale:
            fees[day] = fees.get(day, 0.0) + fee_on(czk)
    return revenue, fees, unknown


def _statement(
    month: date, today: date, revenue: float, fees: float, items: list[CostItem], ai: list[MonthCost],
) -> CostMonth:
    paid = {category: 0.0 for category in (*FIXED, "ads")}
    for item in items:
        if is_paid_in(item, month, today):
            paid[item.category] += float(item.czk)
    of_month = [row for row in ai if row.month == month]
    # A final bill is what was paid, also where our own sum comes out higher.
    ai_app = sum(min(row.app_czk, float(row.billed_czk or 0)) if row.final else row.app_czk for row in of_month)
    ai_tests = sum(row.tests_czk or 0.0 for row in of_month)
    variable = ai_app + fees + paid["ads"] + ai_tests
    fixed = sum(paid[category] for category in FIXED)
    return CostMonth(
        month=month, revenue=revenue, ai_app=ai_app, fees=fees, ai_tests=ai_tests, **paid,
        variable=variable, fixed=fixed, result=revenue - variable - fixed,
        not_final=[row.provider for row in of_month if not row.final],
    )


async def cost_stats(session: AsyncSession, now: datetime) -> CostStatsResponse:
    today, this_month = now.date(), month_of(now.date())
    items = list((await session.execute(
        select(CostItem).order_by(col(CostItem.category), col(CostItem.starts), col(CostItem.id))
    )).scalars())
    revenue, fees, unknown = await _earned(session)
    first_call = (await session.execute(select(func.min(col(LlmUsage.created_at))))).scalar_one()
    begun = [i.starts for i in items if i.starts <= today] + [*revenue]
    first_bill = (await session.execute(select(func.min(col(ProviderBill.month))))).scalar_one()
    if first_bill is not None:
        begun.append(first_bill)
    if first_call is not None:
        begun.append(first_call.astimezone(UTC).date())
    month = month_of(min(begun, default=today))
    ai = await cost_by_month(session, month)
    months: list[CostMonth] = []
    while month <= this_month:
        months.append(_statement(month, today, revenue.get(month, 0.0), fees.get(month, 0.0), items, ai))
        month = next_month(month)

    goal = await session.get(MoneyGoal, 1)
    return CostStatsResponse(
        months=months,
        items=[CostItemRead.model_validate(item, from_attributes=True) for item in items],
        bills=[
            AiCostRow(
                month=r.month, provider=r.provider, app_czk=r.app_czk, tests_czk=r.tests_czk,
                billed_czk=None if r.billed_czk is None else float(r.billed_czk), billed_on=r.billed_on, final=r.final,
            ) for r in ai
        ],
        break_even=_break_even(
            fixed_a_month(items, today), await ai_czk_per_household(session, now), await _paying(session, now),
            goal.in_profit_by if goal else None,
        ),
        eur_czk_rate=settings.eur_czk_rate, other_currency_sales=unknown,
    )
