"""The list of ingredients has the salt and the spices the steps put in (services/seasonings.py)."""

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.seasonings import list_what_is_used, paprika_for_goulash, pepper_gently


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
    ({"salt": 6}, ("Add half an teaspoon of salt.",), {"salt": 3}),
    ({"olive oil": 30, "olives": 50}, ("Heat 1 tbsp olive oil in a pan.", "Add the olives and the vegetables."), {"olive oil": 15, "olives": 50}),
    ({"butter": 20}, ("Spread with 1 tbsp butter.", "Melt 1 tbsp of butter in a pan."), {"butter": 30}),
    ({"řepkový olej": 30, "máslo": 30}, ("Maso potřete 1 lžící řepkového oleje.", "Rozpalte pánev s 1 lžičkou oleje.", "Přidejte 1 lžíci másla."), {"řepkový olej": 20, "máslo": 15}),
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
    ({"olive oil": 30}, ("Heat 1 tbsp of olive oil.", "Brush the fish with oil.")), ({"butter": 30}, ("Melt 1 tbsp butter.", "Spread the remaining butter.")), ({"peanut butter": 30}, ("Stir in 1 tbsp peanut butter.",)),
    ({"butter": 150, "flour": 300}, ("Rub 1 tbsp butter into the tin.",)), ({"peanut butter": 40}, ("Add 1 tbsp peanut butter.",)), ({"garlic": 10}, ("Add 1 tsp garlic powder.",)),
    ({"salt": 4}, ("Put the meat in the pan.",)),
])
def test_what_is_not_clear_stays(foods: dict[str, float], steps: tuple[str, ...]) -> None:
    assert _listed(foods, *steps) == foods


def test_a_seasoning_without_an_amount_stays_one() -> None:
    assert _listed({"black pepper": 1}, "Add 2 tsp black pepper.", spice=True) == {"black pepper": 1}


@pytest.mark.parametrize(("name", "listed", "step", "read"), [
    ("Hovězí guláš s knedlíkem", {"mletá sladká paprika": 10}, "Cibuli orestujte a vmíchejte 2 lžičky mleté sladké papriky.", "Cibuli orestujte a vmíchejte 1,5 lžíce mleté sladké papriky."),
    ("Kuřecí prsa na paprice", {"mletá červená paprika": 5}, "Maso posypte 1 lžičkou mleté červené papriky a osolte.", "Maso posypte 2,5 lžičky mleté červené papriky a osolte."),
    ("Beef goulash", {"sweet paprika": 5}, "Stir in 1 teaspoon of sweet paprika.", "Stir in 2.5 teaspoons of sweet paprika."),
    # As listed, another dish, the hot one, not clear which, and the vegetable.
    ("Beef goulash", {"sweet paprika": 5}, "Stir in 2 teaspoons of sweet paprika.", None), ("Chicken with potatoes", {"sweet paprika": 5}, "Stir in 1 teaspoon of sweet paprika.", None),
    ("Guláš", {"mletá pálivá paprika": 5}, "Přidejte 1 lžičku pálivé papriky.", None), ("Guláš", {"mletá sladká paprika": 5, "uzená paprika": 5}, "Přidejte 1 lžičku mleté papriky.", None),
    ("Guláš", {"paprika": 150}, "Přidejte 1 lžičku mleté papriky.", None), ("Guláš", {"mletá paprika": 5}, "Přidejte 1 lžičku mleté papriky.", "Přidejte 2,5 lžičky mleté papriky."),
    ("Guláš", {"mletá paprika": 60}, "Přidejte 1 lžičku mleté papriky.", None),
    ("Guláš", {"mletá paprika": 10}, "Přidejte 1 lžičku mleté papriky, pak ještě 1 lžičku mleté papriky.", None),
])
def test_a_goulash_gets_the_paprika_on_its_list(name: str, listed: dict[str, float], step: str, read: str | None) -> None:
    meal = PlannedMeal(name=name, meal_type=MealType.DINNER, steps=["Boil.", step], ingredients=[IngredientAmount(name=food, quantity_grams=grams) for food, grams in listed.items()])
    paprika_for_goulash([meal])
    paprika_for_goulash([meal])
    assert meal.steps == ["Boil.", read or step]


@pytest.mark.parametrize(("step", "read"), [
    ("Season with 1 tsp black pepper and a pinch of salt.", "Season with half a teaspoon of black pepper and a pinch of salt."),
    ("Add 1.5 teaspoons of freshly ground black pepper.", "Add half a teaspoon of freshly ground black pepper."),
    ("Add 1 tbsp of pepper.", "Add half a teaspoon of pepper."),
    ("Maso opepřete 1 lžičkou mletého černého pepře.", "Maso opepřete půl lžičkou mletého černého pepře."),
    ("Přidejte 2 lžičky pepře a smíchejte se 2 lžičkami bílého pepře.", "Přidejte půl lžičky pepře a smíchejte s půl lžičkou bílého pepře."),
    # As much as a dish of two takes, another pepper, and what is not read.
    ("Add half a teaspoon of black pepper.", None), ("Add 1 tsp pepper flakes and 1 tsp cayenne pepper.", None), ("Add 1/2 tsp black pepper.", None),
    ("Přidejte 1 lžičku papriky a půl lžičky pepře.", None), ("Dice 1 red pepper.", None),
])
def test_a_dish_for_two_gets_half_a_teaspoon_of_pepper(step: str, read: str | None) -> None:
    for name, grams, expected in (("Chicken with bell pepper", 800, read or step), ("Peppered steak", 800, step)):
        meal = PlannedMeal(name=name, meal_type=MealType.DINNER, steps=[step], ingredients=[IngredientAmount(name="chicken", quantity_grams=grams)])
        pepper_gently([meal])
        pepper_gently([meal])
        assert meal.steps == [expected]


def test_a_pot_for_four_takes_a_whole_teaspoon() -> None:
    meal = PlannedMeal(
        name="Guláš", meal_type=MealType.DINNER, steps=["Přidejte 1 lžičku pepře.", "Add 2 teaspoons of pepper.", "Posypte 2 lžičkami pepře.", "Add 1 tbsp pepper."],
        ingredients=[IngredientAmount(name="hovězí", quantity_grams=1600)],
    )
    pepper_gently([meal])
    assert meal.steps == ["Přidejte 1 lžičku pepře.", "Add 1 teaspoon of pepper.", "Posypte 1 lžičkou pepře.", "Add 1 teaspoon of pepper."]
