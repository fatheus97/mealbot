"""The rows of the American table (backend/data/nutrition/usda, written by
app/scripts/usda_rows.py): recalculated the European way, and checked here
against the figures they were made from."""
import csv
from pathlib import Path

import pytest

from app.core.nutrition_reference import ALIAS_COLUMNS, DATA_DIR, USDA_FOOD_COLUMNS, _rows
from app.scripts import usda_rows

ROWS = _rows(DATA_DIR / "usda" / "foods.csv", USDA_FOOD_COLUMNS)


@pytest.mark.parametrize("row", ROWS, ids=[row["usda_id"] for row in ROWS])
def test_a_row_follows_from_the_american_figures(row: dict[str, str]) -> None:
    assert {column: row[column] for column in ("kcal", "kj", "protein", "carbohydrate")} == usda_rows.european(row)
    # The two ways of counting energy differ by a tenth or so, never by a mistake in a column.
    american = float(row["usda_kcal"])
    assert abs(float(row["kcal"]) - american) <= max(15, 0.15 * american), row["name"]


def test_a_nut_gets_its_european_protein() -> None:
    # A European label of plain almond butter says about 25 g of protein and 5 g
    # of carbohydrate; the American table 21 and 19.
    assert usda_rows.european({
        "usda_protein": "20.96", "protein_factor": "5.18", "usda_carbohydrate": "18.82", "fat": "55.5", "fibre": "10.3",
        "alcohol": "",
    }) == {"kcal": "638.02", "kj": "2637.06", "protein": "25.29", "carbohydrate": "4.19"}


def _source(folder: Path, nutrients: dict[str, str]) -> Path:
    files: dict[str, list[tuple[str, ...]]] = {
        "food.csv": [("fdc_id", "description"), ("7", "Capers, canned"), ("8", "Another food")],
        "food_nutrient.csv": [("fdc_id", "nutrient_id", "amount"), *(("7", k, v) for k, v in nutrients.items())],
        "food_nutrient_conversion_factor.csv": [("id", "fdc_id"), ("70", "7")],
        "food_protein_conversion_factor.csv": [("food_nutrient_conversion_factor_id", "value"), ("70", "0")],
    }
    for name, rows in files.items():
        with (folder / name).open("w", encoding="utf-8", newline="") as handle:
            csv.writer(handle).writerows(rows)
    (folder / "aliases.csv").write_text(
        ",".join(ALIAS_COLUMNS) + "\nen,capers,usda:7,canned,0,\nen,rice,9100,raw,0,\n", encoding="utf-8")
    return folder


CAPERS = {"1008": "23", "1003": "2.36", "1004": "0.86", "1005": "4.89", "1079": "3.2", "2000": "0.41"}


def test_the_script_writes_the_foods_an_alias_names(tmp_path: Path) -> None:
    assert usda_rows.main(_source(tmp_path, CAPERS), tmp_path) == 0
    [row] = _rows(tmp_path / "usda" / "foods.csv", USDA_FOOD_COLUMNS)
    assert (row["usda_id"], row["name"], row["protein_factor"]) == ("usda:7", "Capers, canned", "6.25")
    assert (row["kcal"], row["carbohydrate"], row["usda_kcal"], row["alcohol"]) == ("30.34", "1.69", "23", "")


def test_a_food_without_its_fibre_is_refused(tmp_path: Path) -> None:
    source = _source(tmp_path, {k: v for k, v in CAPERS.items() if k != "1079"})
    with pytest.raises(SystemExit, match="fibre"):
        usda_rows.food_rows(source, {"7"})
    with pytest.raises(SystemExit, match="99"):
        usda_rows.food_rows(source, {"99"})
