"""Something is missing: what to use instead of food that is not at home.

One LLM call answers for each missing thing (replace it, leave it out, or the
dish does not work without it) and rewrites the recipe to match. Nothing is
changed here: the person sees the answers first and takes them over or not.

The answer is OUR output, so it goes through the same screens as a new recipe
and is refused when it fails them (meal_planner.ask_and_screen), unlike a hand
edit, which only warns. What is at home is read from the fridge, never from
the model's word.
"""
from __future__ import annotations

import json
import logging
from collections.abc import Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dietary import DietType
from app.core.dietary_reference import resolve_dietary_context
from app.core.food_key import food_key
from app.core.i18n import locale_for_language
from app.core.meal_types import MealType
from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.llm.client import llm_client
from app.llm.usage import LlmCallUsage
from app.models.db_models import MachineGeneration, User
from app.models.plan_models import (
    IngredientAmount,
    LlmMissingAnswer,
    LlmMissingResponse,
    MealPlanRequest,
    MissingIngredientAnswer,
    MissingIngredientResponse,
    PlannedMeal,
    StockItemDTO,
)
from app.services.allergen_screen import (
    edit_warnings,
    is_english_language,
    without_free_from_label,
)
from app.services.fridge_service import get_fridge_items, plannable_stock
from app.services.kitchen import Kitchen
from app.services.meal_planner import _prompts_env, ask_and_screen
from app.services.pantry_service import get_staples
from app.services.planned_food import stock_for_generation
from app.services.telemetry import record_generation
from app.services.token_usage import record_llm_usage

logger = logging.getLogger(__name__)

#: The generation and usage surface of this call.
SURFACE = "missing_ingredient"

#: A planned meal: its plan's id, the day and the meal, both from 0.
type MealAt = tuple[int, int, int]

_SYSTEM_PROMPT = "You are an experienced and honest home cook. ALWAYS return ONLY valid JSON."


_STILL_USED = (
    "\n\n— An earlier answer was refused: its recipe still used something that is NOT AT HOME, "
    "or there was no recipe. Leave every missing thing out of the ingredients and the steps."
)


class NotInRecipeError(ValueError):
    """A food named as missing is not in the recipe."""


class UnusableAnswerError(RuntimeError):
    """The model answered twice with a recipe that still needs what is missing,
    or with none at all."""


def _uses(meals: Sequence[PlannedMeal], keys: set[str]) -> list[str]:
    return [ing.name for meal in meals for ing in meal.ingredients if food_key(ing.name) in keys]


def render_prompt(
    req: MealPlanRequest, recipe: PlannedMeal, missing: Sequence[str], staples: Sequence[str]
) -> str:
    """The user prompt, exactly as production sends it (evals use it too)."""
    recipe_json = json.dumps(
        recipe.model_dump(mode="json", include={
            "name", "meal_type", "meal_type_label", "ingredients", "steps", "total_time_minutes",
        }),
        ensure_ascii=False,
    )
    return _prompts_env.get_template("missing_ingredient.jinja").render(
        **req.model_dump(),
        dietary_context_lines=resolve_dietary_context(req.diet_types, req.allergens).prompt_lines(),
        needs_name_en=not is_english_language(req.language),
        czech=locale_for_language(req.language) == "cs",
        # Steps are free text from a client, with no filter of their own: no fence brackets.
        recipe_json=recipe_json.replace("<", "").replace(">", ""),
        missing=missing,
        staples=staples,
    )


async def suggest_without(
    req: MealPlanRequest,
    recipe: PlannedMeal,
    missing: Sequence[str],
    *,
    staples: Sequence[str],
) -> MissingIngredientResponse:
    """What to do without ``missing`` (names from the recipe's ingredients).

    ``req`` says whom the recipe is for and, in ``stock_items``, what is in the
    fridge. Raises NotInRecipeError before any call, ScreenError when no answer
    passed the screens, and UnusableAnswerError.
    """
    by_key = {food_key(ing.name): ing.name for ing in recipe.ingredients}
    # The recipe's own spelling, each food once, in the order asked.
    keys = list(dict.fromkeys(food_key(name) for name in missing))
    if not keys or any(key not in by_key for key in keys):
        raise NotInRecipeError
    gone = set(keys)
    names = [by_key[key] for key in keys]
    # The fridge may still list what the person cannot find.
    stock = [item for item in req.stock_items if food_key(item.name) not in gone]
    prompt = render_prompt(
        req.model_copy(update={"stock_items": stock}), recipe, names,
        [name for name in staples if food_key(name) not in gone],
    )
    canned = {
        "answers": [{"missing": name, "solution": "leave_out", "use": "", "note": ""} for name in names],
        "meals": [recipe.model_copy(update={
            "ingredients": [i for i in recipe.ingredients if food_key(i.name) not in gone],
        }).model_dump()],
    }

    async def ask(note: str) -> LlmMissingResponse:
        for extra in ("", _STILL_USED):
            answer = await llm_client.chat_json(
                system_prompt=_SYSTEM_PROMPT,
                user_prompt=prompt + note + extra,
                response_model=LlmMissingResponse,
                mock_context={"canned": canned},
            )
            if any(a.solution == "needed" for a in answer.answers):
                answer.meals = []
                return answer
            del answer.meals[1:]
            if answer.meals and not _uses(answer.to_planned_day().meals, gone):
                return answer
        raise UnusableAnswerError

    answer, day = await ask_and_screen(
        ask, template_name="missing_ingredient.jinja", allergens=req.allergens,
        diet_types=req.diet_types, language=req.language,
        # The recipe's own foods too: they were labelled, or not, when it was
        # written, and what a confirmed meal will use is not in this stock.
        # Not the staples: the kind of mayonnaise at home is not known.
        owned=[*(item.name for item in stock), *(ing.name for ing in recipe.ingredients)],
    )
    rewritten = day.meals[0] if day.meals else None
    if rewritten is not None:
        # The slot is the meal's, not the model's, and so is what the recipe
        # already said about the foods that stay.
        rewritten.meal_type = recipe.meal_type
        rewritten.meal_type_label = recipe.meal_type_label
        before = {ing.name: ing for ing in recipe.ingredients}
        for ing in rewritten.ingredients:
            if old := before.get(ing.name):
                ing.is_spice, ing.name_en, ing.canonical_name = (
                    old.is_spice, old.name_en, old.canonical_name
                )
    said = {food_key(a.missing): a for a in answer.answers}
    answers = [
        _answer(name, said.get(key), recipe, rewritten, req, stock, staples)
        for key, name in zip(keys, names, strict=True)
    ]
    told = {*by_key, *(food_key(a.use) for a in answers if a.use)}
    return MissingIngredientResponse(
        answers=answers,
        recipe=rewritten,
        also_added=[
            ing.name for ing in (rewritten.ingredients if rewritten else [])
            if food_key(ing.name) not in told
        ],
    )


def _answer(
    name: str,
    said: LlmMissingAnswer | None,
    recipe: PlannedMeal,
    rewritten: PlannedMeal | None,
    req: MealPlanRequest,
    stock: Sequence[StockItemDTO],
    staples: Sequence[str],
) -> MissingIngredientAnswer:
    """The model's answer for one food, held against the recipe it wrote and
    against the fridge. One it forgot was left out of the recipe all the same."""
    answer = MissingIngredientAnswer(
        missing=name,
        solution=said.solution if said else "leave_out",
        note=_checked_note(said.note, req) if said else "",
    )
    if said is None or rewritten is None or said.solution != "replace":
        return answer
    wanted = food_key(said.use)
    used = next(
        (
            i for i in rewritten.ingredients
            if wanted in (food_key(i.name), food_key(without_free_from_label(i.name)))
        ),
        None,
    )
    if used is None:  # it names one food and cooks with another: the recipe counts
        return answer
    # By the name in the recipe: plain mayonnaise at home is not the
    # mustard-free one the recipe asks for.
    wanted = food_key(used.name)
    answer.use = used.name
    answer.use_grams = None if used.is_spice else used.quantity_grams
    in_fridge = sum(i.quantity_grams for i in stock if food_key(i.name) == wanted)
    answer.at_home = (
        wanted in {food_key(s) for s in staples}
        or in_fridge >= used.quantity_grams
        # More of something the recipe has already, which was not named missing.
        or any(food_key(i.name) == wanted for i in recipe.ingredients)
    )
    return answer


def _checked_note(note: str, req: MealPlanRequest) -> str:
    """The note is prose the screens never see. One that names an allergen
    somebody here avoids is dropped; the recipe itself has passed them. For a
    baby there is no such check in Czech, so there is no note at all."""
    if DietType.BABY_FOOD in req.diet_types:
        return ""
    note = note[:300].strip()
    # As an ingredient, which is read with more words than a step ("beer").
    said = PlannedMeal(name="-", meal_type=MealType.MAIN_COURSE, ingredients=[], steps=[])
    said.ingredients = [IngredientAmount.model_construct(name=note)]
    return "" if edit_warnings(said, req.allergens) else note


def mark_listed(answer: MissingIngredientResponse, fridge: list[StockItemDTO]) -> None:
    """Say of each missing food whether ``fridge`` has it, in date."""
    in_date, _ = plannable_stock(fridge, users_today(user_date_var.get()))
    listed = {food_key(row.name) for row in in_date if row.quantity_grams > 0}
    for one in answer.answers:
        one.on_fridge_list = food_key(one.missing) in listed


async def answer_missing(
    session: AsyncSession,
    user: User,
    kitchen: Kitchen,
    req: MealPlanRequest,
    recipe: PlannedMeal,
    missing: Sequence[str],
    usages: list[LlmCallUsage],
    *,
    meal: MealAt | None = None,
) -> MissingIngredientResponse:
    """suggest_without for a kitchen, with the call and its answer recorded.

    The stored answer is what a later save of ``meal`` takes the English names
    and the missing foods from (``suggested``): the client's copy of either
    could call milk "water". A Cook Now recipe is the client's copy, so its
    answer is for no planned meal (None)."""
    req.stock_items, _ = await stock_for_generation(
        session, kitchen.household_id, user.need_to_use_enabled
    )
    staples = [s.name for s in await get_staples(session, kitchen.household_id)]
    # The whole list: what the plans will use of it is not in the stock above.
    fridge = await get_fridge_items(session, kitchen.household_id)
    result = await suggest_without(req, recipe, missing, staples=staples)
    mark_listed(result, fridge)
    record_llm_usage(session, user_id=kitchen.user_id, surface=SURFACE, usages=usages)
    row = None
    if result.recipe is not None:
        row = record_generation(
            session,
            user_id=kitchen.user_id,
            surface=SURFACE,
            output_json=result.recipe.model_dump_json(),
            request_json=json.dumps({"missing": [a.missing for a in result.answers], "meal": meal}),
        )
    try:
        await session.commit()
        result.suggestion_id = row.id if row is not None else None
    except Exception:
        # The answer is there and paid for; without its record a save only
        # loses the English names of what is new in the recipe.
        logger.exception("Failed to record a missing-ingredient answer for user %s", kitchen.user_id)
        await session.rollback()
    return result


def suggested(
    row: MachineGeneration | None, meal: MealAt
) -> tuple[PlannedMeal | None, frozenset[str]]:
    """The recipe a stored answer proposed for ``meal``, and the food_keys it
    was for. Nothing when it was for another one."""
    data = json.loads(row.request_json or "{}") if row else {}
    if row is None or data.get("meal") != list(meal):
        return None, frozenset()
    return (
        PlannedMeal.model_validate_json(row.output_json),
        frozenset(food_key(name) for name in data.get("missing", [])),
    )
