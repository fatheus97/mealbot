"""A new plan knows what the last one had, so it offers other dishes."""
from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.meal_types import MealType
from app.models.db_models import MealEntry, MealPlan
from app.models.plan_models import IngredientAmount, MealPlanRequest, PlannedMeal, SingleDayResponse


def _day(*names: str) -> SingleDayResponse:
    return SingleDayResponse(meals=[
        PlannedMeal(
            name=name, meal_type=MealType("hot_dinner"), meal_type_label="Dinner",
            ingredients=[IngredientAmount(name="rice", quantity_grams=100)], steps=["Cook."],
        )
        for name in names
    ])


async def _plan(client: AsyncClient, headers: dict[str, str], *names: str) -> tuple[int, MealPlanRequest]:
    """A one-day plan of these dishes; its id and the request the model was given."""
    asked: list[MealPlanRequest] = []

    async def answer(request: MealPlanRequest, **_: object) -> SingleDayResponse:
        asked.append(request.model_copy(deep=True))  # its past_meals grows with the plan
        return _day(*names)

    with patch("app.services.plan_service.generate_single_day", new=answer):
        resp = await client.post(
            "/api/plan?days=1", headers=headers, json={"meals_per_day": len(names), "past_meals": ["Pizza"]},
        )
    assert resp.status_code == 200, resp.text
    return resp.json()["plan_id"], asked[0]


async def test_a_new_plan_is_told_the_last_plans_dishes(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession,
) -> None:
    long_name = "Slow roasted shoulder of lamb with <b>rosemary</b> potatoes and beans"
    first, asked = await _plan(client, auth_headers, "Goulash", "Risotto", "Pancakes", "Warmed goulash", long_name)
    assert asked.past_meals == ["Pizza"]  # nothing before it
    assert (await client.post(f"/api/plan/{first}/confirm", headers=auth_headers)).status_code == 200
    # One starred, one a leftover: neither is a dish to stay away from.
    await db_session.execute(
        update(MealEntry).where(col(MealEntry.name) == "Pancakes").values(is_favorite=True)
    )
    await db_session.execute(
        update(MealEntry).where(col(MealEntry.name) == "Warmed goulash")
        .values(leftover_of_day_index=1, leftover_of_meal_index=1)
    )
    await db_session.commit()

    second, asked = await _plan(client, auth_headers, "Stew")
    assert asked.past_meals[0] == "Pizza"
    assert set(asked.past_meals[2:]) == {"Goulash", "Risotto"}
    assert asked.past_meals[1].startswith("Slow roasted shoulder of lamb")
    assert "<" not in asked.past_meals[1]

    # Not stored: the names would outlive the plan they came from.
    stored = (await db_session.scalars(select(MealPlan.request_json).where(col(MealPlan.id) == second))).one()
    assert MealPlanRequest.model_validate_json(stored).past_meals == ["Pizza"]

    with patch("app.api.plan.generate_partial_day", new=AsyncMock(return_value=_day("Curry"))) as model:
        resp = await client.post(
            f"/api/plan/{second}/regenerate", headers=auth_headers, json={"frozen_meals": []},
        )
    assert resp.status_code == 200, resp.text
    assert model.await_args is not None
    assert {"Pizza", "Goulash", "Risotto", "Stew"} <= set(model.await_args.args[0].past_meals)
