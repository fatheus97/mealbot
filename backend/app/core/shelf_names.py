"""What a bought food is called in the fridge: general enough for a recipe, exact
enough to cook with (owner, 2026-12-29).

A prompt could not hold that line: every example that made one food more general
made another too general. So the model only reads the name, and
data/names/shelf.csv says what a known one is called here. A name the table does
not have stays as the model gave it.
"""

import csv
from functools import lru_cache
from pathlib import Path
from typing import Final

from app.core.food_key import food_key
from app.core.tins import tin_of

_TABLE: Final = Path(__file__).resolve().parents[2] / "data" / "names" / "shelf.csv"
_LANG: Final = {"Czech": "cs", "English": "en"}
_MAX: Final = 100  # characters, ScannedReceiptItem.name


@lru_cache(maxsize=1)
def shelf_table() -> dict[tuple[str, str], str]:
    """The name in the fridge by language and by the name's food_key."""
    with _TABLE.open(encoding="utf-8", newline="") as file:
        return {(row["lang"], food_key(row["name"])): row["shelf"] for row in csv.DictReader(file)}


def shelf_name(name: str, name_en: str | None, language: str) -> str:
    lang = _LANG.get(language)
    if lang is None:
        return name
    if tin_of(name) is None and tin_of(name, name_en) is not None:
        # The English name alone says it is tinned: "bílé fazole" for beans in
        # brine, which are cooked nothing like dried ones.
        tinned = f"{name} v konzervě" if lang == "cs" else f"canned {name}"
        name = tinned if len(tinned) <= _MAX else name
    return shelf_table().get((lang, food_key(name)), name)
