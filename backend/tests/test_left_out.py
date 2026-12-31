"""What somebody types that they do not want in a dish is checked in the finished one (app.services.left_out)."""

from typing import Final
from unittest.mock import AsyncMock

import pytest

from app.core.config import settings
from app.core.dietary import Allergen
from app.core.meal_types import MealType
from app.core.names_table import shelf_rows
from app.llm.client import llm_client
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
    StockItemDTO,
    TurnedDown,
)
from app.services.allergen_screen import screen_meals_for_allergens
from app.services.left_out import leave_out
from app.services.meal_planner import generate_partial_day
from app.services.week_outline import holds_avoided

# Written before the code was, as people type. The food after it is one the dish must
# not have then, the last one what it still may.
WISHES = [
    ("něco bez cibule", "cibule", "česnek"), ("bez hub prosím", "žampiony", "brambory"), ("Bez rajčat", "rajče", "paprika"),
    ("těstoviny bez sýra", "parmazán", "rajčata"), ("bez česneku a cibule", "stroužky česneku", "mrkev"),
    ("nechci rýži", "jasmínová rýže", "brambory"), ("nechci zase brambory", "brambory", "rýže"),
    ("kuře ne", "kuřecí prsa", "vejce"), ("hlavně ne kuře", "kuřecí stehna", "krůtí prsa"), ("ne těstoviny", "špagety", "rýže"),
    ("nemám rád brokolici", "brokolice", "květák"), ("nesnáším koriandr", "čerstvý koriandr", "petrželka"),
    ("nemám doma smetanu", "smetana ke šlehání", "mléko"), ("nemám mrkev", "mrkev", "celer"),
    ("něco jiného než kuře", "kuřecí prsa", "losos"), ("nemám chuť na čočku", "červená čočka", "cizrna"),
    ("bez mletého masa", "mleté maso", "vepřová kýta"), ("polévka bez smetany", "smetana", "máslo"),
    ("bez oleje", "olivový olej", "máslo"), ("bez zelí, spíš něco rychlého", "kysané zelí", "mrkev"),
    ("nejím papriku", "červená paprika", "cuketa"), ("vynech olivy", "černé olivy", "olivový olej"),
    ("bez luštěnin", "cizrna v konzervě", "rýže"), ("bez cukety", "cuketa", "lilek"),
    ("niečo bez cibule", "cibuľa", "mrkva"), ("nechcem ryžu", "ryža", "zemiaky"),
    ("no onions please", "/red onion", "/garlic"), ("without mushrooms", "/button mushrooms", "/potatoes"),
    ("pasta without cheese", "/grated parmesan", "/tomatoes"), ("I don't like broccoli", "/broccoli florets", "/carrot"),
    ("anything but chicken", "/chicken breast", "/salmon fillet"), ("not rice again", "/basmati rice", "/potatoes"),
    ("something other than pasta", "/spaghetti", "/rice"), ("I don't have cream", "/double cream", "/milk"),
    ("I'm out of garlic", "/garlic cloves", "/onion"), ("no garlic or onion", "/onion", "/carrot"),
    ("skip the olives", "/black olives", "/olive oil"), ("don't want potatoes", "/baby potatoes", "/rice"),
    ("no beans", "/canned black beans", "/green peas"), ("I hate coriander", "/fresh coriander", "/parsley"),
]
# With the English name the model gives: the screen reads both.
GROUPS = [
    ("něco bez lepku", "špagety/spaghetti", "rýže/rice"), ("bezlepkové palačinky", "hladká mouka/plain flour", "rýžová mouka/rice flour"),
    ("bez mléka", "máslo/butter", "kokosové mléko/coconut milk"), ("bez vajec", "majonéza/mayonnaise", "tofu/tofu"),
    ("bez ořechů", "vlašské ořechy/walnuts", "slunečnicová semínka/sunflower seeds"), ("nechci ryby", "filet z tresky/cod fillet", "kuřecí prsa/chicken breast"),
    ("bez arašídů", "arašídové máslo/peanut butter", "mandle/almonds"), ("alergie na ořechy", "mandle/almonds", "rýže/rice"),
    ("jsem alergický na vejce", "vejce/eggs", "rýže/rice"), ("bez mořských plodů", "krevety/shrimp", "losos/salmon"),
    ("bez sóji", "sójová omáčka/soy sauce", "sůl/salt"),
    ("gluten-free please", "/spaghetti", "/rice"), ("no dairy", "/butter", "/coconut milk"), ("without eggs", "/mayonnaise", "/tofu"),
    ("no nuts", "/walnuts", "/sunflower seeds"), ("I'm allergic to peanuts", "/peanut butter", "/rice"), ("no fish tonight", "/cod fillet", "/chicken breast"),
    ("egg-free pancakes", "/eggs", "/milk"),
]
# Nothing is left out for good, or it is about something else than food.
NOTHING = [
    "pizza", "volská oka a párky", "kuře bez kosti", "kuřecí stehna bez kůže", "něco bez vaření", "bez trouby", "nechci dlouho vařit", "ne moc pálivé",
    "nechci tolik cibule", "méně soli", "nemusí to být bez lepku", "nemám čas", "bez práce", "klidně s cibulí", "bez cibule, jen trochu cibulky",
    "bez mléka, ale máslo může být", "s bezlepkovou tortillou", "no oven", "no time to cook", "not too much garlic", "less salt", "nothing fancy",
    "chicken without skin", "something quick", "it doesn't have to be gluten-free", "no rush", "why not chicken", "proč ne kuře",
]


SHELF: Final = sorted({shelf for _, _, shelf in shelf_rows()})


def _holds(req: MealPlanRequest, food: str) -> bool:
    name, _, english = food.partition("/")
    ing = IngredientAmount(name=name or english, name_en=english or None, quantity_grams=100)
    meal = PlannedMeal(name="Test", meal_type=MealType.DINNER, ingredients=[ing], steps=[])
    return holds_avoided(ing, req) or bool(req.allergens and screen_meals_for_allergens([meal], req.allergens, language=req.language))


@pytest.mark.parametrize(("wish", "gone", "stays"), WISHES + GROUPS)
def test_what_they_do_not_want_is_checked(wish: str, gone: str, stays: str) -> None:
    req = leave_out(MealPlanRequest(language="English" if gone.startswith("/") else "Czech"), [wish])
    assert [_holds(req, food) for food in (gone, stays)] == [True, False]


@pytest.mark.parametrize("wish", NOTHING)
def test_other_wishes_leave_no_food_out(wish: str) -> None:
    req = leave_out(MealPlanRequest(language="Czech"), [wish])
    assert req.allergens == []
    # "Trouby" on the list of what to avoid hits nothing somebody can have in the fridge.
    assert [name for name in SHELF if holds_avoided(IngredientAmount(name=name, quantity_grams=1), req)] == []


@pytest.mark.parametrize("words", [["bez lepku, třeba těstoviny"], ["bez lepku", "radši palačinky"], ["pasta, gluten-free"]])
def test_a_dish_that_usually_has_it_stays_without(words: list[str]) -> None:
    req = leave_out(MealPlanRequest(language="Czech"), words)
    assert req.allergens == [Allergen.CEREALS_WITH_GLUTEN]
    assert leave_out(req.model_copy(update={"allergens": []}), [*words, "klidně s pšeničnou moukou"]).allergens == []


def test_later_words_take_it_back() -> None:
    req = MealPlanRequest(language="Czech", avoid_ingredients=["houby"])
    assert leave_out(req, ["bez cibule", "klidně s cibulí"]) == req
    assert leave_out(req, ["bez cibule", "zase je tam cibule"]).avoid_ingredients == ["houby", "cibule", "cibuľa"]
    # An allergy is not lifted by a dish that has it.
    assert leave_out(req, ["bez ořechů, mám alergii", "chci mandle"]).allergens == [Allergen.TREE_NUTS, Allergen.PEANUTS]


def _dinner(*foods: str) -> LlmDayResponse:
    return LlmDayResponse(meals=[GeneratedMeal(name="Večeře", meal_type=MealType.DINNER, steps=["Uvařte."], ingredients=[
        IngredientAmount(name=name, name_en=english, quantity_grams=100) for name, english in (food.split("/") for food in foods)
    ])])


@pytest.mark.parametrize(("turned_down", "note"), [([TurnedDown(dish="Omeleta", said="něco bez cibule")], None), ([], "něco bez cibule")])
async def test_a_dish_with_it_is_asked_for_again(monkeypatch: pytest.MonkeyPatch, turned_down: list[TurnedDown], note: str | None) -> None:
    model = AsyncMock(side_effect=[_dinner("cibule/onion", "vejce/eggs"), _dinner("vejce/eggs")])
    monkeypatch.setattr(llm_client, "chat_json", model)
    monkeypatch.setattr(settings, "llm_mock", False)
    req = MealPlanRequest(language="Czech", stock_only=False, stock_items=[
        StockItemDTO(name="cibule", quantity_grams=523), StockItemDTO(name="vejce", quantity_grams=300),
    ])
    day = await generate_partial_day(req, [], ["dinner"], turned_down=turned_down, note=note)
    assert [i.name for i in day.meals[0].ingredients] == ["vejce"]
    assert "523" not in model.await_args_list[0].kwargs["user_prompt"]  # nor is it offered from the fridge
    assert req.avoid_ingredients == []  # for this one dish only
