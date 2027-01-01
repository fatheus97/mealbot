"""Scrambled eggs and omelettes get two eggs a head (services/egg_dishes.py)."""

from unittest.mock import AsyncMock

import pytest

from app.core.ages import AgeBand
from app.core.config import settings
from app.core.meal_types import MealType
from app.llm.client import llm_client
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
    StockItemDTO,
)
from app.services.egg_dishes import enough_eggs
from app.services.meal_planner import HomeDay, generate_partial_day, generate_single_day
from app.services.recipe_wording import tidy_wording


def _dish(name: str, foods: dict[str, float], *steps: str) -> PlannedMeal:
    english = {"vejce": "egg", "vajcia": "egg", "eggs": "eggs"}
    meal = PlannedMeal(
        name=name, meal_type=MealType.BREAKFAST, steps=list(steps),
        ingredients=[IngredientAmount(name=food, quantity_grams=grams, name_en=english.get(food, food)) for food, grams in foods.items()],
    )
    tidy_wording([meal])
    return meal


@pytest.mark.parametrize(("name", "foods", "step", "people", "read", "grams"), [
    ("Scrambled eggs with feta", {"eggs": 120, "feta cheese": 60}, "Crack 2 eggs into a bowl and beat lightly.", 2, "Crack 4 eggs into a bowl and beat lightly.", 220),
    ("Míchaná vajíčka s chlebem", {"vejce": 110, "chléb": 100}, "Rozklepněte 110 g vajec do mísy.", 2, "Rozklepněte 4 vejce do mísy.", 220),
    ("Omeleta se špenátem", {"vejce": 165, "špenát": 100}, "Rozšlehejte 3 vejce.", 3, "Rozšlehejte 6 vajec.", 330),
    ("Praženica s cibuľou", {"vajcia": 110, "cibuľa": 60}, "Rozbite 2 vajcia do misky a pridajte štipku soli.", 2, "Rozbite 4 vajcia do misky a pridajte štipku soli.", 220),
    ("Omelette with Chives", {"eggs": 165}, "Crack 3 eggs into a bowl.", 2.33, "Crack 5 eggs into a bowl.", 275),  # a toddler eats too
    ("Omelette with Chives", {"eggs": 55}, "Whisk 1 egg with a fork.", 1, "Whisk 2 eggs with a fork.", 110),
])
def test_a_dish_of_eggs_gets_two_a_head(name: str, foods: dict[str, float], step: str, people: float, read: str, grams: float) -> None:
    meal = _dish(name, foods, step)
    for _ in range(2):  # a second run changes nothing
        enough_eggs([meal], [people], None)
        assert (meal.steps, meal.ingredients[0].quantity_grams) == ([read], grams)


@pytest.mark.parametrize(("name", "foods", "steps", "people"), [
    ("Scrambled eggs on toast", {"eggs": 220}, ("Crack 4 eggs into a bowl.",), [2]),
    ("Scrambled eggs on toast", {"eggs": 110}, ("Crack 2 eggs into a bowl.",), [1.33]),  # one of them is a toddler
    ("Scrambled eggs on toast", {"eggs": 165}, ("Crack 3 eggs into a bowl.",), [2]),  # enough for some
    ("Avocado toast with poached eggs", {"eggs": 110}, ("Poach 2 eggs for 3 minutes.",), [2]),  # one on each toast
    ("Scrambled eggs with bacon", {"eggs": 110, "bacon": 100}, ("Crack 2 eggs into a bowl.",), [2]),
    ("Míchaná vajíčka s tvarohem", {"vejce": 110, "tvaroh": 150}, ("Rozšlehejte 2 vejce.",), [2]),
    ("Omelette with Chives", {"eggs": 110}, ("Crack 2 eggs into a bowl.", "Fry both eggs as one omelette."), [2]),
    ("Omelette with Chives", {"eggs": 110}, ("Crack 1 egg into a bowl.", "Add 1 egg more."), [2]),
    ("Omelette with Chives", {"eggs": 110}, ("Crack 2 eggs into a bowl.", "Slice 1 egg over it."), [2]),
    ("Omelette with Chives", {"eggs": 110}, ("Crack 3 eggs into a bowl.",), [2]),  # the list says two
    ("Omeleta s pažitkou", {"vejce": 110}, ("Ze 2 vajec připravte omeletu.",), [2]),
    ("Omelette with Chives", {"eggs": 110}, ("Beat the eggs.",), [2]),  # no step to put right
    ("Omelette with Chives", {"eggs": 110}, ("Crack 2 eggs into a bowl.",), [0]),  # from what is at home
    ("Omelette with Chives", {"eggs": 110}, ("Crack 2 eggs into a bowl.",), []),
])
def test_other_eggs_stay(name: str, foods: dict[str, float], steps: tuple[str, ...], people: list[float]) -> None:
    meal = _dish(name, foods, *steps)
    before = meal.model_copy(deep=True)
    enough_eggs([meal], people, None)
    assert meal == before


def test_a_baby_keeps_its_portion() -> None:
    meal = _dish("Omelette with Chives", {"eggs": 110}, "Crack 2 eggs into a bowl.")
    enough_eggs([meal], [2], AgeBand.BABY)
    assert meal.ingredients[0].quantity_grams == 110


@pytest.mark.parametrize(("people", "portions", "asked", "eggs"), [
    (2, None, {}, 4), (2, [2], {}, 8), (1, None, {}, 2),
    (2, None, {"stock_only": True}, 2),  # no more of them at home
    (2, None, {"note": "an omelette from two eggs"}, 2), (2, None, {"note": "something quick"}, 4),
    (2, None, {"tastes": True}, 2),
])
@pytest.mark.parametrize("whole_day", [True, False])
async def test_the_people_who_eat_reach_the_rule(
    whole_day: bool, people: int, portions: list[int] | None, asked: dict[str, object], eggs: int, monkeypatch: pytest.MonkeyPatch,
) -> None:
    cracked = people * (portions or [1])[0]
    monkeypatch.setattr(settings, "llm_mock", False)
    monkeypatch.setattr(llm_client, "chat_json", AsyncMock(return_value=LlmDayResponse(meals=[GeneratedMeal(
        name="Omelette with Chives", meal_type=MealType.BREAKFAST, steps=[f"Crack {cracked} eggs into a bowl." if cracked > 1 else "Crack 1 egg into a bowl."],
        ingredients=[IngredientAmount(name="eggs", quantity_grams=55 * cracked)],
    )])))
    req = MealPlanRequest(
        language="English", people_count=people, stock_only="stock_only" in asked, taste_preferences=["few eggs"] if "tastes" in asked else [], stock_items=[StockItemDTO(name="eggs", quantity_grams=550, need_to_use=False)],
    )
    if not whole_day:
        note = asked.get("note")
        day = await generate_partial_day(req, [], ["breakfast"], slot_portions=portions, note=note if isinstance(note, str) else None)
    elif "note" in asked:
        return  # only one dish is asked for in somebody's own words
    else:
        day = await generate_single_day(req, day_index=1, slot_layout=["breakfast"], slot_portions=portions)
    assert day.meals[0].ingredients[0].quantity_grams == 55 * eggs
    assert day.meals[0].steps[0] == f"Crack {eggs} eggs into a bowl."


async def test_only_the_dish_from_home_keeps_its_eggs(monkeypatch: pytest.MonkeyPatch) -> None:
    eggs = StockItemDTO(name="eggs", quantity_grams=110, need_to_use=False)
    monkeypatch.setattr(settings, "llm_mock", False)
    monkeypatch.setattr(llm_client, "chat_json", AsyncMock(side_effect=lambda **_: LlmDayResponse(meals=[GeneratedMeal(
        name="Omelette with Chives", meal_type=kind, steps=["Crack 2 eggs into a bowl."],
        ingredients=[IngredientAmount(name="eggs", quantity_grams=110)],
    ) for kind in (MealType.BREAKFAST, MealType.DINNER)])))
    req = MealPlanRequest(language="English", people_count=2, stock_only=False, stock_items=[eggs])
    day = await generate_single_day(req, slot_layout=["breakfast", "dinner"], home=HomeDay([[eggs], None], []))
    assert [meal.ingredients[0].quantity_grams for meal in day.meals] == [110, 220]


async def test_a_language_the_rule_does_not_speak_is_left_alone(monkeypatch: pytest.MonkeyPatch) -> None:
    """Norwegian has "omelett" and "egg" too, but not "eggs", and its ham is "skinke"."""
    monkeypatch.setattr(settings, "llm_mock", False)
    monkeypatch.setattr(llm_client, "chat_json", AsyncMock(return_value=LlmDayResponse(meals=[GeneratedMeal(
        name="Omelett med skinke", meal_type=MealType.BREAKFAST, steps=["Knekk 2 egg i en bolle."],
        ingredients=[IngredientAmount(name=name, name_en=english, quantity_grams=grams) for name, english, grams in (("egg", "egg", 110), ("skinke", "ham", 120))],
    )])))
    day = await generate_partial_day(MealPlanRequest(language="Norwegian", people_count=2, stock_only=False), [], ["breakfast"])
    assert (day.meals[0].steps[0], day.meals[0].ingredients[0].quantity_grams) == ("Knekk 2 egg i en bolle.", 110)
