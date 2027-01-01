"""A dish that has its salt from broth or soy sauce is salted to taste (services/salt.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.salt import salt_to_taste, taste_a_main

CZ = "Jídlo ochutnejte a podle potřeby dosolte."
EN = "Taste the dish and add salt if it needs any."


def _after(foods: dict[str, float], *steps: str) -> PlannedMeal:
    meal = PlannedMeal(
        name="x", meal_type=MealType.SOUP, steps=list(steps),
        ingredients=[IngredientAmount(name=name, quantity_grams=grams) for name, grams in foods.items()],
    )
    salt_to_taste([meal])
    return meal


def _salt(meal: PlannedMeal) -> float:
    return next(ing.quantity_grams for ing in meal.ingredients if ing.name in ("sůl", "soľ", "salt"))


@pytest.mark.parametrize(("foods", "step", "read", "salt"), [
    ({"zeleninový vývar": 1000, "sůl": 4}, "Zalijte 1000 ml vývaru, přidejte 1 lžičku soli a vařte 20 minut.",
     "Zalijte 1000 ml vývaru, přidejte špetku soli a vařte 20 minut.", 0.5),
    ({"sójová omáčka": 30, "sůl": 2}, "Maso osolte půl lžičkou soli a přelijte 2 lžícemi sójové omáčky.",
     "Maso osolte špetkou soli a přelijte 2 lžícemi sójové omáčky.", 0.5),
    ({"chicken broth": 1000, "salt": 3}, "Add 1000 g chicken broth, 1.5 teaspoons of cumin and half a teaspoon of sea salt.",
     "Add 1000 g chicken broth, 1.5 teaspoons of cumin and a pinch of sea salt.", 0.5),
    ({"vegetable stock cube": 10, "salt": 4}, "Crumble in the stock cube and 1 teaspoon of salt.", "Crumble in the stock cube and a pinch of salt.", 0.5),
])
def test_the_teaspoon_becomes_a_pinch(foods: dict[str, float], step: str, read: str, salt: float) -> None:
    meal = _after(foods, step, "Podávejte" if "sůl" in foods else "Serve.")
    assert meal.steps == [f"{read} {CZ if 'sůl' in foods else EN}", "Podávejte" if "sůl" in foods else "Serve."]
    assert _salt(meal) == salt


def test_a_half_spoon_more_and_a_cheerful_end() -> None:
    meal = _after({"vývar": 1000, "sůl": 6}, "Zalijte vývarem a přidejte 1,5 lžičky soli.", "Dobrou chuť!")
    assert meal.steps == [f"Zalijte vývarem a přidejte špetku soli. {CZ}", "Dobrou chuť!"]


def test_it_is_tasted_before_it_is_on_the_plates() -> None:
    meal = _after({"chicken broth": 1000, "salt": 6}, "Add the broth and 1 teaspoon of salt.", "Simmer for 20 minutes!", "Ladle into bowls and serve.")
    assert meal.steps[1:] == ["Simmer for 20 minutes. Taste the dish and add salt if it needs any.", "Ladle into bowls and serve."]


def test_the_list_never_goes_up() -> None:
    assert _salt(_after({"vývar": 1000, "sůl": 0.4}, "Zalijte vývarem a přidejte půl lžičky soli.")) == 0.4


def test_a_quarter_of_a_teaspoon_is_a_spoon_too() -> None:
    assert _after({"vývar": 1000, "sůl": 2}, "Zalijte vývarem a přidejte čtvrt lžičky soli.", "Podávejte.").steps[0].startswith("Zalijte vývarem a přidejte špetku soli.")


def test_slovak_is_told_in_slovak() -> None:
    meal = _after({"zeleninový vývar": 800, "soľ": 4}, "Prilejte vývar a pridajte 1 lyžičku soli.")
    assert meal.steps == ["Prilejte vývar a pridajte štipku soli. Jedlo ochutnajte a podľa potreby dosoľte."]


def test_the_water_for_the_rice_keeps_its_salt() -> None:
    water = "Boil 160 g rice in 320 ml water with half a teaspoon of salt."
    meal = _after({"soy sauce": 40, "salt": 4}, water, "Add 40 g soy sauce and half a teaspoon of salt.")
    assert meal.steps == [water, f"Add 40 g soy sauce and a pinch of salt. {EN}"]
    assert _salt(meal) == 2.3


@pytest.mark.parametrize(("foods", "steps"), [
    ({"vývar": 200, "sůl": 4}, ("Zalijte vývarem a přidejte 1 lžičku soli.",)),  # 200 g of broth salt no pot
    ({"vývar se sníženým obsahem soli": 1000, "sůl": 4}, ("Zalijte vývarem a přidejte 1 lžičku soli.",)),
    ({"vývar bez soli": 1000, "sůl": 4}, ("Zalijte vývarem a přidejte 1 lžičku soli.",)),
    ({"low-sodium chicken broth": 1000, "salt": 4}, ("Add the broth and 1 teaspoon of salt.",)),
    ({"klobása": 300, "sůl": 4}, ("Brambory rozmačkejte s 1 lžičkou soli.",)),  # the sausage lies next to them
    ({"soy sauce": 40, "salt": 1}, ("Add the soy sauce and a pinch of salt.",)),
    ({"soy sauce": 40, "salt": 2}, ("Boil the rice in water with half a teaspoon of salt.", "Add the soy sauce.")),
    ({"soy sauce": 40}, ("Add the soy sauce.",)),
])
def test_the_rest_stays_as_written(foods: dict[str, float], steps: tuple[str, ...]) -> None:
    meal = _after(foods, *steps)
    assert meal.steps == list(steps)
    assert {ing.name: ing.quantity_grams for ing in meal.ingredients} == foods


@pytest.mark.parametrize(("meal_type", "foods", "last", "tasted"), [
    (MealType.DINNER, {"brambory": 600, "sůl": 2}, "Podávejte s rybou.", True),
    (MealType.DINNER, {"cuketa": 400, "sůl": 2}, "Podávejte s rybou.", True),  # no sugar
    (MealType.DINNER, {"cukrová kukuřice": 400, "sůl": 2}, "Podávejte s rybou.", True),
    (MealType.DINNER, {"cukrový hrášek": 400, "sůl": 2}, "Podávejte s rybou.", True),
    (MealType.DINNER, {"sugar snap peas": 400, "sůl": 2}, "Podávejte s rybou.", True),
    (MealType.DINNER, {"červené zelí": 600, "cukr": 15, "sůl": 2}, "Podávejte s kachnou.", True),
    (MealType.BREAKFAST, {"vejce": 240, "sůl": 2}, "Podávejte s chlebem.", False),  # enough for eggs
    (MealType.LUNCH, {"mléko": 600, "cukr": 20, "sůl": 1}, "Podávejte teplé.", False),  # sweet porridge
    (MealType.DINNER, {"brambory": 600, "sůl": 2}, "Dochuťte podle chuti.", False),  # says so itself
])
def test_a_savoury_main_meal_is_tasted(meal_type: MealType, foods: dict[str, float], last: str, tasted: bool) -> None:
    meal = PlannedMeal(name="x", meal_type=meal_type, steps=["Přidejte čtvrt lžičky soli.", last],
                       ingredients=[IngredientAmount(name=n, quantity_grams=g) for n, g in foods.items()])
    taste_a_main([meal])
    taste_a_main([meal])
    assert meal.steps == [f"Přidejte čtvrt lžičky soli.{' ' + CZ if tasted else ''}", last]
