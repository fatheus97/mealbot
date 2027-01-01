"""The sauce first, then the pasta (services/step_order.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import PlannedMeal
from app.services.step_order import pasta_waits, sauce_before_pasta, toast_before_eggs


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


@pytest.mark.parametrize("last", ["Stir in the torn basil.", "Stir in the drained tuna and heat for 2 minutes."])
def test_what_only_finishes_the_sauce_comes_after_the_pasta(last: str) -> None:
    sauce, serve = "Simmer the sauce for 15 minutes.", "Toss the spaghetti into the sauce."
    meal = _meal(PASTA, sauce, last, serve)
    sauce_before_pasta([meal])
    assert meal.steps == [sauce, PASTA, last, serve]


def test_what_is_done_meanwhile_is_done_while_it_boils() -> None:
    assert pasta_waits(_meal(PASTA, "Meanwhile, chop the onion.", "Simmer the sauce for 12 minutes.", "Toss the spaghetti in.")) == 2
    assert pasta_waits(_meal(PASTA, "Mezitím nakrájejte 1 rajče.", "Toss the spaghetti in.")) == 0


@pytest.mark.parametrize("steps", [
    (PASTA, "Simmer the sauce for 8 minutes.", "Toss the spaghetti into the sauce."),  # not long
    (PASTA, "Simmer the sauce for 15 minutes.", "Grill the salmon for 8 minutes.", "Serve with the spaghetti."),  # fish does not wait
    (PASTA, "Simmer the sauce for 15 minutes.", "Fry the mince for 3 minutes.", "Serve with the spaghetti."),
    (PASTA, "Simmer the sauce for 15 minutes.", "Warm the beans for 6 minutes.", "Serve with the spaghetti."),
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


def _breakfast(*steps: str) -> list[str]:
    meal = PlannedMeal(name="Eggs", meal_type=MealType.BREAKFAST, steps=list(steps), ingredients=[])
    toast_before_eggs([meal])
    toast_before_eggs([meal])
    return meal.steps


POUR = "Pour the eggs into the pan and stir for 4 minutes until softly set."


@pytest.mark.parametrize(("steps", "read"), [
    (("Whisk 4 eggs.", POUR, "Toast 4 slices of bread.", "Serve the eggs on the toast."), ("Whisk 4 eggs.", "Toast 4 slices of bread.", POUR, "Serve the eggs on the toast.")),
    # Butter does not burn while the bread is in the toaster, and what is served is named again.
    (("Whisk 4 eggs.", "Melt 1 tbsp butter in a pan.", POUR, "Toast 100 g bread and serve alongside the eggs."),
     ("Whisk 4 eggs.", "Toast 100 g bread.", "Melt 1 tbsp butter in a pan.", POUR, "Serve the toast alongside the eggs.")),
    # An omelette is not left while it sets.
    (("Pour the eggs into the skillet.", "Cook the omelet for 3 minutes.", "Fold the omelet and cook for 2 minutes.", "Toast 2 slices of bread, then serve hot with the omelet."),
     ("Toast 2 slices of bread.", "Pour the eggs into the skillet.", "Cook the omelet for 3 minutes.", "Fold the omelet and cook for 2 minutes.", "Serve the toast hot with the omelet.")),
    # Nor do spring onions wait in hot butter, if the toast does not wait too long for it.
    (("Melt 1 tbsp butter in a pan.", "Add the scallions and cook for 2 minutes.", "Whisk 4 eggs.", POUR, "Toast 2 slices of bread and serve the scrambled eggs and scallions on top."),
     ("Toast 2 slices of bread.", "Melt 1 tbsp butter in a pan.", "Add the scallions and cook for 2 minutes.", "Whisk 4 eggs.", POUR, "Serve the scrambled eggs and scallions on the toast.")),
    (("Melt 1 tbsp butter in a pan.", "Add the onions and cook for 9 minutes.", POUR, "Toast 2 slices of bread."),
     ("Melt 1 tbsp butter in a pan.", "Add the onions and cook for 9 minutes.", "Toast 2 slices of bread.", POUR)),
    (("Rozšlehejte 4 vejce.", "Vejce vlijte na pánev a smažte 5 minut.", "Opečte 2 krajíce chleba a podávejte s omeletou."),
     ("Rozšlehejte 4 vejce.", "Opečte 2 krajíce chleba.", "Vejce vlijte na pánev a smažte 5 minut.", "Opečený chléb podávejte s omeletou.")),
    (("Vajcia vlejte na panvicu a miešajte 4 minúty.", "Opečte 2 krajce chleba a podávajte s praženicou."),
     ("Opečte 2 krajce chleba.", "Vajcia vlejte na panvicu a miešajte 4 minúty.", "Opečený chlieb podávajte s praženicou.")),
])
def test_the_bread_is_toasted_before_the_eggs_go_into_the_pan(steps: tuple[str, ...], read: tuple[str, ...]) -> None:
    assert _breakfast(*steps) == list(read)


@pytest.mark.parametrize("steps", [
    (), (POUR,), ("Toast 2 slices of bread.", POUR), (POUR, "Meanwhile, toast 2 slices of bread."), ("Cook 2 eggs in a pan of simmering water for 8 minutes.", "Toast 2 slices of bread."),
    (POUR, "Toast 2 slices of bread and spread with the remaining butter."), ("Fry the eggs in the pan for 15 minutes.", "Toast 2 slices of bread."),
    ("Fry the bacon in a pan for 5 minutes.", "Toast 2 slices of bread."), ("Cook the eggs in the pan for 4 minutes.", "Dice the tomatoes.", "Toast 2 slices of bread."),
])
def test_toast_that_is_early_enough_or_tied_stays(steps: tuple[str, ...]) -> None:
    assert _breakfast(*steps) == list(steps)
