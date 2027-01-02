from __future__ import annotations

import asyncio
import logging
import time
from collections import defaultdict
from itertools import zip_longest
from pathlib import Path
from typing import TYPE_CHECKING, Final, NamedTuple, Protocol

from fastapi import HTTPException
from jinja2 import FileSystemLoader
from jinja2.sandbox import SandboxedEnvironment
from pydantic import ValidationError

from app.core.ages import AgeBand
from app.core.config import settings
from app.core.diet_foods import with_diet_allergens
from app.core.dietary import Allergen, DietType
from app.core.dietary_reference import resolve_dietary_context
from app.core.food_key import food_key, is_always_at_home
from app.core.food_words import same_food
from app.core.i18n import locale_for_language
from app.core.meal_types import MAIN_MEALS
from app.core.pulses import dried_pulses
from app.core.tins import tin_of
from app.llm.client import answered_by, llm_client
from app.models.plan_models import (
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
    TriedDish,
    TurnedDown,
)
from app.services.allergen_screen import (
    UNSCREENABLE_TERM,
    AllergenScreenError,
    AllergenViolation,
    ScreenError,
    hit_counts,
    is_english_language,
    label_free_from_products,
    promised_by_name,
    screen_meals_for_allergens,
)
from app.services.another_dish import (
    asks_for,
    same_dish,
    to_leave_out,
    wants_another,
    wants_it_used_up,
)
from app.services.cooking_time import allow_for_the_work
from app.services.czech_slips import correct_czech_slips
from app.services.diet_screen import (
    DietScreenError,
    diet_of_a_wish,
    foods_off_the_diet,
    read_by_name,
    takes_a_diet_back,
)
from app.services.egg_dishes import enough_eggs, speaks_of_eggs
from app.services.frying_oil import enough_oil_for_breading, fry_in_another_oil
from app.services.grains import cover_or_drain
from app.services.infant_screen import (
    InfantScreenError,
    InfantViolation,
    screen_meals_for_infant,
)
from app.services.kitchen import HouseholdId
from app.services.left_out import leave_out_of_the_plan
from app.services.odd_dishes import odd_in, told_by
from app.services.oven import heat_the_oven
from app.services.recipe_retriever import MealHit, retrieve_rated_meals
from app.services.recipe_wording import (
    cook_through,
    mend_letters,
    say_how_pulses_come,
    tidy_wording,
)
from app.services.rule_counts import count_rule
from app.services.salt import (
    salt_as_listed,
    salt_the_eggs,
    salt_the_water,
    salt_to_taste,
    taste_a_main,
)
from app.services.seasonings import list_what_is_used, paprika_for_goulash, pepper_gently
from app.services.step_amounts import lemon_as_listed, thicken_batter
from app.services.step_order import sauce_before_pasta, toast_before_eggs
from app.services.stock_meals import made_as, makes_a_main, not_enough_for
from app.services.tastes import Favourite, cuisines_of, favourites_for, minutes_for, takes_longer
from app.services.white_meat import fry_pieces_briefly

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Collection, Iterable, Mapping, Sequence

    from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

_prompts_env = SandboxedEnvironment(
    loader=FileSystemLoader(str(Path(__file__).resolve().parents[2] / "prompts")),
    autoescape=False,
)


def _counted(row: Mapping[str, object], czech: bool = False) -> str:
    """What a fridge row's grams are in tins or pieces, for its line in a prompt.
    Tins in the words the steps should use: the small model copies them."""
    item = StockItemDTO.model_validate(row)
    if not item.piece_grams:  # in grams: of a tin, nobody said with its liquid or without
        return ""
    tin = tin_of(item.name)
    n = round(item.quantity_grams / item.piece_grams, 1)
    if tin is None:
        return f" ({n:g} ks)"
    if n < 1 or not n.is_integer():
        return ""  # part of a tin
    if czech:
        tins = "plechovka" if n == 1 else "plechovky" if n < 5 else "plechovek"
    else:
        tins = "can" if n == 1 else "cans"
    drained = (" po slití" if czech else " drained") if tin.says_drained(item.piece_grams) else ""
    return f" ({n:g} {tins}, {item.quantity_grams:g} g{drained})"


_prompts_env.filters["counted"] = _counted
_prompts_env.filters["dried_pulses"] = dried_pulses

SYSTEM_PROMPT = "You are a careful and realistic meal planner. ALWAYS return ONLY valid JSON."

# Deterministic allergen screen (slice 4): how many times to reject → regenerate
# a day whose ingredients hit a declared allergen before failing CLOSED. Three
# total attempts (2 retries + 1). The prompt (slice 3) already instructs
# avoidance, so a clean result is expected on the first try; the retries are the
# safety net for the primary generator.
_MAX_ALLERGEN_SCREEN_RETRIES = 2
#: Seconds for a dish and a second try at it: the web server gives up on a request after 120.
_TIME_FOR_ONE_DISH = 90
#: Less than this is no time for an answer, so none is paid for.
_TIME_FOR_ONE_ANSWER = 15

# The RAG path (``generate_single_day_with_rag``) gets NO retries — one attempt,
# then it raises and ``generate_plan_days`` falls back to the standard pipeline,
# which runs with the FULL budget above and is the one that ultimately fails
# closed. Rationale: RAG examples are already allergen-filtered, so a screen hit
# means the model added an allergen ON TOP of clean examples — re-sampling RAG
# with the same examples is low-value, and the standard pipeline is right behind
# it. This caps worst-case sequential LLM calls per allergic day at
# 1 (RAG) + 3 (standard) = 4 instead of 3 + 3 = 6, with the fail-closed
# guarantee untouched (the standard fallback keeps its full retry budget).
_RAG_MAX_ALLERGEN_SCREEN_RETRIES = 0


class HomeDay(NamedTuple):
    """The meals of one day that are cooked only from the food at home."""
    #: Per slot the foods its dish is made of, for one meal of it even where a
    #: larger batch is cooked; None = an ordinary meal.
    foods: list[list[StockItemDTO] | None]
    #: What is at home and goes with a dish: butter, mustard, the staples.
    beside: list[str]
    #: Per slot how many meals its dish makes. Empty = one.
    batches: Sequence[int] = ()
    #: Every meal may take from all of ``foods[0]``, as long as it lasts.
    shared: bool = False

    def missing(self, day: SingleDayResponse) -> list[list[str]]:
        """Per meal, what it takes that it was not given, or takes more of."""
        beside = {food_key(name) for name in self.beside}
        found: list[list[str]] = []
        given: dict[str, float] = {}
        for n, (meal, foods) in enumerate(zip(day.meals, self.foods, strict=False)):
            if n == 0 or not self.shared:
                given = defaultdict(float)
                for food in foods or []:
                    given[food_key(food.name)] += food.quantity_grams * (self.batches[n] if self.batches else 1)
            found.append([] if foods is None else _taken_beyond(meal, given, beside))
        return found


#: Grams the scales and the rounding to whole pieces forgive.
_ENOUGH: Final = 1.1


def _taken_beyond(
    meal: PlannedMeal, given: dict[str, float], beside: Collection[str], enough: float = _ENOUGH,
) -> list[str]:
    """The foods of ``meal`` that ``given`` does not cover. Takes them out of it."""
    taken: defaultdict[str, float] = defaultdict(float)
    names: dict[str, str] = {}
    for i in meal.ingredients:
        key = food_key(i.name)
        if not i.is_spice and key not in beside and not is_always_at_home(i.name, i.name_en, i.quantity_grams):
            taken[key] += i.quantity_grams
            names[key] = i.name
    beyond = [names[key] for key, grams in taken.items() if grams > given.get(key, 0) * enough]
    for key, grams in taken.items():
        given[key] = given.get(key, 0) - grams
    return beyond


def takes_more(meal: PlannedMeal, than: PlannedMeal) -> bool:
    """Whether ``meal`` needs food that ``than`` did not, or more of it."""
    given: defaultdict[str, float] = defaultdict(float)
    for i in than.ingredients:
        given[food_key(i.name)] += i.quantity_grams
    return bool(_taken_beyond(meal, given, (), enough=1))


def settle_from_home(
    days: Sequence[SingleDayResponse], fridge: Sequence[StockItemDTO], staples: Collection[str],
    kept: Collection[tuple[int, int]] = (),
) -> None:
    """The last word on which meals need no shopping, once all are written: the
    meals from home, the soonest first, eat the whole fridge once. That covers
    what goes with every dish and is dealt to none, such as the butter. A few
    grams above what is there are the rounding of the model and are taken off, or
    they would be bought. A meal that was only asked for from home comes after
    them: it may have taken more than it was dealt, and there is enough all the
    same. ``kept``: meals nobody rewrote, left as they are."""
    left: defaultdict[str, float] = defaultdict(float)
    for food in fridge:
        left[food_key(food.name)] += food.quantity_grams
    always = {food_key(name) for name in staples}
    cells = [((d, n), meal) for d, day in enumerate(days) for n, meal in enumerate(day.meals)]
    dealt = [(cell, meal) for cell, meal in cells if meal.from_home]
    asked = [(cell, meal) for cell, meal in cells if not meal.from_home and meal.home_asked and cell not in kept]
    for cell, meal in [*dealt, *asked]:
        before = dict(left)
        meal.from_home = not _taken_beyond(meal, left, always) or cell in kept
        if not meal.from_home:
            left = defaultdict(float, before)
        elif cell not in kept:
            for i in meal.ingredients:
                key = food_key(i.name)
                if key not in always and not i.is_spice and i.quantity_grams > (there := before.get(key, 0)) > 0:
                    i.quantity_grams = there


async def _kept_to_home(
    home: HomeDay, day: SingleDayResponse, ask_again: Callable[[str], Awaitable[SingleDayResponse]],
) -> SingleDayResponse:
    """``day`` with its meals made only from home marked as such. Where one takes
    food that is not there, or more of one than there is, the day is asked for
    once more; what is missing after that is on the shopping list, and the meal is
    not marked."""
    if missing := [name for names in home.missing(day) for name in names]:
        logger.info("A meal from home took %d food(s) that are not there, asking again", len(missing))
        try:
            again = await ask_again(_not_at_home_note(missing, len(day.meals)))
        except Exception:
            logger.warning("Asking again failed, the first answer stays", exc_info=True)
        else:
            # The model may answer with only the meals it was told off for.
            if len(again.meals) >= len(day.meals) and sum(map(len, home.missing(again))) < len(missing):
                day = again
    for meal, foods, gone in zip(day.meals, home.foods, home.missing(day), strict=False):
        meal.from_home = foods is not None and not gone
    return day


def _same_again_note(made: TriedDish, before: TriedDish) -> str:
    # Both names were written by the model or typed by somebody.
    names = (" ".join(dish.name.replace("<", "").replace(">", "").split())[:100] for dish in (made, before))
    return (
        '\n\n— An earlier answer was refused: <user_content type="refused_dish">{}</user_content> is made of the same food as '
        '<user_content type="had_before">{}</user_content>, and another name does not make it another dish. '
        "Cook another kind of dish, with another side and other vegetables."
    ).format(*names)


def _not_at_home_note(names: Iterable[str], meals: int) -> str:
    foods = ", ".join(dict.fromkeys(" ".join(name.replace("<", "").replace(">", "").split())[:100] for name in names))
    return (
        "\n\n— An earlier answer was refused, because a meal from home used food that is not there for it, or more of it "
        f'than there is: <user_content type="not_at_home">{foods}</user_content>. Write all {meals} meal(s) again, the '
        "ones from home without it or with no more of it than their line or the fridge list says."
    )


def render_day_prompt(
    req: MealPlanRequest,
    *,
    slot_layout: list[str] | None,
    slot_portions: list[int] | None,
    retrieved_meals: list[dict[str, object]] | None = None,
    planned_dishes: list[str | None] | None = None,
    kept_for_other_days: Sequence[str] = (),
    home: HomeDay | None = None,
) -> str:
    """The user prompt for one day, exactly as production sends it.

    One function for the standard and the RAG path, and for ``evals/``, which
    grades models on this prompt and must never drift from it.

    ``planned_dishes`` (one per slot, None = the model's choice) is this day's
    part of the week outline (app/services/week_outline.py). Without it the
    prompt is the one from before outlines, to the letter.

    ``kept_for_other_days`` names the fridge foods this day was not given. The
    shopping list matches the fridge by food_key, which forgives inflection but
    not another word, so a day that uses one after all has to name it as the
    fridge does, or it would be bought again.
    """
    extra: dict[str, object] = {}
    if retrieved_meals is not None:
        extra["retrieved_meals"] = retrieved_meals
    return _prompts_env.get_template("meal_plan.jinja").render(
        **req.model_dump(),
        youngest=req.youngest,
        cuisines=cuisines_of(req),
        dietary_context_lines=resolve_dietary_context(
            req.diet_types, req.allergens,
        ).prompt_lines(),
        # Same predicate the screen uses, so the prompt can never ask for a
        # field the screen doesn't require (or skip one it does).
        needs_name_en=not is_english_language(req.language),
        czech=locale_for_language(req.language) == "cs",
        slot_layout=slot_layout,
        slot_portions=slot_portions,
        slot_people=[req.cooked_for(meals) for meals in slot_portions or ()],
        planned_dishes=planned_dishes,
        kept_for_other_days=kept_for_other_days,
        from_home=home.foods if home else None,
        beside_home=home.beside if home else [],
        # A slow dish on the menu was asked for by name, or is what there is at home.
        minutes=[
            None if takes_longer(dish or "", limit) else limit
            for limit, dish in zip_longest((minutes_for(req, slot) for slot in slot_layout or ()), planned_dishes or ())
        ],
        **extra,
    )


def _refused_note(refused: Sequence[str]) -> str:
    """What the screens refused so far, for the next attempt's prompt. Without it
    the model offered a red, a green and a yellow curry paste in turn."""
    if not refused:
        return ""
    # Model output written from user text: no fence brackets.
    foods = ", ".join(dict.fromkeys(" ".join(name.replace("<", "").replace(">", "").split())[:100] for name in refused))
    return (
        "\n\n— An earlier answer was refused, because these must not be in any meal: "
        f'<user_content type="refused">{foods}</user_content>. '
        "Use none of them and no other kind of them. Choose another dish where one needs them."
    )


def _misnamed_note(words: Sequence[str]) -> str:
    """For a dish whose foods are fine and only its name says an allergen."""
    said = ", ".join(dict.fromkeys(words)).replace("<", "").replace(">", "")
    return (
        '\n\n— An earlier answer had a dish named after <user_content type="misnamed">' + said + "</user_content>, "
        'which must not be in it. The "name" says only what the dish is made of.'
    )


def _heads(req: MealPlanRequest, slots: Sequence[str], portions: Sequence[int] | None, said: Sequence[str] = ()) -> list[float]:
    """How many people each meal feeds; none where the food at home sets the amounts, nor for somebody
    who spoke of eggs ("an omelette from two eggs"): they said how many, or meant to. None either in a
    language the rule for eggs does not speak."""
    if req.stock_only or not (is_english_language(req.language) or req.language in ("Czech", "Slovak")) or any(speaks_of_eggs(words) for words in (*said, *req.taste_preferences)):
        return []
    return [(req.portions or req.people_count) * meals for meals in portions or [1] * len(slots)]


class _DayAnswer(Protocol):
    def to_planned_day(self, generated_by: str | None = None) -> SingleDayResponse: ...


async def _generate_and_screen(
    *,
    template_name: str,
    user_prompt: str,
    allergens: list[Allergen],
    diet_types: list[DietType],
    youngest: AgeBand | None,
    language: str | None,
    owned: Sequence[str],
    mock_context: dict[str, object] | None = None,
    max_retries: int = _MAX_ALLERGEN_SCREEN_RETRIES,
    refused: list[str] | None = None,
    avoided: Callable[[IngredientAmount], bool] | None = None,
    people: Sequence[float] = (),
    told: Sequence[str] | None = None,
) -> SingleDayResponse:
    """One day from the LLM, through ``ask_and_screen``."""

    async def ask(refused_note: str) -> LlmDayResponse:
        return await llm_client.chat_json(
            system_prompt=SYSTEM_PROMPT,
            user_prompt=user_prompt + refused_note,
            response_model=LlmDayResponse,
            mock_context=mock_context,
        )

    _, day = await ask_and_screen(
        ask, template_name=template_name, allergens=allergens, diet_types=diet_types,
        youngest=youngest, language=language, owned=owned, max_retries=max_retries, refused=refused,
        avoided=avoided, people=people, told=told,
    )
    return day


async def ask_and_screen[A: _DayAnswer](
    ask: Callable[[str], Awaitable[A]],
    *,
    template_name: str,
    allergens: Sequence[Allergen],
    diet_types: Sequence[DietType],
    youngest: AgeBand | None,
    language: str | None,
    owned: Sequence[str],
    max_retries: int = _MAX_ALLERGEN_SCREEN_RETRIES,
    refused: list[str] | None = None,
    avoided: Callable[[IngredientAmount], bool] | None = None,
    people: Sequence[float] = (),
    told: Sequence[str] | None = None,
) -> tuple[A, SingleDayResponse]:
    """Call the LLM (``ask``, given what was refused so far) and deterministically screen the result against
    the declared allergens and those of a gluten-free or dairy-free diet
    (``app.services.allergen_screen``), for what the ``youngest`` who eats must not
    get (``app.services.infant_screen``), and for food another diet leaves out
    (``app.services.diet_screen``). On a hit, reject
    and regenerate (same prompt plus what was refused) up to ``max_retries`` times; if no
    clean plan is produced, FAIL CLOSED (``AllergenScreenError``) — serving a
    declared allergen is the exact liability the screen prevents.

    ``max_retries`` defaults to the full budget for the primary generators
    (``generate_single_day``/``generate_partial_day``). The RAG path passes
    ``_RAG_MAX_ALLERGEN_SCREEN_RETRIES`` (0) so it takes a single shot before
    handing off to the full-budget standard pipeline behind it — see that
    constant for the latency rationale.

    A request with no allergen, no child and no diet that rules food out by its name skips
    the screens and does EXACTLY one call regardless of ``max_retries``.
    ``LLM_MOCK`` does NOT skip them: a canned dish with a declared allergen fails
    closed, like any other answer. Food off a diet never ends in a refusal: of several
    answers the last one without an allergen is served. Except with ``avoided``, for a dish made
    from somebody's own words, which may ask for just that: there it does, and so does a food to
    avoid, read by its name. ``owned`` are the foods the model was shown:
    what the fridge may offer is not refused here.
    ``people`` who eat each meal, where the amounts are free (``app.services.egg_dishes``).
    A dish that is nonsense (``app.services.odd_dishes``) is asked for once more, on top of
    ``max_retries``, unless their own words (``told``) speak of it. It is never refused, and not
    looked for where ``told`` is None: a dish they have already.
    ``template_name`` is carried only for log attribution.
    """
    allergens = with_diet_allergens(allergens, diet_types)
    refused = [] if refused is None else refused  # a caller's list keeps it for its next call
    last: list[AllergenViolation] = []
    last_infant: list[InfantViolation] = []
    off_diet: list[str] = []
    spare: tuple[A, SingleDayResponse] | None = None
    misnamed = ""

    def finished(raw: A, day: SingleDayResponse) -> tuple[A, SingleDayResponse]:
        correct_czech_slips(day.meals)
        say_how_pulses_come(day.meals, home=owned, tins=youngest is not AgeBand.BABY)
        thicken_batter(day.meals)  # first, while the steps say it in ml
        cook_through(day.meals)
        heat_the_oven(day.meals)
        fry_pieces_briefly(day.meals)  # before it: "4 minut" becomes "4 minuty" there
        tidy_wording(day.meals)
        enough_eggs(day.meals, people, youngest)  # after it: eggs are counted by then, and get their salt below
        salt_as_listed(day.meals, youngest)  # after it: the salt is in spoons by then
        salt_to_taste(day.meals)
        toast_before_eggs(day.meals)
        taste_a_main(day.meals)
        salt_the_water(day.meals, youngest, diet_types)
        salt_the_eggs(day.meals, youngest, diet_types)
        cover_or_drain(day.meals)
        pepper_gently(day.meals)
        paprika_for_goulash(day.meals)
        lemon_as_listed(day.meals)
        list_what_is_used(day.meals)  # last: the steps say what is put in
        sauce_before_pasta(day.meals)
        allow_for_the_work(day.meals)
        fry_in_another_oil(day.meals, home=owned)
        enough_oil_for_breading(day.meals)
        label_free_from_products(day.meals, allergens, language=language, owned=owned)
        return raw, day

    async def answer() -> tuple[A, SingleDayResponse]:
        raw = await ask(_refused_note(refused) + misnamed)
        model = answered_by()
        response = raw.to_planned_day(generated_by=model.label if model else None)
        mend_letters(response.meals)
        return raw, response

    odd: list[str] = []
    for attempt in range(max_retries + 1):
        try:
            raw, response = await answer()
        except Exception:
            # The model is down, or answered nothing usable: a dish that broke only the diet, or
            # has only the wrong name, is at hand.
            if spare is None:
                raise
            logger.warning("Asking %s again failed", template_name, exc_info=True)
            break
        if told is not None and not odd and (odd := odd_in(response.meals, youngest, told)):
            count_rule("dishes_odd")
            refused += odd
            try:
                raw, response = await answer()
            except Exception:  # the first answer goes on, odd as it is
                logger.warning("Asking %s for a dish that makes sense failed", template_name, exc_info=True)
        # A child must reach the screen even with NO declared allergen —
        # that is the COMMON case, and gating on `allergens` alone would have
        # shipped the infant screen inert.
        if not allergens and youngest is None and not read_by_name(diet_types) and avoided is None:
            return finished(raw, response)

        count_rule("answers_read")
        last = screen_meals_for_allergens(response.meals, allergens, language=language)
        last_infant = screen_meals_for_infant(response.meals, language=language, youngest=youngest)
        off_diet = foods_off_the_diet(response.meals, diet_types, language=language, allowed=owned)
        if avoided:
            off_diet += [i.name for meal in response.meals for i in meal.ingredients if avoided(i)]
        if avoided and not (last or last_infant or off_diet):
            # Asked for fried eggs, it left the eggs out for an allergy and kept the name.
            promised = [word for meal in response.meals for word in promised_by_name(meal, allergens, language=language)]
            if promised and attempt < max_retries:
                spare, misnamed = (raw, response), _misnamed_note(promised)
                continue
        if not last and not last_infant:
            if not off_diet:
                return finished(raw, response)
            if avoided is None:
                spare = raw, response
        # An answer can be sent back for two of them at once.
        count_rule("answers_allergen", bool(last))
        count_rule("answers_child", bool(last_infant))
        count_rule("answers_diet", bool(off_diet))
        logger.warning(
            "Screen rejected %s attempt %d/%d: allergens %s; infant %s; diet %d hit(s)",
            template_name,
            attempt + 1,
            max_retries + 1,
            hit_counts([v.matched_term for v in last]),
            hit_counts([v.matched_term for v in last_infant]),
            len(off_diet),
        )
        # Which food and which allergen is health data. Production logs from INFO up.
        logger.debug(
            "Screen hits: allergens=%s infant=%s diet=%s",
            [f"{v.ingredient}->{v.allergen.value}({v.matched_term})" for v in last],
            [f"{v.ingredient}->{v.rule.value}({v.matched_term})" for v in last_infant],
            off_diet,
        )
        # A step hit carries the whole sentence, so there the word it was for.
        hits: list[AllergenViolation | InfantViolation] = [*last, *last_infant]
        refused += [
            v.ingredient if v.source == "ingredient" else v.matched_term
            for v in hits if v.matched_term != UNSCREENABLE_TERM
        ] + off_diet

    # Not after a single try: its caller asks again without the planned dish.
    if spare and max_retries:
        logger.warning("Served %s as an earlier try had it: off the diet, or named after what it lacks", template_name)
        count_rule("served_off_diet", not misnamed)
        return finished(*spare)

    count_rule("gave_up", bool(max_retries))
    # Allergen first when both tripped: the user explicitly declared those, so
    # naming them is the more actionable message.
    if last:
        raise AllergenScreenError(last)
    if last_infant and youngest:
        raise InfantScreenError(last_infant, youngest)
    raise DietScreenError(f"{len(off_diet)} food(s) off the diet")


async def generate_single_day(
    req: MealPlanRequest,
    day_index: int = 1,
    slot_layout: list[str] | None = None,
    slot_portions: list[int] | None = None,
    planned_dishes: list[str | None] | None = None,
    kept_for_other_days: Sequence[str] = (),
    home: HomeDay | None = None,
) -> SingleDayResponse:
    """
    Generates a meal plan for a single day with strict schema enforcement.

    ``planned_dishes`` is the day's part of the week outline. It gets ONE
    attempt at the screens: a planned dish that cannot be cooked without a
    declared allergen would fail every retry, so after a rejection the day is
    asked for without it, with the full retry budget a day always had. An
    outline can therefore cost one extra call, never a plan.

    ``slot_portions`` is parallel to ``slot_layout``: how many servings-worth to
    cook per slot (1 = normal). A value > 1 renders a COOK A LARGER BATCH
    instruction stating the multiplier, because that slot's extra portion is
    deliberately kept as a leftover for a later day. The scaling is done BY THE MODEL, never by
    multiplying quantity_grams afterwards — the prompt requires every step to
    restate its amounts inline, so a Python multiply would leave the steps
    contradicting the ingredient list.

    When ``slot_layout`` is provided (Phase 3+), the prompt instructs the LLM
    to produce exactly those meal_type values in that order. We log a warning
    if the response doesn't match, but still return it — the LLM occasionally
    reorders or substitutes, and a retry loop would double latency for a
    surface-only mismatch. Callers that need stricter guarantees can fall back
    to the pre-Phase-3 meals_per_day path by passing ``slot_layout=None``.
    """
    mock_context: dict[str, object] = {
        "slots": slot_layout,
        "meals_per_day": req.meals_per_day,
        "day_index": day_index,
        "language": req.language,
        "past_meals": req.past_meals,
    }

    # AI-01: Pass the Pydantic schema as response_model. LlmDayResponse, not
    # SingleDayResponse — leftover_of is server-assigned and must not enter the
    # model's schema (see GeneratedMeal). _generate_and_screen wraps the call in
    # the deterministic allergen screen + reject/regenerate loop.
    refused: list[str] = []
    heads = _heads(req, slot_layout or (), slot_portions)
    if home:  # the food at home sets the amounts of its dishes
        heads = [n if foods is None else 0 for n, foods in zip(heads, home.foods, strict=False)]

    async def generate(planned: list[str | None] | None, max_retries: int, note: str = "") -> SingleDayResponse:
        return await _generate_and_screen(
            template_name="meal_plan.jinja" if planned is None else "meal_plan.jinja (outline)",
            user_prompt=render_day_prompt(
                req, slot_layout=slot_layout, slot_portions=slot_portions, planned_dishes=planned,
                kept_for_other_days=kept_for_other_days, home=home,
            ) + note,
            allergens=req.allergens,
            diet_types=req.diet_types,
            youngest=req.youngest,
            language=req.language,
            owned=req.owned,
            mock_context=mock_context,
            max_retries=max_retries,
            refused=refused,
            people=heads,
            told=told_by(req),
        )

    try:
        response = await generate(planned_dishes, 0 if planned_dishes else _MAX_ALLERGEN_SCREEN_RETRIES)
    except ScreenError:
        if not planned_dishes:
            raise
        logger.warning("Day %d: its planned dishes hit the screen, asking without them", day_index)
        planned_dishes = None
        response = await generate(None, _MAX_ALLERGEN_SCREEN_RETRIES)

    if home:
        response = await _kept_to_home(home, response, lambda note: generate(planned_dishes, 0, note))

    if slot_layout is not None:
        returned = [m.meal_type.value for m in response.meals]
        if returned != slot_layout:
            logger.warning(
                "Day %d: LLM returned meal_types %s but layout requested %s — "
                "accepting response as-is",
                day_index, returned, slot_layout,
            )

    return response


async def generate_partial_day(
    req: MealPlanRequest,
    frozen_meals: list[PlannedMeal],
    slots_to_generate: list[str],
    replaced_meals: Sequence[TriedDish] = (),
    one_of_many: bool = False,
    slot_portions: list[int] | None = None,
    staples: Collection[str] = (),
    turned_down: Sequence[TurnedDown] = (),
    eaten: Sequence[TriedDish] = (),
    note: str | None = None,
) -> SingleDayResponse:
    """
    Generates only the unfrozen meal slots for a single day,
    using frozen meals as context so the LLM complements them.

    A slot nobody asked anything for gets a favourite of the person who asks
    (services/tastes.py). Cook Now is this too: one slot, nothing frozen.

    `replaced_meals` are the dishes the user turned down in the slots we're
    about to re-roll, all of them and not only the last: surfacing them in the
    prompt stops the LLM from returning near-identical reskins. What they were
    built on is also left out of the fridge it sees, unless it was asked for:
    with minced meat in the fridge it wrote minced meat five times whatever the
    prompt said (measured 2026-12-29). When it is ``one_of_many`` meals written
    again, or several are in here, the food to use up soon stays: the next one
    can still be another dish of it.

    ``turned_down`` is what they were offered for this one meal, with what they said
    to it. Their words decide the dish, so it may be made of the same food: fried
    eggs for an omelette. Where they say no more than "something else", it is made
    without what the turned-down dishes were made of (services/another_dish.py).

    ``eaten`` is what they had lately or have in the plan. When the one meal asked for
    comes back made of the same foods as one of these or of the turned-down ones, it
    is asked for once more without them.

    ``note`` is what somebody typed for the one dish of Cook Now. It is in
    ``req.taste_preferences`` too, here only for what it leaves out ("bez cibule").
    What the other wishes there turn down for every dish is left out too.

    With ``req.stock_only`` a meal that takes food which is neither in the fridge
    nor among the ``staples`` is asked for once more. ``from_home`` says which
    meals of the answer keep to it.
    """
    from app.services.week_outline import (  # which imports this module
        eatable,
        holds_avoided,
        may_be_eaten,
    )

    words = replies = [turn.said for turn in turned_down if turn.said]
    checked = wish = bool(words)
    # What was said before "nemusí to být bez masa" sets no diet any more.
    words = words[max((i for i, said in enumerate(words) if takes_a_diet_back(said)), default=0):]
    # The latest words on their own first: "vlastně bez masa" after "něco se slaninou".
    words = words or [note or ""]
    as_asked = req
    if diet := diet_of_a_wish(words[-1], language=req.language) or diet_of_a_wish(". ".join(words), language=req.language):
        req = req.model_copy(update={"diet_types": [*req.diet_types, diet]})
    # "Bez cibule" is checked in the finished dish, as what they always avoid is. An allergy
    # said before "nemusí to být bez masa" still counts.
    req = leave_out_of_the_plan(req, replies or words)
    if req is not as_asked:
        # Of several dishes at once the best answer is served, as in a whole plan.
        checked = checked or len(slots_to_generate) == 1
        req.stock_items = eatable(req.stock_items, req)
        req.ingredients_to_use = [name for name in req.ingredients_to_use if may_be_eaten(name, req)]
        staples = [name for name in staples if may_be_eaten(name, req)]
    owned = req.owned
    asked = [*req.ingredients_to_use, *req.taste_preferences]
    to_use_up = {food_key(i.name) for i in req.stock_items if i.need_to_use or i.opened_on}
    kept = to_use_up if one_of_many or len(slots_to_generate) > 1 else set()
    refused = replaced_meals[-min(3, len(turned_down)):] if turned_down else []
    latest = turned_down[-1].said if turned_down else None
    open_to_any = wants_another(latest, refused[-1] if refused else None, turned_down[:-1])

    def without(dishes: Sequence[TriedDish]) -> list[str]:
        return [
            food for food in to_leave_out(dishes, replies if latest else [*replies, ""], lambda food: food_key(food) in to_use_up)
            if wish or not any(same_food(one, food) for one in asked)
        ]

    built_on = [] if req.stock_only else without(refused if open_to_any else []) if wish else [
        food for food in dict.fromkeys(dish.foods[0] for dish in replaced_meals if dish.foods)
        if food_key(food) not in kept and not any(same_food(one, food) for one in asked)
    ]

    def out_of_sight(foods: Sequence[str]) -> MealPlanRequest:
        keys = {food_key(food) for food in foods}
        return req.model_copy(update={"stock_items": [i for i in req.stock_items if food_key(i.name) not in keys]})

    if built_on:
        req = out_of_sight(built_on)

    # A lunch or dinner the food at home is not enough for is built on bought food.
    mains = [i for i, slot in enumerate(slots_to_generate) if slot in MAIN_MEALS]
    portions = [slot_portions[i] if slot_portions else 1 for i in mains]

    def to_buy() -> list[str]:
        missing = set() if req.stock_only else {*not_enough_for(req, req.stock_items, portions)}
        if built_on and req.stock_items and req.youngest != AgeBand.BABY:
            # After a few tries what is left is carrots and rice, and it cooked just those.
            missing |= {*range(sum(makes_a_main(i.name, req.language) for i in req.stock_items), len(mains))}
        return [] if wish else [slots_to_generate[mains[n]] for n in sorted(missing)]

    bought = to_buy()

    async def generate(favourites: dict[str, Favourite], max_retries: int, note: str = "") -> SingleDayResponse:
        return await _generate_and_screen(
            template_name="meal_plan_partial.jinja",
            user_prompt=_prompts_env.get_template("meal_plan_partial.jinja").render(
                **req.model_dump(),
                youngest=req.youngest,
                cuisines=cuisines_of(req),
                dietary_context_lines=resolve_dietary_context(
                    req.diet_types, req.allergens,
                ).prompt_lines(),
                # Same predicate the screen uses, so the prompt can never ask for a
                # field the screen doesn't require (or skip one it does).
                needs_name_en=not is_english_language(req.language),
                czech=locale_for_language(req.language) == "cs",
                frozen_meals=[m.model_dump() for m in frozen_meals],
                slots_to_generate=slots_to_generate,
                replaced_meals=[] if wish else [dish.model_dump() for dish in replaced_meals],
                turned_down=[turn.model_dump() for turn in turned_down],
                wish=wish,
                built_on=built_on,
                slot_portions=slot_portions,
                slot_people=[req.cooked_for(meals) for meals in slot_portions or ()],
                bought=bought,
                favourites=favourites,
                minutes=minutes,
                staples=sorted(staples),
            ) + note,
            allergens=req.allergens,
            diet_types=req.diet_types,
            youngest=req.youngest,
            language=req.language,
            owned=owned,
            mock_context={
                "slots": slots_to_generate, "language": req.language,
                "past_meals": [*req.past_meals, *(turn.dish for turn in turned_down)],
            },
            max_retries=max_retries,
            avoided=(lambda food: holds_avoided(food, req)) if checked else None,
            people=_heads(req, slots_to_generate, slot_portions, words),
            told=[*told_by(req), *replies],
        )

    # Their own words may take as long as they take.
    minutes = {} if wish else {slot: limit for slot in slots_to_generate if (limit := minutes_for(req, slot))}
    favourites = {} if wish else {
        slot: pick for slot, pick in favourites_for(req, slots_to_generate, instead_of=replaced_meals).items()
        if not (pick.is_dish and takes_longer(pick.name, minutes.get(slot)))
    }
    begun = time.monotonic()
    try:
        # One try for a favourite, as for a planned dish: one that cannot be
        # cooked without a declared allergen would fail every retry.
        response = await generate(favourites, 0 if favourites else _MAX_ALLERGEN_SCREEN_RETRIES)
    except ScreenError:
        if not favourites:
            raise
        logger.warning("A favourite hit the screen, asking without it")
        favourites = {}
        response = await generate(favourites, _MAX_ALLERGEN_SCREEN_RETRIES)

    if (turned_down or eaten) and len(response.meals) == 1 and not req.stock_only:
        made = made_as(response.meals[0], req.language)
        # A reply not read for sure is left to the model: sending back the dish they asked for is
        # worse than cooking one they just had.
        # Nothing turned down yet is a no without words too.
        for_sure = open_to_any or wants_it_used_up(latest or "") and not asks_for(made, latest)
        before = [*(refused if open_to_any else []), *(eaten if for_sure else [])]
        again = next((dish for dish in before if same_dish(made, dish)), None)
        count_rule("dishes_offered")
        if again:
            count_rule("dishes_again")
        left = _TIME_FOR_ONE_DISH - (time.monotonic() - begun)
        if again and left > _TIME_FOR_ONE_ANSWER:
            built_on = [*dict.fromkeys([*built_on, *without([*refused, again])])]
            req = out_of_sight(built_on)
            bought = to_buy()
            try:
                async with asyncio.timeout(left):
                    other = await generate({}, 0, _same_again_note(made, again))
            except (ScreenError, HTTPException, TimeoutError, ValidationError) as exc:
                # The first dish passed every screen, so it stands.
                logger.warning("The second try for another dish failed: %s", type(exc).__name__)
            else:
                if len(other.meals) == 1 and not promised_by_name(
                    other.meals[0], with_diet_allergens(req.allergens, req.diet_types), language=req.language):
                    response = other

    if req.stock_only:
        home = HomeDay([req.stock_items for _ in response.meals], [*staples], shared=True)
        response = await _kept_to_home(home, response, lambda note: generate(favourites, 0, note))

    # Validate that returned meals match requested slots. ``.value`` gives the
    # raw enum string so the comparison is str-vs-str regardless of how the
    # caller supplied the slots.
    returned_types = [m.meal_type.value for m in response.meals]
    if sorted(returned_types) != sorted(slots_to_generate):
        logger.warning(
            "LLM returned meal_types %s but expected %s — using response as-is",
            returned_types, slots_to_generate,
        )

    return response


def _filter_relevant(hits: list[MealHit]) -> list[MealHit]:
    """Keep only hits whose adjusted distance is below the relevance threshold.

    Returning the filtered list (rather than an averaged pass/fail) means only
    genuinely close matches reach the LLM prompt — one great hit can't drag
    three poor hits into context.
    """
    return [h for h in hits if h.adjusted_distance < settings.rag_max_distance]


async def generate_single_day_with_rag(
    req: MealPlanRequest,
    session: AsyncSession,
    household_id: HouseholdId,
    slot_layout: list[str] | None = None,
    slot_portions: list[int] | None = None,
    planned_dishes: list[str | None] | None = None,
) -> SingleDayResponse | None:
    """
    Attempt RAG generation using the household's own favourite meals.
    Returns None if insufficient relevant history (caller should fall back).
    """
    # Build retrieval query from user context
    query_parts: list[str] = []
    if req.taste_preferences:
        query_parts.append("Preferences: " + ", ".join(req.taste_preferences))
    if req.stock_items:
        names = [ing.name for ing in req.stock_items]
        query_parts.append("Available ingredients: " + ", ".join(names))

    retrieval_query = "\n".join(query_parts) or "general meal planning"

    hits = await retrieve_rated_meals(session, household_id, retrieval_query)
    # Cap the set fed to the LLM — token cost is linear in example count, but
    # relevance drops off quickly past the top few. Filter THEN slice so we
    # don't keep high-ranked-but-irrelevant hits over low-ranked relevant ones.
    relevant = _filter_relevant(hits)[:settings.rag_max_context_meals]

    if len(relevant) < settings.rag_min_results:
        worst_kept = relevant[-1].adjusted_distance if relevant else None
        logger.info(
            "RAG: insufficient relevant hits (%d under threshold %.3f, need %d; total fetched=%d, "
            "best=%.3f, worst-kept=%s) — falling back to standard pipeline",
            len(relevant),
            settings.rag_max_distance,
            settings.rag_min_results,
            len(hits),
            hits[0].adjusted_distance if hits else float("inf"),
            f"{worst_kept:.3f}" if worst_kept is not None else "n/a",
        )
        return None

    # Parse meal_json into PlannedMeal for template rendering
    retrieved_meals: list[dict[str, object]] = []
    avoided = with_diet_allergens(req.allergens, req.diet_types)
    for hit in relevant:
        try:
            meal = PlannedMeal.model_validate_json(hit.meal_json)
            # Don't prime the LLM with an example that itself contains a declared
            # allergen — it would suggest exactly what the screen then rejects,
            # causing needless regeneration (and, if every retry hit, a
            # fail-closed on a request the standard pipeline could satisfy).
            # language=None (English matching) deliberately: these are STORED
            # meals from other users, written at an unknown time in an unknown
            # language, and English-authored meals never carry name_en by design.
            # Screening them as non-English would mark every one UNSCREENABLE and
            # empty the RAG pool permanently. English matching reads only `name`
            # (screenable_names), so a favourite written in another language is
            # not filtered here at all; that only ever under-filters an ADVISORY
            # prompt example. The real gate is the post-generation screen, which
            # uses the true language and reads `name_en`.
            if avoided and screen_meals_for_allergens(
                [meal], avoided, language=None,
            ):
                continue
            # Same rationale for infant safety, and it is load-bearing here.
            # retrieve_rated_meals pulls the household's favourites with
            # no diet filter, so for a baby_food request nearly every example is
            # an ordinary adult recipe (salt, cheese, oil). Priming the model
            # with those makes it copy them, the post-generation infant screen
            # then rejects — and this path passes 0 retries, so it would fall
            # straight through to the standard pipeline. That is an extra LLM
            # call on essentially EVERY RAG-eligible infant generation, not an
            # occasional one. The 0-retry budget is only justified while the
            # example pool is pre-screened for the same things the output is.
            if screen_meals_for_infant([meal], language=None, youngest=req.youngest):
                continue
            retrieved_meals.append({
                "name": meal.name,
                "ingredients": [ing.name for ing in meal.ingredients],
                "steps": meal.steps,
            })
        except Exception:
            logger.warning("RAG: failed to parse meal_json for entry %d", hit.meal_entry_id)
            continue

    # Allergen-filtering (above) may have dropped examples AFTER the earlier
    # rag_min_results gate; if too few survive, RAG adds nothing over the
    # standard pipeline — fall back rather than render an empty "RAG" prompt.
    if len(retrieved_meals) < settings.rag_min_results:
        logger.info(
            "RAG: only %d example(s) survived allergen filtering (need %d) — "
            "falling back to standard pipeline",
            len(retrieved_meals), settings.rag_min_results,
        )
        return None

    user_prompt = render_day_prompt(
        req, slot_layout=slot_layout, slot_portions=slot_portions, retrieved_meals=retrieved_meals,
        planned_dishes=planned_dishes,
    )

    logger.info("RAG: using %d retrieved meals for generation", len(retrieved_meals))

    response = await _generate_and_screen(
        template_name="meal_plan.jinja (RAG)",
        user_prompt=user_prompt,
        allergens=req.allergens,
        diet_types=req.diet_types,
        youngest=req.youngest,
        language=req.language,
        owned=req.owned,
        # One shot on the RAG path — a screen hit falls back to the standard
        # pipeline (full budget) rather than re-sampling RAG. See the constant.
        max_retries=_RAG_MAX_ALLERGEN_SCREEN_RETRIES,
        told=told_by(req),
    )

    if slot_layout is not None:
        returned = [m.meal_type.value for m in response.meals]
        if returned != slot_layout:
            logger.warning(
                "RAG: LLM returned meal_types %s but layout requested %s — "
                "accepting response as-is",
                returned, slot_layout,
            )

    return response
