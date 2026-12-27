"""The foods the nightly job found for names the reviewed table lacks, as the
nutrition endpoint reads them. app/scripts/food_lookup.py writes them."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlmodel import col, select

from app.core.nutrition_reference import Food, all_foods
from app.models.db_models import LearnedFood
from app.services.nutrition import learned_key

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession


async def learned_table(session: AsyncSession) -> dict[tuple[str, str], Food]:
    """Every settled row by its learned_key. A food id a later edition of the
    table no longer has is left out, as if the name had never been matched."""
    # ponytail: the whole table on each read, a few hundred short rows; keep it
    # in memory for some minutes once it holds thousands.
    rows = await session.execute(
        select(LearnedFood.lang, LearnedFood.key, LearnedFood.food).where(
            col(LearnedFood.food).is_not(None), col(LearnedFood.other_food).is_(None),
        )
    )
    found = rows.all()
    foods = all_foods() if found else {}
    return {learned_key(lang, key): foods[food] for lang, key, food in found if food in foods}
