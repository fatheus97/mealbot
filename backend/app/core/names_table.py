"""data/names/shelf.csv: what each known name of a food is called in the fridge, and
data/names/kinds.csv: what else belongs to a food somebody does not eat.
How it is kept: docs/food-names.md."""

import csv
from functools import lru_cache
from pathlib import Path
from typing import Final

_NAMES: Final = Path(__file__).resolve().parents[2] / "data" / "names"


@lru_cache(maxsize=1)
def shelf_rows() -> tuple[tuple[str, str, str], ...]:
    """Language, name, name in the fridge."""
    with (_NAMES / "shelf.csv").open(encoding="utf-8", newline="") as file:
        return tuple((row["lang"], row["name"], row["shelf"]) for row in csv.DictReader(file))


@lru_cache(maxsize=1)
def kinds() -> dict[str, tuple[str, ...]]:
    """A food people avoid ("houby") and the names that do not say it ("lišky")."""
    found: dict[str, list[str]] = {}
    with (_NAMES / "kinds.csv").open(encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file):
            found.setdefault(row["kind"], []).append(row["name"])
    return {kind: tuple(names) for kind, names in found.items()}
