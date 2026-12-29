"""Food names our table lacks, and what people say of a name it gave
(docs/food-names.md, "Names the table does not know").

A scan keeps the names it does not know here with how often they came up, the
owner decides them in the admin, and from then on they work like a row of the
table. A person who scans is asked about at most one name, and the answer is only
counted: it changes nothing for anybody until the owner looks.

The name of a food and nothing about who bought it: no account, household or scan.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING, Final, NamedTuple

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlmodel import col

from app.core.dietary import Allergen
from app.core.food_key import food_key
from app.core.meal_types import MealType
from app.core.shelf_names import LANGUAGE_CODE, in_table, shelf_name
from app.models.db_models import LearnedName
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.allergen_screen import edit_warnings

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from sqlalchemy.ext.asyncio import AsyncSession

#: Enough people said so; nobody is asked about this name again.
ENOUGH_ANSWERS: Final = 3
#: A name nobody decided and no scan has seen for this long goes.
FORGET_DAYS: Final = 365


class Question(NamedTuple):
    """The one name of a scan a person is asked about: ``read`` became ``shelf``,
    or is new to us and stays as it is (the two are equal)."""

    read: str
    shelf: str


async def decided_names(session: AsyncSession, language: str) -> dict[str, str]:
    """What the owner decided: name to name in the fridge. A name he said is no
    food stays as the scan read it."""
    # ponytail: the whole list on each scan, a few hundred short rows; keep it in
    # memory for some minutes once it holds thousands.
    rows = await session.execute(
        select(col(LearnedName.name), col(LearnedName.shelf)).where(
            col(LearnedName.lang) == LANGUAGE_CODE.get(language, ""), col(LearnedName.decided_at).is_not(None),
        )
    )
    return {name: shelf or name for name, shelf in rows.all()}


def _open(read: Sequence[str], decided: Mapping[str, str]) -> list[str]:
    """The names of a scan the owner has not decided, in any spelling of his."""
    done = {food_key(name) for name in decided}
    return list(dict.fromkeys(n for name in read if (n := name.strip().lower()) and food_key(n) not in done))


async def note_unknown(
    session: AsyncSession, language: str, read: Sequence[str], decided: Mapping[str, str], today: date
) -> None:
    """Count the names of one scan that neither the table nor the owner knows."""
    lang = LANGUAGE_CODE.get(language)
    if lang is None:
        return
    # In one order, so that two scans at once cannot wait for each other's rows.
    unknown = sorted(n for n in _open(read, decided) if not in_table(n, language))
    if unknown:
        await session.execute(
            insert(LearnedName)
            .values([{"lang": lang, "name": n, "seen": 1, "first_seen_on": today, "last_seen_on": today} for n in unknown])
            .on_conflict_do_update(
                constraint="uq_learnedname_lang_name",
                set_={"seen": col(LearnedName.seen) + 1, "last_seen_on": today},
            )
        )
    await session.execute(delete(LearnedName).where(
        col(LearnedName.decided_at).is_(None), col(LearnedName.last_seen_on) < today - timedelta(days=FORGET_DAYS),
    ))


async def question_for(
    session: AsyncSession, language: str, read: Sequence[str], decided: Mapping[str, str]
) -> Question | None:
    """The name of this scan it is most use to ask about: one nobody knows before
    one our table changed, the most seen first. None once everything is settled."""
    lang = LANGUAGE_CODE.get(language)
    names = _open(read, decided)
    if lang is None or not names:
        return None
    rows = await session.execute(
        select(col(LearnedName.name), col(LearnedName.seen), col(LearnedName.good) + col(LearnedName.bad))
        .where(col(LearnedName.lang) == lang, col(LearnedName.name).in_(names))
    )
    known = {name: (seen, answers) for name, seen, answers in rows.all()}
    asked = [n for n in names if known.get(n, (0, 0))[1] < ENOUGH_ANSWERS]
    unknown = [n for n in asked if not in_table(n, language)]
    if unknown:
        best = max(unknown, key=lambda n: known.get(n, (0, 0))[0])
        return Question(best, best)
    renamed = next((n for n in asked if shelf_name(n, None, language) != n), None)
    return Question(renamed, shelf_name(renamed, None, language)) if renamed else None


async def count_answer(session: AsyncSession, language: str, name: str, *, good: bool, today: date) -> None:
    """One person's yes or no. Only for a name a scan could have asked about; any
    other is dropped, so nobody can fill the list with words of their own."""
    lang = LANGUAGE_CODE.get(language)
    name = name.strip().lower()
    if lang is None:
        return
    column = col(LearnedName.good) if good else col(LearnedName.bad)
    counted = await session.execute(
        update(LearnedName).where(col(LearnedName.lang) == lang, col(LearnedName.name) == name)
        .values({column: column + 1}).returning(col(LearnedName.id))
    )
    if counted.first() is None and shelf_name(name, None, language) != name:
        await session.execute(
            insert(LearnedName)
            .values(lang=lang, name=name, first_seen_on=today, last_seen_on=today, good=int(good), bad=int(not good))
            .on_conflict_do_update(constraint="uq_learnedname_lang_name", set_={"good" if good else "bad": column + 1})
        )


async def to_decide(session: AsyncSession, limit: int) -> tuple[list[LearnedName], int]:
    """The queue: names nobody knows and names somebody said are wrong, those with
    the most noes first, then the most seen. And how many there are."""
    waiting = (
        col(LearnedName.decided_at).is_(None),
        or_(col(LearnedName.seen) > 0, col(LearnedName.bad) > 0),
    )
    rows = await session.execute(
        select(LearnedName).where(*waiting)
        .order_by(col(LearnedName.bad).desc(), col(LearnedName.seen).desc(), col(LearnedName.id)).limit(limit)
    )
    total = await session.scalar(select(func.count()).select_from(LearnedName).where(*waiting))
    return list(rows.scalars()), total or 0


def _allergens(name: str) -> set[str]:
    meal = PlannedMeal(
        name="x", meal_type=MealType.DINNER, steps=[], ingredients=[IngredientAmount(name=name, quantity_grams=1)],
    )
    return {warning.label for warning in edit_warnings(meal, list(Allergen))}


def hidden_allergens(name: str, shelf: str) -> list[str]:
    """What the exact name says and the new one would not: recipes are screened by
    the name in the fridge."""
    return sorted(_allergens(name) - _allergens(shelf))


def decide(row: LearnedName, shelf: str | None) -> None:
    """The owner's word on a name; None says it is no food."""
    row.shelf = shelf
    row.decided_at = datetime.now(UTC)
