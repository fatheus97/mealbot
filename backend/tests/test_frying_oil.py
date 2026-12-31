"""Nothing is fried or baked in linseed oil (services/frying_oil.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.frying_oil import fry_in_another_oil


def _after(oil: str, step: str, *others: str, home: tuple[str, ...] = (), name_en: str | None = None) -> PlannedMeal:
    meal = PlannedMeal(
        name="x", meal_type=MealType.MAIN_COURSE, steps=[step],
        ingredients=[IngredientAmount(name=name, name_en=name_en if name == oil else None, quantity_grams=15) for name in (oil, *others)],
    )
    fry_in_another_oil([meal], home=home)
    return meal


@pytest.mark.parametrize(("oil", "step", "home", "after", "bought"), [
    ("lněný olej", "Na pánvi rozehřejte 1,5 lžíce lněného oleje a přidejte mrkev.", (), "Na pánvi rozehřejte 1,5 lžíce slunečnicového oleje a přidejte mrkev.", "slunečnicový olej"),
    ("lněný olej", "Rozehřejte pánev s lněným olejem.", ("mrkev", "Řepkový olej"), "Rozehřejte pánev s řepkovým olejem.", "řepkový olej"),
    ("lněný olej", "Cibuli opékejte na 1 lžíci lněného oleje.", (), "Cibuli opékejte na 1 lžíci slunečnicového oleje.", "slunečnicový olej"),
    ("lněný olej", "Smažte vejce na lněném oleji.", (), "Smažte vejce na slunečnicovém oleji.", "slunečnicový olej"),
    ("olej z lněných semínek", "Brambory potřete olejem z lněných semínek a pečte 30 minut.", (), "Brambory potřete slunečnicovým olejem a pečte 30 minut.", "slunečnicový olej"),
    ("ľanový olej", "Rozohrejte 1 lyžicu ľanového oleja.", (), "Rozohrejte 1 lyžicu slnečnicového oleja.", "slnečnicový olej"),
    ("flaxseed oil", "Heat 15 g flaxseed oil in a pan.", ("olive oil",), "Heat 15 g olive oil in a pan.", "olive oil"),
    ("linseed oil", "Toss the carrots with the linseed oil and roast for 30 minutes.", (), "Toss the carrots with the sunflower oil and roast for 30 minutes.", "sunflower oil"),
])
def test_what_is_heated_is_another_oil(oil: str, step: str, home: tuple[str, ...], after: str, bought: str) -> None:
    meal = _after(oil, step, home=home)
    assert (meal.steps, [ing.name for ing in meal.ingredients]) == ([after], [bought])


@pytest.mark.parametrize(("oil", "step"), [
    ("lněný olej", "Zakápněte salát 2 lžičkami lněného oleje a promíchejte."),
    ("lněný olej", "Opečte chléb a pokapejte ho lněným olejem."),
    ("lněný olej", "Rozehřejte pánev, opečte chléb a pokapejte ho lněným olejem."),
    ("flaxseed oil", "Heat the soup, then drizzle it with flaxseed oil."),
    ("flaxseed oil", "Cook the pasta, drain, then toss in flaxseed oil."),
    ("flaxseed oil", "Cook the beans in water and dress with flaxseed oil."),
    ("lněný olej", "Opečte chléb na pánvi a zakápněte lněným olejem."),
    ("olej z vlašských ořechů", "Rozehřejte olej z vlašských ořechů."),
    ("olivový olej", "Rozehřejte lžíci olivového oleje."),
])
def test_on_cold_food_it_stays(oil: str, step: str) -> None:
    meal = _after(oil, step)
    assert (meal.steps, [ing.name for ing in meal.ingredients]) == ([step], [oil])


def test_the_oil_of_the_recipe_takes_it_over() -> None:
    meal = _after("lněný olej", "Rozehřejte lžíci lněného oleje.", "olivový olej")
    assert (meal.steps, [(ing.name, ing.quantity_grams) for ing in meal.ingredients]) == (["Rozehřejte lžíci olivového oleje."], [("olivový olej", 30)])


def test_the_english_name_goes_along() -> None:
    [oil] = _after("lněný olej", "Rozehřejte lžíci lněného oleje.", home=("olivový olej",), name_en="flaxseed oil").ingredients
    assert (oil.name, oil.name_en) == ("olivový olej", "olive oil")
