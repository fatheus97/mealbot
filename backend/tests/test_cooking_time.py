"""Time for cutting and boiling water in a recipe's total (app/services/cooking_time.py)."""
import pytest

from app.core.meal_types import MealType
from app.models.plan_models import PlannedMeal
from app.services.cooking_time import allow_for_the_work, minutes_in_steps


def _meal(total: int | None, *steps: str) -> PlannedMeal:
    return PlannedMeal(name="-", meal_type=MealType.HOT_DINNER, ingredients=[], steps=list(steps), total_time_minutes=total)


@pytest.mark.parametrize(("steps", "minutes"), [
    (["Chop the onion and fry it for 5 minutes.", "Simmer for 25 minutes."], 30),
    (["Vařte 20 minut.", "Opékejte z každé strany 4 minuty."], 28),
    (["Sear for 4 minutes per side.", "Rest 1 min."], 9),
    (["Varte 15 minút.", "Cook for 10-12 minutes."], 25),
    (["Peel 800 g potatoes.", "Bake at 200 °C."], 0),
    (["Add 2 minced garlic cloves and 3 mint leaves.", "Wrap 1 mince patty."], 0),
    (["Bake for 1 hour 30 minutes."], 90),
    (["Nechte kynout 1 hodinu.", "Duste 1,5 hodiny.", "Rest 1 h."], 210),
    (["Peel 2 ham hocks."], 0),
])
def test_the_minutes_of_the_steps(steps: list[str], minutes: int) -> None:
    assert minutes_in_steps(_meal(None, *steps)) == minutes


@pytest.mark.parametrize(("said", "cooking", "after"), [
    (35, 34, 40),  # one minute is left for the rest
    (40, 34, 45),
    (45, 34, 45),  # enough
    (10, 10, 10),  # a toast
    (None, 12, 20),
    (600, 590, 600),  # the most the field holds
])
def test_the_total_leaves_time_for_the_work(said: int | None, cooking: int, after: int) -> None:
    meal = _meal(said, "Peel the potatoes.", f"Simmer for {cooking} minutes.")
    allow_for_the_work([meal])
    assert meal.total_time_minutes == after


def test_a_recipe_without_any_minutes_gets_no_time() -> None:
    meal = _meal(None, "Butter the bread.")
    allow_for_the_work([meal])
    assert meal.total_time_minutes is None


@pytest.mark.parametrize(("said", "step", "after"), [
    (15, "Pečte v troubě 10 minut.", 25),  # a toast, and the oven is cold
    (None, "Bake in the oven for 20 minutes.", 35),
    (45, "Bake in the oven for 30 minutes.", 45),
    (15, "Fry for 10 minutes.", 15),
    (600, "Roast in the oven for 595 minutes.", 600),
])
def test_an_oven_has_to_get_hot(said: int | None, step: str, after: int) -> None:
    meal = _meal(said, "Butter the bread.", step)
    allow_for_the_work([meal])
    assert meal.total_time_minutes == after
