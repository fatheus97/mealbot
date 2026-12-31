"""Cook Now single-recipe endpoints (Phase 4).

Distinct from /api/plan because the use case is genuinely different:
  - One recipe, right now, for what the user is about to cook.
  - No multi-day orchestration, no shopping list.
  - Save + fridge-debit on cook, in one step.

Internally a cook-now recipe becomes a 1-day, 1-meal MealPlan with
kind="cook_now" so existing infra (MealEntry, is_favorite, RAG embedding
on favorite) works for free.
"""
from __future__ import annotations

import contextlib
import logging
from datetime import UTC, date, datetime
from typing import Literal, cast

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.api.deps import app_language, get_current_user, require_generation_budget, usage_capture
from app.core.country_whitelist import normalize_country
from app.core.diet_foods import with_diet_allergens
from app.core.errors import LocalizedHTTPException, resolve_locale
from app.core.rate_limit import limiter, user_id_key_func
from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.db import get_session
from app.llm.usage import LlmCallUsage
from app.models.db_models import MachineGeneration, MealEntry, MealPlan, User
from app.models.plan_models import (
    AllergenWarning,
    CookRecipeRequest,
    FavoriteRecipeRequest,
    IngredientAmount,
    MealEntrySummary,
    MealPlanRequest,
    MealPlanResponse,
    MissingFromRecipeRequest,
    MissingIngredientResponse,
    PlannedMeal,
    SingleDayResponse,
    SingleRecipeRequest,
    SingleRecipeResponse,
)
from app.models.user_schemas import saved_tastes
from app.services.allergen_screen import ScreenError, edit_warnings
from app.services.fridge_dates import shipped_dates
from app.services.fridge_service import (
    get_fridge_items,
    group_and_sort_fridge,
    lock_kitchen,
    replace_fridge_items,
)
from app.services.health_consent import (
    eater_entries,
    request_to_store,
    require_health_consent,
    resolve_eaters,
)
from app.services.kitchen import Kitchen
from app.services.meal_planner import generate_partial_day
from app.services.missing_ingredient import (
    SURFACE as MISSING_SURFACE,
)
from app.services.missing_ingredient import (
    NotInRecipeError,
    answer_missing,
)
from app.services.opened_packs import cook_from
from app.services.pantry_service import load_staple_keys
from app.services.plan_service import persist_meal_entries, recent_dishes
from app.services.planned_food import asked_by_name, stock_for_generation
from app.services.recipe_retriever import EmbedProbe, embed_meal_entry, store_embedding
from app.services.tastes import recent_without
from app.services.telemetry import (
    record_correction,
    record_generation,
    resolve_owned_generation,
)
from app.services.token_usage import record_llm_usage
from app.services.week_outline import child_warnings, eatable, may_be_eaten, wanted_foods

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/recipe", tags=["recipe"])

#: What a Cook Now recipe can come from: its generation, or the rewrite taken
#: over when something of it was missing.
_RECIPE_SURFACES = ("single_recipe", MISSING_SURFACE)


def _recipe_was_edited(stored_output_json: str, submitted_json: str) -> bool:
    """True when the user changed the generated recipe before cooking/starring.

    Takes the submitted side ALREADY serialized: both call sites need that exact
    string for record_correction's after_json, so passing the model here would
    dump it a second time per request.

    PARSE-then-compare, deliberately not a raw string compare. The two blobs are
    only string-comparable while both come from an identical PlannedMeal
    serialization — and PlannedMeal now carries a server-defaulted field
    (`leftover_of`). Every generation stored before that field existed lacks the
    key, while a fresh `model_dump_json()` includes it, so a raw compare would
    report EVERY historical generation as "edited" and write a phantom
    MachineCorrection against it. That would irreversibly poison the
    learn-from-edits corpus — the exact hazard the previous comment here warned
    about ("re-parse both sides into PlannedMeal here if that ever lands").
    This is that landing.

    Round-tripping the stored side through today's model applies today's
    defaults to both sides, so only real user edits register.

    A blob that no longer parses can't be normalized; fall back to the raw
    compare for it. That can over-report an edit on a corrupt row, which is the
    tolerable direction — such a row is unusable as training data either way,
    and the alternative (silently dropping real corrections) is worse.
    """
    try:
        stored = PlannedMeal.model_validate_json(stored_output_json)
    except ValidationError:
        logger.warning(
            "Generation output_json no longer parses as PlannedMeal — "
            "falling back to a raw compare for edit detection"
        )
        return stored_output_json != submitted_json
    return stored.model_dump_json() != submitted_json


def _stamp_from_generation(recipe: PlannedMeal, gen: MachineGeneration | None) -> None:
    """Set recipe.generated_by, recipe.grams_basis and recipe.from_home from the
    server's own record of the generation.

    All of them are server-assigned, so the client's copy is never kept: it
    would let a user attribute any recipe to any model, or pass off weights
    written to no rule as nutrition-ready. Plain nulling is wrong too: the
    stored generation carries the stamps, so _recipe_was_edited would see every
    untouched recipe as edited and write a phantom correction.
    """
    recipe.generated_by = None
    recipe.grams_basis = None
    recipe.from_home = recipe.home_asked = recipe.from_cookbook = recipe.as_generated = False
    recipe.tried = []
    if gen is None:
        return
    # An unreadable row has no known author or rule, which None already says.
    with contextlib.suppress(ValidationError):
        stored = PlannedMeal.model_validate_json(gen.output_json)
        recipe.generated_by = stored.generated_by
        recipe.grams_basis = stored.grams_basis
        recipe.from_home = stored.from_home
        recipe.as_generated = stored.as_generated
        recipe.wording = stored.wording


def _build_plan_request(req: SingleRecipeRequest, user: User, language: str) -> MealPlanRequest:
    """Wrap a Cook Now request in a MealPlanRequest so generate_partial_day can
    reuse the same prompt template without a special-case code path.

    Taste/avoid/ingredients_to_use and stock_only pass through unchanged. The
    optional free-text `note` rides along with taste_preferences — the prompt
    already has a <user_content> fence around that block, so it's fenced for
    prompt-injection hardening without extra plumbing.
    """
    extra_tastes = list(req.taste_preferences)
    if req.note:
        # MealPlanRequest.sanitize_input caps taste_preferences at 20 items.
        # If the incoming list already has 20, the note would be silently
        # dropped — reserve the last slot for the note instead so the user's
        # intent actually reaches the prompt.
        if len(extra_tastes) >= 20:
            extra_tastes = extra_tastes[:19]
        extra_tastes.append(req.note)

    # _build_plan_request initialises stock_items=[]; the caller is
    # responsible for populating it. /generate does (below, from the fridge)
    # so the LLM sees available stock; /cook doesn't call this helper because
    # it reads the fridge directly for FIFO allocation, not for prompting.
    ms_raw = (user.measurement_system or "metric").strip().lower()
    measurement_system: Literal["none", "metric", "imperial"] = cast(
        'Literal["none", "metric", "imperial"]',
        ms_raw if ms_raw in ("none", "metric", "imperial") else "metric",
    )
    var_raw = (user.variability or "traditional").strip().lower()
    variability: Literal["traditional", "experimental"] = cast(
        'Literal["traditional", "experimental"]',
        var_raw if var_raw in ("traditional", "experimental") else "traditional",
    )

    return MealPlanRequest(
        stock_items=[],
        taste_preferences=extra_tastes,
        avoid_ingredients=req.avoid_ingredients,
        ingredients_to_use=req.ingredients_to_use,
        # Forward the canonical combinable set + structured allergens; the
        # MealPlanRequest validator mirrors diet_type from diet_types[0].
        diet_types=req.diet_types,
        allergens=req.allergens,
        child_age=req.child_age,
        meals_per_day=1,
        people_count=req.people_count,
        past_meals=[],
        language=language,
        country=normalize_country(user.country or ""),
        measurement_system=measurement_system,
        variability=variability,
        include_spices=bool(user.include_spices),
        stock_only=req.stock_only,
        tastes=saved_tastes(user),
    )


@router.post("/generate", response_model=SingleRecipeResponse)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def generate_recipe(
    request: Request,
    payload: SingleRecipeRequest,
    current_user: User = Depends(require_generation_budget),
    session: AsyncSession = Depends(get_session),
    usages: list[LlmCallUsage] = Depends(usage_capture("single_recipe")),
) -> SingleRecipeResponse:
    """Generate a single recipe. No plan is persisted (preview), but a
    MachineGeneration telemetry row IS written — best-effort with a guarded
    commit (see below) — so a later cook/favorite can link the user's edits
    back to what they were shown.

    The user-chosen meal_type is the one slot asked for. A mismatch is logged
    but not retried (same policy as plan generation) — in practice the model
    almost always obeys. The prompt is the one that replaces a meal of a plan:
    it follows a wish and a favourite better than a whole day's, which falls
    back on what the fridge suggests (measured 2026-12-28).
    """
    if current_user.id is None:
        raise HTTPException(status_code=500, detail="Invalid user state")
    kitchen = Kitchen.of(current_user)
    # Before the request reaches an LLM (app.services.health_consent).
    require_health_consent(current_user, payload)
    # Who eats (shared households): the model gets their diets and allergies
    # merged. Nothing is saved here; /cook re-reads them. A household of one
    # gets payload back as is.
    eaten_for, _ = await resolve_eaters(session, current_user, payload)

    plan_req = _build_plan_request(eaten_for, current_user, app_language(request))
    # Pre-load the fridge so the LLM can use available stock. Unlike the plan
    # flow we don't allocate here — just feed the names+grams in so the LLM
    # prefers them. Past-dated food is left out, as for a plan.
    at_home, past_dated_left_out = await stock_for_generation(
        session, kitchen.household_id, current_user.need_to_use_enabled
    )
    plan_req.stock_items = eatable(at_home, plan_req)
    plan_req.ingredients_to_use = wanted_foods(plan_req)

    plan_req.past_meals = recent_without(
        await recent_dishes(session, kitchen.household_id), plan_req.taste_preferences
    )
    try:
        day_response = await generate_partial_day(
            plan_req, [], [payload.meal_type.value],
            staples=[
                name for name in await load_staple_keys(session, kitchen.household_id) if may_be_eaten(name, plan_req)
            ] if plan_req.stock_only else (),
            note=payload.note,
        )
    except ScreenError as exc:
        # Fail-closed with a specific, honest 422 that names the allergen we
        # couldn't avoid — not the generic transient-retry 502 below (retrying
        # the same restrictive request won't help).
        raise HTTPException(422, exc.user_detail(resolve_locale(request))) from exc
    except Exception as exc:  # noqa: BLE001 — map any LLM/network failure to 502
        logger.exception("Cook Now generation failed for user %s", current_user.id)
        raise LocalizedHTTPException(502, "recipe_generation_failed") from exc

    if not day_response.meals:
        raise LocalizedHTTPException(502, "recipe_no_meals")

    recipe = day_response.meals[0]

    # Telemetry: persist the pristine generation so a later cook/favorite can
    # link the user's edits back to what they were shown. No plan exists yet
    # (created on cook), so meal_plan_id stays NULL — the link is generation_id,
    # echoed back by the client.
    #
    # This telemetry row is the ONLY write on the (otherwise preview-only)
    # generate path — unlike /cook and /favorite, where a real MealPlan shares
    # the commit. So the commit MUST be guarded: a transient DB fault flushing
    # the telemetry row must not 500 an already-successful (and already-paid-for)
    # LLM generation. On failure we roll back and degrade to generation_id=None;
    # the recipe is returned regardless. Honors the telemetry best-effort
    # contract (see app.services.telemetry).
    generation_id: int | None = None
    gen = record_generation(
        session,
        user_id=current_user.id,
        surface="single_recipe",
        output_json=recipe.model_dump_json(),
        request_json=payload.model_dump_json(),
    )
    # Token accounting for the generation call(s), on the same guarded commit.
    record_llm_usage(
        session,
        user_id=current_user.id,
        surface="single_recipe",
        usages=usages,
    )
    try:
        await session.commit()
        generation_id = gen.id if gen is not None else None
    except Exception:
        logger.exception(
            # Not current_user.id: the failed write has expired that row.
            "Failed to persist single_recipe generation for user %s", kitchen.user_id
        )
        await session.rollback()

    return SingleRecipeResponse(
        recipe=recipe,
        generation_id=generation_id,
        past_dated_left_out=past_dated_left_out,
    )


@router.post("/missing", response_model=MissingIngredientResponse)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def missing_from_recipe(
    request: Request,
    payload: MissingFromRecipeRequest,
    current_user: User = Depends(require_generation_budget),
    session: AsyncSession = Depends(get_session),
    usages: list[LlmCallUsage] = Depends(usage_capture(MISSING_SURFACE)),
) -> MissingIngredientResponse:
    """What to do when something of a Cook Now recipe is not at home. Nothing
    is changed: the browser takes the rewritten recipe over, or not. The
    recipe is for whom it was generated for, as in /generate."""
    require_health_consent(current_user, payload)
    eaten_for, _ = await resolve_eaters(session, current_user, payload)
    try:
        return await answer_missing(
            session, current_user, Kitchen.of(current_user),
            _build_plan_request(eaten_for, current_user, app_language(request)),
            payload.recipe, payload, usages,
        )
    except NotInRecipeError as exc:
        raise LocalizedHTTPException(422, "missing_not_in_recipe") from exc
    except ScreenError as exc:
        raise HTTPException(422, exc.user_detail(resolve_locale(request))) from exc
    except Exception as exc:  # noqa: BLE001 — map any LLM/network failure to 502
        logger.exception("No answer to what is missing for user %s", current_user.id)
        raise LocalizedHTTPException(502, "missing_failed") from exc


@router.post("/check-edit", response_model=list[AllergenWarning])
@limiter.limit("10/minute", key_func=user_id_key_func)
async def check_edited_recipe(
    request: Request,
    payload: CookRecipeRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[AllergenWarning]:
    """The allergens an edit brought back into a Cook Now recipe, and what is not
    for the youngest child who eats it: the warning an edited plan meal gets. The edit itself stays in the
    browser until the recipe is cooked or starred, and nothing here is stored.

    The allergens are those the recipe was made for, merged as /generate merged
    them: the request's and every eater's. An eater it refuses now (consent
    withdrawn since) refuses this too, and the client says the edit was not
    checked, rather than checking it without their allergies.
    """
    require_health_consent(current_user, payload)
    eaten_for, _ = await resolve_eaters(session, current_user, payload)
    made_for = _build_plan_request(eaten_for, current_user, app_language(request))
    return [
        *edit_warnings(payload.recipe, with_diet_allergens(made_for.allergens, made_for.diet_types)),
        *child_warnings(payload.recipe, made_for.youngest),
    ]


@router.post("/cook", response_model=MealEntrySummary)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def cook_recipe(
    request: Request,
    payload: CookRecipeRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealEntrySummary:
    """Persist + FIFO-debit fridge + mark cooked. Atomic — the get_session
    dependency wraps this handler in a single transaction, so a failure at
    any step rolls back fridge mutations and the plan insert.
    """
    if current_user.id is None:
        raise HTTPException(status_code=500, detail="Invalid user state")
    kitchen = Kitchen.of(current_user)
    # The cooked recipe is saved with its request, diets and allergens included.
    require_health_consent(current_user, payload)
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    await lock_kitchen(session, kitchen)

    # TRUST BOUNDARY: payload.recipe is fully client-controlled — name,
    # ingredients, quantities, steps AND meal_type are taken at face value. The
    # blast radius is the user's own household (its shared fridge), so the risk
    # stays inside that kitchen — a member can craft a recipe that debits the
    # household fridge inaccurately. A future hardening step is to cache generated recipes
    # server-side (short-TTL draft row) and accept a draft_id here instead of
    # the full payload. See Phase 4 review on PR #89.
    #
    # No meal_type-alignment guard: `payload.meal_type` is the slot the user
    # ASKED for and `payload.recipe.meal_type` is the slot the model actually
    # returned, and those legitimately differ — slot_layout is a prompt
    # instruction, not something the LLM is incapable of ignoring (see
    # generate_recipe: "a mismatch is logged but not retried"). This used to
    # 400, which broke cook + favorite outright for every such recipe. It bought
    # no integrity either: both fields arrive from the same client, so a forger
    # sends a consistent pair. The RECIPE's meal_type is what gets persisted;
    # the requested one stays in request_json as asked-vs-delivered signal.

    # leftover_of is server-assigned; strip whatever the client sent. This is a
    # 1-day/1-meal plan, so a link is nonsense by construction (it could only
    # ever point at this meal itself). Silently nulled rather than 422'd —
    # there's no user-actionable error here, and the field isn't part of the
    # documented request shape.
    payload.recipe.leftover_of = None
    gen = await resolve_owned_generation(
        session, payload.generation_id, current_user.id, surface=_RECIPE_SURFACES
    )
    _stamp_from_generation(payload.recipe, gen)

    # Build a 1-day / 1-meal SingleDayResponse + MealPlanResponse so we can
    # reuse persist_meal_entries verbatim.
    day = SingleDayResponse(meals=[payload.recipe])
    plan_obj = MealPlanResponse(
        plan_id=None,
        days=[day],
        shopping_list=[],
    )

    # Create the MealPlan row. Its diets and allergens go to planhealth rows,
    # the typed ones and each eater's profile as saved now; without any of them
    # if a consent was withdrawn since the check above.
    eaten_by = await eater_entries(session, current_user, payload)
    payload.child_age = eaten_by.youngest
    stored = await request_to_store(session, current_user, payload, eaten_by.entries)
    plan = MealPlan(
        household_id=kitchen.household_id,
        created_by_user_id=kitchen.user_id,
        days=1,
        meals_per_day=1,
        people_count=payload.people_count,
        kind="cook_now",
        # Store the original request+response for history parity with /plan.
        request_json=stored.request_json,
        response_json=plan_obj.model_dump_json(),
        confirmed_at=datetime.now(UTC),
    )
    session.add(plan)
    await session.flush()
    if plan.id is None:
        raise HTTPException(status_code=500, detail="Plan insert failed")
    stored.add_rows(session, plan)

    # Telemetry: if the user edited the generated recipe before cooking, record
    # the delta against its (owner-checked) generation. An unedited cook leaves
    # the generation row with no linked correction — the accept-as-is signal.
    if gen is not None:
        # Schema-tolerant compare — see _recipe_was_edited. The RECORDED blobs
        # stay raw on both sides (fidelity for the training corpus); only the
        # edited/not-edited decision is normalized.
        after_json = payload.recipe.model_dump_json()
        if _recipe_was_edited(gen.output_json, after_json):
            record_correction(
                session,
                user_id=current_user.id,
                surface="recipe_cook",
                before_json=gen.output_json,
                after_json=after_json,
                generation_id=gen.id,
                meal_plan_id=plan.id,
            )

    # FIFO-debit the fridge for the single meal.
    fridge = await get_fridge_items(session, kitchen.household_id)
    batches_by_name = group_and_sort_fridge(fridge)
    meal_ings: list[IngredientAmount] = [
        ing for ing in payload.recipe.ingredients if not ing.is_spice
    ]
    # The recipe was generated without past-dated food, so it takes none of it.
    final_state, allocations = cook_from(
        batches_by_name,
        meal_ings,
        day=users_today(user_date_var.get()),
        dates=shipped_dates(),
        skip_dated_before=date.today(),
        spoken_for=await asked_by_name(session, kitchen.household_id),
    )

    await replace_fridge_items(session, kitchen.household_id, final_state, commit=False)

    # Persist MealEntry with cooked_at set immediately — Cook Now skips the
    # "planned → confirmed → cooked" state machine because the user's action
    # is a single intent.
    now = datetime.now(UTC)
    entries = persist_meal_entries(
        session,
        household_id=kitchen.household_id,
        plan_id=plan.id,
        plan_obj=plan_obj,
        cooked_at=now,
        consumption_snapshots={(1, 1): allocations},
    )
    if not entries:
        raise HTTPException(status_code=500, detail="Cook Now persistence failed")

    # Flush so the new row has its id populated; snapshot the fields we need
    # for the response BEFORE commit so a transient DB error on commit doesn't
    # leave the client with a 500 after the write already happened (and force
    # them to POST again, creating a duplicate).
    await session.flush()
    entry = entries[0]
    if entry.id is None:
        raise HTTPException(status_code=500, detail="Cook Now persistence failed")
    response = MealEntrySummary.from_entry(entry)

    await session.commit()
    return response


@router.post("/favorite", response_model=MealEntrySummary)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def favorite_recipe(
    request: Request,
    payload: FavoriteRecipeRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealEntrySummary:
    """Star a Cook Now recipe straight into the cookbook (no fridge debit).

    Used when the user clicks the star on a generated recipe before clicking
    "Mark as cooked". A 1-day, 1-meal MealPlan is created with kind="cook_now"
    and confirmed_at=NOW so the entry is queryable by the cookbook listing —
    but cooked_at stays NULL (the user hasn't cooked it) and the fridge isn't
    touched. If they later click "Mark as cooked", the existing /recipe/cook
    flow runs separately; the cookbook entry remains.

    TRUST BOUNDARY: same as /recipe/cook — payload.recipe is client-controlled,
    and for the same reasons its meal_type is NOT required to match the
    requested `payload.meal_type` (see cook_recipe). No fridge debit here, so
    the blast radius is even narrower (the user can only spam their own
    cookbook with garbage).
    """
    if current_user.id is None:
        raise HTTPException(status_code=500, detail="Invalid user state")
    kitchen = Kitchen.of(current_user)
    # Before any read, like every other write of a plan: a join moves the
    # household's plans and then deletes it, and a plan inserted between the
    # two would go with it, or fail on its foreign key.
    await lock_kitchen(session, kitchen)

    # Server-assigned fields; same handling as /recipe/cook.
    payload.recipe.leftover_of = None
    gen = await resolve_owned_generation(
        session, payload.generation_id, current_user.id, surface=_RECIPE_SURFACES
    )
    _stamp_from_generation(payload.recipe, gen)

    day = SingleDayResponse(meals=[payload.recipe])
    plan_obj = MealPlanResponse(
        plan_id=None,
        days=[day],
        shopping_list=[],
    )

    plan = MealPlan(
        household_id=kitchen.household_id,
        created_by_user_id=kitchen.user_id,
        days=1,
        meals_per_day=1,
        people_count=payload.people_count,
        kind="cook_now",
        request_json=payload.model_dump_json(),
        response_json=plan_obj.model_dump_json(),
        confirmed_at=datetime.now(UTC),
    )
    session.add(plan)
    await session.flush()
    if plan.id is None:
        raise HTTPException(status_code=500, detail="Plan insert failed")

    # Telemetry: capture edits made before starring (same delta as /cook, its
    # own surface so cook vs save-only intent stays distinguishable).
    if gen is not None:
        # Schema-tolerant compare — see _recipe_was_edited.
        after_json = payload.recipe.model_dump_json()
        if _recipe_was_edited(gen.output_json, after_json):
            record_correction(
                session,
                user_id=current_user.id,
                surface="recipe_favorite",
                before_json=gen.output_json,
                after_json=after_json,
                generation_id=gen.id,
                meal_plan_id=plan.id,
            )

    # No fridge debit, no consumed_snapshot — the recipe is just a record.
    entries = persist_meal_entries(
        session,
        household_id=kitchen.household_id,
        plan_id=plan.id,
        plan_obj=plan_obj,
        cooked_at=None,
        consumption_snapshots={},
    )
    if not entries:
        raise HTTPException(status_code=500, detail="Cookbook persistence failed")

    entry = entries[0]
    entry.is_favorite = True
    await session.flush()
    if entry.id is None:
        raise HTTPException(status_code=500, detail="Cookbook persistence failed")

    # Commit (releasing the kitchen lock) BEFORE embedding, as favorite_meal
    # does: the embed can wait up to EMBEDDING_TIMEOUT_S for the shared parse
    # executor, and the lock must never cover a wait like that.
    await session.commit()
    # The answer if the vector write below fails and expires the session.
    response = MealEntrySummary.from_entry(entry)
    entry_id = entry.id
    # On a detached copy so the tracked entry never goes dirty: an autoflush
    # would write the embedding unconditionally.
    probe = EmbedProbe(name=entry.name, meal_json=entry.meal_json)
    try:
        await embed_meal_entry(probe)
    except Exception:
        # Same policy as the plan-side favorite endpoint: the bit flips even
        # if embedding fails; the daily backfill repairs RAG visibility later.
        logger.exception("Failed to embed cookbook entry for user %s", kitchen.user_id)
    else:
        # Only onto the row as this save left it: an un-star or an edit that
        # landed while this ran keeps its own state.
        await store_embedding(
            session, entry_id, probe, col(MealEntry.meal_json) == probe.meal_json
        )
    return response
