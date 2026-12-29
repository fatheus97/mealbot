"""Dishes of the household's cookbook put into a new plan as they are.

The cookbook holds only what they liked. A dish they have not had for a while
takes a meal of the plan, with no model asked for it. The fridge has no say: what
is missing goes on the shopping list like for any other meal.
"""

import asyncio
import logging
import random
import re
from collections.abc import Collection, Mapping, Sequence
from datetime import date, timedelta
from typing import Final, NamedTuple

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlmodel import col

from app.core.ages import SMALL_CHILD, UNDER_THREE, AgeBand
from app.core.diet_foods import allergens_of, is_off_the_diet
from app.core.dietary import Allergen, DietType
from app.core.meal_types import MealType
from app.models.db_models import MealEntry, MealPlan
from app.models.plan_models import MealPlanRequest, PlannedMeal
from app.services.allergen_screen import (
    edit_warnings,
    is_english_language,
    label_free_from_products,
    screen_meals_for_allergens,
)
from app.services.health_consent import merged_request_json, plan_health_rows
from app.services.infant_screen import screen_meals_for_infant
from app.services.kitchen import HouseholdId
from app.services.week_outline import may_be_eaten

logger = logging.getLogger(__name__)

#: Days before a dish comes back: a quick one sooner than one that takes an
#: afternoon. A recipe that does not say how long it takes counts as long.
_QUICK_MINUTES: Final = 30
_QUICK_REST: Final = timedelta(days=14)
_LONG_REST: Final = timedelta(days=28)
#: Of all meals of the plan; the rest stay new dishes.
_SHARE: Final = 3
#: ponytail: the newest ones only, checked one by one. Sort by the last time in
#: SQL if a cookbook ever outgrows it.
_MOST_READ: Final = 200

#: What a meal of the plan takes besides its own type. Lunch and dinner swap; a
#: meal somebody asked for as light, hot or cold stays that.
_ALSO: Final[Mapping[MealType, frozenset[MealType]]] = {
    MealType.BREAKFAST: frozenset({MealType.SWEET_BREAKFAST, MealType.SAVORY_BREAKFAST}),
    MealType.LUNCH: frozenset({
        MealType.LIGHT_LUNCH, MealType.MAIN_COURSE, MealType.DINNER, MealType.HOT_DINNER,
    }),
    MealType.DINNER: frozenset({
        MealType.LUNCH, MealType.MAIN_COURSE, MealType.HOT_DINNER, MealType.COLD_DINNER,
    }),
    MealType.MAIN_COURSE: frozenset({MealType.HOT_DINNER}),
    MealType.HOT_DINNER: frozenset({MealType.MAIN_COURSE}),
}

#: Letters only Czech has here: the app writes recipes in Czech or English, and a
#: recipe cooked right away is stored without its language.
_CZECH: Final = re.compile("[ěščřžůťďň]", re.IGNORECASE)


#: Diets a dish need not have been written for: one restricts nothing, and the
#: other two are one allergen each, which the recipe itself is screened for.
_SETTLED: Final = frozenset({DietType.BALANCED, DietType.GLUTEN_FREE, DietType.DAIRY_FREE})

#: A wish for a cuisine shapes several dishes of the week, not each of them
#: (week_outline.jinja, rule 4), so a favourite can stand beside those. Any other
#: wish ("light", "bez masa") may be about every meal.
_CUISINE: Final = re.compile(
    r"(?:(?:[čc]esk|slovensk|italsk|asijsk|indick|mexick|st[řr]edomo[řr]sk|[řr]eck|francouzsk|[šs]pan[ěe]lsk|thajsk|"
    r"japonsk|[čc][íi]nsk|korejsk|vietnamsk|tureck|americk)\w{1,2}|czech|slovak|italian|asian|indian|mexican|"
    r"mediterranean|greek|french|spanish|thai|japanese|chinese|korean|vietnamese|turkish|american)"
    r"(?: (?:kuchyn\w*|j[íi]dl\w*|klasik\w*|cuisine|food|dishes|classics))?",
)


class Favourite(NamedTuple):
    meal: PlannedMeal
    #: Meals it was cooked for: 2 = its amounts and steps make tomorrow's lunch too.
    portions: int
    #: The last day they had it or have it planned; None = never cooked.
    last: date | None
    #: The request it was written for; None = a recipe cooked right away, which is
    #: saved without it.
    made_for: MealPlanRequest | None = None


def _plain(words: str) -> str:
    return " ".join(words.casefold().split())


def _wishes(req: MealPlanRequest | None) -> set[tuple[str, str]]:
    """What a finished recipe cannot be checked for, or not for sure: names do not
    say that a trout is a fish somebody avoids, nor that a dish is low in FODMAPs."""
    if req is None:
        return set()
    return {
        *(("diet", diet.value) for diet in req.diet_types if diet not in _SETTLED),
        # Little salt, nothing hot, no ham: asked of the model, read by no check.
        *((("child", "under five"),) if req.youngest in SMALL_CHILD else ()),
        *((("child", "under three"),) if req.youngest in UNDER_THREE else ()),
        *((("child", "baby"),) if req.youngest == AgeBand.BABY else ()),
        *(("avoid", food) for food in map(_plain, req.avoid_ingredients)),
        *(("wish", wish) for wish in map(_plain, req.taste_preferences) if not _CUISINE.fullmatch(wish)),
        # The only allergen that no check of a recipe finds (allergen_screen).
        *(("allergen", allergen.value) for allergen in req.allergens if allergen == Allergen.SULPHITES),
    }


def _may_be_served(dish: Favourite, req: MealPlanRequest) -> bool:
    """Whether a dish suits whoever eats now: written for everything they ask for
    now, not changed since, and clean by its names."""
    meal, then = dish.meal, dish.made_for
    if not meal.ingredients or not meal.steps or _wishes(req) - _wishes(then if meal.as_generated else None):
        return False
    names = [meal.name, *(i.name for i in meal.ingredients)]
    if then is not None:
        if then.language.strip().casefold() != req.language.strip().casefold():
            return False
    elif (_CZECH.search(" ".join((*names, *meal.steps))) is None) != is_english_language(req.language):
        return False
    if not all(may_be_eaten(name, req) for name in names):
        return False
    if any(is_off_the_diet(i.name_en or "", req.diet_types) for i in meal.ingredients):
        return False
    if screen_meals_for_infant([meal], language=req.language, youngest=req.youngest):
        return False
    allergens = sorted({*req.allergens, *allergens_of(req.diet_types)})
    # The second one too: it reads the steps in Czech, which an edit may have put
    # food into that is no ingredient.
    return not (screen_meals_for_allergens([meal], allergens, language=req.language) or edit_warnings(meal, allergens))


async def favourites(session: AsyncSession, household_id: HouseholdId, people: int) -> list[Favourite]:
    """The cookbook's dishes for this many people.

    Only for as many: every step says its amounts, so multiplying the ingredients
    would leave the steps wrong (see leftovers.portions_for_day)."""
    leftover = aliased(MealEntry)
    makes = (
        select(func.count())
        .where(
            col(leftover.meal_plan_id) == col(MealEntry.meal_plan_id),
            col(leftover.leftover_of_day_index) == col(MealEntry.day_index),
            col(leftover.leftover_of_meal_index) == col(MealEntry.meal_index),
        )
        .scalar_subquery()
    )
    rows = (await session.execute(
        select(col(MealEntry.name), col(MealEntry.meal_json), makes, MealPlan)
        .join(MealPlan, col(MealPlan.id) == col(MealEntry.meal_plan_id))
        .where(
            col(MealEntry.household_id) == household_id,
            col(MealEntry.is_favorite).is_(True),
            col(MealEntry.leftover_of_day_index).is_(None),
            col(MealPlan.people_count) == people,
        )
        .order_by(col(MealEntry.id).desc())
        .limit(_MOST_READ)
    )).all()
    if not rows:
        return []
    last: dict[str, date] = {}
    for name, cooked, day_index, start, kind, created in (await session.execute(
        select(
            col(MealEntry.name), col(MealEntry.cooked_at), col(MealEntry.day_index),
            col(MealPlan.start_date), col(MealPlan.kind), col(MealEntry.created_at),
        )
        .join(MealPlan, col(MealPlan.id) == col(MealEntry.meal_plan_id))
        .where(col(MealEntry.household_id) == household_id, col(MealEntry.name).in_({row[0] for row in rows}))
    )).all():
        if cooked is not None:
            had = cooked.date()
        elif kind == "cook_now":
            continue  # saved for later, never cooked
        else:  # planned: nobody marks every meal
            had = start + timedelta(days=day_index - 1) if start else created.date()
        last[name] = max(had, last.get(name, had))
    health = await plan_health_rows(session, [plan.id for *_, plan in rows if plan.id is not None])
    found: dict[str, Favourite] = {}
    for name, stored, fed, plan in rows:
        try:
            meal = PlannedMeal.model_validate_json(stored)
            made_for = None if plan.kind == "cook_now" else MealPlanRequest.model_validate_json(
                merged_request_json(plan, health.get(plan.id or 0, [])),
            )
        except ValidationError:
            logger.warning("A cookbook recipe no longer parses, leaving it out of the plan")
            continue
        found.setdefault(name, Favourite(meal, 1 + fed, last.get(name), made_for))
    return list(found.values())


def place_favourites(
    dishes: Sequence[Favourite],
    req: MealPlanRequest,
    layouts: Sequence[list[str] | None],
    portions: Sequence[Sequence[int]],
    taken: Collection[tuple[int, int]],
    first_day: date,
) -> dict[tuple[int, int], PlannedMeal]:
    """Which (day, slot) of the plan gets which dish: at most one a day and a
    third of all meals, none on a slot ``taken`` and none too soon after the last
    time. In any order, or a plan made again would always have the same ones.
    ``portions``: how many meals each slot's dish has to make. A day without meal
    types gets none, as it gets no leftovers: nobody knows its lunch."""
    free = {
        (d, i): MealType(slot) for d, layout in enumerate(layouts) for i, slot in enumerate(layout or ())
        if (d, i) not in taken
    }
    most = sum(len(layout or ()) for layout in layouts) // _SHARE
    placed: dict[tuple[int, int], PlannedMeal] = {}
    for favourite in random.sample(dishes, len(dishes)):
        meal, makes, last, _ = favourite
        if len(placed) == most:
            break
        quick = meal.total_time_minutes is not None and meal.total_time_minutes <= _QUICK_MINUTES
        rest = _QUICK_REST if quick else _LONG_REST
        fits = [
            (d, i) for (d, i), slot in free.items()
            if (meal.meal_type == slot or meal.meal_type in _ALSO.get(slot, ()))
            and portions[d][i] == makes
            and (last is None or first_day + timedelta(days=d) - last >= rest)
            and d not in {day for day, _ in placed}
        ]
        if not fits or not _may_be_served(favourite, req):
            continue
        cell = random.choice(fits)
        dish = meal.model_copy(deep=True, update={
            "meal_type": free[cell], "from_cookbook": True, "from_home": False, "home_asked": False,
            "added": False, "tried": [],
            "generated_by": None,  # no model wrote it for this plan
            "meal_type_label": meal.meal_type_label if meal.meal_type == free[cell] else "",
        })
        label_free_from_products(
            [dish], sorted({*req.allergens, *allergens_of(req.diet_types)}),
            language=req.language, owned=[item.name for item in req.stock_items],
        )
        placed[cell] = dish
    return placed


async def dishes_from_cookbook(
    session: AsyncSession,
    household_id: HouseholdId,
    req: MealPlanRequest,
    layouts: Sequence[list[str] | None],
    portions: Sequence[Sequence[int]],
    taken: Collection[tuple[int, int]],
    first_day: date,
) -> dict[tuple[int, int], PlannedMeal]:
    dishes = await favourites(session, household_id, req.people_count)
    if not dishes:
        return {}
    # Reading a recipe for allergens takes some ms each: off the event loop.
    return await asyncio.to_thread(place_favourites, dishes, req, layouts, portions, taken, first_day)
