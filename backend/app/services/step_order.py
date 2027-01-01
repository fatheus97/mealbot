"""Pasta that is drained first lies cold in a lump by the time its sauce is done."""

import re
from collections.abc import Iterable, Sequence
from typing import Final

from app.models.plan_models import PlannedMeal
from app.services.cooking_time import minutes_in

_PASTA: Final = re.compile(
    r"\b(?:těstov|cestov|špaget|špagiet|nudl|rezanc|makar[oó]n|rýž|ryž|pasta|spaghetti|noodles|macaroni|penne|fusilli|linguine|tagliatelle|fettuccine|orzo|rice)", re.IGNORECASE,
)
_BOILED: Final = re.compile(r"\b(?:boil|cook|simmer|u?vařte|u?varte)", re.IGNORECASE)
_DRAINED: Final = re.compile(r"\bsc[ei][dď]|\bsl[ei]j|\bzceď|\bdrain", re.IGNORECASE)
#: What keeps hot under a lid. Fried, grilled and baked food does not wait for the pasta. What was fried
#: before the sauce is in it by then, and after it may come only the basil or the tuna (``_TO_FINISH`` minutes).
_SAUCE: Final = re.compile(r"\bsimmer|\b(?:po)?duste|\bpovař|\bpovar|\bvařte|\bvarte", re.IGNORECASE)
_CRISP: Final = re.compile(r"\b(?:grill|bake|roast|fry|sear|steam|grilu|peč|upeč|smaž|opék|opek)", re.IGNORECASE)
_TIED: Final = re.compile(r"^(?:meanwhile|while|in the meantime|mezitím|zatímco|medzitým)|(?:pasta|cooking|starchy) water|vod\w* z (?:těstovin|cestovin|vaření|varenia|nudlí)|\boven\b|\btroub|\brúr", re.IGNORECASE)
_AT_ONCE: Final = re.compile(r"^(?:meanwhile|in the meantime|mezitím|medzitým)", re.IGNORECASE)
_TOO_LONG: Final = 10
_TO_FINISH: Final = 3


def sauce_before_pasta(meals: Iterable[PlannedMeal]) -> None:
    """Move the step that boils and drains pasta, noodles or rice behind its sauce, in place, when they
    would wait ten minutes or longer."""
    for meal in meals:
        boiled, used = _pasta(meal.steps)
        between = meal.steps[boiled + 1:used]
        sauce = max((n for n, step in enumerate(between) if _SAUCE.search(step)), default=len(between))
        if (
            sum(map(minutes_in, between)) >= _TOO_LONG and sauce < len(between)
            and sum(map(minutes_in, between[sauce + 1:])) <= _TO_FINISH
            and not any(_CRISP.search(step) for step in between[sauce:])
            and not any(_TIED.search(step) for step in (meal.steps[boiled], *between))
        ):
            after = boiled + sauce + 2
            meal.steps = [*meal.steps[:boiled], *meal.steps[boiled + 1:after], meal.steps[boiled], *meal.steps[after:]]


def pasta_waits(meal: PlannedMeal) -> int | None:
    """How many minutes drained pasta, noodles or rice wait for the rest. None where nothing is drained.
    What is done "meanwhile" is done while it boils, however much follows it: a rough count."""
    boiled, used = _pasta(meal.steps)
    between = meal.steps[boiled + 1:used]
    boiling = minutes_in(meal.steps[boiled]) if between and _AT_ONCE.search(between[0]) else 0
    return max(0, sum(map(minutes_in, between)) - boiling) if used else None


def _pasta(steps: Sequence[str]) -> tuple[int, int]:
    """The step that boils and drains it and the next one that names it, (0, 0) without them."""
    for n, step in enumerate(steps):
        if (name := _PASTA.search(step)) and _BOILED.search(step) and _DRAINED.search(step):
            return next(((n, k) for k in range(n + 1, len(steps)) if name[0].lower() in steps[k].lower()), (0, 0))
    return 0, 0
