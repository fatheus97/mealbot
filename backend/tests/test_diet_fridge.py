"""What a model is told of a fridge that holds food the diet leaves out: a household
where not everybody keeps it. The name lists are in tests/test_diet_foods.py."""

import pytest
from httpx import AsyncClient
from pydantic import BaseModel

from app.core.config import settings
from app.core.meal_types import MealType
from app.llm.client import llm_client
from app.models.db_models import User
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    StockItemDTO,
)
from app.services.week_outline import eatable

#: Names no prompt uses as an example.
FRIDGE = ("šunka", "hermelín", "jasmínová rýže", "červená čočka")


@pytest.fixture
async def prompts(client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    put = await client.put("/api/fridge", json=[{"name": n, "quantity_grams": 500, "need_to_use": True} for n in FRIDGE])
    assert put.status_code == 200, put.text
    seen: list[str] = []

    async def cook(
        system_prompt: str, user_prompt: str, response_model: type[BaseModel], mock_context: object = None, mock: bool = False,
    ) -> BaseModel:
        seen.append(user_prompt)
        if response_model is not LlmDayResponse:
            return response_model.model_validate({"meals": []})
        lentils = IngredientAmount(name="čočka", quantity_grams=100, name_en="lentils")
        return LlmDayResponse(meals=[
            GeneratedMeal(name="Večeře", meal_type=MealType.DINNER, steps=["Uvařte."], ingredients=[lentils]),
        ])

    monkeypatch.setattr(llm_client, "chat_json", cook)
    monkeypatch.setattr(settings, "llm_mock", False)
    return seen


def _named(prompts: list[str]) -> set[str]:
    return {food for food in FRIDGE for prompt in prompts if food in prompt}


@pytest.mark.parametrize(("diet", "seen"), [
    ("vegan", {"jasmínová rýže", "červená čočka"}),
    ("vegetarian", {"hermelín", "jasmínová rýže", "červená čočka"}),
    ("keto", {"šunka", "hermelín", "červená čočka"}),
    ("balanced", set(FRIDGE)),
])
@pytest.mark.parametrize("wanted", [[], ["šunka", "hermelín"]])
async def test_a_plan_and_a_meal_of_it_written_again(
    client: AsyncClient, prompts: list[str], diet: str, seen: set[str], wanted: list[str],
) -> None:
    """The form fills the foods to use up from the same fridge."""
    body = {
        "people_count": 2, "language": "Czech", "stock_only": False, "diet_types": [diet],
        "day_layouts": [["dinner"]] * 2, "ingredients_to_use": wanted,
    }
    plan = await client.post("/api/plan?days=2", json=body)
    assert plan.status_code == 200, plan.text
    assert _named(prompts) == seen
    prompts.clear()
    again = await client.post(f"/api/plan/{plan.json()['plan_id']}/regenerate", json={"frozen_meals": []})
    assert again.status_code == 200, again.text
    assert prompts and _named(prompts) == seen


async def test_cook_now(client: AsyncClient, prompts: list[str]) -> None:
    body = {"meal_type": "dinner", "people_count": 2, "diet_types": ["vegan"], "ingredients_to_use": ["šunka", "červená čočka"]}
    resp = await client.post("/api/recipe/generate", json=body)
    assert resp.status_code == 200, resp.text
    assert _named(prompts) == {"jasmínová rýže", "červená čočka"}


async def test_what_to_use_instead_of_missing_food(client: AsyncClient, prompts: list[str]) -> None:
    # A staple is always at home, for whoever eats it.
    staples = await client.put("/api/staples", json=[{"name": "hermelín"}, {"name": "olivový olej"}])
    assert staples.status_code == 200, staples.text
    soup = {
        "name": "Polévka", "meal_type": "soup", "steps": ["Uvařte."],
        "ingredients": [{"name": n, "quantity_grams": 100, "name_en": e} for n, e in (("dýně", "pumpkin"), ("limetka", "lime"))],
    }
    body = {"meal_type": "soup", "people_count": 2, "recipe": soup, "missing": ["limetka"], "diet_types": ["vegan"]}
    await client.post("/api/recipe/missing", json=body)
    assert prompts and _named(prompts) == {"jasmínová rýže", "červená čočka"}
    assert "olivový olej" in prompts[0]


async def test_the_shopping_list_still_counts_the_whole_fridge(client: AsyncClient, prompts: list[str]) -> None:
    """What the model was not told of is at home all the same."""
    await client.put("/api/fridge", json=[{"name": "čočka", "quantity_grams": 5000}])
    body = {"people_count": 2, "stock_only": False, "avoid_ingredients": ["čočka"], "day_layouts": [["dinner"]]}
    plan = await client.post("/api/plan?days=1", json=body)
    assert plan.status_code == 200, plan.text
    assert not any("5000" in prompt for prompt in prompts)
    assert plan.json()["shopping_list"] == []


def _left(names: tuple[str, ...], **request: object) -> list[str]:
    req = MealPlanRequest.model_validate({"language": "Czech", **request})
    return [i.name for i in eatable([StockItemDTO(name=n, quantity_grams=100) for n in names], req)]


@pytest.mark.parametrize("app", ["English", "Czech"])
def test_czech_names_are_read_in_an_english_app(app: str) -> None:
    names = ("hermelín", "mlieko", "bezlepkové ovesné vločky", "sójová smetana", "rohlík", "eggs")
    assert _left(names, language=app, allergens=["milk"]) == ["bezlepkové ovesné vločky", "sójová smetana", "rohlík", "eggs"]
    assert _left(names, language=app, allergens=["cereals_with_gluten"]) == [
        "hermelín", "mlieko", "bezlepkové ovesné vločky", "sójová smetana", "eggs",
    ]
    assert _left(names, language=app, diet_types=["vegan"]) == ["bezlepkové ovesné vločky", "sójová smetana", "rohlík"]


def test_who_avoids_milk_keeps_coconut_milk() -> None:
    names = ("mléko", "plnotučné mléko", "kokosové mléko", "máslo", "arašídové máslo", "máslová dýně")
    assert _left(names, avoid_ingredients=["mléko", "máslo"]) == ["kokosové mléko", "arašídové máslo", "máslová dýně"]
    assert "kokosové mléko" not in _left(names, avoid_ingredients=["kokosové mléko"])


def test_keto_has_no_bread_and_potatoes() -> None:
    assert _left(("chléb", "rýže", "brambory", "vejce", "brokolice"), diet_types=["keto"]) == ["vejce", "brokolice"]
