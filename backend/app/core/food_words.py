"""How a wish, a dish title and a fridge name the same food, in Czech and English."""

import re
from typing import Final


def words_of(text: str) -> list[str]:
    """Without commas and brackets: "rýže (bílá)" names "bílá"."""
    return re.findall(r"\w+", text.casefold())


def _head(food: str) -> str:
    """The word of a food's name that a dish title says: "fazole" of "bílé fazole
    v nálevu", "beans" of "canned white beans", "mleté" of "mleté maso", since
    half of the dishes are "meat". Empty where that word alone means another
    food: the paste of "tomato paste", the milk of "coconut milk"."""
    said = words_of(re.split(r" ve? |[(,]", food)[0])
    words = [w for w in said if w[-1] not in "ýáéí"]
    if not words or words[-1] in _MEAT:
        return said[0] if len(said) > 1 else ""
    return "" if len(said) > 1 and words[-1] in _ANOTHER_FOOD_ALONE else words[-1]


_MEAT: Final = ("maso", "mäso", "meat")
_ANOTHER_FOOD_ALONE: Final = frozenset({
    "paste", "sauce", "milk", "oil", "cream", "butter", "juice", "pasta", "omáčka", "mléko", "olej", "máslo", "smetana",
    "protlak", "šťáva", "mouka", "flour",
})


#: "chléb", "chlebem"; "hrách", "hrachová".
_SHORT: Final = str.maketrans("éá", "ea")
#: Words a dish says a food with that do not start alike: "omeleta z vajec",
#: "špagety" from "těstoviny", "kuřecí řízek" from "kuřecí prsa".
_ONE_FOOD: Final = (
    ("vejc", "vajec", "vajíč", "vaječ"),
    ("těstovin", "špaget", "penne", "makar", "fusill", "farfall", "tagliatell"),
    *((animal,) for animal in (
        "kuř", "krůt", "hověz", "vepř", "telec", "jehněč", "kach", "chicken", "beef", "pork", "turkey", "lamb",
    )),
)


def said_at(food: str, title: str, *, listed: bool = False) -> int | None:
    """Which word of ``title`` says ``food``, in any form ("rýže", "s rýží",
    "mrkev", "mrkví"), or None. A wrong match costs little: it only says which
    fridge food a dish gets. ``listed``: the outline says that the dish is made
    of it, so another word for it will do too ("omeleta" for "vejce")."""
    # Without its ending, and also without the "e" that the other forms drop.
    stem = re.sub(r"(?<=\w{3})(?:[aeiouyáéíóúůýě]|e?s)$", "", _head(food)).translate(_SHORT)
    if len(stem) < 3:
        return None
    stems: tuple[str, ...] = (stem, re.sub(r"(?<=\w{2})e([kvcn])$", r"\1", stem))
    others: tuple[str, ...] = ()
    if listed:
        itself = words_of(re.split(r" ve? |[(,]", food)[0])
        others = tuple(form for forms in _ONE_FOOD if any(word.startswith(forms) for word in itself) for form in forms)
        # "párky", "párek".
        stems = (*stems, re.sub(r"(?<=[^\Waeiouyáíóúůý])([kcn])$", r"e\1", stem))
    # "mletým masem", not "mletou paprikou".
    meat = any(word in _MEAT for word in words_of(food))
    said = words_of(title)
    for at, word in enumerate(said):
        if others and word.startswith(others):
            return at
        if word.translate(_SHORT).startswith(stems) and len(word) - len(stem) <= 4 and (
            not meat or "".join(said[at + 1:at + 2]).startswith(("mas", "mäs", "meat"))
        ):
            return at
    return None


def same_food(one: str, other: str) -> bool:
    """Whether one of two names says the food of the other: "kuřecí maso" and
    "kuřecí prsa", "hovězí" and "hovězí zadní". Which cut is not asked."""
    return said_at(one, other, listed=True) is not None or said_at(other, one, listed=True) is not None
