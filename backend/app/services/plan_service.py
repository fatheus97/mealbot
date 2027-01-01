"""Meal-plan business logic extracted from app.api.plan.

Keeps the HTTP router thin. Functions here are callable outside a request
context (e.g. from a cron or script). Generation/parsing failures surface
as PlanGenerationError, which the router translates to 502.

One pragmatic concession: generate_plan_days lets an HTTPException from
the RAG pipeline pass through untouched, rather than wrapping it — the
RAG pipeline currently uses HTTPException for some of its own signalling,
and rewrapping would erase the intended status code. The import of
HTTPException here is only for that passthrough; the service never
raises one itself.
"""
import asyncio
import logging
import math
from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from itertools import takewhile
from typing import Final, NamedTuple

from fastapi import HTTPException
from pydantic import BaseModel, Field, TypeAdapter, ValidationError
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.core.errors import LocalizedHTTPException
from app.core.food_key import food_key
from app.core.meal_types import DAY_OF
from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.llm.client import first_choice
from app.llm.experiment import pick_arm
from app.models.db_models import MealEntry, MealPlan, User
from app.models.plan_models import (
    ConsumedBatch,
    FinishPlanRequest,
    FinishPreview,
    FridgeItemDTO,
    LeftoverRef,
    MealPlanRequest,
    MealPlanResponse,
    PastDateAnswer,
    PlannedMeal,
    PlanStatus,
    ShoppingListItem,
    SingleDayResponse,
    StockItemDTO,
    TriedDish,
    WasteEntryDTO,
)
from app.services.allergen_screen import ScreenError
from app.services.cookbook_dishes import dishes_from_cookbook
from app.services.fridge_dates import shipped_dates
from app.services.fridge_service import (
    get_fridge_items,
    group_and_sort_fridge,
    must_be_eaten,
    replace_fridge_items,
    shelf_version,
    version_token,
)
from app.services.kitchen import HouseholdId, Kitchen, unheld_draft
from app.services.left_out import leave_out_of_the_plan
from app.services.leftovers import (
    LeftoverAssignment,
    leftover_display_name,
    leftover_policy_for,
    leftover_steps,
    plan_leftover_links,
    portions_for_day,
    validate_leftover_graph,
)
from app.services.meal_planner import (
    HomeDay,
    generate_single_day,
    generate_single_day_with_rag,
    settle_from_home,
)
from app.services.opened_packs import cook_from, put_back
from app.services.pantry_service import load_staple_keys
from app.services.plan_shift import Position, rearranged
from app.services.planned_food import (
    AtHome,
    as_said,
    asked_by_name,
    cooked_before_it_spoils,
    food_needs,
    grams_for,
    in_date_grams,
    left_after,
    meals_ahead,
    stock_for_generation,
)
from app.services.rule_counts import count_rule
from app.services.stock_meals import helping_grams
from app.services.week_outline import (
    DayBrief,
    OutlineDay,
    briefs_at_once,
    day_share,
    draft_from_home,
    draft_week,
    eatable,
    home_slots,
    may_be_eaten,
    wanted_foods,
)
from app.utils import compute_shopping_list_from_plan, subtract_used_from_fridge

logger = logging.getLogger(__name__)

_USED: Final = TypeAdapter(list[ConsumedBatch])
# Grams are floats summed in different orders.
_GRAMS_EPSILON: Final = 1e-6


class PlanGenerationError(Exception):
    """Raised when the LLM-driven day generation fails for a specific day.

    The router catches this and returns 502. Keeping a dedicated exception
    lets the service stay HTTP-agnostic (usable from a cron/job context).
    """

    def __init__(self, day_index: int, cause: BaseException | None = None) -> None:
        self.day_index = day_index
        super().__init__(f"Plan generation failed at day {day_index}")
        if cause is not None:
            self.__cause__ = cause


def derive_plan_status(
    total: int, cooked: int, finished_at: datetime | None = None, *, confirmed: bool,
) -> PlanStatus:
    """Derive plan status from confirmation, meal entry counts and finished_at.

    `confirmed` has no default: a caller that forgot it would report every
    draft as "planned" with nothing failing.
    """
    if not confirmed:
        return "draft"
    if finished_at is not None:
        return "finished"
    if total == 0 or cooked == 0:
        return "planned"
    if cooked >= total:
        return "cooked"
    return "active"


def _ref_to_entry_coords(ref: LeftoverRef | None) -> tuple[int | None, int | None]:
    """THE single 0-based -> 1-based crossing point for leftover links.

    LeftoverRef indices are 0-based (they address positions inside
    response_json, matching FrozenMeal); MealEntry.day_index/meal_index are
    1-based. This codebase deliberately mixes both conventions, and an
    off-by-one in a leftover pointer never 404s — it resolves to a real
    neighbouring meal and renders confidently wrong. Keep the +1 here and
    nowhere else.
    """
    if ref is None:
        return None, None
    return ref.day_index + 1, ref.meal_index + 1


def _leftover_source_name(
    plan_obj: MealPlanResponse, ref: LeftoverRef | None
) -> str | None:
    """Name of the meal `ref` points at, or None if unset/unresolvable.

    Stored denormalized on MealEntry so provenance renders without parsing
    meal_json, and so a link silently retargeted by regeneration can be
    detected by comparing names (the indices stay in bounds, so a bounds check
    cannot see it).

    Returns None rather than raising on an out-of-range ref: this runs during
    persistence, where refusing to write the whole plan over a bad pointer
    would be a worse failure than losing a display string.
    """
    if ref is None:
        return None
    try:
        return plan_obj.days[ref.day_index].meals[ref.meal_index].name
    except IndexError:
        logger.warning(
            "leftover_of points outside the plan (day %d meal %d) — "
            "storing no source name",
            ref.day_index,
            ref.meal_index,
        )
        return None


class CalendarMealRow(NamedTuple):
    """One meal as the calendar reads it off a MealEntry row, or off a draft's
    stored plan: the same shape for both, so the endpoint builds one way."""

    name: str
    meal_index: int  # 1-based place in the day, as on MealEntry
    meal_type: str
    cooked: bool
    leftover_of_day: int | None  # 1-based, as on MealEntry
    leftover_source_name: str | None


def draft_calendar_meals(plan: MealPlan) -> dict[int, list[CalendarMealRow]]:
    """A draft's meals by 1-based day, in the shape the calendar reads off
    MealEntry rows. Nothing in a draft is cooked yet.

    A draft has no entries until confirm, so they come from response_json. An
    unreadable one shows the draft without meals rather than failing the
    whole calendar.
    """
    try:
        plan_obj = MealPlanResponse.model_validate_json(plan.response_json)
    except ValidationError:
        logger.warning("Draft plan %s has unreadable response_json", plan.id)
        return {}
    return {
        day_index: [
            CalendarMealRow(
                name=meal.name,
                meal_index=meal_index,
                meal_type=str(meal.meal_type),
                cooked=False,
                leftover_of_day=_ref_to_entry_coords(meal.leftover_of)[0],
                leftover_source_name=_leftover_source_name(plan_obj, meal.leftover_of),
            )
            for meal_index, meal in enumerate(day.meals, start=1)
        ]
        for day_index, day in enumerate(plan_obj.days, start=1)
    }


async def use_food(
    session: AsyncSession, household_id: HouseholdId, entry: MealEntry, day: date | None = None
) -> None:
    """A planned meal is cooked: its recipe's food leaves the fridge, as far as
    the fridge has it, and the entry records what left so an uncook can put it
    back. Food in date goes first, soonest first; food past its date last (the
    meal was planned while it was good, so it is what the cook used if there is
    no other). Staged; the caller holds lock_kitchen, has set cooked_at (the
    fridge write works the shopping list out again) and commits.

    What it leaves of a pack is open from ``day`` on, today unless the meal is
    ticked off later (opened_packs).

    A leftover uses nothing: its food left with its source meal."""
    try:
        meal = PlannedMeal.model_validate_json(entry.meal_json)
    except ValidationError:
        logger.exception("Meal entry %s has unreadable meal_json; its cook moves no food", entry.id)
        return
    day = day or users_today(user_date_var.get())
    by_name = group_and_sort_fridge(await get_fridge_items(session, household_id), past_last=day)
    fridge, used = cook_from(
        by_name,
        [] if meal.is_leftover else [i for i in meal.ingredients if not i.is_spice],
        day=day,
        dates=shipped_dates(),
        spoken_for=await asked_by_name(session, household_id),
    )
    entry.consumed_snapshot_json = _USED.dump_json(used).decode()
    session.add(entry)
    if used:
        await replace_fridge_items(session, household_id, fridge, commit=False)


async def put_food_back(session: AsyncSession, household_id: HouseholdId, entry: MealEntry) -> None:
    """The reverse of use_food: what the cook took goes back, with its own
    dates. An entry with no readable record puts nothing back, since a guess
    from the recipe would invent food. Staged, as use_food."""
    try:
        used = _USED.validate_json(entry.consumed_snapshot_json or "[]")
    except ValidationError:
        logger.exception("Meal entry %s has an unreadable consumed snapshot; nothing goes back", entry.id)
        return
    entry.consumed_snapshot_json = "[]"
    session.add(entry)
    if used:
        fridge = put_back(await get_fridge_items(session, household_id), used, shipped_dates())
        await replace_fridge_items(session, household_id, fridge, commit=False)


async def without_missing(
    session: AsyncSession,
    household_id: HouseholdId,
    entry_id: int,
    recipe: PlannedMeal,
    at_home: Mapping[str, AtHome],
) -> tuple[list[StockItemDTO], list[StockItemDTO]]:
    """The fridge as it is, and as it should be when there is only ``at_home``
    (by food_key) of what is missing for a meal still to cook, which needs what
    ``recipe`` says. Reads only.

    None of a food (0): the list was wrong where it covered all the meal needs
    of it, so what is left of it after the meals before this one goes, and only
    of it: Parmesan stays when there is no "hard cheese". A food
    the meal was short of stays: the rest is on the shopping list, not bought
    yet. A past day's meal is being cooked now, before all the others.

    Some of it: that is what there is, whatever the plans count on (as_said)."""
    today = users_today(user_date_var.get())
    ahead = await meals_ahead(session, household_id, today)
    before = [a.meal for a in takewhile(lambda a: a.entry_id != entry_id, ahead)]
    if len(before) == len(ahead):  # a past day's meal
        before = []
    later = [recipe, *(a.meal for a in ahead[len(before):] if a.entry_id != entry_id)]
    needs = food_needs(recipe)
    stock = await get_fridge_items(session, household_id)
    rest = left_after(stock, before, today, later)
    has = in_date_grams(rest, today)
    wrong = {
        key for key, said in at_home.items()
        if not said.grams and key in needs and grams_for(has, key) >= needs[key] - _GRAMS_EPSILON
    }
    kept = [
        row.model_copy(update={"quantity_grams": row.quantity_grams - over.quantity_grams})
        if food_key(row.name) in wrong and not _past_date(row, today) else row
        for row, over in zip(stock, rest, strict=True)
    ]
    for key, name in {food_key(ing.name): ing.name for ing in recipe.ingredients}.items():
        if key in needs and key in at_home and at_home[key].grams:
            kept, _ = as_said(kept, name, at_home[key], today)
    return stock, kept


async def take_out_missing(
    session: AsyncSession,
    household_id: HouseholdId,
    entry: MealEntry,
    recipe: PlannedMeal,
    at_home: Mapping[str, AtHome],
) -> None:
    """without_missing, written. ``recipe`` is the one the food was missing from:
    the entry must hold the new one by now, because the fridge write checks the
    shopping list's ticks against what the meals need. Staged; the caller holds
    lock_kitchen and commits."""
    assert entry.id is not None  # a loaded row has one
    stock, kept = await without_missing(session, household_id, entry.id, recipe, at_home)
    if kept != stock:
        await replace_fridge_items(session, household_id, kept, commit=False)


#: How far "still fine" on the finish screen moves a best-before date. A RE-ASK
#: interval, not a shelf-life claim (frontend utils/expiry.ts says why a week).
STILL_FINE_EXTENSION_DAYS: Final = 7


async def _uncooked_entries(session: AsyncSession, plan_id: int) -> Sequence[MealEntry]:
    return (
        await session.execute(
            select(MealEntry).where(
                MealEntry.meal_plan_id == plan_id,
                MealEntry.cooked_at.is_(None),  # type: ignore[union-attr]
            )
        )
    ).scalars().all()


def _with_own_food(entries: Iterable[MealEntry]) -> int:
    # A leftover has no food of its own: its source meal's is counted there.
    return sum(1 for e in entries if e.leftover_of_day_index is None)


def _past_date(item: StockItemDTO, today: date) -> bool:
    # Strictly before today, as the client's isExpired: food dated today is
    # still within its own stated life.
    return item.expiration_date is not None and item.expiration_date < today


def _same_row(item: StockItemDTO, answer: PastDateAnswer) -> bool:
    return (
        item.name == answer.name
        and item.expiration_date == answer.expiration_date
        and item.date_kind == answer.date_kind
        and math.isclose(item.quantity_grams, answer.quantity_grams, abs_tol=1e-6)
    )


def apply_past_date_answers(
    items: list[StockItemDTO], answers: Sequence[PastDateAnswer], today: date,
) -> tuple[list[StockItemDTO], list[WasteEntryDTO]]:
    """The finish screen's answers applied to ``items``: one answer per row of
    its past-date list, in order. "thrown_out" and "eaten" drop the row, "still_fine"
    moves its date ``STILL_FINE_EXTENSION_DAYS`` on from ``today``, None
    leaves it. Returns the new list and one waste entry per row answered.

    All or nothing. Unless ``items`` still has exactly the rows the user
    answered, it refuses with 409 (an answer moved onto another row would bin
    or log food the user never saw). "still_fine" on any date but best-before
    is refused with 422: food past a use-by date must not be kept, an estimate
    says nothing about the pack, and the screen offers it on best-before alone.
    """
    if not answers:
        return items, []
    rows = [i for i, item in enumerate(items) if _past_date(item, today)]
    if len(rows) != len(answers) or not all(
        _same_row(items[i], a) for i, a in zip(rows, answers, strict=True)
    ):
        raise LocalizedHTTPException(409, "finish_fridge_changed")
    choice_at = {i: a.choice for i, a in zip(rows, answers, strict=True)}
    kept: list[StockItemDTO] = []
    waste: list[WasteEntryDTO] = []
    for i, item in enumerate(items):
        choice = choice_at.get(i)
        if choice is None:
            kept.append(item)
            continue
        if choice == "still_fine" and item.date_kind != "best_before":
            # A client-contract violation: our screen never sends it.
            raise LocalizedHTTPException(422, "finish_keep_best_before_only")
        waste.append(WasteEntryDTO(
            name=item.name,
            quantity_grams=item.quantity_grams,
            expiration_date=item.expiration_date,
            date_kind=item.date_kind,
            reason=choice,
            source="finish_plan",
        ))
        if choice == "still_fine":
            kept.append(item.model_copy(
                update={"expiration_date": today + timedelta(days=STILL_FINE_EXTENSION_DAYS)}
            ))
    return kept, waste


async def preview_finish(
    session: AsyncSession, household_id: HouseholdId, plan: MealPlan, today: date,
) -> FinishPreview:
    """What the finish screen says before anything happens (read-only).
    ``today`` is the user's day (users_today)."""
    assert plan.id is not None
    # Version first, then the list (see shelf_version): a write in between
    # makes the token too old, so the finish refuses rather than misapplies.
    version = await shelf_version(session, household_id, "fridge")
    fridge = await get_fridge_items(session, household_id)
    return FinishPreview(
        returned_meals=_with_own_food(await _uncooked_entries(session, plan.id)),
        past_date=[FridgeItemDTO(**item.model_dump()) for item in fridge if _past_date(item, today)],
        fridge_version=version_token(household_id, version),
    )


async def finish_plan_fridge(
    session: AsyncSession,
    household_id: HouseholdId,
    plan: MealPlan,
    answers: FinishPlanRequest | None = None,
) -> tuple[int, list[WasteEntryDTO]]:
    """Mark the plan finished and apply the finish screen's past-date
    ``answers`` to the fridge. The food of the meals not cooked is in the fridge
    already; finishing only ends the plan's claim on it (planned_food).
    On a plan finished already (elsewhere, after the screen's preview) only the
    answers apply.
    Returns the count of uncooked meals for the response and the waste entries
    the answers make (the caller records them, by preference).
    Staged; caller commits, holding lock_kitchen; assumes a confirmed plan.

    Answers apply to the fridge they were given about or not at all: the
    preview's version token must still be current, else 409
    ``finish_fridge_changed`` before anything is written, and
    apply_past_date_answers checks the rows themselves.
    """
    assert plan.id is not None
    body = answers or FinishPlanRequest()
    if body.past_date:
        current = await shelf_version(session, household_id, "fridge")
        if body.fridge_version != version_token(household_id, current):
            raise LocalizedHTTPException(409, "finish_fridge_changed")
        fridge, waste = apply_past_date_answers(
            await get_fridge_items(session, household_id), body.past_date, users_today(body.today)
        )
    else:
        waste = []
    if plan.finished_at is None:
        # Before the fridge write, which works the shopping list out again.
        plan.finished_at = datetime.now(UTC)
        session.add(plan)
    if waste:
        await replace_fridge_items(session, household_id, fridge, commit=False)
    return _with_own_food(await _uncooked_entries(session, plan.id)), waste


def store_new_places(
    plan: MealPlan, plan_obj: MealPlanResponse, entries: Iterable[MealEntry],
    to: Mapping[Position, Position],
    added: tuple[Position, PlannedMeal] | None = None,
) -> None:
    """Write moved meals (app.services.plan_shift) to the plan and its entries.
    Staged; the caller holds lock_kitchen and commits. The entries stay the same
    rows, so cooked marks, favourites and what they took from the fridge stay.
    ``added`` is a new meal and the place that ``to`` leaves free for it."""
    plan_obj.days = rearranged(plan_obj, to)
    if added is not None:
        (day, index), new_meal = added
        plan_obj.days[day].meals.insert(index, new_meal)
    plan.days = len(plan_obj.days)
    plan.response_json = plan_obj.model_dump_json()
    for entry in entries:
        day, index = to[entry.day_index - 1, entry.meal_index - 1]
        entry.day_index, entry.meal_index = day + 1, index + 1
        meal = plan_obj.days[day].meals[index]
        if meal.leftover_of is not None:
            entry.meal_json = meal.model_dump_json()
            entry.leftover_of_day_index, entry.leftover_of_meal_index = _ref_to_entry_coords(meal.leftover_of)


def persist_meal_entries(
    session: AsyncSession,
    household_id: HouseholdId,
    plan_id: int,
    plan_obj: MealPlanResponse,
    cooked_at: datetime | None = None,
    consumption_snapshots: dict[tuple[int, int], list[ConsumedBatch]] | None = None,
) -> list[MealEntry]:
    """Stage meal entries into the session. Caller must await session.commit().

    Returns the staged ``MealEntry`` list so callers can read attributes
    (e.g. for an API response) without a post-commit re-query. IDs are None
    at return time; use ``await session.flush()`` if you need them populated
    before commit.

    `consumption_snapshots` keys are 1-based (day_index, meal_index) tuples
    matching the indices used below; values are what the meal took from the
    fridge (opened_packs.cook_from). Only Cook Now, whose meal is cooked already, has
    any: confirming a plan takes nothing (app.services.planned_food).

    This function is intentionally synchronous. session.add_all() only stages
    objects in memory — no I/O occurs until the caller awaits session.commit().
    """
    entries: list[MealEntry] = []

    for day_index, day in enumerate(plan_obj.days, start=1):
        for meal_index, meal in enumerate(day.meals, start=1):
            used = (consumption_snapshots or {}).get((day_index, meal_index), [])
            lo_day, lo_meal = _ref_to_entry_coords(meal.leftover_of)
            entries.append(
                MealEntry(
                    household_id=household_id,
                    meal_plan_id=plan_id,
                    day_index=day_index,
                    meal_index=meal_index,
                    name=meal.name,
                    meal_type=meal.meal_type,
                    meal_json=meal.model_dump_json(),
                    cooked_at=cooked_at,
                    consumed_snapshot_json=_USED.dump_json(used).decode(),
                    leftover_of_day_index=lo_day,
                    leftover_of_meal_index=lo_meal,
                    leftover_source_name=_leftover_source_name(plan_obj, meal.leftover_of),
                )
            )

    if entries:
        session.add_all(entries)
    return entries


def _materialise_leftover(
    day: SingleDayResponse,
    slot_index: int,
    assignment: LeftoverAssignment,
    previous_days: list[SingleDayResponse],
    *,
    language: str,
) -> PlannedMeal | None:
    """Turn the generated meal at `slot_index` into a leftover of its source.

    Returns the meal it REPLACED, so the caller can put it back if the link is
    later repaired away. This is destructive — without the original, a repaired
    link leaves a content-free "Leftovers: X" ghost with no ingredients, no
    link, and a step telling the user to reheat a dish it no longer points at.

    The model is never told about links, so it produced an ordinary dish in that
    slot. We replace it in place with a content-free reheat pointing at the
    source meal, preserving the slot's meal_type so the day layout is unchanged.

    Ingredients MUST be emptied: they belong to the source meal (which was
    generated at a larger batch size), and PlannedMeal's validator enforces it.

    `language` is the plan's (MealPlanRequest.language): the replacement's name
    and step are server text, so they must match the model's text around them.

    No-ops if anything doesn't line up rather than raising — a generation that
    returned fewer meals than the layout asked for should still yield a usable
    plan, just without this leftover.
    """
    if slot_index >= len(day.meals):
        logger.warning(
            "Leftover slot %d missing from generated day (got %d meals) — skipping",
            slot_index, len(day.meals),
        )
        return None
    src = assignment.source
    if src.day_index >= len(previous_days) or src.meal_index >= len(
        previous_days[src.day_index].meals
    ):
        logger.warning(
            "Leftover source day%d.meal%d not present — leaving the slot as generated",
            src.day_index, src.meal_index,
        )
        return None

    # SLOT IDENTITY. The link was decided from the LAYOUT before generation, but
    # is applied to GENERATED meals afterwards — and the LLM is allowed to
    # return a day's meals in a different order (meal_planner only warns and
    # accepts). Positions are therefore not a reliable handle on slots.
    #
    # Without this check a reordered day silently retargets: for a layout of
    # [hot_dinner, snack] returned as [snack, hot_dinner], the leftover would
    # point at the SNACK — so tomorrow's lunch becomes "Leftovers: Toasted
    # almonds" with no food behind it (it is excluded from the shopping list),
    # while the double-batch dinner is served as an ordinary meal. Every L1-L11
    # invariant still passes: they check indices and ingredients, never slots.
    #
    # Both ends are checked. A reordered TARGET day is just as bad in the other
    # direction — the leftover would overwrite whichever dish landed at that
    # position. Mismatch degrades to no link, consistent with the other guards
    # here: the user gets two ordinary meals rather than a wrong one.
    target_meal = day.meals[slot_index]
    if target_meal.meal_type != assignment.target_meal_type:
        logger.warning(
            "Leftover target slot %d holds %s but the layout said %s "
            "(LLM reordered the day) — skipping the link",
            slot_index, target_meal.meal_type, assignment.target_meal_type,
        )
        return None

    source_meal = previous_days[src.day_index].meals[src.meal_index]
    if source_meal.meal_type != assignment.source_meal_type:
        logger.warning(
            "Leftover source day%d.meal%d holds %s but the layout said %s "
            "(LLM reordered that day) — skipping the link",
            src.day_index, src.meal_index, source_meal.meal_type,
            assignment.source_meal_type,
        )
        return None
    # Refuse to build a chain or an empty-source link here as well as in the
    # planner. The planner is the primary guard, but this is the last point
    # before a real dish is destroyed, and both conditions are cheap to check.
    if source_meal.is_leftover:
        logger.warning(
            "Leftover source day%d.meal%d is itself a leftover — not chaining",
            src.day_index, src.meal_index,
        )
        return None
    if not source_meal.ingredients:
        logger.warning(
            "Leftover source day%d.meal%d has no ingredients to share — skipping",
            src.day_index, src.meal_index,
        )
        return None

    original = day.meals[slot_index]
    # Shared with the edit fan-out (see leftovers.leftover_display_name) so the
    # two can't drift and so a later rename can tell generated text from a name
    # the user has since customised.
    day.meals[slot_index] = PlannedMeal(
        name=leftover_display_name(source_meal.name, language),
        meal_type=original.meal_type,
        meal_type_label=original.meal_type_label,
        ingredients=[],
        steps=leftover_steps(source_meal.name, language),
        total_time_minutes=15,
        leftover_of=src,
    )
    return original


async def _write_at_once(
    write: Callable[[int, DayBrief], Awaitable[SingleDayResponse]],
    briefs: Sequence[DayBrief],
    open_slots: Sequence[set[int]],
) -> list[SingleDayResponse]:
    """Every day of the plan, in day order, up to PLAN_PARALLEL_DAYS at a time.

    ``open_slots`` are the slots where the day's call picks the dish itself. Two
    days picking at the same time tend to pick the same, so the days that have
    any follow one another, each told what the ones before it chose.

    The first day that fails for good ends the plan with its own error; the
    calls still running are cancelled and waited for first."""
    gate = asyncio.Semaphore(settings.plan_parallel_days)
    written: dict[int, SingleDayResponse] = {}

    async def one_after_another(lane: list[int]) -> None:
        chosen: list[str] = []
        for day in lane:
            req = briefs[day].req
            brief = briefs[day]._replace(
                req=req.model_copy(update={"past_meals": [*req.past_meals, *chosen]}),
            )
            await gate.acquire()
            written[day] = await write(day, brief)
            # Not released by a day that fails: the place it leaves would start
            # one more call before the others are cancelled.
            gate.release()
            chosen += [m.name for i, m in enumerate(written[day].meals) if i in open_slots[day]]

    days = range(len(briefs))
    try:
        async with asyncio.TaskGroup() as group:
            for lane in [[d for d in days if open_slots[d]], *([d] for d in days if not open_slots[d])]:
                group.create_task(one_after_another(lane))
    except ExceptionGroup as failed:
        first = failed.exceptions[0]
        raise first from first.__cause__  # the group is only asyncio's wrapping
    return [written[day] for day in days]


#: As many dishes as a request keeps, and how many of them may be turned down
#: ones: twenty tries for one dinner would push out the whole week before.
_PAST_MEALS: Final = 20
_TURNED_DOWN: Final = 5


class _Tried(BaseModel):
    tried: list[TriedDish] = Field(default_factory=list)


def _turned_down(meal_json: str) -> list[str]:
    try:
        return [dish.name for dish in _Tried.model_validate_json(meal_json).tried]
    except ValidationError:
        return []


async def recent_dishes(session: AsyncSession, household_id: HouseholdId) -> list[str]:
    """What the household planned or cooked last, for ``past_meals``: a new week
    made without it repeated about four dishes in ten of the week before
    (measured 2026-12-22). A dish in the cookbook is left out, that one they want
    again, and so is a leftover, which is not a dish of its own. A few dishes
    somebody turned down for another one count too: the next plan should not bring
    those back.

    Names can be typed by users, so they go through the request's own cleaning,
    which also keeps the first twenty. Never store them with the new plan: they
    would outlive the plan they came from."""
    rows = await session.execute(
        select(MealEntry.name, MealEntry.meal_json)
        .where(
            MealEntry.household_id == household_id,
            col(MealEntry.is_favorite).is_(False),
            col(MealEntry.leftover_of_day_index).is_(None),
        )
        .order_by(col(MealEntry.id).desc())
        .limit(40)
    )
    names, tried = [], []
    for name, meal in rows:
        names.append(name)
        tried += _turned_down(meal)
    if tried:
        liked = {*(await session.execute(select(MealEntry.name).where(
            MealEntry.household_id == household_id, col(MealEntry.is_favorite).is_(True), col(MealEntry.name).in_(tried),
        ))).scalars()}
        tried = [name for name in tried if name not in liked][:_TURNED_DOWN]
    at = _PAST_MEALS - len(tried)  # the last places of those that are kept
    names[at:at] = tried
    return MealPlanRequest(past_meals=list(dict.fromkeys(name[:50] for name in names))).past_meals


async def generate_plan_days(
    session: AsyncSession,
    user: User,
    payload: MealPlanRequest,
    days: int,
    start_date: date | None = None,
) -> tuple[list[SingleDayResponse], list[ShoppingListItem], int]:
    """Generate a day-by-day meal plan.

    Returns (days, shopping_list, past_dated_left_out): the last is how many
    fridge rows were kept away from the model because their date had passed
    (stock_for_generation), for the planner's notice.

    Honors ``payload.stock_only``: the meals the food at home is enough for are
    made only from it, the soonest first (week_outline.deal_home). Whatever is
    missing after all is on the shopping list like for any other meal: hiding it
    left people with a recipe they could not cook.

    Some meals are dishes of the household's cookbook that they have not had for
    a while (cookbook_dishes); no model is asked for those.

    Raises PlanGenerationError on LLM failure; lets HTTPException propagate
    (so downstream HTTP errors surface unchanged to the router).
    """
    if user.id is None:
        raise ValueError("generate_plan_days requires a persisted user")

    kitchen = Kitchen.of(user)
    # Past-dated food is left out of what the model sees and of the fridge the
    # shopping list subtracts: a recipe that needs milk when the only milk is
    # past its date puts milk on the list.
    remaining_ingredients, past_dated_left_out = await stock_for_generation(
        session, kitchen.household_id, user.need_to_use_enabled
    )
    initial_fridge: list[StockItemDTO] = [ing.model_copy() for ing in remaining_ingredients]

    # A copy: the caller stores its own, without these.
    payload = payload.model_copy(update={
        "past_meals": [*payload.past_meals, *await recent_dishes(session, kitchen.household_id)],
        "ingredients_to_use": wanted_foods(payload),
        "first_day": start_date,
    })
    # "Bez hub" typed among the wishes holds like a food on the list to avoid.
    payload = leave_out_of_the_plan(payload)
    past_meals: list[str] = list(payload.past_meals)
    meal_plan: list[SingleDayResponse] = []

    # Resolve the per-day layout with the same precedence everywhere the plan
    # flow is rendered:
    #   1. payload.day_layouts[i]  (explicit per-day override from the form)
    #   2. user.default_day_layout (saved preference)
    #   3. the usual meals of a day of ``meals_per_day`` (DAY_OF)
    #
    # Partial override (shorter day_layouts than days) is not a supported API
    # contract: POST /api/plan rejects any length mismatch with 422. So
    # request_layouts is either None/[] or exactly `days` long.
    request_layouts = payload.day_layouts or []
    user_default: list[str] | None = list(user.default_day_layout) if user.default_day_layout else None

    def _resolve_layout(i: int) -> list[str]:
        if request_layouts:
            return [slot.value for slot in request_layouts[i]]
        return user_default or [slot.value for slot in DAY_OF[payload.meals_per_day - 1]]

    # Leftover links are decided UP FRONT, from the layouts alone, before any
    # generation happens. That ordering is the whole design: each day is a
    # separate LLM call that sees only prior meal *names*, so the model could
    # never author a correct cross-day index — but knowing the links in advance
    # lets us tell day D's call to cook a bigger batch of exactly one slot.
    #
    # Somebody who chose no kinds of meals gets no leftovers, as before.
    layouts: list[list[str] | None] = [_resolve_layout(i) for i in range(days)]
    # The limits vary by DIET, not by preference: a frozen infant puree reheats
    # happily three days later, an adult roast does not. See leftover_policy_for.
    leftover_policy = leftover_policy_for(payload.youngest)
    leftover_plan: list[LeftoverAssignment] = (
        plan_leftover_links(layouts, policy=leftover_policy)
        if payload.leftover_policy == "auto" and (request_layouts or user_default)
        else []
    )
    if leftover_plan:
        logger.info(
            "Planned %d leftover link(s): %s",
            len(leftover_plan),
            [
                f"day{a.day_index}.meal{a.meal_index} <- "
                f"day{a.source.day_index}.meal{a.source.meal_index}"
                for a in leftover_plan
            ],
        )
    # 0-based day -> {0-based slot: assignment} for the meals that BECOME leftovers.
    leftovers_by_day: dict[int, dict[int, LeftoverAssignment]] = {}
    for a in leftover_plan:
        leftovers_by_day.setdefault(a.day_index, {})[a.meal_index] = a
    # The real dishes that materialisation overwrote, so a link repaired away
    # afterwards can be undone rather than leaving a content-free ghost.
    displaced: dict[tuple[int, int], PlannedMeal] = {}
    # One roll per plan, so every day of it comes from the same model (unless
    # that model fails and the chain takes over). See app/llm/experiment.py.
    arm = pick_arm()

    # One short call that sees the whole week before any day is written, so a
    # wanted food or a "once a week" lands on its days instead of on all of
    # them. None = no outline (one day with enough at home or with an empty fridge,
    # mock answers, switched off, or the call failed): every day then gets the full
    # request, as before outlines.
    sizes = [len(layout) if layout else payload.meals_per_day for layout in layouts]
    portions = [portions_for_day(leftover_plan, d, size) for d, size in enumerate(sizes)]
    # What the diet leaves out is only in initial_fridge, for the shopping list.
    remaining_ingredients = at_home = eatable(remaining_ingredients, payload)
    payload.has_at_home(at_home)
    last_day = (start_date or date.today()) + timedelta(days=days - 1)
    picked = dict(enumerate(payload.home_meals or ()))
    asked = [
        (d, i) for d, size in enumerate(sizes) for i in range(size)
        if i not in leftovers_by_day.get(d, {}) and (payload.home_meals is None or i in picked.get(d, ()))
    ]
    home = home_slots(
        asked if payload.stock_only else [], portions, at_home, payload.people_count, payload.language,
    )
    favourites = await dishes_from_cookbook(
        session, kitchen.household_id, payload.model_copy(update={"stock_items": at_home}), layouts, portions,
        taken={
            *((d, i) for d, slots in leftovers_by_day.items() for i in slots), *(asked if payload.stock_only else ()),
        },
        first_day=start_date or date.today(),
    )
    if favourites:
        logger.info("%d meal(s) of the plan come from the cookbook", len(favourites))
        past_meals = [*(meal.name for meal in favourites.values()), *past_meals]
        payload.past_meals = [*past_meals]
        # A food to use up is used by a favourite that has it.
        has = {food_key(i.name) for meal in favourites.values() for i in meal.ingredients}
        payload.ingredients_to_use = [food for food in payload.ingredients_to_use if food_key(food) not in has]
        if not home:  # else the meals cooked only from home are dealt their food first
            remaining_ingredients = at_home = subtract_used_from_fridge(at_home, [*favourites.values()])
    remaining_ingredients = must_be_eaten(payload, remaining_ingredients, last_day)
    outline: list[OutlineDay] | None = None
    dealt: dict[tuple[int, int], list[StockItemDTO]] = {}
    ask = settings.week_outline_enabled and not settings.llm_mock
    # The meals nobody has to think of a dish for: those that reheat another one,
    # each with the one it reheats, and those from the cookbook.
    links = {(a.day_index, a.meal_index): (a.source.day_index, a.source.meal_index) for a in leftover_plan}
    links |= {cell: cell for cell in favourites}
    with first_choice(arm):
        if home:
            outline, dealt, remaining_ingredients = await draft_from_home(
                payload, at_home, layouts, links, home, ask=ask, until=last_day,
            )
            remaining_ingredients = subtract_used_from_fridge(remaining_ingredients, [*favourites.values()])
        elif ask:
            outline = await draft_week(payload, remaining_ingredients, layouts, leftovers=links)
    staple_keys = await load_staple_keys(session, kitchen.household_id)
    # What the meals of a day made only from home get, and the fridge without it.
    from_home: list[HomeDay | None] = []
    if dealt:
        beside = [
            *(s.name for s in at_home if helping_grams(s.name, payload.language) is None),
            *(name for name in sorted(staple_keys) if may_be_eaten(name, payload)),
        ]
        from_home = [
            HomeDay(
                [
                    [f.model_copy(update={"quantity_grams": round(f.quantity_grams / portions[d][i])}) for f in foods]
                    if (foods := dealt.get((d, i))) else None
                    for i in range(size)
                ],
                beside, portions[d],
            )
            if any((d, i) in dealt for i in range(size)) else None
            for d, size in enumerate(sizes)
        ]

    async def write_day(day_i0: int, brief: DayBrief) -> SingleDayResponse:
        day_index = day_i0 + 1
        day_req, planned_dishes, kept, home_day = brief
        day_req = day_req.model_copy(update={"first_day": start_date and start_date + timedelta(days=day_i0)})
        slot_layout = _resolve_layout(day_i0)
        # Ask for a bigger batch of any slot that feeds a later leftover.
        slot_portions = (
            portions_for_day(leftover_plan, day_i0, len(slot_layout))
            if slot_layout
            else None
        )
        given = {i: meal for (d, i), meal in favourites.items() if d == day_i0}
        if given and slot_layout and slot_portions:
            # The model writes the other meals only, as if the day had no more.
            rest = [i for i in range(len(slot_layout)) if i not in given]
            if not rest:
                return SingleDayResponse(meals=[given[i] for i in sorted(given)])
            slot_layout = [slot_layout[i] for i in rest]
            slot_portions = [slot_portions[i] for i in rest]
            if planned_dishes:
                planned_dishes = [planned_dishes[i] for i in rest]
                planned_dishes = planned_dishes if any(planned_dishes) else None
            if home_day:
                home_day = home_day._replace(
                    foods=[home_day.foods[i] for i in rest], batches=[home_day.batches[i] for i in rest],
                )
            day_req = day_req.model_copy(update={"meals_per_day": len(rest)})

        try:
            with first_choice(arm):
                single_day: SingleDayResponse | None = None
                if settings.use_rag and not home:
                    try:
                        single_day = await generate_single_day_with_rag(
                            day_req, session, kitchen.household_id,
                            slot_layout=slot_layout, slot_portions=slot_portions,
                            planned_dishes=planned_dishes,
                        )
                    except ScreenError:
                        # RAG couldn't clear the allergen screen — fall back to a
                        # fresh standard generation (no RAG examples to suggest the
                        # allergen), which is itself screened. Only if THAT also
                        # exhausts do we fail closed, so a satisfiable allergic
                        # request isn't hard-failed just because RAG got unlucky.
                        logger.warning(
                            "Day %d: RAG hit allergen-screen exhaustion — falling "
                            "back to the standard pipeline", day_index,
                        )
                        single_day = None
                        planned_dishes = None  # it had its one try, see generate_single_day
                    if single_day:
                        logger.info("Day %d: used RAG pipeline", day_index)
                if single_day is None:
                    single_day = await generate_single_day(
                        day_req, day_index=day_index,
                        slot_layout=slot_layout, slot_portions=slot_portions,
                        planned_dishes=planned_dishes, kept_for_other_days=kept, home=home_day,
                    )
        except HTTPException:
            raise
        except ScreenError:
            # Fail CLOSED, but as a DISTINCT error the boundary maps to a
            # friendly, allergen-naming 422 — not the generic "generation
            # failed, try again" 502 (retrying the same restrictive request
            # won't help). Propagate UNWRAPPED so the router can tell it apart
            # from a transient LLM failure; wrapping it in PlanGenerationError
            # would collapse both into the same misleading 502.
            raise
        except Exception as exc:
            logger.exception("Plan generation failed at day %d", day_index)
            raise PlanGenerationError(day_index) from exc
        for i in sorted(given):
            single_day.meals.insert(i, given[i])
        return single_day

    # With an outline no day needs another one's answer, so they are written at
    # the same time. Not with USE_RAG: it reads the cookbook on
    # this request's session, which two tasks must never share.
    # ponytail: give that read its own session if USE_RAG is ever switched on.
    written: list[SingleDayResponse] = []
    if (
        outline is not None and (home or settings.plan_parallel_days > 1 and not settings.use_rag)
    ):
        written = await _write_at_once(
            write_day,
            briefs_at_once(
                payload.model_copy(update={"stock_items": remaining_ingredients}), outline,
                batches=[
                    max((n for i, n in enumerate(day) if (d, i) not in favourites), default=1)
                    for d, day in enumerate(portions)
                ],
                home=from_home,
                all_stock=at_home if payload.from_home_only else [
                    *(food for foods in dealt.values() for food in foods), *remaining_ingredients,
                ],
                # Every meal that is eaten there is cooked already or has its food.
                covered=[
                    d for d, size in enumerate(sizes) if any((d, i) in favourites for i in range(size))
                    and all(
                        (d, i) in favourites or (d, i) in dealt or i in leftovers_by_day.get(d, {}) for i in range(size)
                    )
                ],
            ),
            open_slots=[
                # One from home chooses among the foods dealt to it alone.
                {i for i, dish in enumerate(day.dishes) if dish is None and (d, i) not in dealt}
                - leftovers_by_day.get(d, {}).keys() - {i for i in range(sizes[d]) if (d, i) in favourites}
                for d, day in enumerate(outline)
            ],
        )

    for day_i0 in range(days):
        if written:
            single_day = written[day_i0]
        else:
            day_req = payload.model_copy()
            day_req.stock_items = remaining_ingredients
            day_req.past_meals = past_meals
            single_day = await write_day(
                day_i0, DayBrief(*day_share(day_req, outline, day_i0)) if outline is not None else DayBrief(day_req),
            )

        # Replace this day's planned-leftover slots with actual leftover meals.
        # The model generated a normal dish there (it is never told about links);
        # we discard it and point at the source instead.
        for slot_i, assignment in leftovers_by_day.get(day_i0, {}).items():
            replaced = _materialise_leftover(
                single_day, slot_i, assignment, meal_plan, language=payload.language
            )
            if replaced is not None:
                displaced[(day_i0, slot_i)] = replaced

        meal_plan.append(single_day)
        remaining_ingredients = subtract_used_from_fridge(
            remaining_ingredients, [m for m in single_day.meals if not m.from_cookbook],  # those took theirs above
        )
        # Leftovers are deliberately EXCLUDED from past_meals: that list is an
        # anti-repetition signal, and a leftover reading as "already eaten"
        # pushes the model away from the very dish it just planned to reuse.
        past_meals.extend(m.name for m in single_day.meals if not m.is_leftover)

    # Repair before the shopping list is computed: a bad link would otherwise be
    # baked into a frozen shopping list that every later read replays. Repair
    # (not raise) matches the module's validate-on-write / degrade-on-read
    # policy — an invalid link is nulled and the meal survives as an ordinary
    # one, rather than failing a plan the user already paid to generate.
    if leftover_plan:
        violations = validate_leftover_graph(
            MealPlanResponse(
                plan_id=None, start_date=None, days=meal_plan, shopping_list=[]
            ),
            repair=True,
        )
        if violations:
            logger.warning(
                "Repaired %d invalid leftover link(s) during generation: %s",
                len(violations), "; ".join(violations),
            )
            # Nulling the link is not enough on its own: materialisation already
            # DESTROYED the dish the model generated for that slot, so a
            # repaired meal would survive as a content-free "Leftovers: X" with
            # no ingredients, no link, and a step telling the user to reheat
            # something it no longer points at. Put the real dish back.
            for (d_i, m_i), original in displaced.items():
                if meal_plan[d_i].meals[m_i].leftover_of is None:
                    meal_plan[d_i].meals[m_i] = original
                    logger.warning(
                        "Restored the generated meal at day%d.meal%d after its "
                        "leftover link was repaired away",
                        d_i, m_i,
                    )

    if payload.stock_only:
        for d, i in asked:
            if i < len(meal_plan[d].meals):
                meal_plan[d].meals[i].home_asked = True
    settle_from_home(meal_plan, initial_fridge, staple_keys)
    in_time, spoiling = cooked_before_it_spoils(
        eatable(initial_fridge, payload), [day.meals for day in meal_plan], start_date or users_today(user_date_var.get()),
    )
    count_rule("spoiling_grams", spoiling)
    count_rule("spoiling_cooked", in_time)

    # Per-user "always have" staples are dropped from the list at generation
    # time (never on read), so older plans' frozen lists are untouched. The
    # user's include_spices preference is honored here deterministically too.
    shopping_items: list[ShoppingListItem] = compute_shopping_list_from_plan(
        meal_plan, initial_fridge, staples=staple_keys, include_spices=user.include_spices
    )

    return meal_plan, shopping_items, past_dated_left_out


async def clear_unconfirmed_plans(session: AsyncSession, kitchen: Kitchen) -> None:
    """Delete this member's unconfirmed plans (drafts) and their meal entries.

    Generating a plan never deletes a draft another member holds: one they made,
    or one they un-confirmed and are changing, whoever made it. Drafts nobody
    here holds (their creator was deleted or has left) go too, so they cannot
    pile up. See unheld_draft.

    Used before creating a new plan so we don't accumulate orphans. Entries go
    with their plan through the composite FK's ON DELETE CASCADE. Staged in the
    session; caller commits.
    """
    await session.execute(
        delete(MealPlan).where(
            col(MealPlan.household_id) == kitchen.household_id,
            unheld_draft(kitchen.user_id),
        )
    )
