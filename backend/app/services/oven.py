"""A recipe that bakes says first to heat the oven, and how hot. The model forgets it in three of ten."""

import re
from collections.abc import Iterable
from typing import Final

from app.models.plan_models import PlannedMeal

_IN_THE_OVEN: Final = re.compile(r"\b(?:v|ve|do|z) (?:\w+ )?(?:troub[ěyu]|rúr[ye])\b|(?<!dutch )(?<!microwave )\boven\b(?!-?proof)", re.IGNORECASE)
_BAKED: Final = re.compile(r"peč|zapék|zapeč|dopeč|gratin|\bbak(?:e|ing)\b|\broast|\bbroil|\bcook", re.IGNORECASE)
#: Told to heat it, and it is the oven that is heated: "rozehřejte máslo a přelijte do trouby" is not.
#: "V předehřáté troubě" comes too late, it takes ten minutes.
_HEAT_IT: Final = r"(?:předehř|rozehř|vyhř|zahř|rozpal|zapn|nastav|predhr|rozohr|zohr|zahr|vyhr)(?!át[áéýo]|iat[aeyo])"
_HEATED: Final = re.compile(
    rf"\b{_HEAT_IT}\w*(?:(?!\b(?:do|v|ve)\b)[^.;]){{0,30}}?\b(?:troub|rúr)|\b(?:troubu|rúru) (?:\w+ )?{_HEAT_IT}"
    r"|\b(?:pre-?heat|heat|turn on|set)\b(?:(?!\b(?:in|into|aside)\b)[^.;]){0,20}\boven", re.IGNORECASE,
)
_DEGREES: Final = re.compile(r"\b(?P<hot>\d{3}) ?(?:(?:°|stup\w*|degrees) ?(?P<unit>F\b|fahrenheit)?|℃|C\b|(?P<short>F)\b)", re.IGNORECASE)
_IN_OUNCES: Final = re.compile(r"\d ?(?:oz|lbs?|cups?)\b", re.IGNORECASE)
_SWEET: Final = re.compile(r"dort|buchta|bábovk|koláč|sušenk|muffin|perník|štrúdl|závin|cake|cookie|brownie|crumble|biscuit|scone|banana bread", re.IGNORECASE)


def bakes(meal: PlannedMeal) -> str | None:
    """The step that needs the oven."""
    return next((step for step in meal.steps if _IN_THE_OVEN.search(step) and _BAKED.search(step)), None)


def heat_the_oven(meals: Iterable[PlannedMeal]) -> None:
    """Put the missing step first, in place, with the temperature the recipe names further on."""
    for meal in meals:
        baked = bakes(meal)
        if baked is None or any(_HEATED.search(step) for step in meal.steps):
            continue
        sweet = _SWEET.search(meal.name) is not None
        later = meal.steps[meal.steps.index(baked):]
        # Hotter than anything that stands on a stove or in the middle of a roast.
        if named := next((
            match for step in later for match in _DEGREES.finditer(step)
            if int(match["hot"]) >= (250 if match["unit"] or match["short"] else 120)
        ), None):
            hot = f"{named['hot']} °{'F' if named['unit'] or named['short'] else 'C'}"
        elif any(_IN_OUNCES.search(step) for step in meal.steps):
            hot = "350 °F" if sweet else "400 °F"
        else:
            hot = "180 °C" if sweet else "200 °C"
        czech = "troub" in baked.lower()
        meal.steps = [
            f"Předehřejte troubu na {hot}." if czech else f"Predhrejte rúru na {hot}." if "rúr" in baked.lower() else f"Preheat the oven to {hot}.",
            *meal.steps,
        ]
