"""How many meals the food at home is enough for, for "only from what I have".

A plan made only from the fridge promised nine dishes from a bag of potatoes and
six eggs: the first days ate it all and the last ones got "potato soup" without
potatoes (measured 2026-12-28). This says beforehand how far the food goes.

A rough count on purpose, and on the generous side: it knows nothing of diets,
allergies or what goes together, and the form lets a person plan anyway. A meal
is two helpings of two different foods for everyone, and one of them is more
than a side: ten kilos of flour are no meal, nor is rice with couscous, nor a jar
of mustard.

Energy comes from the Ciqual rows alone. An Open Food Facts value is for display
only (docs/nutrition-design.md), so such a food counts as one nobody knows.
"""

import re
from collections.abc import Sequence
from functools import lru_cache
from typing import Final

from app.core.ages import AgeBand
from app.core.food_key import food_key
from app.core.nutrition_reference import Alias, Food, nutrition_reference
from app.models.plan_models import (
    MAX_TRIED,
    IngredientAmount,
    MealPlanRequest,
    PlannedMeal,
    StockItemDTO,
    TriedDish,
)
from app.services.nutrition import item_key

#: One helping is this much energy, about half of a modest lunch, but never more
#: than this much on the plate: nobody eats a kilo of tomatoes for it.
_HELPING_KCAL: Final = 250
_MOST_GRAMS: Final = 250
#: A food the table does not know.
_UNKNOWN_GRAMS: Final = 150
_UNKNOWN_PROTEIN: Final = 10
_HELPINGS_PER_MEAL: Final = 2
#: What the figures cannot tell from food: sauces, drinks, what goes in by the
#: spoon, and fats under names the table lacks.
# ponytail: Czech, Slovak and English stems; another language counts a jar too many.
_BESIDE_A_DISH: Final = re.compile(
    r"\b(?:(?:kečup|ketchup|hořčic|horčic|mustard|worcest|tabasc|oc(?:et|ot)|vinegar|olej|limon[áa]d|lemonade|džus|juice|"
    r"sirup|syrup|droždí|yeast|citron|citrón|lemon|limet|česnek|cesnak|garlic|zázvor|ginger|káv|coffee|čaj)\w*|"
    r"(?:s[oó]j\w* om[aá]č\w*|soy(?: sauce)?|oils?|sůl|sol|soľ|sol[ií]|salt|tea|vod[ay]|water|[kc]ol[ay]|pivo?|beer|"
    r"víno?|wine|limes?)\b)",
    re.IGNORECASE,
)
#: "Chicken with garlic" is chicken: what stands after these words is beside it.
_BESIDE_IT: Final = re.compile(r"\s+(?:se?|so|v[eo]?|na|z|with|in|on)\s.*", re.IGNORECASE)
#: Milk and what stands in for it: porridge needs a certain amount, but there is
#: no meal of it.
_MILK: Final = re.compile(r"\b(?:ml[eéi]{1,2}k|milk|nápoj|drink)", re.IGNORECASE)
#: Goes into dishes of every kind, and no dish is built on it: broth, and the
#: cheese grated over the plate, which has more protein than the bacon under it.
_FOR_TASTE: Final = re.compile(
    r"\b(?:v[ýy]var\w*|buj[oó]n\w*|broth|stock|parm\w*|grana?|pecorino|italsk\w+ typ\w*|italian-style)\b", re.IGNORECASE,
)
#: Nobody plans more than a week of eight meals a day.
_MOST_MEALS: Final = 56
#: A food with less energy than this in 100 g is a vegetable or a fruit, and a
#: dish of several foods has this much of it a head.
_VEGETABLE_KCAL: Final = 60
_VEGETABLE_GRAMS: Final = 120
#: Rice, bread, potatoes: the parts of the energy that tell them from fruit
#: (sweet), pulses (protein) and the rest.
_STARCH_CARBOHYDRATE: Final = 0.55
_STARCH_SUGARS: Final = 0.25
_STARCH_PROTEIN: Final = 0.2
#: How much of a helping a dish of several foods takes of each.
_DISH_PART: Final = 0.6


def _makes_a_dish(food: Food) -> bool:
    """Oil, sugar, honey, coffee and wine go with a dish and are none."""
    return food.fat < 60 and (food.sugars or 0) < 50 and food.kcal >= 5 and not (food.alcohol or 0)


@lru_cache(maxsize=4096)
def helping_grams(name: str, language: str | None) -> float | None:
    """What one person eats of the food in one dish, in the grams the fridge
    counts; None for what makes no dish."""
    kcal = _kcal(name, language)
    if kcal is None:
        return _UNKNOWN_GRAMS
    return min(_MOST_GRAMS, _HELPING_KCAL / kcal * 100) if kcal else None


def portion_grams(name: str, language: str | None, *, alone: bool = False) -> float:
    """What one person gets of a food in a dish of several, for one that makes a
    dish: a helping, of a vegetable less; ``alone`` it is the whole meal."""
    helping = helping_grams(name, language) or 0.0
    if alone:
        return 2 * helping
    return min(helping, _VEGETABLE_GRAMS) if is_vegetable(name, language) else helping


def english_name(name: str, language: str | None) -> str:
    """What Ciqual calls a food in English; the name itself where it is not from
    there. For checks that read English only: the American names say too much
    ("Graham crackers, plain or honey")."""
    hit = _in_the_table(name, language)
    return hit[1].name if hit and hit[1].source == "ciqual" else name


def is_milk(name: str) -> bool:
    return _MILK.search(name) is not None


def is_vegetable(name: str, language: str | None) -> bool:
    return 0 < (_kcal(name, language) or 0) < _VEGETABLE_KCAL and not is_milk(name)


@lru_cache(maxsize=4096)
def is_starch(name: str, language: str | None) -> bool:
    """Whether a food is a side, which makes no lunch without another food."""
    hit = _in_the_table(name, language)
    if hit is None or hit[1].kcal < _VEGETABLE_KCAL:
        return False
    food = hit[1]
    return (
        food.carbohydrate * 4 >= _STARCH_CARBOHYDRATE * food.kcal
        and (food.sugars or 0) * 4 < _STARCH_SUGARS * food.kcal
        and food.protein * 4 < _STARCH_PROTEIN * food.kcal
    )


def makes_a_main(name: str, language: str | None) -> bool:
    """Whether a lunch or a dinner can be built on the food: no side, vegetable,
    milk, broth or seasoning."""
    return helping_grams(name, language) is not None and not (
        is_starch(name, language) or is_vegetable(name, language) or is_milk(name) or _FOR_TASTE.search(name)
    )


def turned_down(meal: PlannedMeal, language: str | None) -> list[TriedDish]:
    """``tried`` of the meal that takes the place of this one."""
    return [*meal.tried, made_as(meal, language)][-MAX_TRIED:]


def made_as(meal: PlannedMeal, language: str | None) -> TriedDish:
    """A dish by its name and its foods, first the one it is built on: that which
    brings the most protein, the eggs of a pan of vegetables. That of its side
    counts half, so it is the ham of a pasta with ham, and the pasta where there
    is nothing but tomatoes with it."""
    foods = sorted(
        (i for i in meal.ingredients if not i.is_spice and helping_grams(i.name, language) is not None),
        key=lambda i: -i.quantity_grams,
    )

    def protein(food: IngredientAmount) -> float:
        if is_milk(food.name) or _FOR_TASTE.search(food.name):
            return 0.0
        hit = _in_the_table(food.name, language)
        side = 0.5 if is_starch(food.name, language) else 1
        return food.quantity_grams * (hit[1].protein if hit else _UNKNOWN_PROTEIN) * side

    main = max(foods, key=protein, default=None)
    names = [i.name for i in ([main] if main else []) + [i for i in foods if i is not main]]
    return TriedDish(name=meal.name[:200], foods=names[:4])


def _in_the_table(name: str, language: str | None) -> tuple[Alias, Food] | None:
    ref = nutrition_reference()
    key = item_key(name, None, language, ref)
    hit = ref.lookup(*key) if key is not None else None
    return hit if hit is not None and hit[1].source != "off" else None


@lru_cache(maxsize=4096)
def _kcal(name: str, language: str | None) -> float | None:
    """In 100 g; 0 = goes with a dish and makes none, None = nobody knows."""
    food = _BESIDE_IT.sub("", " ".join(name.split()))
    if _BESIDE_A_DISH.match(food) or _BESIDE_A_DISH.search(food.rsplit(" ", 1)[-1]):
        return 0.0
    hit = _in_the_table(name, language)
    if hit is None:
        return None
    alias, row = hit
    return 0.0 if alias.seasoning or not _makes_a_dish(row) else row.kcal


def main_dishes(name: str, grams: float, people: int, language: str | None) -> int | None:
    """In how many dishes ``grams`` of a food can be a main one. None = it only
    goes with a dish."""
    helping = helping_grams(name, language)
    return None if helping is None else round(grams / (_DISH_PART * helping * people))


def meals_at_home(stock: Sequence[StockItemDTO], people: int, language: str | None) -> int:
    """How many meals for ``people`` the stock is enough for."""
    helpings: dict[str, float] = {}
    sides: set[str] = set()
    for item in stock:
        grams = helping_grams(item.name, language)
        if grams is not None and not is_milk(item.name):
            key = food_key(item.name)
            helpings[key] = helpings.get(key, 0) + item.quantity_grams / grams
            if is_starch(item.name, language):
                sides.add(key)
    meals = 0
    while meals < _MOST_MEALS:
        plates = (meals + 1) * people
        # One food at most once in a meal, however much of it there is.
        served = {key: min(have, plates) for key, have in helpings.items()}
        more_than_sides = sum(have for key, have in served.items() if key not in sides)
        if sum(served.values()) < plates * _HELPINGS_PER_MEAL or more_than_sides < plates:
            break
        meals += 1
    return meals


def not_enough_for(
    req: MealPlanRequest, stock: Sequence[StockItemDTO], portions: Sequence[int],
) -> list[int]:
    """Which lunches and dinners, by their place in ``portions`` (how many meals each
    is cooked for), ``stock`` is not enough for. Told nothing, the model builds them on
    the few foods on the list: with five of them, 1 of 20 had meat or fish (measured
    2026-12-28), with an empty fridge 15 of 15, so an empty one needs no telling. The
    helpings are those of adults. Breakfasts are left out on purpose: they rarely take
    the food of a dinner, and one mark too few costs less than buying what is at home."""
    if not stock or req.youngest == AgeBand.BABY:
        return []
    left = meals_at_home(stock, req.people_count, req.language)
    return [n for n, meals in enumerate(portions) if (left := left - meals) < 0]
