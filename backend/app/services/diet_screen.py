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
    prose: bool = False,
) -> list[str]:
    """The ingredients of ``meals`` that ``diets`` leave out, once each.

    Not the steps: "scramble the tofu like eggs" is no egg. ``allowed`` are foods
    somebody chose, the fridge a model was shown or the recipe it rewrites. A food
    without an English name is read by its own: this is no allergy. ``prose``: a
    sentence stands in for an ingredient, where "pancakes" are the dish, not a pack."""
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
        return bool(allergens and screen_meals_for_allergens([alone], allergens, language=language, dish_name=prose))

    return list(dict.fromkeys(
        ing.name for meal in meals for ing in meal.ingredients
        if food_key(ing.name) not in fine and is_off(ing, meal)
    ))


#: Where a wish turns to something else. "Bez masa a slaniny" stays in one piece.
_CLAUSE: Final = re.compile(
    r"[,.;:!?\n]|\b(?=(?:se?|with|ale|but|rad[šs]i|raději|rad[šs]ej|spíše?|jen|jenom|třeba|maybe|rather|instead|just)\b)", re.IGNORECASE,
)
_MEAT = r"(?:m[aä]s[aou]|meat)\b"
_NOT_WANTED = r"(?:nechc\w+|nejím\w*|nejem\w*|nem[aá]m\w* (?:\w+ )?chu[tť]|nem[aá]m\w* rád\w*|(?:don'?t|do not) (?:want|eat|like|feel like)|not in the mood for)"
_FILLER = r"(?:(?:na|žádn\w+|žiadn\w+|dnes\w*|teď|už|v[ůô]bec|jakéhokoli\w*|any) )*"
#: "Bez masa", "nemám chuť na maso", "maso nechci", "bezmasé", "meatless". Not "bez mletého
#: masa" nor "nechci maso z hrnce": that is one meat they do not want.
_NO_MEAT: Final = re.compile(
    rf"\b(?:bez|without|žádn\w+|žiadn\w+|no) {_FILLER}{_MEAT}|"
    rf"\b{_NOT_WANTED} {_FILLER}{_MEAT}(?= *$| (?:a|ani|i|nebo|or|nor|and|dnes\w*|teď|pros[ií]m|please|today|tonight)\b)|"
    rf"^\W*(?:(?:a|hlavně|jinak) )?{_MEAT} {_FILLER}{_NOT_WANTED}|"
    r"\bbezm[aä]s\w+|\bmeat(?:less|[- ]free)\b",
    re.IGNORECASE,
)
_PLANTS: Final = re.compile(r"\b(?:vegetari|(veg[aá]n))\w*", re.IGNORECASE)
#: "Nechci bezmasé", "nemusí být bez masa". Not "nejlépe", and "nechci žádné maso" is no meat.
_NO_NO: Final = re.compile(r"\b(?:ne(?!jl|jr|jv)\w*|nie|not|don'?t|doesn'?t|needn'?t)\b", re.IGNORECASE)


#: "Nemusí to být", "doesn't have to be", said before a diet.
_NEED_NOT: Final = re.compile(
    r"\bnemus\w+\b|\b(?:doesn'?t|don'?t|does not|do not) (?:have|need)\b|\bneedn'?t\b|\bnot necessarily\b", re.IGNORECASE,
)
#: After it only this: "nechci veganské jídlo" is about the dish, "nechci veganský sýr" about one food.
_THE_DISH: Final = re.compile(
    r"(?: (?:j[ií]dlo|jedlo|dnes\w*|už|v[ůô]bec|zase|pros[ií]m|dish|food|meal|today|again|please|at all))*\W*", re.IGNORECASE,
)
#: "Chci i nějaké maso", "tak radši s masem". Not "chci náhražku masa", nor a complaint ("je to zase s masem").
_MEAT_AFTER_ALL: Final = re.compile(
    r"\b(?:chci|chtěl\w*|want|v[ií]ce?|viac|more|přidej|add|(?:klidně|rad[šs]i|raději|rad[šs]ej|actually|rather)(?: i)? (?:s|with)) "
    r"(?:(?:i|nějak\w+|trochu|trochou|some) )*(?:m[aä]s(?:o|a|u|em|om)|meat)\b", re.IGNORECASE,
)


def is_without_meat(wish: str) -> bool:
    """Whether ``wish`` says it outright: "bez masa", not "vegetariánské", which in a list
    of tastes can be one of several."""
    return _NO_MEAT.search(wish) is not None


def takes_a_diet_back(words: str) -> bool:
    """Whether ``words``, said to a dish offered after "bez masa", lift it again:
    "nemusí být bez masa", "nechci bezmasé". When in doubt it holds: a diet kept too
    long costs another no, one dropped puts meat on the plate."""
    for part in re.split(r"[,.;:!?\n]", " ".join(words.split())):
        if found := _NO_MEAT.search(part) or _PLANTS.search(part):
            before = part[:found.start()]
            if _THE_DISH.fullmatch(part[found.end():]) and (
                _NEED_NOT.search(before) or re.search(rf"\b{_NOT_WANTED}(?: \w+)?\W*$", before, re.IGNORECASE)
            ):
                return True
        elif _MEAT_AFTER_ALL.search(part) and not _NO_NO.search(part):
            return True
    return False


def diet_of_a_wish(wish: str, *, language: str | None) -> DietType | None:
    """The diet that one dish made from ``wish`` keeps to: told "bez masa", the model
    still put dried ham into it, twice of two (measured 2026-12-30). None where they
    name such food after all ("bez masa, jen trochu slaniny"), or it is about one
    ingredient ("hamburger s veganským sýrem"). What this misses, the model reads."""
    diet, rest = None, []
    for clause in _CLAUSE.split(" ".join(wish.split())):
        said = _NO_MEAT.search(clause)
        plants = _PLANTS.search(clause) if not re.match(r"(?:se?|with)\b", clause, re.IGNORECASE) else None
        found = said or plants
        if found is None:
            rest.append(clause)
        elif not _NO_NO.search(clause[:found.start()]):
            # Whatever else is in this piece is not wanted either, or is made without meat.
            diet = DietType.VEGAN if plants and plants.group(1) else diet or DietType.VEGETARIAN
    if diet is None:
        return None
    wanted = " ".join(" ".join(rest).split()) or "-"
    alone = PlannedMeal.model_construct(name="", meal_type=MealType.DINNER, steps=[], ingredients=[
        IngredientAmount.model_construct(name=wanted, name_en=wanted, quantity_grams=1),
    ])

    def fits(one: DietType) -> bool:
        return not foods_off_the_diet([alone], [one], language=language)

    if fits(diet):
        return diet
    # "Bez masa, radši losos".
    return DietType.PESCATARIAN if diet == DietType.VEGETARIAN and fits(DietType.PESCATARIAN) else None
