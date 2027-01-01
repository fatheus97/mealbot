"""Chicken or turkey breast cut into pieces is fried in minutes. The model gives it the time of a whole breast.

A cook that had not seen our code found it in 8 of 78 Czech recipes of 2027-01-01: pieces and slices
fried for 10 to 15 minutes, dry and tough. The shorter time comes with the sign that the meat is done.
"""

import re
from collections.abc import Iterable
from typing import Final

from app.models.plan_models import PlannedMeal

_RAW: Final = re.compile(r"(?:kuřec|krůt|kurac|morčac)\w* (?:\w+ )?(?:prs|pŕs|řízk|rezn)|(?:chicken|turkey) (?:\w+ )?breast", re.IGNORECASE)
#: Dark meat gets better with time.
_DARK: Final = re.compile(r"stehn|stehien|křídl|krídl|thigh|drumstick|\bleg|wing", re.IGNORECASE)
_BREAST: Final = r"(?:(?:kuřec|krůt|kurac|morčac)\w* (?:prs|pŕs|plát|kous|nudli|mas|mäs|řízk)|(?:chicken|turkey)\b)"
#: "Na menší kousky", "into strips".
_CUT: Final = re.compile(
    rf"{_BREAST}.*\b(?:na|into) (?:[^\W\d]+(?: a|,)? ){{0,2}}(?:kous|kost|nudli|prouž|pruž|plát|rezan|pieces|cubes|strips|slices|chunks)"
    rf"|\b(?:dice|cube|slice)\b.*{_BREAST}|\b(?:diced|cubed|sliced) {_BREAST}|{_BREAST} (?:strips|cubes|pieces|slices)", re.IGNORECASE,
)
_FRIED: Final = re.compile(r"\b(?:opékejte|opečte|restujte|orestujte|zarestujte|smažte|osmažte|usmažte|osmahněte|opekajte|fry|sear|saut[eé]|cook|brown)\b", re.IGNORECASE)
_THE_MEAT: Final = re.compile(rf"{_BREAST}|\b(?:mas|mäs)[oa]\b|\bmeat\b", re.IGNORECASE)
#: It cooks in something else, or what lies in the pan with it needs longer.
_LONGER: Final = re.compile(
    r"\b(?:troub|rúr|oven|gril|vod[auyě]|vodou|water|vývar|broth|stock|dus[it]|poduste|simmer|cover|poklič|bake|roast"
    r"|brambor|zemiak|potato|batát|mrkv|carrot|celer|zelenin|vegetable|rýž|ryž|rice)", re.IGNORECASE,
)
_MINUTES: Final = re.compile(r"\b(?P<n>\d{1,2})(?: ?(?:-|–|až|to) ?(?P<to>\d{1,2}))?(?= (?:min|minut\w*|minút\w*)\b)", re.IGNORECASE)
_A_SIDE: Final = re.compile(r"z každé strany|z každej strany|(?:na|po) každé straně|na každej strane|(?:per|each|every|a) side", re.IGNORECASE)
_MOST: Final = 8
_MOST_A_SIDE: Final = 4
_SENTENCE: Final = re.compile(r"[^.;]*(?:\.\d[^.;]*)*[.;]?")
_SAYS_DONE: Final = re.compile(r"růžov(?!\w* pepř)|ružov|propeč|prepeč|pink(?! pepper)|cooked through|fully cooked", re.IGNORECASE)
_DONE: Final = {"cz": " Maso už uvnitř nesmí být růžové.", "sk": " Mäso už vnútri nesmie byť ružové.", "en": " No pink may be left inside."}


def fry_pieces_briefly(meals: Iterable[PlannedMeal]) -> None:
    """Eight minutes at most for the pieces, four for each side, in place."""
    for meal in meals:
        foods = "; ".join(ing.name for ing in meal.ingredients)
        if _RAW.search(foods) is None or _DARK.search(foods):
            continue
        cut = False
        for at, step in enumerate(meal.steps):
            told, shorter = "", False
            for said in _SENTENCE.findall(step):
                minutes = _MINUTES.search(said)
                cut = cut or _CUT.search(said[:minutes.start()] if minutes else said) is not None  # not "then slice"
                most = _MOST_A_SIDE if _A_SIDE.search(said) else _MOST
                if cut and minutes and int(minutes["to"] or minutes["n"]) > most and _FRIED.search(said) and _THE_MEAT.search(said) and not _LONGER.search(said):
                    said, shorter = f"{said[:minutes.start()]}{most}{said[minutes.end():]}", True
                told += said
            if shorter:
                done = "" if _SAYS_DONE.search(told) else _DONE["en" if re.search(r"\bminutes\b", told) else "sk" if "minút" in told else "cz"]
                meal.steps[at] = told.rstrip() + done
