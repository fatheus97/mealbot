"""How a wish, a dish title and a fridge name the same food, in Czech and English."""

import re
import unicodedata
from collections.abc import Iterator
from functools import lru_cache
from typing import Final


def words_of(text: str) -> list[str]:
    """Without commas and brackets: "rýže (bílá)" names "bílá"."""
    return re.findall(r"\w+", text.casefold())


_VOWEL: Final = "[aeiouyáéíóúůýě]"
#: Words whose other forms do not start with the word less its ending, or whose start is another food's.
_IRREGULAR: Final = {
    "pasta": "pastas?$", "paste": "pastes?$", "losos": "losos", "kokos": "kokos", "ananas": "ananas", "sýr": "sýr", "salsa": "salsa",
    "pickles": "pickles?$", "fries": "fries$", "raisin": "raisins?$", "raisins": "raisins?$", "mango": "mango(?!l)", "mince": "mince$",
    "lime": "limes?$", "limes": "limes?$", "pear": "pears?$", "pears": "pears?$", "corn": "corn(?!ed|ich)", "butter": "butter(?!milk|nut|scotch)",
    "grape": "grape(?!f)", "grapes": "grape(?!f)", "honey": "honey(?!dew)", "cocoa": "cocoa", "goose": "goose(?!b)", "morels": "morels?$", "sekaná": "sekan(?:á|ou)$",
    "bílky": r"bíl(?:ek|k(?!ovin))", "třešně": "třeš", "lišky": "liš(?:ky|ek|k[aá])", "chléb": "chl[ée]b(?!n?[ií][čc])", "kari": "kari(?!b)", "platýs": "platýs", "králík": "král[ií][kčc]", "mozzarella": "mozz?arel", "játra": "j[aá]t(?:r|[ýé]r)",
    **dict.fromkeys(("kuřecí", "kuře"), "kuř[ea]"), **dict.fromkeys(("kuracie", "kura"), "kur(?:a|č)"), "ledvinky": r"ledvin(?:k\w*|ek|y|ám|ách|ami)$",
    **dict.fromkeys(("chili", "chilli", "chile", "čili"), "ch?il(?:l?i|e(?:s|$))|čil[ií]"),
    **dict.fromkeys(("vejce", "vajec", "vajíčka", "vajíčko", "vajcia"), "v[ae]j[ceí]"),
    "med": r"med(?:u|em|y|ov\w*)?$", "mák": r"(?:mák|m[aá]ku|makem|makov\w*)$",
}
_SOFT: Final = {"n": "[nň]", "t": "[tť]", "d": "[dď]"}


def _plain(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))


@lru_cache(maxsize=4096)
def _said(text: str) -> tuple[str, ...]:
    """The words of ``text``, the longer ones without accents too: "citrón" is "citron"."""
    words = words_of(text)
    return (*words, *(plain for word in words if len(word) > 4 and (plain := _plain(word)) != word))


def _says(food_word: str, text: str, adjectives: bool) -> Iterator[tuple[str, re.Match[str]]]:
    """The words of ``text`` that are a form of ``food_word``. A short one is read with its
    accents: "kopr" is not in "kopřivy"."""
    form = _any_form(food_word, adjectives)
    # Without its accents "kukuřičná" would be a form of "kukuřice", not only made of it.
    both = len(food_word) > 4 and (adjectives or _plain(food_word) == food_word)
    for word in _said(text) if both else words_of(text):
        if found := form.match(word):
            yield word, found


def _form(word: str, adjectives: bool) -> str:
    if form := _IRREGULAR.get(word):
        return form
    stem = word if word.endswith(("us", "ss")) else re.sub("(?<=..)s$", "", word)
    if len(stem) < 4:
        return f"{stem}(?:s|{_VOWEL})?$"
    cut = re.sub(rf"(?:i(?=e$))?{_VOWEL}$", "", stem)
    if len(cut) == 3 and adjectives:  # "rýže", "rýží"; "dýně", "dýňová"
        return rf"{stem}|{cut[:2]}{_SOFT.get(cut[2], cut[2])}(?:{_VOWEL}|ou|em|ám|ách|ami|ov\w*)$"
    if len(cut) >= 4:
        stem = cut
    # "Jablko", "jablečný".
    softens = adjectives and len(stem) > 4
    # The "e" comes and goes: "párek", "párky", "mrkev", "mrkve".
    if ending := re.fullmatch(rf"(\w{{2,}}(?!{_VOWEL})\w)e?([kcčvrnl])", stem):
        stem = f"{ending[1]}e?{ending[2]}"
    return re.sub("[kcč]$", "[kcč]", stem) if softens else stem


@lru_cache(maxsize=4096)
def _any_form(word: str, adjectives: bool) -> re.Pattern[str]:
    """How a word starts that says the same food: "okurek", "okurky", "okurkami", with
    ``adjectives`` also "okurčí". Four letters are read as they stand, or with an ending
    of their own, three with one more at most: "med" is no "medvěd"."""
    form = _form(word, adjectives)
    # Without its accents a short start is another food's: "tres" of "třešně", "krut" of "krůta".
    long = word not in _IRREGULAR and len(re.sub(r"e\?|\[.*\]", "", form)) >= 5
    return re.compile(f"(?:{form}|{_plain(form)})" if long else f"(?:{form})")


def _wanted(food: str) -> list[str]:
    words = [word for word in words_of(food) if len(word) > 2]
    return [word for word in words if word != "sýr"] or words


@lru_cache(maxsize=1024)
def _any_of(foods: tuple[str, ...]) -> re.Pattern[str]:
    """Finds most texts that name none of ``foods`` at once."""
    firsts = {_any_form(words[0], True).pattern.replace("$", r"\b") for food in foods if (words := _wanted(food))}
    return re.compile(rf"\b(?:{'|'.join(sorted(firsts))})" if firsts else "(?!)")


def foods_named(foods: tuple[str, ...], text: str) -> list[str]:
    """Which of ``foods`` ``text`` names, in any form, or what is made of them: "houby" in
    "s houbami" and "houbová omáčka", not "chickpeas" in "chicken". Every word of it, so
    "mleté maso" is no "mletá paprika"; "sýr niva" is said by "niva" too."""
    if not _any_of(foods).search(" ".join(_said(text))):
        return []
    return [
        food for food in foods
        if (words := _wanted(food)) and all(any(_says(word, text, True)) for word in words)
    ]


def is_food(food: str, name: str) -> bool:
    """Whether ``name`` says ``food`` itself in another form ("cibule", "cibulka"), not
    something of it ("cibulový") nor a longer word that starts alike ("corn", "corned")."""
    words = words_of(food)
    return bool(words) and all(any(
        len(rest := said[found.end():]) <= 3 and len(said) - len(word) <= 2 and not rest.startswith(("ov", "ed"))
        for said, found in _says(word, name, False)
    ) for word in words)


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
