"""What somebody types that they do not want in a dish is checked in the finished one (app.services.left_out)."""

import time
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
from app.services.left_out import leave_out, leave_out_of_the_plan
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


@pytest.mark.parametrize("wish", ["chilli ne", "čili prosím ne", "no hot peppers", "no chili peppers"])
def test_chilli_is_not_a_bell_pepper(wish: str) -> None:
    kept_out = leave_out(MealPlanRequest(language="English" if "peppers" in wish else "Czech"), [wish]).avoid_ingredients
    assert {"chilli"} <= {*kept_out} and not {"peppers", "bell pepper", "paprika"} & {*kept_out}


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


async def test_no_meat_typed_for_cook_now_is_checked(monkeypatch: pytest.MonkeyPatch) -> None:
    model = AsyncMock(side_effect=[_dinner("slanina/bacon", "vejce/eggs"), _dinner("vejce/eggs")])
    monkeypatch.setattr(llm_client, "chat_json", model)
    monkeypatch.setattr(settings, "llm_mock", False)
    day = await generate_partial_day(MealPlanRequest(language="Czech", stock_only=False), [], ["dinner"], note="bez masa")
    assert [i.name for i in day.meals[0].ingredients] == ["vejce"]


@pytest.mark.parametrize(("wish", "wanted"), [
    # A list goes on with what they do want.
    ("mám alergii na ořechy, kuře s rýží", "kuřecí prsa/chicken breast"), ("nechci rýži ani brambory, těstoviny", "špagety/spaghetti"),
    ("without mushrooms, chicken please", "/chicken breast"), ("not pork or beef, chicken please", "/chicken breast"),
    # The two together, or how it is cooked.
    ("nejím kuře s kůží", "kuřecí prsa/chicken breast"), ("nejím těstoviny bez sýra", "eidam/Edam"), ("nejím těstoviny bez sýra", "špagety/spaghetti"),
    ("can't eat chicken with skin", "/chicken breast"), ("nechci kuře moc suché", "kuřecí prsa/chicken breast"),
    ("nechci těstoviny jen s kečupem", "špagety/spaghetti"),
    # A complaint that it is missing, or only until they buy some.
    ("je to bez sýra", "eidam/Edam"), ("suché, bez smetany", "smetana/cream"), ("minule to bylo bez mléka", "máslo/butter"),
    ("it has no garlic", "/garlic"), ("there's no cheese in it", "/cheddar"), ("no garlic? add some", "/garlic"),
    ("nemám rýži, ale koupím", "rýže/rice"), ("nemám vejce, dojdu koupit", "vejce/eggs"), ("I don't have eggs but I can buy some", "/eggs"),
    # Spices are ground too.
    ("nechci mleté maso", "mletá paprika/ground paprika"),
])
def test_a_food_they_want_is_not_left_out(wish: str, wanted: str) -> None:
    """Each refused an ordinary dish when a reader went through the rule on 31 December."""
    assert not _holds(leave_out(MealPlanRequest(language="English" if wanted.startswith("/") else "Czech"), [wish]), wanted)


@pytest.mark.parametrize("wish", ["mám celiakii", "jsem celiak", "I'm coeliac"])
def test_coeliac_means_gluten(wish: str) -> None:
    req = leave_out(MealPlanRequest(language="Czech"), [wish])
    assert req.allergens == [Allergen.CEREALS_WITH_GLUTEN] and not _holds(req, "kokosové mléko/coconut milk")


@pytest.mark.parametrize(("tastes", "avoided", "allergens", "diets"), [
    (["italská", "nemám rád olivy"], ["olivy"], [], []),
    (["bez masa"], [], [], ["vegetarian"]), (["bez masa", "ryby"], [], [], ["pescatarian"]), (["jsme vegani"], [], [], ["vegan"]),
    (["vegetariánské", "guláš"], [], [], []),
    # A part of the plan, one dish of it, one of the family, how much of it.
    (["večeře bez masa"], [], [], []), (["pizza bez hub"], [], [], []), (["syn nejí ryby"], [], [], []), (["ne moc česneku"], [], [], []),
    (["bez masa se neobejdeme"], [], [], []), (["už nie som vegetarián"], [], [], []), (["je to bez sýra"], [], [], []),
    # An allergy is about every dish, whoever has it.
    (["syn má alergii na vejce"], ["vejce", "vajíčka", "vajcia"], [Allergen.EGGS], []),
    # Foods that are in our tables only, whatever the order of the words.
    (["kečup do jídla nedávat"], ["kečup"], [], []), (["medvědí česnek nechceme"], ["medvědí česnek"], [], []), (["kuře bez kosti"], [], [], []),
    (["nechci suché kuře"], [], [], []), (["nejím nic bez soli"], [], [], []), (["nechci vynechat cibuli"], [], [], []),
])
def test_what_the_tastes_of_a_plan_leave_out(tastes: list[str], avoided: list[str], allergens: list[Allergen], diets: list[str]) -> None:
    req = leave_out_of_the_plan(MealPlanRequest(language="Czech", taste_preferences=tastes))
    assert (req.avoid_ingredients, req.allergens, [diet.value for diet in req.diet_types]) == (avoided, allergens, diets)


_A = Allergen
_NUTS = {_A.TREE_NUTS, _A.PEANUTS}


@pytest.mark.parametrize(("wish", "groups"), [
    ("my son is allergic to nuts", _NUTS), ("I have a nut allergy", _NUTS), ("she's allergic to eggs", {_A.EGGS}), ("my daughter has an egg allergy", {_A.EGGS}),
    ("my wife is severely allergic to fish", {_A.FISH}), ("the guest is intolerant to gluten", {_A.CEREALS_WITH_GLUTEN}), ("my husband is coeliac", {_A.CEREALS_WITH_GLUTEN}),
    ("something that is dairy-free", {_A.MILK}), ("as long as it is nut-free", _NUTS), ("make sure it's gluten-free", {_A.CEREALS_WITH_GLUTEN}), ("let's avoid dairy", {_A.MILK}),
    ("je alergický na mléko", {_A.MILK}), ("vařím i pro syna, je alergický na mléko", {_A.MILK}), ("je to pro alergika na ořechy", _NUTS), ("je to pro celiaka", {_A.CEREALS_WITH_GLUTEN}),
    ("suché, bez mléka prosím, mám alergii", {_A.MILK}), ("nejím maso jsem alergický na ořechy", _NUTS), ("nejím maso nesmím ořechy", _NUTS),
    ("bez lepku, koupím cokoliv", {_A.CEREALS_WITH_GLUTEN}), ("bez ořechů, zbytek koupím", _NUTS), ("allergic to milk, I'll buy the rest", {_A.MILK}),
    ("bez cibule, česneku, ořechů", _NUTS), ("bez lepku, cukru, mléka", {_A.CEREALS_WITH_GLUTEN, _A.MILK}), ("alergie na ořechy, rajčata, mléko", {_A.MILK, *_NUTS}),
    ("no gluten no dairy", {_A.CEREALS_WITH_GLUTEN, _A.MILK}), ("no nuts no eggs", {_A.EGGS, *_NUTS}),
    ("bez ořechů moc prosím", _NUTS), ("bez lepku jen s kuřetem", {_A.CEREALS_WITH_GLUTEN}), ("bez lepku zase něco s rýží", {_A.CEREALS_WITH_GLUTEN}),
])
def test_an_allergy_is_read_however_it_is_said(wish: str, groups: set[Allergen]) -> None:
    """The first line of this list was dropped by a fix for "it has no garlic"."""
    assert set(leave_out(MealPlanRequest(language="Czech"), [wish]).allergens) == groups


def test_an_allergy_said_once_stays() -> None:
    req = leave_out(MealPlanRequest(language="Czech"), ["bez ořechů, mám alergii", "bez ořechů a bez smetany", "něco s mandlemi"])
    assert Allergen.TREE_NUTS in req.allergens


@pytest.mark.parametrize("words", [
    "vejce, ", "gluten, ", "bez lepku, ", "a ", "ani ", "bez ", "no ", "bez mléka a ", "not ", "nechci ", "je to ", "nejím ryby a ", ", ", " ", "nut free ", "milk/", "i a ",
    "nemám vejce ", "zase ",
])
def test_no_wish_can_keep_the_server_busy(words: str) -> None:
    """300 characters is the most one may type. A list of 20 foods took 6 seconds, one of 22 minutes."""
    begun = time.perf_counter()
    for start in ("", "bez ", "nechci ", "mám doma ", "allergic to "):
        for end in ("", "x", " lepku!", " kuře ne"):
            leave_out(MealPlanRequest(language="Czech"), [start + (words * 300)[:300 - len(start) - len(end)] + end] * 2)
    fridge = "vejce, mléko, máslo, sýr, šunku, slaninu, kuře, rýži, těstoviny, brambory, mrkev, cibuli, česnek, rajčata, papriky, špenát, brokolici, houby, citron, jogurt"
    leave_out(MealPlanRequest(language="Czech"), [f"mám doma {fridge}, smetanu, chléb, med, ořechy, cukr, zelí a trochu mouky"])
    assert time.perf_counter() - begun < 3
