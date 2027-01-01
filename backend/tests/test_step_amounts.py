"""Amounts in the steps after one on the list changed, and batter that would be like water."""

from unittest.mock import AsyncMock

import pytest

from app.core.config import settings
from app.core.dietary import Allergen
from app.core.meal_types import MealType
from app.llm.client import llm_client
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
)
from app.services.allergen_screen import edit_warnings
from app.services.meal_planner import generate_partial_day
from app.services.step_amounts import follow_the_list, lemon_as_listed, say_amount, thicken_batter

POUR = "Přidejte k banánu 120 g ovesných vloček, 1 vejce, špetku soli a přilijte 600 ml ovesného nápoje."


def _meal(name: str, foods: dict[str, float], *steps: str) -> PlannedMeal:
    return PlannedMeal(name=name, meal_type=MealType.SWEET_BREAKFAST, steps=list(steps), ingredients=[
        IngredientAmount(name=food, quantity_grams=grams) for food, grams in foods.items()
    ])


@pytest.mark.parametrize(("step", "food", "old", "new", "said"), [
    (POUR, "ovesný nápoj", 600, 240, POUR.replace("600", "240")),
    ("Přilijte 0,6 l mléka.", "mléko", 600, 240, "Přilijte 240 ml mléka."),
    ("Přilijte mléko (600 ml).", "mléko", 600, 240, "Přilijte mléko (240 ml)."),
    ("Whisk 200 g flour with 200 ml milk.", "whole milk", 200, 150, "Whisk 200 g flour with 150 ml milk."),
    ("Smíchejte 200 g cukru a 200 g mouky.", "hladká mouka", 200, 150, "Smíchejte 200 g cukru a 150 g mouky."),
    ("Nastrouhejte 100 g cukety a přidejte 100 g cukru.", "cukr", 100, 50, "Nastrouhejte 100 g cukety a přidejte 50 g cukru."),
    ("Oloupejte 150 g rajčat.", "rajče", 150, 100, "Oloupejte 100 g rajčat."),
    ("Nakrájajte 100 g párkov.", "párky", 100, 60, "Nakrájajte 60 g párkov."),
    ("Přidejte 100 g rybízu, 100 g rýžové mouky a 100 g ryby.", "ryba", 100, 80, "Přidejte 100 g rybízu, 100 g rýžové mouky a 80 g ryby."),
    # Another amount, another food, a temperature: as they were.
    ("Přilijte 200 ml mléka, pak zbytek.", "mléko", 600, 240, None),
    ("Rozpusťte 50 g másla.", "olej", 50, 30, None),
    ("Pečte na 200 °C 20 minut, pak přidejte sýr.", "sýr", 200, 100, None),
    ("Přidejte 1 200 g brambor.", "brambory", 200, 100, None),
])
def test_an_amount_changes_with_its_food(step: str, food: str, old: float, new: float, said: str | None) -> None:
    assert say_amount([step], food, old, new) == ([said or step], said is not None)


def test_the_steps_follow_an_edited_list() -> None:
    before = _meal("Lívance", {"ovesné vločky": 120, "ovesný nápoj": 600, "sůl": 1}, POUR)
    after = _meal("Lívance", {"ovesné vločky": 150, "ovesný nápoj": 300, "sůl": 1}, POUR)
    follow_the_list(after, before.ingredients, "Czech")
    assert after.steps == [POUR.replace("600", "300").replace("120", "150")]


def test_food_added_to_the_list_gets_into_the_step_where_most_of_it_is_mixed() -> None:
    before = _meal("Lívance", {"ovesné vločky": 120, "vejce": 55, "olej": 20})
    steps = ["Rozmačkejte banán.", POUR, "Rozehřejte pánev s olejem."]
    after = _meal("Lívance", {"ovesné vločky": 120, "vejce": 55, "olej": 20, "Špaldová mouka": 100, "Kypřicí prášek": 10}, *steps)
    follow_the_list(after, before.ingredients, "Czech")
    assert after.steps == [steps[0], f"{POUR} Přidejte i: Špaldová mouka (100 g), Kypřicí prášek (10 g).", steps[2]]
    # Saved once more, it is said already. So it is when somebody wrote it into the steps.
    again = after.model_copy(deep=True)
    follow_the_list(again, before.ingredients, "Czech")
    assert again.steps == after.steps


def test_an_added_allergen_is_warned_about_once() -> None:
    meal = _meal("Creamy pasta", {"pasta": 200, "double cream": 100}, "Boil the pasta.")
    follow_the_list(meal, meal.ingredients[:1], "English")
    assert meal.steps == ["Boil the pasta. Also add: double cream (100 g)."]
    assert [w.source for w in edit_warnings(meal, [Allergen.MILK])] == ["ingredient"]
    meal.steps = [f"{meal.steps[0]} Top with butter."]
    assert [w.source for w in edit_warnings(meal, [Allergen.MILK])] == ["ingredient", "step"]


def test_added_food_that_a_step_names_is_not_said_twice() -> None:
    meal = _meal("Omelette", {"egg": 110, "salt": 1, "cheddar": 40}, "Whisk the eggs with salt.", "Top with the cheddar.")
    follow_the_list(meal, meal.ingredients[:1], "English")
    assert meal.steps == ["Whisk the eggs with salt.", "Top with the cheddar."]
    czech = _meal("Omeleta", {"vejce": 110, "sůl": 1}, "Rozšlehejte vejce a osolte.")
    follow_the_list(czech, czech.ingredients[:1], "Czech")
    assert czech.steps == ["Rozšlehejte vejce a osolte."]


@pytest.mark.parametrize(("name", "foods", "steps", "liquid"), [
    ("Banánové ovesné lívance", {"banán": 240, "ovesné vločky": 120, "ovesný nápoj": 600, "vejce": 55}, [POUR], 240),
    ("Oat pancakes", {"rolled oats": 100, "milk": 500, "egg": 50}, ["Whisk 100 g rolled oats with 500 ml milk."], 200),
    # As thin as crepes get, a farinata, a sauce of the same milk, no batter at all.
    ("Lívance s ovocem", {"ovesné vločky": 100, "ovesný nápoj": 250}, ["Smíchejte se 250 ml ovesného nápoje."], 250),
    ("Chickpea pancake", {"chickpea flour": 180, "water": 540}, ["Whisk with 540 ml water."], 540),
    ("Palačinky s pudinkem", {"hladká mouka": 150, "mléko": 800}, ["Přilijte 300 ml mléka.", "Uvařte pudink z 500 ml mléka."], 800),
    ("Ovesná kaše", {"ovesné vločky": 120, "ovesný nápoj": 600}, ["Přilijte 600 ml ovesného nápoje."], 600),
])
def test_batter_like_water_gets_less_liquid(name: str, foods: dict[str, float], steps: list[str], liquid: float) -> None:
    meal = _meal(name, foods, *steps)
    thicken_batter([meal])
    poured = next(ing for ing in meal.ingredients if ing.name in ("ovesný nápoj", "milk", "water", "mléko"))
    assert poured.quantity_grams == liquid
    if liquid != foods[poured.name]:
        assert meal.steps == [steps[0].replace(f"{foods[poured.name]:.0f} ml", f"{liquid:.0f} ml")]
    else:
        assert meal.steps == steps


def test_two_liquids_both_get_less() -> None:
    meal = _meal("Palačinky", {"hladká mouka": 100, "mléko": 300, "voda": 300}, "Přilijte 300 ml mléka a 300 ml vody.")
    thicken_batter([meal])
    assert [i.quantity_grams for i in meal.ingredients] == [100, 100, 100]
    assert meal.steps == ["Přilijte 100 ml mléka a 100 ml vody."]


async def test_a_new_recipe_comes_with_batter_that_holds(monkeypatch: pytest.MonkeyPatch) -> None:
    foods = {"ovesné vločky": 120, "ovesný nápoj": 600, "vejce": 110}
    monkeypatch.setattr(settings, "llm_mock", False)
    monkeypatch.setattr(llm_client, "chat_json", AsyncMock(return_value=LlmDayResponse(meals=[GeneratedMeal(
        name="Ovesné lívance", meal_type=MealType.SWEET_BREAKFAST, steps=[POUR],
        ingredients=[IngredientAmount(name=food, quantity_grams=grams) for food, grams in foods.items()],
    )])))
    req = MealPlanRequest(language="Czech", stock_only=False)
    [meal] = (await generate_partial_day(req, [], ["sweet_breakfast"])).meals
    assert {i.name: i.quantity_grams for i in meal.ingredients}["ovesný nápoj"] == 240
    assert "240 ml ovesného nápoje" in meal.steps[0]


@pytest.mark.parametrize("steps", [[], [""], ["."], [" "], ["Salt."], ["Toast"], ["Serve."], ["Podávejte."], ["Vejce", ""]])
@pytest.mark.parametrize("foods", [{}, {"vejce": 220.0, "sůl": 2.0, "olej": 15.0, "rýže": 140.0, "chléb": 100.0}, {"salt": 0.1}])
@pytest.mark.parametrize("meal_type", [MealType.DINNER, MealType.BREAKFAST, MealType.SOUP])
async def test_a_recipe_with_hardly_any_steps_goes_through_all_the_rules(
    meal_type: MealType, foods: dict[str, float], steps: list[str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The model may leave the steps out. One such dish must not cost the whole day."""
    monkeypatch.setattr(settings, "llm_mock", False)
    monkeypatch.setattr(llm_client, "chat_json", AsyncMock(return_value=LlmDayResponse(meals=[GeneratedMeal(
        name="x", meal_type=meal_type, steps=steps, ingredients=[IngredientAmount(name=food, quantity_grams=grams) for food, grams in foods.items()],
    )])))
    for language in ("Czech", "English", "Slovak"):
        answer = await generate_partial_day(MealPlanRequest(language=language, stock_only=False), [], [meal_type.value])
        assert len(answer.meals) == 1


@pytest.mark.parametrize(("foods", "step", "read"), [
    ({"lemon": 50}, "Whisk the oil with the juice of 1 lemon.", "Whisk the oil with the juice of half a lemon."),
    ({"fresh lemon": 20}, "Squeeze one lemon over the fish.", "Squeeze half a lemon over the fish."),
    ({"citron": 50}, "Zakápněte šťávou z 1 citronu.", "Zakápněte šťávou z půlky citronu."),
    # A whole one on the list, a second one in the steps, its juice by the spoon, and another fruit.
    ({"lemon": 100}, "Add the juice of 1 lemon.", None), ({"lemon": 50}, "Add the juice of 1 lemon and cut 1 lemon into wedges.", None),
    ({"lemon juice": 30}, "Add the juice of 1 lemon.", None), ({"lemon": 50}, "Add 1 lemon wedge.", None), ({"lime": 50}, "Add the juice of 1 lime.", None),
])
def test_half_a_lemon_is_not_a_whole_one(foods: dict[str, float], step: str, read: str | None) -> None:
    meal = _meal("x", foods, step)
    lemon_as_listed([meal])
    lemon_as_listed([meal])
    assert meal.steps == [read or step]
