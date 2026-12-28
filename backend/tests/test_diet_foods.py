"""Which foods of the fridge a diet leaves out (app/core/diet_foods.py)."""

import csv
from pathlib import Path

import pytest

from app.core.diet_foods import is_off_the_diet
from app.core.dietary import DietType
from app.models.plan_models import MealPlanRequest
from app.services.week_outline import may_be_eaten

VEGETARIAN, VEGAN, FISH = DietType.VEGETARIAN, DietType.VEGAN, DietType.PESCATARIAN


@pytest.mark.parametrize(("diet", "off", "fine"), [
    (VEGETARIAN, ["kuřecí prsa", "vepřová kýta", "mleté maso", "šunka", "losos", "tuňák v konzervě", "beef", "bacon",
                  "krevety", "bravčové karé", "sekaná", "kuřecí v sójové omáčce", "flank steak", "slanina",
                  "kuřata", "slepičí vývar", "uzeniny", "vuřty", "jelita", "vepřové kotlety", "kuřecí stehna", "tatarák",
                  "masové kuličky", "baranina", "roastbeef", "cheeseburger", "ham (contains soya)", "salám (obsahuje sóju)",
                  "kuřecí směs s tofu", "nugety na rostlinném oleji", "rýže s kuřecím masem", "řízky"],
     ["vejce", "tvrdý sýr", "tofu", "sójové maso", "vegetariánský párek", "bílé fazole", "ananas v plechovce", "hermelín",
      "strouhaný kokos", "medový meloun", "minced garlic", "plant-based burger", "rýže", "květákové karbanátky",
      "houbová paštika", "hamburgerové housky", "celery ribs", "maso sójové", "červené ledvinové fazole", "kidney beans"]),
    (VEGAN, ["vejce", "mléko", "tvrdý sýr", "jogurt", "med", "máslo", "losos", "kuřecí prsa"],
     ["tofu", "bílé fazole", "sójové mléko", "rýže", "arašídové máslo"]),
    (FISH, ["kuřecí prsa", "šunka", "hovězí zadní"], ["losos", "tuňákový steak", "krevety", "vejce"]),
    (DietType.HALAL, ["vepřová plec", "šunka", "bílé víno", "pork loin", "šunka se sójovou bílkovinou"], ["kuřecí prsa", "hovězí zadní", "vinný ocet"]),
    (DietType.KOSHER, ["slanina", "krevety"], ["kuřecí prsa", "losos"]),
    (DietType.GLUTEN_FREE, ["chléb", "těstoviny"], ["rýže", "brambory"]),
    (DietType.DAIRY_FREE, ["mléko", "tvrdý sýr"], ["kokosové mléko", "vejce"]),
    (DietType.KETO, ["rýže", "brambory", "chléb"], ["vejce", "tvrdý sýr", "brokolice"]),
    (DietType.BABY_FOOD, ["uzená šunka", "med", "uzený losos", "salám", "celé ořechy", "slaná voda"], ["mrkev", "brambory"]),
])
def test_a_dish_from_home_is_not_dealt_food_off_the_diet(diet: DietType, off: list[str], fine: list[str]) -> None:
    req = MealPlanRequest(language="Czech", diet_types=[diet])
    assert [food for food in [*off, *fine] if not may_be_eaten(food, req)] == off


def test_every_meat_of_the_nutrition_table_is_known() -> None:
    # Its codes group the foods: these groups are meat, offal and sausages. Jam shares one of them.
    meat = ("6", "8", "14", "21", "28", "30", "36", "40")
    with Path("data/nutrition/aliases.csv").open(encoding="utf-8") as table:
        names = [row["key"] for row in csv.DictReader(table) if row["food"][:-3] in meat and row["food"] != "30999"]
    assert len(names) > 400
    assert [name for name in names if not is_off_the_diet(name, [VEGETARIAN])] == []


def test_without_a_diet_nothing_is_off_it() -> None:
    assert not is_off_the_diet("kuřecí prsa", [])
    assert not is_off_the_diet("kuřecí prsa", [DietType.MEDITERRANEAN])
