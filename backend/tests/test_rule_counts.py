"""How often our rules catch the AI: daily totals and nothing else."""

from collections import Counter
from collections.abc import AsyncGenerator
from datetime import date
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.api.deps import usage_capture
from app.llm.usage import LlmCallUsage
from app.models.db_models import RuleCount, User
from app.services.rule_counts import capture_rules, count_rule, count_wait, save_rule_counts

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


@pytest.mark.parametrize(("seconds", "counted"), [
    (9.6, {"answered.meal_plan": 1, "seconds.meal_plan": 10, "slow.meal_plan": 0}),
    (30.4, {"answered.meal_plan": 1, "seconds.meal_plan": 30, "slow.meal_plan": 1}),
    (120.0, {"failed.meal_plan": 1}),  # nginx had given up on it
])
def test_how_long_a_person_waited(seconds: float, counted: dict[str, int]) -> None:
    counts: Counter[str] = Counter()
    count_wait(counts, "meal_plan", seconds)
    assert counts == counted and all(len(rule) <= 30 for rule in counts)


@pytest.mark.parametrize(("ends_with", "asked", "counted"), [
    (None, True, {"answered.receipt_scan": 1}),
    (None, False, {}),  # no AI was asked
    (HTTPException(502), False, {"failed.receipt_scan": 1}),
    (RuntimeError("a bug"), True, {"failed.receipt_scan": 1}),
    (HTTPException(403), False, {}),
])
async def test_a_request_counts_how_it_ended(
    db_session: AsyncSession, test_user: User, ends_with: Exception | None, asked: bool, counted: dict[str, int],
) -> None:
    capture = usage_capture("receipt_scan")(test_user, db_session)
    usages = await anext(capture)
    if asked:
        usages.append(LlmCallUsage(provider="gemini", model="m", prompt_tokens=1, completion_tokens=1, total_tokens=2))
    if ends_with is None:
        with pytest.raises(StopAsyncIteration):
            await anext(capture)
    else:
        assert isinstance(capture, AsyncGenerator)
        with pytest.raises(type(ends_with)):
            await capture.athrow(ends_with)
    assert {rule: n for (_, rule), n in (await _saved(db_session)).items() if n} == counted


def test_a_row_says_nothing_about_a_person() -> None:
    assert set(RuleCount.model_fields) == {"day", "rule", "count"}
