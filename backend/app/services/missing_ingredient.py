"""Something is missing: what to use instead of food that is not at home.

One LLM call answers for each missing thing (replace it, leave it out, or the
dish does not work without it) and rewrites the recipe to match. A food there is
some of stays in the recipe with that amount, and the answer is about the rest.
Nothing is changed here: the person sees the answers first and takes them over
or not.

The answer is OUR output, so it goes through the same screens as a new recipe
and is refused when it fails them (meal_planner.ask_and_screen), unlike a hand
edit, which only warns. What is at home is read from the fridge, never from
the model's word.
"""
from __future__ import annotations

import json
import logging
from collections.abc import Mapping, Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ages import AgeBand
from app.core.diet_foods import is_not_for_the_age, with_diet_allergens
from app.core.dietary import Allergen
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
    MissingIngredientRequest,
    MissingIngredientResponse,
    PlannedMeal,
    StockItemDTO,
)
from app.services.allergen_screen import (
    edit_warnings,
    is_english_language,
    label_free_from_products,
    without_free_from_label,
)
from app.services.cooking_time import WORK
from app.services.diet_screen import foods_off_the_diet
from app.services.fridge_service import get_fridge_items
from app.services.infant_screen import screen_meals_for_infant
from app.services.kitchen import Kitchen
from app.services.meal_planner import _prompts_env, ask_and_screen
from app.services.pantry_service import get_staples
from app.services.planned_food import AtHome, as_said, food_needs, stock_for_generation
from app.services.telemetry import record_generation
from app.services.token_usage import record_llm_usage
from app.services.week_outline import eatable, may_be_eaten

logger = logging.getLogger(__name__)

#: The generation and usage surface of this call.
SURFACE = "missing_ingredient"

#: A planned meal: its plan's id and its entry's, or while it has none the day and the meal, both from 0.
type MealAt = tuple[int, int, int] | tuple[int, int]

_SYSTEM_PROMPT = "You are an experienced and honest home cook. ALWAYS return ONLY valid JSON."


_STILL_USED = (
    "\n\n— An earlier answer was refused: its recipe still used something that is NOT AT HOME, "
    "or there was no recipe. Leave every missing thing out of the ingredients and the steps."
)
_WRONG_AMOUNT = (
    "\n\n— An earlier answer was refused: a thing that is NOT ENOUGH AT HOME stays in the recipe "
    "under its own name, with no more than there is of it."
)

#: How far over what there is the model may round ("230 g" of 229). The recipe
#: gets the exact amount all the same.
_ROUNDED_UP = 1.05
_GRAM = 1.0


class NotInRecipeError(ValueError):
    """A food named as missing is not in the recipe, or there is enough of it."""


class UnusableAnswerError(RuntimeError):
    """The model answered twice with a recipe that still needs what is missing,
    or with none at all."""


def at_home_by_key(
    missing: Sequence[str], have: Mapping[str, float], pieces: Mapping[str, float]
) -> dict[str, AtHome]:
    """The food_key of each missing food, once and in the order asked, with what
    there is of it after all. A recipe can have a food under two names
    ("vejce", "vejce na potření"): the amounts said of them add up."""
    found: dict[str, AtHome] = {}
    for name in dict.fromkeys(missing):
        known = found.setdefault(food_key(name), AtHome())
        if grams := have.get(name):
            count = pieces.get(name)
            if known.grams:
                count = known.pieces + count if known.pieces and count else None
            found[food_key(name)] = AtHome(known.grams + grams, count)
    return found


def _used_of(recipe: PlannedMeal) -> dict[str, float]:
    used: dict[str, float] = {}
    for ing in recipe.ingredients:
        key = food_key(ing.name)
        used[key] = used.get(key, 0.0) + ing.quantity_grams
    return used


def _is_refused(recipe: PlannedMeal, at_home: Mapping[str, AtHome]) -> bool:
    """Whether ``recipe`` still takes a food there is none of, or more than there
    is of one, or does without that one, which the answer says it does not."""
    used = _used_of(recipe)
    return any(
        not 0 < used.get(key, 0.0) <= said.grams * _ROUNDED_UP + _GRAM if said.grams else key in used
        for key, said in at_home.items()
    )


def _makes_less(before: PlannedMeal, after: PlannedMeal, at_home: Mapping[str, AtHome]) -> bool:
    """Whether most of the other foods went down too: then it is a smaller dish,
    and not one with a little less cream."""
    left = food_needs(after)
    others = {key: grams for key, grams in food_needs(before).items() if key not in at_home}
    lowered = sum(left[key] < 0.95 * grams for key, grams in others.items() if key in left)
    return any(said.grams for said in at_home.values()) and lowered * 2 > len(others)


def render_prompt(
    req: MealPlanRequest,
    recipe: PlannedMeal,
    missing: Sequence[str],
    staples: Sequence[str],
    short: Sequence[tuple[str, float, float]] = (),
) -> str:
    """The user prompt, exactly as production sends it (evals use it too).
    ``short``: the foods there is some of, with that amount and what the recipe needs."""
    recipe_json = json.dumps(
        recipe.model_dump(mode="json", include={
            "name", "meal_type", "meal_type_label", "ingredients", "steps", "total_time_minutes",
        }, exclude={"ingredients": {"__all__": {"tin"}}}),
        ensure_ascii=False,
    )
    return _prompts_env.get_template("missing_ingredient.jinja").render(
        **req.model_dump(),
        youngest=req.youngest,
        dietary_context_lines=resolve_dietary_context(req.diet_types, req.allergens).prompt_lines(),
        needs_name_en=not is_english_language(req.language),
        czech=locale_for_language(req.language) == "cs",
        # Steps are free text from a client, with no filter of their own: no fence brackets.
        recipe_json=recipe_json.replace("<", "").replace(">", ""),
        missing=missing,
        short=short,
        staples=staples,
    )


async def suggest_without(
    req: MealPlanRequest,
    recipe: PlannedMeal,
    missing: Sequence[str],
    have: Mapping[str, float] | None = None,
    *,
    staples: Sequence[str],
    saved_since: Sequence[Allergen] = (),
) -> MissingIngredientResponse:
    """What to do without ``missing`` (names from the recipe's ingredients), or
    with the grams of them in ``have``.

    ``req`` says whom the recipe is for and, in ``stock_items``, what is in the
    fridge. ``saved_since``: the allergies in it that the recipe was not written
    for. Raises NotInRecipeError before any call, ScreenError when no answer
    passed the screens, and UnusableAnswerError.
    """
    by_key = {food_key(ing.name): ing.name for ing in recipe.ingredients}
    # The recipe's own spelling, each food once, in the order asked.
    at_home = at_home_by_key(missing, have or {}, {})
    needs = food_needs(recipe)
    if not at_home or any(
        key not in by_key or (said.grams and said.grams >= needs.get(key, 0.0)) for key, said in at_home.items()
    ):
        raise NotInRecipeError
    names = [by_key[key] for key in at_home]
    # The fridge may still list what the person cannot find, or more than there is.
    stock = [item for item in req.stock_items if food_key(item.name) not in at_home]
    prompt = render_prompt(
        req.model_copy(update={"stock_items": stock}), recipe,
        [by_key[key] for key, said in at_home.items() if not said.grams],
        [name for name in staples if food_key(name) not in at_home and may_be_eaten(name, req)],
        [(by_key[key], said.grams, needs[key]) for key, said in at_home.items() if said.grams],
    )
    # What there is of it, over all the lines that take some.
    share = {key: said.grams / needs[key] for key, said in at_home.items() if said.grams}
    canned = {
        "answers": [{"missing": name, "solution": "leave_out", "use": "", "note": ""} for name in names],
        "meals": [recipe.model_copy(update={
            "ingredients": [
                i.model_copy(update={"quantity_grams": i.quantity_grams * share.get(food_key(i.name), 1)})
                for i in recipe.ingredients
                if food_key(i.name) in share or food_key(i.name) not in at_home
            ],
        }).model_dump()],
    }
    still_used = (_STILL_USED if len(share) < len(at_home) else "") + (_WRONG_AMOUNT if share else "")

    async def ask(note: str) -> LlmMissingResponse:
        for extra in ("", still_used):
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
            if answer.meals and not _is_refused(answer.to_planned_day().meals[0], at_home):
                return answer
        raise UnusableAnswerError

    answer, day = await ask_and_screen(
        ask, template_name="missing_ingredient.jinja", allergens=req.allergens,
        diet_types=req.diet_types, youngest=req.youngest, language=req.language,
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
        if recipe.total_time_minutes and rewritten.total_time_minutes == recipe.total_time_minutes + WORK:
            rewritten.total_time_minutes = recipe.total_time_minutes  # added once, when the recipe was made
        before = {ing.name: ing for ing in recipe.ingredients}
        used = _used_of(rewritten)
        for ing in rewritten.ingredients:
            # What it rounded up would be a gram to buy.
            if (there := at_home.get(food_key(ing.name))) and there.grams < used[food_key(ing.name)]:
                ing.quantity_grams *= there.grams / used[food_key(ing.name)]
            if old := before.get(ing.name):
                ing.is_spice, ing.name_en, ing.canonical_name = (
                    old.is_spice, old.name_en, old.canonical_name
                )
    said = {food_key(a.missing): a for a in answer.answers}
    answers = [
        _answer(name, at_home[key].grams, said.get(key), recipe, rewritten, req, stock, staples)
        for key, name in zip(at_home, names, strict=True)
    ]
    told = {*by_key, *(food_key(a.use) for a in answers if a.use)}
    also_added = [
        ing.name for ing in (rewritten.ingredients if rewritten else [])
        if food_key(ing.name) not in told
    ]
    if rewritten is not None and saved_since:
        # Nobody has labelled the recipe's own stock for these. Last: it renames.
        label_free_from_products(
            [rewritten], saved_since, language=req.language, owned=[item.name for item in stock]
        )
    return MissingIngredientResponse(
        answers=answers,
        recipe=rewritten,
        also_added=also_added,
        makes_less=rewritten is not None and _makes_less(recipe, rewritten, at_home),
    )


def _answer(
    name: str,
    have: float,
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
        have_grams=have or None,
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
    # It names one food and cooks with another: the recipe counts. Or it says to
    # use what there is of the food itself, which is no replacement.
    if used is None or food_key(used.name) == food_key(name):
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
    somebody here avoids, or food off their diet, is dropped; the recipe itself has
    passed them. For a baby there is no such check in Czech, so there is no note at all."""
    if req.youngest == AgeBand.BABY:
        return ""
    note = note[:300].strip()
    # As an ingredient, which is read with more words than a step ("beer").
    said = PlannedMeal(name="-", meal_type=MealType.MAIN_COURSE, ingredients=[], steps=[])
    said.ingredients = [IngredientAmount.model_construct(name=note)]
    if foods_off_the_diet([said], req.diet_types, language=req.language, prose=True) or is_not_for_the_age(note, req.youngest):
        return ""
    if is_english_language(req.language) and screen_meals_for_infant(
        [said], language=req.language, youngest=req.youngest,
    ):
        return ""
    return "" if edit_warnings(said, with_diet_allergens(req.allergens, req.diet_types), prose=True) else note


def mark_listed(
    answer: MissingIngredientResponse, fridge: list[StockItemDTO], at_home: Mapping[str, AtHome]
) -> None:
    """Say of each missing food whether ``fridge`` has it, in date, or more of
    it than there is."""
    today = users_today(user_date_var.get())
    for one in answer.answers:
        said = at_home[food_key(one.missing)]
        _, too_much = as_said(fridge, one.missing, said, today)
        one.on_fridge_list = too_much > (_GRAM if said.grams else 0)


async def answer_missing(
    session: AsyncSession,
    user: User,
    kitchen: Kitchen,
    req: MealPlanRequest,
    recipe: PlannedMeal,
    asked: MissingIngredientRequest,
    usages: list[LlmCallUsage],
    *,
    meal: MealAt | None = None,
    saved_since: Sequence[Allergen] = (),
) -> MissingIngredientResponse:
    """suggest_without for a kitchen, with the call and its answer recorded.

    The stored answer is what a later save of ``meal`` takes the English names
    and the missing foods from (``suggested``): the client's copy of either
    could call milk "water". A Cook Now recipe is the client's copy, so its
    answer is for no planned meal (None)."""
    at_home_now, _ = await stock_for_generation(
        session, kitchen.household_id, user.need_to_use_enabled
    )
    req.stock_items = eatable(at_home_now, req)
    staples = [s.name for s in await get_staples(session, kitchen.household_id)]
    # The whole list: what the plans will use of it is not in the stock above.
    fridge = await get_fridge_items(session, kitchen.household_id)
    result = await suggest_without(
        req, recipe, asked.missing, asked.have, staples=staples, saved_since=saved_since
    )
    at_home = at_home_by_key(asked.missing, asked.have, asked.pieces)
    mark_listed(result, fridge, at_home)
    record_llm_usage(session, user_id=kitchen.user_id, surface=SURFACE, usages=usages)
    row = None
    if result.recipe is not None:
        row = record_generation(
            session,
            user_id=kitchen.user_id,
            surface=SURFACE,
            output_json=result.recipe.model_dump_json(),
            request_json=json.dumps({
                "missing": [a.missing for a in result.answers],
                "have": {a.missing: a.have_grams for a in result.answers if a.have_grams},
                "pieces": {
                    a.missing: n for a in result.answers if (n := at_home[food_key(a.missing)].pieces)
                },
                "meal": meal,
            }),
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
) -> tuple[PlannedMeal | None, dict[str, AtHome]]:
    """The recipe a stored answer proposed for ``meal``, and the foods it was
    for with what there is of them (at_home_by_key). Nothing when it was for
    another one."""
    data = json.loads(row.request_json or "{}") if row else {}
    if row is None or data.get("meal") != list(meal):
        return None, {}
    return (
        PlannedMeal.model_validate_json(row.output_json),
        at_home_by_key(data.get("missing", []), data.get("have", {}), data.get("pieces", {})),
    )
