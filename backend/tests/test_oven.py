"""A recipe that bakes says first to heat the oven (services/oven.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import PlannedMeal
from app.services.oven import heat_the_oven


def _after(*steps: str, name: str = "x") -> list[str]:
    meal = PlannedMeal(name=name, meal_type=MealType.MAIN_COURSE, ingredients=[], steps=list(steps))
    heat_the_oven([meal])
    return meal.steps


@pytest.mark.parametrize(("step", "name", "first"), [
    ("Pečte v troubě při 180 stupních 40 minut.", "Kuře", "Předehřejte troubu na 180 °C."),
    ("Pečte v předehřáté troubě na 190°C 40 minut.", "Kuře", "Předehřejte troubu na 190 °C."),
    ("Pečte v troubě 30 minut.", "Brambory", "Předehřejte troubu na 200 °C."),
    ("Pečte v troubě 30 minut.", "Tvarohový koláč", "Předehřejte troubu na 180 °C."),
    ("Pečte v rúre pri 200 stupňoch 25 minút.", "Losos", "Predhrejte rúru na 200 °C."),
    ("Transfer to an oven preheated to 200 C and bake for 8 minutes.", "Frittata", "Preheat the oven to 200 °C."),
    ("Bake 1 lb potatoes in the oven for 40 minutes.", "Potatoes", "Preheat the oven to 400 °F."),
    ("Roast in the oven at 375°F for 40 minutes.", "Chicken", "Preheat the oven to 375 °F."),
])
def test_the_step_that_was_missing_comes_first(step: str, name: str, first: str) -> None:
    assert _after("Umyjte ruce.", step, name=name) == [first, "Umyjte ruce.", step]


@pytest.mark.parametrize("steps", [
    ("Předehřejte troubu na 200 °C.", "Pečte v troubě 30 minut."),
    ("Troubu předehřejte na 200 °C.", "Pečte v troubě 30 minut."),
    ("Mezitím zapněte troubu na 180 stupňů.", "Pečte v troubě 30 minut."),
    ("Preheat your oven to 200 °C.", "Bake in the oven for 30 minutes."),
    ("Heat the oven to 200 °C.", "Bake in the oven for 30 minutes."),
    ("Ohřejte v mikrovlnné troubě 2 minuty.",),
    ("Reheat in a microwave oven for 2 minutes.",),
    ("Opečte chléb na pánvi.",),
    ("Braise in a Dutch oven on the stove for 2 hours.",),
])
def test_nothing_is_said_twice(steps: tuple[str, ...]) -> None:
    assert _after(*steps) == list(steps)
