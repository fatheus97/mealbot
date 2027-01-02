"""The week outline: one short call before the days of a plan are written.

Each day of a plan is its own LLM call, so no day can keep a promise about the
week: with "ingredients to use" = cod and the wish "fish once a week", every day
got the full list and cod was cooked on all seven. This call sees the whole week
and decides only what is eaten when: a working title per slot and which of the
wanted and fridge foods it takes. Each day's call is then told its own part.

The outline is a help, never a gate. Code checks it (``settle_outline``) and
repairs it rather than asking again, and any failure means the plan is made
without one, each day on its own (``draft_week`` returns None). The allergen and
infant screens on the finished recipes stay the guard; the check here only keeps
a title that names an excluded food from being suggested to a day.
"""

import asyncio
import html
import logging
import math
import re
from collections import Counter
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from functools import lru_cache
from typing import Final, NamedTuple

from app.core import diet_foods
from app.core.ages import AgeBand
from app.core.diet_foods import (
    STARCH_FREE,
    allergens_of,
    holds_pork,
    is_not_for_the_age,
    is_off_the_diet,
    with_diet_allergens,
)
from app.core.dietary import Allergen
from app.core.dietary_reference import resolve_dietary_context
from app.core.food_words import foods_named, is_food, said_at, words_of
from app.core.meal_types import MAIN_MEALS, MealType
from app.llm.client import llm_client
from app.models.plan_models import (
    NOT_FOR_THE_CHILD,
    AllergenWarning,
    CookbookItem,
    IngredientAmount,
    LlmWeekOutline,
    MealPlanRequest,
    PlannedMeal,
    StockItemDTO,
)
from app.services import infant_screen
from app.services.allergen_screen import UNSCREENABLE_TERM, screen_meals_for_allergens
from app.services.fridge_service import must_be_eaten
from app.services.infant_screen import screen_meals_for_infant
from app.services.left_out import groups_of, names_of
from app.services.meal_planner import SYSTEM_PROMPT, HomeDay, _prompts_env
from app.services.odd_dishes import odd_foods, told_by
from app.services.rule_counts import count_rule
from app.services.stock_meals import (
    english_name,
    helping_grams,
    is_milk,
    is_starch,
    is_vegetable,
    main_dishes,
    meals_at_home,
    not_enough_for,
    portion_grams,
)
from app.services.tastes import (
    deal_cuisines,
    eats_as_in_a_restaurant,
    is_cuisine,
    minutes_for,
    takes_longer,
)

logger = logging.getLogger(__name__)

#: The person waits for this call on top of the days, so it gets a fraction of
#: the chain's own 150 s budget: enough for the primary (about 3 s) to fail and
#: the first fallback to answer (about 11 s, backend/evals).
_OUTLINE_SECONDS: Final = 20.0
#: How many days one wanted food may take, unless the fridge holds more of it
#: than that (then one day per _PORTION_GRAMS a head) or a wish names it.
_MAX_DAYS_PER_FOOD: Final = 2
_PORTION_GRAMS: Final = 150
_BREAKFASTS: Final = frozenset({
    MealType.BREAKFAST, MealType.SWEET_BREAKFAST, MealType.SAVORY_BREAKFAST, MealType.BRUNCH,
})
#: Dishes asked for on top of the slots. The model puts a wanted food on five
#: days although it is told two, and the titles dropped for that left slots open
#: for the days to fill. Days written at the same time do not see each other, so
#: two of them filled theirs with the same dish (2 of 17 test weeks).
_SPARE_MEALS: Final = 4
_SPARE_BREAKFASTS: Final = 2
#: A title goes into the next prompt. Real ones are under 80 characters.
_MAX_TITLE: Final = 120


@dataclass(frozen=True)
class Slot:
    """One meal to plan. ``day`` and ``index`` are 0-based, ``number`` is how the
    prompt and the answer call it. ``meal_type`` is None where the day's call
    picks the kinds of its meals; no plan is made that way since DAY_OF."""
    number: int
    day: int
    index: int
    meal_type: str | None
    #: The meal that is the second half of this dish ("day 2, lunch"), if any.
    again: str | None = None


@dataclass
class OutlineDay:
    """What one day was given."""
    #: A working title per slot, None where the day's call chooses: a slot that
    #: becomes a leftover, or one whose title was dropped by the check.
    dishes: list[str | None]
    #: The wanted and fridge foods this day takes, as ``_key`` spells them.
    foods: set[str] = field(default_factory=set)
    #: The same per slot, for the slots that have a title.
    uses: dict[int, set[str]] = field(default_factory=dict)


class DayBrief(NamedTuple):
    """What one day's call is told."""
    req: MealPlanRequest
    dishes: list[str | None] | None = None
    #: Fridge foods dealt to other days, only when days are written at once.
    kept: Sequence[str] = ()
    #: The meals of the day made only from the food at home (deal_home).
    home: HomeDay | None = None


def _key(name: str) -> str:
    return " ".join(name.split()).casefold()


def _clean_title(title: str) -> str:
    """One line without the prompt fence's brackets: the title is model output
    written from user text, and it goes into the day's prompt. Now and then the
    model writes codes for letters ("pol&#233;vka"), which no word list reads."""
    return " ".join(html.unescape(title).replace("<", "").replace(">", "").split())[:_MAX_TITLE]


def _names_excluded_food(title: str, main_en: str, protein_en: str, req: MealPlanRequest) -> bool:
    """Whether the dish names an ingredient to avoid, or the screens a finished
    recipe goes through would reject a food of that name. Those read English, so
    a title in another language counts through ``main_en``; without it the
    screen calls it unscreenable, and the title is dropped too."""
    if any(is_avoided(said, req, dish_name=True) for said in (title, main_en, protein_en) if said):
        return True
    probe = PlannedMeal(
        name=title, meal_type=MealType.MAIN_COURSE, steps=[],
        ingredients=[
            IngredientAmount(name=title[:100], quantity_grams=1, name_en=main_en[:100]),
            # On its own: "gluten-free bread" in main_en clears the title's bread,
            # and "eggs" beside it must not bring it back.
            *([IngredientAmount(name=protein, quantity_grams=1, name_en=protein)]
              if (protein := protein_en.strip()[:100]) else []),
        ],
    )
    allergens = with_diet_allergens(req.allergens, req.diet_types)
    return bool(
        (allergens and screen_meals_for_allergens([probe], allergens, language=req.language, dish_name=True))
        or screen_meals_for_infant([probe], language=req.language, youngest=req.youngest)
    )


def _named(food: str, english: str) -> PlannedMeal:
    """A dish of one food, for the screens."""
    return PlannedMeal(name=food, meal_type=MealType.MAIN_COURSE, steps=[], ingredients=[
        IngredientAmount(name=food, quantity_grams=1, name_en=english[:100]),
    ])


#: Said of any food; only for a nut does "ground" change what the screen answers.
_GROUND = re.compile(r"\b(?:(?:na|u|po)?mlet|drcen|mouk|ground|flour)\w*", re.IGNORECASE)


@lru_cache(maxsize=4096)
def _is_dairy(food: str) -> bool:
    return bool(screen_meals_for_allergens([_named(food, food)], [Allergen.MILK], language="Czech", dish_name=True))


def is_avoided(food: str, req: MealPlanRequest, *, dish_name: bool = False) -> bool:
    """Whether ``food`` is one of the foods to avoid, or made of one. ``dish_name``: it is
    the name of a dish, as in ``screen_meals_for_allergens``."""
    return any(
        # Who avoids milk keeps coconut milk for it.
        any(_is_dairy(food) or not (_is_dairy(avoided) or _is_dairy(name)) for name in _named_in(food, avoided))
        or _PORK.fullmatch(avoided.strip()) and holds_pork(food)
        for avoided in req.avoid_ingredients
    ) or bool(
        (hidden := _hidden_in(req)) and screen_meals_for_allergens([_named(food, food)], hidden, language="Czech", dish_name=dish_name)
    )


_PORK: Final = re.compile(r"pork(?: meat)?|(?:vepřov|bravčov)\w+(?: maso| mäso)?", re.IGNORECASE)


#: Off a halal table, but no reason to refuse the panna cotta of who only dislikes pork.
_HARDLY_PORK: Final = re.compile(r"\b(?:žel[ae]tin|gelatin|marshmallow|kanč|divočák|jell?)\w*", re.IGNORECASE)


def _hidden_in(req: MealPlanRequest) -> list[Allergen]:
    """Foods to avoid that stand for many: "ryby" are salmon and cod too."""
    return sorted({group for avoided in req.avoid_ingredients for group in groups_of(avoided)})


#: Words that say another food than on their own: "mléko bez laktózy", olive oil, black
#: pepper, coffee beans, chicken strips ("nudličky"), a spice for fish.
_NONE_OF_IT: Final = re.compile(
    r"\bbez (?:přidan\w+ )?\w+|\b\w+[- ]free\b(?! range)(?: (?:burger|meatball|mince|sausage)s?\b)?|\bno \w+|\b(?:koření|korenie) na [\w ]+|\bna (?:těstoviny|sushi|burger)\b|\bdo káv\w+|\b\w+(?= seasoning)"
    # The word before another one that says what it is.
    r"|\b(?:olive(?= oil)|butter(?= beans?)|cherry(?= tomato| rajč)|plum(?= tomato)|spaghetti(?= squash)|sugar(?= snap)|egg(?= replacer)|(?:pasta|lasagne)(?= sauce)"
    r"|minced(?= (?:garlic|ginger|onion|shallot|herb|parsley|chil))|lemon(?= ?grass)|kidney(?= beans?)|cream(?= cracker)|(?:burger|hot dog)(?= (?:buns?|rolls?|sauce|relish|cheese))|oyster(?= mushroom)|lamb(?=['’]?s lettuce))"
    r"|\b(?:olivov\w+(?= olej)|špagetov\w+(?= dýn)|cukrov\w+(?= (?:hrášk|hrášek|lusk|meloun|kukuř))|citronov\w+(?= tráv)|datlov\w+(?= rajč)|salátov\w+(?= okur)"
    r"|(?:ham)?burgerov\w+(?= (?:bulk|housk|žeml))|nudličk\w+|sekan\w+(?= (?!(?:s|se|v|na|z|ze|a|po)\b|peč|domác|plátk)\w))"
    # The word after it.
    r"|(?:(?<=batátové )hranolky|(?<=sweet potato )fries|(?<=cayenne )pepper|(?<=chil[il] )peppers?|(?<=chilli )(?:peppers?|vločky)|(?<=soya )mince"
    r"|(?<=whole )bean|(?<=vanilla )beans?|(?<=hroznové )víno|(?<=hroznového )vína|(?<=hroznovým )vínem|(?<=lososový )burger|(?<=rybí )burger|(?<=(?:salmon|veggie) )burgers?|(?<=fish )burgers?)\b"
    # Both.
    r"|\b(?:medvědí česnek|granátov\w+ jabl\w+|vločkov\w+ sůl|růžičkov\w+ kapust\w+|muškátov\w+ (?:ořech|oříš)\w*|(?:vepřov|uzen)\w+ kolínk\w+|kolínk\w+ (?:vepřov|uzen)\w+|náhrad\w+ vajec|ztužovač (?:do )?šlehačk\w+"
    r"|(?:rostlinn|vegansk|vegetariánsk)\w+ (?:burger|párk|párek|klobás|mozzarel|fet|sýr|šleh|smetan|mlék)\w*|(?:veg(?:an|gie|etarian)|plant[- ]based|beyond|meat[- ]free|quorn) (?:burger|meatball|mince|sausage|mozzarella|cheese|feta|cream)s?"
    r"|(?:black|white) pepper|pepper(?:mint|oni|corns?)|sweet potato(?:es)?|chocolate truffles?|pigeon peas?|cornichon\w*|pearl barley|coffee beans?|(?:allspice|juniper|wheat) berries|butternut)\b",
    re.IGNORECASE,
)


@lru_cache(maxsize=1024)
def _names(avoided: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """What the food is called, and of these names the ones that are such another food themselves."""
    names = (avoided, *names_of(avoided))
    return names, tuple(name for name in names if _NONE_OF_IT.search(name))


@lru_cache(maxsize=4096)
def _without_others(food: str) -> str:
    return _NONE_OF_IT.sub(" ", food)


def _named_in(food: str, avoided: str) -> list[str]:
    names, others = _names(avoided)
    return foods_named(names, _without_others(food)) + (foods_named(others, food) if others else [])


def holds_avoided(ing: IngredientAmount, req: MealPlanRequest) -> bool:
    """Whether an ingredient of a finished dish is a food to avoid. Read more
    narrowly than ``is_avoided``: there a wrong hit hides a food of the fridge,
    here it refuses the dish. What it misses, the prompt still asks for."""
    if ing.is_spice or not is_avoided(ing.name, req):
        return False
    return any(_PORK.fullmatch(avoided.strip()) for avoided in req.avoid_ingredients) and holds_pork(_HARDLY_PORK.sub(" ", ing.name)) or any(
        is_food(name, ing.name if name in _names(avoided)[1] else _without_others(ing.name))
        for avoided in req.avoid_ingredients for name in _named_in(ing.name, avoided)
    ) or bool(
        (hidden := _hidden_in(req))
        and screen_meals_for_allergens([_named(ing.name, ing.name_en or ing.name)], hidden, language=req.language)
    )


def may_be_eaten(food: str, req: MealPlanRequest, *, dish_name: bool = False) -> bool:
    """Whether the household's diet, allergies and foods to avoid leave a food of
    the fridge to be cooked. By its name alone; what that does not say, the screens
    of the finished recipe find."""
    if is_avoided(food, req, dish_name=dish_name) or is_off_the_diet(food, req.diet_types) or is_not_for_the_age(food, req.youngest):
        return False
    allergens = sorted({*req.allergens, *allergens_of(req.diet_types)})
    # The fridge is in the language of the shop, the recipes in that of the app:
    # read as English alone, "hermelín" is no cheese.
    for language in dict.fromkeys((req.language, "Czech")):
        if STARCH_FREE & set(req.diet_types) and is_starch(food, language):
            return False
        # The table's English name only for infants, whose screen reads no other. For
        # an allergy it says too much: gluten-free oats are "Oat flakes" there.
        if allergens and screen_meals_for_allergens(
            [_named(food, food)], allergens, language=language, dish_name=dish_name,
        ):
            return False
        if req.youngest:
            english = english_name(food, language)
            # The table has one row for a nut, whole or ground.
            if _GROUND.search(food):
                english = f"ground {english}"
            if screen_meals_for_infant([_named(food, english)], language=language, youngest=req.youngest):
                return False
    return True


def child_warnings(meal: PlannedMeal | CookbookItem, youngest: AgeBand | None) -> list[AllergenWarning]:
    """What a user's own edit put into a meal, or a saved recipe holds, that the
    ``youngest`` who eats it must not get. As ``edit_warnings``: it warns, never
    blocks, and reads typed words as English and as Czech whatever the recipe is
    in. A step is read in English only."""
    if youngest is None:
        return []
    anybody = MealPlanRequest(child_age=youngest)
    # As if in Czech, so that a name nobody translated is left to may_be_eaten.
    hits = [
        (v.ingredient, v.source) for v in screen_meals_for_infant([meal], language="Czech", youngest=youngest)
        if v.matched_term != UNSCREENABLE_TERM
    ]
    typed = [(i.name, "ingredient") for i in meal.ingredients if not may_be_eaten(i.name, anybody)]
    return [
        AllergenWarning(
            allergen=NOT_FOR_THE_CHILD, label="Not for a child this young", ingredient=text, source=source
        )
        for text, source in sorted(dict.fromkeys([*typed, *hits]), key=lambda hit: hit[1] == "step")
    ]


def eatable(stock: Iterable[StockItemDTO], req: MealPlanRequest) -> list[StockItemDTO]:
    """The fridge as a model may see it. Told of the diet and of the ham as well, it
    put the ham into a vegetarian breakfast: with a fridge a whole household shares,
    31 of 112 dishes held food off the diet (measured 2026-12-28)."""
    return [
        item for item in stock if may_be_eaten(item.name, req)
        and not diet_foods.is_better_not_offered(item.name, req.youngest)
        and not infant_screen.is_better_not_offered(english_name(item.name, req.language), req.youngest)
    ]


def wanted_foods(req: MealPlanRequest) -> list[str]:
    """The foods to use up that may be eaten: the form picks them from the same
    fridge, and the prompt builds a meal around each."""
    return [food for food in req.ingredients_to_use if may_be_eaten(food, req)]


def _is_in(food: str, text: str) -> bool:
    """Whether ``text`` names ``food``, in any form. By its longer words: a "lentil soup"
    is made of the "red lentils"."""
    return bool(foods_named((" ".join(word for word in words_of(food) if len(word) >= 4) or food,), text))


def is_cooked(food: str, meals: Iterable[PlannedMeal]) -> bool:
    """Whether one of ``meals`` has the wanted ``food`` in its name or its
    ingredients."""
    return any(
        _is_in(food, text) for meal in meals for text in (meal.name, *(f"{i.name} {i.name_en or ''}" for i in meal.ingredients))
    )


#: "Méně masa" asks for no more chicken, "bílé pečivo ne" says nothing of white yoghurt.
_SAYS_LITTLE: Final = re.compile(r"m[aä]so$|meat$|(?:bíl|čern|červen|zelen|žlut|čerstv|mražen)\w+$|(?:white|black|green|fresh|frozen)$")


def _max_days(food: str, req: MealPlanRequest, stock: Sequence[StockItemDTO]) -> int | None:
    """How many days may cook ``food``; None = as many as the outline says,
    because a wish names it and only the model can read how often."""
    if any(_is_in(word, wish) for word in words_of(food) if len(word) >= 4 and not _SAYS_LITTLE.match(word) for wish in req.taste_preferences):
        return None
    grams = sum(s.quantity_grams for s in stock if _key(s.name) == _key(food))
    return max(_MAX_DAYS_PER_FOOD, int(grams // (_PORTION_GRAMS * req.people_count)))


def settle_outline(
    raw: LlmWeekOutline,
    slots: Sequence[Slot],
    layout_sizes: Sequence[int],
    req: MealPlanRequest,
    stock: Sequence[StockItemDTO],
    spares: Sequence[Slot] = (),
    from_home: bool = False,
) -> list[OutlineDay] | None:
    """The model's outline, checked and repaired, one entry per day.

    ``slots`` are the ones it was asked about (leftovers left out);
    ``layout_sizes`` is how many meals each day has; ``spares`` are the extra
    dishes that take a slot whose own title was dropped. None when it is not worth
    following: fewer than half of the slots got a usable title.
    """
    by_number = {s.number: s for s in [*slots, *spares]}
    wanted = {_key(food): food for food in req.ingredients_to_use}
    foods = wanted.keys() | {_key(s.name) for s in stock}
    titles: dict[Slot, str] = {}
    uses: dict[Slot, set[str]] = {}
    excluded = 0
    told = told_by(req)
    for meal in raw.meals:
        slot = by_number.get(meal.slot)
        title = _clean_title(meal.dish)
        if slot is None or slot in titles or not title:
            continue
        if _names_excluded_food(title, meal.main_en, meal.protein_en, req):
            logger.info("Week outline: dropped a title that names an excluded food (slot %d)", slot.number)
            excluded += 1
            continue
        odd = [] if req.youngest == AgeBand.BABY else odd_foods(title, meal.uses, slot.meal_type, told)
        if odd and odd_foods(title, (), slot.meal_type, told):
            logger.info("Week outline: dropped a dish that makes no sense (slot %d)", slot.number)
            continue
        titles[slot] = title
        # The model now and then leaves a food out of "uses" that its title names,
        # and the day would be told to cook "rice with beans" and to leave the
        # beans in the fridge to the other days. For a wanted food the short name
        # is not enough: its days are counted below.
        listed = set(map(_key, meal.uses)) - set(map(_key, odd))
        uses[slot] = {
            food for food in foods
            if food in listed or _is_in(food, title) or (food not in wanted and said_at(food, title) is not None)
        }

    count_rule("titles_read", len(titles) + excluded)
    count_rule("titles_excluded", excluded)

    # Out of the week until a slot needs them. One built on a wanted food after
    # all would bring back what the trim below takes out, and one that is in the
    # week or named twice would be the same dish on two days.
    offered = [(s, titles.pop(s), uses[s]) for s in spares if s in titles]
    in_week = {_key(title) for title in titles.values()}
    extra: list[tuple[Slot, str, set[str]]] = []
    for place, title, foods_in in offered:
        if not foods_in & wanted.keys() and _key(title) not in in_week:
            in_week.add(_key(title))
            extra.append((place, title, foods_in))

    # Asked of the model's answer, so before the trim below: a slot that one
    # opens is a dish the day's call chooses, not a sign of a bad outline.
    if len(titles) * 2 < len(slots):
        logger.warning("Week outline: %d usable titles for %d slots, not used", len(titles), len(slots))
        return None

    # Of a goulash it was given, the day's call makes an hour's goulash, though it
    # knows the minutes too. A spare dish comes instead.
    # Not of food from home alone: there is no other dish to make of it.
    slow = [] if from_home else [
        s for s, title in titles.items()
        if takes_longer(title, minutes_for(req, s.meal_type, s.day), req.taste_preferences)
    ]
    for slot in slow:
        del titles[slot]
    if slow:
        count_rule("titles_slow", len(slow))
        logger.info("Week outline: %d dishes take longer than their day allows, dropped", len(slow))

    # Too many days on one wanted food: keep some, spread over the week, and
    # drop the other titles, since each was built on it.
    for food in wanted:
        days = sorted({s.day for s in titles if food in uses[s]})
        limit = _max_days(food, req, stock)
        if limit is None or len(days) <= limit:
            continue
        kept = days[:: math.ceil(len(days) / limit)]
        for slot in [s for s in titles if food in uses[s] and s.day not in kept]:
            del titles[slot]
        logger.info("Week outline: one food was on %d days, kept %d", len(days), len(kept))

    # A wanted food nobody took becomes a title itself ("lentils"), which the
    # day's call makes a dish of: in an open slot if there is one, else in place
    # of a dish without a wanted food, a cooked main meal before a breakfast.
    for food, name in wanted.items():
        if any(food in uses[s] for s in titles) or _names_excluded_food(name, name, "", req):
            continue
        open_slots = [s for s in slots if s not in titles]
        spare = [s for s in titles if not uses[s] & wanted.keys()]
        load = Counter(s.day for s in titles if uses[s] & wanted.keys())
        if not (candidates := open_slots or spare):
            # More wanted foods than meals: no plan can give each its own dish.
            uses[min(titles, key=lambda s: len(uses[s]))].add(food)
            continue
        slot = min(candidates, key=lambda s: (s.meal_type not in MAIN_MEALS, load[s.day], s.number))
        titles[slot], uses[slot] = name, {food}
        logger.info("Week outline: one wanted food was on no day, gave it slot %d", slot.number)

    for slot in slots:
        first_of_many = slot.index == 0 and layout_sizes[slot.day] > 1
        morning = slot.meal_type in _BREAKFASTS or (slot.meal_type is None and first_of_many)
        # A snack or a dessert has no spare, its day's call chooses one. Where the
        # slots have no types, every meal after the first counts as a main one.
        if slot in titles or not (morning or slot.meal_type in (None, MealType.COLD_DINNER, *MAIN_MEALS)):
            continue
        if slot.again:
            continue  # nobody told the model that a spare has to be good warmed up
        limit = minutes_for(req, slot.meal_type, slot.day)
        # A savoury breakfast for a savoury one, as long as there is one.
        kind = slot.meal_type
        alike = [e for e in extra if e[0].meal_type == kind] + [e for e in extra if e[0].meal_type != kind]
        if fits := next((
            e for e in alike if (e[0].meal_type in _BREAKFASTS) is morning and not takes_longer(e[1], limit)
        ), None):
            extra.remove(fits)
            titles[slot], uses[slot] = fits[1], fits[2]
        elif limit:
            logger.info("Week outline: no quick dish for slot %d, its day chooses", slot.number)

    week = [OutlineDay(dishes=[None] * size) for size in layout_sizes]
    for slot, title in titles.items():
        week[slot.day].dishes[slot.index] = title
        week[slot.day].foods |= uses[slot]
        week[slot.day].uses[slot.index] = uses[slot]
    return week


#: What a food its title names is at least, as a part of a portion a head.
#: With less of it left, the dish is not that dish any more.
_LEAST_PART: Final = 0.4
#: How many helpings a head make a meal at the very least, all its foods together.
_LEAST_MEAL: Final = 0.7
#: How many foods a dish the day's call chooses gets to choose from. One of them
#: is a side: with more, it cooked oats with rice and bulgur.
_CHOICE: Final = 5


def home_slots(
    asked: Iterable[tuple[int, int]], portions: Sequence[Sequence[int]], stock: Sequence[StockItemDTO],
    people: int, language: str | None,
) -> dict[tuple[int, int], int]:
    """Which of the ``asked`` (day, slot) pairs the food at home is enough for,
    the soonest first, each with how many people it feeds. ``portions``: how many
    meals the dish of a slot makes. The others are cooked with shopping."""
    left = meals_at_home(stock, people, language)
    kept: dict[tuple[int, int], int] = {}
    for day, index in sorted(asked):
        if portions[day][index] <= left:
            left -= portions[day][index]
            kept[day, index] = people * portions[day][index]
    return kept


def deal_home(
    stock: Sequence[StockItemDTO], week: Sequence[OutlineDay], home: Mapping[tuple[int, int], int],
    language: str | None, mains: Collection[tuple[int, int]] = (),
) -> tuple[dict[tuple[int, int], list[StockItemDTO]], list[StockItemDTO]]:
    """The food each dish made only from home gets, and what is left of the
    fridge after them.

    Left to the model, the first days ate everything and the last ones were
    dishes without their main food (measured 2026-12-28: 12 of 52). So it is
    dealt here. First the dishes that have a title, the soonest first: each gets
    a portion a head of the foods the outline built it on, less when dishes after
    it need the food too. One that names a food that has run out loses its title. Then
    those without a title share what is left, some foods each to choose from.
    Where that is not enough for a meal, the slot is left out of the answer and
    is cooked with shopping. So is one of the ``mains`` for which there are only
    sides. The titles are taken out of ``week`` itself."""
    left = [s.model_copy() for s in sorted(stock, key=lambda s: _last_day(s, len(week)))]
    ahead = Counter(food for day, index in home for food in week[day].uses.get(index, ()))
    dealt: dict[tuple[int, int], list[StockItemDTO]] = {}
    untitled: list[tuple[int, int]] = []

    def is_meal(cell: tuple[int, int], parts: Mapping[str, float]) -> bool:
        helpings = sum(grams / portion_grams(food, language) for food, grams in parts.items() if not is_milk(food))
        return helpings >= _LEAST_MEAL * home[cell] and not (
            cell in mains and all(is_starch(food, language) or is_milk(food) for food in parts)
        )

    def at_home(day: int) -> dict[str, list[StockItemDTO]]:
        rows: dict[str, list[StockItemDTO]] = {}
        for row in left:
            if row.quantity_grams > 0 and _last_day(row, len(week)) > day and helping_grams(row.name, language):
                rows.setdefault(_key(row.name), []).append(row)
        return rows

    for (day, index), eaters in sorted(home.items()):
        title, uses = week[day].dishes[index], week[day].uses.get(index, set())
        rows = at_home(day)
        parts: dict[str, float] = {}
        if title is not None:
            # What the title names has to be there. Oil and spices always are, and
            # a vegetable or milk can be left out, unless the dish is made of it.
            said = sorted(
                (at, food) for food in uses if helping_grams(food, language) and (at := said_at(food, title, listed=True)) is not None
            )
            needed = {
                food for n, (_, food) in enumerate(said) if n == 0 or not (is_vegetable(food, language) or is_milk(food))
            } or {
                # It names none of them: then what it is most likely made of.
                food for food in uses if helping_grams(food, language) and not (
                    is_vegetable(food, language) or is_milk(food) or is_starch(food, language)
                )
            }
            mine = [food for food in uses if food in rows]
            for food in mine:
                has = sum(row.quantity_grams for row in rows[food])
                full = eaters * portion_grams(food, language, alone=len(mine) == 1)
                least = eaters * _LEAST_PART * portion_grams(food, language) if food in needed else 0
                if has >= least:
                    parts[food] = min(has, max(min(full, has / max(1, ahead[food])), least))
            if not needed <= parts.keys() or not is_meal((day, index), parts):
                parts = {}
        ahead.subtract(uses)
        if parts:
            dealt[day, index] = [_take(rows[food], grams) for food, grams in parts.items()]
            continue
        if title is not None:
            logger.info("The food of a dish from home has run out, day %d, meal %d", day + 1, index + 1)
            week[day].dishes[index] = None
        untitled.append((day, index))

    times: Counter[str] = Counter()
    # The mains of a day first: a breakfast can do without what makes a lunch.
    untitled.sort(key=lambda cell: (cell[0], cell not in mains, cell[1]))
    for n, (day, index) in enumerate(untitled):
        eaters, rows = home[day, index], at_home(day)
        # As many foods as there are portions for this meal and each one after it.
        ahead_of = len(untitled) - n
        portions = sum(
            min(ahead_of, sum(row.quantity_grams for row in rows[food]) / (eaters * portion_grams(food, language)))
            for food in rows if not is_milk(food)
        )
        most = min(_CHOICE, max(2, int(portions / ahead_of)))
        # The urgent and the open ones first, then the ones offered least.
        parts = {}
        for food in sorted(rows, key=lambda food: (
            not any(r.need_to_use or r.opened_on for r in rows[food]), times[food], _last_day(rows[food][0], len(week)),
        )):
            has = sum(row.quantity_grams for row in rows[food])
            full = eaters * portion_grams(food, language)
            if len(parts) == most or has < full * _LEAST_PART or is_milk(food):
                continue
            if is_starch(food, language) and any(is_starch(f, language) for f in parts):
                continue
            parts[food] = min(full, has)
        if len(parts) < 2 or not is_meal((day, index), parts):
            logger.info("Not enough food at home for day %d, meal %d", day + 1, index + 1)
            continue
        times.update(parts.keys())
        dealt[day, index] = [_take(rows[food], grams) for food, grams in parts.items()]
    return dealt, [row for row in left if row.quantity_grams > 0]


def _take(rows: Sequence[StockItemDTO], grams: float) -> StockItemDTO:
    """About ``grams`` of a food out of its ``rows``, the soonest date first: in
    whole pieces if it is counted in pieces, else in tens of grams."""
    unit = rows[0].piece_grams if rows[0].unit == "ks" and rows[0].piece_grams else 10.0
    grams = min(max(1, round(grams / unit)) * unit, sum(row.quantity_grams for row in rows))
    taken = rows[0].model_copy(update={"quantity_grams": grams})
    for row in rows:
        part = min(row.quantity_grams, grams)
        row.quantity_grams -= part
        grams -= part
    return taken


def in_one(rows: Iterable[StockItemDTO]) -> list[StockItemDTO]:
    """What several dishes were dealt, each food once."""
    foods: dict[str, StockItemDTO] = {}
    for row in rows:
        if food := foods.get(_key(row.name)):
            food.quantity_grams += row.quantity_grams
        else:
            foods[_key(row.name)] = row.model_copy()
    return list(foods.values())


def day_share(
    req: MealPlanRequest, week: Sequence[OutlineDay], day: int,
) -> tuple[MealPlanRequest, list[str | None] | None]:
    """The request and the planned dishes for one day's call.

    Only this day's wanted foods are asked for, and a fridge food marked urgent
    or open is neither yet while its day is still ahead, or the first day would
    cook it all. None instead of the dishes when the day got no title at all: its
    call then works as without an outline, with this day's share of the foods."""
    given = week[day]
    ahead = {food for later in week[day + 1:] for food in later.foods} - given.foods
    return (
        req.model_copy(update={
            "ingredients_to_use": [f for f in req.ingredients_to_use if _key(f) in given.foods],
            "stock_items": [
                s.model_copy(update={"need_to_use": False, "opened_on": None}) if _key(s.name) in ahead else s
                for s in req.stock_items
            ],
        }),
        given.dishes if any(given.dishes) else None,
    )


def split_fridge(
    stock: Sequence[StockItemDTO], week: Sequence[OutlineDay], portions: Sequence[int],
    supplied: Collection[int] = (),
) -> list[list[StockItemDTO]]:
    """The fridge dealt out to the days: a food goes to the days whose dishes the
    outline built on it, by the ``portions`` of each day's biggest dish (the
    people, twice that when it also makes tomorrow's lunch), in whole pieces if
    it is counted in pieces. A part is never less than a full portion a head, as
    far as the fridge holds it: the model cooks with the amount it is shown, and
    250 g of cheddar on five days made dinners for four with 50 g. What the days
    then use above the stock is on the shopping list, which counts the whole
    fridge.

    Food no dish is built on goes whole to a single day. None is kept for a day
    after its date. The days ``supplied`` have their food already and get none
    that another day can take."""
    parts: list[list[StockItemDTO]] = [[] for _ in week]
    for item in sorted(stock, key=lambda s: min(_last_day(s, len(week)), len(week))):
        in_time = range(max(1, min(_last_day(item, len(week)), len(week))))
        good = [d for d in in_time if d not in supplied] or in_time
        takers = [d for d in good if _key(item.name) in week[d].foods]
        takers = takers or [min(good, key=lambda d: len(parts[d]))]
        unit = item.piece_grams if item.unit == "ks" and item.piece_grams else 1.0
        # Two packs of one food make the portion together, each its share of it.
        packs = sum(s.quantity_grams for s in stock if _key(s.name) == _key(item.name)) or 1.0
        eaters = sum(portions[day] for day in takers)
        for day in takers:
            mine = item.quantity_grams * portions[day]
            part = max(mine / eaters, mine * _PORTION_GRAMS / packs)
            part = min(item.quantity_grams, math.ceil(part / unit) * unit)
            parts[day].append(item.model_copy(update={"quantity_grams": part}))
    return parts


def briefs_at_once(
    req: MealPlanRequest, week: Sequence[OutlineDay], batches: Sequence[int],
    home: Sequence[HomeDay | None] = (), all_stock: Sequence[StockItemDTO] = (), covered: Collection[int] = (),
) -> list[DayBrief]:
    """What each day is told when they are written at the same time. No day can
    see what another cooked, so it gets its own part of the fridge and the other
    days' titles as dishes to stay away from. ``batches``: how many meals the
    biggest dish of each day makes. ``home``: the meals made only from home, per
    day; their food is out of ``req.stock_items`` already and ``all_stock`` still
    has it, so that the days know its name. ``covered``: the days with every dish
    settled, which need no food."""
    fridge = split_fridge(
        req.stock_items, week, [req.cooked_for(n) for n in batches],
        supplied=[*covered, *(d for d, day in enumerate(home) if day and all(day.foods))],
    )
    briefs = []
    for d, (given, part) in enumerate(zip(week, fridge, strict=True)):
        others = dict.fromkeys(
            title for o, day in enumerate(week) if o != d
            for title in day.dishes if title and title not in given.dishes
        )
        day_req, dishes = day_share(
            req.model_copy(update={"past_meals": [*req.past_meals, *others]}), week, d,
        )
        # Its part is this day's alone, so food marked urgent stays urgent, also
        # when a later day wanted it and the date gave it to this one.
        day_req.stock_items = part
        mine = {_key(s.name) for s in part} | (
            {_key(s.name) for foods in day.foods for s in foods or []} if home and (day := home[d])
            else set() if home else given.foods
        )
        briefs.append(DayBrief(
            day_req, dishes, kept=[*dict.fromkeys(s.name for s in all_stock or req.stock_items if _key(s.name) not in mine)],
            home=home[d] if home else None,
        ))
    return briefs


def _last_day(item: StockItemDTO, days: int) -> int:
    """The day of the plan on which the food's date falls, so the model compares
    day numbers with day numbers; the last day for an undated one, which then
    gets no days in the prompt. A plan made for a later start is off by the gap,
    but the order stays right."""
    return (item.expiration_date - date.today()).days + 1 if item.expiration_date else days


def render_outline_prompt(
    req: MealPlanRequest, slots: Sequence[Slot], stock: Sequence[StockItemDTO], days: int,
    spares: Sequence[Slot] = (), from_home: bool = False, bought: Collection[Slot] = (),
) -> str:
    # What is at home decides about a dish made only of that.
    cuisines = {} if from_home else deal_cuisines(req, [s.number for s in slots if s.meal_type in MAIN_MEALS])
    return _prompts_env.get_template("week_outline.jinja").render(
        **req.model_dump(),
        youngest=req.youngest,
        tastes=req.tastes,
        cuisines=cuisines,
        minutes={slot.number: minutes_for(req, slot.meal_type, slot.day) for slot in slots},
        restaurant=not from_home and eats_as_in_a_restaurant(req),
        likes=[like for like in req.tastes.likes if not (cuisines and is_cuisine(like))] if req.tastes else [],
        days=days,
        slots=slots,
        spares=spares,
        from_home=from_home,
        bought=bought,
        fridge=sorted((
            (s, _last_day(s, days),
             main_dishes(s.name, s.quantity_grams, req.people_count, req.language) if from_home or bought else None)
            for s in stock
        ), key=lambda row: min(row[1], days)),
        dietary_context_lines=resolve_dietary_context(req.diet_types, req.allergens).prompt_lines(),
    )


def _main_cells(layouts: Sequence[list[str] | None], sizes: Sequence[int]) -> list[tuple[int, int]]:
    """The (day, slot) pairs that are a lunch or a dinner. Where a day's meals have
    no types, every one after the first counts as such."""
    return [
        (d, i) for d, size in enumerate(sizes) for i in range(size)
        if (layout[i] in MAIN_MEALS if (layout := layouts[d]) else i > 0 or size == 1)
    ]


def _bought(req: MealPlanRequest, mains: Sequence[Slot], stock: Sequence[StockItemDTO]) -> list[Slot]:
    """The ``mains`` the food at home is not enough for."""
    return [mains[n] for n in not_enough_for(req, stock, [2 if slot.again else 1 for slot in mains])]


async def draft_week(
    req: MealPlanRequest,
    stock: Sequence[StockItemDTO],
    layouts: Sequence[list[str] | None],
    leftovers: Mapping[tuple[int, int], tuple[int, int]],
    only: Collection[tuple[int, int]] | None = None,
    from_home: bool = False,
) -> list[OutlineDay] | None:
    """Ask for the outline of ``layouts`` (one per day, None = meals_per_day) and
    settle it. ``leftovers`` are the (day, slot) pairs that will reheat an
    earlier dish, so they get none, and the pair each of them reheats, which
    has to be a dish that can be. A slot whose dish is settled already is among
    them with itself. ``only``: plan just these slots. ``from_home``:
    of ``stock`` alone. None on any failure, never raises: the plan
    is then made without an outline. So is one day the food at home is enough
    for: there is no week to spread, and the day's call uses up what must go."""
    sizes = [len(layout) if layout else req.meals_per_day for layout in layouts]
    cells = [(d, i) for d, size in enumerate(sizes) for i in range(size) if (d, i) not in leftovers]
    cells = [cell for cell in cells if only is None or cell in only]
    again = {
        source: f"day {day + 1}, {layout[index]}"
        for (day, index), source in leftovers.items() if (layout := layouts[day])
    }
    slots = [
        Slot(
            number=n, day=d, index=i, meal_type=layout[i] if (layout := layouts[d]) else None,
            again=again.get((d, i)),
        )
        for n, (d, i) in enumerate(cells, start=1)
    ]
    # Titles are dropped for wanted foods and quick days, and "only from the fridge"
    # leaves nothing to make other dishes of.
    may_drop = req.ingredients_to_use or any(minutes_for(req, s.meal_type, s.day) for s in slots)
    mornings = [*dict.fromkeys(s.meal_type for s in slots if s.meal_type in _BREAKFASTS)] or [MealType.BREAKFAST]
    kinds = [mornings[n % len(mornings)] for n in range(_SPARE_BREAKFASTS)] + [MealType.MAIN_COURSE] * _SPARE_MEALS
    spares = [
        Slot(number=len(slots) + n, day=-1, index=n, meal_type=kind)
        for n, kind in enumerate(kinds, start=1)
    ] if may_drop and not from_home else []
    mains = _main_cells(layouts, sizes)
    bought = [] if from_home else _bought(req, [s for s in slots if (s.day, s.index) in mains], stock)
    if len(layouts) == 1 and only is None and not bought:
        return None
    count_rule("menus_asked")
    try:
        async with asyncio.timeout(_OUTLINE_SECONDS):
            raw = await llm_client.chat_json(
                system_prompt=SYSTEM_PROMPT,
                user_prompt=render_outline_prompt(req, slots, stock, len(layouts), spares, from_home, bought),
                response_model=LlmWeekOutline,
            )
        week = settle_outline(raw, slots, sizes, req, stock, spares, from_home)
        count_rule("menus_failed", week is None)
        return week
    except Exception:
        count_rule("menus_failed")
        # Whatever it was (the chain gave up, the time ran out, an answer nobody
        # foresaw), the days can still be written as they were before.
        logger.warning("Week outline failed, planning day by day", exc_info=True)
        return None


class HomePlan(NamedTuple):
    """The week of a plan with meals made only from home."""
    week: list[OutlineDay]
    #: What each of those meals is made of, by (day, slot).
    dealt: dict[tuple[int, int], list[StockItemDTO]]
    #: The fridge after them.
    rest: list[StockItemDTO]


async def draft_from_home(
    req: MealPlanRequest,
    stock: Sequence[StockItemDTO],
    layouts: Sequence[list[str] | None],
    leftovers: Mapping[tuple[int, int], tuple[int, int]],
    home: Mapping[tuple[int, int], int],
    *, ask: bool, until: date,
) -> HomePlan:
    """The outline of a plan where the ``home`` slots (home_slots) are cooked only
    from ``stock``. Those are planned first and their food is dealt; the others
    are then planned as in any plan, from what is left and with shopping. In one
    call the model built both on the same food. Without ``ask`` (mock answers,
    outlines switched off), or where a call fails, the days choose their dishes.
    ``until``: the last day of the plan."""
    sizes = [len(layout) if layout else req.meals_per_day for layout in layouts]
    mains = _main_cells(layouts, sizes)
    names = {_key(s.name) for s in stock}
    first = req.model_copy(update={"ingredients_to_use": [f for f in req.ingredients_to_use if _key(f) in names]})
    week = await draft_week(first, stock, layouts, leftovers, only=home.keys(), from_home=True) if ask else None
    week = week or [OutlineDay(dishes=[None] * size) for size in sizes]
    dealt, rest = deal_home(stock, week, home, req.language, mains)
    rest = must_be_eaten(req, rest, until)
    # What of the wanted foods those dishes really got.
    for d, day in enumerate(week):
        day.foods = {
            food for i in range(sizes[d]) if (d, i) in dealt
            for food in {_key(row.name) for row in dealt[d, i]} | {
                food for food in day.uses.get(i, ()) if day.dishes[i] and helping_grams(food, req.language) is None
            }
        }

    others = {(d, i) for d, size in enumerate(sizes) for i in range(size)} - dealt.keys() - leftovers.keys()
    cooked = {food for day in week for food in day.foods}
    second = req.model_copy(update={
        "ingredients_to_use": [f for f in req.ingredients_to_use if _key(f) not in cooked],
        "past_meals": [*req.past_meals, *(title for day in week for title in day.dishes if title)],
    })
    more = await draft_week(second, rest, layouts, leftovers, only=others) if ask and others else None
    if more:
        for day, other in zip(week, more, strict=True):
            day.dishes = [mine or its for mine, its in zip(day.dishes, other.dishes, strict=True)]
            day.foods |= other.foods
    else:
        # The wanted foods stand for the titles of dishes: a day that has some
        # titles is told that its other dishes are made without the wanted foods.
        slots = sorted(others & set(mains) or others)
        wanted = [food for food in second.ingredients_to_use if may_be_eaten(food, req)]
        for n, food in enumerate(wanted if slots else ()):
            d, i = slots[n % len(slots)]
            week[d].dishes[i] = ", ".join(filter(None, (week[d].dishes[i], _clean_title(food))))
            week[d].foods.add(_key(food))
    return HomePlan(week, dealt, rest)
