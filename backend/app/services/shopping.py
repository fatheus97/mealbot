"""The household's one shopping list (Q86, owner feedback 2026-12-18).

What the meals still to cook need and the kitchen lacks: the uncooked meals of
every confirmed, unfinished plan of the household, from today on (a plan with
no date: all of them). A draft is not in it (while it is open, Nákup shows
what confirming it would add: ``draft_shopping_list``), nor a finished plan or
a past day. Worked out on every read, so a meal
marked cooked leaves it, food added to the fridge comes off it, and a new plan
adds to it at once.

Confirm already took each meal's fridge food out of the fridge
(``MealEntry.consumed_snapshot_json``). So what a meal holds counts as there for
it, next to the fridge as it is now, under the fridge's date rule, and food one
plan holds is never counted for another. The rest are
``compute_shopping_list_from_plan``'s rules: grams, a leftover needs nothing of
its own, pantry staples stay off, spices as the plan was made, and a
stock-only plan buys nothing.

A tick says what went into the basket for which meals. It covers its line only
while nothing has outgrown it (``live_ticks``), and it ends when food reaching
the kitchen takes its line off the list (``prune_ticks``).
"""
import logging
from dataclasses import dataclass
from datetime import date

from pydantic import BaseModel, TypeAdapter, ValidationError
from sqlalchemy import or_, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.food_key import food_key
from app.models.db_models import Household, MealEntry, MealPlan
from app.models.plan_models import (
    ConsumedBatch,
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
from app.utils import compute_shopping_list_from_plan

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
    """A tick as ``household.shopping_ticks`` keeps it, under its line's name
    in lower case (``stored_ticks`` reads it by food_key)."""

    # What went into the basket: the line's amount when it was ticked, as the
    # ticker's list showed it, never more than the line itself.
    missing_grams: float
    # The meals (MealEntry ids) that needed the line then, each with how much
    # of it the meal lacked (its need less what it took at confirm). A meal
    # needing the line now that is not among them was not covered: a plan
    # confirmed since (its meals are new rows), or a meal edited since to need
    # it. A meal among them that no longer needs it (cooked, edited, past) is
    # taken to have used its share: of the loose fridge food first, which the
    # line already left out (what they lacked together less missing_grams),
    # then of the basket.
    meals: dict[int, float]


_TICKS = TypeAdapter(dict[str, StoredTick])
_BATCHES = TypeAdapter(list[ConsumedBatch])


@dataclass(frozen=True)
class SharedList:
    items: list[ShoppingListItem]
    # Per line key: the meals that need it and how much each lacks
    # (StoredTick.meals).
    meals: dict[str, dict[int, float]]


def _options(plan_id: int, request_json: str) -> _PlanOptions:
    try:
        return _PlanOptions.model_validate_json(request_json)
    except ValidationError:
        # The defaults list everything, which is the safe side for a list.
        logger.warning("Plan %d has an unreadable request; its list uses the defaults", plan_id)
        return _PlanOptions()


def _held(entry: MealEntry, today: date) -> list[ConsumedBatch]:
    """The food a meal took at confirm that still counts: in date, as the
    fridge's own (plannable_stock). Nothing when the record is missing or
    unreadable: plan_service.batches_from_entry rebuilds the whole recipe then,
    which here would hide the meal's own needs and cover other plans with food
    nobody may have."""
    if entry.leftover_of_day_index is not None or not entry.consumed_snapshot_json:
        return []
    try:
        batches = _BATCHES.validate_json(entry.consumed_snapshot_json)
    except ValidationError:
        logger.exception("Meal entry %s has an unreadable consumed snapshot; it holds nothing", entry.id)
        return []
    return [b for b in batches if b.expiration_date is None or b.expiration_date >= today]


@dataclass(frozen=True)
class _Planned:
    """What the shared list is worked out from: the meals still to cook, the
    food they took at confirm, and what each lacks (SharedList.meals)."""

    meals: list[PlannedMeal]
    held: list[StockItemDTO]
    lacking: dict[str, dict[int, float]]


def _without_spices(meal: PlannedMeal) -> PlannedMeal:
    # compute_shopping_list_from_plan's spice rule, per plan: one list holds
    # plans made under either setting.
    return meal.model_copy(update={"ingredients": [i for i in meal.ingredients if not i.is_spice]})


async def _planned(session: AsyncSession, household_id: HouseholdId, today: date) -> _Planned:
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
    lacking: dict[str, dict[int, float]] = {}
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
            meal = _without_spices(meal)
        meals.append(meal)
        batches = _held(entry, today)
        held.extend(
            StockItemDTO(name=b.name, quantity_grams=b.quantity_grams, expiration_date=b.expiration_date)
            for b in batches
        )
        if meal.is_leftover:
            continue
        need: dict[str, float] = {}
        for ingredient in meal.ingredients:
            key = food_key(ingredient.name)
            need[key] = need.get(key, 0.0) + ingredient.quantity_grams
        for b in batches:
            key = food_key(b.name)
            if key in need:
                need[key] -= b.quantity_grams
        for key, grams in need.items():
            # A meal that took all it needs at confirm adds nothing to the
            # line, so it does not end a tick on it either.
            if grams > _EPSILON:
                lacking.setdefault(key, {})[entry.id] = grams
    return _Planned(meals=meals, held=held, lacking=lacking)


async def _kitchen_stock(
    session: AsyncSession, household_id: HouseholdId, today: date
) -> tuple[list[StockItemDTO], frozenset[str]]:
    """The fridge food a meal can count on today, and the staples."""
    fridge, _left_out = plannable_stock(await get_fridge_items(session, household_id), today)
    return fridge, await load_staple_keys(session, household_id)


async def shared_shopping_list(
    session: AsyncSession, household_id: HouseholdId, today: date
) -> SharedList:
    """The list as it stands. Reads only."""
    planned = await _planned(session, household_id, today)
    fridge, staples = await _kitchen_stock(session, household_id, today)
    items = compute_shopping_list_from_plan(
        [SingleDayResponse(meals=planned.meals)], fridge + planned.held, staples=staples
    )
    return SharedList(items=items, meals=planned.lacking)


async def draft_shopping_list(
    session: AsyncSession,
    household_id: HouseholdId,
    today: date,
    *,
    plan_id: int,
    request_json: str,
    days: list[SingleDayResponse],
) -> list[ShoppingListItem]:
    """What confirming a draft would add to the shared list (B9): the list
    worked out with the draft's meals in it, less the list without them. Fridge
    food the confirmed plans need is not the draft's: confirm would take it,
    and their need would come back on the list. Spices and stock-only as the
    draft was made. Reads only."""
    options = _options(plan_id, request_json)
    if options.stock_only:
        return []
    meals = [meal for day in days for meal in day.meals]
    if not options.include_spices:
        meals = [_without_spices(meal) for meal in meals]
    planned = await _planned(session, household_id, today)
    fridge, staples = await _kitchen_stock(session, household_id, today)
    stock = fridge + planned.held
    without = {
        food_key(i.name): i.quantity_grams
        for i in compute_shopping_list_from_plan(
            [SingleDayResponse(meals=planned.meals)], stock, staples=staples
        )
    }
    added: list[ShoppingListItem] = []
    for item in compute_shopping_list_from_plan(
        [SingleDayResponse(meals=planned.meals + meals)], stock, staples=staples
    ):
        grams = item.quantity_grams - without.get(food_key(item.name), 0.0)
        if grams > _EPSILON:
            added.append(item.model_copy(update={"quantity_grams": grams}))
    return added


async def stored_ticks(session: AsyncSession, household_id: HouseholdId) -> dict[str, StoredTick]:
    """The household's ticks by food_key. Two ticks of one food, stored when
    its spellings were two lines, are one tick on the line that adds them up."""
    raw = (
        await session.execute(
            select(col(Household.shopping_ticks)).where(col(Household.id) == household_id)
        )
    ).scalar_one()
    try:
        stored = _TICKS.validate_python(raw)
    except ValidationError:
        # Shown unticked, which never hides anything to buy; the next tick
        # writes a good one.
        logger.exception("Household %s has unreadable shopping ticks", household_id)
        return {}
    ticks: dict[str, StoredTick] = {}
    for name, tick in stored.items():
        key = food_key(name)
        if (other := ticks.get(key)) is not None:
            tick = StoredTick(
                missing_grams=other.missing_grams + tick.missing_grams,
                meals={
                    meal: other.meals.get(meal, 0.0) + tick.meals.get(meal, 0.0)
                    for meal in other.meals | tick.meals
                },
            )
        ticks[key] = tick
    return ticks


def ticks_by_line(shared: SharedList, ticks: dict[str, StoredTick]) -> dict[str, StoredTick]:
    """``ticks`` under their lines' names in lower case: how they are stored
    and exported. A food_key is neither for reading nor fixed, it changes with
    the rules and the table behind it."""
    return {
        item.name.lower(): ticks[key] for item in shared.items if (key := food_key(item.name)) in ticks
    }


def _covers(item: ShoppingListItem, tick: StoredTick, needed_by: dict[int, float]) -> bool:
    if not needed_by or not needed_by.keys() <= tick.meals.keys():
        return False
    # The meals gone from the line used the loose fridge food of that time
    # first, as a cook does, then the basket.
    used = sum(grams for meal, grams in tick.meals.items() if meal not in needed_by)
    loose = max(0.0, sum(tick.meals.values()) - tick.missing_grams)
    return item.quantity_grams <= tick.missing_grams - max(0.0, used - loose) + _EPSILON


def live_ticks(shared: SharedList, ticks: dict[str, StoredTick]) -> dict[str, StoredTick]:
    """The ticks that still cover their line: it is on the list, only meals
    that needed it then need it now, and it needs no more than the basket
    holds for the meals still to cook. So a new plan needing a ticked line
    shows it unticked, and so does a meal cooked with the basket's food when
    another then needs more."""
    live: dict[str, StoredTick] = {}
    for item in shared.items:
        key = food_key(item.name)
        tick = ticks.get(key)
        # Every line has a meal; one without would be a bug, so its tick is
        # not trusted.
        if tick is not None and _covers(item, tick, shared.meals.get(key, {})):
            live[key] = tick
    return live


def apply_lines(
    shared: SharedList, ticks: dict[str, StoredTick], lines: list[SharedTickLine]
) -> dict[str, StoredTick]:
    """``ticks`` (the live ones) with ``lines`` applied, in order. A tick on a
    line the list no longer holds (a partner cooked its meal meanwhile) is
    skipped: nothing is left to buy, and the answer shows the list as it is.
    A tick never covers more than the line needs now, whatever amount the
    client sent."""
    amounts = {food_key(i.name): i.quantity_grams for i in shared.items}
    out = dict(ticks)
    for line in lines:
        key = food_key(line.name)
        if not line.ticked:
            out.pop(key, None)
        elif key in amounts and shared.meals.get(key):
            out[key] = StoredTick(
                missing_grams=min(line.quantity_grams, amounts[key]), meals=shared.meals[key]
            )
    return out


def shared_response(shared: SharedList, live: dict[str, StoredTick]) -> SharedShoppingList:
    return SharedShoppingList(
        items=shared.items,
        ticked=[i.name for i in shared.items if food_key(i.name) in live],
    )


async def save_ticks(
    session: AsyncSession, household_id: HouseholdId, shared: SharedList, ticks: dict[str, StoredTick]
) -> None:
    """``ticks``, of ``shared``'s lines. Staged; the caller holds lock_kitchen and commits."""
    await session.execute(
        update(Household)
        .where(col(Household.id) == household_id)
        .values(shopping_ticks={
            name: tick.model_dump(mode="json") for name, tick in ticks_by_line(shared, ticks).items()
        })
    )


async def prune_ticks(session: AsyncSession, household_id: HouseholdId, today: date) -> None:
    """Keep only the ticks that still cover their line. The fridge's and the
    staples' writers call it after writing, under their lock_kitchen: food
    reaching the kitchen (a scan, a manual add, a new staple) takes its line
    off the list, and the basket the tick stood for is then in the fridge. Kept,
    the tick would cover the line again when it came back (the food eaten, or
    past its date) and hide food nobody has. Staged, like save_ticks."""
    ticks = await stored_ticks(session, household_id)
    if not ticks:
        return
    shared = await shared_shopping_list(session, household_id, today)
    live = live_ticks(shared, ticks)
    if live != ticks:
        await save_ticks(session, household_id, shared, live)
