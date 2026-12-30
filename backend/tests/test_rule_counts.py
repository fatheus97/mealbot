"""How often our rules catch the AI: daily totals and nothing else."""

from datetime import date
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.models.db_models import RuleCount
from app.services.rule_counts import capture_rules, count_rule, save_rule_counts

DAY = date(2026, 12, 30)


async def _saved(session: AsyncSession) -> dict[tuple[date, str], int]:
    rows = (await session.execute(select(col(RuleCount.day), col(RuleCount.rule), col(RuleCount.count)))).tuples()
    return {(day, rule): count for day, rule, count in rows}


async def test_a_day_adds_up(db_session: AsyncSession) -> None:
    for _ in range(2):
        with capture_rules() as counts:
            count_rule("answers_read")
            count_rule("titles_slow", 3)
            count_rule("answers_diet", False)  # it did not happen
        await save_rule_counts(db_session, counts, DAY)
    await save_rule_counts(db_session, {"answers_read": 5}, date(2026, 12, 31))
    assert await _saved(db_session) == {
        (DAY, "answers_read"): 2, (DAY, "titles_slow"): 6, (date(2026, 12, 31), "answers_read"): 5,
    }


async def test_nothing_is_counted_outside_a_request_or_across_two(db_session: AsyncSession) -> None:
    count_rule("gave_up")
    with capture_rules() as first:
        count_rule("menus_asked")
    with capture_rules() as second:
        pass
    count_rule("menus_asked")
    assert (dict(first), dict(second)) == ({"menus_asked": 1}, {})


async def test_a_lost_connection_breaks_nothing(caplog: pytest.LogCaptureFixture) -> None:
    gone = AsyncMock(spec=AsyncSession)
    gone.rollback.side_effect = OSError("connection lost")
    await save_rule_counts(gone, {"answers_read": 1})
    assert "rule_counts_not_saved error=OSError" in caplog.text


def test_a_row_says_nothing_about_a_person() -> None:
    assert set(RuleCount.model_fields) == {"day", "rule", "count"}
