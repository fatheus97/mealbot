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
from typing import Final, Literal, NamedTuple

from fastapi import Depends

from app.core.nutrition_reference import NutritionReference, nutrition_reference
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
_SEVERAL_A_PACK: Final = frozenset({"7813", "7815", "26010", "30134", "12749", "51550", "off:houskovy-knedlik"})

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
        the name resolves to no food, the food to no product, or the product
        names only an after-opening time (a cupboard pack).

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
            return None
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
            food = _ANY_TIN if tin_of(name, name_en) else None
        if food is None or food not in self.storage.opened:
            return None
        time = self.storage.opened[food]
        days = time.low_days() if time is not None else None
        # The weeks of a hard cheese are for a block. FoodKeeper lists shredded
        # and grated cheese apart, with no time once opened.
        if days == _BLOCK_OF_CHEESE_DAYS and _CUT.search(name):
            days = None
        return Opened(days, food in _SEVERAL_A_PACK)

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
