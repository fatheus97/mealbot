"""How many meals the food at home is enough for, for "only from what I have".

A plan made only from the fridge promised nine dishes from a bag of potatoes and
six eggs: the first days ate it all and the last ones got "potato soup" without
potatoes (measured 2026-12-28). This says beforehand how far the food goes.

A rough count on purpose, and on the generous side: it knows nothing of diets,
allergies or what goes together, and the form lets a person plan anyway. A meal
is two helpings of two different foods for everyone, so ten kilos of flour are
no meal, and neither is a jar of mustard.

Energy comes from the Ciqual rows alone. An Open Food Facts value is for display
only (docs/nutrition-design.md), so such a food counts as one nobody knows.
"""

import re
from collections.abc import Sequence
from functools import lru_cache
from typing import Final

from app.core.food_key import food_key
from app.core.nutrition_reference import Food, nutrition_reference
from app.models.plan_models import StockItemDTO
from app.services.nutrition import item_key

#: One helping is this much energy, about half of a modest lunch, but never more
#: than this much on the plate: nobody eats a kilo of tomatoes for it.
_HELPING_KCAL: Final = 250
_MOST_GRAMS: Final = 250
#: A food the table does not know.
_UNKNOWN_GRAMS: Final = 150
_HELPINGS_PER_MEAL: Final = 2
#: What the figures cannot tell from food: sauces, drinks, what goes in by the
#: spoon, and fats under names the table lacks.
# ponytail: Czech, Slovak and English stems; another language counts a jar too many.
_BESIDE_A_DISH: Final = re.compile(
    r"\b(?:kečup|ketchup|hořčic|horčic|mustard|soj|sój|soy|worcest|tabasc|oc(?:et|ot)|vinegar|olej|oil|sůl|sol|salt|"
    r"káv|coffee|čaj|tea|vod[ay]|water|[kc]ol[ay]|limon[áa]d|lemonade|džus|juice|sirup|syrup|piv|beer|vín|wine|droždí|yeast|"
    r"citron|citrón|lemon|limet|lime|česnek|cesnak|garlic|zázvor|ginger)\w*",
    re.IGNORECASE,
)
#: Nobody plans more than a week of eight meals a day.
_MOST_MEALS: Final = 56


def _makes_a_dish(food: Food) -> bool:
    """Oil, sugar, honey, coffee and wine go with a dish and are none."""
    return food.fat < 60 and (food.sugars or 0) < 50 and food.kcal >= 5 and not (food.alcohol or 0)


@lru_cache(maxsize=4096)
def helping_grams(name: str, language: str | None) -> float | None:
    """What one person eats of the food in one dish, in the grams the fridge
    counts; None for what makes no dish."""
    if _BESIDE_A_DISH.match(name.strip()) or _BESIDE_A_DISH.search(name.strip().rsplit(" ", 1)[-1]):
        return None
    ref = nutrition_reference()
    key = item_key(name, None, language, ref)
    hit = ref.lookup(*key) if key is not None else None
    if hit is None or hit[1].source != "ciqual":
        return _UNKNOWN_GRAMS
    alias, food = hit
    if alias.seasoning or not _makes_a_dish(food):
        return None
    return min(_MOST_GRAMS, _HELPING_KCAL / food.kcal * 100)


def meals_at_home(stock: Sequence[StockItemDTO], people: int, language: str | None) -> int:
    """How many meals for ``people`` the stock is enough for."""
    helpings: dict[str, float] = {}
    for item in stock:
        grams = helping_grams(item.name, language)
        if grams is not None:
            key = food_key(item.name)
            helpings[key] = helpings.get(key, 0) + item.quantity_grams / grams
    meals = 0
    while meals < _MOST_MEALS:
        plates = (meals + 1) * people
        # One food at most once in a meal, however much of it there is.
        if sum(min(have, plates) for have in helpings.values()) < plates * _HELPINGS_PER_MEAL:
            break
        meals += 1
    return meals
