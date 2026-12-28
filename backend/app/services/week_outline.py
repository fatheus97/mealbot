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
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from typing import Final, NamedTuple

from app.core.dietary import DietType
from app.core.dietary_reference import resolve_dietary_context
from app.core.meal_types import MealType
from app.llm.client import llm_client
from app.models.plan_models import (
    IngredientAmount,
    LlmWeekOutline,
    MealPlanRequest,
    PlannedMeal,
    StockItemDTO,
)
from app.services.allergen_screen import screen_meals_for_allergens
from app.services.infant_screen import screen_meals_for_infant
from app.services.meal_planner import SYSTEM_PROMPT, _prompts_env

logger = logging.getLogger(__name__)

#: The person waits for this call on top of the days, so it gets a fraction of
#: the chain's own 150 s budget: enough for the primary (about 3 s) to fail and
#: the first fallback to answer (about 11 s, backend/evals).
_OUTLINE_SECONDS: Final = 20.0
#: How many days one wanted food may take, unless the fridge holds more of it
#: than that (then one day per _PORTION_GRAMS a head) or a wish names it.
_MAX_DAYS_PER_FOOD: Final = 2
_PORTION_GRAMS: Final = 150
#: Where a wanted food the outline forgot is cooked, if there is a choice.
_MAIN_MEALS: Final = frozenset({
    MealType.LUNCH, MealType.LIGHT_LUNCH, MealType.MAIN_COURSE, MealType.DINNER, MealType.HOT_DINNER,
})
_BREAKFASTS: Final = frozenset({
    MealType.BREAKFAST, MealType.SWEET_BREAKFAST, MealType.SAVORY_BREAKFAST, MealType.BRUNCH,
})
#: Dishes asked for on top of the slots. The model puts a wanted food on five
#: days although it is told two, and the titles dropped for that left slots open
#: for the days to fill. Days written at the same time do not see each other, so
#: two of them filled theirs with the same dish (2 of 17 test weeks).
_SPARES: Final = (MealType.SWEET_BREAKFAST,) * 2 + (MealType.MAIN_COURSE,) * 4
#: A title goes into the next prompt. Real ones are under 80 characters.
_MAX_TITLE: Final = 120


@dataclass(frozen=True)
class Slot:
    """One meal to plan. ``day`` and ``index`` are 0-based, ``number`` is how the
    prompt and the answer call it. ``meal_type`` is None on the legacy
    meals_per_day path, where the day's call picks the slots itself."""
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


class DayBrief(NamedTuple):
    """What one day's call is told."""
    req: MealPlanRequest
    dishes: list[str | None] | None = None
    #: Fridge foods dealt to other days, only when days are written at once.
    kept: Sequence[str] = ()


def _key(name: str) -> str:
    return " ".join(name.split()).casefold()


def _words(text: str) -> list[str]:
    """Without commas and brackets: "rýže (bílá)" names "bílá"."""
    return re.findall(r"\w+", text.casefold())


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
    if any(_is_in(avoided, f"{title} {main_en} {protein_en}") for avoided in req.avoid_ingredients):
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
    return bool(
        (req.allergens and screen_meals_for_allergens([probe], req.allergens, language=req.language))
        or (DietType.BABY_FOOD in req.diet_types and screen_meals_for_infant([probe], language=req.language))
    )


def _stems(text: str) -> list[str]:
    """The first four letters of each longer word, so that an inflected name
    ("tresky") still meets another form of it ("treska"). Shorter words ("sýr")
    are not matched: for those the model's own "uses" and each day's avoid rule
    have to do."""
    return [word[:4] for word in _words(text) if len(word) >= 4]


def _is_in(food: str, text: str) -> bool:
    """Whether ``text`` names ``food``: every longer word of it, in any form."""
    said = _stems(text)
    return bool(wanted := _stems(food)) and all(stem in said for stem in wanted)


def _head(food: str) -> str:
    """The word of a food's name that a dish title says: "fazole" of "bílé fazole
    v nálevu", "beans" of "canned white beans". Empty where that is just "meat",
    which half of the dishes are."""
    words = [w for w in _words(re.split(r" ve? |[(,]", food)[0]) if w[-1] not in "ýáéí"]
    return words[-1] if words and words[-1] not in ("maso", "mäso", "meat") else ""


def is_cooked(food: str, meals: Iterable[PlannedMeal]) -> bool:
    """Whether one of ``meals`` has the wanted ``food`` in its name or its
    ingredients. Short words, which ``_is_in`` leaves to the model ("cod", "sýr"),
    are looked for as they are."""
    words = set(_words(food))
    for meal in meals:
        for text in (meal.name, *(f"{i.name} {i.name_en or ''}" for i in meal.ingredients)):
            if _is_in(food, text) or words <= set(_words(text)):
                return True
    return False


def _max_days(food: str, req: MealPlanRequest, stock: Sequence[StockItemDTO]) -> int | None:
    """How many days may cook ``food``; None = as many as the outline says,
    because a wish names it and only the model can read how often."""
    if set(_stems(food)) & set(_stems(" ".join(req.taste_preferences))):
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
    for meal in raw.meals:
        slot = by_number.get(meal.slot)
        title = _clean_title(meal.dish)
        if slot is None or slot in titles or not title:
            continue
        if _names_excluded_food(title, meal.main_en, meal.protein_en, req):
            logger.info("Week outline: dropped a title that names an excluded food (slot %d)", slot.number)
            continue
        titles[slot] = title
        # The model now and then leaves a food out of "uses" that its title names,
        # and the day would be told to cook "rice with beans" and to leave the
        # beans in the fridge to the other days. For a wanted food the short name
        # is not enough: its days are counted below.
        listed = set(map(_key, meal.uses))
        uses[slot] = {
            food for food in foods
            if food in listed or _is_in(food, title) or (food not in wanted and _is_in(_head(food), title))
        }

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
        slot = min(candidates, key=lambda s: (s.meal_type not in _MAIN_MEALS, load[s.day], s.number))
        titles[slot], uses[slot] = name, {food}
        logger.info("Week outline: one wanted food was on no day, gave it slot %d", slot.number)

    for slot in slots:
        first_of_many = slot.index == 0 and layout_sizes[slot.day] > 1
        morning = slot.meal_type in _BREAKFASTS or (slot.meal_type is None and first_of_many)
        # A snack or a dessert has no spare, its day's call chooses one. Where the
        # slots have no types, every meal after the first counts as a main one.
        if slot in titles or not (morning or slot.meal_type in (None, MealType.COLD_DINNER, *_MAIN_MEALS)):
            continue
        if fits := next((e for e in extra if (e[0].meal_type in _BREAKFASTS) is morning), None):
            extra.remove(fits)
            titles[slot], uses[slot] = fits[1], fits[2]

    week = [OutlineDay(dishes=[None] * size) for size in layout_sizes]
    for slot, title in titles.items():
        week[slot.day].dishes[slot.index] = title
        week[slot.day].foods |= uses[slot]
    return week


def day_share(
    req: MealPlanRequest, week: Sequence[OutlineDay], day: int,
) -> tuple[MealPlanRequest, list[str | None] | None]:
    """The request and the planned dishes for one day's call.

    Only this day's wanted foods are asked for, and a fridge food marked urgent
    is not urgent yet while its day is still ahead, or the first day would cook
    it all. None instead of the dishes when the day got no title at all: its
    call then works as without an outline, with this day's share of the foods."""
    given = week[day]
    ahead = {food for later in week[day + 1:] for food in later.foods} - given.foods
    return (
        req.model_copy(update={
            "ingredients_to_use": [f for f in req.ingredients_to_use if _key(f) in given.foods],
            "stock_items": [
                s.model_copy(update={"need_to_use": False}) if _key(s.name) in ahead else s
                for s in req.stock_items
            ],
        }),
        given.dishes if any(given.dishes) else None,
    )


def split_fridge(
    stock: Sequence[StockItemDTO], week: Sequence[OutlineDay], portions: Sequence[int],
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
    after its date."""
    parts: list[list[StockItemDTO]] = [[] for _ in week]
    for item in sorted(stock, key=lambda s: _last_day(s, len(week))):
        good = range(max(1, min(_last_day(item, len(week)), len(week))))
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


def briefs_at_once(req: MealPlanRequest, week: Sequence[OutlineDay], batches: Sequence[int]) -> list[DayBrief]:
    """What each day is told when they are written at the same time. No day can
    see what another cooked, so it gets its own part of the fridge and the other
    days' titles as dishes to stay away from. ``batches``: how many meals the
    biggest dish of each day makes."""
    fridge = split_fridge(req.stock_items, week, [req.people_count * n for n in batches])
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
        mine = given.foods | {_key(s.name) for s in part}
        briefs.append(DayBrief(
            day_req, dishes, kept=[s.name for s in req.stock_items if _key(s.name) not in mine],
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
    spares: Sequence[Slot] = (),
) -> str:
    return _prompts_env.get_template("week_outline.jinja").render(
        **req.model_dump(),
        tastes=req.tastes,
        days=days,
        slots=slots,
        spares=spares,
        fridge=sorted(((s, _last_day(s, days)) for s in stock), key=lambda pair: pair[1]),
        dietary_context_lines=resolve_dietary_context(req.diet_types, req.allergens).prompt_lines(),
    )


async def draft_week(
    req: MealPlanRequest,
    stock: Sequence[StockItemDTO],
    layouts: Sequence[list[str] | None],
    leftovers: Mapping[tuple[int, int], tuple[int, int]],
) -> list[OutlineDay] | None:
    """Ask for the outline of ``layouts`` (one per day, None = meals_per_day) and
    settle it. ``leftovers`` are the (day, slot) pairs that will reheat an
    earlier dish, so they get none, and the pair each of them reheats, which
    has to be a dish that can be. None on any failure, never raises: the plan
    is then made without an outline."""
    sizes = [len(layout) if layout else req.meals_per_day for layout in layouts]
    cells = [(d, i) for d, size in enumerate(sizes) for i in range(size) if (d, i) not in leftovers]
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
    # Titles are dropped for wanted foods only, and "only from the fridge" leaves
    # nothing to make other dishes of.
    spares = [
        Slot(number=len(slots) + n, day=-1, index=n, meal_type=kind)
        for n, kind in enumerate(_SPARES, start=1)
    ] if req.ingredients_to_use and not req.stock_only else []
    try:
        async with asyncio.timeout(_OUTLINE_SECONDS):
            raw = await llm_client.chat_json(
                system_prompt=SYSTEM_PROMPT,
                user_prompt=render_outline_prompt(req, slots, stock, len(layouts), spares),
                response_model=LlmWeekOutline,
            )
        return settle_outline(raw, slots, sizes, req, stock, spares)
    except Exception:
        # Whatever it was (the chain gave up, the time ran out, an answer nobody
        # foresaw), the days can still be written as they were before.
        logger.warning("Week outline failed, planning day by day", exc_info=True)
        return None
