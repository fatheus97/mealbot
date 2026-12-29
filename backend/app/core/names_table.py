"""data/names/shelf.csv: what each known name of a food is called in the fridge.
How it is kept: docs/food-names.md."""

import csv
from functools import lru_cache
from pathlib import Path
from typing import Final

_TABLE: Final = Path(__file__).resolve().parents[2] / "data" / "names" / "shelf.csv"


@lru_cache(maxsize=1)
def shelf_rows() -> tuple[tuple[str, str, str], ...]:
    """Language, name, name in the fridge."""
    with _TABLE.open(encoding="utf-8", newline="") as file:
        return tuple((row["lang"], row["name"], row["shelf"]) for row in csv.DictReader(file))
