"""The table that says what a scanned food is called in the fridge
(app/core/shelf_names.py, data/names/shelf.csv)."""

from typing import Literal

import pytest

from app.core.dietary import Allergen, DietType
from app.core.food_key import does_as_well, food_key, own_key
from app.core.meal_types import MealType
from app.core.names_table import shelf_rows
from app.core.nutrition_reference import nutrition_reference
from app.core.shelf_names import is_given_up, shelf_name
from app.core.tins import tin_of
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.allergen_screen import edit_warnings
from app.services.diet_screen import foods_off_the_diet
from app.services.food_lookup import alike


def _meal(name: str) -> PlannedMeal:
    return PlannedMeal(
        name="x", meal_type=MealType.DINNER, steps=["x"],
        ingredients=[IngredientAmount(name=name, quantity_grams=100)],
    )


def _allergens(name: str) -> set[str]:
    return {w.allergen for w in edit_warnings(_meal(name), list(Allergen))}


def _is_off(name: str, diet: DietType, lang: str) -> bool:
    return foods_off_the_diet([_meal(name)], [diet], language=LANGUAGE[lang]) != []


LANGUAGE = {"cs": "Czech", "en": "English"}
RENAMED = [row for row in shelf_rows() if row[1] != row[2]]
_DIETS = (DietType.VEGETARIAN, DietType.VEGAN, DietType.PESCATARIAN, DietType.HALAL, DietType.KOSHER)
#: Names the diet lists read wrong, or whose new name says it in another word.
_NO_MEAT_IN_IT = {"beyond burger", "maso ze slávek", "mussel meat", "vanilkový cukr bourbon", "zlatý klas pudink"}


def test_the_table_is_large() -> None:
    assert len(shelf_rows()) > 5900
    assert len(RENAMED) > 3200


def test_no_new_name_hides_an_allergen() -> None:
    # The name in the fridge is what a recipe is screened by. It may say more than
    # the old one ("horalky" are peanut wafers): that warns, and hides nothing.
    assert [(name, shelf, lost) for _, name, shelf in RENAMED if (lost := _allergens(name) - _allergens(shelf))] == []


def test_no_new_name_hides_what_a_diet_leaves_out() -> None:
    hidden = {
        name for lang, name, shelf in RENAMED for diet in _DIETS
        if _is_off(name, diet, lang) and not _is_off(shelf, diet, lang)
    }
    assert hidden == _NO_MEAT_IN_IT


def test_a_new_name_is_the_same_food() -> None:
    table = nutrition_reference()
    wrong = []
    for lang, name, shelf in RENAMED:
        known_as: Literal["cs", "en"] = "cs" if lang == "cs" else "en"
        if (was := table.lookup(known_as, name)) is None:
            continue
        now = table.lookup(known_as, shelf)
        if now is None or (now[1].id != was[1].id and (now[0].state != was[0].state or not alike(now[1], was[1]))):
            wrong.append((name, shelf))
    assert wrong == []


def test_frozen_food_stays_frozen() -> None:
    # Fish fingers are never sold any other way.
    assert {
        name for _, name, shelf in RENAMED for word in ("mražen", "frozen") if word in name and word not in shelf
    } == {"mražené rybí prsty"}


def test_a_new_name_is_final() -> None:
    own = {(lang, name) for lang, name, shelf in shelf_rows() if name == shelf}
    assert [(name, shelf) for lang, name, shelf in RENAMED if (lang, shelf) not in own] == []
    assert [s for lang, _, s in RENAMED if shelf_name(s, None, LANGUAGE[lang]) != s] == []


def test_two_spellings_of_one_food_get_one_name() -> None:
    names: dict[tuple[str, str], set[str]] = {}
    for lang, name, shelf in shelf_rows():
        names.setdefault((lang, own_key(name)), set()).add(shelf)
    assert {key: found for key, found in names.items() if len(found) > 1} == {}
    assert len({row[:2] for row in shelf_rows()}) == len(shelf_rows())


def test_the_shopping_list_and_the_cook_go_by_the_table() -> None:
    # All but "sweet paprika", which is "paprika": in Czech that is the vegetable.
    assert [(n, s) for _, n, s in RENAMED if food_key(n) != food_key(s)] == [("sweet paprika", "paprika")]
    assert food_key("paprika") == own_key("paprika")


def test_two_foods_of_the_table_stay_two() -> None:
    # The languages meet ("cheddar" is "čedar"), and a wrong meeting would make
    # one food of two that a shopper of one language tells apart.
    foods: dict[tuple[str, str], set[str]] = {}
    for lang, _, shelf in shelf_rows():
        foods.setdefault((lang, food_key(shelf)), set()).add(shelf)
    assert [sorted(found) for found in foods.values() if len({own_key(s) for s in found}) > 1] == [
        ["pepperoni", "spicy salami"],  # both are "pikantní salám" in Czech
    ]


def test_every_name_can_be_kept() -> None:
    # As the model is asked to write them, so that "in these very words" holds.
    assert [n for _, *names in shelf_rows() for n in names if n != n.strip().lower() or not n or len(n) > 100] == []


def test_only_the_very_words_are_given_up() -> None:
    assert is_given_up("Grana Padano", "Czech")
    assert not is_given_up("tvrdý sýr italského typu", "Czech")
    assert not is_given_up("sýr eidam", "Czech")
    # A name of the table that stays as it is, and one that only Czech replaces.
    assert not is_given_up("eidam", "Czech")
    assert is_given_up("cheddar", "Czech")
    assert not is_given_up("cheddar", "English")
    assert not is_given_up("grana padano", "German")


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
    ("bílé fazole v nálevu", "canned white beans", "Czech", "bílé fazole v konzervě"),
    ("krájená rajčata v plechovce", "canned chopped tomatoes", "Czech", "rajčata v konzervě"),
    ("Jamón Serrano", "serrano ham", "Czech", "sušená šunka"),
    # Cut or not, it is the same food. Stock and sugar in cubes are not.
    ("Uzený losos plátky", "smoked salmon slices", "Czech", "uzený losos"),
    ("pancetta kostky", "diced pancetta", "Czech", "pancetta"),
    ("diced pancetta", None, "English", "pancetta"),
    ("mozzarella na kostky", None, "Czech", "mozzarella"),
    ("pickled cucumber slices", None, "English", "gherkins"),
    ("vývar kostky", "stock cubes", "Czech", "vývar kostky"),
    ("beef stock cubes", None, "English", "beef stock cubes"),
    ("něco neznámého plátky", None, "Czech", "něco neznámého plátky"),
    ("eidam 30 %", "edam", "Czech", "eidam 30 %"),
    ("něco, co tabulka nezná", None, "Czech", "něco, co tabulka nezná"),
    ("kokosové mléko", "canned coconut milk", "Czech", "kokosové mléko"),
    ("sušené fazole", "canned beans", "Czech", "suché fazole"),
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
