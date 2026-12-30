"""Whether a finished recipe holds food that one of the diets leaves out.

The prompt says what a diet leaves out, and the fridge a model sees holds nothing
of it (week_outline.eatable). A classic dish still brings its own: 7 of 47 recorded
halal days had wine or bacon in them, 2 of 49 kosher days pancetta or guanciale. So
what the model writes is read once more, and it is asked again for what does not fit.

Not a refusal like an allergen's: after the last try a dish is served as it is. A
model told twice what to leave out and writing it a third time mostly has a word
these lists read wrong, and no plan at all is worse than that. A dish made from
somebody's own words is refused: there the third time is mostly what they wrote.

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
from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.allergen_screen import ScreenError, screen_meals_for_allergens

if TYPE_CHECKING:
    from collections.abc import Collection, Sequence

    from app.core.i18n import Locale

_BY_NAME: Final = frozenset({
    DietType.VEGETARIAN, DietType.VEGAN, DietType.PESCATARIAN, DietType.HALAL, DietType.KOSHER,
})
#: "Rostlinné mléko", "egg substitute", "cashew parmesan": the milk or the egg of the
#: name is not in it. Read for a diet only: an allergy asks for more than a name.
_INSTEAD_OF_IT: Final = re.compile(
    r"\b(?:rostlinn\w*|rastlinn\w*|veg[aá]n\w*|plant|non[- ]dairy|substitutes?|replacers?|alternatives?|alternativ[ay]|n[aá]hra(?:žk|d)\w*|"
    r"(?:tofu|cashew|kešu|almond|mandlov\w*|coconut|kokosov\w*|soya?|sójov\w*|oat|ovesn\w*)(?: (?!(?:with|and|s|se|a)\b)\w+){0,2} "
    r"(?:milk|cream|yogh?urt|cheese|parmesan|ricotta|feta|mozzarella|jogurt\w*|sýr\w*|smetan\w*|parmaz[aá]n\w*)|"
    r"(?:hazelnut|walnut|pistachio|pecan|macadamia) butter|(?:flax(?:seed)?|chia) eggs?|lněn\w* vej\w*|custard powder|pudinkov\w* práš\w*|puding?k? v prášku|mateřsk\w* mlék\w*|breast ?milk|"
    r"(?:těstovin\w*|cestovin\w*) mušl\w*|mušl\w* \(?těstovin\w*|pasta shells|shell pasta|oyster crackers|"
    r"kaviár\w* z lilk\w*|(?:eggplant|aubergine) caviar)\b",
    re.IGNORECASE,
)
#: No meat or fish in it, but maybe milk and eggs.
_VEGETARIAN: Final = re.compile(r"\bvegetari[aá]\w*", re.IGNORECASE)
#: The food itself may be meant after all. "Rostlinná smetana (sójová nebo ovesná)" names only plants.
_OR: Final = re.compile(
    r"\b(?:or|nebo|či|with|s|se) (?!(?:soya?|oat|almond|coconut|rice|cashew|sójov|ovesn|mandlov|kokosov|rýžov|kešu)\w*)", re.IGNORECASE
)


class DietScreenError(ScreenError):
    """This answer did not keep to the diet. It reaches a route only for a dish made
    from somebody's own words; every other caller asks again without a planned dish."""

    def user_detail(self, locale: Locale) -> str:
        return ERROR_COPY[locale]["screen_wish_refused"]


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
        said = " | ".join(names)
        if not _OR.search(said) and (
            _INSTEAD_OF_IT.search(said) or (_VEGETARIAN.search(said) and DietType.VEGAN not in kept)
        ):
            return False
        alone = meal.model_copy(update={"steps": [], "ingredients": [ing.model_copy(update={"name_en": names[1]})]})
        return bool(allergens and screen_meals_for_allergens([alone], allergens, language=language))

    return list(dict.fromkeys(
        ing.name for meal in meals for ing in meal.ingredients
        if food_key(ing.name) not in fine and is_off(ing, meal)
    ))


#: "Bez masa", "meatless". Not "bez mletého masa": that is one meat they do not want.
_NO_MEAT: Final = re.compile(
    r"\b(?:bez|žádn\w+|nechc\w+|nejím\w*|without|no)\s+(?:(?:žádn\w+|jakéhokoli\w*|any)\s+)?(?:m[aä]s[ao]|meat)\b|"
    r"\bbezm[aä]s\w+|\bmeat(?:less|[- ]free)\b",
    re.IGNORECASE,
)
_PLANTS: Final = re.compile(r"\b(?:vegetari|veg[aá]n)\w*", re.IGNORECASE)
_NOT_PLANTS: Final = re.compile(r"\b(?:ne\w*|žádn\w+|not?|don'?t)\b[^,.;!?]{0,20}\b(?:vegetari|veg[aá]n)", re.IGNORECASE)


def diet_of_a_wish(wish: str, *, language: str | None) -> DietType | None:
    """The diet that one dish made from ``wish`` keeps to: told "bez masa", the model
    still put dried ham into it, twice of two (measured 2026-12-30). None where they
    name a meat after all: "bez masa, jen trochu slaniny"."""
    plants = None if _NOT_PLANTS.search(wish) else _PLANTS.search(wish)
    if not plants and not _NO_MEAT.search(wish):
        return None
    rest = _PLANTS.sub(" ", _NO_MEAT.sub(" ", wish)).strip() or "-"
    said = PlannedMeal.model_construct(name="", meal_type=MealType.DINNER, steps=[], ingredients=[
        IngredientAmount.model_construct(name=rest, name_en=rest, quantity_grams=1),
    ])
    if foods_off_the_diet([said], [DietType.PESCATARIAN], language=language):
        return None
    if plants and plants.group().lower().startswith(("vegan", "vegán")):
        return DietType.VEGAN
    # "Bez masa, radši losos".
    fish = foods_off_the_diet([said], [DietType.VEGETARIAN], language=language)
    return DietType.PESCATARIAN if fish else DietType.VEGETARIAN
