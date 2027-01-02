"""The household's one shopping list (Q86, owner feedback 2026-12-18).

What the meals still to cook need and the kitchen lacks: the uncooked meals of
every confirmed, unfinished plan of the household, from today on (a plan with
no date: all of them). A draft is not in it (while it is open, Nákup shows
what confirming it would add: ``draft_shopping_list``), nor a finished plan or
a past day. Worked out on every read, so a meal
marked cooked leaves it, food added to the fridge comes off it, and a new plan
adds to it at once.

The fridge is what is at home, the food planned for these meals included
(app.services.planned_food), so the list is their need less what the fridge has
in date. A stock-only plan buys nothing, and its food is taken off first: it
has no other. The rest are ``compute_shopping_list_from_plan``'s rules: grams,
a leftover needs nothing of its own, pantry staples stay off, spices as the
plan was made.

A tick says what went into the basket for which meals. It covers its line only
while nothing has outgrown it (``live_ticks``), and it ends when food reaching
the kitchen takes its line off the list (``prune_ticks``).
"""
import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date

from pydantic import BaseModel, TypeAdapter, ValidationError
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.food_key import line_key
from app.models.db_models import Household, MealPlan, User
from app.models.plan_models import (
    KeepTime,
    PlannedMeal,
    SharedShoppingItem,
    SharedShoppingList,
    SharedTickLine,
    ShoppingListItem,
    SingleDayResponse,
    StockItemDTO,
)
from app.services.fridge_service import get_fridge_items, plannable_stock
from app.services.health_consent import traces_to_avoid
from app.services.kitchen import HouseholdId
from app.services.pantry_service import load_staple_keys
from app.services.planned_food import meals_ahead, plan_options
from app.utils import compute_shopping_list_from_plan

logger = logging.getLogger(__name__)

# Grams: the sums are floats, and one amount summed in another order must not
# read as more.
_EPSILON = 1e-6


class StoredTick(BaseModel):
    """A tick as ``household.shopping_ticks`` keeps it, under its line's name
    in lower case (``stored_ticks`` reads it by line_key)."""

    # What went into the basket: the line's amount when it was ticked, as the
    # ticker's list showed it, never more than the line itself.
    missing_grams: float
    # The meals (MealEntry ids) that needed the line then, each with how much
    # of the food it needs. A meal needing the line now that is not among them
    # was not covered: a plan confirmed since (its meals are new rows), or a
    # meal edited since to need it. A meal among them that no longer needs it
    # (cooked, edited, past) is taken to have used its share: of the fridge's
    # food first, which the line already left out (what they need together less
    # missing_grams), then of the basket.
    meals: dict[int, float]


_TICKS = TypeAdapter(dict[str, StoredTick])


@dataclass(frozen=True)
class SharedList:
    items: list[ShoppingListItem]
    # Per food key: the meals that need it and how much each (StoredTick.meals).
    meals: dict[str, dict[int, float]]
    # The plans the list is for.
    plan_ids: frozenset[int]


def _without_spices(meal: PlannedMeal) -> PlannedMeal:
    # compute_shopping_list_from_plan's spice rule, per plan: one list holds
    # plans made under either setting.
    return meal.model_copy(update={"ingredients": [i for i in meal.ingredients if not i.is_spice]})


@dataclass(frozen=True)
class _Kitchen:
    """What the lists are worked out from."""

    # The meals still to cook, by MealEntry id.
    meals: dict[int, PlannedMeal]
    # The fridge food they can count on.
    stock: list[StockItemDTO]
    staples: frozenset[str]
    plan_ids: frozenset[int]

    def lacking(self, more: list[PlannedMeal] | None = None) -> list[ShoppingListItem]:
        """What the meals, and ``more`` after them, need and the stock lacks."""
        return compute_shopping_list_from_plan(
            [SingleDayResponse(meals=[*self.meals.values(), *(more or [])])],
            self.stock,
            staples=self.staples,
        )


async def _kitchen(session: AsyncSession, household_id: HouseholdId, today: date) -> _Kitchen:
    ahead = await meals_ahead(session, household_id, today)
    fridge, _left_out = plannable_stock(await get_fridge_items(session, household_id), today)
    return _Kitchen(
        meals={
            a.entry_id: a.meal if a.options.include_spices else _without_spices(a.meal)
            for a in ahead
        },
        stock=fridge,
        staples=await load_staple_keys(session, household_id),
        plan_ids=frozenset(a.plan_id for a in ahead),
    )


def _needs(meal: PlannedMeal) -> dict[str, float]:
    need: dict[str, float] = {}
    # A leftover needs nothing of its own, whatever it says.
    for ingredient in [] if meal.is_leftover else meal.ingredients:
        key = line_key(ingredient.name)
        need[key] = need.get(key, 0.0) + ingredient.quantity_grams
    return need


async def shared_shopping_list(
    session: AsyncSession, household_id: HouseholdId, today: date
) -> SharedList:
    """The list as it stands. Reads only."""
    kitchen = await _kitchen(session, household_id, today)
    meals: dict[str, dict[int, float]] = {}
    for entry_id, meal in kitchen.meals.items():
        for key, grams in _needs(meal).items():
            if grams > _EPSILON:
                meals.setdefault(key, {})[entry_id] = grams
    return SharedList(items=kitchen.lacking(), meals=meals, plan_ids=kitchen.plan_ids)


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
    food the confirmed plans need is not the draft's. Spices as the draft was
    made. Reads only."""
    meals = [meal for day in days for meal in day.meals]
    if not plan_options(plan_id, request_json).include_spices:
        meals = [_without_spices(meal) for meal in meals]
    kitchen = await _kitchen(session, household_id, today)
    without = {line_key(i.name): i.quantity_grams for i in kitchen.lacking()}
    added: list[ShoppingListItem] = []
    for item in kitchen.lacking(meals):
        grams = item.quantity_grams - without.get(line_key(item.name), 0.0)
        if grams > _EPSILON:
            added.append(item.model_copy(update={"quantity_grams": grams}))
    return added


async def stored_ticks(session: AsyncSession, household_id: HouseholdId) -> dict[str, StoredTick]:
    """The household's ticks by line_key. Two ticks of one food, stored when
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
        key = line_key(name)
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
    and exported. A line_key is neither for reading nor fixed, it changes with
    the rules and the table behind it."""
    return {
        item.name.lower(): ticks[key] for item in shared.items if (key := line_key(item.name)) in ticks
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
        key = line_key(item.name)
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
    amounts = {line_key(i.name): i.quantity_grams for i in shared.items}
    out = dict(ticks)
    for line in lines:
        key = line_key(line.name)
        if not line.ticked:
            out.pop(key, None)
        elif key in amounts and shared.meals.get(key):
            out[key] = StoredTick(
                missing_grams=min(line.quantity_grams, amounts[key]), meals=shared.meals[key]
            )
    return out


async def shared_response(
    session: AsyncSession, user: User, shared: SharedList, live: dict[str, StoredTick],
    keeps: Callable[[str], KeepTime | None],
) -> SharedShoppingList:
    """``keeps``: how long the food of a name keeps in the fridge."""
    plans = (await session.execute(select(MealPlan).where(col(MealPlan.id).in_(shared.plan_ids)))).scalars().all()
    return SharedShoppingList(
        items=[SharedShoppingItem(**i.model_dump(exclude={"tin"}), keeps=keeps(i.name)) for i in shared.items],
        ticked=[i.name for i in shared.items if line_key(i.name) in live],
        traces=await traces_to_avoid(session, user, plans),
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


async def hand_ticks_over(session: AsyncSession, household_id: HouseholdId, old: int, new: int) -> None:
    """The meal ``new`` takes the place of ``old`` (MealEntry ids), also in the
    basket: what was put in there for the old one is there for the new. Staged;
    the caller holds lock_kitchen and commits."""
    ticks = await stored_ticks(session, household_id)
    if any(old in tick.meals for tick in ticks.values()):
        await session.execute(update(Household).where(col(Household.id) == household_id).values(shopping_ticks={
            key: StoredTick(
                missing_grams=tick.missing_grams, meals={new if i == old else i: g for i, g in tick.meals.items()},
            ).model_dump(mode="json")
            for key, tick in ticks.items()
        }))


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
