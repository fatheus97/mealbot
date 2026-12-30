"""Dried pulses in the fridge list, told to the model for what they are.

"Hrách" is the dried pea and "hrášek" the green one, one letter apart and one
word in English. The model read "hrách: 500 g" as green peas and put 100 g of it
into an omelette for asparagus. Fazole and fazolky are the same trap, and any
dried pulse is wrong in a dish that does not boil it.

Only a name made of nothing but the words below is called dried: a tin, a
frozen bag, "vařená čočka" or "hrachová mouka" is something else.
"""

import re
from collections.abc import Iterable
from typing import Final

_COLOURS: Final = (
    r"suš\w+|such\w+|půlen\w+|loupan\w+|žlut\w+|bíl\w+|červen\w+|čern\w+|hněd\w+|strakat\w+|velk\w+|mal\w+|beluga|bio"
    r"|dried|dry|split|whole|yellow|white|red|black|brown|organic"
)
_PULSES: Final = tuple(
    (re.compile(rf"(?:(?:{words}|{_COLOURS})\b[ ,]*)*(?:{food})(?:[ ,]+(?:{words}|{_COLOURS})\b)*"), note)
    for food, words, note in (
        (r"hrách", r"zelen\w+", 'hrách (dried peas, NOT green peas: those are "hrášek")'),
        (r"fazole", r"ledvin\w+|máslov\w+|adzuki|mungo|pinto|borlotti|cannellini|kidney", 'fazole (dried beans, NOT green beans: those are "fazolky")'),
        (r"čočka", r"zelen\w+", "čočka (dried lentils)"),
        (r"cizrna", r"římsk\w+", "cizrna (dried chickpeas)"),
        (r"(?:split|dried|dry) (?:green |yellow )?peas?", r"green", "split peas (dried peas, NOT green peas)"),
        (r"(?<!green )beans?", r"kidney|navy|pinto|cannellini|borlotti|butter|haricot|adzuki|mung", "beans (dried beans)"),
        (r"lentils?", r"green|puy|beluga", "lentils (dried)"),
        (r"chickpeas?|garbanzos?(?: beans?)?", r"kabuli|desi", "chickpeas (dried)"),
    )
)


def dried_pulses(names: Iterable[str]) -> list[str]:
    """What the prompt says about the dried pulses among ``names``, one entry a
    kind. Fixed words, never the user's own text."""
    folded = [" ".join(name.lower().split()) for name in names]
    return [note for pattern, note in _PULSES if any(pattern.fullmatch(name) for name in folded)]
