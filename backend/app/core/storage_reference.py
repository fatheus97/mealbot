"""The storage and cooking table behind cook-mode temperature lines
(docs/food-storage-design.md).

Reviewed CSV files in ``backend/data/storage`` (sources and licences in its
README.md):

* ``rules.csv``: one row per (cook category, cited sentence). Every row of a
  category carries the same figures, so each source is a row of its own with
  its URL, a short verbatim quote, the date it was read and a confidence label.
  Temperatures are whole degrees Celsius; nothing here is in Fahrenheit.
* ``map.csv``: one row per nutrition food (foods.csv and off/foods.csv, the
  same ids) naming its cook category, or ``none``, and the FoodKeeper
  product and fridge field that say how long it usually keeps, or nothing.
* ``opened.csv``: the foods sold in a pack that goes off sooner once it is
  opened, each with the FoodKeeper product that says how soon, or nothing.
* ``cook_keys.csv``: ingredient names the nutrition table can never resolve,
  because its waste gate keeps names that need bone, shell or peel arithmetic
  out of aliases.csv, with their cook category: whole birds and fish and
  bone-in pieces. Written as a recipe would write them; the endpoint
  matches their words in any order (nutrition_reference.sorted_form).
* ``fridge_names.csv``: names of raw meat no nutrition food stands for (a
  whole bird, wings, plain "hovězí maso"), each with its FoodKeeper product.
* ``foodkeeper_en_v128.json``: USDA FSIS FoodKeeper v128, committed verbatim
  and pinned by its sha256 in the tests. Only its fridge fields are read.

Stdlib only and never imports the nutrition modules: the food ids join the
two tables in the tests, and the endpoint that resolves ingredient names
composes them. tests/test_storage_reference.py holds the gates every row must
pass.
"""

from __future__ import annotations

import csv
import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Final, Literal, get_args

DATA_DIR: Final = Path(__file__).resolve().parents[2] / "data" / "storage"

CookCategory = Literal["poultry", "minced", "pork", "egg", "whole_cut", "fish"]
COOK_CATEGORIES: Final[tuple[CookCategory, ...]] = get_args(CookCategory)
SourceCode = Literal["szu", "fsa", "efsa", "usda"]
SOURCE_CODES: Final[tuple[SourceCode, ...]] = get_args(SourceCode)
Confidence = Literal["verified", "sourced", "curated"]
CONFIDENCES: Final[tuple[Confidence, ...]] = get_args(Confidence)
# FoodKeeper columns a map row may point at (design, "Data model"). The
# first two time an item from the day it is bought; the third only once it
# is opened, and only the products of opened.csv are read for that.
AFTER_OPENING: Final = "Refrigerate_After_Opening"
FK_FIELDS: Final = frozenset({"DOP_Refrigerate", "Refrigerate", AFTER_OPENING})
FOODKEEPER_FILE: Final = "foodkeeper_en_v128.json"
# What a FoodKeeper fridge field can say. Days, Weeks, Months and Years come
# with a range; the other three carry no number. Some rows of the file spell
# the singular "Year", which the loader reads as Years.
FridgeUnit = Literal[
    "Days", "Weeks", "Months", "Years", "Package use-by date", "Not Recommended", "Indefinitely",
]
FRIDGE_UNITS: Final[tuple[FridgeUnit, ...]] = get_args(FridgeUnit)
_RANGED: Final = frozenset({"Days", "Weeks", "Months", "Years"})
_DAYS_PER: Final = {"Days": 1, "Weeks": 7}

RULE_COLUMNS: Final = (
    "category", "core_c", "hold_c", "hold_min", "us_only",
    "source", "url", "quote", "retrieved", "confidence", "override_note",
)
MAP_COLUMNS: Final = ("food", "fk_id", "fk_field", "cook_category", "confidence", "override_note")
OPENED_COLUMNS: Final = ("food", "fk_id", "note")
COOK_KEY_COLUMNS: Final = ("lang", "key", "cook_category")
FRIDGE_NAME_COLUMNS: Final = ("lang", "name", "fk_id", "fk_field")
# The nutrition indexes a key can come from (nutrition_reference.Lang).
KEY_LANGS: Final = ("en", "cs")


class StorageDataError(ValueError):
    """A shipped CSV file does not match the format; fails loudly at load."""


@dataclass(frozen=True)
class Citation:
    source: SourceCode
    url: str
    quote: str
    retrieved: date
    confidence: Confidence
    override_note: str


@dataclass(frozen=True)
class CookRule:
    """How hot one category is cooked: the core reaches ``core_c`` or holds
    ``hold_c`` for ``hold_min`` minutes. All three are None for a category the
    sources give no number (whole cuts)."""

    category: CookCategory
    core_c: int | None
    hold_c: int | None
    hold_min: int | None
    us_only: bool
    citations: tuple[Citation, ...]

    @property
    def sources(self) -> tuple[SourceCode, ...]:
        """Each cited source once, in file order."""
        return tuple(dict.fromkeys(c.source for c in self.citations))


@dataclass(frozen=True)
class FridgeTime:
    """One FoodKeeper fridge field of one product, as the file gives it. US
    guidance, which the design reads as assuming a fridge at 4.4 °C (design,
    "Not verified")."""

    product: str  # FoodKeeper's name and subtitle, "Chicken, whole"
    low: int | None  # None for a unit with no range
    high: int | None
    unit: FridgeUnit

    def low_days(self) -> int | None:
        """The low end of the range in days, the figure a suggestion uses
        (design decision 8). None when the unit gives no date: Months and
        Years say nothing day-precise about a fridge, and the other units are
        not ranges ("Package use-by date" means the pack decides)."""
        per = _DAYS_PER.get(self.unit)
        return None if per is None or self.low is None else self.low * per

    def high_days(self) -> int | None:
        """The high end in days, under the same rule as low_days."""
        per = _DAYS_PER.get(self.unit)
        return None if per is None or self.high is None else self.high * per


@dataclass(frozen=True)
class FoodRow:
    food: str
    fk_id: str
    fk_field: str
    # fk_id's fk_field, resolved at load. None for no product, and for an
    # after-opening field: a shelf-stable pack (a can, UHT milk, a jar)
    # names its product there, and its unopened time is a cupboard time.
    unopened: FridgeTime | None
    cook_category: CookCategory | None  # None is the file's "none"
    confidence: Confidence
    override_note: str


@dataclass(frozen=True)
class StorageReference:
    rules: Mapping[CookCategory, CookRule]  # in rules.csv order
    foods: Mapping[str, FoodRow]
    cook_keys: Mapping[tuple[str, str], CookCategory]  # (lang, key) as written
    # A food whose pack goes off sooner once it is opened, and how soon. None:
    # it does, but FoodKeeper has no usable figure for it.
    opened: Mapping[str, FridgeTime | None]
    fridge_names: Mapping[tuple[str, str], FridgeTime]  # (lang, name) as written

    def cook_rules(self, categories: Iterable[CookCategory | None]) -> list[CookRule]:
        """The rules for these categories, each once and in rules.csv order."""
        wanted = set(categories)
        return [rule for category, rule in self.rules.items() if category in wanted]


def _rows(path: Path, columns: tuple[str, ...]) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        if tuple(reader.fieldnames or ()) != columns:
            raise StorageDataError(f"{path.name}: header {reader.fieldnames} != {list(columns)}")
        rows = []
        for row in reader:
            # DictReader pads a short row with None values and files extra fields
            # under the None key; either would load half a row.
            if None in row or None in row.values():
                raise StorageDataError(f"{path.name} line {reader.line_num}: expected {len(columns)} fields")
            rows.append({k: v.strip() for k, v in row.items()})
        return rows


def _one_of[T: str](raw: str, allowed: tuple[T, ...], where: str) -> T:
    if raw not in allowed:
        raise StorageDataError(f"{where}: {raw!r} is not one of {list(allowed)}")
    return raw  # narrowed to T by the membership test


def _degrees(raw: str, where: str) -> int | None:
    if not raw:
        return None
    # isdigit alone passes "²" and other non-ASCII digits, which int() then
    # misreads or refuses with a bare ValueError.
    if not (raw.isascii() and raw.isdigit()):
        raise StorageDataError(f"{where}: {raw!r} is not a whole number")
    return int(raw)


def _rule_rows(path: Path) -> dict[CookCategory, CookRule]:
    rules: dict[CookCategory, CookRule] = {}
    for row in _rows(path, RULE_COLUMNS):
        category = _one_of(row["category"], COOK_CATEGORIES, "rules.csv category")
        where = f"rules.csv {category}"
        try:
            retrieved = date.fromisoformat(row["retrieved"])
        except ValueError as exc:
            raise StorageDataError(f"{where}: retrieved {row['retrieved']!r} is not an ISO date") from exc
        if row["us_only"] not in ("0", "1"):
            raise StorageDataError(f"{where}: us_only must be 0 or 1")
        if not row["url"].startswith("https://") or not row["quote"]:
            raise StorageDataError(f"{where}: every row needs an https url and a quote")
        figures = (
            _degrees(row["core_c"], where), _degrees(row["hold_c"], where), _degrees(row["hold_min"], where),
        )
        if (figures[1] is None) != (figures[2] is None):
            raise StorageDataError(f"{where}: hold_c and hold_min go together")
        if figures[0] is None and figures[1] is not None:
            raise StorageDataError(f"{where}: a hold needs the core figure too")
        citation = Citation(
            source=_one_of(row["source"], SOURCE_CODES, f"{where} source"),
            url=row["url"],
            quote=row["quote"],
            retrieved=retrieved,
            confidence=_one_of(row["confidence"], CONFIDENCES, f"{where} confidence"),
            override_note=row["override_note"],
        )
        held = rules.get(category)
        if held is None:
            rules[category] = CookRule(category, *figures, row["us_only"] == "1", (citation,))
        elif (held.core_c, held.hold_c, held.hold_min, held.us_only) != (*figures, row["us_only"] == "1"):
            raise StorageDataError(f"{where}: every row of a category carries the same figures")
        elif any((c.source, c.url, c.quote) == (citation.source, citation.url, citation.quote) for c in held.citations):
            raise StorageDataError(f"{where}: {citation.source} row repeats a cited sentence")
        else:
            rules[category] = CookRule(
                category, held.core_c, held.hold_c, held.hold_min, held.us_only, (*held.citations, citation),
            )
    return rules


def _whole(raw: object, where: str) -> int:
    # The file stores every number as a float (1.0); a fraction would be a
    # range no row of the file has, so it is refused rather than rounded. An
    # int stays an int: float() of a huge one would overflow.
    number = int(raw) if isinstance(raw, float) and raw.is_integer() else raw
    if isinstance(number, bool) or not isinstance(number, int) or number < 0:
        raise StorageDataError(f"{where}: {raw!r} is not a whole number")
    return number


def _fridge_times(path: Path) -> dict[tuple[str, str], FridgeTime]:
    """Every fridge field FoodKeeper fills, by (product id, field)."""
    try:
        sheets = json.loads(path.read_bytes())["sheets"]
        products = next(sheet["data"] for sheet in sheets if sheet["name"] == "Product")
        rows = [{k: v for cell in cells for k, v in cell.items()} for cells in products]
    except (OSError, ValueError, KeyError, TypeError, AttributeError, StopIteration) as exc:
        raise StorageDataError(f"{path.name}: not a FoodKeeper export ({exc!r})") from exc
    times: dict[tuple[str, str], FridgeTime] = {}
    seen: set[str] = set()
    for row in rows:
        fk_id = str(_whole(row.get("ID"), f"{path.name} product ID"))
        if fk_id in seen:
            raise StorageDataError(f"{path.name}: product {fk_id} appears twice")
        seen.add(fk_id)
        product = ", ".join(str(part) for part in (row.get("Name"), row.get("Name_subtitle")) if part)
        for field in sorted(FK_FIELDS):
            where = f"{path.name} product {fk_id} {field}"
            raw_unit, raw_low, raw_high = (row.get(f"{field}_{part}") for part in ("Metric", "Min", "Max"))
            if raw_unit is None and raw_low is None and raw_high is None:
                continue
            unit = _one_of("Years" if raw_unit == "Year" else str(raw_unit), FRIDGE_UNITS, f"{where} unit")
            if unit in _RANGED:
                low, high = _whole(raw_low, where), _whole(raw_high, where)
                if low > high:
                    raise StorageDataError(f"{where}: {low} is above {high}")
                times[fk_id, field] = FridgeTime(product, low, high, unit)
            elif raw_low is None and raw_high is None:
                times[fk_id, field] = FridgeTime(product, None, None, unit)
            else:
                raise StorageDataError(f"{where}: {unit!r} carries no range")
    return times


def _map_rows(path: Path, fridge_times: Mapping[tuple[str, str], FridgeTime]) -> dict[str, FoodRow]:
    foods: dict[str, FoodRow] = {}
    for row in _rows(path, MAP_COLUMNS):
        food = row["food"]
        where = f"map.csv {food}"
        if not food or food in foods:
            raise StorageDataError(f"{where}: empty or repeated food id")
        if bool(row["fk_id"]) != bool(row["fk_field"]):
            raise StorageDataError(f"{where}: fk_id and fk_field go together")
        fk_id = row["fk_id"]
        if fk_id and (not (fk_id.isascii() and fk_id.isdigit()) or row["fk_field"] not in FK_FIELDS):
            raise StorageDataError(f"{where}: fk_id must be digits and fk_field one of {sorted(FK_FIELDS)}")
        fridge = fridge_times.get((fk_id, row["fk_field"])) if fk_id else None
        if fk_id and fridge is None:
            raise StorageDataError(f"{where}: FoodKeeper has no {row['fk_field']} for product {fk_id}")
        if row["fk_field"] == AFTER_OPENING:
            fridge = None
        raw = row["cook_category"]
        foods[food] = FoodRow(
            food=food,
            fk_id=row["fk_id"],
            fk_field=row["fk_field"],
            unopened=fridge,
            cook_category=None if raw == "none" else _one_of(raw, COOK_CATEGORIES, f"{where} cook_category"),
            confidence=_one_of(row["confidence"], CONFIDENCES, f"{where} confidence"),
            override_note=row["override_note"],
        )
    return foods


def _opened_rows(
    path: Path, foods: Mapping[str, FoodRow], fridge_times: Mapping[tuple[str, str], FridgeTime]
) -> dict[str, FridgeTime | None]:
    opened: dict[str, FridgeTime | None] = {}
    for row in _rows(path, OPENED_COLUMNS):
        food, fk_id = row["food"], row["fk_id"]
        where = f"opened.csv {food}"
        if food not in foods or food in opened:
            raise StorageDataError(f"{where}: not a food of map.csv, or repeated")
        if not fk_id and not row["note"]:
            raise StorageDataError(f"{where}: a row without a product says why")
        time = fridge_times.get((fk_id, AFTER_OPENING)) if fk_id else None
        if fk_id and (time is None or time.low_days() is None):
            raise StorageDataError(f"{where}: product {fk_id} has no days or weeks once opened")
        opened[food] = time
    return opened


def _fridge_name_rows(path: Path, fridge_times: Mapping[tuple[str, str], FridgeTime]) -> dict[tuple[str, str], FridgeTime]:
    names: dict[tuple[str, str], FridgeTime] = {}
    for row in _rows(path, FRIDGE_NAME_COLUMNS):
        where = f"fridge_names.csv {row['lang']},{row['name']}"
        key = (_one_of(row["lang"], KEY_LANGS, f"{where} lang"), row["name"])
        if not row["name"] or key in names:
            raise StorageDataError(f"{where}: empty or repeated name")
        time = fridge_times.get((row["fk_id"], row["fk_field"])) if row["fk_field"] != AFTER_OPENING else None
        if time is None or time.low_days() is None:
            raise StorageDataError(f"{where}: product {row['fk_id']} has no days or weeks in {row['fk_field']}")
        names[key] = time
    return names


def _cook_key_rows(path: Path) -> dict[tuple[str, str], CookCategory]:
    keys: dict[tuple[str, str], CookCategory] = {}
    for row in _rows(path, COOK_KEY_COLUMNS):
        where = f"cook_keys.csv {row['lang']},{row['key']}"
        lang = _one_of(row["lang"], KEY_LANGS, f"{where} lang")
        if not row["key"] or (lang, row["key"]) in keys:
            raise StorageDataError(f"{where}: empty or repeated key")
        keys[lang, row["key"]] = _one_of(row["cook_category"], COOK_CATEGORIES, f"{where} cook_category")
    return keys


def load_storage(data_dir: Path = DATA_DIR) -> StorageReference:
    rules = _rule_rows(data_dir / "rules.csv")
    fridge_times = _fridge_times(data_dir / FOODKEEPER_FILE)
    foods = _map_rows(data_dir / "map.csv", fridge_times)
    cook_keys = _cook_key_rows(data_dir / "cook_keys.csv")
    named = {r.cook_category for r in foods.values() if r.cook_category is not None} | set(cook_keys.values())
    if unruled := named - set(rules):
        raise StorageDataError(f"map.csv or cook_keys.csv names categories rules.csv lacks: {sorted(unruled)}")
    opened = _opened_rows(data_dir / "opened.csv", foods, fridge_times)
    fridge_names = _fridge_name_rows(data_dir / "fridge_names.csv", fridge_times)
    return StorageReference(rules=rules, foods=foods, cook_keys=cook_keys, opened=opened, fridge_names=fridge_names)


@lru_cache(maxsize=1)
def storage_reference() -> StorageReference:
    """The shipped table, parsed once per process (a FastAPI dependency, so
    tests swap in a synthetic one)."""
    return load_storage()
