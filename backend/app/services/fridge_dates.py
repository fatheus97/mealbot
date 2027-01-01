"""Fridge dates from the storage table (docs/food-storage-design.md, slice 6).

A kitchen item's name goes through the nutrition resolver (the same index
order as a recipe line, services/nutrition.py ``item_key``) to a nutrition
food, and that food's map.csv row to its FoodKeeper fridge time. Only the
food id crosses over: no nutrient figure is read, so the fridge path stays
clear of the Open Food Facts values the importer guard in test_nutrition.py
keeps display-only. The fridge endpoints and the cooks (opened_packs) import
this module, never the nutrition modules themselves.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, timedelta
from functools import cached_property
from typing import Final, Literal, NamedTuple

from fastapi import Depends

from app.core.diet_foods import is_off_the_diet
from app.core.dietary import DietType
from app.core.nutrition_reference import NutritionReference, nutrition_reference, sorted_form
from app.core.storage_reference import FridgeTime, StorageReference, storage_reference
from app.core.tins import tin_of
from app.models.plan_models import DateKind, KeepTime
from app.services.nutrition import item_key

#: A scan's own guess longer than this many times the table's long end means
#: the pack is not the fresh food the table times (scan_date).
STATE_FACTOR = 3

#: Read for a tin whose name leads to no tinned food ("cizrna (konzerva)", and
#: "canned chickpeas" to the dried ones): canned beans, the shortest of the tins.
_ANY_TIN: Final = "20511"

#: Counted in pieces, slices or sheets, sold several in a pack: tortillas,
#: rollmops, frankfurters, raclette, filo and bread dumplings.
_SEVERAL_A_PACK: Final = frozenset({"7813", "usda:175036", "7815", "26010", "30134", "12749", "51550", "off:houskovy-knedlik"})

#: Read for minced meat the tables have no time for ("mleté vepřové a hovězí
#: maso"): minced beef. All minced meat keeps as long.
_ANY_MINCE: Final = "6254"
_MINCED: Final = re.compile(r"\bmlet|\bground\b|\bminced?\b", re.IGNORECASE)
#: What is made of an animal and keeps for months open or closed, or goes back
#: into the freezer.
_NO_PACK_OF_MEAT: Final = re.compile(
    r"mra[žz]|frozen|sušen|dried|jerky|bujón|bouillon|v prášku|powder|v kostce|\bstock\b|sádl|lůj|"
    r"\b(?:beef|chicken|duck|goose|lamb|pork|turkey|veal|bacon|back) fat\b|dripping|suet|\blard\b|škvark|[žz]elatin|gelatin|marshmallow|bonbon|demi", re.IGNORECASE,
)
#: The least a pack of raw meat gets once it is open. FoodKeeper says 1 to 2 days
#: for the shortest, and food dated tomorrow is past its date the day after.
_RAW_MEAT_DAYS: Final = 2

_CUT: Final = re.compile(r"strouhan|plát[kc]|nastrouh|grated|shredded|slice", re.IGNORECASE)
_BLOCK_OF_CHEESE_DAYS: Final = 21


class Opened(NamedTuple):
    """A food whose pack goes off sooner once it is opened. ``days`` is how
    soon, the low end; None when FoodKeeper has no figure for it. ``several``:
    a pack holds several pieces."""

    days: int | None
    several: bool = False


@dataclass(frozen=True)
class FridgeDates:
    ref: NutritionReference
    storage: StorageReference

    def keep_time(self, name: str, name_en: str | None, language: str | None) -> FridgeTime | None:
        """The FoodKeeper time for an unopened item of this name, or None when
        the name resolves to no food and is no row of fridge_names.csv, the food
        to no product, or the product names only an after-opening time (a
        cupboard pack).

        Also None when name_en resolves to a food the table times otherwise:
        on a Czech account "paprika" is the vegetable in the Czech index,
        while name_en "paprika" is the spice. The names then disagree about
        what the pack is, and a wrong table date is worse than the model's
        own estimate. (A recipe line settles this through is_spice, which a
        kitchen item does not have.) Two foods that share one product agree:
        "tvaroh" and "quark" are separate nutrition rows with one fridge time."""
        key = item_key(name, name_en, language, self.ref)
        hit = self.ref.lookup(*key) if key is not None else None
        if hit is None:
            return self._named(name)
        time = self._unopened(hit[1].id)
        english = self.ref.lookup("en", name_en) if name_en else None
        if english is not None and self._unopened(english[1].id) != time:
            return None
        return time

    def once_opened(self, name: str, name_en: str | None = None) -> Opened | None:
        """What opening its pack does to a food of this name; None when it
        keeps as long either way, or is not sold in a pack. A stored row has no
        language, so the Czech index is read first and then the English one: no
        name of opened.csv is another food in the other."""
        hit = (
            self.ref.lookup("cs", name)
            or self.ref.lookup("en", name)
            or (self.ref.lookup("en", name_en) if name_en else None)
        )
        food = hit[1].id if hit is not None else None
        if food not in self.storage.opened:
            if not tin_of(name, name_en):
                return self._meat_opened(food, name)
            food = _ANY_TIN
        if food is None or food not in self.storage.opened:
            return None
        time = self.storage.opened[food]
        days = time.low_days() if time is not None else None
        # The weeks of a hard cheese are for a block. FoodKeeper lists shredded
        # and grated cheese apart, with no time once opened.
        if days == _BLOCK_OF_CHEESE_DAYS and _CUT.search(name):
            days = None
        return Opened(days, food in _SEVERAL_A_PACK)

    def _meat_opened(self, food: str | None, name: str) -> Opened | None:
        """Raw meat and fish: sealed they keep until the date on the pack, open
        only as long as FoodKeeper gives them fresh. Any other meat (a sausage, a
        name no table knows) has no figure."""
        if _NO_PACK_OF_MEAT.search(name):
            return None
        row = self.storage.foods.get(food) if food is not None else None
        meat = is_off_the_diet(name, [DietType.VEGETARIAN])
        if (row is None or row.unopened is None) and meat and _MINCED.search(name):
            row = self.storage.foods.get(_ANY_MINCE)
        if row is None and not meat:
            return None
        if row is not None and row.cook_category in (None, "egg"):
            return None
        time = row.unopened if row is not None else self._named(name)
        days = time.low_days() if time is not None else None
        return Opened(max(days, _RAW_MEAT_DAYS) if days is not None else None, several=True)

    @cached_property
    def _by_words(self) -> dict[tuple[str, str], FridgeTime]:
        return {(lang, sorted_form(lang, name)): time for (lang, name), time in self.storage.fridge_names.items()}

    def _named(self, name: str) -> FridgeTime | None:
        """A stored row has no language, and no name of the file is another food in the other."""
        return self._by_words.get(("cs", sorted_form("cs", name))) or self._by_words.get(("en", sorted_form("en", name)))

    def _unopened(self, food: str) -> FridgeTime | None:
        row = self.storage.foods.get(food)
        return row.unopened if row is not None else None


def suggested_date(kind: DateKind | None, base: date, time: FridgeTime | None) -> date | None:
    """The table's date for an item, or None when the table gives none.

    Design check 2: a date printed on the pack (use_by, best_before) is never
    replaced. Check 3: the date is the base date plus the LOW end of the
    range, and only a unit that is day-precise gives one (FridgeTime.low_days:
    Days and Weeks; Months, Years and "Package use-by date" do not).
    """
    if kind in ("use_by", "best_before") or time is None:
        return None
    days = time.low_days()
    return None if days is None else base + timedelta(days=days)


def scan_date(base: date, time: FridgeTime | None, shelf_life_days: int) -> date | None:
    """The table's date for a scanned item, or None to keep the model's.

    The model saw the receipt line or the pack; the table times the fresh
    food. A name can lose its state word ("treska" bought as frozen
    fillets, "fazole" in a tin) and still resolve to the fresh food, so a
    guess more than STATE_FACTOR times the table's long end means a pack
    the table does not time: 180 days against fresh cod's 2 keeps the 180.
    """
    high = time.high_days() if time is not None else None
    if high is not None and shelf_life_days > STATE_FACTOR * high:
        return None
    return suggested_date(None, base, time)


_DAY_UNITS: dict[str, Literal["Days", "Weeks"]] = {"Days": "Days", "Weeks": "Weeks"}


def keep_time_of(time: FridgeTime | None) -> KeepTime | None:
    """The figures a manual add shows next to its prefilled date, or None
    when the time gives no date (the same rule as suggested_date)."""
    days = time.low_days() if time is not None else None
    unit = _DAY_UNITS.get(time.unit) if time is not None else None
    if time is None or days is None or unit is None or time.low is None or time.high is None:
        return None
    return KeepTime(low=time.low, high=time.high, unit=unit, low_days=days)


def fridge_dates(
    ref: NutritionReference = Depends(nutrition_reference),
    storage: StorageReference = Depends(storage_reference),
) -> FridgeDates:
    """FastAPI dependency. Both tables are cached loads, and tests override
    either one through app.dependency_overrides."""
    return FridgeDates(ref, storage)


def shipped_dates() -> FridgeDates:
    """The same for a cook, which has no request to take them from."""
    return FridgeDates(nutrition_reference(), storage_reference())
