"""The household's one shopping list (Q86, owner feedback 2026-12-18).

What the meals still to cook need and the kitchen lacks: the uncooked meals of
every confirmed, unfinished plan of the household, from today on (a plan with
no date: all of them). A draft is not in it (its own list shows while it is
open), nor a finished plan or a past day. Worked out on every read, so a meal
marked cooked leaves it, food added to the fridge comes off it, and a new plan
adds to it at once.

Confirm already took each meal's fridge food out of the fridge
(``MealEntry.consumed_snapshot_json``). So what a meal holds counts as there for
it, next to the fridge as it is now, and food one plan holds is never counted
for another. The rest are ``compute_shopping_list_from_plan``'s rules: grams,
a leftover needs nothing of its own, pantry staples stay off, spices as the
plan was made, and a stock-only plan buys nothing.
"""
import logging
from dataclasses import dataclass
from datetime import date

from pydantic import BaseModel, TypeAdapter, ValidationError
from sqlalchemy import or_, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.db_models import Household, MealEntry, MealPlan
from app.models.plan_models import (
    PlannedMeal,
    SharedShoppingList,
    SharedTickLine,
    ShoppingListItem,
    SingleDayResponse,
    StockItemDTO,
)
from app.services.fridge_service import get_fridge_items, plannable_stock
from app.services.kitchen import HouseholdId
from app.services.pantry_service import load_staple_keys
from app.services.plan_service import batches_from_entry
from app.utils import compute_shopping_list_from_plan, shopping_item_key

logger = logging.getLogger(__name__)

# Grams: the sums are floats, and one amount summed in another order must not
# read as more.
_EPSILON = 1e-6


class _PlanOptions(BaseModel):
    """The two request fields the list honours, as the plan was made. Never its
    diets: they are health data."""

    include_spices: bool = True
    stock_only: bool = False


class StoredTick(BaseModel):
    """A tick as ``household.shopping_ticks`` keeps it, under the line's key."""

    # The line's amount when it was ticked, as the ticker's list showed it.
    missing_grams: float
    # The meals (MealEntry ids) that needed the line then. A meal needing it
    # now that is not among them was not covered by what went in the basket:
    # a plan confirmed since (its meals are new rows), or a meal edited since
    # to need it.
    meals: list[int]


_TICKS = TypeAdapter(dict[str, StoredTick])


@dataclass(frozen=True)
class SharedList:
    items: list[ShoppingListItem]
    # Per line key: the meals that need it (StoredTick.meals).
    meals: dict[str, set[int]]


def _options(plan_id: int, request_json: str) -> _PlanOptions:
    try:
        return _PlanOptions.model_validate_json(request_json)
    except ValidationError:
        # The defaults list everything, which is the safe side for a list.
        logger.warning("Plan %d has an unreadable request; its list uses the defaults", plan_id)
        return _PlanOptions()


async def shared_shopping_list(
    session: AsyncSession, household_id: HouseholdId, today: date
) -> SharedList:
    """The list as it stands, lines in no promised order. Reads only."""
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
                # Day N falls on start_date + N - 1, so it is today or later
                # exactly when start_date + N is after today.
                or_(
                    col(MealPlan.start_date).is_(None),
                    col(MealPlan.start_date) + col(MealEntry.day_index) > today,
                ),
            )
            # A stable order, so the lines keep theirs between reads.
            .order_by(col(MealEntry.id))
        )
    ).all()

    options: dict[int, _PlanOptions] = {}
    meals: list[PlannedMeal] = []
    held: list[StockItemDTO] = []
    needed_by: dict[str, set[int]] = {}
    for entry, request_json in rows:
        assert entry.id is not None  # a loaded row has one
        plan = options.get(entry.meal_plan_id)
        if plan is None:
            plan = options[entry.meal_plan_id] = _options(entry.meal_plan_id, request_json)
        if plan.stock_only:
            continue
        try:
            meal = PlannedMeal.model_validate_json(entry.meal_json)
        except ValidationError:
            logger.exception("Meal entry %s has unreadable meal_json; left off the list", entry.id)
            continue
        if not plan.include_spices:
            # compute_shopping_list_from_plan's spice rule, per plan: one list
            # holds plans made under either setting.
            meal = meal.model_copy(
                update={"ingredients": [i for i in meal.ingredients if not i.is_spice]}
            )
        meals.append(meal)
        # Empty for a leftover: its food is its source meal's.
        held.extend(
            StockItemDTO(name=batch.name, quantity_grams=batch.quantity_grams)
            for batch in batches_from_entry(entry)
        )
        if not meal.is_leftover:
            for ingredient in meal.ingredients:
                needed_by.setdefault(shopping_item_key(ingredient.name), set()).add(entry.id)

    fridge, _left_out = plannable_stock(await get_fridge_items(session, household_id), today)
    items = compute_shopping_list_from_plan(
        [SingleDayResponse(meals=meals)],
        fridge + held,
        staples=await load_staple_keys(session, household_id),
    )
    return SharedList(items=items, meals=needed_by)


async def stored_ticks(session: AsyncSession, household_id: HouseholdId) -> dict[str, StoredTick]:
    raw = (
        await session.execute(
            select(col(Household.shopping_ticks)).where(col(Household.id) == household_id)
        )
    ).scalar_one()
    try:
        return _TICKS.validate_python(raw)
    except ValidationError:
        # Shown unticked, which never hides anything to buy; the next tick
        # writes a good one.
        logger.exception("Household %s has unreadable shopping ticks", household_id)
        return {}


def live_ticks(shared: SharedList, ticks: dict[str, StoredTick]) -> dict[str, StoredTick]:
    """The ticks that still cover their line: it is on the list, needs no more
    than the tick saw, and only meals that needed it then need it now. So a new
    plan needing a ticked line shows it unticked, even when the line left the
    list in between (cooked, or the fridge had it) and came back smaller."""
    live: dict[str, StoredTick] = {}
    for item in shared.items:
        key = shopping_item_key(item.name)
        tick = ticks.get(key)
        # Every line has a meal; one without would be a bug, so its tick is
        # not trusted.
        needed_by = shared.meals.get(key)
        if (
            tick is not None
            and needed_by
            and item.quantity_grams <= tick.missing_grams + _EPSILON
            and needed_by <= set(tick.meals)
        ):
            live[key] = tick
    return live


def apply_lines(
    shared: SharedList, ticks: dict[str, StoredTick], lines: list[SharedTickLine]
) -> dict[str, StoredTick]:
    """``ticks`` (the live ones) with ``lines`` applied, in order. A tick on a
    line the list no longer holds (a partner cooked its meal meanwhile) is
    skipped: nothing is left to buy, and the answer shows the list as it is."""
    on_list = {shopping_item_key(i.name) for i in shared.items}
    out = dict(ticks)
    for line in lines:
        key = shopping_item_key(line.name)
        if not line.ticked:
            out.pop(key, None)
        elif key in on_list and key in shared.meals:
            out[key] = StoredTick(
                missing_grams=line.quantity_grams, meals=sorted(shared.meals[key])
            )
    return out


def shared_response(shared: SharedList, live: dict[str, StoredTick]) -> SharedShoppingList:
    return SharedShoppingList(
        items=shared.items,
        ticked=[i.name for i in shared.items if shopping_item_key(i.name) in live],
    )


async def save_ticks(
    session: AsyncSession, household_id: HouseholdId, ticks: dict[str, StoredTick]
) -> None:
    """Staged; the caller holds lock_kitchen and commits."""
    await session.execute(
        update(Household)
        .where(col(Household.id) == household_id)
        .values(shopping_ticks={key: tick.model_dump() for key, tick in ticks.items()})
    )
