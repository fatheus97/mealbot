"""Rice, quinoa and bulgur either drink up their water under a lid or are drained. The model often says neither.

Half of such recipes of 1 January 2027 (13 of 28) ended with "simmer for 15 minutes". A cook called them wet or burnt.
"""

import re
from collections.abc import Iterable
from typing import Final

from app.core.meal_types import MealType
from app.models.plan_models import PlannedMeal

_GRAIN: Final = re.compile(r"rýž[eiy]|ryž[aeiu]|\brice\b(?! (?:vinegar|noodle|flour|cake|paper|milk|drink|wine))|quino|bulgur", re.IGNORECASE)
_RISOTTO: Final = re.compile(r"ri[sz]ot|nákyp|kaše|kaša|pudding|porridge|paella|pilaf", re.IGNORECASE)
_IN_WATER: Final = re.compile(r"\bvod[aouyě]|\bwater\b", re.IGNORECASE)
_COOKED: Final = re.compile(r"(?:\b(?:u|po)?vař|\bvar[ít]|\bboil|\bsimmer|\bcook\b).*?\d+ ?(?:min|hod|hour)", re.IGNORECASE)
_SETTLED: Final = re.compile(
    r"sc[ei][dď]|sl[ei]j|slít|z[cl]e[jď]|drain|pokli|pokriev|poklop|zakry|přikry|prikry|cover|\blid\b|vsák|vstřeb|absor|vypař|polév|soup|\bfluff\b|načechr|nakypř", re.IGNORECASE,
)
#: In one pot with the rest of the dish there is nothing to pour away.
_WITH_MORE: Final = re.compile(r"\bmas[oa]|kuř|hověz|vepř|zelenin|mrkv|cibul|hráš|čočk|chicken|beef|pork|vegetab|carrot|onion|\bpeas?\b|lentil|vývar|broth|stock|tomat|rajč", re.IGNORECASE)
_MEASURED: Final = re.compile(r"(?P<n>\d+(?:[.,]\d+)?) ?(?P<unit>ml|g|l) (?:\w+ ){0,2}(?:vod|water)", re.IGNORECASE)
#: "Zalijte dvojnásobným množstvím vody".
_TWICE: Final = re.compile(r"dvojnásob|dvojitým množ|\b(?:twice|double)\b", re.IGNORECASE)
_SENTENCE: Final = re.compile(r"[^.;]*(?:\.\d[^.;]*)*[.;]?")
#: So much water to one part of grain is gone when it is soft.
_DRUNK_UP: Final = 2.5
_SAYS: Final = {
    "cs": ("Hrnec mějte přikrytý.", "Zbylou vodu slijte."),
    "sk": ("Hrniec majte prikrytý.", "Zvyšnú vodu zlejte."),
    "en": ("Keep the lid on.", "Drain off any water that is left."),
}


def cover_or_drain(meals: Iterable[PlannedMeal]) -> None:
    """Say after the sentence that boils the grain that the lid stays on, or that the rest of the water goes. In place."""
    for meal in meals:
        if meal.meal_type is MealType.SOUP or _RISOTTO.search(meal.name):
            continue
        for n, step in enumerate(meal.steps):
            said = _SENTENCE.findall(step)
            at = next((i for i, sentence in enumerate(said) if _COOKED.search(sentence)), None)
            if at is None or not _GRAIN.search(step) or not _IN_WATER.search(step) or _WITH_MORE.search(step) or _SETTLED.search(" ".join(meal.steps[n:n + 2])):
                continue
            grain = sum(ing.quantity_grams for ing in meal.ingredients if _GRAIN.search(ing.name))
            water = _MEASURED.search(step)
            ml = float(water["n"].replace(",", ".")) * (1000 if water["unit"].lower() == "l" else 1) if water else None
            language = "en" if re.search(r"\bwater\b", step, re.IGNORECASE) else "cs" if re.search("[řěů]", step) else "sk"
            sentence = _SAYS[language][0 if _TWICE.search(step) or ml and grain and ml <= _DRUNK_UP * grain else 1]
            meal.steps[n] = f"{''.join(said[:at + 1]).rstrip().rstrip('.;')}. {sentence}{''.join(said[at + 1:])}"
            break
