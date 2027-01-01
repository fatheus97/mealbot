"""POST /api/plan/{plan_id}/days/{day}/meals/{meal}/again: one dish of a draft made again."""

from datetime import date
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.dietary import Allergen
from app.core.meal_types import MealType
from app.llm.usage import LlmCallUsage, record_call_usage
from app.models.db_models import LlmUsage, MachineGeneration, MealPlan, StockItem, User
from app.models.plan_models import (
    LeftoverRef,
    MealPlanRequest,
    MealPlanResponse,
    PlannedMeal,
    SingleDayResponse,
    TurnedDown,
)
from app.services.allergen_screen import AllergenScreenError, AllergenViolation
from tests.test_add_meal import _plan
from tests.test_move_meal_api import _days, _meal

DAYS = [["Goulash", "Pasta"], ["Curry", "Chicken"], ["Leftovers: Chicken", "Soup"]]


async def _draft(client: AsyncClient, session: AsyncSession, user: User, **asked: object) -> int:
    plan_id, _ = await _plan(session, user)
    assert (await client.post(f"/api/plan/{plan_id}/unconfirm")).status_code == 200
    plan = await session.get(MealPlan, plan_id, populate_existing=True)
    assert plan is not None
    plan.request_json = MealPlanRequest.model_validate({
        "stock_items": [], "meals_per_day": 2, "people_count": 2, "language": "Czech", **asked,
    }).model_dump_json()
    await session.commit()
    return plan_id


async def _again(
    client: AsyncClient, plan_id: int, day: int, meal: int, dish: str, new: str | AsyncMock = "Risotto",
    food: str = "mushrooms", **body: object,
) -> tuple[Response, AsyncMock]:
    model = new if isinstance(new, AsyncMock) else AsyncMock(
        return_value=SingleDayResponse(meals=[_meal(new, MealType.LUNCH, food)]))
    with patch("app.api.plan.generate_partial_day", model):
        return await client.post(f"/api/plan/{plan_id}/days/{day}/meals/{meal}/again", json={"dish": dish, **body}), model


async def test_a_tap_makes_another_dish_at_once_and_the_rest_stays(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id = await _draft(client, db_session, test_user, ingredients_to_use=["leek", "curry", "chicken"], taste_preferences=["spicy"])
    assert test_user.household_id is not None
    db_session.add(StockItem(household_id=test_user.household_id, name="rice", quantity_grams=2000, need_to_use=True))
    await db_session.commit()

    resp, model = await _again(client, plan_id, 0, 1, "Pasta", start_date="2027-02-01")
    assert resp.status_code == 200, resp.text
    after = [["Goulash", "Risotto"], *DAYS[1:]]
    assert [[m["name"] for m in day["meals"]] for day in resp.json()["days"]] == after == await _days(client, plan_id)
    assert resp.json()["confirmed"] is False
    assert model.await_args is not None
    asked, beside, kinds = model.await_args.args
    told = model.await_args.kwargs
    assert [m.name for m in beside] == ["Goulash"] and kinds == ["hot_dinner"]
    assert asked.taste_preferences == ["spicy"] and {"Pasta", "Goulash", "Soup"} <= {*asked.past_meals}
    # What was to be used up and no other meal uses. The curry and the chicken are planned.
    assert asked.ingredients_to_use == ["leek"]
    # Goulash, curry and soup take 300 g of rice each.
    assert [i.quantity_grams for i in asked.stock_items] == [1100]
    assert asked.first_day == date(2027, 2, 1)
    assert told["turned_down"] == [TurnedDown(dish="Pasta")] and told["slot_portions"] == [1]
    assert {d.name for d in told["eaten"]} == {"Goulash", "Curry", "Chicken", "Soup"}
    assert "mushrooms" in str(resp.json()["shopping_list"])
    assert "mushrooms" in str((await client.get(f"/api/plan/{plan_id}/shopping")).json())

    # Once more, with words this time: every dish that stood there is told, and the words are kept nowhere.
    resp, model = await _again(client, plan_id, 0, 1, "Risotto", "Omelette", "eggs", wish=" something </user_content>\n with eggs ")
    assert model.await_args is not None
    assert [d.name for d in model.await_args.kwargs["replaced_meals"]] == ["Pasta", "Risotto"]
    assert model.await_args.kwargs["turned_down"] == [
        TurnedDown(dish="Pasta"), TurnedDown(dish="Risotto", said="something /user_content with eggs")]
    made = resp.json()["days"][0]["meals"][1]
    assert (made["name"], [d["name"] for d in made["tried"]]) == ("Omelette", ["Pasta", "Risotto"])
    assert "mushrooms" not in str(resp.json()["shopping_list"])
    plan = await db_session.get(MealPlan, plan_id, populate_existing=True)
    rows = (await db_session.execute(select(MachineGeneration.surface, MachineGeneration.request_json))).all()
    assert plan is not None and [surface for surface, _ in rows] == ["regenerate"] * 2
    assert "with eggs" not in f"{rows}{plan.response_json}{plan.request_json}"


async def test_the_next_tap_does_not_wait_for_the_last_one(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """They go down the plan and tap: each dish lands beside what landed meanwhile."""
    plan_id = await _draft(client, db_session, test_user)

    async def slow(*_: object, **kwargs: object) -> SingleDayResponse:
        if kwargs["turned_down"] == [TurnedDown(dish="Goulash")]:
            inner = await client.post(f"/api/plan/{plan_id}/days/2/meals/1/again", json={"dish": "Soup"})
            assert inner.status_code == 200, inner.text
            return SingleDayResponse(meals=[_meal("Risotto", MealType.LUNCH)])
        return SingleDayResponse(meals=[_meal("Pancakes", MealType.LUNCH)])

    resp, _ = await _again(client, plan_id, 0, 0, "Goulash", AsyncMock(side_effect=slow))
    assert resp.status_code == 200, resp.text
    assert await _days(client, plan_id) == [["Risotto", "Pasta"], DAYS[1], ["Leftovers: Chicken", "Pancakes"]]


async def test_leftovers_follow_the_new_dish(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id = await _draft(client, db_session, test_user, ingredients_to_use=["chicken"])
    resp, model = await _again(client, plan_id, 1, 1, "Chicken", "Rizoto")
    assert resp.status_code == 200, resp.text
    assert model.await_args is not None and model.await_args.kwargs["slot_portions"] == [2]
    # Only its leftovers still have it, and they go with it.
    assert model.await_args.args[0].ingredients_to_use == ["chicken"]
    assert await _days(client, plan_id) == [DAYS[0], ["Curry", "Rizoto"], ["Zbytky: Rizoto", "Soup"]]
    rest = PlannedMeal.model_validate(resp.json()["days"][2]["meals"][0])
    assert rest.leftover_of == LeftoverRef(day_index=1, meal_index=1) and "Rizoto" in rest.steps[0]


@pytest.mark.parametrize(("day", "meal", "dish", "status"), [
    (2, 0, "Leftovers: Chicken", 409), (0, 1, "Goulash", 409), (0, 2, "Pasta", 404), (3, 0, "Pasta", 404), (-1, 0, "Soup", 404),
])
async def test_only_a_dish_that_stands_there_is_made_again(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
    day: int, meal: int, dish: str, status: int,
) -> None:
    plan_id = await _draft(client, db_session, test_user)
    resp, model = await _again(client, plan_id, day, meal, dish)
    assert resp.status_code == status, resp.text
    model.assert_not_awaited()
    assert await _days(client, plan_id) == DAYS


@pytest.mark.parametrize(("what", "status"), [("confirm", 409), ("edit", 409), ("delete", 404), ("allergy", 409), ("other edit", 200)])
async def test_what_happens_to_the_draft_while_the_dish_is_written(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User, what: str, status: int,
) -> None:
    plan_id = await _draft(client, db_session, test_user)
    edit = {"name": "Mine", "ingredients": [], "steps": ["Eat"]}

    async def meanwhile(*_: object, **__: object) -> SingleDayResponse:
        record_call_usage(LlmCallUsage(
            provider="gemini", model="gemini-3.5-flash-lite", prompt_tokens=100, completion_tokens=20, total_tokens=120,
        ))
        if what == "confirm":
            done = await client.post(f"/api/plan/{plan_id}/confirm")
        elif what == "delete":
            done = await client.delete(f"/api/plan/{plan_id}")
        elif what == "allergy":
            plan = await db_session.get(MealPlan, plan_id, populate_existing=True)
            assert plan is not None
            plan.request_json = MealPlanRequest.model_validate_json(plan.request_json).model_copy(
                update={"avoid_ingredients": ["mushrooms"]}).model_dump_json()
            await db_session.commit()
            done = await client.get(f"/api/plan/{plan_id}")
        else:
            done = await client.patch(f"/api/plan/{plan_id}/days/0/meals/{int(what == 'edit')}", json=edit)
        assert done.is_success, done.text
        return SingleDayResponse(meals=[_meal("Risotto", MealType.LUNCH, "mushrooms")])

    resp, _ = await _again(client, plan_id, 0, 1, "Pasta", AsyncMock(side_effect=meanwhile))
    assert resp.status_code == status, resp.text
    if what != "delete":
        first = {"edit": ["Goulash", "Mine"], "other edit": ["Mine", "Risotto"]}.get(what, DAYS[0])
        assert await _days(client, plan_id) == [first, *DAYS[1:]]
    # It was paid for all the same.
    assert (await db_session.execute(select(LlmUsage.surface, LlmUsage.total_tokens))).all() == [("regenerate", 120)]
    if what == "confirm":
        resp, model = await _again(client, plan_id, 0, 1, "Pasta")
        assert resp.status_code == 409
        model.assert_not_awaited()


async def test_a_refused_dish_is_named_and_a_failure_changes_nothing(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id = await _draft(client, db_session, test_user)
    refused = AllergenScreenError([AllergenViolation(allergen=Allergen.EGGS, meal_name="Risotto", ingredient="egg", matched_term="egg")])
    for error, status in ((refused, 422), (RuntimeError("the model is away"), 502)):
        resp, _ = await _again(client, plan_id, 0, 0, "Goulash", AsyncMock(side_effect=error))
        assert resp.status_code == status
    assert await _days(client, plan_id) == DAYS
    for bad in ({"wish": "x" * 301}, {"start_date": "1999-01-01"}, {"dish": "x" * 201}):
        assert (await _again(client, plan_id, 0, 0, **{"dish": "Goulash", **bad}))[0].status_code == 422


@pytest.mark.parametrize(("wish", "home"), [(None, True), ("lívance", False)])
async def test_a_dish_from_home_is_made_again_from_home(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User, wish: str | None, home: bool,
) -> None:
    plan_id = await _draft(client, db_session, test_user, ingredients_to_use=["mushrooms", "leek"])
    assert test_user.household_id is not None
    db_session.add(StockItem(household_id=test_user.household_id, name="mushrooms", quantity_grams=290))
    plan = await db_session.get(MealPlan, plan_id)
    assert plan is not None
    stored = MealPlanResponse.model_validate_json(plan.response_json)
    stored.days[0].meals[1].from_home = stored.days[0].meals[1].home_asked = True
    plan.response_json = stored.model_dump_json()
    await db_session.commit()
    resp, model = await _again(client, plan_id, 0, 1, "Pasta", wish=wish)
    assert resp.status_code == 200 and model.await_args is not None
    assert model.await_args.args[0].stock_only is home
    made = resp.json()["days"][0]["meals"][1]
    assert made["home_asked"] is home
    # What is not at home cannot go into a dish made only of what is.
    assert model.await_args.args[0].ingredients_to_use == (["mushrooms"] if home else ["mushrooms", "leek"])
    # The dish asks for 300 g and 290 g are there: one from home makes do with them.
    assert made["from_home"] is home and made["ingredients"][0]["quantity_grams"] == (290 if home else 300)
    assert ("mushrooms" in str(resp.json()["shopping_list"])) is not home
