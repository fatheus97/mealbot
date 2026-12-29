"""Wrong Czech words the planning model is known to write for the right food.

The model names every ingredient twice, in the plan's language and in English.
Now and then the Czech word is another food: "cizrna" (chickpeas) for celery
root in a potato soup. The English one was right in all eight lines like that
among 2,021 generated ones, so a listed pair gets the Czech word the English
means, in the ingredient and in the steps.

A list of exact pairs on purpose. Looking both names up in the nutrition table
and calling two different foods a mistake flagged 39 of those 2,021 lines, all
of them fine ("chléb" / "bread"), and none of the eight; read more loosely it
still took "mletá červená paprika" / "paprika" for a mistake. Swapping a right
word for a wrong one is worse than what this repairs, so a pair not listed is
left as the model wrote it. Add one when a real plan shows it.
"""

import logging
import re
from collections.abc import Iterable
from typing import Final

from app.models.plan_models import PlannedMeal

logger = logging.getLogger(__name__)

# Nominative, genitive, dative, accusative, instrumental.
_CHICKPEA: Final = ("cizrna", "cizrny", "cizrně", "cizrnu", "cizrnou")
_CELERY: Final = ("celer", "celeru", "celeru", "celer", "celerem")
_DRIED_PEAS: Final = ("hrách", "hrachu", "hrachu", "hrách", "hrachem")
_GREEN_PEAS: Final = ("hrášek", "hrášku", "hrášku", "hrášek", "hráškem")
_SLIPS: Final[dict[tuple[str, str], tuple[tuple[str, ...], tuple[str, ...]]]] = {
    ("cizrna", "celery root"): (_CHICKPEA, _CELERY),
    ("cizrna", "celeriac"): (_CHICKPEA, _CELERY),
    ("cizrna", "celery"): (_CHICKPEA, _CELERY),
    ("cizrna", "onion"): (_CHICKPEA, ("cibule", "cibule", "cibuli", "cibuli", "cibulí")),
    ("cizrna", "parsnip"): (_CHICKPEA, ("pastinák", "pastináku", "pastináku", "pastinák", "pastinákem")),
    ("mletý kadeřávek", "cumin"): (
        ("kadeřávek", "kadeřávku", "kadeřávku", "kadeřávek", "kadeřávkem"),
        ("římský kmín", "římského kmínu", "římskému kmínu", "římský kmín", "římským kmínem"),
    ),
    # Dried peas for green ones. Not for a bare "peas", which says neither.
    ("hrách", "green peas"): (_DRIED_PEAS, _GREEN_PEAS),
    ("hrách mražený", "frozen peas"): (_DRIED_PEAS, _GREEN_PEAS),
    ("mražený hrách", "frozen peas"): (_DRIED_PEAS, _GREEN_PEAS),
    ("mungo", "mango"): (
        ("mungo", "munga", "mungu", "mungo", "mungem"), ("mango", "manga", "mangu", "mango", "mangem"),
    ),
}


def _swap(text: str, wrong: tuple[str, ...], right: tuple[str, ...]) -> str:
    # Only the noun: an adjective keeps its gender ("uvařená celer"), which reads
    # badly but names the right food.
    # Two cases can share a form (genitive and dative "kadeřávku"); the first wins.
    forms = dict(reversed(list(zip(wrong, right, strict=True))))

    def swapped(match: re.Match[str]) -> str:
        word = forms[match[0].lower()]
        return word[0].upper() + word[1:] if match[0][0].isupper() else word

    return re.sub(rf"\b(?:{'|'.join(forms)})\b", swapped, text, flags=re.IGNORECASE)


def correct_czech_slips(meals: Iterable[PlannedMeal]) -> None:
    """Put the right Czech word into the listed ingredients and their steps,
    in place. Run it after the allergen screen, which is to read what the model
    wrote; the new word only says what the English it read said."""
    for meal in meals:
        for ing in meal.ingredients:
            slip = _SLIPS.get((ing.name.strip().lower(), (ing.name_en or "").strip().lower()))
            if slip is None:
                continue
            # Shows whether the list still earns its place. Only listed words, no user text.
            logger.info("Czech slip corrected: %s / %s", slip[0][0], slip[1][0])
            # Beside "cizrna v konzervě" the steps' "cizrna" may be the real one.
            if sum(slip[0][0] in i.name.lower() for i in meal.ingredients) == 1:
                meal.steps = [_swap(step, *slip) for step in meal.steps]
            ing.name = _swap(ing.name, *slip)
