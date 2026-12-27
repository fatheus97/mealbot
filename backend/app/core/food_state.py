"""What an ingredient name says about bones, peel, cooking and drying, and whether
a food of the table agrees (docs/nutrition-design.md, "Waste gate", "State gate").

The gates of the reviewed table use it (tests/test_nutrition_reference.py), and so
do the names a nightly job matches, which nobody reviews.
"""

from __future__ import annotations

import re
from typing import Final

from app.core.nutrition_reference import Lang

# Names that need bone or peel arithmetic, in English and in Czech ("bez
# kosti" is boneless, so it is allowed). No row of the table fits those: its
# figures are for the part people eat.
WASTE: Final = re.compile(
    r"\b(?:bone-in|bone in|bones?\b(?![ -](?:broth|stock))|on the bone"
    r"|whole (?:[\w-]+ )?(?:(?:chicken|duck|fish|turkey)s?|goose|geese)|in (?:the )?shells?|unpeeled)\b"
    r"|(?<!bez )\bkost[ií]\b|\bcel[áéý] (?:kuře|kachna|krůta|husa|ryba|kapr|pstruh)\b|\bve skořápce\b|\bneloupan"
)

COOKED: Final = frozenset({
    "cooked", "boiled", "roasted", "baked", "fried", "grilled", "steamed",
    "braised", "stewed", "canned", "drained",
})
CONCENTRATED: Final = frozenset({"dehydrated", "powder", "concentrate"})
# "ground" is how a recipe says a spice is a powder ("ground cinnamon"); no
# powder food is ever a minced meat, so it cannot let "ground beef" through.
DRY_IN_KEY: Final = frozenset({"powder", "dried", "dehydrated", "cube", "ground"})
# The other direction: a key that says dry needs a food that is dry. "ground"
# and "cube" stay out of it, so "ground beef" and "stock cube" are not asked.
KEY_SAYS_DRY: Final = frozenset({"powder", "dried", "dehydrated"})
# Ciqual says "dry" for pasta and noodles ("Rice vermicelli, dry, raw").
DRY_FOOD: Final = frozenset({"dried", "dry", "dehydrated", "powder", "concentrate", "concentrated", "seed"})
# Czech participles that say a food was cooked or canned before it was
# weighed. The word gate cannot read Czech, but these are unambiguous; the
# adjective ending is required, so the cut "vepřová pečeně" is not "pečené"
# (baked) and "na vaření" (for cooking) is not "vařené" (cooked). The
# perfective prefixes count ("uvařená", "osmažená"); "nevařená" does not.
CS_COOKED: Final = re.compile(
    r"\b(?:u|o|za|pod)?(?:vařen|pečen|dušen|smažen|grilovan|sterilovan)[áéýo]\b"
    r"|\bkonzerv|\bnálev|\bplechov"
)
_CS_DRY: Final = re.compile(r"\bsušen[áéý]\b|\bpráš(?:ek|k)")
_CS_DRY_IN_KEY: Final = re.compile(rf"{_CS_DRY.pattern}|\bmlet[áéý]\b|\bkostk")
_TOKENS = re.compile(r"[a-z]+")


def _tokens(text: str) -> set[str]:
    return set(_TOKENS.findall(text.lower()))


def state_gate(key: str, ciqual_name: str) -> str | None:
    """Why the key and the food disagree on state, or None. Runs both ways: a
    cooked food needs a key that says cooked (else raw grams meet cooked
    values), and a key that says cooked needs a cooked food (else cooked
    grams meet raw values). Dryness runs both ways too: a dehydrated food needs
    a key that says so, which keeps liquid broth off the powder, and a key
    that says powder or dried needs a dry food, which keeps garlic powder off
    fresh garlic."""
    key_words, name_words = _tokens(key), _tokens(ciqual_name)
    return _disagree(
        ciqual_name,
        cooked=bool(key_words & COOKED),
        dry=bool(key_words & KEY_SAYS_DRY),
        dry_allowed=bool(key_words & DRY_IN_KEY),
        cooked_food=bool(name_words & COOKED),
    )


def cs_state_gate(key: str, ciqual_name: str) -> str | None:
    """The Czech half of the state gate, one way only: a Czech key that says
    cooked or canned needs a cooked or canned food. A Czech row inherits its
    English pair's food, and the pair can be less precise than the Czech
    name ("vařené bílé fazole" was paired with plain "white beans")."""
    if CS_COOKED.search(key) and not _tokens(ciqual_name) & COOKED:
        return "the Czech key says cooked or canned, the food does not"
    return None


def _disagree(food: str, *, cooked: bool, dry: bool, dry_allowed: bool, cooked_food: bool) -> str | None:
    words = _tokens(food)
    if cooked != cooked_food:
        return "cooked or canned on one side only"
    if words & CONCENTRATED and "reconstituted" not in words and not dry_allowed:
        return "dehydrated food for a key that does not say so"
    if dry and not words & DRY_FOOD:
        return "the key says dry, the food is not"
    return None


def key_fits(lang: Lang, key: str, food: str) -> bool:
    """Whether a key nobody reviewed may take this food: the state gate, both
    ways in both languages. A reviewed row can carry a note for an exception
    ("ham" is a cooked food and never says so); here it is no match."""
    if lang == "en":
        return state_gate(key, food) is None
    key = key.lower()
    return _disagree(
        food,
        cooked=CS_COOKED.search(key) is not None,
        dry=_CS_DRY.search(key) is not None,
        dry_allowed=_CS_DRY_IN_KEY.search(key) is not None,
        cooked_food=bool(_tokens(food) & COOKED),
    ) is None


def line_fits(name: str, food: str) -> bool:
    """Whether a recipe's own words allow the food its key stands for. The key
    can have lost them: "kachní stehna s kostí" is looked up as "duck leg",
    "vařené fazole mungo" as "mung bean"."""
    name = name.lower()
    if WASTE.search(name):
        return False
    says_cooked = CS_COOKED.search(name) is not None or bool(_tokens(name) & COOKED)
    return not says_cooked or bool(_tokens(food) & COOKED)
