"""Write ``backend/data/nutrition/usda/foods.csv`` from USDA FoodData Central.

The rows are the foods Ciqual lacks and an alias names by its ``usda:<fdc_id>``
(docs/nutrition-design.md, "USDA rows"). The source is SR Legacy, the last
release of 04/2018, as CSV files somebody downloaded after the owner's yes:

    python -m app.scripts.usda_rows <folder with food.csv and food_nutrient.csv>

Its figures follow American labels, so each row is recalculated the European way
(Reg. 1169/2011), as Ciqual gives them, and keeps the values it was made from:

* protein is nitrogen x 6.25. The USDA uses a factor of its own for some foods,
  5.18 for almonds. Where it names none, its protein stays as it is.
* carbohydrate leaves fibre out. The USDA counts it as what is left of the
  weight, so the change of the protein goes off it too.
* energy is 4, 4, 9, 2 and 7 kcal for a gram of protein, carbohydrate, fat,
  fibre and alcohol.
"""

from __future__ import annotations

import csv
import sys
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Final

from app.core.nutrition_reference import ALIAS_COLUMNS, DATA_DIR, USDA_FOOD_COLUMNS, USDA_ID, _rows

NUTRIENTS: Final = {
    "1008": "usda_kcal", "1003": "usda_protein", "1005": "usda_carbohydrate",
    "1004": "fat", "1079": "fibre", "2000": "sugars", "1018": "alcohol",
}
# Without one of these there is nothing to recalculate. Fibre is among them: a
# row that lacks it would count the fibre as carbohydrate.
NEEDED: Final = ("usda_kcal", "usda_protein", "usda_carbohydrate", "fat", "fibre")


def number(value: float) -> str:
    """Two decimals, no trailing zeros."""
    return f"{value:.2f}".rstrip("0").rstrip(".")


def european(row: Mapping[str, str]) -> dict[str, str]:
    """The five figures the app shows, from the ones the USDA gives."""
    protein = float(row["usda_protein"]) * 6.25 / float(row["protein_factor"])
    fat, fibre, alcohol = float(row["fat"]), float(row["fibre"]), float(row["alcohol"] or 0)
    more = protein - float(row["usda_protein"])
    carbohydrate = max(0.0, float(row["usda_carbohydrate"]) - fibre - more)
    return {
        "kcal": number(4 * protein + 4 * carbohydrate + 9 * fat + 2 * fibre + 7 * alcohol),
        "kj": number(17 * protein + 17 * carbohydrate + 37 * fat + 8 * fibre + 29 * alcohol),
        "protein": number(protein),
        "carbohydrate": number(carbohydrate),
    }


def _read(path: Path) -> Iterator[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as handle:
        yield from csv.DictReader(handle)


def food_rows(source: Path, ids: set[str]) -> list[dict[str, str]]:
    rows = {r["fdc_id"]: {**dict.fromkeys(USDA_FOOD_COLUMNS, ""), "usda_id": f"usda:{r['fdc_id']}", "name": r["description"]}
            for r in _read(source / "food.csv") if r["fdc_id"] in ids}
    for r in _read(source / "food_nutrient.csv"):
        if r["fdc_id"] in rows and (column := NUTRIENTS.get(r["nutrient_id"])):
            rows[r["fdc_id"]][column] = number(float(r["amount"]))
    foods = {r["id"]: r["fdc_id"] for r in _read(source / "food_nutrient_conversion_factor.csv") if r["fdc_id"] in rows}
    for r in _read(source / "food_protein_conversion_factor.csv"):
        if fdc_id := foods.get(r["food_nutrient_conversion_factor_id"]):
            rows[fdc_id]["protein_factor"] = number(float(r["value"]))
    unknown = ids - rows.keys()
    lacking = {row["usda_id"]: gaps for row in rows.values() if (gaps := [c for c in NEEDED if not row[c]])}
    if unknown or lacking:
        raise SystemExit(f"not in the USDA files: {sorted(unknown)}; values missing: {lacking}")
    for row in rows.values():
        if row["protein_factor"] in ("", "0"):  # none named
            row["protein_factor"] = "6.25"
        row.update(european(row))
    return sorted(rows.values(), key=lambda row: int(row["usda_id"].removeprefix("usda:")))


def main(source: Path, data_dir: Path = DATA_DIR) -> int:
    named = {row["food"] for row in _rows(data_dir / "aliases.csv", ALIAS_COLUMNS) if USDA_ID.fullmatch(row["food"])}
    rows = food_rows(source, {food.removeprefix("usda:") for food in named})
    (data_dir / "usda").mkdir(exist_ok=True)
    with (data_dir / "usda" / "foods.csv").open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, USDA_FOOD_COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    print(f"{len(rows)} foods")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(Path(sys.argv[1])))
