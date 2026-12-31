"""Poultry, pork, liver and minced meat never stay pink (services/recipe_wording.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.recipe_wording import cook_through


def _after(food: str, step: str, *others: str) -> str:
    meal = PlannedMeal(
        name="x", meal_type=MealType.MAIN_COURSE, steps=[step],
        ingredients=[IngredientAmount(name=name, quantity_grams=250) for name in (food, *others)],
    )
    cook_through([meal])
    return meal.steps[0]


@pytest.mark.parametrize(("food", "step", "after"), [
    ("kuřecí játra", "Opečte játra z každé strany 5 minut, dokud jsou uvnitř stále růžová.", "Opečte játra z každé strany 5 minut, dokud uvnitř nezmizí růžová barva."),
    ("kuracia pečeň", "Pečeň opekajte 4 minúty, aby zostala vnútri ružová.", "Pečeň opekajte 4 minúty, kým vnútri nezmizne ružová farba."),
    ("chicken liver", "Fry the livers for 2 minutes per side until still slightly pink inside.", "Fry the livers for 2 minutes per side until cooked through."),
    ("ground beef", "Cook the ground beef patties 3 minutes per side for medium-rare.", "Cook the ground beef patties 3 minutes per side until cooked through."),
    ("duck breast", "Roast for 8 minutes until pink in the middle, then rest.", "Roast for 8 minutes until cooked through, then rest."),
    ("pork chop", "Fry the pork so that it stays slightly pink.", "Fry the pork until cooked through."),
    ("sausage", "Cook the sausages medium-rare.", "Cook the sausages until cooked through."),
    ("pork chop", "The pork should be slightly pink.", "The pork should be cooked through."),
    # The step does not say when liver is done.
    ("chicken liver", "Season the livers with pink pepper and fry for 6 minutes.", "Season the livers with pink pepper and fry for 6 minutes. No pink may be left inside."),
    ("kuřecí játra", "Přidejte kuřecí játra a zprudka opékejte 3 minuty, aby zůstala šťavnatá.",
     "Přidejte kuřecí játra a zprudka opékejte 3 minuty, aby zůstala šťavnatá. Uvnitř už nesmí být růžová."),
    ("chicken liver", "Fry the livers for 6 minutes.", "Fry the livers for 6 minutes. No pink may be left inside."),
])
def test_what_must_be_cooked_through_is(food: str, step: str, after: str) -> None:
    assert _after(food, step) == after


@pytest.mark.parametrize(("food", "step"), [
    ("hovězí steak", "Osolte, přidejte mletý pepř a opékejte 3 minuty, dokud je uvnitř růžový."),
    ("beef steak", "Season with ground pepper and sear 3 minutes per side for medium-rare."),
    ("beef steak", "Sear the steak until pink in the middle, then add the chicken stock."),
    ("kuřecí prsa", "Opékejte kuřecí prsa 8 minut, dokud nejsou uvnitř růžová."),
    ("kuřecí prsa", "Opékejte kuřecí prsa dorůžova 8 minut."),
    ("chicken breast", "Cook the chicken for 8 minutes until no longer pink."),
    ("chicken breast", "Season the chicken with pink pepper."),
    ("chicken breast", "Cook the chicken until it loses its pink."),
    ("hovězí svíčková", "Hovězí panenku opečte, dokud je uvnitř růžová."),
    ("hovädzia pečienka", "Pečienku opekajte 20 minút."),
    ("kuřecí játra", "Opékejte játra 6 minut, dokud nebudou propečená."),
    ("játrová paštika", "Namažte játrovou paštiku na opečený chléb."),
])
def test_what_is_right_stays(food: str, step: str) -> None:
    assert _after(food, step) == step


def test_a_steak_beside_pork_stays_pink() -> None:
    step = "Sear the steak 3 minutes per side for medium-rare."
    assert _after("beef steak", step, "pork belly") == step
