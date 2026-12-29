"""What was left of a cooked meal: marked by whoever cooked, shown until it is eaten.

Not a planned leftover (services/leftovers.py), which is a meal of the plan with
food of its own. A rest changes no plan and no portions; planning does not count
with it.
"""

import re
import unicodedata
from datetime import date, timedelta
from typing import Final

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.db_models import MealEntry, MealPlan
from app.models.plan_models import PlannedMeal, Rest
from app.services.kitchen import HouseholdId

#: The days the app already gives for leftovers (storage.leftoversFridge: SZÚ,
#: Ministry of Agriculture, FSA).
_DAYS: Final = 2
_DAYS_WITH_RICE: Final = 1
_RICE: Final = re.compile(
    r"\b(?:r[yý][žż](?!ov)\w*|risott?\w*|rizot\w*|basmati|arborio|carnaroli"
    r"|rice(?! (?:vinegar|noodle|paper|flour|wine|milk|starch|syrup)))\b",
    re.IGNORECASE,
)


def eat_by(entry: MealEntry, plan: MealPlan, today: date, *, cooked_today: bool = False) -> date:
    """The last day to eat what is left of ``entry`` from the fridge. Counted from
    the earliest day it can have been cooked: a meal marked late is no fresher,
    unless they say it was cooked only today."""
    days = [today]
    if entry.cooked_at is not None:
        days.append(entry.cooked_at.date())
    if plan.kind == "planned" and plan.start_date is not None and not cooked_today:
        days.append(plan.start_date + timedelta(days=entry.day_index - 1))
    try:
        foods = PlannedMeal.model_validate_json(entry.meal_json).ingredients
        names = [entry.name, *(f"{food.name} {food.name_en or ''}" for food in foods)]
        rice = any(_RICE.search(unicodedata.normalize("NFC", name)) for name in names)
    except ValidationError:  # a row from before some field: the shorter time
        rice = True
    return min(days) + timedelta(days=_DAYS_WITH_RICE if rice else _DAYS)


async def rests_of(session: AsyncSession, household_id: HouseholdId) -> list[Rest]:
    """What is left at home, first what has to go first, the freezer last."""
    entries = (
        await session.execute(
            select(MealEntry)
            .where(col(MealEntry.household_id) == household_id, col(MealEntry.rest_portions).is_not(None))
            .order_by(col(MealEntry.rest_until).asc().nulls_last(), col(MealEntry.id))
        )
    ).scalars()
    return [
        Rest(meal_entry_id=entry.id, name=entry.name, portions=entry.rest_portions, until=entry.rest_until)
        for entry in entries if entry.id is not None and entry.rest_portions is not None
    ]
