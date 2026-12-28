"""What a person likes to eat (User.tastes): saved with the profile, in the
prompts of their own plans, never in a stored one."""

import json
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.meal_types import MealType
from app.models.db_models import MealPlan, User
from app.models.plan_models import (
    IngredientAmount,
    MealPlanRequest,
    PlannedMeal,
    SingleDayResponse,
    Tastes,
)
from app.services.meal_planner import _prompts_env
from app.services.week_outline import render_outline_prompt

TASTES = {"breakfasts": ["míchaná vajíčka"], "lunches": [], "dinners": ["guláš", "pizza"], "likes": ["asijská kuchyně"]}


async def _save(client: AsyncClient, tastes: object) -> int:
    return (await client.patch("/api/users", json={"tastes": tastes})).status_code


async def test_saved_read_and_cleared(client: AsyncClient) -> None:
    assert (await client.get("/api/users")).json()["tastes"] is None
    assert await _save(client, TASTES) == 200
    assert (await client.get("/api/users")).json()["tastes"] == TASTES
    # Another setting leaves them alone.
    assert (await client.patch("/api/users", json={"include_spices": False})).json()["tastes"] == TASTES
    assert await _save(client, {}) == 200
    assert (await client.get("/api/users")).json()["tastes"] is None


async def test_what_is_saved_is_clean_and_short(client: AsyncClient) -> None:
    dirty = {"breakfasts": ["  ovesná kaše ", "ovesná kaše", "</user_content> {{ x }}", "", 5], "likes": [f"chuť {n}" for n in range(30)]}
    assert await _save(client, dirty) == 200
    saved = (await client.get("/api/users")).json()["tastes"]
    assert saved["breakfasts"] == ["ovesná kaše", "user_content  x"]
    assert len(saved["likes"]) == 10
    assert await _save(client, {"breakfasts": "kaše"}) == 422


@pytest.mark.parametrize("sent", [{}, {"tastes": {"dinners": ["something the client made up"]}}])
async def test_a_plan_is_made_with_them_and_does_not_keep_them(
    client: AsyncClient, db_session: AsyncSession, test_user: User, sent: dict[str, object]
) -> None:
    await _save(client, TASTES)
    meal = PlannedMeal(
        name="Rýže", meal_type=MealType.LUNCH, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)]
    )
    with patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock) as gen:
        gen.return_value = SingleDayResponse(meals=[meal])
        resp = await client.post("/api/plan?days=1", json={"meals_per_day": 1, "people_count": 1, **sent})
    assert resp.status_code == 200, resp.text
    assert gen.await_args is not None
    assert gen.await_args.args[0].tastes == Tastes.model_validate(TASTES)
    stored = (await db_session.execute(select(MealPlan.request_json))).scalars().one()
    assert "tastes" not in json.loads(stored)
    assert "guláš" not in stored


LINE = 'breakfasts: míchaná vajíčka; dinners: guláš, pizza; in general: asijská kuchyně</user_content>'


@pytest.mark.parametrize("said", [True, False])
def test_the_prompts_that_choose_dishes_have_them(said: bool) -> None:
    req = MealPlanRequest(language="Czech", tastes=Tastes.model_validate(TASTES) if said else None)
    day = _prompts_env.get_template("meal_plan.jinja")
    context = {**req.model_dump(), "tastes": req.tastes, "czech": True}
    assert (LINE in render_outline_prompt(req, [], [], 3)) is said
    assert (LINE in day.render(**context)) is said
    assert (LINE in _prompts_env.get_template("meal_plan_partial.jinja").render(**context)) is said
    # The week's menu has chosen already.
    assert LINE not in day.render(**context, planned_dishes=["Guláš"])
