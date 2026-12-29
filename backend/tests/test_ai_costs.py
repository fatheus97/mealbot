"""AI costs by month on the admin page (app.services.ai_costs) and the command
that keeps a provider's bill."""

from collections.abc import Iterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime
from decimal import Decimal
from unittest.mock import patch

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.db_models import LlmUsage, ProviderBill, User
from app.scripts import provider_bill
from app.services.ai_costs import cost_by_month
from app.services.llm_cost import cost_of

FLASH = "gemini-2.5-flash"
TODAY = date(2026, 12, 29)


@pytest.fixture
def one_session(db_session: AsyncSession) -> Iterator[None]:
    """The command writes into the test's own transaction."""

    @asynccontextmanager
    async def session():  # type: ignore[no-untyped-def]
        yield db_session

    with patch.object(provider_bill, "async_session_factory", session):
        yield


def _call(at: datetime, prompt: int, total: int, provider: str = "gemini", model: str = FLASH) -> LlmUsage:
    return LlmUsage(
        surface="meal_plan", provider=provider, model=model, prompt_tokens=prompt,
        completion_tokens=total - prompt, total_tokens=total, created_at=at,
    )


async def test_a_month_adds_every_model_of_a_provider_at_its_own_price(db_session: AsyncSession) -> None:
    december = datetime(2026, 12, 1, 0, 0, tzinfo=UTC)
    db_session.add_all([
        _call(december, 1_000_000, 1_400_000),
        _call(december, 1_000_000, 1_000_000, model="gemini-2.5-flash-lite"),
        _call(december, 1_000_000, 1_000_000, provider="openai", model="gpt-6-luna"),
        _call(datetime(2026, 11, 30, 23, 59, tzinfo=UTC), 2_000_000, 2_000_000),
        _call(datetime(2025, 12, 31, tzinfo=UTC), 1_000_000, 1_000_000),
    ])
    await db_session.flush()
    rows = await cost_by_month(db_session, TODAY)
    # Newest first, the dearest provider of a month first; a year ago is left out.
    assert [(r.month, r.provider) for r in rows] == [
        (date(2026, 12, 1), "gemini"), (date(2026, 12, 1), "openai"), (date(2026, 11, 1), "gemini"),
    ]
    eur = cost_of(1_000_000, 1_400_000, "gemini", FLASH) + cost_of(1_000_000, 1_000_000, "gemini", "gemini-2.5-flash-lite")
    assert rows[0].app_czk == pytest.approx(eur * settings.eur_czk_rate)
    assert all(r.billed_czk is None for r in rows)


async def test_january_looks_back_to_february(db_session: AsyncSession) -> None:
    db_session.add_all([
        _call(datetime(2026, 2, 1, tzinfo=UTC), 1000, 1000), _call(datetime(2026, 1, 31, tzinfo=UTC), 1000, 1000),
    ])
    await db_session.flush()
    assert [r.month for r in await cost_by_month(db_session, date(2027, 1, 5))] == [date(2026, 2, 1)]


@pytest.mark.usefixtures("one_session")
async def test_a_later_figure_replaces_the_bill_of_the_month(
    client: AsyncClient, db_session: AsyncSession, test_user: User
) -> None:
    test_user.is_admin = True
    now = datetime.now(UTC)
    db_session.add(_call(now, 1_000_000, 1_000_000))
    await db_session.flush()
    await provider_bill.main([f"{now:%Y-%m}", "gemini", "100"])
    await provider_bill.main([f"{now:%Y-%m}", "gemini", "123.45"])
    bill = (await db_session.execute(select(ProviderBill))).scalar_one()
    assert (bill.month, bill.czk) == (now.date().replace(day=1), Decimal("123.45"))
    answer = await client.get("/api/admin/stats/ai-cost")
    assert answer.status_code == 200
    assert answer.json() == {"rows": [{
        "month": bill.month.isoformat(), "provider": "gemini", "app_czk": pytest.approx(6.9),
        "billed_czk": 123.45, "billed_on": now.date().isoformat(),
    }]}


@pytest.mark.usefixtures("one_session")
@pytest.mark.parametrize("args", [
    ["2026-13", "gemini", "1"], ["2026-12", "somebody", "1"], ["2026-12", "gemini", "-1"],
    ["2026-12", "gemini", "nan"], ["2026-12", "gemini", "798,47"], ["2026-12", "gemini", "1e12"],
])
async def test_a_slip_in_the_command_keeps_nothing(db_session: AsyncSession, args: list[str]) -> None:
    with pytest.raises(SystemExit):
        await provider_bill.main(args)
    assert (await db_session.execute(select(ProviderBill))).first() is None


async def test_only_an_admin_sees_the_costs(client: AsyncClient) -> None:
    assert (await client.get("/api/admin/stats/ai-cost")).status_code == 403
