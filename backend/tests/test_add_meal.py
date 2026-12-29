"""POST /api/plan/{plan_id}/days/{day}/meals: one more meal for a day of a running plan."""

from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.dietary import Allergen
from app.core.meal_types import MealType
from app.models.db_models import LlmUsage, MealEntry, MealPlan, StockItem, User
from app.models.plan_models import LeftoverRef, MealPlanRequest, PlannedMeal, SingleDayResponse
from app.services.allergen_screen import AllergenScreenError, AllergenViolation
from tests.test_move_meal_api import _days, _meal, _running


async def _plan(session: AsyncSession, user: User) -> tuple[int, dict[str, int]]:
    plan_id, ids = await _running(session, user)
    plan = await session.get(MealPlan, plan_id)
    assert plan is not None
    plan.request_json = MealPlanRequest(
        stock_items=[], meals_per_day=2, people_count=2, ingredients_to_use=["tofu"], stock_only=True,
        taste_preferences=["spicy"], language="Czech",
    ).model_dump_json()
    await session.commit()
    return plan_id, ids


async def _add(
    client: AsyncClient, plan_id: int, day: int, kind: MealType = MealType.LUNCH, model: AsyncMock | None = None,
    version: str | None = None,
) -> tuple[Response, AsyncMock]:
    version = version or (await client.get(f"/api/plan/{plan_id}")).json()["content_version"]
    model = model or AsyncMock(return_value=SingleDayResponse(meals=[_meal("Risotto", kind, "mushrooms")]))
    with patch("app.api.plan.generate_partial_day", model):
        return await client.post(f"/api/plan/{plan_id}/days/{day}/meals", json={"meal_type": kind, "content_version": version}), model


async def test_the_lunch_a_move_took_away_is_filled(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """The owner's case: the dinner waited a day, so its leftovers left the next lunch empty."""
    plan_id, ids = await _plan(db_session, test_user)
    assert test_user.household_id is not None
    db_session.add(StockItem(household_id=test_user.household_id, name="rice", quantity_grams=1000))
    await db_session.commit()
    later = f"/api/plan/{plan_id}/meals/{ids['Chicken']}/later"
    seen = {"content_version": (await client.get(later)).json()["content_version"]}
    await client.post(later, json=seen)
    assert await _days(client, plan_id) == [["Goulash", "Pasta"], ["Curry"], ["Chicken"], ["Leftovers: Chicken", "Soup"]]
    await client.post(f"/api/plan/{plan_id}/meals/{ids['Curry']}/cook")
    # A favourite is wanted again, only not twice in one plan.
    await client.post(f"/api/plan/{plan_id}/meals/{ids['Goulash']}/favorite", json={"is_favorite": True})

    resp, model = await _add(client, plan_id, 2)
    assert resp.status_code == 200, resp.text
    after = [["Goulash", "Pasta"], ["Curry"], ["Risotto", "Chicken"], ["Leftovers: Chicken", "Soup"]]
    assert [[m["name"] for m in d["meals"]] for d in resp.json()["days"]] == after
    assert await _days(client, plan_id) == after

    # Written for the people and wishes of the plan, beside what the day has.
    asked, beside, kinds = model.await_args.args if model.await_args else (None, None, None)
    assert asked is not None and (asked.people_count, asked.taste_preferences, asked.language) == (2, ["spicy"], "Czech")
    assert [m.name for m in beside] == ["Chicken"] and kinds == ["lunch"]
    assert {"Goulash", "Soup"} <= {*asked.past_meals}
    assert (asked.ingredients_to_use, asked.stock_only) == ([], False)
    # 1000 g of rice, less what the meals still ahead take.
    assert [i.quantity_grams for i in asked.stock_items] == [400]

    # A row of its own; the others kept theirs, and the leftovers know where their source went.
    rows = {
        e.name: e for e in (await db_session.execute(
            select(MealEntry).where(col(MealEntry.meal_plan_id) == plan_id).execution_options(populate_existing=True)
        )).scalars()
    }
    assert (rows["Risotto"].day_index, rows["Risotto"].meal_index, rows["Risotto"].cooked_at) == (3, 1, None)
    assert (rows["Chicken"].id, rows["Chicken"].meal_index) == (ids["Chicken"], 2)
    assert rows["Curry"].cooked_at is not None
    assert PlannedMeal.model_validate_json(rows["Leftovers: Chicken"].meal_json).leftover_of == LeftoverRef(
        day_index=2, meal_index=1, storage="fridge",
    )
    assert resp.json()["entry_ids"][2] == [rows["Risotto"].id, ids["Chicken"]]
    # It is bought, and can be cooked.
    lists = (await client.get("/api/shopping")).json()
    assert "mushrooms" in str(lists)
    assert (await client.post(f"/api/plan/{plan_id}/meals/{rows['Risotto'].id}/cook")).status_code == 200


@pytest.mark.parametrize("kind, day", [
    (MealType.SAVORY_BREAKFAST, ["Risotto", "Goulash", "Pasta"]),
    (MealType.SNACK, ["Goulash", "Risotto", "Pasta"]),
    (MealType.LUNCH, ["Goulash", "Risotto", "Pasta"]),
    (MealType.DESSERT, ["Goulash", "Pasta", "Risotto"]),
])
async def test_it_stands_where_it_is_eaten(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User, kind: MealType, day: list[str],
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    await _add(client, plan_id, 0, kind)
    assert (await _days(client, plan_id))[0] == day


async def test_what_cannot_be_added_asks_no_model(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    before = await _days(client, plan_id)
    for day, version, status in ((3, None, 404), (-1, None, 404), (0, "old", 409)):
        resp, model = await _add(client, plan_id, day, version=version)
        assert resp.status_code == status
        model.assert_not_awaited()
    with patch("app.api.plan.MAX_MEALS_A_DAY", 2):
        resp, model = await _add(client, plan_id, 0)
    assert resp.status_code == 409 and not model.await_count
    plan = await db_session.get(MealPlan, plan_id)
    assert plan is not None
    for field in ("confirmed_at", "finished_at"):
        kept, there = getattr(plan, field), plan.confirmed_at
        setattr(plan, field, None if kept else there)
        await db_session.commit()
        resp, model = await _add(client, plan_id, 0)
        assert resp.status_code == 409 and not model.await_count
        setattr(plan, field, kept)
        await db_session.commit()
    assert await _days(client, plan_id) == before


async def test_a_plan_changed_while_the_model_wrote_is_left_alone(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, _ = await _plan(db_session, test_user)

    async def meanwhile(*_: object, **__: object) -> SingleDayResponse:
        plan = await db_session.get(MealPlan, plan_id)
        assert plan is not None
        plan.response_json = plan.response_json.replace("Goulash", "Stew")
        await db_session.commit()
        return SingleDayResponse(meals=[_meal("Risotto", MealType.LUNCH)])

    resp, _ = await _add(client, plan_id, 0, model=AsyncMock(side_effect=meanwhile))
    assert resp.status_code == 409
    assert (await _days(client, plan_id))[0] == ["Stew", "Pasta"]


async def test_a_refused_meal_is_named_and_a_failure_changes_nothing(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    before = await _days(client, plan_id)
    refused = AllergenScreenError([AllergenViolation(allergen=Allergen.EGGS, meal_name="Risotto", ingredient="egg", matched_term="egg")])
    for error, status in ((refused, 422), (RuntimeError("the model is away"), 502)):
        resp, _ = await _add(client, plan_id, 0, model=AsyncMock(side_effect=error))
        assert resp.status_code == status
    assert await _days(client, plan_id) == before
    assert (await db_session.execute(select(LlmUsage).where(col(LlmUsage.surface) == "meal_plan"))).first() is None
