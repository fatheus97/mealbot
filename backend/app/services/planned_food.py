"""What the confirmed plans will use of the fridge.

The fridge is what is at home (owner, 2026-12-27). Confirming a plan takes
nothing out of it: a meal still to cook only has a claim on it, worked out here
on every read, and cooking the meal is what uses the food up. So the fridge
screen can be checked against the shelf, and a correction made there reaches
the shopping list at once.

A claim ends when the meal is cooked, its day is over, or its plan is finished,
un-confirmed or deleted. Nothing is stored for it.
"""
import logging
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Final, NamedTuple

from pydantic import BaseModel, ValidationError
from sqlalchemy import or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.food_key import does_as_well, food_key
from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.models.db_models import MealEntry, MealPlan
from app.models.plan_models import FridgeItemDTO, PlannedMeal, StockItemDTO
from app.services.fridge_service import (
    allocate_fifo,
    get_fridge_items,
    group_and_sort_fridge,
    plannable_stock,
)
from app.services.kitchen import HouseholdId

logger = logging.getLogger(__name__)


class PlanOptions(BaseModel):
    """The request field a plan's food depends on, as the plan was made.
    Never its diets: they are health data."""

    include_spices: bool = True


def plan_options(plan_id: int, request_json: str) -> PlanOptions:
    try:
        return PlanOptions.model_validate_json(request_json)
    except ValidationError:
        # The defaults list everything, which is the safe side for a list.
        logger.warning("Plan %d has an unreadable request; its food uses the defaults", plan_id)
        return PlanOptions()


#: How far back the fridge asks about meals nobody marked as cooked. Food
#: bought for an older one is long gone, so marking it would take today's.
PAST_MEALS_DAYS: Final = 14
#: A plan puts an open pack forward when it goes off within this time. Ketchup
#: open for half a year yet is no reason to cook with ketchup.
_OPEN_PACK_MATTERS: Final = timedelta(days=30)


@dataclass(frozen=True)
class MealAhead:
    entry_id: int
    plan_id: int
    meal: PlannedMeal
    options: PlanOptions


async def meals_ahead(
    session: AsyncSession, household_id: HouseholdId, today: date
) -> list[MealAhead]:
    """The meals still to cook: the uncooked ones of every confirmed,
    unfinished plan of the household, from today on (a plan with no date: all of
    them), soonest first. Reads only."""
    # Day N falls on start_date + N - 1.
    day_after = col(MealPlan.start_date) + col(MealEntry.day_index)
    rows = (
        await session.execute(
            select(MealEntry, col(MealPlan.request_json))
            .join(MealPlan, col(MealEntry.meal_plan_id) == col(MealPlan.id))
            .where(
                col(MealPlan.household_id) == household_id,
                # Confirmed: what _visible_to shows every member, so a
                # partner's draft never leaks in.
                col(MealPlan.confirmed_at).is_not(None),
                col(MealPlan.finished_at).is_(None),
                col(MealPlan.kind) == "planned",
                col(MealEntry.cooked_at).is_(None),
                or_(col(MealPlan.start_date).is_(None), day_after > today),
            )
            .order_by(
                day_after.nulls_last(),
                col(MealEntry.meal_plan_id),
                col(MealEntry.day_index),
                col(MealEntry.meal_index),
            )
        )
    ).all()
    options: dict[int, PlanOptions] = {}
    meals: list[MealAhead] = []
    for entry, request_json in rows:
        assert entry.id is not None  # a loaded row has one
        plan = options.get(entry.meal_plan_id)
        if plan is None:
            plan = options[entry.meal_plan_id] = plan_options(entry.meal_plan_id, request_json)
        try:
            meal = PlannedMeal.model_validate_json(entry.meal_json)
        except ValidationError:
            logger.exception("Meal entry %s has unreadable meal_json; it claims no food", entry.id)
            continue
        meals.append(MealAhead(entry_id=entry.id, plan_id=entry.meal_plan_id, meal=meal, options=plan))
    return meals


async def past_uncooked(
    session: AsyncSession, household_id: HouseholdId, today: date
) -> list[tuple[MealEntry, date]]:
    """The meals of the last days of running plans that nobody marked as cooked,
    each with its day, oldest first. They claim nothing any more, but the fridge
    still lists their food. Leftovers never took any."""
    day_after = col(MealPlan.start_date) + col(MealEntry.day_index)
    rows = (
        await session.execute(
            select(MealEntry, col(MealPlan.start_date))
            .join(MealPlan, col(MealEntry.meal_plan_id) == col(MealPlan.id))
            .where(
                col(MealPlan.household_id) == household_id,
                col(MealPlan.confirmed_at).is_not(None),
                col(MealPlan.finished_at).is_(None),
                col(MealPlan.kind) == "planned",
                col(MealEntry.cooked_at).is_(None),
                col(MealEntry.leftover_of_day_index).is_(None),
                day_after <= today,
                day_after > today - timedelta(days=PAST_MEALS_DAYS),
            )
            .order_by(day_after, col(MealEntry.meal_plan_id), col(MealEntry.meal_index))
        )
    ).all()
    return [
        (entry, start + timedelta(days=entry.day_index - 1))
        for entry, start in rows if start is not None  # the date filter left none without
    ]


def food_needs(recipe: PlannedMeal) -> dict[str, float]:
    """The grams ``recipe`` takes of each food, by food_key. No spices: their
    weight is a placeholder."""
    needs: dict[str, float] = {}
    for ing in recipe.ingredients:
        if not ing.is_spice:
            key = food_key(ing.name)
            needs[key] = needs.get(key, 0.0) + ing.quantity_grams
    return needs


async def asked_by_name(session: AsyncSession, household_id: HouseholdId) -> dict[str, float]:
    """The grams the meals ahead ask for of each food, by food_key: what a cook
    now must not take for another food. The meal being cooked is none of them
    any more (cooked_at)."""
    ahead = await meals_ahead(session, household_id, users_today(user_date_var.get()))
    return _all_needs(a.meal for a in ahead)


def _all_needs(meals: Iterable[PlannedMeal]) -> dict[str, float]:
    needs: dict[str, float] = {}
    for meal in meals:
        # A leftover needs nothing of its own: its source meal claims the food.
        for key, grams in ({} if meal.is_leftover else food_needs(meal)).items():
            needs[key] = needs.get(key, 0.0) + grams
    return needs


def in_date_grams(stock: Iterable[StockItemDTO], today: date) -> dict[str, float]:
    """The grams of each food in ``stock``, by food_key, without what is past its date."""
    has: dict[str, float] = {}
    for row in stock:
        if row.expiration_date is None or row.expiration_date >= today:
            key = food_key(row.name)
            has[key] = has.get(key, 0.0) + row.quantity_grams
    return has


def grams_for(has: Mapping[str, float], key: str) -> float:
    """The grams in ``has`` a recipe that asks for the food ``key`` can use."""
    return sum(has.get(k, 0.0) for k in (key, *does_as_well(key)))


def spoils_by_waiting(meal: PlannedMeal, stock: Sequence[StockItemDTO], planned: date, moved: date) -> list[str]:
    """The foods of ``meal`` that are at home in date on the day it was planned
    for and no longer, or not enough of them, on the day it is moved to."""
    before, after = in_date_grams(stock, planned), in_date_grams(stock, moved)
    needs = food_needs(meal)
    return [
        ing.name for ing in meal.ingredients
        if not ing.is_spice
        and grams_for(after, key := food_key(ing.name)) < min(needs[key], grams_for(before, key))
    ]


class AtHome(NamedTuple):
    """What a person says there is of a food: 0 g for none, and how many pieces
    that is when they counted instead of weighing."""
    grams: float = 0.0
    pieces: float | None = None


def as_said(
    stock: Iterable[StockItemDTO], name: str, said: AtHome, today: date
) -> tuple[list[StockItemDTO], float]:
    """``stock`` with exactly ``said`` of the food ``name``, and how many grams
    of it the list had too much (below 0: too little).

    What is too much goes from an open pack, then from the earliest date first,
    as if it had been eaten. What is too little joins the earliest closed row,
    an open one when there is no other, or makes a row without a date; not
    while a row past its date may be the very food they counted, and that row
    stays. Counted pieces weigh in the fridge what they weigh in the recipe, so
    that "4" stays 4 there and is as much as the recipe takes."""
    rows = list(stock)
    mine = [n for n, row in enumerate(rows) if food_key(row.name) == food_key(name) and row.quantity_grams > 0]
    fresh = sorted(
        (n for n in mine if (rows[n].expiration_date or today) >= today),
        key=lambda n: (rows[n].opened_on is None, rows[n].expiration_date or date.max),
    )
    piece = said.grams / said.pieces if said.pieces else None
    if piece:
        for n in fresh:
            row = rows[n]
            if row.unit == "ks" and row.piece_grams:
                rows[n] = row.model_copy(update={
                    "quantity_grams": row.quantity_grams / row.piece_grams * piece, "piece_grams": piece,
                })
    too_much = sum(rows[n].quantity_grams for n in fresh) - said.grams
    if too_much < 0 and not mine:
        rows.append(StockItemDTO(
            name=name, quantity_grams=said.grams, unit="ks" if piece else "g", piece_grams=piece,
        ))
    elif too_much < 0 and len(fresh) == len(mine):
        n = next((n for n in fresh if rows[n].opened_on is None), fresh[0])
        rows[n] = rows[n].model_copy(update={"quantity_grams": rows[n].quantity_grams - too_much})
    left = max(too_much, 0.0)
    for n in fresh:
        drop = min(left, rows[n].quantity_grams)
        left -= drop
        rows[n] = rows[n].model_copy(update={"quantity_grams": rows[n].quantity_grams - drop})
    return rows, too_much


def left_after(
    stock: list[StockItemDTO], meals: Sequence[PlannedMeal], today: date, later: Sequence[PlannedMeal] = ()
) -> list[StockItemDTO]:
    """``stock`` as cooking ``meals`` would leave it: the same rows in the same
    order, each with what is left of it (0 when all of it goes). They take food
    as a cook does (allocate_fifo), nothing past its date and no spices, and
    leave what the ones after them, ``later`` too, ask for by name."""
    by_name = group_and_sort_fridge(stock)
    spoken_for = _all_needs([*meals, *later])
    for meal in meals:
        if not meal.is_leftover:
            for key, grams in food_needs(meal).items():
                spoken_for[key] -= grams
            allocate_fifo(
                by_name, [i for i in meal.ingredients if not i.is_spice], skip_dated_before=today,
                spoken_for=spoken_for,
            )
    left = {i.id: i.quantity_grams for batches in by_name.values() for i in batches}
    return [i.model_copy(update={"quantity_grams": left[i.id]}) for i in stock]


def cooked_before_it_spoils(
    stock: Sequence[StockItemDTO], days: Sequence[Sequence[PlannedMeal]], first: date
) -> tuple[int, int]:
    """Of the food in ``stock`` whose date falls on a day of the plan, the grams its
    meals cook by then, and all of them. ``days``: the meals of each day from ``first``."""
    rows, cooked, all_of_it = list(stock), 0.0, 0.0
    for n, meals in enumerate(days):
        day = first + timedelta(days=n)
        rows = left_after(rows, meals, day, [meal for later in days[n + 1:] for meal in later])
        for had, left in zip(stock, rows, strict=True):
            if had.expiration_date == day:
                all_of_it += had.quantity_grams
                cooked += had.quantity_grams - left.quantity_grams
    return round(cooked), round(all_of_it)


async def with_planned(
    session: AsyncSession, household_id: HouseholdId, items: list[StockItemDTO]
) -> list[FridgeItemDTO]:
    """The fridge as its screen shows it: what is at home, and how much of each
    row the meals ahead will use. ``items`` are the household's stored rows."""
    today = users_today(user_date_var.get())
    ahead = await meals_ahead(session, household_id, today)
    left = left_after(items, [a.meal for a in ahead], today)
    return [
        FridgeItemDTO(**i.model_dump(), planned_grams=i.quantity_grams - rest.quantity_grams)
        for i, rest in zip(items, left, strict=True)
    ]


async def shown_fridge(
    session: AsyncSession, household_id: HouseholdId, need_to_use_enabled: bool
) -> list[FridgeItemDTO]:
    return await with_planned(
        session, household_id, await get_fridge_items(session, household_id, need_to_use_enabled)
    )


async def stock_for_generation(
    session: AsyncSession, household_id: HouseholdId, need_to_use_enabled: bool, *, instead_of: int | None = None,
) -> tuple[list[StockItemDTO], int]:
    """The fridge as a new plan, a regenerate, a repeat's shopping list and Cook
    Now see it: get_fridge_items (so urgency is the one the Fridge shows) minus
    food past its date and what the meals ahead will use, plus the count of
    past-dated rows left out, for the UI (docs/food-storage-design.md, slice 1).

    The food of the meal entry ``instead_of`` is free: another meal takes its place.

    Read-only on purpose. Every fridge writer reads get_fridge_items, never this,
    so the left-out food stays in the fridge: a filtered list passed to
    replace_fridge_items would delete it.

    The open packs come first, the longest open one at the top: the prompts keep
    the order and put them forward (docs/opened-packs.md). A pack that still keeps
    for long does not count as open here, and none does with "use soon" switched
    off."""
    items = await get_fridge_items(session, household_id, need_to_use_enabled)
    today = users_today(user_date_var.get())
    kept, left_out = plannable_stock(items, today)
    ahead = await meals_ahead(session, household_id, today)
    left = [
        i for i in left_after(kept, [a.meal for a in ahead if a.entry_id != instead_of], today) if i.quantity_grams > 0
    ]
    left = [
        i if need_to_use_enabled and (i.expiration_date or today) <= today + _OPEN_PACK_MATTERS
        else i.model_copy(update={"opened_on": None})
        for i in left
    ]
    return sorted(left, key=lambda i: i.opened_on or date.max), left_out
