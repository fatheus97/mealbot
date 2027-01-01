"""Approximate energy and macros for a stored plan (docs/nutrition-design.md).

Pure functions over the plan as stored and the reviewed table (Ciqual 2025,
plus a few Open Food Facts label medians for packaged Czech foods). Nothing
is stored, so an edit or a regenerate shows on the next read. Every figure can
be redone by hand from three inputs: one table row per 100 g, the recipe's own
grams, and the recipe's own number of servings.

The rules that decide what counts, per ingredient:

* key: on a Czech plan, the Czech name in the Czech index when that index
  knows it (not for a spice line); else ``name_en`` in the English index when
  the server wrote one; else the name itself, in the English index on an
  English plan or the Czech index on a Czech plan; else "not recognised". On
  an English plan a name the English index lacks is read in the Czech one (a
  fridge item typed as "bobkový list"). The indexes stay apart otherwise:
  Czech "paprika" is a bell pepper, English "paprika" the spice. An English
  key is also read as its words in the singular and the American spelling
  ("potatoes" finds "potato", "long-grain rice" "long grain rice", "yoghurt"
  "yogurt"), never onto a seasoning row ("peppers" are not black pepper). A
  Czech key is also read in any word order and without its brackets ("mouka
  hladká", "hořčice (plnotučná)").
* frozen: a line that says "frozen" or "mražené" and has no row of its own
  takes the raw food's row ("frozen raspberries").
* a 1 g ``is_spice`` placeholder stands for "to taste": covered at 0 when that
  hides a few kcal at most (a row flagged as a seasoning, a food as light as
  lemon juice or garlic, a dried herb), "amount not given" otherwise (oil, honey).
* a fat of 80 g or more per 100 g used at over 50 g per serving is frying fat,
  most of which stays in the pan: "not counted" rather than a wild overcount.
* water is left out of both sides of the coverage ratio, and so are the bones
  of a broth: nobody eats them. What they give to the broth is not known, so
  the figure stays a lower bound.

A meal shows a figure only when it was written to the weight rule
(``grams_basis``) and at least COVERAGE_FLOOR of its grams are counted; a
partial figure is a lower bound because uncounted rows add nothing.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Final

from app.core.ages import AgeBand
from app.core.food_key import is_water
from app.core.food_state import line_fits
from app.core.i18n import locale_for_language
from app.core.nutrition_reference import (
    SOURCE,
    Alias,
    Food,
    Lang,
    NutritionReference,
    american,
    english_form,
    normalize_key,
    singular,
    sorted_form,
    words,
)
from app.models.plan_models import (
    DayNutrition,
    FoodSource,
    IngredientAmount,
    IngredientNutrition,
    MealNutrition,
    MealPlanRequest,
    MealWithheldReason,
    NutrientValues,
    PlannedMeal,
    PlanNutrition,
    PlanUnavailableReason,
    SingleDayResponse,
    SourceAttribution,
)
from app.services.allergen_screen import is_english_language, without_free_from_label

COVERAGE_FLOOR: Final = 0.8
FRYING_FAT_PER_100G: Final = 80.0
FRYING_FAT_GRAMS_PER_SERVING: Final = 50.0
PLACEHOLDER_GRAMS: Final = 1.0
# A tablespoon of it, 15 g, is under 17 kcal in the whole dish: garlic, lemon juice, soy sauce, fresh herbs.
LIGHT_KCAL_PER_100G: Final = 110.0
# Richer, but used by the pinch, the leaf or a few drops, so 2 g is at most 10 kcal and 5 g of
# vanilla extract 12. Here and not flagged in aliases.csv, where the flag also stops the
# plural from being found ("bay leaves").
BY_THE_PINCH: Final = frozenset({
    11019,  # white pepper
    11026,  # coriander seed
    11029,  # dried mint
    11036,  # dried rosemary
    11039,  # saffron
    11042,  # cumin
    11048,  # nutmeg
    11050,  # dried tarragon
    11053,  # bay leaves
    11060,  # herbes de Provence, Italian herbs
    11062,  # dried savory
    11063,  # dried dill
    11065,  # vanilla extract
    11068,  # fresh rosemary
    11075,  # cardamom
})

# "frozen", and the Czech "mražený" or "zmražený" in any ending.
_FROZEN: Final = re.compile(r"frozen|z?mražen\w+")
# How an English recipe cuts or measures a food: nothing about what is in it. Not here:
# "mashed" (with butter), "juiced", "seeded" (also bread with seeds), "wedges"
# (of potato they are a product) and "cube" (of stock).
_CUT: Final = frozenset({
    "chopped", "diced", "sliced", "slice", "chunk", "halved", "halve", "quartered", "cubed", "grated", "shredded", "crumbled",
    "peeled", "trimmed", "pitted", "deseeded", "cored", "hulled", "stoned", "shelled", "deveined", "boned", "scored",
    "rinsed", "washed", "scrubbed", "cleaned", "torn", "beaten", "sifted", "melted", "softened", "warmed", "chilled", "cold",
    "finely", "roughly", "thinly", "thickly", "coarsely", "freshly", "lightly", "lengthways", "lengthwise", "diagonally",
    "and", "optional", "divided", "ripe", "firm", "large", "small", "medium", "fine", "pure",
})
_WHAT_FOR: Final = re.compile(
    r"\b(?:for (?:serving|topping|garnish|dusting|greasing|(?:deep.)?frying|brushing|drizzling|sprinkling|the)|to (?:taste|serve|garnish|decorate)"
    r"|plus (?:extra|more)|at room temperature|cut into|fresh or frozen)\b.*"
)
# Words that name a state, and the states of a row they may be left out for: "fresh garlic"
# is the raw "garlic". Without any they are only moved: "beef, minced" is "minced beef".
_STATE: Final[dict[str, frozenset[str]]] = {
    "fresh": frozenset({"raw"}), "raw": frozenset({"raw"}), "uncooked": frozenset({"raw", "dry", "dried"}),
    "dried": frozenset({"dry", "dried"}), "dry": frozenset({"dry", "dried"}), "canned": frozenset({"canned"}),
    "drained": frozenset({"canned", "cooked"}), "cooked": frozenset({"cooked"}), "ground": frozenset({"powder"}),
    "minced": frozenset(), "crushed": frozenset(), "toasted": frozenset(),
}
# Bones for a broth. Not marrow bones, whose marrow is eaten, nor bones "with meat".
_BONES: Final = re.compile(
    r"(?:(?:hovězí|telecí|vepřové|kuřecí|krůtí|jehněčí|kachní) )?(?:kosti|skelety?)(?: na (?:vývar|polévku))?"
    r"|(?:(?:beef|veal|pork|chicken|turkey|lamb|duck|soup|stock) ){1,2}(?:bones|carcass(?:es)?)"
)
_ZERO: Final = NutrientValues(kcal=0.0, kj=0.0, protein=0.0, fat=0.0, carbohydrate=0.0)


def _per_100g(food: Food) -> NutrientValues:
    return NutrientValues(
        kcal=food.kcal, kj=food.kj, protein=food.protein, fat=food.fat, carbohydrate=food.carbohydrate,
    )


def _scaled(values: NutrientValues, factor: float) -> NutrientValues:
    return NutrientValues(
        kcal=values.kcal * factor,
        kj=values.kj * factor,
        protein=values.protein * factor,
        fat=values.fat * factor,
        carbohydrate=values.carbohydrate * factor,
    )


def _total(values: Iterable[NutrientValues]) -> NutrientValues:
    out = _ZERO
    for v in values:
        out = NutrientValues(
            kcal=out.kcal + v.kcal,
            kj=out.kj + v.kj,
            protein=out.protein + v.protein,
            fat=out.fat + v.fat,
            carbohydrate=out.carbohydrate + v.carbohydrate,
        )
    return out


def _state(row: tuple[Alias, Food]) -> str:
    """The row's state, where pasta and noodles that are only called "raw" are dry."""
    return "dry" if row[0].state == "raw" and "dry" in words(row[1].name) else row[0].state


def _as_bought(name: str, ref: NutritionReference) -> tuple[Lang, str] | None:
    """The row of an English name that also says how the food is cut or comes: of "garlic,
    minced" the "minced garlic", of "chickpeas (cooked, drained)" the "cooked chickpeas", of
    "dried red lentils" the "red lentils" if those are dried."""
    named = words(american(_WHAT_FOR.sub("", normalize_key(name))))
    food = [w for w in named if singular(w) not in _CUT and w not in _STATE]
    states = [w for w in named if w in _STATE]
    for left_out in ([], *([w] for w in states), states):
        said = " ".join([*(w for w in states if w not in left_out), *food])
        hit = ref.lookup("en", said) if food else None
        if hit is not None and all(_state(hit) in _STATE[w] for w in left_out):
            return "en", said
    return None


@dataclass(frozen=True)
class _Language:
    english: bool
    czech: bool

    @classmethod
    def of(cls, language: str | None) -> _Language:
        return cls(
            english=is_english_language(language),
            # The app's one language-to-locale map, so a new spelling cannot
            # drift apart from the rest of the Czech handling.
            czech=locale_for_language(language) == "cs",
        )

    def key(self, ing: IngredientAmount, ref: NutritionReference) -> tuple[Lang, str] | None:
        key = self.name_key(ing.name, ing.name_en, ref, spice=ing.is_spice)
        if key is None or ref.lookup(*key) is not None:
            return key
        # Two more tries, here and not in name_key, which also dates fridge
        # items: a frozen pack must not get the fresh food's few days.
        # A fridge item keeps the name it was typed in, on an English plan too.
        if self.english and ref.lookup("cs", key[1]) is not None:
            return "cs", key[1]
        # Only onto a raw food: "frozen yogurt" is ice cream, not yogurt.
        lang, named = key[0], words(key[1])
        thawed = [w for w in named if not _FROZEN.fullmatch(w)]
        hit = ref.lookup(lang, " ".join(thawed)) if len(thawed) < len(named) else None
        if hit is not None and hit[0].state == "raw":
            return lang, " ".join(thawed)
        return (_as_bought(key[1], ref) or key) if lang == "en" else key

    def name_key(
        self, name: str, name_en: str | None, ref: NutritionReference, *, spice: bool = False
    ) -> tuple[Lang, str] | None:
        en = (name_en or "").strip()
        name = without_free_from_label(name)
        # On a Czech plan the Czech name decides when the reviewed Czech index
        # knows it: it is the model's own words, and name_en its translation,
        # which can drop a state or a fat level ("vařené bílé fazole" came
        # back as "white beans"). A spice line keeps name_en: Czech "paprika"
        # is the vegetable in the Czech index, but a spice line means powder.
        if self.czech and not spice and ref.lookup("cs", name) is not None:
            return "cs", name
        if en:
            return "en", en
        if self.english:
            return "en", name
        if self.czech:
            return "cs", name
        return None


# The foods of names the reviewed table lacks, by learned_key: what
# services/learned_foods.py reads from the database. A reviewed row always wins.
Learned = Mapping[tuple[str, str], Food]


def _ingredient(
    ing: IngredientAmount, *, servings: float, lang: _Language, ref: NutritionReference, learned: Learned,
) -> IngredientNutrition:
    key = lang.key(ing, ref)
    base = IngredientNutrition(name=ing.name, grams=ing.quantity_grams, status="not_counted")
    if key is not None and is_water(key[1]):
        return base.model_copy(update={"status": "water"})
    if key is None:
        return base.model_copy(update={"reason": "not_recognised"})
    hit = ref.lookup(*key)
    state: str | None
    if hit is not None:
        alias, food = hit
        state, seasoning = alias.state, alias.seasoning
    elif (match := learned.get(learned_key(*_gap_key(*key, ref)))) is not None and line_fits(ing.name, match.name):
        food, state, seasoning = match, None, _seasons(match)
    else:
        return base.model_copy(update={"reason": "not_in_table"})
    found = base.model_copy(update={
        "alim_code": food.alim_code,
        "off_id": food.id if food.source == "off" else None,
        "usda_id": food.id if food.source == "usda" else None,
        "mvt_id": food.id if food.source == "mvt" else None,
        "label_products": food.products,
        "source_name": food.name,
        "state": state,
        "matched_by_ai": hit is None,
        "confidence": food.confidence,
        "per_100g": _per_100g(food),
    })
    if is_placeholder(ing):
        if seasoning or food.kcal <= LIGHT_KCAL_PER_100G or food.alim_code in BY_THE_PINCH:
            return found.model_copy(update={"status": "seasoning", "contribution": _ZERO})
        return found.model_copy(update={"reason": "amount_not_given"})
    eaten = ing.quantity_grams * food.eaten
    if food.fat >= FRYING_FAT_PER_100G and ing.quantity_grams / servings > FRYING_FAT_GRAMS_PER_SERVING:
        return found.model_copy(update={"reason": "frying_fat"})
    return found.model_copy(update={
        "status": "counted",
        "eaten_grams": eaten if food.eaten < 1 else None,
        "contribution": _scaled(_per_100g(food), eaten / 100),
    })


def _row_source(row: IngredientNutrition) -> FoodSource:
    if row.usda_id is not None:
        return "usda"
    if row.mvt_id is not None:
        return "mvt"
    return "off" if row.off_id is not None else "ciqual"


def is_placeholder(ing: IngredientAmount) -> bool:
    """A 1 g is_spice line: the recipe's "to taste", with no real amount."""
    return ing.is_spice and ing.quantity_grams == PLACEHOLDER_GRAMS


def _is_bones(ing: IngredientAmount) -> bool:
    return any(_BONES.fullmatch(normalize_key(name)) for name in (ing.name, ing.name_en) if name)


def _seasons(food: Food) -> bool:
    """Whether a pinch "to taste" of an unreviewed food adds next to nothing,
    by the bounds every reviewed seasoning row passes
    (tests/test_nutrition_reference.py)."""
    return food.kcal <= 400 and food.fat <= 25 and food.sugars is not None and food.sugars <= 20


def learned_key(lang: str, key: str) -> tuple[str, str]:
    """What a learned name is found by: a missing_key, a Czech one in any word
    order ("vepřové a hovězí mleté" is "hovězí a vepřové mleté")."""
    return lang, (sorted_form("cs", key) if lang == "cs" else key)


def missing_key(
    ing: IngredientAmount, language: str | None, ref: NutritionReference
) -> tuple[Lang, str] | None:
    """The table key of an ingredient that is "not in the table", keyed
    exactly as the endpoint keys it (an English key in its singular, so
    "kales" and "kale" rank together); None for anything else (counted,
    water, unrecognised). The gaps report ranks these."""
    key = _Language.of(language).key(ing, ref)
    if key is None:
        return None
    if is_water(key[1]) or ref.lookup(*key) is not None:
        return None
    return _gap_key(*key, ref)


def _gap_key(lang: Lang, name: str, ref: NutritionReference) -> tuple[Lang, str]:
    name = normalize_key(name)
    if lang == "cs":
        return lang, name
    # A plural the singular rule may not read ("peppers" next to the spice
    # "pepper") is reported as written, never as the row it is not.
    form = english_form(name)
    return lang, (name if ref.lookup("en", form) is not None else form)


def recipe_key(ing: IngredientAmount, language: str | None, ref: NutritionReference) -> tuple[Lang, str] | None:
    """The (index, name) an ingredient is looked up under in a recipe written
    in `language`, chosen exactly as the figures choose it, so cook mode's
    temperature lines and the nutrition panel agree about what an ingredient
    is. None when no index applies."""
    return _Language.of(language).key(ing, ref)


def item_key(
    name: str, name_en: str | None, language: str | None, ref: NutritionReference
) -> tuple[Lang, str] | None:
    """The (index, name) a kitchen item is looked up under: the order
    recipe_key uses for a line that is not a spice, so a scanned "kuřecí prsa"
    and a recipe's "kuřecí prsa" land on the same food, except that "frozen
    peas" stays as named and never takes the fresh food's days. Takes the names, not
    an IngredientAmount, whose 30 kg cap a 40 kg receipt line would fail."""
    return _Language.of(language).name_key(name, name_en, ref)


def reads_czech_first(language: str | None) -> bool:
    """Whether a recipe in `language` is read through the Czech index before
    name_en, as recipe_key reads it."""
    return _Language.of(language).czech


def _dish(
    meal: PlannedMeal, *, day_index: int, meal_index: int, servings: float, by_age: bool,
    lang: _Language, ref: NutritionReference, learned: Learned,
) -> MealNutrition:
    rows = [_ingredient(ing, servings=servings, lang=lang, ref=ref, learned=learned) for ing in meal.ingredients]
    weighed = [
        (ing, row) for ing, row in zip(meal.ingredients, rows, strict=True)
        if row.status != "water" and not is_placeholder(ing) and not _is_bones(ing)
    ]
    denominator = sum(ing.quantity_grams for ing, _ in weighed)
    counted = sum(ing.quantity_grams for ing, row in weighed if row.status == "counted")
    coverage = counted / denominator if denominator > 0 else 0.0
    complete = all(row.status != "not_counted" for row in rows)
    # The tables behind the rows provenance lists, figure or not.
    sources = sorted({_row_source(row) for row in rows if row.status in ("counted", "seasoning")})
    withheld: MealWithheldReason | None = None
    per_serving: NutrientValues | None = None
    if meal.grams_basis is None:
        withheld = "legacy"
    elif coverage < COVERAGE_FLOOR:
        withheld = "coverage"
    else:
        dish_total = _total(row.contribution for row in rows if row.contribution is not None)
        per_serving = _scaled(dish_total, 1 / servings)
    return MealNutrition(
        day_index=day_index,
        meal_index=meal_index,
        per_serving=per_serving,
        withheld_reason=withheld,
        servings=servings,
        by_age=by_age,
        complete=complete,
        coverage=coverage,
        ingredients=rows,
        sources=sources,
    )


def day_nutrition(
    days: Sequence[SingleDayResponse], *, language: str | None, people_count: int, portions: float | None = None,
    ref: NutritionReference, learned: Learned = MappingProxyType({}),
) -> list[DayNutrition]:
    """Per-meal and per-day figures for a plan's days, leftovers credited from
    their source so the batch day is not over-counted and the leftover day not
    shown as zero. ``portions``: MealPlanRequest.portions, when children eat too."""
    lang = _Language.of(language)
    eaten = portions or max(1, people_count)
    # How many leftover meals each dish also feeds: the batch the prompt sized.
    feeds: dict[tuple[int, int], int] = {}
    for meal in (m for day in days for m in day.meals):
        if meal.leftover_of is not None:
            ref_key = (meal.leftover_of.day_index, meal.leftover_of.meal_index)
            feeds[ref_key] = feeds.get(ref_key, 0) + 1
    dishes: dict[tuple[int, int], MealNutrition] = {}
    for d, day in enumerate(days):
        for m, meal in enumerate(day.meals):
            if meal.leftover_of is None:
                dishes[(d, m)] = _dish(
                    meal, day_index=d, meal_index=m,
                    servings=eaten * (1 + feeds.get((d, m), 0)), by_age=portions is not None,
                    lang=lang, ref=ref, learned=learned,
                )
    out: list[DayNutrition] = []
    for d, day in enumerate(days):
        meals: list[MealNutrition] = []
        for m, meal in enumerate(day.meals):
            if meal.leftover_of is None:
                meals.append(dishes[(d, m)])
                continue
            source = dishes.get((meal.leftover_of.day_index, meal.leftover_of.meal_index))
            if source is None:
                meals.append(MealNutrition(
                    day_index=d, meal_index=m, per_serving=None,
                    withheld_reason="leftover_unresolved", servings=eaten,
                    complete=False, coverage=0.0, ingredients=[], leftover_of=meal.leftover_of,
                ))
                continue
            meals.append(source.model_copy(update={
                "day_index": d, "meal_index": m, "ingredients": [], "leftover_of": meal.leftover_of,
            }))
        figures = [meal.per_serving for meal in meals]
        shown = bool(meals) and all(f is not None for f in figures)
        out.append(DayNutrition(
            day_index=d,
            per_person=_total(f for f in figures if f is not None) if shown else None,
            partial=shown and not all(meal.complete for meal in meals),
            meals=meals,
        ))
    return out


def _source() -> SourceAttribution:
    return SourceAttribution(
        name=SOURCE.name, publisher=SOURCE.publisher, published=SOURCE.published, doi=SOURCE.doi,
    )


def unavailable(reason: PlanUnavailableReason) -> PlanNutrition:
    return PlanNutrition(available=False, unavailable_reason=reason, days=[], source=_source())


def plan_nutrition(
    request: MealPlanRequest, days: Sequence[SingleDayResponse], *, people_count: int,
    ref: NutritionReference, learned: Learned = MappingProxyType({}),
) -> PlanNutrition:
    """The whole answer for a planned (not Cook Now) plan. ``request`` is the
    MERGED one (health_consent.stored_request_json): an equal split across an
    adult and infant table means nothing, and a plan whose health data was
    removed may have been built around an infant."""
    if request.health_data_removed:
        return unavailable("health_data_removed")
    if request.youngest == AgeBand.BABY:
        return unavailable("infant")
    return PlanNutrition(
        available=True,
        days=day_nutrition(
            days, language=request.language, people_count=people_count, portions=request.portions, ref=ref, learned=learned,
        ),
        source=_source(),
    )
