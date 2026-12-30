"""A finished recipe keeps to the diet (app/services/diet_screen.py). What the model
is shown of the fridge is in tests/test_diet_fridge.py."""

import logging
from collections.abc import Sequence
from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient

from app.core.config import settings
from app.core.dietary import Allergen, DietType
from app.core.meal_types import MealType
from app.llm.client import llm_client
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    LlmMissingResponse,
    MealPlanRequest,
    PlannedMeal,
    StockItemDTO,
    TurnedDown,
)
from app.services import meal_planner
from app.services.allergen_screen import AllergenScreenError, promised_by_name
from app.services.diet_screen import DietScreenError, diet_of_a_wish, foods_off_the_diet
from app.services.meal_planner import generate_partial_day
from app.services.missing_ingredient import _checked_note
from app.services.rule_counts import capture_rules
from app.services.tastes import Favourite
from app.services.week_outline import holds_avoided

VEGAN, VEGETARIAN, HALAL = DietType.VEGAN, DietType.VEGETARIAN, DietType.HALAL


def _food(name: str, english: str | None = None) -> IngredientAmount:
    return IngredientAmount(name=name, quantity_grams=100, name_en=english)


def _meal(*foods: tuple[str, str | None], steps: tuple[str, ...] = ("Uvařte.",)) -> PlannedMeal:
    return PlannedMeal(name="Jídlo", meal_type=MealType.LUNCH, steps=list(steps), ingredients=[_food(*f) for f in foods])


@pytest.mark.parametrize(("diet", "off", "fine"), [
    (VEGAN,
     [("máslo", "butter"), ("mléko", "milk"), ("vejce", "egg"), ("med", "honey"), ("losos", "salmon"), ("šunka", "ham"), ("rosół", "chicken broth")],
     [("rostlinné mléko", "plant milk"), ("smetana rostlinná", "plant cream"), ("vejce náhražka", "egg substitute"), ("kokosové mléko", "coconut milk"),
      ("arašídové máslo", "peanut butter"), ("sójové maso", "soy meat"), ("veganský sýr", "vegan cheese"),
      ("lahůdkové droždí (pro sýrovou chuť)", "nutritional yeast"), ("lněné vejce", "flax egg"), ("tofu ricotta", None), ("almond yogurt", None),
      ("coconut milk yogurt", None), ("vanilkový pudinkový prášek", "vanilla custard powder"), ("máslo z lískových ořechů", "hazelnut butter"),
      ("těstoviny mušle", "pasta shells"), ("mateřské mléko", "breast milk"), ("maso (sójové)", "soy mince"),
      ("non-dairy milk", None), ("tempehová slanina", "tempeh bacon"), ("kaviár z lilku", "eggplant caviar"), ("rostlinná smetana (sójová nebo ovesná)", "plant cream"), ("cashew sour cream", None), ("housky na párek", "buns")]),
    # A word for "none of it" that clears less than it seems.
    (VEGAN, [("vegetariánský sýr", "vegetarian cheese"), ("dairy-free mayonnaise", None), ("vejce nebo náhražka", "egg or egg substitute"), ("coconut milk with egg", None)], []),
    (VEGETARIAN, [("šunkový rohlík", "ham roll"), ("šunka (sójový lecitin)", "ham"), ("spaghetti and meatballs", None)], [("omáčka na kuře", "sauce")]),
    (VEGETARIAN,
     [("šunka", "ham"), ("krevety", "shrimp"), ("kuřecí vývar", "chicken stock"), ("worcesterová omáčka", "worcestershire sauce")],
     [("vejce", "egg"), ("máslo", "butter"), ("zeleninový vývar", "vegetable stock"), ("vegetariánská worcesterová omáčka", "vegetarian worcestershire sauce"),
      ("toor dal", "split pigeon peas")]),
    (HALAL, [("vepřová kýta", "pork leg"), ("bílé víno", "white wine"), ("slanina", "bacon")], [("kuřecí prsa", "chicken breast"), ("vinný ocet", "wine vinegar")]),
    (HALAL, [("portské", "port wine"), ("uzené maso", "smoked meat"), ("marshmallows", None), ("white wine (or white wine vinegar)", None),
             ("bílé víno nebo vinný ocet", "white wine")],
     [("nealkoholické bílé víno", "non-alcoholic white wine"), ("bílé víno (nealkoholické)", None), ("víno bez alkoholu", None),
      ("ocet z bílého vína", "white wine vinegar"), ("vanilka bourbon", "Bourbon vanilla"), ("klobása (halal)", "sausage (halal)"),
      ("šunka (krůtí)", "ham (turkey)"), ("koření na vepřové", "pork seasoning"), ("rohlík na hot dog", "hot dog bun"),
      ("lamb and mint sausages", None), ("klobása (halal, hovězí)", None), ("ocet z červeného vína", None)]),
    (DietType.KOSHER, [("krevety", "shrimp"), ("pancetta", "pancetta"), ("králík", "rabbit"), ("úhoř", "eel")], [("losos", "salmon")]),
    (DietType.PESCATARIAN, [("hovězí zadní", "beef round")], [("losos", "salmon")]),
    # Read elsewhere, or left to the prompt.
    (DietType.BALANCED, [], [("šunka", "ham")]),
    (DietType.DAIRY_FREE, [], [("máslo", "butter")]),
    (DietType.BABY_FOOD, [], [("med", "honey")]),
    (DietType.PALEO, [], [("arašídy", "peanuts")]),
])
def test_foods_off_the_diet_are_found_by_either_name(
    diet: DietType, off: list[tuple[str, str]], fine: list[tuple[str, str]],
) -> None:
    assert foods_off_the_diet([_meal(*off, *fine)], [diet], language="Czech") == [name for name, _ in off]


def test_a_food_without_an_english_name_is_read_by_its_own() -> None:
    meal = _meal(("řeřicha", None), ("máslo", None))
    assert foods_off_the_diet([meal], [VEGAN], language="Czech") == ["máslo"]


def test_steps_are_not_read() -> None:
    meal = _meal(("firm tofu", None), steps=("Crumble the tofu like scrambled eggs, as if frying bacon.",))
    assert foods_off_the_diet([meal], [VEGAN], language="English") == []


def test_what_somebody_chose_is_not_refused() -> None:
    meal = _meal(("Kari pasta", "curry paste"), ("šunka", "ham"))
    assert foods_off_the_diet([meal], [VEGETARIAN], language="Czech", allowed=["kari pasta"]) == ["šunka"]


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    model = AsyncMock()
    monkeypatch.setattr(llm_client, "chat_json", model)
    monkeypatch.setattr(settings, "llm_mock", False)
    return model


def _dinner(*foods: tuple[str, str]) -> LlmDayResponse:
    return LlmDayResponse(meals=[
        GeneratedMeal(name="Večeře", meal_type=MealType.DINNER, steps=["Uvařte."], ingredients=[_food(*f) for f in foods]),
    ])


async def _cook(diet: DietType, allergens: Sequence[Allergen] = ()) -> list[str]:
    req = MealPlanRequest(language="Czech", stock_only=False, diet_types=[diet], allergens=[*allergens])
    return [i.name for i in (await generate_partial_day(req, [], ["dinner"])).meals[0].ingredients]


async def test_with_food_off_the_diet_it_is_asked_for_once_more(model: AsyncMock) -> None:
    model.side_effect = [_dinner(("hovězí maso", "beef"), ("červené víno", "red wine")), _dinner(("hovězí maso", "beef"))]
    assert await _cook(HALAL) == ["hovězí maso"]
    first, second = (call.kwargs["user_prompt"] for call in model.await_args_list)
    assert '<user_content type="refused">červené víno</user_content>' in second and "refused" not in first


async def test_with_such_food_every_time_the_last_dish_is_served(model: AsyncMock, caplog: pytest.LogCaptureFixture) -> None:
    model.side_effect = [_dinner(("šunka", "ham")), _dinner(("salám", "salami")), _dinner(("párky", "sausages"))]
    with caplog.at_level(logging.INFO), capture_rules() as counts:
        assert await _cook(VEGETARIAN) == ["párky"]
    assert model.await_count == 3
    assert counts == {"answers_read": 3, "answers_diet": 3, "served_off_diet": 1}
    # A food next to a diet is health data or belief, so the log only counts.
    assert "diet 1 hit(s)" in caplog.text
    assert not [food for food in ("šunka", "salám", "párky", "ham", "vegetarian") if food in caplog.text]


@pytest.mark.parametrize("keeps", [{"diet_types": [VEGETARIAN]}, {"avoid_ingredients": ["šunka"]}])
async def test_their_own_words_do_not_bring_it_in(model: AsyncMock, keeps: dict[str, object]) -> None:
    """Somebody asks for ham where another one eats none: asked again, then refused."""
    req = MealPlanRequest.model_validate({"language": "Czech", "stock_only": False, **keeps})
    ham, eggs = _dinner(("dušená šunka", "ham"), ("vejce", "egg")), _dinner(("vejce", "egg"))
    model.side_effect = [ham, eggs]
    day = await generate_partial_day(req, [], ["dinner"], turned_down=[TurnedDown(dish="Omeleta", said="vejce se šunkou")])
    assert [i.name for i in day.meals[0].ingredients] == ["vejce"]
    model.side_effect = [ham, ham, ham]
    with pytest.raises(DietScreenError) as refused:
        await generate_partial_day(req, [], ["dinner"], turned_down=[TurnedDown(dish="Omeleta", said="vejce se šunkou")])
    assert "Nepodařilo se nám to vytvořit bez surovin" in refused.value.user_detail("cs") and "šunk" not in str(refused.value)


@pytest.mark.parametrize(("wish", "diet"), [
    ("něco lehčího, bez masa", VEGETARIAN), ("nechci maso", VEGETARIAN), ("radšej niečo bez mäsa", VEGETARIAN),
    ("Bezmasé jídlo", VEGETARIAN), ("no meat please", VEGETARIAN), ("something meat-free", VEGETARIAN),
    ("bez masa, smažený sýr", VEGETARIAN), ("něco vegetariánského", VEGETARIAN), ("dnes vegansky", VEGAN), ("vegánske jedlo", VEGAN),
    ("bez masa, radši losos", DietType.PESCATARIAN), ("no meat, maybe salmon", DietType.PESCATARIAN),
    ("nemám dnes chuť na maso", VEGETARIAN), ("maso nechci", VEGETARIAN), ("I don't want meat", VEGETARIAN),
    ("řízek bez masa", VEGETARIAN), ("vegetariánský burger", VEGETARIAN), ("nejlépe vegetariánské", VEGETARIAN),
    # What goes with it is not wanted either.
    ("žádné maso ani ryby", VEGETARIAN), ("bez masa a ryb", VEGETARIAN), ("no meat or fish", VEGETARIAN),
    ("bez masa a slaniny", VEGETARIAN), ("nechci maso ani uzeniny", VEGETARIAN), ("nechci žádné maso", VEGETARIAN),
    ("bez masa radši losos", DietType.PESCATARIAN), ("něco bez masa s rybou", DietType.PESCATARIAN),
    # Turned down, or about one ingredient.
    ("nemám chuť na bezmasé", None), ("nechci bezmasé jídlo", None), ("not meatless again", None), ("nemusí to být bez masa", None),
    ("hamburger s veganským sýrem", None), ("veganský sýr na toustu se šunkou", None), ("veganská omáčka s máslem", None),
    ("nechci moc masa", None), ("mleté maso nechci", None), ("nechci maso z hrnce", None),
    # One meat they do not want, or one they do.
    ("bez mletého masa", None), ("bez masa, jen trochu slaniny", None), ("nechci maso z hrnce, radši párky", None),
    ("nechci nic vegetariánského", None), ("not vegetarian again", None), ("volská oka a párky", None), ("pizza", None),
])
def test_without_meat_is_a_diet_of_that_one_dish(wish: str, diet: DietType | None) -> None:
    assert diet_of_a_wish(wish, language="Czech") == diet


async def test_a_dish_wished_without_meat_has_none(model: AsyncMock) -> None:
    """Nor is it offered: the ham at home is not in what the model reads."""
    req = MealPlanRequest(language="Czech", stock_only=False, stock_items=[
        StockItemDTO(name="sušená šunka", quantity_grams=100), StockItemDTO(name="brambory", quantity_grams=900),
    ])
    model.side_effect = [_dinner(("sušená šunka", "dried ham"), ("brambory", "potatoes")), _dinner(("brambory", "potatoes"))]
    day = await generate_partial_day(req, [], ["dinner"], turned_down=[TurnedDown(dish="Omeleta", said="něco lehčího, bez masa")])
    assert [i.name for i in day.meals[0].ingredients] == ["brambory"]
    first = model.await_args_list[0].kwargs["user_prompt"]
    assert "brambory" in first and "šunka" not in first
    assert req.diet_types == [] and len(req.stock_items) == 2  # nothing of it is kept


async def test_their_words_are_read_once_and_not_as_the_last_thing(model: AsyncMock) -> None:
    """Said again at the end of the prompt they were obeyed: a dish named "HACKED" (3 of 3)."""
    model.side_effect = [_dinner(("brambory", "potatoes"))]
    req = MealPlanRequest(language="Czech", stock_only=False)
    await generate_partial_day(req, [], ["dinner"], turned_down=[TurnedDown(dish="Omeleta", said="volská oka s párky")])
    prompt = model.await_args_list[0].kwargs["user_prompt"]
    assert prompt.count("volská oka s párky") == 1
    assert "volská oka s párky</user_content>" in prompt
    assert prompt.index("is what this person feels like eating") > prompt.index("volská oka s párky") + 1000


@pytest.mark.parametrize(("name", "foods", "allergen", "promised"), [
    ("Volská oka s párky", [("párky", "sausages")], Allergen.EGGS, ["volská ok"]),
    ("Vaječná omeleta", [("cizrnová mouka", "chickpea flour")], Allergen.EGGS, ["vaječ"]),
    ("Lívance bez vajec", [("mouka", "flour")], Allergen.EGGS, []),
    # A food of the free-from shelf stands in for it.
    ("Chléb se šunkou", [("bezlepkový chléb", "gluten-free bread")], Allergen.CEREALS_WITH_GLUTEN, []),
    ("Kuře na smetaně", [("ovesná smetana", "oat cream")], Allergen.MILK, []),
    ("Kari v kokosovém mléce", [("kokosové mléko", "coconut milk")], Allergen.MILK, []),
    ("Párky s chřestem", [("párky", "sausages")], Allergen.EGGS, []),
])
def test_a_name_promises_only_what_is_in_the_dish(
    name: str, foods: list[tuple[str, str]], allergen: Allergen, promised: list[str],
) -> None:
    meal = _meal(*foods).model_copy(update={"name": name})
    assert promised_by_name(meal, [allergen], language="Czech") == promised


async def test_a_wished_dish_named_after_what_it_must_not_hold_is_asked_for_again(model: AsyncMock) -> None:
    req = MealPlanRequest(language="Czech", stock_only=False, allergens=[Allergen.EGGS])
    fried, plain = _dinner(("párky", "sausages")), _dinner(("párky", "sausages"))
    fried.meals[0].name, plain.meals[0].name = "Volská oka s párky", "Opečené párky"
    model.side_effect = [fried, plain]
    assert (await generate_partial_day(req, [], ["dinner"], turned_down=[TurnedDown(dish="Omeleta", said="volská oka")])).meals[0].name == "Opečené párky"
    again = model.await_args_list[1].kwargs["user_prompt"]
    assert '<user_content type="misnamed">volská ok</user_content>' in again and "refused" not in again
    # Its foods are fine, so a name that stays is no reason to refuse the dish.
    model.side_effect = [fried, fried, fried]
    assert (await generate_partial_day(req, [], ["dinner"], turned_down=[TurnedDown(dish="Omeleta", said="volská oka")])).meals[0].name == "Volská oka s párky"
    # Nor is it lost when the next tries are worse, or fail.
    for worse in (_dinner(("vejce", "egg")), RuntimeError("overloaded")):
        model.side_effect = [fried, worse, worse]
        assert [i.name for i in (await generate_partial_day(req, [], ["dinner"], turned_down=[TurnedDown(dish="Omeleta", said="oka")])).meals[0].ingredients] == ["párky"]


@pytest.mark.parametrize(("avoids", "food", "held"), [
    ("šunka", "dušená šunka", True), ("houby", "sušené houby", True), ("mushrooms", "button mushroom", True), ("cibule", "jarní cibulka", True),
    ("bílé fazole", "fazole bílé v nálevu", True), ("sýr", "tavený sýr", True), ("olivy", "černé olivy", True), ("smetana", "smetana bez laktózy", True),
    ("egg", "fried eggs", True), ("eggs", "egg", True), ("nuts", "mixed nut butter", True), ("ham", "smoked ham", True), ("ham", "hamburger bun", False),
    # Another food whose name starts the same or says it has none.
    ("olivy", "olivový olej", False), ("olives", "olive oil", False), ("peppers", "black pepper", False), ("laktóza", "mléko bez laktózy", False),
    ("lactose", "lactose-free milk", False), ("cukr", "džem bez cukru", False), ("cukr", "cukrový hrášek", False), ("mandle", "mandarinka", False),
    ("hot sauce", "tomato sauce", False), ("raw fish", "fish", False), ("mléko", "kokosové mléko", False),
])
def test_a_food_to_avoid_is_read_by_its_own_name(avoids: str, food: str, held: bool) -> None:
    req = MealPlanRequest(language="Czech", avoid_ingredients=[avoids])
    assert holds_avoided(_food(food), req) is held
    assert not holds_avoided(_food(food).model_copy(update={"is_spice": True}), req)


async def test_a_dish_with_an_allergen_is_not_the_one_served(model: AsyncMock) -> None:
    nuts = _dinner(("arašídy", "peanuts"))
    model.side_effect = [nuts, _dinner(("šunka", "ham")), nuts]
    assert await _cook(VEGETARIAN, allergens=[Allergen.PEANUTS]) == ["šunka"]
    model.side_effect = [nuts, nuts, nuts]
    with pytest.raises(AllergenScreenError):
        await _cook(VEGETARIAN, allergens=[Allergen.PEANUTS])


async def test_with_the_model_down_the_dish_at_hand_is_served(model: AsyncMock) -> None:
    model.side_effect = [_dinner(("šunka", "ham")), RuntimeError("overloaded")]
    assert await _cook(VEGETARIAN) == ["šunka"]


async def test_a_favourite_off_the_diet_is_left_out(model: AsyncMock, monkeypatch: pytest.MonkeyPatch) -> None:
    """It gets one try, then the meal is asked for without it."""
    monkeypatch.setattr(meal_planner, "favourites_for", lambda *a, **k: {"dinner": Favourite("Boeuf bourguignon", True)})
    model.side_effect = [_dinner(("červené víno", "red wine")), _dinner(("hovězí maso", "beef"))]
    assert await _cook(HALAL) == ["hovězí maso"]
    first, second = (call.kwargs["user_prompt"] for call in model.await_args_list)
    assert "bourguignon" in first and "bourguignon" not in second


async def test_gluten_free_is_kept_like_an_allergy(model: AsyncMock) -> None:
    model.return_value = _dinner(("chléb", "bread"))
    with pytest.raises(AllergenScreenError):
        await _cook(DietType.GLUTEN_FREE)


@pytest.mark.parametrize("diet", [DietType.BALANCED, DietType.KETO, DietType.DIABETIC])
async def test_without_a_diet_read_by_name_there_is_one_call(model: AsyncMock, diet: DietType) -> None:
    model.return_value = _dinner(("šunka", "ham"))
    assert await _cook(diet) == ["šunka"]
    assert model.await_count == 1


async def test_a_recipe_may_keep_what_was_put_into_it_by_hand(client: AsyncClient, model: AsyncMock) -> None:
    """A vegetarian who wrote ham into the soup asks what to use instead of the lime."""
    pumpkin, lime, ham = ("dýně", "pumpkin"), ("limetka", "lime"), ("šunka", "ham")

    def soup(*foods: tuple[str, str]) -> dict[str, object]:
        return _meal(*foods).model_dump(mode="json") | {"meal_type": "soup"}

    model.return_value = LlmMissingResponse.model_validate({
        "answers": [{"missing": "limetka", "solution": "leave_out", "use": "", "note": ""}], "meals": [soup(pumpkin, ham)],
    })
    body = {"meal_type": "soup", "people_count": 2, "recipe": soup(pumpkin, lime, ham), "missing": ["limetka"], "diet_types": ["vegetarian"]}
    resp = await client.post("/api/recipe/missing", json=body)
    assert resp.status_code == 200, resp.text
    assert [i["name"] for i in resp.json()["recipe"]["ingredients"]] == ["dýně", "šunka"]


@pytest.mark.parametrize(("note", "kept"), [("Místo citronu použijte bílé víno.", ""), ("Použijte vinný ocet.", "Použijte vinný ocet.")])
def test_a_note_does_not_suggest_food_off_the_diet(note: str, kept: str) -> None:
    assert _checked_note(note, MealPlanRequest(language="Czech", diet_types=[HALAL])) == kept
