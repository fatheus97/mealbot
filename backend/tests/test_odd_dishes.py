"""Sun-dried tomatoes on a sweet porridge (the owner, 2027-01-02): services/odd_dishes.py."""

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
    LlmWeekOutline,
    MealPlanRequest,
    OutlineMeal,
    Tastes,
    TurnedDown,
)
from app.services.meal_planner import generate_partial_day, generate_single_day
from app.services.odd_dishes import odd_foods, odd_in, told_by
from app.services.rule_counts import capture_rules
from app.services.week_outline import Slot, settle_outline

PLAIN, SWEET, SAVOURY = MealType.BREAKFAST, MealType.SWEET_BREAKFAST, MealType.SAVORY_BREAKFAST
TOMATO_PORRIDGE = "Ovesná kaše s ovesným nápojem a sušenými rajčaty"


@pytest.mark.parametrize(("title", "foods", "meal_type", "odd"), [
    (TOMATO_PORRIDGE, ["ovesné vločky", "sušená rajčata", "sůl"], PLAIN, ["sušená rajčata"]),
    # Three more the model made in earlier tests.
    ("Ovesná kaše s jablkem, skořicí a plátkovým sýrem", ["jablko", "plátkový sýr"], PLAIN, ["plátkový sýr"]),
    ("Bílý jogurt s nastrouhaným sýrem eidam a okurkou", ["bílý jogurt", "eidam", "okurka"], PLAIN, ["eidam", "okurka"]),
    ("Greek Yoghurt with Honey, Granola, and Fresh Chickpeas", ["honey", "chickpeas"], SWEET, ["chickpeas"]),
    ("Kaša z ovsených vločiek s paradajkami", ["paradajky"], PLAIN, ["paradajky"]),
    # By the title alone, as the week's menu is read.
    (TOMATO_PORRIDGE, [], PLAIN, [TOMATO_PORRIDGE]),
    ("Žlutá čočková polévka s rýží", ["červená čočka"], PLAIN, ["Žlutá čočková polévka s rýží"]),
    # What belongs there.
    ("Ovesná kaše s dýní a skořicí", ["dýně", "mrkev", "vejce", "olivový olej", "mletá skořice"], PLAIN, []),
    ("Ovocný salát s jogurtem a granolou", ["jahody", "ovocný salát", "tvaroh"], SWEET, []),
    ("Porridge with apple", ["sweet potato", "chicken egg", "pea protein", "vanilla bean", "cream cheese"], SWEET, []),
    ("Ovesná kaše s rybízem", ["rybíz", "červený rybíz", "sladké brambory", "sladká brambora", "mouka z cizrny", "bramborový škrob"], PLAIN, []),
    ("Ovesná kaše s rybízem a rybou", ["rybíz", "ryba"], PLAIN, ["ryba"]),
    ("Porridge with pears", ["pea protein", "potato starch", "chickpea flour", "peach", "peanut butter"], SWEET, []),
    # Another "kaše", and a dish that is savoury on purpose.
    ("Míchaná vaječná kaše se šunkou a chlebem", ["šunka"], PLAIN, []),
    ("Bramborová kaše s cibulkou", ["cibule"], PLAIN, []),
    ("Savory Oatmeal with Spinach", ["spinach", "garlic"], SAVOURY, []),
    ("Slaná ovesná kaše s houbami", ["žampiony"], PLAIN, []),
    ("Miso polévka s vejcem a rýží", ["vejce"], SAVOURY, []),
    # At other meals a soup is a soup, and a porridge nobody's business.
    ("Čočková polévka", ["čočka"], MealType.LUNCH, []),
    ("Pohanková kaše s houbami", ["houby"], MealType.DINNER, []),
])
def test_what_does_not_belong_in_the_dish(title: str, foods: list[str], meal_type: MealType, odd: list[str]) -> None:
    assert odd_foods(title, foods, meal_type) == odd


@pytest.mark.parametrize(("told", "fine"), [
    ("slanou ovesnou kaši", True), ("ovesná kaše s rajčaty", True), ("porridge with mushrooms", True),
    # Whoever likes porridge wants one that makes sense.
    ("ovesná kaše k snídani", False), ("rajčata", False), ("polévku jednou týdně", False),
])
def test_their_own_words_decide(told: str, fine: bool) -> None:
    assert (odd_foods(TOMATO_PORRIDGE, ["sušená rajčata"], PLAIN, [told]) == []) is fine


@pytest.mark.parametrize(("told", "fine"), [("polévku k snídani", True), ("asijská kuchyně", True), ("korenené jedlá", False), ("o tom nevím", False)])
def test_a_soup_in_the_morning_for_whoever_speaks_of_one(told: str, fine: bool) -> None:
    assert (odd_foods("Čočková polévka", ["čočka"], PLAIN, [told]) == []) is fine


def test_what_they_picked_for_breakfast_counts_as_their_words() -> None:
    req = MealPlanRequest(taste_preferences=["lehká jídla"], tastes=Tastes(breakfasts=["slaná kaše"], likes=["asijská kuchyně", "ryby"]))
    assert told_by(req) == ["lehká jídla", "asijská kuchyně", "slaná kaše"]


def test_a_baby_eats_porridge_with_vegetables() -> None:
    meals = ODD.to_planned_day(generated_by=None).meals
    assert odd_in(meals, None, []) == ["sušená rajčata"] and odd_in(meals, AgeBand.BABY, []) == []


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    model = AsyncMock()
    monkeypatch.setattr(llm_client, "chat_json", model)
    monkeypatch.setattr(settings, "llm_mock", False)
    return model


def _morning(title: str, *foods: str) -> LlmDayResponse:
    return LlmDayResponse(meals=[GeneratedMeal(
        name=title, meal_type=PLAIN, steps=["Uvařte."],
        ingredients=[IngredientAmount(name=food, quantity_grams=100, name_en="food") for food in foods],
    )])


ODD = _morning(TOMATO_PORRIDGE, "ovesné vločky", "sušená rajčata")
GOOD = _morning("Ovesná kaše s jablky", "ovesné vločky", "jablko")
REQ = MealPlanRequest(language="Czech", stock_only=False, ingredients_to_use=["sušená rajčata"])


async def test_it_is_asked_for_once_more_without_that_food(model: AsyncMock) -> None:
    model.side_effect = [ODD, GOOD]
    with capture_rules() as counts:
        day = await generate_partial_day(REQ, [], ["breakfast"])
    assert day.meals[0].name == "Ovesná kaše s jablky"
    first, second = (call.kwargs["user_prompt"] for call in model.await_args_list)
    assert '<user_content type="refused">sušená rajčata</user_content>' in second and "refused" not in first
    assert counts["dishes_odd"] == 1


@pytest.mark.parametrize("second", [ODD, RuntimeError("the model is down")])
async def test_it_never_costs_them_the_meal(model: AsyncMock, second: LlmDayResponse | Exception) -> None:
    """Also for the planned dishes of a day, which get a single try otherwise."""
    model.side_effect = [ODD, second]
    day = await generate_single_day(REQ, slot_layout=["breakfast"], planned_dishes=["Ovesná kaše"])
    assert day.meals[0].name == TOMATO_PORRIDGE and model.await_count == 2


async def test_whoever_asks_for_it_gets_it(model: AsyncMock) -> None:
    model.side_effect = [ODD]
    day = await generate_partial_day(REQ, [], ["breakfast"], turned_down=[TurnedDown(dish="Toast", said="ovesnou kaši s rajčaty")])
    assert day.meals[0].name == TOMATO_PORRIDGE


def test_the_menu_of_the_week_has_none_and_the_food_gets_a_meal_of_its_own() -> None:
    slots = [Slot(number=n, day=n - 1, index=0, meal_type=kind) for n, kind in enumerate(["breakfast", "breakfast", "lunch"], start=1)]
    raw = LlmWeekOutline(meals=[
        OutlineMeal(slot=1, taste="sweet", dish=TOMATO_PORRIDGE, main_en="oats", protein_en="", uses=["sušená rajčata"]),
        OutlineMeal(slot=2, taste="sweet", dish="Ovesná kaše s jablky", main_en="oats", protein_en="", uses=["sušená rajčata"]),
        OutlineMeal(slot=3, taste="savory", dish="Kuřecí prsa s rýží", main_en="chicken", protein_en="chicken", uses=[]),
    ])
    week = settle_outline(raw, slots, [1, 1, 1], REQ, [])
    assert week is not None
    assert [day.dishes for day in week] == [["sušená rajčata"], ["Ovesná kaše s jablky"], ["Kuřecí prsa s rýží"]]
    assert not week[1].foods
