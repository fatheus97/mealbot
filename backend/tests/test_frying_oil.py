"""Nothing is fried or baked in linseed oil, and what is breaded gets enough oil (services/frying_oil.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.frying_oil import enough_oil_for_breading, fry_in_another_oil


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


def _bread(oil: float, *steps: str) -> list[str]:
    meal = PlannedMeal(
        name="x", meal_type=MealType.MAIN_COURSE, steps=list(steps),
        ingredients=[IngredientAmount(name="slunečnicový olej", quantity_grams=oil), IngredientAmount(name="strouhanka", quantity_grams=80)],
    )
    enough_oil_for_breading([meal])
    return meal.steps


CZ = "Oleje má být tolik, aby obalené kusy byly ponořené asi do poloviny, podle potřeby ho přilijte."
COAT = "Obalte řízky v mouce, vejci a strouhance."


@pytest.mark.parametrize(("coat", "fry", "read"), [
    (COAT, "Rozehřejte 50 g oleje na pánvi. Řízky smažte 8 minut.", f"Rozehřejte 50 g oleje na pánvi. {CZ} Řízky smažte 8 minut."),
    (COAT, "Řízky smažte na oleji 8 minut", f"Řízky smažte na oleji 8 minut. {CZ}"),
    ("Obaľte rezne v múke, vajci a strúhanke.", "Rezne vyprážajte na rozohriatom oleji.", "Rezne vyprážajte na rozohriatom oleji. Oleja má byť toľko, aby obalené kusy boli ponorené asi do polovice, podľa potreby ho prilejte."),
    ("Coat the fish in 80 g breadcrumbs.", "Heat 2.5 tablespoons of oil in a pan. Fry the fish.", "Heat 2.5 tablespoons of oil in a pan. The oil should come about halfway up the breaded pieces, so add more if it does not. Fry the fish."),
])
def test_what_is_breaded_needs_more_than_a_film_of_oil(coat: str, fry: str, read: str) -> None:
    assert _bread(50, "Rozehřejte 1 lžíci oleje na cibuli.", coat, fry) == ["Rozehřejte 1 lžíci oleje na cibuli.", coat, read]


@pytest.mark.parametrize(("oil", "steps"), [
    (200, (COAT, "Rozehřejte 200 g oleje a řízky smažte.")),
    (50, (COAT, "Rozehřejte vrstvu oleje asi 1 cm a řízky smažte.")),
    (50, (COAT, "Pokapejte olejem a pečte v troubě 25 minut.")),
    (50, ("Maso smíchejte se strouhankou.", "Karbanátky smažte na oleji.")),
    (50, ("Heat the oil and fry the onion.", "Sprinkle with breadcrumbs and toss to coat.")),
])
def test_no_word_about_the_oil_where_it_is_enough_or_nothing_is_breaded(oil: float, steps: tuple[str, ...]) -> None:
    assert _bread(oil, *steps) == list(steps)
