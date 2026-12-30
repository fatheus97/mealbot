"""What the admin's Usage and Costs tabs read and write (app.api.admin_costs)."""

from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.core.config import LLMProvider

Granularity = Literal["day", "week", "month"]
#: "servers", "tools", "accounts" and "other" are fixed costs, "ads" a variable one.
CostCategory = Literal["servers", "tools", "accounts", "other", "ads"]
Every = Literal["once", "month", "year"]
Payer = Literal["paying", "trial", "ours", "free", "job", "gone"]
Plan = Literal["monthly", "yearly"]

_Crowns = Annotated[Decimal, Field(ge=0, lt=10**8, max_digits=10, decimal_places=2)]
_Day = Annotated[date, Field(ge=date(2020, 1, 1), le=date(2100, 1, 1))]


# --- Usage ---


class UsageTotals(BaseModel):
    calls: int = 0
    prompt_tokens: int = 0
    total_tokens: int = 0  # what is not prompt is output, thinking included
    czk: float = 0.0


class UsageBucket(UsageTotals):
    period: date


class UsageShare(UsageTotals):
    key: str


class PersonUsage(UsageTotals):
    user_id: int
    email: str
    payer: Payer


class OwnTestsCost(BaseModel):
    """What a provider's bill for a month holds besides the app: our own tests. The
    bill has no days, so it is always the whole month up to ``read_on``."""

    month: date
    provider: str
    czk: float
    read_on: date


class UsageStatsResponse(BaseModel):
    """The AI the app used in a window. Every part sums up to ``totals``, which
    leave out ``tests``: those of every month the window touches."""

    from_date: date
    to_date: date
    granularity: Granularity
    totals: UsageTotals
    previous: UsageTotals  # the window of the same length right before it
    people: int
    series: list[UsageBucket]  # a period nobody used it in is there with zeros
    by_surface: list[UsageShare]
    by_model: list[UsageShare]
    by_payer: list[UsageShare]
    top_people: list[PersonUsage]
    tests: list[OwnTestsCost]


# --- Costs ---


class CostItemWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    category: CostCategory
    every: Every
    czk: Annotated[_Crowns, Field(gt=0)]
    starts: _Day
    ends: _Day | None = None
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""

    @model_validator(mode="after")
    def _the_end_is_not_before_the_start(self) -> CostItemWrite:
        if self.ends is not None and (self.every == "once" or self.ends < self.starts):
            raise ValueError("ends must be on or after starts, and a single payment has none")
        return self


class CostItemRead(BaseModel):
    id: int
    name: str
    category: CostCategory
    every: Every
    czk: float
    starts: date
    ends: date | None
    note: str


class ProviderBillWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    month: _Day
    provider: LLMProvider
    czk: _Crowns


class MoneyGoalWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    in_profit_by: _Day | None


class AiCostRow(BaseModel):
    """One month at one AI provider, in crowns. ``billed_czk`` is what the
    provider says, null until somebody typed it in; ``tests_czk`` what of it the app
    did not use. ``final``: the bill was read after the month had ended."""

    month: date
    provider: str
    app_czk: float
    tests_czk: float | None
    billed_czk: float | None
    billed_on: date | None
    final: bool


class CostMonth(BaseModel):
    """A month as an income statement, in crowns, as the money moved. ``not_final``
    names the AI providers whose bill is missing or was read before the month ended."""

    month: date
    revenue: float
    ai_app: float
    fees: float
    ads: float
    ai_tests: float
    servers: float
    tools: float
    accounts: float
    other: float
    variable: float
    fixed: float
    result: float
    not_final: list[str]


class PlanMargin(BaseModel):
    """What one customer on this plan leaves in a month. ``needed``: how many of them
    alone cover the fixed costs; ``missing``: how many on top of those who pay now.
    Both null when they leave nothing."""

    plan: Plan
    price_czk: float
    fee_czk: float
    ai_czk: float
    left_czk: float
    needed: int | None
    missing: int | None


class BreakEven(BaseModel):
    fixed_czk: float  # a month, a yearly fee as its twelfth
    plans: list[PlanMargin]
    paying: int
    covered_czk: float  # what those who pay now leave of it
    in_profit_by: date | None


class CostStatsResponse(BaseModel):
    months: list[CostMonth]  # oldest first, the current one last
    items: list[CostItemRead]
    bills: list[AiCostRow]
    break_even: BreakEven
    eur_czk_rate: float
    other_currency_sales: int  # paid in neither euro nor crowns, left out of revenue
