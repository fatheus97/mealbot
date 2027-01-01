"""A dish that has its salt from broth or soy sauce is salted to taste (services/salt.py)."""

import pytest

from app.core.ages import AgeBand
from app.core.dietary import DietType
from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.salt import (
    salt_as_listed,
    salt_the_eggs,
    salt_the_water,
    salt_to_taste,
    taste_a_main,
)

CZ = "Jídlo ochutnejte a podle potřeby dosolte."
EN = "Taste the dish and add salt if it needs any."


def _after(foods: dict[str, float], *steps: str) -> PlannedMeal:
    meal = PlannedMeal(
        name="x", meal_type=MealType.SOUP, steps=list(steps),
        ingredients=[IngredientAmount(name=name, quantity_grams=grams) for name, grams in foods.items()],
    )
    salt_to_taste([meal])
    return meal


def _salt(meal: PlannedMeal) -> float:
    return next(ing.quantity_grams for ing in meal.ingredients if ing.name in ("sůl", "soľ", "salt"))


@pytest.mark.parametrize(("foods", "step", "read", "salt"), [
    ({"zeleninový vývar": 1000, "sůl": 4}, "Zalijte 1000 ml vývaru, přidejte 1 lžičku soli a vařte 20 minut.",
     "Zalijte 1000 ml vývaru, přidejte špetku soli a vařte 20 minut.", 0.5),
    ({"sójová omáčka": 30, "sůl": 2}, "Maso osolte půl lžičkou soli a přelijte 2 lžícemi sójové omáčky.",
     "Maso osolte špetkou soli a přelijte 2 lžícemi sójové omáčky.", 0.5),
    ({"chicken broth": 1000, "salt": 3}, "Add 1000 g chicken broth, 1.5 teaspoons of cumin and half a teaspoon of sea salt.",
     "Add 1000 g chicken broth, 1.5 teaspoons of cumin and a pinch of sea salt.", 0.5),
    ({"vegetable stock cube": 10, "salt": 4}, "Crumble in the stock cube and 1 teaspoon of salt.", "Crumble in the stock cube and a pinch of salt.", 0.5),
])
def test_the_teaspoon_becomes_a_pinch(foods: dict[str, float], step: str, read: str, salt: float) -> None:
    meal = _after(foods, step, "Podávejte" if "sůl" in foods else "Serve.")
    assert meal.steps == [read, f"{CZ} Podávejte" if "sůl" in foods else f"{EN} Serve."]
    assert _salt(meal) == salt


def test_a_half_spoon_more_and_a_cheerful_end() -> None:
    meal = _after({"vývar": 1000, "sůl": 6}, "Zalijte vývarem a přidejte 1,5 lžičky soli.", "Dobrou chuť!")
    assert meal.steps == ["Zalijte vývarem a přidejte špetku soli.", f"{CZ} Dobrou chuť!"]


def test_it_is_tasted_before_it_is_on_the_plates() -> None:
    meal = _after({"chicken broth": 1000, "salt": 6}, "Add the broth and 1 teaspoon of salt.", "Simmer for 20 minutes!", "Ladle into bowls and serve.")
    assert meal.steps[1:] == ["Simmer for 20 minutes!", f"{EN} Ladle into bowls and serve."]


def test_the_list_never_goes_up() -> None:
    assert _salt(_after({"vývar": 1000, "sůl": 0.4}, "Zalijte vývarem a přidejte půl lžičky soli.")) == 0.4


def test_a_quarter_of_a_teaspoon_is_a_spoon_too() -> None:
    assert _after({"vývar": 1000, "sůl": 2}, "Zalijte vývarem a přidejte čtvrt lžičky soli.", "Podávejte.").steps[0].startswith("Zalijte vývarem a přidejte špetku soli.")


def test_slovak_is_told_in_slovak() -> None:
    meal = _after({"zeleninový vývar": 800, "soľ": 4}, "Prilejte vývar a pridajte 1 lyžičku soli.")
    assert meal.steps == ["Prilejte vývar a pridajte štipku soli. Jedlo ochutnajte a podľa potreby dosoľte."]


def test_the_water_for_the_rice_keeps_its_salt() -> None:
    water = "Boil 160 g rice in 320 ml water with half a teaspoon of salt."
    meal = _after({"soy sauce": 40, "salt": 4}, water, "Add 40 g soy sauce and half a teaspoon of salt.")
    assert meal.steps == [water, f"Add 40 g soy sauce and a pinch of salt. {EN}"]
    assert _salt(meal) == 2.3


@pytest.mark.parametrize(("foods", "steps"), [
    ({"vývar": 200, "sůl": 4}, ("Zalijte vývarem a přidejte 1 lžičku soli.",)),  # 200 g of broth salt no pot
    ({"vývar se sníženým obsahem soli": 1000, "sůl": 4}, ("Zalijte vývarem a přidejte 1 lžičku soli.",)),
    ({"vývar bez soli": 1000, "sůl": 4}, ("Zalijte vývarem a přidejte 1 lžičku soli.",)),
    ({"low-sodium chicken broth": 1000, "salt": 4}, ("Add the broth and 1 teaspoon of salt.",)),
    ({"klobása": 300, "sůl": 4}, ("Brambory rozmačkejte s 1 lžičkou soli.",)),  # the sausage lies next to them
    ({"soy sauce": 40, "salt": 1}, ("Add the soy sauce and a pinch of salt.",)),
    ({"soy sauce": 40, "salt": 2}, ("Boil the rice in water with half a teaspoon of salt.", "Add the soy sauce.")),
    ({"soy sauce": 40}, ("Add the soy sauce.",)),
])
def test_the_rest_stays_as_written(foods: dict[str, float], steps: tuple[str, ...]) -> None:
    meal = _after(foods, *steps)
    assert meal.steps == list(steps)
    assert {ing.name: ing.quantity_grams for ing in meal.ingredients} == foods


@pytest.mark.parametrize(("meal_type", "foods", "last", "tasted"), [
    (MealType.DINNER, {"brambory": 600, "sůl": 2}, "Podávejte s rybou.", True),
    (MealType.DINNER, {"cuketa": 400, "sůl": 2}, "Podávejte s rybou.", True),  # no sugar
    (MealType.DINNER, {"cukrová kukuřice": 400, "sůl": 2}, "Podávejte s rybou.", True),
    (MealType.DINNER, {"cukrový hrášek": 400, "sůl": 2}, "Podávejte s rybou.", True),
    (MealType.DINNER, {"sugar snap peas": 400, "sůl": 2}, "Podávejte s rybou.", True),
    (MealType.DINNER, {"červené zelí": 600, "cukr": 15, "sůl": 2}, "Podávejte s kachnou.", True),
    (MealType.BREAKFAST, {"vejce": 240, "sůl": 2}, "Podávejte s chlebem.", False),  # enough for eggs
    (MealType.LUNCH, {"mléko": 600, "cukr": 20, "sůl": 1}, "Podávejte teplé.", False),  # sweet porridge
    (MealType.DINNER, {"brambory": 600, "sůl": 2}, "Dochuťte podle chuti.", False),  # says so itself
])
def test_a_savoury_main_meal_is_tasted(meal_type: MealType, foods: dict[str, float], last: str, tasted: bool) -> None:
    meal = PlannedMeal(name="x", meal_type=meal_type, steps=["Přidejte čtvrt lžičky soli.", last],
                       ingredients=[IngredientAmount(name=n, quantity_grams=g) for n, g in foods.items()])
    taste_a_main([meal])
    taste_a_main([meal])
    assert meal.steps == ["Přidejte čtvrt lžičky soli.", f"{CZ if tasted else ''} {last}".strip()]


def _listed(foods: dict[str, float], *steps: str) -> list[str]:
    meal = PlannedMeal(name="x", meal_type=MealType.DINNER, steps=list(steps), ingredients=[IngredientAmount(name=n, quantity_grams=g) for n, g in foods.items()])
    salt_as_listed([meal], None)
    once = list(meal.steps)
    salt_as_listed([meal], None)
    assert meal.steps == once
    return once


@pytest.mark.parametrize(("foods", "steps", "read"), [
    # Two teaspoons of six grams where the list has three: a quarter each.
    ({"brambory": 500, "mrkev": 300, "sůl": 3}, ("Brambory osolte 1 lžičkou soli.", "Mrkev osolte 1 lžičkou soli."), ("Brambory osolte čtvrt lžičkou soli.", "Mrkev osolte čtvrt lžičkou soli.")),
    ({"potatoes": 300, "carrots": 200, "salt": 2}, ("Add 1 tsp salt to the potatoes.", "Add 1 tsp salt to the carrots."),
     ("Add a quarter teaspoon of salt to the potatoes.", "Add a quarter teaspoon of salt to the carrots.")),  # between a pinch and a quarter
    # The rice drinks up its water.
    ({"rice": 160, "chicken breast": 300, "salt": 4}, ("Rinse the rice, pour in 320 ml water and add 1 teaspoon of salt.", "Season the chicken with half a teaspoon of salt."),
     ("Rinse the rice, pour in 320 ml water and add half a teaspoon of salt.", "Season the chicken with a quarter teaspoon of salt.")),
    ({"zemiaky": 600, "soľ": 3}, ("Pridajte 1 lyžičku soli.", "Zemiaky osoľte 1 lyžičkou soli."), ("Pridajte štvrť lyžičky soli.", "Zemiaky osoľte štvrť lyžičkou soli.")),
    ({"rye bread": 200, "salt": 1.5}, ("1 teaspoon of salt goes on top.",), ("A quarter teaspoon of salt goes on top.",)),
    ({"tvaroh": 250, "sůl": 0.5}, ("Smíchejte tvaroh s půl lžičkou soli.",), ("Smíchejte tvaroh se špetkou soli.",)),
    ({"eggs": 220, "salt": 3}, ("Whisk the eggs with 1 tsp salt and 1 tsp paprika.",), ("Whisk the eggs with half a teaspoon of salt and 1 tsp paprika.",)),
])
def test_a_dish_too_salty_is_salted_as_listed(foods: dict[str, float], steps: tuple[str, ...], read: tuple[str, ...]) -> None:
    assert _listed(foods, *steps) == list(read)


@pytest.mark.parametrize(("foods", "step", "read"), [
    ({"chicken breast": 300, "potatoes": 1000, "salt": 8}, "Season 300 g chicken breast with 1 tsp of salt and 1 tsp paprika.", "Season 300 g chicken breast with half a teaspoon of salt and 1 tsp paprika."),
    # Broth is no meat to salt.
    ({"chicken breast": 300, "chicken broth": 500, "potatoes": 1000, "salt": 8}, "Season the chicken with 1 tsp salt.", "Season the chicken with half a teaspoon of salt."),
    ({"losos": 300, "brambory": 1000, "sůl": 8}, "Lososa osolte 1 lžičkou soli.", "Lososa osolte půl lžičkou soli."),
    ({"cod": 120, "potatoes": 1000, "salt": 8}, "Season the cod with 0.75 tsp salt.", "Season the cod with a quarter teaspoon of salt."),
    ({"kuřecí prsa": 600, "sůl": 8}, "Kuřecí prsa osolte 1 lžičkou soli.", None),  # enough meat for it
    ({"chicken breast": 300, "potatoes": 1000, "salt": 8}, "Toss the chicken and the potatoes with 1 tsp salt.", None),
])
def test_meat_is_salted_by_its_weight(foods: dict[str, float], step: str, read: str | None) -> None:
    assert _listed(foods, step) == [read or step]


@pytest.mark.parametrize(("foods", "steps"), [
    ({"potatoes": 600, "salt": 3}, ("Boil the potatoes in water with 1 teaspoon of salt.", "Add half a teaspoon of salt to the mash.")),  # poured away
    ({"rýže": 160, "sůl": 3}, ("Zalijte rýži 800 ml vody, přidejte 1 lžičku soli, uvařte a sceďte.", "Přidejte čtvrt lžičky soli.")),
    ({"lentils": 300, "salt": 6}, ("Add 1 teaspoon of salt.",)),
    ({"zucchini": 1000, "salt": 2}, ("Add 1 teaspoon of salt.",)),  # more than listed, and right for a kilo
    ({"tvaroh": 200}, ("Přidejte 1 lžičku soli.",)),  # nothing listed to go by
    ({"butter": 20, "salt": 1}, ("Add a pinch of salt.", "Add a pinch of salt.", "Add a pinch of salt.")),
    ({"jablka": 200, "sůl": 0.5}, ("Přidejte 1 lžičku cukru a špetku soli.",)),
])
def test_other_salt_stays(foods: dict[str, float], steps: tuple[str, ...]) -> None:
    assert _listed(foods, *steps) == list(steps)


@pytest.mark.parametrize(("steps", "read"), [
    (("Mash 600 g potatoes with half a teaspoon of salt.", "Toss the salad and serve alongside the mash."),
     ("Mash 600 g potatoes with half a teaspoon of salt.", f"Toss the salad. {EN} Serve alongside the mash.")),
    (("Fry the beef.", "Add half a teaspoon of salt and toss for 2 minutes. Serve hot with the rice."),
     ("Fry the beef.", f"Add half a teaspoon of salt and toss for 2 minutes. {EN} Serve hot with the rice.")),
    (("Maso osolte půl lžičkou soli.", "Brambory sceďte a podávejte s masem."), ("Maso osolte půl lžičkou soli.", f"Brambory sceďte. {CZ} Podávejte s masem.")),
    (("Maso osolte půl lžičkou soli.", "Špagety na talíři posypte 50 g parmazánu."), ("Maso osolte půl lžičkou soli.", f"{CZ} Špagety na talíři posypte 50 g parmazánu.")),
    (("Mix it with half a teaspoon of salt and serve.",), (f"Mix it with half a teaspoon of salt. {EN}",)),  # a lone "Serve." says nothing
    (("Add a pinch of salt.", "Toss the salad with the dressing, top with the chicken, and serve."), ("Add a pinch of salt.", f"Toss the salad with the dressing and top with the chicken. {EN}")),
    (("Add a pinch of salt.", "Cook the peas, carrots, and serve hot."), ("Add a pinch of salt.", f"Cook the peas, carrots. {EN} Serve hot.")),
    (("Add a pinch of salt.", "Toss the spinach, white beans, and serve."), ("Add a pinch of salt.", f"Toss the spinach, white beans. {EN}")),  # no Czech verb
    (("Add a pinch of salt.", "Cook the rice, add the peas, stir and serve."), ("Add a pinch of salt.", f"Cook the rice, add the peas and stir. {EN}")),
    (("Přidejte špetku soli.", "Panenku nechte odpočinout, nakrájejte ji na plátky a podávejte s omáčkou."), ("Přidejte špetku soli.", f"Panenku nechte odpočinout a nakrájejte ji na plátky. {CZ} Podávejte s omáčkou.")),
    (("Přidejte špetku soli.", "Nakrájejte a podávejte teplé."), ("Přidejte špetku soli.", f"{CZ} Nakrájejte a podávejte teplé.")),
    (("Add a pinch of salt.", "Divide it between 2 bowls, then bake for 10 minutes."), ("Add a pinch of salt.", f"{EN} Divide it between 2 bowls, then bake for 10 minutes.")),
    # Raw lentils and a salad in two bowls cannot be tasted.
    (("Add the lentils and half a teaspoon of salt.", "Simmer for 25 minutes until tender, then serve hot."), ("Add the lentils and half a teaspoon of salt.", f"Simmer for 25 minutes until tender. {EN} Serve hot.")),
    (("Whisk the oil with a pinch of salt.", "Toss the salad with it, scatter the basil on top to serve."), ("Whisk the oil with a pinch of salt.", f"{EN} Toss the salad with it, scatter the basil on top to serve.")),
])
def test_it_is_tasted_before_the_sentence_that_serves(steps: tuple[str, ...], read: tuple[str, ...]) -> None:
    meal = PlannedMeal(name="x", meal_type=MealType.DINNER, steps=list(steps), ingredients=[IngredientAmount(name="salt", quantity_grams=2)])
    taste_a_main([meal])
    assert meal.steps == list(read)


def _boiled(*steps: str, youngest: AgeBand | None = None, diets: tuple[DietType, ...] = (), **grams: float) -> list[str]:
    foods = {"salt": 4.0} | grams
    meal = PlannedMeal(
        name="x", meal_type=MealType.DINNER, steps=list(steps),
        ingredients=[IngredientAmount(name=name.replace("_", " "), quantity_grams=g) for name, g in foods.items() if g],
    )
    salt_the_water([meal], youngest, diets)
    salt_the_water([meal], youngest, diets)
    return meal.steps


@pytest.mark.parametrize(("step", "read"), [
    ("Rinse 140 g quinoa and cook in boiling water for 15 minutes, then drain.", "Rinse 140 g quinoa and cook in boiling salted water for 15 minutes, then drain."),
    ("Peel 500 g potatoes, place in a pot of water, and boil for 20 minutes.", "Peel 500 g potatoes, place in a pot of salted water, and boil for 20 minutes."),
    ("Rinse the rice under cold water, then boil it in water until tender.", "Rinse the rice under cold water, then boil it in salted water until tender."),
    ("Bring water to a boil and cook 160 g spaghetti. Drain.", "Bring salted water to a boil and cook 160 g spaghetti. Drain."),
    ("Vařte 600 g brambor ve vodě 20 minut.", "Vařte 600 g brambor v osolené vodě 20 minut."),
    ("Vložte brambory do hrnce s vařící vodou a vařte 10 minut.", "Vložte brambory do hrnce s vařící osolenou vodou a vařte 10 minut."),
    ("Nasypte do vroucí vody 160 g těstovin a vařte 10 minut.", "Nasypte do vroucí osolené vody 160 g těstovin a vařte 10 minut."),
    ("Zemiaky varte vo vode 20 minút.", "Zemiaky varte v osolenej vode 20 minút."),
    ("Nasypte cestoviny do vriacej vody a varte 10 minút.", "Nasypte cestoviny do vriacej osolenej vody a varte 10 minút."),
])
def test_potatoes_pasta_and_grains_get_salted_water(step: str, read: str) -> None:
    assert _boiled(step, "Season 300 g chicken with a quarter teaspoon of salt.") == [read, "Season 300 g chicken with a quarter teaspoon of salt."]
    for youngest in (AgeBand.BABY, AgeBand.ONE, AgeBand.TWO, AgeBand.THREE_AND_FOUR):
        assert _boiled(step, youngest=youngest) == [step]
    assert _boiled(step, youngest=AgeBand.SCHOOL) == [read]
    assert _boiled(step, diets=(DietType.DASH,)) == [step]
    assert _boiled(step, salt=0) == [step]


@pytest.mark.parametrize("steps", [
    ("Cook 160 g rice in 320 ml water for 15 minutes.",),  # it is drunk up
    ("Uvařte rýži v 320 ml vody.",), ("Zalijte 200 g rýže 500 ml studené vody a vařte ji ve vodě 15 minut.",), ("Vařte brambory v osolené vodě.",), ("Boil the potatoes in water with half a teaspoon of salt.",),
    ("Boil the potatoes in water for 20 minutes.", "Mash them with butter and a quarter teaspoon of salt."),
    ("Rinse the rice with cold water, then cook it in the sauce.",), ("Propláchněte rýži ve studené vodě a vařte ji v mléce.",),
    ("Steam the potatoes over a pot of water for 15 minutes.",), ("Boil the eggs in water, then slice the potatoes.",),
    ("Boil the carrots in water for 8 minutes.",), ("Zalijte brambory vodou, přidejte kmín a duste.",), ("Nakrájejte brambory a dejte je do studené vody.",),
])
def test_other_water_stays(steps: tuple[str, ...]) -> None:
    assert _boiled(*steps) == list(steps)


def test_noodles_for_soy_sauce_and_sweet_rice_need_no_salt() -> None:
    step = "Cook 160 g noodles in boiling water for 6 minutes, then drain."
    assert _boiled(step, soy_sauce=30) == [step]
    assert _boiled(step.replace("noodles", "rice"), sugar=40, rice=160) == [step.replace("noodles", "rice")]


@pytest.mark.parametrize(("foods", "step", "read"), [
    ({"eggs": 220, "salt": 3}, "Crack 4 eggs into a bowl, add a pinch of salt and a pinch of pepper.", "Crack 4 eggs into a bowl, add a quarter teaspoon of salt and a pinch of pepper."),
    ({"vejce": 165, "sůl": 2}, "Rozšlehejte 3 vejce se špetkou soli a špetkou pepře.", "Rozšlehejte 3 vejce s čtvrt lžičkou soli a špetkou pepře."),
    ({"vejce": 220, "sůl": 3}, "Rozklepněte 4 vejce a přidejte 1 špetku soli.", "Rozklepněte 4 vejce a přidejte čtvrt lžičky soli."),
    ({"vajcia": 220, "soľ": 3}, "Rozbite 4 vajcia a pridajte štipku soli.", "Rozbite 4 vajcia a pridajte štvrť lyžičky soli."),
    ({"eggs": 220, "cheddar cheese": 60, "salt": 4}, "Whisk 4 eggs with half a teaspoon of salt.", "Whisk 4 eggs with a quarter teaspoon of salt."),
    ({"vejce": 220, "párky": 200, "sůl": 3}, "Přidejte k vejcím 1 lžičku soli.", "Přidejte k vejcím čtvrt lžičky soli."),
    # However little is on the list, and with a pinch for the tomatoes beside.
    ({"eggs": 220, "salt": 0.5}, "Whisk 4 eggs with a pinch of salt.", "Whisk 4 eggs with a quarter teaspoon of salt."),
    ({"eggs": 165, "ricotta cheese": 80, "salt": 0.5}, "Whisk 3 eggs with a pinch of salt.", "Whisk 3 eggs with a quarter teaspoon of salt."),
    ({"eggs": 220, "salt": 1}, "Mash the avocado with a pinch of salt. Whisk 4 eggs with a pinch of salt.", "Mash the avocado with a pinch of salt. Whisk 4 eggs with a quarter teaspoon of salt."),
    # It stays: two eggs, ham or soy sauce beside, other salt, pancakes, the water for the eggs.
    ({"eggs": 110, "salt": 2}, "Whisk 2 eggs with a pinch of salt.", None), ({"eggs": 220, "soy sauce": 15, "salt": 2}, "Whisk 4 eggs with the soy sauce and a pinch of salt.", None),
    ({"eggs": 220, "ham": 80, "salt": 2}, "Whisk 4 eggs with a pinch of salt.", None),
    ({"eggs": 220, "salt": 2}, "Salt the avocado with a pinch of salt and the tomatoes with a pinch of salt. Whisk 4 eggs with a pinch of salt.", None),
    ({"eggs": 220, "potatoes": 400, "salt": 4}, "Whisk 4 eggs with a pinch of salt. Mash the potatoes with half a teaspoon of salt.", None),
    ({"eggs": 220, "potatoes": 400, "salt": 4}, "Whisk 4 eggs with half a teaspoon of salt.", None),
    ({"eggs": 165, "plain flour": 150, "salt": 2}, "Whisk 3 eggs with a pinch of salt.", None),
    ({"eggs": 220, "sugar": 60, "salt": 2}, "Whisk 4 eggs with a pinch of salt.", None),
    ({"eggs": 220, "salt": 3}, "Boil 4 eggs in water with a pinch of salt.", None), ({"eggs": 220, "salt": 3}, "Peel the eggs. Season the tomatoes with a pinch of salt.", None),
])
def test_eggs_get_a_quarter_of_a_teaspoon(foods: dict[str, float], step: str, read: str | None) -> None:
    meal = PlannedMeal(
        name="x", meal_type=MealType.BREAKFAST, steps=[step], ingredients=[IngredientAmount(name=name, quantity_grams=grams) for name, grams in foods.items()],
    )
    salt_the_eggs([meal], None, ())
    salt_the_eggs([meal], None, ())
    assert meal.steps == [read or step]


def test_eggs_get_no_more_salt_for_a_small_child_or_a_diet_low_in_salt() -> None:
    def after(step: str, youngest: AgeBand | None, *diets: DietType, **foods: float) -> str:
        meal = PlannedMeal(
            name="x", meal_type=MealType.BREAKFAST, steps=[step], ingredients=[IngredientAmount(name=name, quantity_grams=grams) for name, grams in foods.items()],
        )
        salt_the_eggs([meal], youngest, diets)
        return meal.steps[0]

    step = "Whisk 4 eggs with a pinch of salt."
    assert after(step, AgeBand.ONE, eggs=220, salt=3) == step
    assert after(step, None, DietType.DASH, eggs=220, salt=3) == step
    assert after(step, AgeBand.SCHOOL, eggs=220, salt=3) == "Whisk 4 eggs with a quarter teaspoon of salt."
    # Less is right for everybody.
    assert after("Whisk 4 eggs with half a teaspoon of salt.", AgeBand.ONE, eggs=220, ham=100, salt=3) == "Whisk 4 eggs with a quarter teaspoon of salt."


def test_a_small_child_gets_the_salt_on_the_list_and_no_more() -> None:
    for youngest, read in ((AgeBand.TWO, "Add a quarter teaspoon of salt."), (AgeBand.SCHOOL, "Add half a teaspoon of salt."), (None, "Add half a teaspoon of salt.")):
        meal = PlannedMeal(
            name="x", meal_type=MealType.DINNER, steps=["Add half a teaspoon of salt."],
            ingredients=[IngredientAmount(name="salt", quantity_grams=1), IngredientAmount(name="potatoes", quantity_grams=700)],
        )
        salt_as_listed([meal], youngest)
        assert meal.steps == [read]
