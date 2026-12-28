"""A finished recipe keeps to the diet (app/services/diet_screen.py). What the model
is shown of the fridge is in tests/test_diet_fridge.py."""

import logging
from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient

from app.core.config import settings
from app.core.dietary import DietType
from app.core.error_copy import ERROR_COPY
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
)
from app.services.allergen_screen import AllergenScreenError
from app.services.diet_screen import DietScreenError, foods_off_the_diet
from app.services.meal_planner import generate_partial_day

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
      ("lahůdkové droždí (pro sýrovou chuť)", "nutritional yeast")]),
    (VEGETARIAN,
     [("šunka", "ham"), ("krevety", "shrimp"), ("kuřecí vývar", "chicken stock"), ("worcesterová omáčka", "worcestershire sauce")],
     [("vejce", "egg"), ("máslo", "butter"), ("zeleninový vývar", "vegetable stock"), ("vegetariánská worcesterová omáčka", "vegetarian worcestershire sauce"),
      ("toor dal", "split pigeon peas")]),
    (HALAL, [("vepřová kýta", "pork leg"), ("bílé víno", "white wine"), ("slanina", "bacon")], [("kuřecí prsa", "chicken breast"), ("vinný ocet", "wine vinegar")]),
    (DietType.KOSHER, [("krevety", "shrimp"), ("pancetta", "pancetta")], [("losos", "salmon")]),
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


async def _cook(diet: DietType, *at_home: str) -> list[str]:
    req = MealPlanRequest(
        language="Czech", stock_only=False, diet_types=[diet], stock_items=[StockItemDTO(name=n, quantity_grams=500) for n in at_home],
    )
    return [i.name for i in (await generate_partial_day(req, [], ["dinner"])).meals[0].ingredients]


async def test_with_food_off_the_diet_it_is_asked_for_once_more(model: AsyncMock) -> None:
    model.side_effect = [_dinner(("hovězí maso", "beef"), ("červené víno", "red wine")), _dinner(("hovězí maso", "beef"))]
    assert await _cook(HALAL) == ["hovězí maso"]
    first, second = (call.kwargs["user_prompt"] for call in model.await_args_list)
    assert '<user_content type="refused">červené víno</user_content>' in second and "refused" not in first


async def test_with_such_food_every_time_nothing_is_shown(model: AsyncMock, caplog: pytest.LogCaptureFixture) -> None:
    model.return_value = _dinner(("šunka", "ham"))
    with caplog.at_level(logging.INFO), pytest.raises(DietScreenError) as refused:
        await _cook(VEGETARIAN)
    assert model.await_count == 3
    # What it was is health data or belief: neither the log nor the person is told.
    assert "šunka" not in str(refused.value) + caplog.text and "diet 1 hit(s)" in caplog.text
    assert refused.value.user_detail("cs") == ERROR_COPY["cs"]["screen_diet_found"]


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


async def test_the_person_is_told_that_no_meal_kept_to_the_diet(client: AsyncClient, model: AsyncMock) -> None:
    model.return_value = _dinner(("bílé víno", "white wine"))
    resp = await client.post("/api/recipe/generate", json={"meal_type": "dinner", "people_count": 2, "diet_types": ["halal"]})
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"] == ERROR_COPY["en"]["screen_diet_found"]
