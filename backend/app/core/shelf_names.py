"""What a bought food is called in the fridge: general enough for a recipe, exact
enough to cook with (owner, 2026-12-29).

A prompt could not hold that line: every example that made one food more general
made another too general. So the model only reads the name, and
data/names/shelf.csv says what a known one is called here. A name the table does
not have stays as the model gave it. How the table is kept: docs/food-names.md.
"""

import re
from collections.abc import Mapping
from functools import lru_cache
from typing import Final

from app.core.food_key import own_key
from app.core.names_table import shelf_rows
from app.core.tins import tin_of

LANGUAGE_CODE: Final = {"Czech": "cs", "English": "en"}
_MAX: Final = 100  # characters, ScannedReceiptItem.name
#: How it was cut is not what it is. A stock cube is not stock, so not of those.
_CUT: Final = re.compile(r"[ ,]+(?:na |v )?(?:kostky|kostičky|kostkách|plátky|plátkách|kousky|krájen\w+|slices|cubes|chunks|sliced|diced)$|^(?:diced|cubed|sliced) ", re.IGNORECASE)
_COMES_IN_CUBES: Final = re.compile(r"vývar|bujón|bouillon|stock|broth|cukr|sugar|\bled\b|\bice\b", re.IGNORECASE)


@lru_cache(maxsize=1)
def _by_key() -> dict[tuple[str, str], str]:
    # Not food_key, which joins the languages: a name has one shelf name in each.
    return {(lang, own_key(name)): shelf for lang, name, shelf in shelf_rows()}


@lru_cache(maxsize=1)
def _given_up() -> frozenset[tuple[str, str]]:
    return frozenset((lang, name) for lang, name, shelf in shelf_rows() if name != shelf)


def is_given_up(name: str, language: str) -> bool:
    """A name the table replaces, in these very words: a fridge row saved before
    the table knew it. "Sýr eidam" is only another way to write "eidam"."""
    return (LANGUAGE_CODE.get(language, ""), name.lower()) in _given_up()


def in_table(name: str, language: str) -> bool:
    return (LANGUAGE_CODE.get(language, ""), own_key(name)) in _by_key()


def shelf_name(name: str, name_en: str | None, language: str, decided: Mapping[str, str] | None = None) -> str:
    """``decided``: what the owner decided since, by own_key. It goes before the table."""
    lang = LANGUAGE_CODE.get(language)
    if lang is None:
        return name
    if tin_of(name) is None and tin_of(name, name_en) is not None:
        # The English name alone says it is tinned: "bílé fazole" for beans in
        # brine, which are cooked nothing like dried ones.
        tinned = f"{name} v konzervě" if lang == "cs" else f"canned {name}"
        name = tinned if len(tinned) <= _MAX else name
    if found := _looked_up(name, lang, decided or {}):
        return found
    if (whole := _CUT.sub("", name)) != name and not _COMES_IN_CUBES.search(name) and (found := _looked_up(whole, lang, decided or {})):
        return found
    return name


def _looked_up(name: str, lang: str, decided: Mapping[str, str]) -> str | None:
    key = own_key(name)
    return decided.get(key) or _by_key().get((lang, key))
