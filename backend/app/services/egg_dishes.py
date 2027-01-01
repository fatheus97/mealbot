"""Scrambled eggs and omelettes get two eggs a head.

The model cracks two for two people, and both cooks who read its recipes in January 2027 asked who
should be full of that. Only where eggs are the dish: not next to meat, fish, beans or curd cheese,
nor one egg on a toast.
"""

import re
from collections.abc import Iterable, Sequence
from typing import Final

from app.core.ages import AgeBand
from app.models.plan_models import PlannedMeal
from app.services.recipe_wording import EGG_GRAMS, is_egg

EGG_DISH: Final = re.compile(r"\b(?:omelet|scrambled egg|m[ií]chan\w+ (?:vaj|vej)|miešan\w+ (?:vaj|vej)|vaječin|praženic)", re.IGNORECASE)
#: Food that fills like the eggs, by the gram a head from which it does.
_FILLS: Final = re.compile(
    r"\b(?:chicken|beef|pork|turkey|mince|meat|ham|bacon|sausage|chorizo|salami|fish|salmon|cod|tuna|trout|mackerel|shrimp|prawn|tofu|tempeh|curd|cottage|ricotta|bean|lentil|chickpea"
    r"|kuřec|kurac|hověz|hovädz|vepř|bravč|krůt|mor[čk]ac|maso|mäso|šunk|slanin|párk|klobás|salám|ryb|losos|tresk|tuňák|tuniak|pstruh|makrel|krevet|tvaroh|fazol|fazuľ|čočk|šošov|cizrn|cícer)",
    re.IGNORECASE,
)
_FILLING: Final = 40
_A_HEAD: Final = 2
_EGGS: Final = re.compile(r"\b(?:egg|vejc|vajec|vajc|vajíč|vaječ|omelet)", re.IGNORECASE)
_COUNT: Final = re.compile(r"(?<![\w.,/–-])(?P<count>\d{1,2})(?P<size> (?:large |medium |fresh |whole )?)(?P<eggs>eggs?|vejce|vajec|vajcia|vajíčka)\b", re.IGNORECASE)
_BY_HALVES: Final = re.compile(r"\b(?:both|each egg|obě|obidve|každé vejce|zbyl|zbýv|remaining|the rest)", re.IGNORECASE)
_AFTER_OF: Final = re.compile(r"\b(?:z|ze|zo|do|od|of)\s*$", re.IGNORECASE)


def enough_eggs(meals: Sequence[PlannedMeal], people: Sequence[float], youngest: AgeBand | None) -> None:
    """Two eggs for each of the ``people`` who eat a dish of eggs, in its list and its steps, in place, after ``tidy_wording``
    (it counts eggs by the piece). ``people``: for each meal, a small child as the part of a portion it eats; 0 where the
    food at home sets the amounts."""
    if len(people) != len(meals) or youngest is AgeBand.BABY:
        return
    for meal, heads in zip(meals, people, strict=True):
        eggs = [ing for ing in meal.ingredients if is_egg(ing.canonical_name or ing.name_en or ing.name)]
        beside = sum(ing.quantity_grams for ing in meal.ingredients if _FILLS.search(ing.name))
        said = [found for step in meal.steps for found in _COUNT.finditer(step)]
        if not EGG_DISH.search(meal.name) or len(eggs) != 1 or len(said) != 1 or beside >= _FILLING * heads:
            continue
        have, want, found = round(eggs[0].quantity_grams / EGG_GRAMS), round(_A_HEAD * heads), said[0]
        if (
            not 0.8 * heads <= have < 1.5 * heads or int(found["count"]) != have
            or _AFTER_OF.search(found.string[:found.start()]) or any(_BY_HALVES.search(step) for step in _with_eggs(meal.steps))
        ):
            continue
        eggs[0].quantity_grams = float(EGG_GRAMS * want)
        meal.steps = [_COUNT.sub(rf"{want}\g<size>{_form(found['eggs'], want)}", step) for step in meal.steps]  # said once


def speaks_of_eggs(said: str) -> bool:
    return _EGGS.search(said) is not None


def _with_eggs(steps: Iterable[str]) -> list[str]:
    return [step for step in steps if speaks_of_eggs(step)]


def _form(said: str, count: int) -> str:
    word = said.lower()
    if word.startswith("egg"):
        return "eggs"
    if word == "vajíčka":
        return "vajíček" if count > 4 else word
    if word == "vajcia":
        return "vajec" if count > 4 else word
    return "vajec" if count > 4 else "vejce"
