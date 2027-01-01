import asyncio
import hashlib
import json
import logging
import math
import unicodedata
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Literal, cast

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ValidationError
from sqlalchemy import ColumnElement, and_, delete, func
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.api.deps import (
    app_language,
    get_current_user,
    require_active_subscription,
    require_generation_budget,
    usage_capture,
)
from app.core.ages import AgeBand, youngest_of
from app.core.config import settings
from app.core.country_whitelist import normalize_country
from app.core.diet_foods import with_diet_allergens
from app.core.dietary import Allergen
from app.core.errors import LocalizedHTTPException, resolve_locale
from app.core.food_key import food_key
from app.core.language_whitelist import normalize_language
from app.core.meal_types import MAIN_MEALS, MealType
from app.core.nutrition_reference import NutritionReference, nutrition_reference, sorted_form
from app.core.piece_key import piece_key
from app.core.rate_limit import limiter, user_id_key_func
from app.core.request_context import user_date_var
from app.core.storage_reference import CookCategory, StorageReference, storage_reference
from app.core.user_today import users_today
from app.db import get_session
from app.llm.client import first_choice
from app.llm.experiment import pick_arm
from app.llm.usage import LlmCallUsage
from app.models.db_models import MealEntry, MealPlan, User
from app.models.plan_models import (
    MAX_TURNED_DOWN,
    AddMealRequest,
    AllergenWarning,
    CalendarDay,
    CalendarMeal,
    CalendarPlanEntry,
    CalendarResponse,
    ConfirmPlanRequest,
    CookedFigures,
    CookPastMealsRequest,
    CookTemperatureLine,
    CookTemperatures,
    CookTemperaturesRequest,
    FavoriteToggleRequest,
    FinishPlanRequest,
    FinishPlanResponse,
    FinishPreview,
    FridgeItemDTO,
    IngredientAmount,
    MakeAgainRequest,
    MealEditRequest,
    MealEditResponse,
    MealEntrySummary,
    MealPlanRequest,
    MealPlanResponse,
    MealPlanSummary,
    MealProposal,
    MissingIngredientRequest,
    MissingIngredientResponse,
    MovedMeal,
    MoveMealPreview,
    MoveMealRequest,
    PastMeal,
    PlanMealEntry,
    PlannedMeal,
    PlanNutrition,
    PlanRepeatRequest,
    PlanScheduleResponse,
    PlanScheduleUpdate,
    ProposeMealRequest,
    RegeneratePlanRequest,
    Rest,
    SetRestRequest,
    ShoppingListItem,
    SingleDayResponse,
    StockItemDTO,
    TriedDish,
    TurnedDown,
    validate_plan_start_date,
)
from app.models.user_schemas import saved_tastes
from app.services.allergen_screen import ScreenError, edit_warnings
from app.services.another_dish import speaks_of_home
from app.services.cooked_figures import cooked_figures
from app.services.fridge_service import (
    MAX_FRIDGE_ITEMS,
    get_fridge_items,
    lock_kitchen,
    must_be_eaten,
    record_waste_entries,
)
from app.services.health_consent import (
    CONTRIBUTORS,
    ToWarnAbout,
    made_for,
    merged_request_json,
    plan_health_rows,
    request_to_store,
    require_contributor_consent,
    require_health_consent,
    resolve_eaters,
    saved_about_its_people,
    stored_request_json,
    traces_to_avoid,
    with_saved_now,
)
from app.services.kitchen import (
    Kitchen,
    household_members,
    households_enabled,
    load_entry,
    load_plan,
    visible_to,
)
from app.services.learned_foods import learned_table
from app.services.leftovers import (
    expand_leftover_groups,
    leftover_dependents,
    leftover_display_name,
    leftover_source_names,
    leftover_steps,
    refresh_leftover_text,
    validate_leftover_graph,
)
from app.services.meal_planner import generate_partial_day, settle_from_home, takes_more
from app.services.meal_proposals import SignedProposal, read_proposal, sign_proposal
from app.services.missing_ingredient import (
    SURFACE as MISSING_SURFACE,
)
from app.services.missing_ingredient import (
    NotInRecipeError,
    answer_missing,
    at_home_by_key,
    mark_listed,
    suggested,
)
from app.services.nutrition import plan_nutrition, reads_czech_first, recipe_key, unavailable
from app.services.pantry_service import load_staple_keys
from app.services.plan_repeat import (
    PlanHealthDataRemovedError,
    PlanNotForABabyError,
    PlanNotRepeatableError,
    PlanRepeatError,
    PlanUnsafeForEatersError,
    repeat_plan,
)
from app.services.plan_service import (
    CalendarMealRow,
    PlanGenerationError,
    clear_unconfirmed_plans,
    derive_plan_status,
    draft_calendar_meals,
    finish_plan_fridge,
    generate_plan_days,
    persist_meal_entries,
    preview_finish,
    put_food_back,
    recent_dishes,
    store_new_places,
    take_out_missing,
    use_food,
    without_missing,
)
from app.services.plan_shift import (
    MAX_MEALS_A_DAY,
    CannotMoveError,
    Position,
    move_later,
    place_for,
)
from app.services.planned_food import (
    past_uncooked,
    shown_fridge,
    spoils_by_waiting,
    stock_for_generation,
)
from app.services.recipe_retriever import EmbedProbe, embed_meal_entry, store_embedding
from app.services.rests import eat_by, rests_of
from app.services.rule_counts import add_to_today
from app.services.shopping import draft_shopping_list, hand_ticks_over
from app.services.step_amounts import follow_the_list
from app.services.stock_meals import helping_grams, made_as, turned_down
from app.services.telemetry import (
    latest_generation_id,
    record_correction,
    record_generation,
    resolve_owned_generation,
)
from app.services.token_usage import record_llm_usage
from app.services.week_outline import (
    OutlineDay,
    child_warnings,
    deal_home,
    eatable,
    in_one,
    is_cooked,
    may_be_eaten,
    wanted_foods,
)
from app.utils import (
    compute_shopping_list_from_plan,
    subtract_used_from_fridge,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/plan", tags=["plan"])
MeasurementSystem = Literal["none", "metric", "imperial"]
Variability = Literal["traditional", "experimental"]


def content_version(response_json: str) -> str:
    """Names one version of a plan's meals. Another member, or another device of
    the same one, changes the plan between two reads; a write that acts on the
    meals sends this back, and is refused when they are no longer the ones it
    saw. A digest of the stored text: no column to keep in step, and the date or
    the confirm, which change no meal, leave it alone."""
    return hashlib.sha256(response_json.encode()).hexdigest()[:16]


async def _with_row(
    session: AsyncSession, user: User, response: MealPlanResponse, plan: MealPlan
) -> MealPlanResponse:
    """The plan as the API answers it: what its row holds, over the inert copy
    in response_json. Every endpoint that answers a plan goes through here: the
    planner shows whichever answer came last, so one that left a field out would
    un-finish, un-date or lose the plan on screen."""
    response.plan_id = plan.id
    response.start_date = plan.start_date
    response.confirmed = plan.confirmed_at is not None
    response.people_count = plan.people_count
    response.finished_at = plan.finished_at
    response.content_version = content_version(plan.response_json)
    response.traces = await traces_to_avoid(session, user, [plan])
    response.diet_types, response.allergens = await made_for(session, plan) or (None, None)
    return response


async def _entry_ids(
    session: AsyncSession, plan: MealPlan, days: list[SingleDayResponse],
) -> list[list[int | None]]:
    """The row of every meal of ``days``, which are the plan's as it was read: a
    meal can move to another place (app.services.plan_shift), and a screen has
    to know it again there. No ids when a partner changed the plan since that
    read: they would stand beside other meals."""
    rows = await session.execute(
        select(MealEntry.day_index, MealEntry.meal_index, MealEntry.id)
        .join(MealPlan, col(MealPlan.id) == col(MealEntry.meal_plan_id))
        .where(col(MealPlan.id) == plan.id, col(MealPlan.response_json) == plan.response_json)
    )
    ids = {(day, meal): entry_id for day, meal, entry_id in rows}
    return [[ids.get((d, m)) for m in range(1, len(day.meals) + 1)] for d, day in enumerate(days, start=1)]


async def _place(
    session: AsyncSession, plan: MealPlan, days: list[SingleDayResponse], given: tuple[int, int], entry_id: int | None,
) -> tuple[int, int]:
    """Where the meal of that entry stands in ``days`` (0-based). Without such an
    entry the place the client gives: a draft, or a plan un-confirmed since."""
    if entry_id is None:
        return given
    ids = await _entry_ids(session, plan, days)
    return next(((d, m) for d, day in enumerate(ids) for m, found in enumerate(day) if found == entry_id), given)


def _same_meal(one: PlannedMeal, other: PlannedMeal) -> bool:
    """Equal but for what a move writes on every meal of the plan: where the
    source of leftovers stands, and which meal of the day it is."""
    moved = {"leftover_of": None, "day_slot": None}
    return one.model_copy(update=moved) == other.model_copy(update=moved)


def _cooking_counts() -> tuple[ColumnElement[int], ColumnElement[int]]:
    """How many meals of a plan are to be cooked, and how many of those are.
    Leftovers are in neither: they were cooked with their source meal."""
    own = col(MealEntry.leftover_of_day_index).is_(None)
    return func.count(col(MealEntry.id)).filter(own), func.count(col(MealEntry.cooked_at)).filter(own)


# GET /api/plan — List user's plans
@router.get("", response_model=list[MealPlanSummary])
async def list_plans(
    request: Request,
    limit: int | None = Query(
        default=None, ge=1, le=200,
        description="Max plans to return (newest first). Omit to return all.",
    ),
    offset: int = Query(default=0, ge=0, description="Plans to skip (pagination)."),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[MealPlanSummary]:
    """List the household's confirmed plans, and the drafts the current user
    holds (visible_to), with cooking status (single query).

    Newest first. limit/offset are optional and default to returning everything
    (backward-compatible); pass them to page as plan history grows.
    """
    kitchen = Kitchen.of(current_user)
    total_count = func.count(MealEntry.id).label("total_meals")  # type: ignore[arg-type]
    to_cook, cooked_count = _cooking_counts()

    stmt = (
        select(
            MealPlan,
            total_count,
            to_cook,
            cooked_count,
        )
        .outerjoin(MealEntry, MealEntry.meal_plan_id == MealPlan.id)  # type: ignore[arg-type]
        .where(
            visible_to(kitchen),
            # Cook Now plans are auto-confirmed on creation but shouldn't
            # appear in the multi-day plan catalog — their UX contract (1-day,
            # 1-meal, already cooked) doesn't match the "open this plan" flow.
            MealPlan.kind == "planned",
        )
        .group_by(MealPlan.id)  # type: ignore[arg-type]
        # id.desc() is a tiebreaker: created_at isn't unique (same-burst creates
        # can collide), and without a stable total order LIMIT/OFFSET pages can
        # duplicate or drop a row. The catalog index covers (household_id, created_at)
        # so the id tie-sort is a cheap in-memory step on rare collisions.
        .order_by(
            MealPlan.created_at.desc(),  # type: ignore[attr-defined]
            MealPlan.id.desc(),  # type: ignore[union-attr]
        )
    )
    if offset:
        stmt = stmt.offset(offset)
    if limit is not None:
        stmt = stmt.limit(limit)
    result = await session.execute(stmt)
    rows = result.all()

    return [
        MealPlanSummary(
            id=plan.id,
            created_at=plan.created_at,
            days=plan.days,
            meals_per_day=plan.meals_per_day,
            people_count=plan.people_count,
            start_date=plan.start_date,
            status=derive_plan_status(
                meals_to_cook,
                cooked_meals,
                plan.finished_at,
                confirmed=plan.confirmed_at is not None,
            ),
            total_meals=total_meals,
            meals_to_cook=meals_to_cook,
            cooked_meals=cooked_meals,
            finished_at=plan.finished_at,
        )
        for plan, total_meals, meals_to_cook, cooked_meals in rows
        if plan.id is not None  # a selected row always has one
    ]


async def _past_meals(session: AsyncSession, kitchen: Kitchen) -> list[PastMeal]:
    today = users_today(user_date_var.get())
    return [
        PastMeal(meal_entry_id=entry.id, day=day, name=entry.name, meal_type=entry.meal_type)
        for entry, day in await past_uncooked(session, kitchen.household_id, today)
        if entry.id is not None
    ]


# GET /api/plan/past-meals: before GET /{plan_id}, like /calendar below.
@router.get("/past-meals", response_model=list[PastMeal])
async def past_meals(
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[PastMeal]:
    """The meals of the last two weeks nobody marked as cooked, for the fridge
    to ask about: it still lists their food (planned_food.past_uncooked)."""
    return await _past_meals(session, Kitchen.of(current_user))


# GET /api/plan/rests: before GET /{plan_id} as well
@router.get("/rests", response_model=list[Rest])
async def rests(
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[Rest]:
    """What is left at home of the meals cooked."""
    return await rests_of(session, Kitchen.of(current_user).household_id)


# GET /api/plan/cooked-figures: before GET /{plan_id} as well
@router.get("/cooked-figures", response_model=CookedFigures)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def get_cooked_figures(
    request: Request,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
    ref: NutritionReference = Depends(nutrition_reference),
) -> CookedFigures:
    """Every meal the household marked as cooked, with one serving's figures: the
    phone app writes them to Apple Health or Health Connect when asked in Settings."""
    return await cooked_figures(session, Kitchen.of(current_user).household_id, ref)


# GET /api/plan/calendar — scheduled plans overlapping a date window.
# MUST be registered before GET /{plan_id}, or "calendar" is parsed as a plan_id
# (→ 422). Read-only; no rate limit, matching the other plan GETs.
@router.get("/calendar", response_model=CalendarResponse)
async def plan_calendar(
    request: Request,
    from_date: date = Query(
        ..., alias="from", description="Window start (YYYY-MM-DD), inclusive."
    ),
    to_date: date = Query(
        ..., alias="to", description="Window end (YYYY-MM-DD), inclusive."
    ),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> CalendarResponse:
    """The household's confirmed, scheduled ('planned') plans, and the dated
    drafts the current user holds, whose date span overlaps [from, to], each expanded
    into per-day cells (with meal names) the frontend places on the grid.
    Bounded to a 92-day window."""
    kitchen = Kitchen.of(current_user)
    if to_date < from_date:
        raise HTTPException(status_code=422, detail="`to` must be on or after `from`.")
    if (to_date - from_date).days > 92:
        raise HTTPException(
            status_code=422, detail="Date range too large (max 92 days)."
        )

    # A plan spans [start_date, start_date + days - 1]. No fixed length here: a
    # moved meal can add a day to the 7 a plan is made for.
    to_cook, cooked_count = _cooking_counts()
    stmt = (
        select(MealPlan, to_cook, cooked_count)
        .outerjoin(MealEntry, col(MealEntry.meal_plan_id) == col(MealPlan.id))
        .where(
            visible_to(kitchen),
            col(MealPlan.kind) == "planned",
            col(MealPlan.start_date).is_not(None),
            col(MealPlan.start_date) + col(MealPlan.days) > from_date,
            col(MealPlan.start_date) <= to_date,
        )
        .group_by(col(MealPlan.id))
        .order_by(col(MealPlan.start_date))
    )
    rows = (await session.execute(stmt)).all()

    plan_ids = [plan.id for plan, _t, _c in rows if plan.id is not None]
    # plan_id → day_index → meals. Every field comes straight off the entry's
    # columns (leftover ones from the projection): meal_json is an opaque str,
    # and parsing every blob in a 92-day window would put a ValidationError 500
    # on a hot read path.
    meals_by_plan: dict[int, dict[int, list[CalendarMealRow]]] = {}
    if plan_ids:
        e_stmt = (
            select(MealEntry)
            .where(col(MealEntry.meal_plan_id).in_(plan_ids))
            .order_by(col(MealEntry.day_index), col(MealEntry.meal_index))
        )
        for entry in (await session.execute(e_stmt)).scalars().all():
            meals_by_plan.setdefault(entry.meal_plan_id, {}).setdefault(
                entry.day_index, []
            ).append(
                CalendarMealRow(
                    name=entry.name,
                    meal_index=entry.meal_index,
                    meal_type=entry.meal_type,
                    cooked=entry.cooked_at is not None,
                    leftover_of_day=entry.leftover_of_day_index,
                    leftover_source_name=entry.leftover_source_name,
                )
            )
    # A draft has no entries yet: its meals come from its stored plan. Only
    # the dated drafts this user holds reach here, so it parses a handful at most.
    for plan, _t, _c in rows:
        if plan.confirmed_at is None and plan.id is not None:
            meals_by_plan[plan.id] = draft_calendar_meals(plan)

    plans: list[CalendarPlanEntry] = []
    for plan, meals_to_cook, cooked_meals in rows:
        # Narrowed by the WHERE (id assigned post-flush; start_date IS NOT NULL).
        assert plan.id is not None and plan.start_date is not None
        by_day = meals_by_plan.get(plan.id, {})

        def _to_calendar_meal(raw: CalendarMealRow, start: date) -> CalendarMeal:
            # leftover_of_day is 1-based (MealEntry convention), so day N sits
            # on start_date + (N - 1). Resolve here: the source day can fall
            # outside the requested window, so the client can't work it out.
            src = raw.leftover_of_day
            return CalendarMeal(
                name=raw.name,
                meal_index=raw.meal_index,
                meal_type=raw.meal_type,
                cooked=raw.cooked,
                is_leftover=src is not None,
                source_date=None if src is None else start + timedelta(days=src - 1),
                source_name=None if src is None else raw.leftover_source_name,
            )

        cells = [
            CalendarDay(
                date=plan.start_date + timedelta(days=d - 1),
                day_index=d,
                meals=[
                    _to_calendar_meal(raw, plan.start_date)
                    for raw in by_day.get(d, [])
                ],
            )
            for d in range(1, plan.days + 1)
        ]
        plans.append(
            CalendarPlanEntry(
                plan_id=plan.id,
                start_date=plan.start_date,
                status=derive_plan_status(
                    meals_to_cook,
                    cooked_meals,
                    plan.finished_at,
                    confirmed=plan.confirmed_at is not None,
                ),
                days=cells,
            )
        )
    return CalendarResponse(plans=plans)


# GET /api/plan/{plan_id} — Get full plan detail
@router.get("/{plan_id}", response_model=MealPlanResponse)
async def get_plan_detail(
    request: Request,
    plan_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealPlanResponse:
    """Get the full plan detail (parsed from response_json). A draft the user
    does not hold is a 404, so a phone still showing that plan lets it go."""
    plan = await load_plan(session, Kitchen.of(current_user), plan_id)

    try:
        plan_obj = MealPlanResponse.model_validate_json(plan.response_json)
    except ValidationError as exc:
        logger.exception("Failed to parse response_json for plan %d", plan_id)
        raise LocalizedHTTPException(500, "plan_data_unreadable") from exc

    plan_obj.entry_ids = await _entry_ids(session, plan, plan_obj.days)
    return await _with_row(session, current_user, plan_obj, plan)


@router.get("/{plan_id}/nutrition", response_model=PlanNutrition)
async def get_plan_nutrition(
    plan_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
    ref: NutritionReference = Depends(nutrition_reference),
) -> PlanNutrition:
    """Approximate energy and macros per meal and per day, computed now from
    the stored plan and the reviewed table, Ciqual plus a few Open Food Facts
    label medians (app.services.nutrition).

    Household members see the same figures, and drafts work because they have a
    plan row (for who holds them, as GET /plan/{id}). Cook Now plans
    record no language, so their ingredients cannot be keyed: unavailable."""
    plan = await load_plan(session, Kitchen.of(current_user), plan_id)
    if plan.kind == "cook_now":
        return unavailable("cook_now")
    try:
        plan_obj = MealPlanResponse.model_validate_json(plan.response_json)
        request = MealPlanRequest.model_validate_json(await stored_request_json(session, plan))
    except ValidationError as exc:
        logger.exception("Failed to parse plan %d for nutrition", plan_id)
        raise LocalizedHTTPException(500, "plan_data_unreadable") from exc
    figures = plan_nutrition(
        request, plan_obj.days, people_count=plan.people_count, ref=ref, learned=await learned_table(session),
    )
    figures.entry_ids = await _entry_ids(session, plan, plan_obj.days)
    return figures


@router.get("/{plan_id}/shopping", response_model=list[ShoppingListItem])
async def get_draft_shopping_list(
    plan_id: int,
    today: date | None = Query(default=None, description="The user's local date, YYYY-MM-DD."),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[ShoppingListItem]:
    """A draft's own shopping list (B9), worked out on every read: what
    confirming it would add to the household's one list (GET /api/shopping).
    A draft is for who holds it, as in the plan list. A confirmed plan's food is on
    that list already, so asking for it here is a 409."""
    kitchen = Kitchen.of(current_user)
    plan = await load_plan(session, kitchen, plan_id)
    if plan.confirmed_at is not None:
        raise LocalizedHTTPException(409, "plan_shopping_confirmed")
    try:
        days = MealPlanResponse.model_validate_json(plan.response_json).days
    except ValidationError as exc:
        logger.exception("Failed to parse plan %d for its draft shopping list", plan_id)
        raise LocalizedHTTPException(500, "plan_data_unreadable") from exc
    # ponytail: no lock on a read, as GET /api/shopping; a write landing
    # between its queries skews one answer, and that write refetches the list.
    return await draft_shopping_list(
        session,
        kitchen.household_id,
        users_today(today or user_date_var.get()),
        plan_id=plan_id,
        request_json=plan.request_json,
        days=days,
    )


class _PlanLanguage(BaseModel):
    """The one field cook mode reads from a stored plan request: never its
    diets, which are health data."""

    language: str | None = None


def _plan_language(plan: MealPlan) -> str | None:
    """The language a plan's meals are written in, normalised as generation
    normalises it; None for a Cook Now plan (it records none) or a request that
    no longer parses."""
    if plan.kind == "cook_now":
        return None
    try:
        stored = _PlanLanguage.model_validate_json(plan.request_json).language
    except ValidationError:
        logger.warning("Plan %d has an unreadable request; its language is unknown", plan.id)
        return None
    return normalize_language(stored or "")


async def _recipe_language(
    session: AsyncSession, user: User, meal_entry_id: int | None, fallback: str,
) -> str:
    """The language a dish's ingredient names are written in: its plan's for a
    planned meal, which a household member's app or a later switch may not
    share, else `fallback`: the app's, which Cook Now writes in."""
    if meal_entry_id is None:
        return fallback
    kitchen = Kitchen.of(user)
    entry = await session.get(MealEntry, meal_entry_id)
    if entry is None or entry.household_id != kitchen.household_id:
        raise LocalizedHTTPException(404, "plan_meal_not_found")
    plan = await load_plan(session, kitchen, entry.meal_plan_id)
    return _plan_language(plan) or fallback


def _cook_keys(storage: StorageReference) -> dict[tuple[str, str], CookCategory]:
    """cook_keys.csv by its rows' words, as names are matched against it."""
    return {(lang, sorted_form(lang, key)): category for (lang, key), category in storage.cook_keys.items()}


def _cook_category(
    ing: IngredientAmount, language: str, ref: NutritionReference, storage: StorageReference,
    cook_keys: Mapping[tuple[str, str], CookCategory],
) -> CookCategory | None:
    """An ingredient's cook category, None for none. cook_keys.csv holds the
    whole birds and fish and bone-in pieces nutrition's waste gate keeps out
    of aliases.csv. On a Czech recipe a Czech name in it is read first; any
    other ingredient takes map.csv's category for the food the nutrition
    resolver finds, else cook_keys.csv's for the key the resolver used."""
    # The Czech name first, as the Czech index goes first for nutrition:
    # name_en can drop the bone ("celá kachna" comes back as "duck"). No cook
    # key is in the Czech index (a gate), so this never overrides a Czech
    # match. It does override a name_en match, on purpose: "kuřecí stehna s
    # kostí" sent as "chicken thighs" resolves to a food. Nothing checks the
    # two agree; today both say poultry.
    if reads_czech_first(language) and (category := cook_keys.get(("cs", sorted_form("cs", ing.name)))):
        return category
    key = recipe_key(ing, language, ref)
    if key is None:
        return None
    hit = ref.lookup(*key)
    if hit is not None:
        row = storage.foods.get(hit[1].id)
        return row.cook_category if row is not None else None
    lang, name = key
    return cook_keys.get((lang, sorted_form(lang, name)))


@router.post("/cook-temperatures", response_model=CookTemperatures)
@limiter.limit("60/minute", key_func=user_id_key_func)
async def get_cook_temperatures(
    request: Request,
    body: CookTemperaturesRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
    ref: NutritionReference = Depends(nutrition_reference),
    storage: StorageReference = Depends(storage_reference),
) -> CookTemperatures:
    """The cooking-temperature lines for a dish in cook mode
    (docs/food-storage-design.md, slice 7). Each ingredient goes through the
    nutrition resolver in the language the recipe is written in, then
    map.csv; the whole birds and fish and bone-in pieces the resolver never
    finds go through cook_keys.csv instead (_cook_category has the order).
    Every matched category with a figure gives one line, in rules.csv order.

    The ingredients come from the client, so an unsaved Cook Now edit counts
    too. A meal_entry_id only names the plan whose language to use; it is
    kitchen-scoped, and no diet or health data is read. A client-written
    name_en is trusted here, unlike in the allergen screen: it only changes
    advice its own sender sees, and nothing is stored.

    A category with no figure gives no line. That is whole cuts, whose only
    advice is the FSA's note that they can be served pink: adult advice, and
    cook mode cannot tell a baby's plan from an adult's (design decision 6)."""
    language = await _recipe_language(session, current_user, body.meal_entry_id, app_language(request))
    cook_keys = _cook_keys(storage)
    rules = storage.cook_rules(_cook_category(ing, language, ref, storage, cook_keys) for ing in body.ingredients)
    return CookTemperatures(lines=[
        CookTemperatureLine(
            category=rule.category, core_c=rule.core_c, hold_c=rule.hold_c, hold_min=rule.hold_min,
            us_only=rule.us_only, sources=list(rule.sources),
        )
        for rule in rules
        if rule.core_c is not None
    ])


# POST /api/plan/{plan_id}/repeat — copy a plan forward to a new date
@router.post("/{plan_id}/repeat", response_model=MealPlanResponse)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def repeat_plan_endpoint(
    request: Request,
    plan_id: int,
    payload: PlanRepeatRequest,
    current_user: User = Depends(require_active_subscription),
    session: AsyncSession = Depends(get_session),
) -> MealPlanResponse:
    """"Repeat this week": copy an existing plan's meals to a new start date.

    Gated on ``require_active_subscription``, NOT ``require_generation_budget``
    like the endpoints above it. There is no LLM call here, so there is no
    budget to charge — but a lapsed subscriber should not keep minting plans, so
    the entitlement gate stays. That difference is the whole reason this is a
    separate endpoint rather than a flag on POST /plan.

    Deliberately does NOT call ``clear_unconfirmed_plans``, which plan creation
    does: that sweep deletes the user's unconfirmed plans, and repeating an
    unconfirmed plan would delete the source out from under the copy. The next
    real generation still sweeps, so repeats do not accumulate forever — a
    repeat you never confirm has exactly the lifetime any unconfirmed plan has.
    """
    # Before any read: the copy stores the source's request, so it serializes
    # with a consent withdrawal like every other save (see repeat_plan).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    plan = await load_plan(session, kitchen, plan_id)

    try:
        copy = await repeat_plan(
            session, current_user, plan, payload.start_date, payload,
            payload.diet_types, payload.allergens, payload.traces,
        )
    except PlanNotRepeatableError as exc:
        # A Cook Now recipe, not a week. See repeat_plan for why this is a
        # server-side refusal and not left to the UI.
        raise LocalizedHTTPException(422, "plan_repeat_not_repeatable") from exc
    except PlanHealthDataRemovedError as exc:
        raise LocalizedHTTPException(409, "plan_repeat_health_data_removed") from exc
    except PlanNotForABabyError as exc:
        raise LocalizedHTTPException(409, "plan_repeat_not_for_a_baby") from exc
    except PlanUnsafeForEatersError as exc:
        if exc.meal is None:
            raise LocalizedHTTPException(
                409,
                "plan_repeat_unscreened_for_you" if exc.alone else "plan_repeat_unscreened_for_eaters",
            ) from exc
        # The meal names come from the plan, in its own language.
        raise LocalizedHTTPException(
            409,
            "plan_repeat_unsafe_for_you" if exc.alone else "plan_repeat_unsafe_for_eaters",
            meal=exc.meal,
        ) from exc
    except PlanRepeatError as exc:
        # The row is real and owned; its stored JSON just predates a schema
        # change. Say that, rather than 500-ing on someone's oldest plan.
        # Reuses the existing `plan_data_unreadable` key rather than minting a
        # repeat-specific one: it already says exactly this, in both languages.
        raise LocalizedHTTPException(422, "plan_data_unreadable") from exc

    await session.commit()
    await session.refresh(copy)

    return await _with_row(session, current_user, MealPlanResponse.model_validate_json(copy.response_json), copy)


# DELETE /api/plan/{plan_id}
@router.delete("/{plan_id}", status_code=204)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def delete_plan(
    request: Request,
    plan_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Delete a plan and its associated meal entries.

    The fridge stays as it is: the food planned for meals not cooked is in it
    already, and what the cooked ones used is gone.

    Refuses (409) if any meal entry on the plan is in the user's cookbook.
    Cookbook membership outlives the plan it was first cooked in, so silently
    cascading the delete would destroy data the user explicitly chose to keep.
    The user must un-favorite (or just leave the plan around) — the path is
    deliberate to avoid surprising data loss now that the cookbook is a
    visible UI surface.
    """
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    plan = await load_plan(session, kitchen, plan_id)

    favorite_count = (
        await session.execute(
            select(func.count()).where(
                MealEntry.meal_plan_id == plan_id,
                MealEntry.is_favorite.is_(True),  # type: ignore[attr-defined]
            )
        )
    ).scalar() or 0
    if favorite_count > 0:
        raise LocalizedHTTPException(
            409, "plan_favorites_block_delete", count=favorite_count
        )

    # Delete meal entries first (no cascade in SQLModel by default)
    await session.execute(
        delete(MealEntry).where(MealEntry.meal_plan_id == plan_id)  # type: ignore[arg-type]
    )
    await session.delete(plan)
    await session.commit()

    return Response(status_code=204)


# PATCH /api/plan/{plan_id} — reschedule (or unschedule) the calendar date
@router.patch("/{plan_id}", response_model=PlanScheduleResponse)
@limiter.limit("20/minute", key_func=user_id_key_func)
async def reschedule_plan(
    request: Request,
    plan_id: int,
    payload: PlanScheduleUpdate,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> PlanScheduleResponse:
    """Set or clear a plan's calendar start date. A null start_date unschedules
    the plan — it drops off the calendar but keeps its positional day ordering.
    Works on any plan the user can see (whether it was dated at generation,
    at confirm, or never)."""
    kitchen = Kitchen.of(current_user)
    plan = await load_plan(session, kitchen, plan_id)

    plan.start_date = payload.start_date
    session.add(plan)
    await session.commit()
    await session.refresh(plan)

    assert plan.id is not None  # narrowed by the successful load above
    return PlanScheduleResponse(plan_id=plan.id, start_date=plan.start_date)


# POST /api/plan — Create plan (MealEntry rows created on confirm, not here)
@router.post("", response_model=MealPlanResponse)
@limiter.limit("3/minute", key_func=user_id_key_func)
async def plan_meals_for_user(
    request: Request,
    days: int = Query(ge=1, le=7, description="Number of days to plan (1-7)"),
    start_date: date | None = Query(
        default=None,
        description="Optional calendar date the plan's Day 1 maps to (YYYY-MM-DD).",
    ),
    payload: MealPlanRequest = ...,  # type: ignore[assignment]
    current_user: User = Depends(require_generation_budget),
    session: AsyncSession = Depends(get_session),
    usages: list[LlmCallUsage] = Depends(usage_capture("meal_plan")),
) -> MealPlanResponse:
    kitchen = Kitchen.of(current_user)
    # Before the request is stored or reaches an LLM (app.services.health_consent).
    require_health_consent(current_user, payload)

    # Defense-in-depth: even though PATCH /api/users whitelists the country,
    # legacy rows (pre-whitelist) may hold arbitrary values. Normalize here
    # before templating into the LLM system prompt.
    payload.country = normalize_country(current_user.country or "")
    # Whatever the body says: server-owned, like everything set here.
    payload.language = app_language(request)

    ms_raw = (current_user.measurement_system or "metric").strip().lower()
    if ms_raw not in ("none", "metric", "imperial"):
        ms_raw = "metric"
    payload.measurement_system = cast(MeasurementSystem, ms_raw)

    var_raw = (current_user.variability or "traditional").strip().lower()
    if var_raw not in ("traditional", "experimental"):
        var_raw = "traditional"
    payload.variability = cast(Variability, var_raw)

    payload.include_spices = bool(current_user.include_spices)
    payload.tastes = saved_tastes(current_user)

    # Server-owned, exactly like the fields above: overwrite whatever the client
    # sent. MealPlanRequest is bound from the public request body, so leaving
    # this client-settable would let anyone reading the auto-generated schema
    # opt into a half-built feature (regeneration + edit fan-out land in the
    # next slice; until then a link that survives a regenerate silently
    # retargets to a different dish and the plan under-buys).
    #
    # When leftovers ship for real this becomes a per-user preference read off
    # the User row, the same way include_spices is above.
    payload.leftover_policy = "auto" if settings.leftovers_enabled else "none"

    if payload.day_layouts is not None and len(payload.day_layouts) != days:
        raise HTTPException(
            status_code=422,
            detail=(
                f"day_layouts length ({len(payload.day_layouts)}) must match "
                f"days query param ({days})."
            ),
        )

    # Validate the schedule date up front — fail fast before burning an LLM call.
    try:
        validate_plan_start_date(start_date)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    # Who eats: the model gets their diets and allergies merged and the age of
    # the youngest child; what is saved about each eater is stored as a row of
    # its own, never folded into the typed ones. Someone who cooks for nobody
    # else gets payload back as is.
    generation_request, health_entries = await resolve_eaters(session, current_user, payload)

    try:
        meal_plan, shopping_items, past_dated_left_out = await generate_plan_days(
            session, current_user, generation_request, days, start_date,
        )
    except ScreenError as exc:
        # Fail-closed with a specific, honest message that names the allergen we
        # couldn't avoid. 422 not 502: the request is well-formed but can't be
        # satisfied as stated — a transient-retry 502 would send the user in
        # circles on the same restrictive request.
        raise HTTPException(422, exc.user_detail(resolve_locale(request))) from exc
    except PlanGenerationError as exc:
        raise LocalizedHTTPException(502, "plan_generation_failed") from exc

    response_obj = MealPlanResponse(
        plan_id=None,
        days=meal_plan,
        shopping_list=shopping_items,
    )

    # After the LLM, before the first write: serializes this save with a
    # consent withdrawal (request_to_store below relies on it).
    await lock_kitchen(session, kitchen)
    # The plan's diets and allergens go to planhealth rows, one per
    # contributor; without them if anyone's consent was withdrawn while
    # generating. Before the cleanup: it locks the contributors' accounts,
    # which must come before deleting old rows that point at them.
    stored = await request_to_store(session, current_user, generation_request, health_entries)
    # Clean up this member's old unconfirmed plans before saving a new one
    await clear_unconfirmed_plans(session, kitchen)

    # Save MealPlan to DB (no MealEntry rows yet — created on confirm).
    plan = MealPlan(
        household_id=kitchen.household_id,
        created_by_user_id=kitchen.user_id,
        days=days,
        start_date=start_date,
        meals_per_day=payload.meals_per_day,
        people_count=payload.people_count,
        request_json=stored.request_json,
        response_json=response_obj.model_dump_json(),
    )
    session.add(plan)
    await session.flush()  # assign plan.id so the generation row can link to it
    stored.add_rows(session, plan)

    # Telemetry: bank the pristine machine output before any user edits. Shares
    # this transaction, so it persists iff the plan does. Best-effort — see
    # app.services.telemetry.
    record_generation(
        session,
        user_id=kitchen.user_id,
        surface="meal_plan",
        # Reuse the strings already serialized onto the plan — avoids a second
        # dump and guarantees the captured snapshot is byte-identical to what
        # was stored, even if plan serialization later gains exclude=/by_alias.
        output_json=plan.response_json,
        request_json=plan.request_json,
        meal_plan_id=plan.id,
    )
    # Token accounting for this plan's generation call(s) — shares the plan's
    # transaction, linked to the plan.
    record_llm_usage(
        session,
        user_id=kitchen.user_id,
        surface="meal_plan",
        usages=usages,
        meal_plan_id=plan.id,
    )

    await session.commit()
    await session.refresh(plan)
    # After response_json was serialized, so the stored copy keeps 0.
    response_obj.past_dated_left_out = past_dated_left_out

    return await _with_row(session, current_user, response_obj, plan)


async def _asked_for(session: AsyncSession, current_user: User, plan: MealPlan) -> tuple[MealPlanRequest, MealPlanResponse]:
    """What a stored plan was made for, as a model may be asked for more meals of
    it: with its health data, everybody's consent and what they have saved since."""
    assert plan.id is not None  # loaded by load_plan
    health_rows = (await plan_health_rows(session, [plan.id])).get(plan.id, [])
    try:
        original_req = MealPlanRequest.model_validate_json(
            merged_request_json(plan, health_rows)
        )
        original_resp = MealPlanResponse.model_validate_json(plan.response_json)
    except ValidationError as exc:
        logger.exception("Failed to parse stored data for plan %d", plan.id)
        raise LocalizedHTTPException(500, "plan_data_unreadable") from exc
    if original_req.health_data_removed:
        # Its allergens are gone: new meals could not be screened against them.
        raise LocalizedHTTPException(409, "plan_health_data_removed")
    # The stored request goes back to the LLM, so it needs the consent of each
    # person whose data it holds, as a new one would (see health_consent).
    await require_contributor_consent(session, current_user, health_rows, original_req)
    original_req = await with_saved_now(session, current_user, health_rows, original_req)
    original_req.tastes = saved_tastes(current_user)  # whoever asks now: nobody's are stored
    original_req.first_day = plan.start_date

    # Plans stored before the whitelists landed can carry arbitrary strings.
    # Normalize before templating into the system prompt, same as
    # plan_meals_for_user does for the live-user path.
    original_req.language = normalize_language(original_req.language or "") or "English"
    original_req.country = normalize_country(original_req.country or "")
    return original_req, original_resp


# POST /api/plan/{plan_id}/regenerate
@router.post("/{plan_id}/regenerate", response_model=MealPlanResponse)
@limiter.limit("3/minute", key_func=user_id_key_func)
async def regenerate_plan(
    request: Request,
    plan_id: int,
    body: RegeneratePlanRequest,
    current_user: User = Depends(require_generation_budget),
    session: AsyncSession = Depends(get_session),
    usages: list[LlmCallUsage] = Depends(usage_capture("regenerate")),
) -> MealPlanResponse:
    """Regenerate unfrozen meals in an existing plan, keeping frozen meals intact.
    Only for tabs still running the bundle before 2027-01-02: the draft makes one
    dish at a time since (``make_again``). DELETE after 2027-01-31."""

    # 1) Load plan & ownership check
    kitchen = Kitchen.of(current_user)
    plan = await load_plan(session, kitchen, plan_id)
    # What the frozen meals are copied from; re-checked under the lock below.
    response_json_read = plan.response_json

    if hasattr(plan, "confirmed_at") and plan.confirmed_at:
        raise LocalizedHTTPException(409, "plan_regenerate_confirmed")
    # Here, before the model is asked or an all-locked plan is handed back as
    # agreed. No lock: it can't be held until the answer, and what lands after
    # this read is caught by the comparison under the lock at the end.
    if body.content_version not in (None, content_version(response_json_read)):
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")

    # 2) What the plan was made for, and its meals
    original_req, original_resp = await _asked_for(session, current_user, plan)
    original_req.first_day = body.start_date or original_req.first_day

    # 3) Build frozen set for fast lookup
    frozen_set: set[tuple[int, int]] = {
        (fm.day_index, fm.meal_index) for fm in body.frozen_meals
    }

    # Validate indices are in bounds
    for fm in body.frozen_meals:
        if fm.day_index >= len(original_resp.days):
            raise HTTPException(status_code=422, detail=f"day_index {fm.day_index} out of bounds")
        day_meals = original_resp.days[fm.day_index].meals
        if fm.meal_index >= len(day_meals):
            raise HTTPException(
                status_code=422,
                detail=f"meal_index {fm.meal_index} out of bounds for day {fm.day_index}",
            )

    # 3b) Grow the frozen set so every leftover link group is atomically in or
    # out. Regeneration replaces meals POSITIONALLY without changing list
    # lengths, so a link whose source is regenerated stays in bounds and
    # resolves to a different dish — silently, and the plan then under-buys
    # because the leftover's ingredients were already excluded from the
    # shopping list. Freezing groups together makes that unreachable rather
    # than something to detect afterwards.
    #
    # Runs regardless of settings.leftovers_enabled: the flag gates CREATING
    # links, but a plan generated while it was on must stay coherent if it is
    # later turned off.
    expanded_frozen = expand_leftover_groups(frozen_set, original_resp)
    if expanded_frozen != frozen_set:
        logger.info(
            "Expanded frozen set for leftover groups: %s -> %s",
            sorted(frozen_set), sorted(expanded_frozen),
        )
    frozen_set = expanded_frozen

    # Each leftover's source name as it stands NOW. Compared after the merge to
    # catch a silent retarget; the indices stay valid either way, so identity is
    # the only usable detector.
    source_names_before = leftover_source_names(original_resp)

    # 4) If all meals are frozen, return existing plan unchanged
    total_meals = sum(len(d.meals) for d in original_resp.days)
    if len(frozen_set) >= total_meals:
        return await _with_row(session, current_user, original_resp, plan)

    # 5) Re-load current fridge from DB, past-dated food left out (as for a new plan)
    remaining_ingredients, past_dated_left_out = await stock_for_generation(
        session, kitchen.household_id, current_user.need_to_use_enabled
    )
    initial_fridge: list[StockItemDTO] = [ing.model_copy() for ing in remaining_ingredients]
    remaining_ingredients = eatable(remaining_ingredients, original_req)
    original_req.has_at_home(remaining_ingredients)
    staple_keys = await load_staple_keys(session, kitchen.household_id)

    # A day is written without seeing the others, so it is told what the whole
    # plan has, the days after it too: kept dishes not to repeat, and only those
    # wanted foods that no kept meal uses. With the full list every new meal was
    # built on a food the week already had.
    past_meals: list[str] = [
        *original_req.past_meals,
        *await recent_dishes(session, kitchen.household_id),
        *(m.name for d in original_resp.days for m in d.meals),
    ]
    kept = [original_resp.days[d].meals[m] for d, m in sorted(frozen_set)]
    still_wanted = [f for f in wanted_foods(original_req) if not is_cooked(f, kept)]
    days_to_write = sum(
        any((d, m) not in frozen_set for m in range(len(day.meals)))
        for d, day in enumerate(original_resp.days)
    )
    # The kept meals made only from home have the first claim on the food. The new
    # ones in place of such meals are dealt theirs, as in a new plan; the others
    # are cooked from what is left and with shopping.
    remaining_ingredients = subtract_used_from_fridge(remaining_ingredients, [m for m in kept if m.from_home])
    dealt: dict[tuple[int, int], list[StockItemDTO]] = {}
    if again_from_home := {
        (d, m): original_req.people_count
        for d, day in enumerate(original_resp.days) for m, meal in enumerate(day.meals)
        if (meal.from_home or meal.home_asked) and (d, m) not in frozen_set
    }:
        dealt, remaining_ingredients = deal_home(
            remaining_ingredients,
            [OutlineDay(dishes=[None] * len(day.meals)) for day in original_resp.days],
            again_from_home, original_req.language,
            mains=[(d, m) for d, m in again_from_home if original_resp.days[d].meals[m].meal_type in MAIN_MEALS],
        )
    new_days: list[SingleDayResponse] = []
    # One roll per regeneration, as for a new plan (app/llm/experiment.py).
    arm = pick_arm()

    # 6) Loop day-by-day
    for day_index, day in enumerate(original_resp.days):
        frozen_meals_this_day = []
        unfrozen_indices = []

        for meal_index, meal in enumerate(day.meals):
            if (day_index, meal_index) in frozen_set:
                frozen_meals_this_day.append((meal_index, meal))
            else:
                unfrozen_indices.append(meal_index)

        if not unfrozen_indices:
            # All meals frozen — keep day as-is
            new_days.append(day)
            remaining_ingredients = subtract_used_from_fridge(
                remaining_ingredients, [m for m in day.meals if not m.from_home]
            )
            continue

        # Subtract frozen meals from fridge first
        frozen_only = [m for _, m in frozen_meals_this_day]
        remaining_ingredients = subtract_used_from_fridge(
            remaining_ingredients, [m for m in frozen_only if not m.from_home]
        )

        # Capture the meals we're about to replace, and what they had replaced
        # themselves. Feeding them to the prompt — both in a dedicated "rejected" block and in past_meals —
        # stops the LLM from returning a near-identical reskin.
        replaced = [dish for i in unfrozen_indices for dish in turned_down(day.meals[i], original_req.language)]

        # Build request for partial generation
        day_req = original_req.model_copy()
        day_req.first_day = original_req.first_day and original_req.first_day + timedelta(days=day_index)
        day_req.past_meals = [*past_meals]
        # Dealt out over the days still to be written, the rest waits for them.
        wanted_today = still_wanted[:math.ceil(len(still_wanted) / days_to_write)]
        days_to_write -= 1

        merged_meals = list(day.meals)  # copy original order
        from_home = [i for i in unfrozen_indices if (day_index, i) in dealt]
        try:
            for indices in filter(None, (from_home, [i for i in unfrozen_indices if i not in from_home])):
                day_req.stock_only = indices is from_home
                day_req.stock_items = [
                    *in_one(row for i in from_home for row in dealt[day_index, i]),
                    # What goes with a dish is in nobody's part.
                    *(s for s in remaining_ingredients if helping_grams(s.name, original_req.language) is None),
                ] if day_req.stock_only else must_be_eaten(original_req, remaining_ingredients, _last_day_of(plan, original_resp))
                there = {food_key(s.name) for s in day_req.stock_items}
                day_req.ingredients_to_use = [
                    f for f in wanted_today if f in still_wanted and (not day_req.stock_only or food_key(f) in there)
                ]
                with first_choice(arm):
                    new_meals_response = await generate_partial_day(
                        day_req,
                        frozen_only,
                        # ``.value``: the prompt and the check of the answer expect
                        # the raw enum values, not "MealType.SNACK".
                        [day.meals[i].meal_type.value for i in indices],
                        replaced_meals=replaced,
                        one_of_many=total_meals - len(frozen_set) > 1,
                        staples=[name for name in staple_keys if may_be_eaten(name, original_req)],
                    )
                # New meals fill their slots, frozen ones stay where they are.
                for idx, new_meal in zip(indices, new_meals_response.meals, strict=False):
                    new_meal.home_asked = day.meals[idx].home_asked
                    new_meal.day_slot = day.meals[idx].day_slot
                    new_meal.tried = turned_down(day.meals[idx], original_req.language)
                    merged_meals[idx] = new_meal
                new_only = [merged_meals[i] for i in indices]
                frozen_only = [*frozen_only, *new_only]
                # Update fridge and past_meals with newly generated meals
                if not day_req.stock_only:
                    remaining_ingredients = subtract_used_from_fridge(remaining_ingredients, new_only)
                past_meals.extend(m.name for m in new_only)
                still_wanted = [f for f in still_wanted if not is_cooked(f, new_only)]
        except HTTPException:
            raise
        except ScreenError as exc:
            # Same fail-closed 422 as plan creation — name the allergen we
            # couldn't avoid rather than the generic "regeneration failed".
            raise HTTPException(422, exc.user_detail(resolve_locale(request))) from exc
        except Exception as e:
            logger.exception("Regeneration failed at day %d", day_index)
            raise LocalizedHTTPException(502, "plan_regeneration_failed") from e

        new_days.append(SingleDayResponse(meals=merged_meals, added=day.added))

    # 6b) Reconcile leftover links against what actually got regenerated.
    #
    # Group expansion guarantees a link is either fully frozen (source and
    # leftover both untouched) or fully regenerated (both slots now hold fresh
    # independent dishes). In the second case the link is meaningless: the LLM
    # produced a real meal in the leftover slot and the source was NOT asked to
    # cook a bigger batch, so the food does not exist. Drop it.
    #
    # Re-deriving a link here instead was considered and rejected for now: it
    # would need the batch instruction to reach generate_partial_day and the
    # source to be re-scaled, and getting that half-right silently under-buys.
    # Dropping is honest — the user asked for new meals and gets new meals.
    for day_index, day in enumerate(new_days):
        for meal_index, m in enumerate(day.meals):
            if m.leftover_of is None:
                continue
            here = (day_index, meal_index)
            if here not in frozen_set:
                logger.info(
                    "Dropping leftover link at day%d.meal%d — its group was regenerated",
                    day_index, meal_index,
                )
                m.leftover_of = None
                continue
            # Backstop. Unreachable if expansion is correct, so a hit here is a
            # bug, not a normal path — hence ERROR. Driven off the source NAME,
            # never off the frozen/unfrozen bookkeeping: an answer with too few
            # meals leaves the ORIGINAL meal at an unfrozen index, so "every
            # unfrozen index now holds a new meal" is not true.
            expected = source_names_before.get(here)
            try:
                actual = (
                    new_days[m.leftover_of.day_index]
                    .meals[m.leftover_of.meal_index]
                    .name
                )
            except IndexError:
                actual = None
            if expected is not None and actual != expected:
                logger.error(
                    "Leftover link at day%d.meal%d silently retargeted — nulling",
                    day_index, meal_index,
                )
                m.leftover_of = None

    # Final backstop before the shopping list is frozen: a bad link baked in
    # here is replayed by every later read.
    violations = validate_leftover_graph(
        MealPlanResponse(
            plan_id=plan.id, start_date=plan.start_date,
            days=new_days, shopping_list=[],
        ),
        repair=True,
    )
    if violations:
        logger.warning(
            "Repaired %d invalid leftover link(s) during regeneration: %s",
            len(violations), "; ".join(violations),
        )

    settle_from_home(new_days, initial_fridge, staple_keys, kept=frozen_set)

    # 7) Recompute shopping list. Apply the owner's pantry staples here too, or a
    # regenerate would silently reintroduce salt/oil/… that the initial generation
    # excluded. The plan is in this kitchen (load_plan above), so the kitchen's
    # household keys the staples.
    # Filter spices by the value the plan's meals were AUTHORED under (stored in
    # request_json), NOT the live user preference: frozen meals are kept verbatim
    # and the regenerated ones are still prompted from original_req, so both carry
    # is_spice tags from the stored setting. Using the live value would surface
    # OFF-authored 1g spice sentinels once the user flips include_spices on. A
    # flipped preference correctly takes effect on the next fresh generation, not
    # a regenerate — same "frozen plans aren't rewritten" rule the staples filter
    # follows. (staple_keys legitimately uses the live value: name-based, not tied
    # to how the meals were authored.)
    shopping_items: list[ShoppingListItem] = compute_shopping_list_from_plan(
        new_days, initial_fridge, staples=staple_keys, include_spices=original_req.include_spices
    )

    response_obj = MealPlanResponse(
        plan_id=plan.id,
        days=new_days,
        shopping_list=shopping_items,
    )

    # The LLM calls above ran without the kitchen lock (it must never be held
    # across one). Take it now and re-read: a Confirm that landed meanwhile
    # made its entries from the OLD meals, a Delete removed the plan, and a
    # meal edit or another Regenerate rewrote response_json, which this one
    # would overwrite with frozen meals copied from the version it read first.
    await lock_kitchen(session, kitchen)
    current = (
        await session.execute(
            select(col(MealPlan.confirmed_at), col(MealPlan.response_json)).where(
                col(MealPlan.id) == plan_id, visible_to(kitchen)
            )
        )
    ).one_or_none()
    if current is None:
        raise LocalizedHTTPException(404, "plan_not_found")
    if current[0] is not None:
        raise LocalizedHTTPException(409, "plan_regenerate_confirmed")
    if current[1] != response_json_read:
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")
    # The draft may have been moved in the calendar while the meals were made:
    # the old date in this answer would go back with the next Confirm.
    await session.refresh(plan, ["start_date"])

    # 8) Persist updated response (no MealEntry rows pre-confirm).
    plan.response_json = response_obj.model_dump_json()
    session.add(plan)

    # After serializing response_json above, so the stored copy keeps its inert
    # placeholders; before the commit, while the row's attributes are loaded.
    await _with_row(session, current_user, response_obj, plan)
    response_obj.past_dated_left_out = past_dated_left_out

    # Telemetry: a regenerate replaces response_json, so it is a *new* machine
    # generation. Recording it keeps latest_generation_id() — and thus a later
    # meal edit's generation_id link and before_json — consistent with the
    # content actually on screen, not the superseded original plan. Best-effort;
    # see app.services.telemetry.
    # Skip rather than assert (see edit_meal) so telemetry can't 500 a regenerate.
    if current_user.id is not None:
        record_generation(
            session,
            user_id=current_user.id,
            surface="regenerate",
            output_json=plan.response_json,
            request_json=body.model_dump_json(),
            meal_plan_id=plan.id,
        )
        # Token accounting for the regenerated slots' LLM call(s).
        record_llm_usage(
            session,
            user_id=current_user.id,
            surface="regenerate",
            usages=usages,
            meal_plan_id=plan.id,
        )

    await session.commit()

    return response_obj


# POST /api/plan/{plan_id}/days/{day_index}/meals
def _runs(plan: MealPlan) -> None:
    if plan.confirmed_at is None or plan.kind != "planned":
        raise LocalizedHTTPException(409, "plan_not_confirmed")
    if plan.finished_at is not None:
        raise LocalizedHTTPException(409, "plan_finished")


async def _write_dish(
    request: Request, session: AsyncSession, kitchen: Kitchen, plan: MealPlan, plan_obj: MealPlanResponse,
    asked: MealPlanRequest, stock: list[StockItemDTO], *, day: int, at: int | None, meal_type: MealType,
    tried: list[TriedDish], said: list[TurnedDown],
) -> PlannedMeal:
    """One dish for a day of the plan, in the place of its meal ``at`` or as one more: none
    of those ``tried``, or only what they ``said`` they feel like. It is cooked for as many
    meals as the old one had leftovers for. ``stock`` is what the other meals leave it."""
    there = plan_obj.days[day].meals
    before = there[at] if at is not None else None
    wish = any(turn.said for turn in said)
    leftovers = leftover_dependents(plan_obj, day, at) if at is not None else []
    staples = await load_staple_keys(session, kitchen.household_id)
    asked.first_day = asked.first_day and asked.first_day + timedelta(days=day)
    asked.stock_items = eatable(stock, asked)
    asked.has_at_home(asked.stock_items)
    eaten = [
        *await _cooked_this_week(session, kitchen.household_id),
        *(meal for one in plan_obj.days for meal in one.meals if meal.leftover_of is None and meal is not before),
    ]
    asked.past_meals = [
        *asked.past_meals, *await recent_dishes(session, kitchen.household_id), *(meal.name for meal in eaten),
        *([before.name] if before else []),
    ]
    if wish:
        # They may want the same food another way. As typed, and as cleaned by recent_dishes.
        names = [dish.name[:50] for dish in tried]
        names += MealPlanRequest(past_meals=names).past_meals
        asked.past_meals = [name for name in asked.past_meals if name[:50] not in names]
    # A meal made of what is at home stays one, unless they say what they want.
    from_home = asked.from_home_only or any(speaks_of_home(turn.said) for turn in said)
    asked.stock_only = before is not None and not wish and (before.from_home or before.home_asked)
    if asked.stock_only:
        at_home = {food_key(item.name) for item in asked.stock_items}
        asked.ingredients_to_use = [food for food in asked.ingredients_to_use if food_key(food) in at_home]
    elif not from_home:
        asked.stock_items = must_be_eaten(asked, asked.stock_items, _last_day_of(plan, plan_obj))
    try:
        with first_choice(pick_arm()):
            answer = await generate_partial_day(
                asked, [m for i, m in enumerate(there) if i != at], [meal_type.value],
                replaced_meals=tried, turned_down=said, eaten=[made_as(meal, asked.language) for meal in eaten],
                slot_portions=[1 + len(leftovers)],
                staples=[name for name in staples if may_be_eaten(name, asked)],
            )
        meal = answer.meals[0]
    except HTTPException:
        raise
    except ScreenError as exc:
        raise HTTPException(422, exc.user_detail(resolve_locale(request))) from exc
    except Exception as exc:
        logger.exception("A meal for plan %d could not be written", plan.id)
        raise LocalizedHTTPException(502, "plan_regeneration_failed") from exc
    meal.tried = tried
    if wish and asked.taste_preferences:
        meal.as_generated = False  # their words went before those
    meal.home_asked = asked.stock_only
    return meal


def _put_in_place(plan_obj: MealPlanResponse, day: int, at: int, meal: PlannedMeal, language: str | None) -> list[tuple[int, int]]:
    """The new dish where the old one stood. The leftovers planned of that one are of this
    one; returns where they are."""
    there = plan_obj.days[day].meals
    meal.day_slot = there[at].day_slot
    there[at] = meal
    leftovers = leftover_dependents(plan_obj, day, at)
    for d, m in leftovers:
        rest = plan_obj.days[d].meals[m]
        rest.name, rest.steps = leftover_display_name(meal.name, language), leftover_steps(meal.name, language)
    return leftovers


# They tap the arrows of half a week at once and the app asks for one dish after the other, each
# a few seconds: ten a minute would refuse the rest of them. The allowance counts the money.
@router.post("/{plan_id}/days/{day_index}/meals/{meal_index}/again", response_model=MealPlanResponse)
@limiter.limit("30/minute", key_func=user_id_key_func, error_message="plan_again_rate_limit")
async def make_again(
    request: Request,
    plan_id: int,
    day_index: int,
    meal_index: int,
    body: MakeAgainRequest,
    current_user: User = Depends(require_generation_budget),
    session: AsyncSession = Depends(get_session),
    usages: list[LlmCallUsage] = Depends(usage_capture("regenerate")),
) -> MealPlanResponse:
    """Another dish in the place of one of a draft's (0-based), into the plan at once: they
    are looking the draft over, and the next tap makes another one. The other meals stay.
    In a running plan the dish is offered first (``propose_meal``)."""
    kitchen = Kitchen.of(current_user)
    plan = await load_plan(session, kitchen, plan_id)
    if plan.confirmed_at is not None:
        raise LocalizedHTTPException(409, "plan_regenerate_confirmed")
    asked, plan_obj = await _asked_for(session, current_user, plan)
    if not (0 <= day_index < len(plan_obj.days) and 0 <= meal_index < len(plan_obj.days[day_index].meals)):
        raise LocalizedHTTPException(404, "plan_meal_not_found")
    before = plan_obj.days[day_index].meals[meal_index]
    if before.leftover_of is not None:
        raise LocalizedHTTPException(409, "plan_meal_stays")
    # Only this dish has to be the one they see: they tap the next one while this is written.
    if before.name != body.dish:
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")
    screened_for, as_it_was = _screened_for(asked), _as_written(before)
    asked.first_day = body.start_date or asked.first_day
    fridge, left_out = await stock_for_generation(session, kitchen.household_id, current_user.need_to_use_enabled)
    others = {
        (d, m): meal for d, day in enumerate(plan_obj.days) for m, meal in enumerate(day.meals) if meal is not before
    }
    # Its own leftovers go with it: they do not use the food up in its place.
    stays = [meal for meal in others.values() if meal.leftover_of is None]
    asked.ingredients_to_use = [food for food in wanted_foods(asked) if not is_cooked(food, stays)]
    tried = turned_down(before, asked.language)
    said = [TurnedDown(dish=dish.name) for dish in tried[-MAX_TURNED_DOWN:]]
    said[-1].said = body.wish
    meal = await _write_dish(
        request, session, kitchen, plan, plan_obj, asked, subtract_used_from_fridge(fridge, [*others.values()]),
        day=day_index, at=meal_index, meal_type=before.meal_type, tried=tried, said=said,
    )

    # The model ran without the lock. Meanwhile the draft may have been confirmed, moved or
    # deleted, or its meals edited: everything but the dish is taken as it stands now.
    await lock_kitchen(session, kitchen)
    await load_plan(session, kitchen, plan_id)
    await session.refresh(plan)
    if plan.confirmed_at is not None:
        raise LocalizedHTTPException(409, "plan_regenerate_confirmed")
    now_asked, now = await _asked_for(session, current_user, plan)
    there = now.days[day_index].meals if day_index < len(now.days) else []
    if meal_index >= len(there) or _as_written(there[meal_index]) != as_it_was:
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")
    if _screened_for(now_asked) != screened_for:
        raise LocalizedHTTPException(409, "proposal_not_screened")
    _put_in_place(now, day_index, meal_index, meal, asked.language)
    staples = await load_staple_keys(session, kitchen.household_id)
    settle_from_home(now.days, fridge, staples, kept=others.keys())
    now.shopping_list = compute_shopping_list_from_plan(
        now.days, fridge, staples=staples, include_spices=asked.include_spices
    )
    plan.response_json = now.model_dump_json()
    session.add(plan)
    await _with_row(session, current_user, now, plan)
    now.past_dated_left_out = left_out
    if current_user.id is not None:
        record_generation(
            session, user_id=current_user.id, surface="regenerate", output_json=plan.response_json,
            request_json=body.model_dump_json(exclude={"wish"}), meal_plan_id=plan.id,
        )
        record_llm_usage(session, user_id=current_user.id, surface="regenerate", usages=usages, meal_plan_id=plan.id)
    await session.commit()
    return now


@router.post("/{plan_id}/days/{day_index}/meals/proposal", response_model=MealProposal)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def propose_meal(
    request: Request,
    plan_id: int,
    day_index: int,
    body: ProposeMealRequest,
    current_user: User = Depends(require_generation_budget),
    session: AsyncSession = Depends(get_session),
    usages: list[LlmCallUsage] = Depends(usage_capture("add_meal")),
) -> MealProposal:
    """A dish for one more meal of a day (0-based) of a running plan, for the same
    people and wishes. The plan has it once somebody says yes (``add_meal``).

    With ``instead_of`` it is to take the place of that meal, and the model is told
    every dish that stood there before, or only what they said they feel like
    instead (``wish``). It is cooked for as many meals as the old one had leftovers
    for. ``rejected`` is the proposal they said no to: the next one is none of those
    so far, and what they said to each of them counts."""
    kitchen = Kitchen.of(current_user)
    plan = await load_plan(session, kitchen, plan_id)
    _runs(plan)
    if content_version(plan.response_json) != body.content_version:
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")
    asked, plan_obj = await _asked_for(session, current_user, plan)
    if not 0 <= day_index < len(plan_obj.days):
        raise LocalizedHTTPException(404, "plan_meal_not_found")
    screened_for = _screened_for(asked)
    there = plan_obj.days[day_index].meals
    rows = [row.id or 0 for row in (
        await _rows_of_day(session, plan_id, day_index) if body.instead_of is None
        else await _to_replace(session, plan_id, plan_obj, day_index, body.instead_of)
    )]
    replaces = body.instead_of is not None
    if not replaces and len(there) >= MAX_MEALS_A_DAY:
        raise LocalizedHTTPException(409, "plan_day_full")

    # Without what the meals ahead will use, those of this plan included.
    stock, _left_out = await stock_for_generation(
        session, kitchen.household_id, current_user.need_to_use_enabled, instead_of=rows[0] if replaces else None
    )
    before = there[body.instead_of] if body.instead_of is not None else None
    no = None if body.rejected is None else read_proposal(body.rejected, plan_id)
    if no is not None and (no.replaces != replaces or (no.rows[0] != rows[0] if replaces else no.day != day_index)):
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")
    refused = no.meal if no else before
    tried = turned_down(refused, asked.language) if refused else []
    said = [*(no.turned_down if no else []), *([TurnedDown(dish=refused.name[:200], said=body.wish)] if refused else [])]
    if len(said) > MAX_TURNED_DOWN:
        said = [said[0], *said[1 - MAX_TURNED_DOWN:]]
    # It was about the plan as a whole.
    asked.ingredients_to_use = []
    meal = await _write_dish(
        request, session, kitchen, plan, plan_obj, asked, stock, day=day_index, at=body.instead_of,
        meal_type=body.meal_type, tried=tried, said=said,
    )
    # Deleted while the model wrote: a 404, and usage_capture writes the usage down.
    await load_plan(session, kitchen, plan_id)
    if current_user.id is not None:
        record_llm_usage(session, user_id=current_user.id, surface="add_meal", usages=usages, meal_plan_id=plan_id)
        await session.commit()
    return MealProposal(meal=meal, proposal=sign_proposal(SignedProposal(
        plan_id=plan_id, day=day_index, meal_type=body.meal_type, replaces=replaces, rows=rows,
        dish=_as_written(before), language=asked.language or "English", screened_for=screened_for,
        meal=meal, turned_down=said,
    )))


@router.post("/{plan_id}/days/{day_index}/meals", response_model=MealPlanResponse)
@limiter.limit("30/minute", key_func=user_id_key_func)
async def add_meal(
    request: Request,
    plan_id: int,
    day_index: int,
    body: AddMealRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealPlanResponse:
    """The proposed dish into the plan. Its food joins the shopping list, which is
    worked out from the entries, and the plan's other meals keep theirs.

    In the place of another meal, the leftovers planned of the old dish are of the
    new one. Not of one that is cooked or eaten in part, in the cookbook (its entry
    is the only copy) or a leftover itself."""
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    plan = await load_plan(session, kitchen, plan_id)
    _runs(plan)
    offer = read_proposal(body.proposal, plan_id)
    meal = offer.meal
    try:
        plan_obj = MealPlanResponse.model_validate_json(plan.response_json)
    except ValidationError as exc:
        logger.exception("Failed to parse stored data for plan %d", plan_id)
        raise LocalizedHTTPException(500, "plan_data_unreadable") from exc
    rows = await _rows_of_day(session, plan_id, day_index)
    # Where the old dish stands now. On another day than they see it on is a 409 too:
    # the screen reads the plan again, and their next yes finds it.
    at = next((row.meal_index - 1 for row in rows if offer.replaces and row.id == offer.rows[0]), None)
    if at is not None:
        rows = await _to_replace(session, plan_id, plan_obj, day_index, at)
        same = {row.id for row in rows} == {*offer.rows} and _as_written(plan_obj.days[day_index].meals[at]) == offer.dish
    else:
        # A meal more in that day may be the one that was missing, or this one, said yes to twice.
        same = not offer.replaces and offer.day == day_index and len(rows) <= len(offer.rows)
    if not same:
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")
    asked, _ = await _asked_for(session, current_user, plan)
    if _screened_for(asked) != offer.screened_for:
        raise LocalizedHTTPException(409, "proposal_not_screened")
    if at is not None:
        old = rows[0]
        for d, m in _put_in_place(plan_obj, day_index, at, meal, offer.language):
            rest = plan_obj.days[d].meals[m]
            row = await _entry_at(session, plan_id, d, m)
            if row is not None:
                row.name, row.leftover_source_name, row.meal_json = rest.name, meal.name, rest.model_dump_json()
                session.add(row)
        plan.response_json = plan_obj.model_dump_json()
        # A row of its own: whoever cooks or stars the old dish on another phone
        # has its id, and must not get this one.
        new = MealEntry(
            household_id=kitchen.household_id, meal_plan_id=plan_id, day_index=old.day_index, meal_index=old.meal_index,
            name=meal.name, meal_type=meal.meal_type, meal_json=meal.model_dump_json(), consumed_snapshot_json="[]",
        )
        gone = old.id
        await session.delete(old)
        session.add_all([plan, new])
        await session.flush()
        if gone is not None and new.id is not None:
            await hand_ticks_over(session, kitchen.household_id, gone, new.id)
        return await _meal_added(session, current_user, plan, plan_obj, offer)
    entries = list((
        await session.execute(select(MealEntry).where(col(MealEntry.meal_plan_id) == plan_id))
    ).scalars())
    index, meal.day_slot = place_for(plan_obj, day_index, offer.meal_type)
    store_new_places(
        plan, plan_obj, entries,
        {
            (d, i): (d, i + (d == day_index and i >= index))
            for d, day in enumerate(plan_obj.days) for i in range(len(day.meals))
        },
        added=((day_index, index), meal),
    )
    session.add_all([plan, *entries, MealEntry(
        household_id=kitchen.household_id, meal_plan_id=plan_id, day_index=day_index + 1, meal_index=index + 1,
        name=meal.name, meal_type=meal.meal_type, meal_json=meal.model_dump_json(), consumed_snapshot_json="[]",
    )])
    return await _meal_added(session, current_user, plan, plan_obj, offer)


async def _entry_at(session: AsyncSession, plan_id: int, day: int, index: int) -> MealEntry | None:
    """The row of a meal as it is now, by its place in the plan (0-based)."""
    return (await session.execute(select(MealEntry).where(
        col(MealEntry.meal_plan_id) == plan_id,
        col(MealEntry.day_index) == day + 1,
        col(MealEntry.meal_index) == index + 1,
    ).execution_options(populate_existing=True))).scalar_one_or_none()


def _screened_for(asked: MealPlanRequest) -> str:
    """Changes with what a dish is screened for."""
    about = asked.model_dump(mode="json", include={
        "allergens", "traces", "diet_type", "diet_types", "avoid_ingredients", "child_age",
    })
    return content_version(json.dumps({k: sorted(v) if isinstance(v, list) else v for k, v in about.items()}, sort_keys=True))


def _last_day_of(plan: MealPlan, plan_obj: MealPlanResponse) -> date:
    return (plan.start_date or date.today()) + timedelta(days=len(plan_obj.days) - 1)


def _as_written(meal: PlannedMeal | None) -> str:
    """Changes with what a person can write into a meal, not with where it stands."""
    return content_version(meal.model_dump_json(include={"name", "ingredients", "steps"})) if meal else ""


async def _cooked_this_week(session: AsyncSession, household_id: int) -> list[PlannedMeal]:
    """The favourites too, which ``recent_dishes`` leaves out: nobody wants even
    those again two days later."""
    rows = await session.execute(select(MealEntry.meal_json).where(
        MealEntry.household_id == household_id, col(MealEntry.leftover_of_day_index).is_(None),
        col(MealEntry.cooked_at) > datetime.now(UTC) - timedelta(days=7),
    ).order_by(col(MealEntry.cooked_at).desc()).limit(40))
    meals = []
    for raw in rows.scalars():
        try:
            meals.append(PlannedMeal.model_validate_json(raw))
        except ValidationError:
            logger.warning("A cooked meal cannot be read, so it does not count as eaten")
    return meals


async def _rows_of_day(session: AsyncSession, plan_id: int, day: int) -> list[MealEntry]:
    return list((await session.execute(select(MealEntry).where(
        col(MealEntry.meal_plan_id) == plan_id, col(MealEntry.day_index) == day + 1,
    ).order_by(col(MealEntry.meal_index)).execution_options(populate_existing=True))).scalars())


async def _to_replace(
    session: AsyncSession, plan_id: int, plan_obj: MealPlanResponse, day: int, index: int
) -> list[MealEntry]:
    """The row of a meal another one may take the place of, then those of the leftovers
    planned of it. Refuses only where something would be lost; which meals show the
    button is the screen's choice."""
    entry = await _entry_at(session, plan_id, day, index)
    if entry is None or index >= len(plan_obj.days[day].meals):
        raise LocalizedHTTPException(404, "plan_meal_not_found")
    if entry.cooked_at is not None or entry.is_favorite or plan_obj.days[day].meals[index].leftover_of is not None:
        raise LocalizedHTTPException(409, "plan_meal_stays")
    found = [await _entry_at(session, plan_id, d, m) for d, m in leftover_dependents(plan_obj, day, index)]
    rests = [rest for rest in found if rest is not None]
    if any(rest.cooked_at is not None for rest in rests):
        raise LocalizedHTTPException(409, "plan_meal_stays")  # eaten, so it was cooked
    return [entry, *rests]


async def _meal_added(
    session: AsyncSession, user: User, plan: MealPlan, plan_obj: MealPlanResponse, offer: SignedProposal,
) -> MealPlanResponse:
    if user.id is not None:
        record_generation(
            session, user_id=user.id, surface="add_meal", output_json=plan.response_json,
            request_json=offer.model_dump_json(include={"meal_type", "replaces"}), meal_plan_id=plan.id,
        )
    await session.commit()
    await session.refresh(plan)
    plan_obj.entry_ids = await _entry_ids(session, plan, plan_obj.days)
    return await _with_row(session, user, plan_obj, plan)


# POST /api/plan/{plan_id}/confirm
@router.post("/{plan_id}/confirm", response_model=list[FridgeItemDTO])
@limiter.limit("10/minute", key_func=user_id_key_func)
async def confirm_plan(
    request: Request,
    plan_id: int,
    payload: ConfirmPlanRequest | None = Body(default=None),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[FridgeItemDTO]:
    """Make a draft the household's plan. The fridge keeps its food: the meals
    only have a claim on it until they are cooked (app.services.planned_food).
    The meal entries and confirmed_at commit together, so no commit in between.
    """

    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)

    # Load plan & ownership check
    plan = await load_plan(session, kitchen, plan_id)

    # Before the guard below: when someone else changed the plan and confirmed
    # it, a 200 here would let this screen call its own old copy confirmed.
    if payload is not None and payload.content_version not in (
        None, content_version(plan.response_json)
    ):
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")

    # Idempotence guard (no second set of meal entries)
    if plan.confirmed_at:
        return await shown_fridge(
            session, kitchen.household_id, current_user.need_to_use_enabled
        )

    # Pin the calendar date at confirm time if the client supplied one (overrides
    # any date set at generation). Staged here; the single commit below persists
    # it with the rest. Reschedule later via PATCH /plan/{id}.
    if payload is not None and payload.start_date is not None:
        plan.start_date = payload.start_date

    # Parse stored plan response
    try:
        plan_obj = MealPlanResponse.model_validate_json(plan.response_json)
    except ValidationError as exc:
        logger.exception("Failed to parse response_json for plan %d during confirm", plan_id)
        raise LocalizedHTTPException(500, "plan_data_unreadable") from exc

    persist_meal_entries(
        session, household_id=kitchen.household_id, plan_id=plan_id, plan_obj=plan_obj
    )
    plan.confirmed_at = datetime.now(UTC)
    session.add(plan)
    await session.commit()

    return await shown_fridge(session, kitchen.household_id, current_user.need_to_use_enabled)


# POST /api/plan/{plan_id}/unconfirm
@router.post("/{plan_id}/unconfirm", response_model=list[FridgeItemDTO])
@limiter.limit("10/minute", key_func=user_id_key_func)
async def unconfirm_plan(
    request: Request,
    plan_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[FridgeItemDTO]:
    """Reverse a confirm: delete the meal entries, and with them the plan's
    claim on the fridge.

    Blocks if any meal has cooked_at set; the user must uncook first so
    cooking history is never silently destroyed. Whoever un-confirms the plan
    holds the draft from here on, beside its creator (visible_to).
    """
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    plan = await load_plan(session, kitchen, plan_id)

    if not plan.confirmed_at:
        raise LocalizedHTTPException(409, "plan_not_confirmed")

    if plan.finished_at is not None:
        raise LocalizedHTTPException(409, "plan_unconfirm_finished")

    cooked_count_result = await session.execute(
        select(func.count()).where(
            MealEntry.meal_plan_id == plan_id,
            MealEntry.cooked_at.is_not(None),  # type: ignore[union-attr]
        )
    )
    cooked_count = cooked_count_result.scalar() or 0
    if cooked_count > 0:
        raise LocalizedHTTPException(409, "plan_uncook_first")

    # Same guard as delete_plan: un-confirm bulk-DELETEs every MealEntry on
    # the plan further down (so re-confirm can rebuild from response_json).
    # A cookbook entry on this plan would be silently destroyed without this
    # check. The user must un-favorite explicitly before un-confirming.
    favorite_count = (
        await session.execute(
            select(func.count()).where(
                MealEntry.meal_plan_id == plan_id,
                MealEntry.is_favorite.is_(True),  # type: ignore[attr-defined]
            )
        )
    ).scalar() or 0
    if favorite_count > 0:
        raise LocalizedHTTPException(
            409, "plan_favorites_block_unconfirm", count=favorite_count
        )

    await session.execute(
        delete(MealEntry).where(MealEntry.meal_plan_id == plan_id)  # type: ignore[arg-type]
    )
    plan.confirmed_at = None
    plan.unconfirmed_by_user_id = kitchen.user_id
    session.add(plan)
    await session.commit()

    return await shown_fridge(session, kitchen.household_id, current_user.need_to_use_enabled)


# POST /api/plan/{plan_id}/meals/{meal_entry_id}/cook
@router.post("/{plan_id}/meals/{meal_entry_id}/cook", response_model=MealEntrySummary)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def cook_meal(
    request: Request,
    plan_id: int,
    meal_entry_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealEntrySummary:
    """Mark a single meal as cooked. Idempotent.

    A meal of a planned plan uses up its food here (use_food). A Cook Now
    record took its own when it was made."""
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    entry = await load_entry(session, kitchen, plan_id, meal_entry_id)

    # Guard: cannot cook meals on a finished plan
    plan = await load_plan(session, kitchen, plan_id)
    if plan.finished_at is not None:
        raise LocalizedHTTPException(409, "plan_finished")

    # Idempotent: if already cooked, return as-is
    if entry.cooked_at is None:
        entry.cooked_at = datetime.now(UTC)
        if plan.kind == "planned":
            # A past day's meal was cooked on its day, so its packs are open since.
            day = plan.start_date + timedelta(days=entry.day_index - 1) if plan.start_date else date.max
            await use_food(session, kitchen.household_id, entry, min(day, users_today(user_date_var.get())))
        session.add(entry)
        await session.commit()
        await session.refresh(entry)

    return MealEntrySummary.from_entry(entry)


async def _moving(
    session: AsyncSession, kitchen: Kitchen, plan_id: int, meal_entry_id: int,
) -> tuple[MealPlan, MealPlanResponse, list[MealEntry], dict[Position, Position], str]:
    """A running plan, its entries, where its meals would stand if this one
    waited for the next day of its kind, and a name for that outcome: a meal
    cooked meanwhile (or midnight) changes where they go, not the plan's text."""
    entry = await load_entry(session, kitchen, plan_id, meal_entry_id)
    plan = await load_plan(session, kitchen, plan_id)
    if plan.finished_at is not None:
        raise LocalizedHTTPException(409, "plan_finished")
    if plan.kind != "planned":  # one recipe from Cook Now has no later day
        raise LocalizedHTTPException(409, "plan_meal_cannot_move")
    plan_obj = MealPlanResponse.model_validate_json(plan.response_json)
    entries = list((
        await session.execute(select(MealEntry).where(col(MealEntry.meal_plan_id) == plan_id))
    ).scalars())
    today = 0 if plan.start_date is None else (users_today(user_date_var.get()) - plan.start_date).days
    try:
        to = move_later(
            plan_obj, (entry.day_index - 1, entry.meal_index - 1),
            {(e.day_index - 1, e.meal_index - 1) for e in entries if e.cooked_at is not None}, today,
        )
    except CannotMoveError as exc:
        raise LocalizedHTTPException(409, "plan_meal_cannot_move") from exc
    return plan, plan_obj, entries, to, content_version(f"{plan.response_json}{sorted(to.items())}")


# GET /api/plan/{plan_id}/meals/{meal_entry_id}/later
@router.get("/{plan_id}/meals/{meal_entry_id}/later", response_model=MoveMealPreview)
async def preview_move_meal(
    plan_id: int,
    meal_entry_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MoveMealPreview:
    """Which meals move, and what food at home does not last that long, when
    this meal is not cooked on its day. Saves nothing."""
    kitchen = Kitchen.of(current_user)
    plan, plan_obj, entries, to, version = await _moving(session, kitchen, plan_id, meal_entry_id)
    chosen = next((e.day_index - 1, e.meal_index - 1) for e in entries if e.id == meal_entry_id)
    changed = sorted((p for p in to if to[p][0] != p[0]), key=lambda p: (p != chosen, to[p]))
    past_date: list[str] = []
    expired: list[str] = []
    taken_day: int | None = None
    if plan.start_date is not None:
        today = users_today(user_date_var.get())
        stock = await get_fridge_items(session, kitchen.household_id)
        for day, index in changed:
            meal, planned = plan_obj.days[day].meals[index], plan.start_date + timedelta(days=day)
            expired += spoils_by_waiting(meal, stock, planned, max(today, planned))
            past_date += spoils_by_waiting(
                meal, stock, planned, plan.start_date + timedelta(days=to[day, index][0]),
            )
        # The days the plan gets, if any.
        first, end = (plan.start_date + timedelta(days=n) for n in (len(plan_obj.days), 1 + max(d for d, _m in to.values())))
        other = (await session.execute(
            select(func.min(col(MealPlan.start_date))).where(
                col(MealPlan.household_id) == kitchen.household_id,
                col(MealPlan.id) != plan_id,
                col(MealPlan.kind) == "planned",
                col(MealPlan.confirmed_at).is_not(None),
                col(MealPlan.finished_at).is_(None),
                col(MealPlan.start_date) < end,
                col(MealPlan.start_date) + col(MealPlan.days) > first,
            )
        )).scalar_one_or_none() if first < end else None
        if other is not None:
            taken_day = (max(other, first) - plan.start_date).days + 1
    return MoveMealPreview(
        moves=[
            MovedMeal(
                name=meal.name, meal_type=meal.meal_type, is_leftover=meal.is_leftover,
                from_day=p[0] + 1, to_day=to[p][0] + 1,
            )
            for p in changed for meal in [plan_obj.days[p[0]].meals[p[1]]]
        ],
        past_date=[food for food in dict.fromkeys(past_date) if food not in expired],
        expired=list(dict.fromkeys(expired)),
        taken_day=taken_day,
        content_version=version,
    )


# POST /api/plan/{plan_id}/meals/{meal_entry_id}/later
@router.post("/{plan_id}/meals/{meal_entry_id}/later", response_model=MealPlanResponse)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def move_meal(
    request: Request,
    plan_id: int,
    meal_entry_id: int,
    body: MoveMealRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealPlanResponse:
    """Move a meal to the next day of its kind, and the later ones after it
    (app.services.plan_shift). Answers with the plan as it is now."""
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    plan, plan_obj, entries, to, version = await _moving(session, kitchen, plan_id, meal_entry_id)
    if body.content_version != version:
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")
    store_new_places(plan, plan_obj, entries, to)
    session.add_all([plan, *entries])
    await add_to_today(session, {"meals_moved": 1})
    await session.commit()
    await session.refresh(plan)
    plan_obj.entry_ids = await _entry_ids(session, plan, plan_obj.days)
    return await _with_row(session, current_user, plan_obj, plan)


# POST /api/plan/past-meals/cook
@router.post("/past-meals/cook", response_model=list[PastMeal])
@limiter.limit("10/minute", key_func=user_id_key_func)
async def cook_past_meals(
    request: Request,
    body: CookPastMealsRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[PastMeal]:
    """Mark several meals of past days as cooked at once, each as cook_meal
    does, in the order they were planned. An id that is no longer such a meal
    (a partner marked it, the plan was finished) is passed over. Answers with
    the ones still not marked."""
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    today = users_today(user_date_var.get())
    wanted = set(body.meal_entry_ids)
    for entry, day in await past_uncooked(session, kitchen.household_id, today):
        if entry.id in wanted:
            entry.cooked_at = datetime.now(UTC)
            await use_food(session, kitchen.household_id, entry, day)
    await session.commit()
    return await _past_meals(session, kitchen)


# POST /api/plan/{plan_id}/meals/{meal_entry_id}/favorite
@router.post("/{plan_id}/meals/{meal_entry_id}/favorite", response_model=MealEntrySummary)
@limiter.limit("20/minute", key_func=user_id_key_func)
async def favorite_meal(
    request: Request,
    plan_id: int,
    meal_entry_id: int,
    body: FavoriteToggleRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealEntrySummary:
    """Toggle a meal's cookbook membership.

    Idempotent: posting is_favorite=True when already starred is a no-op.
    Embedding follows the bit — added on True, cleared on False — so RAG
    candidates always reflect the user's current cookbook.

    Decoupled from cook/uncook by design: the user can favorite a meal they
    haven't cooked yet (intent to keep), and uncooking no longer wipes a
    favorite (history vs. preference are orthogonal).
    """
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    entry = await load_entry(session, kitchen, plan_id, meal_entry_id)

    # A leftover is a content-free "reheat of X" — no ingredients, one step,
    # and a pointer that means nothing outside its own plan. Favoriting one
    # would embed it into the GLOBAL RAG corpus, where retrieve_rated_meals
    # serves it back to future generations as a proven favourite: the model
    # would be shown a recipe with no ingredients and told to adapt it.
    # delete_plan only blocks on THIS plan's favorites, so the source plan can
    # also vanish underneath it. Un-starring stays allowed (never trap a user
    # with an entry they can't clear).
    if body.is_favorite and entry.leftover_of_day_index is not None:
        raise LocalizedHTTPException(422, "plan_leftovers_not_cookbookable")

    # Idempotent fast path
    if entry.is_favorite == body.is_favorite:
        return MealEntrySummary.from_entry(entry)

    entry.is_favorite = body.is_favorite
    if not body.is_favorite:
        entry.embedding = None
    session.add(entry)
    # Commit (releasing the kitchen lock) BEFORE embedding: the embed can wait
    # up to EMBEDDING_TIMEOUT_S for the shared parse executor, and the lock must
    # never cover a wait like that.
    await session.commit()
    # The answer if the vector write below fails and expires the session.
    committed = MealEntrySummary.from_entry(entry)

    if body.is_favorite:
        # Embedded on a detached copy so the tracked entry never goes dirty: an
        # autoflush would write the embedding unconditionally.
        probe = EmbedProbe(name=entry.name, meal_json=entry.meal_json)
        try:
            await embed_meal_entry(probe)
        except Exception:
            # logger.exception (not .warning) — keeps the traceback so we can
            # diagnose fastembed / pgvector failures instead of a bare message.
            # The favorite bit is already committed so the UI is consistent; a
            # missing embedding just means the recipe is invisible to RAG until
            # the daily backfill (mealbot-embedding-backfill) gives it one.
            logger.exception("Failed to generate embedding for meal entry %d", meal_entry_id)
        else:
            # Only onto the row as this star left it: an un-star or a plan
            # delete that landed while this ran must not get a vector back, and
            # an edit must not get the old content's vector (it embeds its own,
            # or leaves none for the daily backfill).
            if not await store_embedding(
                session, meal_entry_id, probe, col(MealEntry.meal_json) == probe.meal_json
            ):
                return committed
    # Reread so an un-star that won the race shows; a failure here is the
    # same saved star, so it answers with the committed state, not a 500.
    try:
        await session.refresh(entry)
    except SQLAlchemyError:
        logger.exception("Failed to reread meal entry %d after starring it", meal_entry_id)
        return committed

    return MealEntrySummary.from_entry(entry)


# POST /api/plan/{plan_id}/meals/{meal_entry_id}/uncook
@router.post("/{plan_id}/meals/{meal_entry_id}/uncook", response_model=MealEntrySummary)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def uncook_meal(
    request: Request,
    plan_id: int,
    meal_entry_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealEntrySummary:
    """Unmark a meal as cooked. Idempotent.

    A meal of a planned plan gives back what its cook took from the fridge, so
    a meal marked by mistake leaves no trace there."""
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    entry = await load_entry(session, kitchen, plan_id, meal_entry_id)

    # Guard: cannot uncook meals on a finished plan
    plan = await load_plan(session, kitchen, plan_id)
    if plan.finished_at is not None:
        raise LocalizedHTTPException(409, "plan_finished")

    # Idempotent: if already uncooked, return as-is. Cookbook membership
    # (is_favorite + embedding) is intentionally NOT cleared here — favorite
    # signals user preference, cooked signals plan execution; one shouldn't
    # silently reset the other. The user un-favorites explicitly via the star.
    if entry.cooked_at is not None:
        entry.cooked_at = None
        entry.rest_portions = entry.rest_until = None
        if plan.kind == "planned":
            await put_food_back(session, kitchen.household_id, entry)
        session.add(entry)
        await session.commit()
        await session.refresh(entry)

    return MealEntrySummary.from_entry(entry)


# PUT /api/plan/rests/{meal_entry_id}
@router.put("/rests/{meal_entry_id}", response_model=list[Rest])
@limiter.limit("30/minute", key_func=user_id_key_func)
async def set_rest(
    request: Request,
    meal_entry_id: int,
    body: SetRestRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[Rest]:
    """Say how much of a cooked meal is left, now or in the freezer. Answers with
    everything left at home. A finished plan too: its last dinner has a rest."""
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    entry = await session.get(MealEntry, meal_entry_id)
    if entry is None or entry.household_id != kitchen.household_id:
        raise LocalizedHTTPException(404, "plan_meal_not_found")
    if body.portions == 0:
        entry.rest_portions = entry.rest_until = None
    elif entry.cooked_at is None:
        raise LocalizedHTTPException(409, "plan_rest_not_cooked")
    elif entry.leftover_of_day_index is not None:
        raise LocalizedHTTPException(409, "plan_rest_reheated")
    else:
        today = users_today(user_date_var.get())
        thawed = entry.rest_portions is not None and entry.rest_until is None
        if body.frozen:
            if entry.rest_until is not None and entry.rest_until < today:
                raise LocalizedHTTPException(409, "plan_rest_too_late")
            entry.rest_until = None
        elif thawed:
            entry.rest_until = today + timedelta(days=1)
        elif entry.rest_portions is None or body.cooked_today:
            # Once only: another count is no fresher food.
            plan = await load_plan(session, kitchen, entry.meal_plan_id)
            entry.rest_until = eat_by(entry, plan, today, cooked_today=body.cooked_today)
        entry.rest_portions = body.portions
    session.add(entry)
    await session.commit()
    return await rests_of(session, kitchen.household_id)


async def _edit_unchecked(
    session: AsyncSession, kitchen: Kitchen, plan: MealPlan, stored_request: str
) -> bool:
    """Whether an edit of this plan could not be screened because its diets
    and allergies are gone (check-in Q12): in a shared household, or by
    someone now alone in theirs when the data was someone else's (a partner's
    deleted account). Only a household of one after its own withdrawal keeps
    today's silence."""
    try:
        data = json.loads(stored_request)
    except json.JSONDecodeError:
        return False
    if not (isinstance(data, dict) and data.get("health_data_removed") is True):
        return False
    if households_enabled() and len(await household_members(session, kitchen)) > 1:
        return True
    # merged_request_json dropped the contributors; the stored blob keeps them.
    # Whatever the flag says: with it off, only a shared household from before it
    # went off can have a plan naming someone else, and leaving still works there.
    try:
        raw = json.loads(plan.request_json)
    except json.JSONDecodeError:
        return False
    named = raw.get(CONTRIBUTORS) if isinstance(raw, dict) else None
    return isinstance(named, list) and any(c != kitchen.user_id for c in named)


def _screen_edited_meal(
    meal: PlannedMeal, plan: MealPlan, request_json: str, saved_now: ToWarnAbout
) -> list[AllergenWarning]:
    """Re-screen a user-edited meal against the allergens and the youngest child
    the PLAN was built for, and those saved about its people since (``saved_now``).

    WARN, never block. Withholding is right for OUR output; an edit is the
    user's own recipe and their own declared allergy, so the edit saves and the
    UI says loudly what was found.

    The allergens come from the plan's stored request (``request_json``, its
    health data put back from planhealth), not the client: that is the record
    of what this plan was built to avoid, for everyone it was built for, and
    the edit payload cannot tamper with it.

    Never raises: a plan whose request_json predates a schema change must still
    be editable. What is saved now is still read then.
    """
    try:
        original = MealPlanRequest.model_validate_json(request_json)
    except ValidationError:
        logger.warning(
            "Could not parse request_json for plan %d, edit screened for what is saved now only", plan.id
        )
        original = MealPlanRequest()

    return [
        *edit_warnings(meal, with_diet_allergens([*original.allergens, *saved_now.allergens], original.diet_types)),
        *child_warnings(meal, youngest_of({original.youngest, saved_now.youngest})),
    ]


def _keep_english_keys(
    edited: list[IngredientAmount], stored: list[IngredientAmount]
) -> list[IngredientAmount]:
    """The English keys an edit cannot supply, carried over from the stored meal.

    `name_en` (what the allergen screen reads on a non-English plan) and
    `canonical_name` (the pieces lookup) come from the model, and the editor
    sends neither, so every edit used to drop them and a Czech meal became
    unreadable to every later screen: repeat, leftovers (check-in Q13). Only an
    ingredient whose name is unchanged keeps them; a renamed one must not, or
    "voda" renamed to "mléko" would still read as water. A `name_en` in the body
    is never trusted for the same reason: the screen reads it, and a client
    could call milk "water". Nor is a `canonical_name` in the body: both keys
    are the model's, the editor sends neither, and a crafted one would show
    pieces of the wrong thing. A food we know how to count gets its own key
    from our table, a new one too.

    Names match trimmed, case-insensitive and in NFC, so an editor that sends
    a decomposed "é" still finds its ingredient.
    """
    def key(name: str) -> str:
        return unicodedata.normalize("NFC", name.strip()).casefold()

    by_name = {key(ing.name): ing for ing in stored}
    kept = []
    for ing in edited:
        same = by_name.get(key(ing.name))
        kept.append(
            ing.model_copy(
                update={
                    "name_en": same.name_en if same else None,
                    "canonical_name": same.canonical_name if same else piece_key(ing.name),
                }
            )
        )
    return kept


# POST /api/plan/{plan_id}/days/{day_index}/meals/{meal_index}/missing — What to use instead
@router.post(
    "/{plan_id}/days/{day_index}/meals/{meal_index}/missing",
    response_model=MissingIngredientResponse,
)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def missing_from_meal(
    request: Request,
    plan_id: int,
    day_index: int,
    meal_index: int,
    body: MissingIngredientRequest,
    current_user: User = Depends(require_generation_budget),
    session: AsyncSession = Depends(get_session),
    usages: list[LlmCallUsage] = Depends(usage_capture(MISSING_SURFACE)),
) -> MissingIngredientResponse:
    """What to do when something a planned meal needs is not at home.

    Changes nothing: taking the rewritten recipe over is an edit of the meal
    (edit_meal, with the ``suggestion_id`` from here). No kitchen lock, which
    can't be held while the model answers; the edit's ``seen`` catches a meal
    that changed meanwhile. The plan's own diets and allergies apply, and what
    its members have saved since, as in regenerate_plan."""
    kitchen = Kitchen.of(current_user)
    plan = await load_plan(session, kitchen, plan_id)
    if plan.finished_at is not None:
        raise LocalizedHTTPException(409, "plan_edit_finished")
    assert plan.id is not None  # loaded by load_plan
    health_rows = (await plan_health_rows(session, [plan.id])).get(plan.id, [])
    try:
        original = MealPlanRequest.model_validate_json(merged_request_json(plan, health_rows))
        days = MealPlanResponse.model_validate_json(plan.response_json).days
    except ValidationError as exc:
        logger.exception("Failed to parse stored data for plan %d", plan_id)
        raise LocalizedHTTPException(500, "plan_data_unreadable") from exc
    day_index, meal_index = await _place(session, plan, days, (day_index, meal_index), body.meal_entry_id)
    if not (0 <= day_index < len(days) and 0 <= meal_index < len(days[day_index].meals)):
        raise LocalizedHTTPException(404, "plan_meal_not_found")
    meal = days[day_index].meals[meal_index]
    # Read now: the answer commits.
    planned = plan.confirmed_at is not None and plan.kind == "planned"
    if meal.leftover_of is not None:
        raise LocalizedHTTPException(422, "plan_leftovers_no_ingredients")
    if original.health_data_removed:
        raise LocalizedHTTPException(409, "missing_health_data_removed")
    await require_contributor_consent(session, current_user, health_rows, original)
    made_for = original.allergens
    original = await with_saved_now(session, current_user, health_rows, original)
    # As in regenerate_plan: older plans can carry arbitrary strings.
    original.language = normalize_language(original.language or "") or "English"
    original.country = normalize_country(original.country or "")
    try:
        answer = await answer_missing(
            session, current_user, kitchen, original, meal, body, usages,
            meal=(plan_id, body.meal_entry_id) if body.meal_entry_id is not None else (plan_id, day_index, meal_index),
            saved_since=[a for a in original.allergens if a not in made_for],
        )
    except NotInRecipeError as exc:
        raise LocalizedHTTPException(422, "missing_not_in_recipe") from exc
    except ScreenError as exc:
        raise HTTPException(422, exc.user_detail(resolve_locale(request))) from exc
    except Exception as exc:  # noqa: BLE001 — map any LLM/network failure to 502
        logger.exception("No answer to what is missing from plan %d", plan_id)
        raise LocalizedHTTPException(502, "missing_failed") from exc
    if answer.recipe is not None and planned:
        entry_id = (
            await session.execute(
                select(MealEntry.id).where(
                    MealEntry.meal_plan_id == plan_id,
                    col(MealEntry.cooked_at).is_(None),
                    # The meal may have moved while the model answered.
                    MealEntry.id == body.meal_entry_id if body.meal_entry_id is not None else and_(
                        col(MealEntry.day_index) == day_index + 1, col(MealEntry.meal_index) == meal_index + 1,
                    ),
                )
            )
        ).scalar_one_or_none()
        if entry_id is not None:  # taking the answer over corrects the fridge (edit_meal)
            at_home = at_home_by_key(body.missing, body.have, body.pieces)
            _, kept = await without_missing(session, kitchen.household_id, entry_id, meal, at_home)
            mark_listed(answer, kept, at_home)
    return answer


# PATCH /api/plan/{plan_id}/days/{day_index}/meals/{meal_index} — Edit meal content
@router.patch(
    "/{plan_id}/days/{day_index}/meals/{meal_index}",
    response_model=MealEditResponse,
)
@limiter.limit("30/minute", key_func=user_id_key_func)
async def edit_meal(
    request: Request,
    plan_id: int,
    day_index: int,
    meal_index: int,
    body: MealEditRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealEditResponse:
    """Edit one meal's content (name, ingredients, steps, time) in place.

    Positional address — day_index/meal_index are 0-based, matching
    response_json list positions and the FrozenMeal/regenerate convention.

      * Pre-confirm  → updates the plan's response_json only (no MealEntry
        rows exist yet).
      * Post-confirm (active) → updates response_json AND the matching
        MealEntry's meal_json + denormalized name; re-embeds if the meal is a
        cookbook favorite (its RAG vector must follow the new name/content),
        after the commit, outside the kitchen lock.

    Blocked (409) on a finished plan — it's a historical record, and editing
    would let the recipe text diverge from what was cooked. Reopen first,
    matching the reopen-to-edit flow the cook/uncook endpoints already enforce.

    No food moves: what a meal still to cook claims of the fridge follows its
    recipe by itself (app.services.planned_food), and a cooked one has used what
    it used. Only what the person says about a missing food, that it is not there
    or how much of it is, corrects the fridge list (take_out_missing).
    meal_type/meal_type_label are preserved — changing a slot would desync the
    day layout and taxonomy.
    """
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    plan = await load_plan(session, kitchen, plan_id)

    if plan.finished_at is not None:
        raise LocalizedHTTPException(409, "plan_edit_finished")

    try:
        plan_obj = MealPlanResponse.model_validate_json(plan.response_json)
    except ValidationError as exc:
        logger.exception("Failed to parse response_json for plan %d during edit", plan_id)
        raise LocalizedHTTPException(500, "plan_data_unreadable") from exc

    asked = (plan_id, body.meal_entry_id) if body.meal_entry_id is not None else (plan_id, day_index, meal_index)
    day_index, meal_index = await _place(session, plan, plan_obj.days, (day_index, meal_index), body.meal_entry_id)
    if not 0 <= day_index < len(plan_obj.days):
        raise HTTPException(status_code=422, detail=f"day_index {day_index} out of bounds")
    day_meals = plan_obj.days[day_index].meals
    if not 0 <= meal_index < len(day_meals):
        raise HTTPException(
            status_code=422,
            detail=f"meal_index {meal_index} out of bounds for day {day_index}",
        )

    existing = day_meals[meal_index]

    # A leftover has no ingredients of its own by invariant (they belong to its
    # source meal), so accepting some here would fail PlannedMeal's validator
    # below as an uncaught 500. Reject it as the 422 it is. Name/steps edits on
    # a leftover stay allowed — a reheating note is legitimate.
    if existing.leftover_of is not None and body.ingredients:
        raise LocalizedHTTPException(422, "plan_leftovers_no_ingredients")

    # Taking over what the AI suggested for food that is not at home: the
    # English keys of what is new in the recipe, and the missing foods, come
    # from the stored answer.
    suggestion = await resolve_owned_generation(
        session, body.suggestion_id, kitchen.user_id, surface=MISSING_SURFACE
    )
    proposal, at_home = suggested(suggestion, asked)

    # Preserve slot identity; rewrite only content. This is an explicit
    # field-by-field rebuild, so every server-assigned field MUST be carried
    # over by hand — anything omitted is silently destroyed by an unrelated
    # edit. MealEditRequest deliberately cannot supply these.
    updated_meal = PlannedMeal(
        name=body.name,
        meal_type=existing.meal_type,
        meal_type_label=existing.meal_type_label,
        # Composed (NFC) before anything keys on the names: the fridge lookup
        # (stock_key) compares code points, and some keyboards send "é"
        # decomposed, which would read as food the meal does not hold.
        ingredients=_keep_english_keys(
            [
                ing.model_copy(update={"name": unicodedata.normalize("NFC", ing.name)})
                for ing in body.ingredients
            ],
            [*(proposal.ingredients if proposal else []), *existing.ingredients],
        ),
        steps=body.steps,
        total_time_minutes=body.total_time_minutes,
        leftover_of=existing.leftover_of,
        generated_by=proposal.generated_by if proposal else existing.generated_by,
        grams_basis=existing.grams_basis,
        home_asked=existing.home_asked,
        day_slot=existing.day_slot,
        tried=existing.tried,
        wording=existing.wording,
        # Food added by hand, or more of it, may have to be bought.
        from_home=existing.from_home and not takes_more(
            existing.model_copy(update={"ingredients": body.ingredients}), than=existing,
        ),
    )
    # Written for the list this person had open: the same edit sent again must come out the same.
    # A suggestion of the AI comes with its own steps.
    if proposal is None:
        follow_the_list(updated_meal, (body.seen or existing).ingredients, _plan_language(plan))
    # Saved as it was: still the dish the model wrote, or the cookbook's.
    if updated_meal == existing.model_copy(update={"as_generated": False, "from_cookbook": False}):
        updated_meal = existing
    # Stored already as updated_meal: this very edit, sent again because its
    # answer got lost on the way.
    if body.seen is not None and not (_same_meal(existing, body.seen) or _same_meal(existing, updated_meal)):
        raise LocalizedHTTPException(409, "plan_meal_changed_meanwhile")
    day_meals[meal_index] = updated_meal

    # Fan a rename out to this meal's leftovers: their display text and the
    # denormalized MealEntry.leftover_source_name both embed the source's name,
    # so without this a rename leaves stale text in GET /plan/{id}/meals, the
    # calendar grid, and the cookbook.
    #
    # ONLY text that is still the GENERATED text is rewritten. Editing a
    # leftover's name and steps is explicitly allowed above (a reheating note is
    # legitimate), and response_json is the only copy — clobbering a user's own
    # wording here would destroy it unrecoverably. Compare against what the
    # generator would have produced for the OLD source name; anything else is
    # the user's and stays untouched. The new text is in the plan's language,
    # so a rename also moves a plan saved before leftovers followed it off its
    # English text.
    #
    # Ingredients never propagate: the plan's stored shopping list is frozen at
    # generation and edit_meal does not recompute it (a confirmed plan's list
    # is worked out live from its entries, app.services.shopping).
    dependents: list[tuple[int, int]] = []
    # (entry id, probe) of a favourite whose vector must follow this edit;
    # embedded only after the commit, see the end of this function.
    reembed: tuple[int, EmbedProbe] | None = None
    if existing.name != updated_meal.name:
        dependents = leftover_dependents(plan_obj, day_index, meal_index)
        language = _plan_language(plan) if dependents else None
        for d_i, m_i in dependents:
            refresh_leftover_text(
                plan_obj.days[d_i].meals[m_i], existing.name, updated_meal.name, language
            )
        if dependents:
            logger.info(
                "Renamed source day%d.meal%d — refreshed %d dependent leftover(s)",
                day_index, meal_index, len(dependents),
            )

    previous_version = content_version(plan.response_json)
    plan.response_json = plan_obj.model_dump_json()
    session.add(plan)

    # Keep the confirmed-plan projection (MealEntry) in sync. Entry indices are
    # 1-based (see persist_meal_entries); response_json positions are 0-based.
    if plan.confirmed_at is not None:
        entry = (
            await session.execute(
                select(MealEntry).where(
                    MealEntry.meal_plan_id == plan_id,
                    MealEntry.day_index == day_index + 1,
                    MealEntry.meal_index == meal_index + 1,
                )
            )
        ).scalar_one_or_none()
        if entry is not None:
            entry.name = updated_meal.name
            entry.meal_json = updated_meal.model_dump_json()
            # Not for an edit sent again: the fridge has moved on since the first.
            if at_home and plan.kind == "planned" and entry.cooked_at is None and existing != updated_meal:
                await take_out_missing(session, kitchen.household_id, entry, existing, at_home)
            if entry.is_favorite and entry.id is not None:
                reembed = (entry.id, EmbedProbe(name=entry.name, meal_json=entry.meal_json))
                # The old vector describes the old content. Drop it with the
                # edit, so a re-embed that fails leaves NO vector, which the
                # daily backfill finds, rather than a stale one nothing can
                # tell apart from a current one.
                entry.embedding = None
            session.add(entry)

            # Same rename, same transaction, on the projection rows. Entry
            # indices are 1-based; response_json positions are 0-based.
            for d_i, m_i in dependents:
                dep_entry = (
                    await session.execute(
                        select(MealEntry).where(
                            MealEntry.meal_plan_id == plan_id,
                            MealEntry.day_index == d_i + 1,
                            MealEntry.meal_index == m_i + 1,
                        )
                    )
                ).scalar_one_or_none()
                if dep_entry is None:
                    # Same all-or-nothing posture as the missing-entry branch
                    # below: half-updating leaves response_json and the
                    # projection permanently disagreeing about the same meal.
                    logger.error(
                        "No MealEntry for dependent leftover at day %d meal %d "
                        "on confirmed plan %d — aborting the rename fan-out",
                        d_i + 1, m_i + 1, plan_id,
                    )
                    raise LocalizedHTTPException(500, "plan_data_inconsistent")
                dep_meal = plan_obj.days[d_i].meals[m_i]
                dep_entry.name = dep_meal.name
                dep_entry.leftover_source_name = updated_meal.name
                dep_entry.meal_json = dep_meal.model_dump_json()
                session.add(dep_entry)
        else:
            # response_json and MealEntry.meal_json are the two sources of truth
            # for a confirmed plan; a missing entry here means they'd diverge
            # permanently. Abort with 500 so the session rolls back the
            # response_json write rather than silently committing a half-update.
            logger.error(
                "No MealEntry for confirmed plan %d at day %d meal %d during edit "
                "— aborting to avoid response_json/meal_json desync",
                plan_id, day_index + 1, meal_index + 1,
            )
            raise LocalizedHTTPException(500, "plan_meal_not_found_confirmed")

    # Telemetry: capture the machine-output → user-edit delta. Skip genuine
    # no-ops (editor opened and saved unchanged) so the data is real edits
    # only; meal_type/label are preserved, so equal JSON means no change.
    # A suggestion taken over is no edit either: the AI wrote it.
    before_json = existing.model_dump_json()
    after_json = updated_meal.model_dump_json()
    # current_user.id is never None on a persisted user, but skip rather than
    # assert so a surprise can't 500 the edit (honors the telemetry contract).
    if before_json != after_json and current_user.id is not None and proposal is None:
        gen_id = await latest_generation_id(session, plan_id)
        record_correction(
            session,
            user_id=current_user.id,
            surface="meal_edit",
            before_json=before_json,
            after_json=after_json,
            generation_id=gen_id,
            meal_plan_id=plan_id,
            context={"day_index": day_index, "meal_index": meal_index},
        )

    # The plan's allergens, whoever edits: each planhealth row is covered by the
    # consent of the member who entered it, not the editor's, and a partner's
    # edit must still warn about the allergy it was planned around. A withdrawn
    # one is already gone. Read under the kitchen lock, which a withdrawal
    # takes too.
    stored_request = await stored_request_json(session, plan)
    unchecked = await _edit_unchecked(session, kitchen, plan, stored_request)
    saved_now = await saved_about_its_people(session, current_user, plan)
    await session.commit()
    # Built now, while the session's objects are still loaded: a failed vector
    # write below rolls the session back and expires them (see store_embedding).
    response = MealEditResponse(
        **updated_meal.model_dump(),
        allergen_warnings=_screen_edited_meal(updated_meal, plan, stored_request, saved_now),
        # Not checked for everybody either way: this notice says so.
        health_data_removed=unchecked or not saved_now.complete,
        content_version=content_version(plan.response_json),
        previous_content_version=previous_version,
    )

    # A favourite's vector was built from the old name and content, so RAG
    # needs a new one. Embedded only now, with the edit committed and the
    # kitchen lock released: the embed can wait up to EMBEDDING_TIMEOUT_S for
    # the shared parse executor, and the lock must never cover a wait like that
    # (same as favorite_meal). Until it lands the meal has no vector and RAG
    # skips it; if it fails, the daily backfill (mealbot-embedding-backfill)
    # embeds it. The edit itself is saved either way.
    if reembed is not None:
        entry_id, probe = reembed
        try:
            await embed_meal_entry(probe)
        except Exception:
            logger.exception("Failed to re-embed edited favorite meal entry %d", entry_id)
        else:
            # Only onto the row as this edit left it: an un-star, a later edit
            # or a plan delete that landed meanwhile keeps its own state.
            await store_embedding(
                session, entry_id, probe, col(MealEntry.meal_json) == probe.meal_json
            )

    return response


# GET /api/plan/{plan_id}/meals — List meal entries for a plan
@router.get("/{plan_id}/meals", response_model=list[PlanMealEntry])
async def list_meal_entries(
    request: Request,
    plan_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[PlanMealEntry]:
    """List all meal entries for a plan (for cook/uncook UI)."""
    kitchen = Kitchen.of(current_user)
    plan = await load_plan(session, kitchen, plan_id)

    result = await session.execute(
        select(MealEntry)
        .where(MealEntry.meal_plan_id == plan_id)
        .order_by(MealEntry.day_index, MealEntry.meal_index)  # type: ignore[arg-type]
    )
    entries = result.scalars().all()

    meals = [PlanMealEntry.from_entry(entry) for entry in entries]
    since, youngest = await _saved_since(session, current_user, plan)
    if since or youngest:
        # Off the event loop, as in the cookbook.
        found: dict[tuple[int | None, int | None], list[AllergenWarning]] = await asyncio.to_thread(
            lambda: {(e.day_index, e.meal_index): _stored_meal_warnings(e, since, youngest) for e in entries}
        )
        for entry, meal in zip(entries, meals, strict=True):
            # A leftover lists no ingredients: it is the meal it comes from.
            at = (entry.leftover_of_day_index, entry.leftover_of_meal_index)
            meal.allergen_warnings = found.get(at, []) or found[(entry.day_index, entry.meal_index)]
    return meals


async def _saved_since(
    session: AsyncSession, user: User, plan: MealPlan
) -> tuple[list[Allergen], AgeBand | None]:
    """What has been saved about the people of a plan since it was made: allergies,
    and a younger child than it knew of. Without what it was made for: its meals
    were written around that, and an edit that brings one back warns by itself."""
    saved = await saved_about_its_people(session, user, plan)
    if not saved.allergens and saved.youngest is None:
        return [], None
    try:
        request = MealPlanRequest.model_validate_json(await stored_request_json(session, plan))
    except ValidationError:
        return saved.allergens, saved.youngest
    younger = youngest_of({request.youngest, saved.youngest})
    known = with_diet_allergens(request.allergens, request.diet_types)
    return [a for a in saved.allergens if a not in known], None if younger == request.youngest else younger


def _stored_meal_warnings(
    entry: MealEntry, allergens: Sequence[Allergen], youngest: AgeBand | None
) -> list[AllergenWarning]:
    try:
        meal = PlannedMeal.model_validate_json(entry.meal_json)
        return [*edit_warnings(meal, allergens), *child_warnings(meal, youngest)]
    except ValidationError:
        logger.warning("Could not read meal entry %s, no allergy check", entry.id)
        return []


# GET /api/plan/{plan_id}/finish/preview
@router.get("/{plan_id}/finish/preview", response_model=FinishPreview)
@limiter.limit("30/minute", key_func=user_id_key_func)
async def preview_finish_plan(
    request: Request,
    plan_id: int,
    today: date | None = None,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> FinishPreview:
    """For the finish screen: how many meals were not cooked, and which fridge
    rows are past their date on the user's ``today``. Read-only, so no kitchen lock: the finish takes
    it, and refuses answers about a fridge that changed in between (the
    preview's fridge_version, and the rows themselves)."""
    kitchen = Kitchen.of(current_user)
    plan = await load_plan(session, kitchen, plan_id)
    if not plan.confirmed_at:
        raise LocalizedHTTPException(409, "plan_not_confirmed")
    if plan.finished_at is not None:
        raise LocalizedHTTPException(409, "plan_finished")
    return await preview_finish(session, kitchen.household_id, plan, users_today(today))


# POST /api/plan/{plan_id}/finish
@router.post("/{plan_id}/finish", response_model=FinishPlanResponse)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def finish_plan(
    request: Request,
    plan_id: int,
    payload: FinishPlanRequest | None = None,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> FinishPlanResponse:
    """Finish a plan: it claims no more of the fridge, whose food stays, and
    apply the finish screen's answers about food past its date (optional).
    Answers sent to a plan finished meanwhile still apply, under the same
    checks; never a success that left one unapplied."""
    body = payload or FinishPlanRequest()
    # Same list cap as the fridge: an answer names a fridge row.
    if len(body.past_date) > MAX_FRIDGE_ITEMS:
        raise LocalizedHTTPException(
            422,
            "fridge_too_many_items",
            count_given=str(len(body.past_date)),
            maximum=str(MAX_FRIDGE_ITEMS),
        )
    if current_user.id is None:
        raise HTTPException(status_code=500, detail="Invalid user state")
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    plan = await load_plan(session, kitchen, plan_id)

    if not plan.confirmed_at:
        raise LocalizedHTTPException(409, "plan_not_confirmed")

    # Idempotence: if already finished, return existing state
    if plan.finished_at is not None and not body.past_date:
        uncooked_result = await session.execute(
            select(func.count()).where(
                MealEntry.meal_plan_id == plan_id,
                MealEntry.cooked_at.is_(None),  # type: ignore[union-attr]
            )
        )
        uncooked_count = uncooked_result.scalar() or 0
        return FinishPlanResponse(
            status="finished",
            finished_at=plan.finished_at,
            returned_meals=uncooked_count,
        )

    # Mark finished, apply the answers, and log them as waste by the user's
    # preference (staged; atomic).
    returned_meals, waste = await finish_plan_fridge(
        session, kitchen.household_id, plan, body
    )
    record_waste_entries(
        session,
        current_user.id,
        waste,
        waste_tracking_enabled=current_user.waste_tracking_enabled,
    )
    await session.commit()

    assert plan.finished_at is not None  # set by finish_plan_fridge
    return FinishPlanResponse(
        status="finished",
        finished_at=plan.finished_at,
        returned_meals=returned_meals,
    )


# POST /api/plan/{plan_id}/reopen
@router.post("/{plan_id}/reopen", response_model=list[FridgeItemDTO])
@limiter.limit("10/minute", key_func=user_id_key_func)
async def reopen_plan(
    request: Request,
    plan_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[FridgeItemDTO]:
    """Reverse a finish. The meals still to cook claim their food again; what
    the fridge no longer has goes on the shopping list."""
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    plan = await load_plan(session, kitchen, plan_id)

    if plan.finished_at is None:
        raise LocalizedHTTPException(409, "plan_not_finished")

    plan.finished_at = None
    session.add(plan)
    await session.commit()

    return await shown_fridge(session, kitchen.household_id, current_user.need_to_use_enabled)


