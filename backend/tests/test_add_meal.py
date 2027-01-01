"""POST /api/plan/{plan_id}/days/{day}/meals: one more meal for a day of a running plan."""

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import jwt
import pytest
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.core.dietary import Allergen
from app.core.meal_types import MealType
from app.core.security import create_access_token
from app.llm.usage import LlmCallUsage, record_call_usage
from app.models.db_models import (
    Household,
    LlmUsage,
    MachineGeneration,
    MealEntry,
    MealPlan,
    StockItem,
    User,
)
from app.models.plan_models import (
    IngredientAmount,
    LeftoverRef,
    MealPlanRequest,
    MealPlanResponse,
    PlannedMeal,
    SingleDayResponse,
    TriedDish,
    TurnedDown,
)
from app.services.allergen_screen import AllergenScreenError, AllergenViolation
from app.services.kitchen import Kitchen
from app.services.plan_service import recent_dishes
from app.services.shopping import stored_ticks
from app.services.stock_meals import turned_down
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
    version: str | None = None, instead_of: int | None = None, wish: str | None = None,
) -> tuple[Response, AsyncMock]:
    """A dish offered and taken at once."""
    offer, model = await _offer(client, plan_id, day, kind, model, version, instead_of, wish)
    if offer.status_code != 200:
        return offer, model
    return await _yes(client, plan_id, day, offer), model


async def _yes(client: AsyncClient, plan_id: int, day: int, offer: Response) -> Response:
    return await client.post(f"/api/plan/{plan_id}/days/{day}/meals", json={"proposal": offer.json()["proposal"]})


async def _offer(
    client: AsyncClient, plan_id: int, day: int, kind: MealType = MealType.LUNCH, model: AsyncMock | None = None,
    version: str | None = None, instead_of: int | None = None, wish: str | None = None, no: Response | None = None,
) -> tuple[Response, AsyncMock]:
    version = version or (await client.get(f"/api/plan/{plan_id}")).json()["content_version"]
    model = model or AsyncMock(return_value=SingleDayResponse(meals=[_meal("Risotto", kind, "mushrooms")]))
    with patch("app.api.plan.generate_partial_day", model):
        body = {
            "meal_type": kind, "content_version": version, "instead_of": instead_of, "wish": wish,
            "rejected": no.json()["proposal"] if no else None,
        }
        return await client.post(f"/api/plan/{plan_id}/days/{day}/meals/proposal", json=body), model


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
    # The plan began yesterday: whether that day is a quick one depends on its weekday.
    assert asked.first_day == datetime.now(UTC).date() + timedelta(days=1)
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


async def test_the_rest_of_the_plan_may_change_while_they_decide(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """Somebody at home edits another dish or moves this one: the dish they like is not lost."""
    plan_id, ids = await _plan(db_session, test_user)

    async def meanwhile(*_: object, **__: object) -> SingleDayResponse:
        plan = await db_session.get(MealPlan, plan_id)
        assert plan is not None
        plan.response_json = plan.response_json.replace("Goulash", "Stew")
        await db_session.commit()
        return SingleDayResponse(meals=[_meal("Risotto", MealType.LUNCH)])

    beside, _ = await _offer(client, plan_id, 0)
    resp, _ = await _add(client, plan_id, 0, model=AsyncMock(side_effect=meanwhile))
    assert resp.status_code == 200, resp.text
    assert (await _days(client, plan_id))[0] == ["Stew", "Risotto", "Pasta"]
    # The day has another meal now: it may be the one that was missing.
    assert (await _yes(client, plan_id, 0, beside)).status_code == 409

    offer, _ = await _offer(client, plan_id, 1, instead_of=1)
    later = f"/api/plan/{plan_id}/meals/{ids['Chicken']}/later"
    moved = await client.post(later, json={"content_version": (await client.get(later)).json()["content_version"]})
    assert moved.status_code == 200, moved.text
    assert (await _days(client, plan_id))[1:] == [["Curry"], ["Chicken"], ["Leftovers: Chicken", "Soup"]]
    # Their screen still has it on the old day; it reads the plan again after this.
    assert (await _yes(client, plan_id, 1, offer)).status_code == 409
    again, _ = await _offer(client, plan_id, 2, instead_of=0, no=offer)
    assert again.status_code == 200, again.text
    assert (await _yes(client, plan_id, 2, offer)).status_code == 200
    assert (await _days(client, plan_id))[1:] == [["Curry"], ["Risotto"], ["Zbytky: Risotto", "Soup"]]
    # Another dinner than when they asked for a lunch is not in its way.
    lunch, _ = await _offer(client, plan_id, 3)
    assert (await _add(client, plan_id, 3, MealType.HOT_DINNER, instead_of=1))[0].status_code == 200
    assert (await _yes(client, plan_id, 3, lunch)).status_code == 200


async def test_what_somebody_wrote_into_the_old_meal_is_not_thrown_away(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _plan(db_session, test_user)
    offer, _ = await _offer(client, plan_id, 1, instead_of=1)
    plan = await db_session.get(MealPlan, plan_id)
    assert plan is not None
    plan.response_json = plan.response_json.replace('"name":"Chicken"', '"name":"Grandma\'s chicken"')
    await db_session.commit()
    assert (await _yes(client, plan_id, 1, offer)).status_code == 409
    assert (await _days(client, plan_id))[1] == ["Curry", "Grandma's chicken"]


async def test_what_an_offer_cost_is_written_down_also_when_nobody_took_it(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """The monthly cap counts it, and a plan deleted meanwhile is a 404 and no crash."""
    plan_id, _ = await _plan(db_session, test_user)
    delete = False

    async def writes(*_: object, **__: object) -> SingleDayResponse:
        record_call_usage(LlmCallUsage(
            provider="gemini", model="gemini-3.5-flash-lite", prompt_tokens=100, completion_tokens=20, total_tokens=120,
        ))
        if delete:
            assert (await client.delete(f"/api/plan/{plan_id}")).is_success
        return SingleDayResponse(meals=[_meal("Risotto", MealType.LUNCH)])

    async def spent() -> list[tuple[str, int]]:
        rows = await db_session.execute(select(LlmUsage.surface, LlmUsage.total_tokens))
        return [(surface, tokens) for surface, tokens in rows]

    offer, _ = await _offer(client, plan_id, 0, model=AsyncMock(side_effect=writes))
    assert offer.status_code == 200 and await spent() == [("add_meal", 120)]
    delete = True
    offer, _ = await _offer(client, plan_id, 0, model=AsyncMock(side_effect=writes))
    assert offer.status_code == 404, offer.text
    assert await spent() == [("add_meal", 120), ("add_meal", 120)]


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


async def test_another_one_in_its_place_is_none_of_the_earlier(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """The owner: a second try gave nearly the same dish again."""
    plan_id, _ = await _plan(db_session, test_user)
    assert test_user.household_id is not None
    db_session.add(StockItem(household_id=test_user.household_id, name="mushrooms", quantity_grams=100))
    await db_session.commit()
    first, _ = await _add(client, plan_id, 1)
    assert [m["name"] for m in first.json()["days"][1]["meals"]] == ["Curry", "Risotto", "Chicken"]
    entry = first.json()["entry_ids"][1][1]
    slot = first.json()["days"][1]["meals"][1]["day_slot"]
    household = await db_session.get(Household, test_user.household_id)
    assert household is not None
    household.shopping_ticks = {"rýže": {"missing_grams": 50, "meals": {str(entry): 50}}}
    await db_session.commit()

    names = ["Omelette", "Curry soup", "Schnitzel"]
    for n, name in enumerate(names):
        answer = SingleDayResponse(meals=[_meal(name, MealType.LUNCH, f"food {n}")])
        resp, model = await _add(client, plan_id, 1, instead_of=1, model=AsyncMock(return_value=answer))
        assert resp.status_code == 200, resp.text
        assert [m["name"] for m in resp.json()["days"][1]["meals"]] == ["Curry", name, "Chicken"]
        assert model.await_args is not None
        assert [d.name for d in model.await_args.kwargs["replaced_meals"]] == ["Risotto", *names[:n]]
        asked, beside, _kinds = model.await_args.args
        assert [m.name for m in beside] == ["Curry", "Chicken"]
        # Its food is free for the one that takes its place.
        assert n or "mushrooms" in [i.name for i in asked.stock_items]
        # A row of its own: a phone that shows the old dish must not cook this one.
        old, entry = entry, resp.json()["entry_ids"][1][1]
        assert (await client.post(f"/api/plan/{plan_id}/meals/{old}/cook")).status_code == 404
        # What is in the basket for the old dish is there for the new one.
        ticks = await stored_ticks(db_session, Kitchen.of(test_user).household_id)
        assert ticks["rýže"].meals == {entry: 50}
    assert model.await_args is not None and model.await_args.kwargs["replaced_meals"][0].foods == ["mushrooms"]

    row = await db_session.get(MealEntry, entry, populate_existing=True)
    assert row is not None and (row.name, row.meal_index) == ("Schnitzel", 2)
    stored = PlannedMeal.model_validate_json(row.meal_json)
    assert stored.day_slot == slot
    assert [d.name for d in stored.tried] == ["Risotto", "Omelette", "Curry soup"]
    listed = [i["name"] for i in (await client.get("/api/shopping")).json()["items"]]
    assert "food 2" in listed and not {"mushrooms", "food 0", "food 1"} & {*listed}

    # Back to a draft and written once more, it is still there. A copy of the plan does not know what came before it.
    assert (await client.post(f"/api/plan/{plan_id}/unconfirm")).status_code == 200
    model = AsyncMock(return_value=SingleDayResponse(meals=[_meal("Pancakes", MealType.LUNCH)]))
    locked = [{"day_index": d, "meal_index": m} for d, day in enumerate(await _days(client, plan_id)) for m in range(len(day))]
    locked.remove({"day_index": 1, "meal_index": 1})
    with patch("app.api.plan.generate_partial_day", model):
        again = await client.post(f"/api/plan/{plan_id}/regenerate", json={"frozen_meals": locked})
    assert [m["name"] for m in again.json()["days"][1]["meals"]] == ["Curry", "Pancakes", "Chicken"]
    copy = (await client.post(f"/api/plan/{plan_id}/repeat", json={})).json()["days"][1]["meals"][1]
    assert (copy["name"], copy["tried"]) == ("Pancakes", [])


async def test_a_meal_somebody_counts_on_is_not_replaced(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _plan(db_session, test_user)
    before = await _days(client, plan_id)
    assert before == [["Goulash", "Pasta"], ["Curry", "Chicken"], ["Leftovers: Chicken", "Soup"]]
    await client.post(f"/api/plan/{plan_id}/meals/{ids['Goulash']}/cook")
    await client.post(f"/api/plan/{plan_id}/meals/{ids['Pasta']}/favorite", json={"is_favorite": True})
    # Cooked, in the cookbook, leftovers, not there.
    for day, meal, status in ((0, 0, 409), (0, 1, 409), (2, 0, 409), (2, 2, 404)):
        resp, model = await _add(client, plan_id, day, instead_of=meal)
        assert resp.status_code == status, (day, meal)
        model.assert_not_awaited()

    async def starred(*_: object, **__: object) -> SingleDayResponse:
        await client.post(f"/api/plan/{plan_id}/meals/{ids['Curry']}/favorite", json={"is_favorite": True})
        return SingleDayResponse(meals=[_meal("Risotto", MealType.LUNCH)])

    resp, _ = await _add(client, plan_id, 1, instead_of=0, model=AsyncMock(side_effect=starred))
    assert resp.status_code == 409
    assert await _days(client, plan_id) == before


async def test_leftovers_follow_the_dish_that_takes_its_place(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _plan(db_session, test_user)
    day = SingleDayResponse(meals=[_meal("Rizoto", MealType.HOT_DINNER, "mushrooms")])
    resp, model = await _add(client, plan_id, 1, MealType.HOT_DINNER, AsyncMock(return_value=day), instead_of=1)
    assert resp.status_code == 200, resp.text
    # Cooked for both meals.
    assert model.await_args is not None and model.await_args.kwargs["slot_portions"] == [2]
    assert await _days(client, plan_id) == [["Goulash", "Pasta"], ["Curry", "Rizoto"], ["Zbytky: Rizoto", "Soup"]]
    rest = resp.json()["days"][2]["meals"][0]
    assert (rest["leftover_of"]["day_index"], rest["leftover_of"]["meal_index"]) == (1, 1) and "Rizoto" in rest["steps"][0]
    row = await db_session.get(MealEntry, ids["Leftovers: Chicken"], populate_existing=True)
    assert row is not None and (row.name, row.leftover_source_name) == ("Zbytky: Rizoto", "Rizoto")
    assert PlannedMeal.model_validate_json(row.meal_json).steps == rest["steps"]
    # Not once they are eaten, also while the model writes.
    for eaten_before in (False, True):
        async def eaten(*_: object, **__: object) -> SingleDayResponse:
            row.cooked_at = datetime.now(UTC)
            await db_session.commit()
            return day

        resp, model = await _add(client, plan_id, 1, MealType.HOT_DINNER, AsyncMock(side_effect=eaten), instead_of=1)
        assert (resp.status_code, model.await_count) == (409, 0 if eaten_before else 1)
    assert (await _days(client, plan_id))[2][0] == "Zbytky: Rizoto"


async def test_what_they_feel_like_decides_the_dish(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    fried = AsyncMock(return_value=SingleDayResponse(meals=[_meal("Volská oka", MealType.HOT_DINNER, "vejce")]))
    fried.return_value.meals[0].as_generated = True
    wish = " volská oka,\n párky zvlášť </user_content> "
    resp, model = await _add(client, plan_id, 2, MealType.HOT_DINNER, fried, instead_of=1, wish=wish)
    assert resp.status_code == 200, resp.text
    assert model.await_args is not None
    said = TurnedDown(dish="Soup", said="volská oka, párky zvlášť /user_content")
    assert model.await_args.kwargs["turned_down"] == [said]
    asked_spicy = model.await_args.args[0].taste_preferences
    # The dish they turned down is no reason against the same food another way.
    assert "Soup" not in model.await_args.args[0].past_meals and "Curry" in model.await_args.args[0].past_meals
    assert not [name for name in model.await_args.args[0].past_meals if name.startswith("Leftovers")]
    # Their words are not kept: not in the plan, not in the copy for finding mistakes.
    rows = (await db_session.execute(select(MachineGeneration.request_json, MachineGeneration.output_json))).all()
    plan = await db_session.get(MealPlan, plan_id, populate_existing=True)
    assert plan is not None and rows and "zvlášť" not in f"{rows}{plan.response_json}{plan.request_json}"
    # "Spicy" was a wish of the plan, and this went before it.
    assert (resp.json()["days"][2]["meals"][1]["as_generated"], asked_spicy) == (False, ["spicy"])
    # The next plan does not bring the soup back.
    assert test_user.household_id is not None
    household = Kitchen.of(test_user).household_id
    assert {"Volská oka", "Soup"} <= {*await recent_dishes(db_session, household)}
    # Unless it is in the cookbook, and never so many that last week's dishes fall out.
    entry = (await db_session.execute(select(MealEntry).where(col(MealEntry.name) == "Volská oka"))).scalar_one()
    meal = PlannedMeal.model_validate_json(entry.meal_json)
    meal.tried = [TriedDish(name=name) for name in ("Pasta", *(f"try {n}" for n in range(12)))]
    entry.meal_json = meal.model_dump_json()
    pasta = (await db_session.execute(select(MealEntry).where(col(MealEntry.name) == "Pasta"))).scalar_one()
    pasta.is_favorite = True
    db_session.add_all([entry, pasta, *(
        MealEntry(household_id=household, meal_plan_id=plan_id, day_index=9, meal_index=n, name=f"last week {n}",
                  meal_type="lunch", meal_json="{}", consumed_snapshot_json="[]") for n in range(1, 20)
    )])
    await db_session.commit()
    recent = await recent_dishes(db_session, household)
    assert [name for name in recent if name.startswith("try")] == [f"try {n}" for n in range(5)]
    assert len([name for name in recent if name.startswith("last week")]) == 15 and "Pasta" not in recent

    for bad in ("x" * 301, ["soup"]):
        body = {"meal_type": "lunch", "content_version": "v", "instead_of": 0, "wish": bad}
        assert (await client.post(f"/api/plan/{plan_id}/days/0/meals/proposal", json=body)).status_code == 422


@pytest.mark.parametrize(("wish", "home"), [(None, True), ("lívance", False)])
async def test_a_meal_from_home_stays_one_unless_they_say_what_they_want(
    wish: str | None, home: bool,
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    plan = await db_session.get(MealPlan, plan_id)
    assert plan is not None
    stored = MealPlanResponse.model_validate_json(plan.response_json)
    stored.days[0].meals[1].from_home = True
    plan.response_json = stored.model_dump_json()
    await db_session.commit()
    resp, model = await _add(client, plan_id, 0, instead_of=1, wish=wish)
    assert resp.status_code == 200 and model.await_args is not None
    assert model.await_args.args[0].stock_only is home
    assert resp.json()["days"][0]["meals"][1]["home_asked"] is home


async def test_nothing_changes_before_the_yes_and_a_no_brings_another_one(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """The owner: „ne, že to rovnou prostě vyplácneš" """
    plan_id, _ = await _plan(db_session, test_user)
    before, listed = await _days(client, plan_id), (await client.get("/api/shopping")).json()

    def model(name: str, food: str) -> AsyncMock:
        return AsyncMock(return_value=SingleDayResponse(meals=[_meal(name, MealType.HOT_DINNER, food)]))

    offer, told = None, []
    for name, wish in (("Fried eggs", "eggs"), ("Omelette", None), ("Eggs with ham", "with ham"), ("Eggs with chives", "no ham")):
        offer, asked = await _offer(
            client, plan_id, 1, MealType.HOT_DINNER, model(name, "eggs"), instead_of=1, wish=wish, no=offer,
        )
        assert offer.status_code == 200, offer.text
        assert offer.json()["meal"]["name"] == name
        assert asked.await_args is not None
        told = asked.await_args.kwargs["turned_down"]
        assert "Chicken" not in asked.await_args.args[0].past_meals
    assert offer is not None and told == [
        TurnedDown(dish="Chicken", said="eggs"), TurnedDown(dish="Fried eggs"),
        TurnedDown(dish="Omelette", said="with ham"), TurnedDown(dish="Eggs with ham", said="no ham"),
    ]
    assert await _days(client, plan_id) == before and (await client.get("/api/shopping")).json() == listed
    # A dish nobody took is none of what people had made.
    assert (await db_session.execute(select(MachineGeneration.id))).all() == []

    done = await _yes(client, plan_id, 1, offer)
    assert done.status_code == 200, done.text
    assert await _days(client, plan_id) == [["Goulash", "Pasta"], ["Curry", "Eggs with chives"], ["Zbytky: Eggs with chives", "Soup"]]
    made = done.json()["days"][1]["meals"][1]
    assert [d["name"] for d in made["tried"]] == ["Chicken", "Fried eggs", "Omelette", "Eggs with ham"]
    assert (await db_session.execute(select(MachineGeneration.request_json))).scalars().all() == ['{"meal_type":"hot_dinner","replaces":true}']
    # Twice yes is once.
    assert (await _yes(client, plan_id, 1, offer)).status_code == 409


async def test_a_long_search_goes_on_with_the_first_words_and_the_latest(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    offer, model = None, AsyncMock()
    for n in range(12):
        offer, model = await _offer(client, plan_id, 1, MealType.HOT_DINNER, instead_of=1, wish=f"no {n}", no=offer)
        assert offer.status_code == 200, offer.text
    assert model.await_args is not None
    assert [turn.said for turn in model.await_args.kwargs["turned_down"]] == ["no 0", *(f"no {n}" for n in range(5, 12))]


async def test_a_no_to_a_meal_added_says_what_was_wrong_with_it(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    first, model = await _offer(client, plan_id, 0, wish="soup")
    # Nothing was turned down yet that these words could be about.
    assert model.await_args is not None and model.await_args.kwargs["turned_down"] == []
    _, model = await _offer(client, plan_id, 0, wish="too heavy", no=first)
    assert model.await_args is not None and model.await_args.kwargs["turned_down"] == [TurnedDown(dish="Risotto", said="too heavy")]
    assert [d.name for d in model.await_args.kwargs["replaced_meals"]] == ["Risotto"]


async def test_only_an_offer_of_ours_for_that_meal_is_taken(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    before = await _days(client, plan_id)
    offer, _ = await _offer(client, plan_id, 1, instead_of=0)
    ours, version = offer.json()["proposal"], (await client.get(f"/api/plan/{plan_id}")).json()["content_version"]
    told = jwt.decode(ours, settings.secret_key, algorithms=["HS256"], audience="meal-proposal")

    def signed(key: str = settings.secret_key, **claims: object) -> str:
        return jwt.encode({k: v for k, v in {**told, **claims}.items() if v is not None}, key, algorithm="HS256")

    session = create_access_token(test_user.id or 0, 1)
    for bad in ("x", ours[:-3], session, signed("another key " * 4), signed(aud="x"), signed(aud=None), signed(exp=1), signed(exp=None), signed(offer={})):
        for body, path in (({"proposal": bad}, ""), ({"meal_type": "lunch", "content_version": version, "instead_of": 0, "rejected": bad}, "/proposal")):
            assert (await client.post(f"/api/plan/{plan_id}/days/1/meals{path}", json=body)).status_code == 409, (bad[:9], path)
    # Another day's, another meal's, or for a day and not a meal.
    assert (await _offer(client, plan_id, 1, no=offer))[0].status_code == 409
    assert (await _yes(client, plan_id, 0, offer)).status_code == 409
    assert (await _offer(client, plan_id, 1, instead_of=1, no=offer))[0].status_code == 409
    # Nor does it pass for a session (deps.get_current_user reads one like this).
    with pytest.raises(jwt.InvalidAudienceError):
        jwt.decode(ours, settings.secret_key, algorithms=["HS256"])
    assert await _days(client, plan_id) == before


async def test_a_full_day_can_still_have_another_one(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    with patch("app.api.plan.MAX_MEALS_A_DAY", 2):
        assert (await _add(client, plan_id, 0))[0].status_code == 409
        assert (await _add(client, plan_id, 0, instead_of=1))[0].status_code == 200
    assert (await _days(client, plan_id))[0] == ["Goulash", "Risotto"]


def test_only_the_last_tries_are_remembered() -> None:
    meal = _meal("0", MealType.LUNCH)
    for n in range(1, 23):
        meal = _meal(str(n), MealType.LUNCH).model_copy(update={"tried": turned_down(meal, None)})
    assert [d.name for d in meal.tried] == [str(n) for n in range(2, 22)]


@pytest.mark.parametrize("foods, first", [
    ({"vývar": 500, "vepřová plec": 300, "houskový knedlík": 200}, "vepřová plec"),
    ({"brambory": 600, "mrkev": 200, "vejce": 220}, "vejce"),
    ({"těstoviny": 250, "šunka": 120}, "šunka"),
    ({"špagety": 200, "rajčatová passata": 400}, "špagety"),
    ({"mléko": 800, "ovesné vločky": 120, "banány": 200}, "ovesné vločky"),
    ({"olivový olej": 30}, None),
    # Kimchi has its figures from the American table, and is a vegetable by them too.
    ({"rýže": 150, "kimchi": 200}, "rýže"),
    # Grated over the plate, and with more protein than what is under it.
    ({"špagety": 200, "parmezán": 60, "vejce": 120, "slanina": 100}, "slanina"),
])
def test_what_a_dish_is_built_on_comes_first(foods: dict[str, float], first: str | None) -> None:
    meal = _meal("Jídlo", MealType.LUNCH).model_copy(update={
        "ingredients": [*(IngredientAmount(name=n, quantity_grams=g) for n, g in foods.items()),
                        IngredientAmount(name="kmín", quantity_grams=1, is_spice=True)],
    })
    [dish] = turned_down(meal, "Czech")
    assert next(iter(dish.foods), None) == first and "kmín" not in dish.foods
