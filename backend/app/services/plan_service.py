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
import json
import logging
import math
from collections.abc import Awaitable, Callable, Iterable, Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Final, NamedTuple

from fastapi import HTTPException
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.core.errors import LocalizedHTTPException
from app.core.food_key import food_key
from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.llm.client import first_choice
from app.llm.experiment import pick_arm
from app.models.db_models import MealEntry, MealPlan, User
from app.models.plan_models import (
    ConsumedBatch,
    FinishPlanRequest,
    FinishPreview,
    IngredientAmount,
    LeftoverRef,
    MealPlanRequest,
    MealPlanResponse,
    PastDateAnswer,
    PlannedMeal,
    PlanStatus,
    ShoppingListItem,
    SingleDayResponse,
    StockItemDTO,
    WasteEntryDTO,
)
from app.services.allergen_screen import ScreenError
from app.services.fridge_service import (
    allocate_fifo,
    flatten_fridge_batches,
    get_fridge_items,
    group_and_sort_fridge,
    merge_into_fridge_buckets,
    replace_fridge_items,
    restore_consumed_batches,
    shelf_version,
    stock_for_generation,
    version_token,
)
from app.services.kitchen import HouseholdId, Kitchen, unheld_draft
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
    generate_single_day,
    generate_single_day_with_rag,
)
from app.services.pantry_service import load_staple_keys
from app.services.week_outline import (
    DayBrief,
    OutlineDay,
    briefs_at_once,
    day_share,
    draft_week,
)
from app.utils import compute_shopping_list_from_plan, subtract_used_from_fridge

logger = logging.getLogger(__name__)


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


class PlanReopenShortageError(Exception):
    """Reopening can't fully re-debit an uncooked meal from current fridge stock.

    The router translates this to 409 so the message stays HTTP-agnostic here
    (the service is usable outside a request context).
    """

    def __init__(self, ingredient_name: str, needed: float, have: float) -> None:
        self.ingredient_name = ingredient_name
        self.needed = needed
        self.have = have
        super().__init__("Not enough of one ingredient")  # may be logged: names no food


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


def parse_meal_ingredients(entry: MealEntry) -> list[IngredientAmount]:
    """Parse a MealEntry's JSON back into ingredient list (excluding spices)."""
    meal = PlannedMeal.model_validate_json(entry.meal_json)
    return [ing for ing in meal.ingredients if not ing.is_spice]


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


def batches_from_entry(entry: MealEntry) -> list[ConsumedBatch]:
    """Decode a meal entry's confirm-time consumption into ConsumedBatch list.

    The single source of truth for the dual-path decode shared by unconfirm /
    finish / reopen (previously copy-pasted three times):

      * Snapshot-bearing entry → decode consumed_snapshot_json (exact name +
        expiration_date + need_to_use).
      * NULL / corrupt snapshot → lossy legacy fallback: ConsumedBatch(name,
        grams) per recipe ingredient (None expiration, need_to_use False).

    Corruption is logged and degrades that one entry to the fallback (or, if
    meal_json is also corrupt, to []) rather than 500ing the whole restore.
    """
    # A leftover consumed nothing — its food was debited with its source meal.
    # This MUST come first, ahead of the snapshot decode, because for a leftover
    # the usual "safe" degradation is the dangerous one: a NULL or corrupt
    # snapshot falls through to the fallback below, which reconstructs a full
    # credit from meal_json and so INVENTS FOOD that was never debited. That
    # phantom credit then also becomes a phantom re-debit demand on reopen ->
    # PlanReopenShortageError -> 409 on a plan that needs no stock at all, and
    # since editing is blocked on a finished plan the user would be stuck with
    # no way out through the UI.
    #
    # Second belt: PlannedMeal forbids a leftover from carrying ingredients, so
    # even the fallback would return [] — but correctness here must not depend
    # on that.
    if entry.leftover_of_day_index is not None:
        return []
    if entry.consumed_snapshot_json:
        try:
            raw = json.loads(entry.consumed_snapshot_json)
            return [ConsumedBatch.model_validate(b) for b in raw]
        except (json.JSONDecodeError, ValidationError):
            logger.exception(
                "Corrupt consumed_snapshot_json on meal entry %s — falling back to lossy restore",
                entry.id,
            )
    try:
        return [
            ConsumedBatch(name=ing.name, quantity_grams=ing.quantity_grams)
            for ing in parse_meal_ingredients(entry)
        ]
    except ValidationError:
        logger.exception(
            "Corrupt meal_json on meal entry %s — skipping its restore",
            entry.id,
        )
        return []


async def _restore_entries(
    session: AsyncSession, household_id: HouseholdId, entries: Iterable[MealEntry]
) -> None:
    """Restore every entry's confirm-time consumed batches to the fridge in a
    single rewrite (no-op when there's nothing to restore).

    Shared by unconfirm (all entries) and finish (uncooked entries only); both
    funnel through one restore so the fridge is rewritten exactly once and the
    snapshot/legacy decode lives in a single place (batches_from_entry).
    """
    batches_to_restore: list[ConsumedBatch] = []
    for entry in entries:
        batches_to_restore.extend(batches_from_entry(entry))
    if batches_to_restore:
        await restore_consumed_batches(session, household_id, batches_to_restore)


async def confirm_plan_fridge(
    session: AsyncSession, household_id: HouseholdId, plan: MealPlan, plan_obj: MealPlanResponse,
) -> None:
    """FIFO-debit the fridge per meal, persist the confirmed MealEntry rows, and
    mark the plan confirmed. Staged only — the CALLER commits (atomicity: the
    fridge debit, the entries, and confirmed_at must land together).

    Each entry records its exact consumed batches (consumed_snapshot_json) so
    finish / unconfirm / reopen can restore to the original dated bucket rather
    than a None-dated one. Assumes the plan is not already confirmed (idempotence
    is the caller's guard).
    """
    assert plan.id is not None  # loaded plan always has an id
    fridge = await get_fridge_items(session, household_id)
    batches_by_name = group_and_sort_fridge(fridge)
    # The plan was generated without past-dated food, so it takes none of it.
    today = date.today()
    snapshots: dict[tuple[int, int], list[ConsumedBatch]] = {}
    for day_index, day in enumerate(plan_obj.days, start=1):
        for meal_index, meal in enumerate(day.meals, start=1):
            if meal.is_leftover:
                # Debiting here would charge the fridge twice for one batch of
                # food. allocate_fifo NEVER raises on shortage (missing name ->
                # continue, short stock -> silent partial allocation), so that
                # double-debit would return 200 and stay invisible until someone
                # diffs the fridge by hand — and the NEXT plan reads the fridge
                # as stored, so it would be generated against a phantom-empty
                # fridge.
                #
                # Write the empty list EXPLICITLY. persist_meal_entries uses
                # .get((d, m), []) so omitting the key happens to produce "[]"
                # today, but that's incidental — and NULL vs "[]" is exactly the
                # distinction batches_from_entry's fallback turns dangerous.
                snapshots[(day_index, meal_index)] = []
                continue
            meal_ingredients = [ing for ing in meal.ingredients if not ing.is_spice]
            snapshots[(day_index, meal_index)] = allocate_fifo(
                batches_by_name, meal_ingredients, skip_dated_before=today
            )
    await replace_fridge_items(
        session, household_id, flatten_fridge_batches(batches_by_name), commit=False
    )
    persist_meal_entries(
        session, household_id=household_id, plan_id=plan.id, plan_obj=plan_obj,
        cooked_at=None, consumption_snapshots=snapshots,
    )
    plan.confirmed_at = datetime.now(UTC)
    session.add(plan)


async def unconfirm_plan_fridge(
    session: AsyncSession, household_id: HouseholdId, plan: MealPlan,
) -> None:
    """Reverse a confirm: restore every entry's consumed batches to the fridge,
    delete the MealEntry rows (re-confirm rebuilds them from response_json), and
    clear confirmed_at. Staged; caller commits (atomic). Assumes the caller's
    guards (confirmed, not finished, none cooked, no favorites) have passed.
    """
    assert plan.id is not None
    entries = (
        await session.execute(
            select(MealEntry).where(MealEntry.meal_plan_id == plan.id)
        )
    ).scalars().all()

    await _restore_entries(session, household_id, entries)

    await session.execute(
        delete(MealEntry).where(MealEntry.meal_plan_id == plan.id)  # type: ignore[arg-type]
    )
    plan.confirmed_at = None
    session.add(plan)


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


def _returned_meals(uncooked_entries: Iterable[MealEntry]) -> int:
    # Count only meals that actually returned ingredients. A leftover restores
    # nothing (batches_from_entry short-circuits it), so counting it would tell
    # the user N meals' worth of food went back when the real number is lower.
    return sum(1 for e in uncooked_entries if e.leftover_of_day_index is None)


async def _fridge_after_finish(
    session: AsyncSession, household_id: HouseholdId, uncooked_entries: Iterable[MealEntry],
) -> tuple[list[StockItemDTO], bool]:
    """The fridge as finishing leaves it, and whether any food goes back.

    The one computation behind both the preview and the finish, so the screen
    shows the buckets the finish then answers about. Snapshot-bearing entries
    restore exact (name, expiration, need_to_use); legacy entries degrade to
    None-dated buckets (batches_from_entry). With nothing to return the fridge
    is left as stored, unmerged.
    """
    batches = [b for entry in uncooked_entries for b in batches_from_entry(entry)]
    existing = await get_fridge_items(session, household_id)
    if not batches:
        return existing, False
    return merge_into_fridge_buckets(existing, batches), True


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
    its past-date list, in order. "thrown_out" drops the row, "still_fine"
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
    """What finish_plan_fridge would do, without doing it (read-only). ``today``
    is the user's day (users_today)."""
    assert plan.id is not None
    # Version first, then the list (see shelf_version): a write in between
    # makes the token too old, so the finish refuses rather than misapplies.
    version = await shelf_version(session, household_id, "fridge")
    uncooked_entries = await _uncooked_entries(session, plan.id)
    fridge, _ = await _fridge_after_finish(session, household_id, uncooked_entries)
    return FinishPreview(
        returned_meals=_returned_meals(uncooked_entries),
        past_date=[item for item in fridge if _past_date(item, today)],
        fridge_version=version_token(household_id, version),
    )


async def finish_plan_fridge(
    session: AsyncSession,
    household_id: HouseholdId,
    plan: MealPlan,
    answers: FinishPlanRequest | None = None,
) -> tuple[int, list[WasteEntryDTO]]:
    """Return uncooked meals' ingredients to the fridge, apply the finish
    screen's past-date ``answers`` to the result, and mark the plan finished.
    On a plan finished already (elsewhere, after the screen's preview) only the
    answers apply: its food went back with that finish.
    Returns the count of returned (uncooked) meals for the response and the
    waste entries the answers make (the caller records them, by preference).
    Staged; caller commits, holding lock_kitchen; assumes a confirmed plan.

    Answers apply to the fridge they were given about or not at all: the
    preview's version token must still be current, else 409
    ``finish_fridge_changed`` before anything is written (a partner's write,
    or a finish elsewhere that gave food back into the answered rows), and
    apply_past_date_answers checks the rows themselves.

    ONE fridge write for both halves, and none when neither changes anything:
    the answers name rows as they stand after the restore, which a second
    write could only race.
    """
    assert plan.id is not None
    body = answers or FinishPlanRequest()
    if body.past_date:
        current = await shelf_version(session, household_id, "fridge")
        if body.fridge_version != version_token(household_id, current):
            raise LocalizedHTTPException(409, "finish_fridge_changed")
    finishing = plan.finished_at is None
    uncooked_entries = await _uncooked_entries(session, plan.id)
    fridge, returned = await _fridge_after_finish(
        session, household_id, uncooked_entries if finishing else ()
    )
    fridge, waste = apply_past_date_answers(fridge, body.past_date, users_today(body.today))
    if returned or waste:
        await replace_fridge_items(session, household_id, fridge, commit=False)

    if finishing:
        plan.finished_at = datetime.now(UTC)
        session.add(plan)
    return _returned_meals(uncooked_entries), waste


async def reopen_plan_fridge(
    session: AsyncSession, household_id: HouseholdId, plan: MealPlan,
) -> None:
    """Reverse a finish: re-debit the fridge for uncooked meals (re-allocated
    fresh against current stock), rewrite each entry's snapshot, clear
    finished_at. Staged; caller commits. Raises PlanReopenShortageError (→ 409)
    if any uncooked meal can't be fully re-debited — before any fridge write, so
    a shortage leaves the fridge untouched.
    """
    assert plan.id is not None
    uncooked_entries = list(
        (
            await session.execute(
                select(MealEntry).where(
                    MealEntry.meal_plan_id == plan.id,
                    MealEntry.cooked_at.is_(None),  # type: ignore[union-attr]
                )
            )
        ).scalars().all()
    )

    # Per-entry re-debit target = the confirm-time consumption summed by name
    # (snapshot-decoded or legacy recipe fallback via batches_from_entry).
    targets_per_entry: list[list[IngredientAmount]] = []
    for entry in uncooked_entries:
        summed: dict[str, float] = {}
        for b in batches_from_entry(entry):
            summed[b.name] = summed.get(b.name, 0.0) + b.quantity_grams
        targets_per_entry.append([
            IngredientAmount(name=name, quantity_grams=grams)
            for name, grams in summed.items()
        ])

    # One shared fridge view so meals don't double-spend a batch; per-entry FIFO
    # mutates batches_by_name in place. Detect shortage per ingredient name
    # (a recipe can list a name twice) with a float epsilon on grams.
    fridge = await get_fridge_items(session, household_id)
    batches_by_name = group_and_sort_fridge(fridge)
    new_snapshots: list[list[ConsumedBatch]] = []
    for targets in targets_per_entry:
        # No skip_dated_before: a reopen takes back what the finish returned,
        # whatever its date now. Skipping would turn that into a 409 shortage.
        allocations = allocate_fifo(batches_by_name, targets)

        allocated_by_name: dict[str, float] = {}
        for a in allocations:
            key = food_key(a.name)
            allocated_by_name[key] = allocated_by_name.get(key, 0.0) + a.quantity_grams
        needed_by_name: dict[str, float] = {}
        display_name: dict[str, str] = {}
        for t in targets:
            key = food_key(t.name)
            needed_by_name[key] = needed_by_name.get(key, 0.0) + t.quantity_grams
            display_name.setdefault(key, t.name)
        for key, needed in needed_by_name.items():
            got = allocated_by_name.get(key, 0.0)
            if got + 1e-6 < needed:
                raise PlanReopenShortageError(display_name[key], needed, got)
        new_snapshots.append(allocations)

    await replace_fridge_items(
        session, household_id, flatten_fridge_batches(batches_by_name), commit=False
    )
    for entry, snapshot in zip(uncooked_entries, new_snapshots, strict=True):
        entry.consumed_snapshot_json = json.dumps(
            [b.model_dump(mode="json") for b in snapshot]
        )
        session.add(entry)
    plan.finished_at = None
    session.add(plan)


_HELD: Final = TypeAdapter(list[ConsumedBatch])
# Grams are floats summed in different orders.
_GRAMS_EPSILON: Final = 1e-6


def _fridge_grams(meal: PlannedMeal) -> dict[str, float]:
    """What a meal takes from the fridge, by food_key: its non-spice
    ingredients, as confirm debits them."""
    grams: dict[str, float] = {}
    for ing in meal.ingredients:
        if not ing.is_spice:
            key = food_key(ing.name)
            grams[key] = grams.get(key, 0.0) + ing.quantity_grams
    return grams


def _keep_first(batch: ConsumedBatch, today: date) -> tuple[bool, int]:
    """Which held food a meal keeps when it holds too much: food in date,
    soonest first, then undated, then food past its date, freshest first.
    What is not kept goes back, so past-dated food goes back first (to the
    fridge, where the finish screen asks about it), then the latest-dated."""
    on = batch.expiration_date
    if on is None:
        return (False, date.max.toordinal())
    if on < today:
        return (True, -on.toordinal())
    return (False, on.toordinal())


async def rehold_edited_meal(
    session: AsyncSession,
    household_id: HouseholdId,
    entry: MealEntry,
    before: PlannedMeal | None,
    after: PlannedMeal,
    gone: frozenset[str] = frozenset(),
) -> None:
    """Move food between the fridge and an uncooked meal of a confirmed plan
    whose recipe changed from ``before`` to ``after``, so what the meal holds
    (consumed_snapshot_json) follows ``after``: cooking it then uses up only
    that, and a finish or unconfirm gives back only that. Staged; the caller
    holds lock_kitchen and commits. Cook passes None as ``before``: nothing of
    the recipe was asked for yet, so whatever the meal lacks is taken too. Held
    food past its date covers nothing then, as on the shopping list, which asked
    to buy it again. Uncook passes the recipe as both: what the cook took goes
    back (ConsumedBatch.at_cook), and what else the meal holds beyond its recipe.

    Per ingredient: food held beyond ``after`` goes back with its own date
    (which first: _keep_first). Food the edit ADDED is taken as confirm takes
    it: FIFO, nothing past its date, short if the fridge is short. A shortfall
    left at confirm is not swept up by an unrelated edit, since fixing a step
    must not claim food; it stays on the shopping list as it was. One fridge
    write, none when nothing moves. "Past" is on the user's day.

    ``gone`` (food_keys): what the person says is not at home. The meal held all
    it needed on the word of a fridge list that was wrong, so it does not go
    back. A part it was short of goes back as ever: the rest was never bought.

    An entry with no readable record of what it holds (legacy NULL, corrupt) is
    left alone: guessing would invent or lose food.
    """
    if not entry.consumed_snapshot_json:
        return
    try:
        held = _HELD.validate_json(entry.consumed_snapshot_json)
    except ValidationError:
        logger.exception("Meal entry %s has an unreadable consumed snapshot; edit moves no food", entry.id)
        return

    today = users_today(user_date_var.get())
    held_by_key: dict[str, list[ConsumedBatch]] = {}
    back: list[ConsumedBatch] = []
    for b in held:
        if b.at_cook:
            back.append(b)
        else:
            held_by_key.setdefault(food_key(b.name), []).append(b)
    old, new = _fridge_grams(before) if before else {}, _fridge_grams(after)
    names = {food_key(ing.name): ing.name for ing in after.ingredients}

    kept: list[ConsumedBatch] = []
    wanted: list[IngredientAmount] = []
    dropped = False
    for key in dict.fromkeys([*held_by_key, *new]):
        batches = sorted(held_by_key.get(key, []), key=lambda b: _keep_first(b, today))
        has = sum(b.quantity_grams for b in batches)
        need = new.get(key, 0.0)
        target = min(need, has + max(0.0, need - old.get(key, 0.0)))
        good = has if before else sum(b.quantity_grams for b in batches if not _keep_first(b, today)[0])
        if target > good + _GRAMS_EPSILON:
            # Constructed, not validated: a sum over a name listed twice may
            # pass the 30 kg cap one ingredient may not, and allocate_fifo
            # reads only these two fields.
            wanted.append(IngredientAmount.model_construct(name=names[key], quantity_grams=target - good))
        lost = key in gone and has >= old.get(key, 0.0) - _GRAMS_EPSILON
        left = target
        for b in batches:
            keep = min(b.quantity_grams, max(left, 0.0))
            left -= keep
            if keep > _GRAMS_EPSILON:
                kept.append(b.model_copy(update={"quantity_grams": keep}))
            if b.quantity_grams - keep > _GRAMS_EPSILON and lost:
                dropped = True
            elif b.quantity_grams - keep > _GRAMS_EPSILON:
                back.append(b.model_copy(update={"quantity_grams": b.quantity_grams - keep}))

    if not back and not wanted and not dropped:
        return
    batches_by_name = group_and_sort_fridge(await get_fridge_items(session, household_id))
    taken = allocate_fifo(batches_by_name, wanted, skip_dated_before=today)
    if not back and not taken and not dropped:
        return
    if before is None:
        taken = [b.model_copy(update={"at_cook": True}) for b in taken]
    # Before the fridge write, which works the shopping list out again: food
    # counted in both places would cover a line it does not, and end its tick.
    entry.consumed_snapshot_json = json.dumps([b.model_dump(mode="json") for b in kept + taken])
    session.add(entry)
    fridge = merge_into_fridge_buckets(flatten_fridge_batches(batches_by_name), back)
    await replace_fridge_items(session, household_id, fridge, commit=False)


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
    matching the indices used below; values are the per-meal fridge debits
    captured by `allocate_fifo` at confirm time. Pass None for non-confirm
    callers — entries get NULL `consumed_snapshot_json` and finish_plan will
    use its legacy restore path.

    This function is intentionally synchronous. session.add_all() only stages
    objects in memory — no I/O occurs until the caller awaits session.commit().
    """
    entries: list[MealEntry] = []

    for day_index, day in enumerate(plan_obj.days, start=1):
        for meal_index, meal in enumerate(day.meals, start=1):
            snapshot_json: str | None = None
            if consumption_snapshots is not None:
                batches = consumption_snapshots.get((day_index, meal_index), [])
                snapshot_json = json.dumps(
                    [b.model_dump(mode="json") for b in batches]
                )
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
                    consumed_snapshot_json=snapshot_json,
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
            req, dishes, kept = briefs[day]
            brief = DayBrief(
                req.model_copy(update={"past_meals": [*req.past_meals, *chosen]}), dishes, kept,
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


async def recent_dishes(session: AsyncSession, household_id: HouseholdId) -> list[str]:
    """What the household planned or cooked last, for ``past_meals``: a new week
    made without it repeated about four dishes in ten of the week before
    (measured 2026-12-22). A dish in the cookbook is left out, that one they want
    again, and so is a leftover, which is not a dish of its own.

    Names can be typed by users, so they go through the request's own cleaning,
    which also keeps the first twenty. Never store them with the new plan: they
    would outlive the plan they came from."""
    names = await session.scalars(
        select(MealEntry.name)
        .where(
            MealEntry.household_id == household_id,
            col(MealEntry.is_favorite).is_(False),
            col(MealEntry.leftover_of_day_index).is_(None),
        )
        .order_by(col(MealEntry.id).desc())
        .limit(40)
    )
    return MealPlanRequest(past_meals=list(dict.fromkeys(name[:50] for name in names))).past_meals


async def generate_plan_days(
    session: AsyncSession,
    user: User,
    payload: MealPlanRequest,
    days: int,
) -> tuple[list[SingleDayResponse], list[ShoppingListItem], int]:
    """Generate a day-by-day meal plan.

    Returns (days, shopping_list, past_dated_left_out): the last is how many
    fridge rows were kept away from the model because their date had passed
    (stock_for_generation), for the planner's notice.

    Honors ``payload.stock_only``: when true, drops any shopping-list items
    the LLM hallucinated (and warns, since it means the LLM ignored the
    no-shopping constraint).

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
    })
    past_meals: list[str] = list(payload.past_meals)
    meal_plan: list[SingleDayResponse] = []

    # Resolve the per-day layout with the same precedence everywhere the plan
    # flow is rendered:
    #   1. payload.day_layouts[i]  (explicit per-day override from the form)
    #   2. user.default_day_layout (saved preference)
    #   3. None                    (legacy meals_per_day path — LLM picks slots)
    #
    # Partial override (shorter day_layouts than days) is not a supported API
    # contract: POST /api/plan rejects any length mismatch with 422. So
    # request_layouts is either None/[] or exactly `days` long.
    request_layouts = payload.day_layouts or []
    user_default: list[str] | None = list(user.default_day_layout) if user.default_day_layout else None

    def _resolve_layout(i: int) -> list[str] | None:
        if request_layouts:
            return [slot.value for slot in request_layouts[i]]
        return user_default

    # Leftover links are decided UP FRONT, from the layouts alone, before any
    # generation happens. That ordering is the whole design: each day is a
    # separate LLM call that sees only prior meal *names*, so the model could
    # never author a correct cross-day index — but knowing the links in advance
    # lets us tell day D's call to cook a bigger batch of exactly one slot.
    #
    # Days with no resolved layout are skipped by the planner (see
    # plan_leftover_links): without knowing what slot N will be, we can't tell
    # the model which dish to scale.
    layouts: list[list[str] | None] = [_resolve_layout(i) for i in range(days)]
    # The limits vary by DIET, not by preference: a frozen infant puree reheats
    # happily three days later, an adult roast does not. See leftover_policy_for.
    leftover_policy = leftover_policy_for(payload.diet_types)
    leftover_plan: list[LeftoverAssignment] = (
        plan_leftover_links(layouts, policy=leftover_policy)
        if payload.leftover_policy == "auto"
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
    # them. None = no outline (one day, demo, switched off, or the call failed):
    # every day then gets the full request, as before outlines.
    outline: list[OutlineDay] | None = None
    if days > 1 and settings.week_outline_enabled and not (user.is_demo or settings.llm_mock):
        with first_choice(arm):
            outline = await draft_week(
                payload, remaining_ingredients, layouts,
                leftovers={(a.day_index, a.meal_index) for a in leftover_plan},
            )

    async def write_day(day_i0: int, brief: DayBrief) -> SingleDayResponse:
        day_index = day_i0 + 1
        day_req, planned_dishes, kept = brief
        slot_layout = _resolve_layout(day_i0)
        # Ask for a bigger batch of any slot that feeds a later leftover.
        slot_portions = (
            portions_for_day(leftover_plan, day_i0, len(slot_layout))
            if slot_layout
            else None
        )

        try:
            with first_choice(arm):
                single_day: SingleDayResponse | None = None
                if settings.use_rag:
                    try:
                        single_day = await generate_single_day_with_rag(
                            day_req, session, kitchen.household_id, mock=user.is_demo,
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
                        day_req, day_index=day_index, mock=user.is_demo,
                        slot_layout=slot_layout, slot_portions=slot_portions,
                        planned_dishes=planned_dishes, kept_for_other_days=kept,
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
        return single_day

    # With an outline no day needs another one's answer, so they are written at
    # the same time. Not with stock_only: there what a day really used must be
    # gone before the next one cooks. Not with USE_RAG: it reads the cookbook on
    # this request's session, which two tasks must never share.
    # ponytail: give that read its own session if USE_RAG is ever switched on.
    written: list[SingleDayResponse] = []
    if (
        outline is not None and settings.plan_parallel_days > 1
        and not payload.stock_only and not settings.use_rag
    ):
        written = await _write_at_once(
            write_day,
            briefs_at_once(
                payload.model_copy(update={"stock_items": remaining_ingredients}), outline,
                batches=[
                    max(portions_for_day(leftover_plan, d, len(day.dishes)), default=1)
                    for d, day in enumerate(outline)
                ],
            ),
            open_slots=[
                {i for i, dish in enumerate(day.dishes) if dish is None} - leftovers_by_day.get(d, {}).keys()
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
        remaining_ingredients = subtract_used_from_fridge(remaining_ingredients, single_day.meals)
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

    # Per-user "always have" staples are dropped from the list at generation
    # time (never on read), so older plans' frozen lists are untouched. The
    # user's include_spices preference is honored here deterministically too.
    staple_keys = await load_staple_keys(session, kitchen.household_id)
    shopping_items: list[ShoppingListItem] = compute_shopping_list_from_plan(
        meal_plan, initial_fridge, staples=staple_keys, include_spices=user.include_spices
    )
    if payload.stock_only:
        if shopping_items:
            logger.warning(
                "stock_only plan produced %d non-stock items — LLM hallucinated ingredients",
                len(shopping_items),
            )
        shopping_items = []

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
