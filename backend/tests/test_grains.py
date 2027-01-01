"""Rice and quinoa keep their lid or are drained (services/grains.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.grains import cover_or_drain


def _said(*steps: str, name: str = "x", kind: MealType = MealType.DINNER, grain: str = "rice") -> list[str]:
    meal = PlannedMeal(name=name, meal_type=kind, steps=list(steps), ingredients=[IngredientAmount(name=grain, quantity_grams=140)])
    cover_or_drain([meal])
    cover_or_drain([meal])
    return meal.steps


@pytest.mark.parametrize(("step", "read"), [
    ("Put 140 g rice in a pot with 280 ml water and simmer for 15 minutes.", "Put 140 g rice in a pot with 280 ml water and simmer for 15 minutes. Keep the lid on."),
    ("Cook 140 g rice in 420 ml of water for 15 minutes", "Cook 140 g rice in 420 ml of water for 15 minutes. Drain off any water that is left."),
    ("Rinse the rice, then boil in water for 20 minutes. Taste it.", "Rinse the rice, then boil in water for 20 minutes. Drain off any water that is left. Taste it."),
    ("Vsypte 140 g rýže do hrnce, zalijte 300 ml vody a vařte 15 minut.", "Vsypte 140 g rýže do hrnce, zalijte 300 ml vody a vařte 15 minut. Hrnec mějte přikrytý."),
    ("Rýži zalijte dvojnásobným množstvím vody a vařte 18 minut.", "Rýži zalijte dvojnásobným množstvím vody a vařte 18 minut. Hrnec mějte přikrytý."),
    ("Put the rice in a pot with twice as much water and simmer for 15 minutes.", "Put the rice in a pot with twice as much water and simmer for 15 minutes. Keep the lid on."),
    ("Rýži zalijte vodou a vařte 18 minut.", "Rýži zalijte vodou a vařte 18 minut. Zbylou vodu slijte."),
    ("Ryžu dajte do 280 ml vody a varte 15 minút.", "Ryžu dajte do 280 ml vody a varte 15 minút. Hrniec majte prikrytý."),
])
def test_it_says_the_lid_or_the_draining(step: str, read: str) -> None:
    assert _said(step, "Serve.", grain="rýže" if "rýž" in step.lower() else "ryža" if "ryž" in step.lower() else "rice") == [read, "Serve."]


@pytest.mark.parametrize("steps", [
    ("Cook the rice in 280 ml water, covered, for 15 minutes.",), ("Boil the rice in water for 15 minutes.", "Drain and rinse it."),
    ("Rýži vařte v 280 ml vody pod pokličkou 15 minut.",), ("Rýži vařte ve vodě 15 minut, poté sceďte.",),
    ("Cook the rice in 300 ml water for 15 minutes, then fluff with a fork.",),
    ("Add the rice, the chicken and 400 ml water and simmer for 20 minutes.",),  # one pot
    ("Cook 140 g rice noodles in water for 4 minutes.",), ("Boil the potatoes in water for 20 minutes.",), ("Rinse the rice in water.",), ("Cook the rice in milk for 20 minutes.",),
])
def test_what_is_said_or_cooked_otherwise_stays(steps: tuple[str, ...]) -> None:
    assert _said(*steps) == list(steps)


def test_a_soup_and_a_risotto_keep_their_water() -> None:
    step = "Simmer the rice in 600 ml water for 20 minutes."
    assert _said(step, kind=MealType.SOUP) == [step]
    assert _said(step, name="Mushroom risotto") == [step]
