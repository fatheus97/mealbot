"""How often our rules catch what the AI got wrong, and a few steps nothing else keeps,
as daily totals: the numbers a prompt or a word list can be tuned by, on the admin's
"How it works" tab.

Totals only. Never who asked, what was refused or which allergy it was for: together
those are somebody's health data, so nothing but the name of a rule comes in here.

The rules run deep inside a request, without a database session, so they count into
the request's own counter (like ``app.llm.usage``) and ``deps.usage_capture`` saves it.
"""

import logging
from collections import Counter
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, date, datetime
from typing import Final, Literal

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db_models import RuleCount

logger = logging.getLogger(__name__)

Rule = Literal[
    # An answer with recipes, read against the rules, and why it was sent back.
    "answers_read", "answers_allergen", "answers_child", "answers_diet",
    # What it ended in, when no try was good.
    "served_off_diet", "gave_up",
    # The menu of the week: asked for, not usable or too late, its dishes, those taken out.
    "menus_asked", "menus_failed", "titles_read", "titles_excluded", "titles_slow",
    # Grams at home whose date falls on a day of a new plan, and those its meals cook by then.
    "spoiling_grams", "spoiling_cooked",
    # A dish offered for one meal, and how often it was one they had just turned down or eaten.
    "dishes_offered", "dishes_again",
    # An answer with a dish that made no sense (services/odd_dishes.py), asked for once more.
    "dishes_odd",
    # A request refused because the household's allowance for the AI was used up.
    "cap_reached",
    # A scan that asked whether it got a name right, and the answers. A meal moved to the next day.
    "names_asked", "names_answered", "meals_moved",
]

_counts: ContextVar[Counter[str] | None] = ContextVar("rule_counts", default=None)


#: Longer than anybody likes to look at a spinner. The admin's label says the number.
LONG_WAIT: Final = 30
#: nginx stops waiting for an answer then (frontend/nginx.conf), so the person saw an error.
_CUT_OFF: Final = 120


def count_wait(counts: Counter[str], surface: str, seconds: float) -> None:
    """How long a person waited for an answer of the AI. ``surface`` as in LlmUsage."""
    if seconds >= _CUT_OFF:
        counts[f"failed.{surface}"] += 1
        return
    counts[f"answered.{surface}"] += 1
    counts[f"seconds.{surface}"] += round(seconds)
    counts[f"slow.{surface}"] += seconds > LONG_WAIT


def count_rule(rule: Rule, times: int = 1) -> None:
    """Outside a request that saves them (a script, a test) nothing is counted."""
    counts = _counts.get()
    if counts is not None and times:
        counts[rule] += times


@contextmanager
def capture_rules() -> Iterator[Counter[str]]:
    counts: Counter[str] = Counter()
    token = _counts.set(counts)
    try:
        yield counts
    finally:
        _counts.reset(token)


async def add_to_today(session: AsyncSession, counts: Mapping[str, int], day: date | None = None) -> None:
    """Add them to today's totals, saved by the caller's own commit."""
    # Sorted, so two requests lock the rows in the same order.
    for rule, times in sorted(counts.items()):
        await session.execute(
            insert(RuleCount).values(day=day or datetime.now(UTC).date(), rule=rule, count=times)
            .on_conflict_do_update(index_elements=["day", "rule"], set_={"count": RuleCount.__table__.c.count + times})  # type: ignore[attr-defined]
        )


async def save_rule_counts(session: AsyncSession, counts: Mapping[str, int], day: date | None = None) -> None:
    """Add them to today's totals. Commits, after the request is done with the session.
    Never raises: the recipe is on its way already, or the request has an error of its own."""
    if not counts:
        return
    try:
        # What the request left uncommitted it did not want kept.
        await session.rollback()
        await add_to_today(session, counts, day)
        await session.commit()
    except Exception as exc:
        # The session is at its end, and closing it rolls back.
        logger.warning("rule_counts_not_saved error=%s", type(exc).__name__)
