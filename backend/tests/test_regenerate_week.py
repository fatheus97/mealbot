"""A regenerated meal is written by a call that sees one day, so it is told what
the rest of the plan has: which dishes not to repeat and which of the wanted
foods nobody cooks yet. With the full list of wanted foods every new breakfast
was buckwheat porridge, in a week that already had buckwheat twice."""
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, MealPlanRequest, PlannedMeal, SingleDayResponse
from app.services.week_outline import is_cooked


def _meal(name: str, food: str, name_en: str | None = None) -> PlannedMeal:
    return PlannedMeal(
        name=name, meal_type=MealType.HOT_DINNER, steps=["Cook it"],
        ingredients=[IngredientAmount(name=food, quantity_grams=200, name_en=name_en)],
    )


async def _regenerate(
    client: AsyncClient, headers: dict[str, str], frozen: list[tuple[int, int]], new_foods: list[str],
) -> list[MealPlanRequest]:
    """A three-day plan, two dinners a day: cod is cooked on day 2, nothing else
    that was wanted. Returns the request each regenerated day was given."""
    days = [
        SingleDayResponse(meals=[_meal("Stew", "beef"), _meal("Pasta bake", "pasta")]),
        SingleDayResponse(meals=[_meal("Fish pie", "cod fillets"), _meal("Omelette", "eggs")]),
        SingleDayResponse(meals=[_meal("Goulash", "pork"), _meal("Risotto", "rice")]),
    ]
    with patch("app.services.plan_service.generate_single_day", new=AsyncMock(side_effect=days)):
        resp = await client.post("/api/plan?days=3", headers=headers, json={
            "meals_per_day": 2, "people_count": 2, "leftover_policy": "none",
            "ingredients_to_use": ["cod", "lentils", "polenta"], "past_meals": ["Pizza"],
        })
    assert resp.status_code == 200, resp.text
    answers = [
        SingleDayResponse(meals=[_meal(f"New {food}", food)]) for food in new_foods
    ]
    with patch("app.api.plan.generate_partial_day", new=AsyncMock(side_effect=answers)) as partial:
        resp = await client.post(
            f"/api/plan/{resp.json()['plan_id']}/regenerate", headers=headers,
            json={"frozen_meals": [{"day_index": d, "meal_index": m} for d, m in frozen]},
        )
    assert resp.status_code == 200, resp.text
    return [call.args[0] for call in partial.await_args_list]


async def test_one_new_meal_sees_the_days_after_it_and_only_the_missing_foods(
    client: AsyncClient, auth_headers: dict[str, str],
) -> None:
    [day_1] = await _regenerate(
        client, auth_headers, [(0, 1), (1, 0), (1, 1), (2, 0), (2, 1)], ["lentils"],
    )
    assert day_1.ingredients_to_use == ["lentils", "polenta"]  # cod is on day 2
    assert day_1.past_meals == ["Pizza", "Stew", "Pasta bake", "Fish pie", "Omelette", "Goulash", "Risotto"]


@pytest.mark.parametrize(("first_cooks", "second_is_asked"), [("lentils", ["polenta"]), ("beans", ["lentils", "polenta"])])
async def test_missing_foods_are_dealt_out_and_come_back_when_not_cooked(
    client: AsyncClient, auth_headers: dict[str, str], first_cooks: str, second_is_asked: list[str],
) -> None:
    day_1, day_3 = await _regenerate(
        client, auth_headers, [(0, 1), (1, 0), (1, 1), (2, 1)], [first_cooks, "polenta"],
    )
    assert day_1.ingredients_to_use == ["lentils"]
    assert day_3.ingredients_to_use == second_is_asked
    assert f"New {first_cooks}" in day_3.past_meals


@pytest.mark.parametrize(("food", "meal", "cooked"), [
    ("cod", _meal("Fish pie", "cod fillets"), True),
    ("cod", _meal("Salad", "avocado"), False),
    ("pohanka", _meal("Pohanková kaše", "voda"), True),
    ("filé z tresky", _meal("Oběd", "treska, filé"), True),
    ("sýr", _meal("Oběd", "sýr, strouhaný"), True),
    ("filé z tresky", _meal("Oběd", "treska (filé)"), True),
    ("lentils", _meal("Polévka", "čočka", "lentils"), True),
])
def test_is_cooked(food: str, meal: PlannedMeal, cooked: bool) -> None:
    assert is_cooked(food, [meal]) is cooked
