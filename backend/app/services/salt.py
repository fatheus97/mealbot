"""A dish with broth or soy sauce has its salt already. The model adds a teaspoon more.

Grams of salt in 100 g are the American table's (USDA FoodData Central, SR Legacy, sodium times 2.54).
"""

import re
from collections.abc import Iterable
from typing import Final

from app.core.meal_types import MAIN_MEALS
from app.models.plan_models import PlannedMeal

_SALT: Final = re.compile(r"(?:\w+ )?(?:sůl|soľ|salt)", re.IGNORECASE)
_UNSALTED: Final = re.compile(r"nesolen|neslan|bez soli|unsalted|no.salt|low.(?:sodium|salt)|reduced.(?:sodium|salt)|snížen", re.IGNORECASE)
#: The first that fits counts. Broth is the one from a carton or a cube with water, not the powder.
#: Only what the whole pot tastes of: sausages next to potatoes do not salt the potatoes.
_SALTY: Final = tuple((re.compile(names, re.IGNORECASE), share) for names, share in (
    (r"\bs[oó]j\w* omáč|\bsoy sauce|\btamari|\bshoyu", 0.14),
    (r"rybí omáč|fish sauce", 0.2),
    (r"ústřicov\w* omáč|oyster sauce", 0.07),
    (r"\bmiso\b", 0.09),
    (r"bujón|bouillon|stock cube|kostk\w* (?:\w+ )?vývar|vývar\w* (?:v prášku|v kostce|kostk)|(?:broth|stock) powder", 0.6),
    (r"vývar|\bbroth\b|\bstock\b", 0.008),
))
_SPOON: Final = re.compile(
    r"(?P<cz>(?:půl|čtvrt|\d+(?:,\d)?) lžičk(?P<case>u|y|ou|ami)|(?:pol|štvrť|\d+(?:,\d)?) lyžičk(?P<sk>u|y|ou|ami)) soli\b"
    r"|(?P<en>(?:half a teaspoon|(?:a )?quarter teaspoon|(?:\d+(?:\.\d)?|a|one) teaspoons?) of) (?=(?:\w+ ){0,2}salt\b)", re.IGNORECASE,
)
_PINCH: Final = re.compile(r"(?P<two>2 )?(?:(?P<cz>špet\w+)|(?P<sk>štip\w+)|(?P<en>pinch(?:es)?))(?: soli\b| of (?:\w+ )?salt\b)", re.IGNORECASE)
_IN_WATER: Final = re.compile(r"\bvod[auyě]|\bvodou|\bwater", re.IGNORECASE)
_SERVES: Final = re.compile(r"(?:serve|ladle|garnish|plate|divide|spoon|podávejte|podávajte|rozdělte|rozdeľte|nalijte do (?:misek|misiek|talířů)|dobrou chuť|dobrú chuť)\b", re.IGNORECASE)
_TASTED: Final = re.compile(r"ochutn|dle chuti|podle chuti|podľa chuti|\btaste\b", re.IGNORECASE)
_SWEET: Final = re.compile(r"\b(?:cukr(?!ov[áéýo]\w* (?:kukuřic|hrách|hráš|řep))\w*|sugar(?! (?:snap|pea|beet))|med|medu|džem\w*|kaka\w+|čokolád\w*|javor\w*|honey|jam|cocoa|chocolate|maple)\b", re.IGNORECASE)
#: Above this share of the weight the sugar makes a dish sweet; below it, it is in the cabbage.
_SWEET_DISH: Final = 0.03
_SENTENCE: Final = re.compile(r"[^.;]*(?:\.\d[^.;]*)*[.;]?")
#: A pinch is half a gram, in teaspoons.
_PINCHED: Final = 0.5 / 6
_TO_TASTE: Final = {
    "cz": "Jídlo ochutnejte a podle potřeby dosolte.",
    "sk": "Jedlo ochutnajte a podľa potreby dosoľte.",
    "en": "Taste the dish and add salt if it needs any.",
}


def salt_to_taste(meals: Iterable[PlannedMeal]) -> None:
    """Where broth, soy sauce and the like bring at least as much salt as the recipe adds, the
    teaspoons become a pinch and the last step says to add salt to taste. In place. What goes into the
    water for rice and pasta stays."""
    for meal in meals:
        added = sum(ing.quantity_grams for ing in meal.ingredients if _SALT.fullmatch(ing.name.strip()))
        if not added or in_broth_and_sauces(meal) < added:
            continue
        before = after = 0.0
        language = ""
        steps = []
        for step in meal.steps:
            told = ""
            for sentence in _SENTENCE.findall(step):
                pinches = sum(2 if pinch["two"] else 1 for pinch in _PINCH.finditer(sentence)) * _PINCHED
                before += pinches
                after += pinches
                for spoon in _SPOON.finditer(sentence):
                    before += _teaspoons(spoon[0])
                    after += _teaspoons(spoon[0]) if _IN_WATER.search(sentence) else _PINCHED
                    if not _IN_WATER.search(sentence):
                        language = "en" if spoon["en"] else "sk" if spoon["sk"] else "cz"
                told += sentence if _IN_WATER.search(sentence) else _SPOON.sub(_a_pinch, sentence)
            steps.append(told)
        if not language:
            continue
        meal.steps = _tasted(steps, language)
        for ing in meal.ingredients:
            if _SALT.fullmatch(ing.name.strip()):
                ing.quantity_grams = min(ing.quantity_grams, max(0.5, round(ing.quantity_grams * after / before, 1)))


def taste_a_main(meals: Iterable[PlannedMeal]) -> None:
    """A savoury lunch or dinner with salt in it is tasted at the end, in place: a level quarter of a
    teaspoon is right for eggs and toast and little for a pound of potatoes."""
    for meal in meals:
        said = " ".join(meal.steps)
        sugar = sum(ing.quantity_grams for ing in meal.ingredients if _SWEET.search(ing.name))
        sweet = sugar > _SWEET_DISH * sum(ing.quantity_grams for ing in meal.ingredients)
        if meal.meal_type not in MAIN_MEALS or _TASTED.search(said) or sweet:
            continue
        if amount := _SPOON.search(said) or _PINCH.search(said):
            meal.steps = _tasted(meal.steps, "en" if amount["en"] else "sk" if amount["sk"] else "cz")


def _tasted(steps: list[str], language: str) -> list[str]:
    """Before the plates, not after them, where the last step only serves."""
    *cooked, last = steps if len(steps) > 1 and _SERVES.match(steps[-1]) else [*steps, ""]
    return [*cooked[:-1], f"{cooked[-1].rstrip().rstrip('.!')}. {_TO_TASTE[language]}", *([last] if last else [])]


def in_broth_and_sauces(meal: PlannedMeal) -> float:
    """Grams of salt the broth and the sauces of a dish bring along."""
    return sum(
        ing.quantity_grams * next((share for names, share in _SALTY if names.search(ing.name)), 0.0)
        for ing in meal.ingredients if not _UNSALTED.search(ing.name)
    )


def _teaspoons(said: str) -> float:
    number = re.match(r"\d+(?:[.,]\d)?", said)
    if number:
        return float(number[0].replace(",", "."))
    return 0.5 if re.match(r"půl|pol|half", said, re.IGNORECASE) else 0.25 if re.match(r"čtvrt|štvrť|(?:a )?quarter", said, re.IGNORECASE) else 1.0


def _a_pinch(spoon: re.Match[str]) -> str:
    if spoon["en"]:
        return "a pinch of "
    word, case = ("špetk", spoon["case"]) if spoon["case"] else ("štipk", spoon["sk"])
    return f"{word}{'ou' if case in ('ou', 'ami') else 'u'} soli"
