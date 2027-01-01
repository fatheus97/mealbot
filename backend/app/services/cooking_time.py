"""The whole time of a recipe, where the model left none for cutting and for water to boil.

Two AIs in the role of a cook timed 120 recorded recipes without seeing the model's figure
(2026-12-31, evals/recordings/times.tsv). It was 4 minutes off on average, and in one of four
short by 5 or more, mostly where the minutes in the steps alone fill the time. A finer estimate
from grams to peel, pots to boil and what cooks side by side did no better than this.
"""

import re
from collections.abc import Iterable
from typing import Final

from app.models.plan_models import PlannedMeal
from app.services.oven import bakes

#: Not "2 minced cloves", nor "3 mint leaves".
_MINUTES: Final = re.compile(
    r"\b(?P<n>\d{1,3}(?:[.,]\d)?)(?: ?(?:-|–|až|to) ?\d{1,3})?[ -](?:more |dalších |ďalších )?(?:min(?:s|utes?|[uú]t\w{0,2})?|(?P<hours>hours?|hod(?:in\w{0,2})?|h))\b", re.IGNORECASE,
)
_BOTH_SIDES: Final = re.compile(r"\b(?:per|each|every|both) sides?\b|z každé strany|z obou stran|z každej strany|každou stranu", re.IGNORECASE)
#: So much of the stated time may the steps fill. More, and nothing is left for the rest of the work.
_FULL: Final = 0.85
#: A toast or a bowl of yogurt needs nothing cut or boiled.
_SHORT: Final = 20
WORK: Final = 5
#: An oven takes so long to get hot.
_HEATING: Final = 10


def minutes_in_steps(meal: PlannedMeal) -> int:
    """All minutes the steps name, one after another. "4 minutes per side" are eight."""
    return sum(map(minutes_in, meal.steps))


def minutes_in(step: str) -> int:
    return sum(
        int(float(match["n"].replace(",", ".")) * (60 if match["hours"] else 1)) * (2 if _BOTH_SIDES.search(step[max(0, match.start() - 24): match.end() + 22]) else 1)
        for match in _MINUTES.finditer(step)
    )


def allow_for_the_work(meals: Iterable[PlannedMeal]) -> None:
    """Five minutes more where the steps fill the stated time, and a time where there is none. A dish from the
    oven takes at least the heating, the baking and the work. In place."""
    for meal in meals:
        cooking = minutes_in_steps(meal)
        if meal.total_time_minutes is None:
            meal.total_time_minutes = min(600, -(-(cooking + WORK) // 5) * 5) if cooking else None
        elif meal.total_time_minutes >= _SHORT and cooking >= _FULL * meal.total_time_minutes:
            meal.total_time_minutes = min(600, meal.total_time_minutes + WORK)
        if meal.total_time_minutes is not None and (baked := bakes(meal)):
            meal.total_time_minutes = max(meal.total_time_minutes, min(600, -(-(_HEATING + minutes_in(baked) + WORK) // 5) * 5))
