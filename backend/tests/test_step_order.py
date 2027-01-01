"""The sauce first, then the pasta (services/step_order.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import PlannedMeal
from app.services.step_order import pasta_waits, sauce_before_pasta


def _meal(*steps: str) -> PlannedMeal:
    return PlannedMeal(name="x", meal_type=MealType.MAIN_COURSE, ingredients=[], steps=list(steps))


@pytest.mark.parametrize(("pasta", "fry", "sauce", "serve"), [
    ("Boil 160 g spaghetti for 10 minutes, then drain.", "Fry the onion for 5 minutes.", "Add the tomatoes and simmer for 15 minutes.", "Toss the spaghetti into the sauce."),
    ("Uvařte 160 g těstovin a sceďte je.", "Cibuli opékejte 5 minut.", "Přilijte rajčata a duste 15 minut.", "Těstoviny promíchejte s omáčkou."),
    ("Uvarte 160 g cestovín a sceďte ich.", "Cibuľu opekajte 5 minút.", "Prilejte paradajky a duste 15 minút.", "Cestoviny premiešajte s omáčkou."),
])
def test_the_pasta_is_boiled_when_its_sauce_is_done(pasta: str, fry: str, sauce: str, serve: str) -> None:
    meal = _meal("Chop the onion.", pasta, fry, sauce, serve)
    assert pasta_waits(meal) == 20
    sauce_before_pasta([meal])
    assert meal.steps == ["Chop the onion.", fry, sauce, pasta, serve]
    assert pasta_waits(meal) == 0


PASTA = "Boil 160 g spaghetti for 10 minutes, then drain."


@pytest.mark.parametrize("steps", [
    (PASTA, "Simmer the sauce for 8 minutes.", "Toss the spaghetti into the sauce."),  # not long
    (PASTA, "Simmer the sauce for 15 minutes.", "Grill the salmon for 8 minutes.", "Serve with the spaghetti."),  # fish does not wait
    (PASTA, "Meanwhile, simmer the sauce for 15 minutes.", "Toss the spaghetti into the sauce."),
    (PASTA, "Simmer the sauce with 100 ml pasta water for 15 minutes.", "Toss the spaghetti into the sauce."),
    (PASTA, "Simmer the sauce for 15 minutes."),
    ("Uvařte těstoviny a sledujte je.", "Omáčku duste 15 minut.", "Těstoviny promíchejte s omáčkou."),  # watched, not drained
    ("Cook the rice under a lid for 15 minutes.", "Simmer the sauce for 15 minutes.", "Serve with the rice."),  # it stays hot
])
def test_the_rest_stays_in_its_order(steps: tuple[str, ...]) -> None:
    meal = _meal(*steps)
    sauce_before_pasta([meal])
    assert meal.steps == list(steps)
