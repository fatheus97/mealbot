"""What a bought food is called in the fridge: general enough for a recipe, exact
enough to cook with (owner, 2026-12-29).

A prompt could not hold that line: every example that made one food more general
made another too general. So the model only reads the name, and
data/names/shelf.csv says what a known one is called here. A name the table does
not have stays as the model gave it. How the table is kept: docs/food-names.md.
"""

import csv
from collections.abc import Mapping
from functools import lru_cache
from pathlib import Path
from typing import Final

from app.core.food_key import food_key
from app.core.tins import tin_of

_TABLE: Final = Path(__file__).resolve().parents[2] / "data" / "names" / "shelf.csv"
LANGUAGE_CODE: Final = {"Czech": "cs", "English": "en"}
_MAX: Final = 100  # characters, ScannedReceiptItem.name


@lru_cache(maxsize=1)
def shelf_rows() -> tuple[tuple[str, str, str], ...]:
    """Language, name, name in the fridge."""
    with _TABLE.open(encoding="utf-8", newline="") as file:
        return tuple((row["lang"], row["name"], row["shelf"]) for row in csv.DictReader(file))


@lru_cache(maxsize=1)
def _by_key() -> dict[tuple[str, str], str]:
    return {(lang, food_key(name)): shelf for lang, name, shelf in shelf_rows()}


@lru_cache(maxsize=1)
def _given_up() -> frozenset[tuple[str, str]]:
    return frozenset((lang, name) for lang, name, shelf in shelf_rows() if name != shelf)


def is_given_up(name: str, language: str) -> bool:
    """A name the table replaces, in these very words: a fridge row saved before
    the table knew it. "Sýr eidam" is only another way to write "eidam"."""
    return (LANGUAGE_CODE.get(language, ""), name.lower()) in _given_up()


def in_table(name: str, language: str) -> bool:
    return (LANGUAGE_CODE.get(language, ""), food_key(name)) in _by_key()


def shelf_name(name: str, name_en: str | None, language: str, decided: Mapping[str, str] | None = None) -> str:
    """``decided``: what the owner decided since, by food_key. It goes before the table."""
    lang = LANGUAGE_CODE.get(language)
    if lang is None:
        return name
    if tin_of(name) is None and tin_of(name, name_en) is not None:
        # The English name alone says it is tinned: "bílé fazole" for beans in
        # brine, which are cooked nothing like dried ones.
        tinned = f"{name} v konzervě" if lang == "cs" else f"canned {name}"
        name = tinned if len(tinned) <= _MAX else name
    key = food_key(name)
    return (decided or {}).get(key) or _by_key().get((lang, key), name)
