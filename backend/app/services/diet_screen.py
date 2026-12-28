"""Whether a finished recipe holds food that one of the diets leaves out.

The prompt says what a diet leaves out, and the fridge a model sees holds nothing
of it (week_outline.eatable). A classic dish still brings its own: 7 of 47 recorded
halal days had wine or bacon in them, 2 of 49 kosher days pancetta or guanciale. So
what the model writes is read once more.

Only the diets people keep out of belief, and that rule a food out by its name
(core/diet_foods.py). Gluten-free and dairy-free are read as strictly as the
allergy (allergen_screen), baby food has a screen of its own (infant_screen), and
how much of a food fits a diet stays with the model.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Final

from app.core.diet_foods import allergens_of, is_off_the_diet
from app.core.dietary import DietType
from app.core.error_copy import ERROR_COPY
from app.core.food_key import food_key
from app.services.allergen_screen import ScreenError, screen_meals_for_allergens

if TYPE_CHECKING:
    from collections.abc import Collection, Sequence

    from app.core.i18n import Locale
    from app.models.plan_models import IngredientAmount, PlannedMeal

_BY_NAME: Final = frozenset({
    DietType.VEGETARIAN, DietType.VEGAN, DietType.PESCATARIAN, DietType.HALAL, DietType.KOSHER,
})
#: "Rostlinné mléko", "egg substitute", "vegetarian Worcestershire sauce": what the
#: word names is not in it.
_INSTEAD_OF_IT: Final = re.compile(
    r"\b(?:rostlinn\w*|rastlinn\w*|veg[aá]n\w*|vegetari[aá]\w*|plant|dairy[- ]free|non[- ]dairy|egg[- ]?less|egg[- ]free|"
    r"substitutes?|replacers?|alternatives?|alternativ[ay]|n[aá]hra(?:žk|d)\w*)\b",
    re.IGNORECASE,
)


class DietScreenError(ScreenError):
    """No answer kept to the diet. Its own text goes to the log and only counts."""

    def __init__(self, foods: Sequence[str]) -> None:
        super().__init__(f"could not generate a meal that keeps to the diet: {len(foods)} hit(s)")

    def user_detail(self, locale: Locale) -> str:
        return ERROR_COPY[locale]["screen_diet_found"]


def read_by_name(diets: Collection[DietType]) -> frozenset[DietType]:
    """The diets a finished recipe is read for here."""
    return _BY_NAME & set(diets)


def foods_off_the_diet(
    meals: Sequence[PlannedMeal], diets: Collection[DietType], *, language: str | None, allowed: Collection[str] = (),
) -> list[str]:
    """The ingredients of ``meals`` that ``diets`` leave out, once each.

    Not the steps: "scramble the tofu like eggs" is no egg. ``allowed`` are foods
    somebody chose, the fridge a model was shown or the recipe it rewrites. A food
    without an English name is read by its own: this is no allergy."""
    kept = read_by_name(diets)
    if not kept:
        return []
    fine = {food_key(name) for name in allowed}
    allergens = sorted(allergens_of(kept))

    def is_off(ing: IngredientAmount, meal: PlannedMeal) -> bool:
        names = (ing.name, ing.name_en or ing.name)
        if any(is_off_the_diet(name, kept) for name in names):
            return True
        if any(_INSTEAD_OF_IT.search(name) for name in names):
            return False
        alone = meal.model_copy(update={"steps": [], "ingredients": [ing.model_copy(update={"name_en": names[1]})]})
        return bool(allergens and screen_meals_for_allergens([alone], allergens, language=language))

    return list(dict.fromkeys(
        ing.name for meal in meals for ing in meal.ingredients
        if food_key(ing.name) not in fine and is_off(ing, meal)
    ))
