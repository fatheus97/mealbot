"""The list of ingredients has the salt and the spices the steps put in (services/seasonings.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.seasonings import list_what_is_used


def _listed(foods: dict[str, float], *steps: str, spice: bool = False) -> dict[str, float]:
    meal = PlannedMeal(
        name="x", meal_type=MealType.DINNER, steps=list(steps),
        ingredients=[IngredientAmount(name=name, quantity_grams=grams, is_spice=spice) for name, grams in foods.items()],
    )
    list_what_is_used([meal])
    list_what_is_used([meal])
    assert meal.steps == list(steps)
    return {ing.name: ing.quantity_grams for ing in meal.ingredients}


@pytest.mark.parametrize(("foods", "steps", "read"), [
    ({"salt": 4, "black pepper": 2}, ("Season with half a teaspoon of salt and a pinch of black pepper.",), {"salt": 4, "black pepper": 0.5}),
    ({"salt": 4, "black pepper": 2}, ("Add 1 tsp salt and 1 tsp pepper.", "Add a pinch of sea salt. Taste the dish and add salt if it needs any."), {"salt": 6.5, "black pepper": 2}),
    ({"paprika": 2, "red bell pepper": 150, "black pepper": 2}, ("Dice 150 g bell pepper.", "Stir in 2 tablespoons of smoked paprika and half a teaspoon of black pepper."),
     {"paprika": 12, "red bell pepper": 150, "black pepper": 1}),
    ({"sůl": 4, "mletý černý pepř": 2, "kmín": 2}, ("Maso osolte půl lžičkou soli a opepřete špetkou mletého černého pepře.", "Přidejte 1 lžičku kmínu a 2 špetky soli. Jídlo ochutnejte a podle potřeby dosolte."),
     {"sůl": 4, "mletý černý pepř": 0.5, "kmín": 2}),
    ({"sůl": 2, "mletá sladká paprika": 10, "mletá uzená paprika": 2}, ("Vmíchejte 2 lžičky sladké papriky, 1 lžičku uzené papriky a 1 lžičku soli.",), {"sůl": 6, "mletá sladká paprika": 4, "mletá uzená paprika": 2}),
    ({"sušená majoránka": 3, "sůl": 1}, ("Přisypte 1 lžičku majoránky a půl lžičky soli.",), {"sušená majoránka": 1, "sůl": 3}),
    ({"soľ": 3}, ("Pridajte 1 lyžičku soli a štipku soli.",), {"soľ": 6.5}),
])
def test_the_list_follows_the_steps(foods: dict[str, float], steps: tuple[str, ...], read: dict[str, float]) -> None:
    assert _listed(foods, *steps) == read


@pytest.mark.parametrize(("foods", "steps"), [
    ({"salt": 4}, ("Season with salt.", "Add a pinch of salt.")),  # how much is the first?
    ({"salt": 4, "black pepper": 3}, ("Add a pinch of salt and pepper, then salt the meat with the rest of the salt.",)),
    ({"salt": 4, "pepper": 4}, ("Add half a teaspoon each of salt and pepper.",)),
    ({"sůl": 2}, ("Přidejte třetinu lžičky soli.",)), ({"salt": 2}, ("Add 1/2 tsp salt.",)), ({"salt": 2}, ("Add 1-2 tsp salt.",)), ({"salt": 2}, ("Add three quarters of a teaspoon of salt.",)),
    ({"sweet paprika": 4, "smoked paprika": 4}, ("Add a pinch of paprika.",)),  # which one?
    ({"mletá paprika": 2.5}, ("Přidejte 1 lžičku mleté papriky.",)),  # as near as a spoon is
    ({"olive oil": 30}, ("Heat 1 tbsp of olive oil.",)), ({"garlic": 10}, ("Add 1 tsp garlic powder.",)),
    ({"salt": 4}, ("Put the meat in the pan.",)),
])
def test_what_is_not_clear_stays(foods: dict[str, float], steps: tuple[str, ...]) -> None:
    assert _listed(foods, *steps) == foods


def test_a_seasoning_without_an_amount_stays_one() -> None:
    assert _listed({"black pepper": 1}, "Add 2 tsp black pepper.", spice=True) == {"black pepper": 1}
