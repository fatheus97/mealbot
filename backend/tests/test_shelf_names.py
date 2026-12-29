"""The table that says what a scanned food is called in the fridge
(app/core/shelf_names.py, data/names/shelf.csv)."""

import csv

import pytest

from app.core.dietary import Allergen
from app.core.food_key import does_as_well, food_key
from app.core.nutrition_reference import nutrition_reference
from app.core.shelf_names import _TABLE, shelf_name, shelf_table
from app.core.tins import tin_of
from app.models.plan_models import IngredientAmount, MealType, PlannedMeal
from app.services.allergen_screen import edit_warnings

with _TABLE.open(encoding="utf-8", newline="") as _file:
    ROWS = [(r["lang"], r["name"], r["shelf"]) for r in csv.DictReader(_file)]


def _allergens(name: str) -> set[str]:
    meal = PlannedMeal(
        name="x", meal_type=MealType.DINNER, steps=["x"],
        ingredients=[IngredientAmount(name=name, quantity_grams=100)],
    )
    return {w.allergen for w in edit_warnings(meal, list(Allergen))}


@pytest.mark.parametrize(("lang", "name", "shelf"), ROWS)
def test_a_row_can_be_trusted(lang: str, name: str, shelf: str) -> None:
    table = nutrition_reference()
    assert table.lookup("cs" if lang == "cs" else "en", shelf), "a name nobody can count or date"
    # The name in the fridge is what a recipe is screened by: it must say every
    # allergen the exact name said, and no new one.
    assert _allergens(shelf) == _allergens(name)
    assert shelf_table().get((lang, food_key(shelf)), shelf) == shelf, "a name that would be renamed again"


def test_no_name_stands_twice() -> None:
    assert len({(lang, food_key(name)) for lang, name, _ in ROWS}) == len(shelf_table())


@pytest.mark.parametrize(("name", "name_en", "language", "shelf"), [
    ("Grana Padano", "grana padano", "Czech", "tvrdý sýr italského typu"),
    ("sýr gran moravia", None, "Czech", "tvrdý sýr italského typu"),
    ("grana padano cheese", None, "English", "italian-style hard cheese"),
    ("parmazán", "parmesan", "Czech", "parmazán"),
    # The owner's receipt of 2026-12-29: three tins, saved as dried beans.
    ("bílé fazole", "canned white beans", "Czech", "bílé fazole v konzervě"),
    ("bílé fazole", "white beans in brine", "Czech", "bílé fazole v konzervě"),
    ("white beans", "canned white beans", "English", "canned white beans"),
    ("bílé fazole", "dried white beans", "Czech", "bílé fazole"),
    ("bílé fazole", None, "Czech", "bílé fazole"),
    ("bílé fazole v nálevu", "canned white beans", "Czech", "bílé fazole v nálevu"),
    ("krájená rajčata v plechovce", "canned chopped tomatoes", "Czech", "krájená rajčata v plechovce"),
    ("kokosové mléko", "canned coconut milk", "Czech", "kokosové mléko"),
    ("sušené fazole", "canned beans", "Czech", "sušené fazole"),
    ("grana padano", "grana padano", "German", "grana padano"),
])
def test_named(name: str, name_en: str | None, language: str, shelf: str) -> None:
    assert shelf_name(name, name_en, language) == shelf


def test_a_name_too_long_for_the_word_tinned_stays() -> None:
    name = "bílé fazole " + "x" * 85
    assert shelf_name(name, "canned beans", "Czech") == name


def test_the_table_knows_tinned_beans_by_that_name() -> None:
    assert tin_of("bílé fazole v konzervě") == tin_of("bílé fazole v nálevu") is not None
    assert food_key("bílé fazole v konzervě") == food_key("bílé fazole v nálevu") != food_key("bílé fazole")


@pytest.mark.parametrize(("asked", "at_home"), [
    ("parmazán", "tvrdý sýr italského typu"), ("tvrdý sýr italského typu", "parmazán"),
    ("tvrdý sýr", "tvrdý sýr italského typu"), ("parmazán", "pecorino"),
])
def test_one_italian_hard_cheese_does_for_another(asked: str, at_home: str) -> None:
    assert food_key(at_home) in does_as_well(food_key(asked))
