"""GET and POST /api/plan/{plan_id}/meals/{entry_id}/later: a meal nobody cooks on its day."""

from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.api.plan import _entry_ids
from app.core.meal_types import MealType
from app.models.db_models import MealEntry, MealPlan, RuleCount, StockItem, User
from app.models.plan_models import (
    IngredientAmount,
    LeftoverRef,
    MealPlanRequest,
    MealPlanResponse,
    PlannedMeal,
    SingleDayResponse,
)
from app.services.kitchen import HouseholdId
from app.services.leftovers import validate_leftover_graph
from app.services.plan_service import persist_meal_entries

TODAY = datetime.now(UTC).date()


def _meal(name: str, kind: MealType, food: str | None = "rice", of: tuple[int, int] | None = None) -> PlannedMeal:
    return PlannedMeal(
        name=name, meal_type=kind, steps=["Cook it"],
        ingredients=[] if food is None or of else [IngredientAmount(name=food, quantity_grams=300)],
        leftover_of=LeftoverRef(day_index=of[0], meal_index=of[1]) if of else None,
    )


async def _running(
    session: AsyncSession, user: User, start: date | None = TODAY - timedelta(days=1),
) -> tuple[int, dict[str, int]]:
    """Three days of lunch and dinner. Day 3's lunch is what is left of day 2's dinner."""
    assert user.household_id is not None
    main, dinner = MealType.MAIN_COURSE, MealType.HOT_DINNER
    plan_obj = MealPlanResponse(plan_id=None, shopping_list=[], days=[
        SingleDayResponse(meals=[_meal("Goulash", main), _meal("Pasta", dinner)]),
        SingleDayResponse(meals=[_meal("Curry", main), _meal("Chicken", dinner, "chicken breast")]),
        SingleDayResponse(meals=[_meal("Leftovers: Chicken", main, of=(1, 1)), _meal("Soup", dinner)]),
    ])
    plan = MealPlan(
        household_id=user.household_id, created_by_user_id=user.id, days=3, meals_per_day=2, people_count=2,
        start_date=start, request_json="{}", response_json=plan_obj.model_dump_json(), confirmed_at=datetime.now(UTC),
    )
    session.add(plan)
    await session.flush()
    assert plan.id is not None
    entries = persist_meal_entries(session, HouseholdId(user.household_id), plan.id, plan_obj)
    await session.commit()
    return plan.id, {e.name: e.id for e in entries if e.id is not None}


async def _days(client: AsyncClient, plan_id: int) -> list[list[str]]:
    plan = MealPlanResponse.model_validate((await client.get(f"/api/plan/{plan_id}")).json())
    assert validate_leftover_graph(plan) == []
    return [[m.name for m in d.meals] for d in plan.days]


async def test_tonights_dinner_waits_a_day(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _running(db_session, test_user)
    await client.post(f"/api/plan/{plan_id}/meals/{ids['Pasta']}/cook", headers=auth_headers)
    url = f"/api/plan/{plan_id}/meals/{ids['Chicken']}/later"

    preview = (await client.get(url, headers=auth_headers)).json()
    assert [(m["name"], m["is_leftover"], m["from_day"], m["to_day"]) for m in preview["moves"]] == [
        ("Chicken", False, 2, 3), ("Leftovers: Chicken", True, 3, 4), ("Soup", False, 3, 4),
    ]
    assert await _days(client, plan_id) == [["Goulash", "Pasta"], ["Curry", "Chicken"], ["Leftovers: Chicken", "Soup"]]

    seen = {"content_version": preview["content_version"]}
    moved = await client.post(url, headers=auth_headers, json=seen)
    assert moved.status_code == 200
    after = [["Goulash", "Pasta"], ["Curry"], ["Chicken"], ["Leftovers: Chicken", "Soup"]]
    assert [[m["name"] for m in d["meals"]] for d in moved.json()["days"]] == after
    assert moved.json()["confirmed"] is True and moved.json()["content_version"] != seen["content_version"]
    assert await _days(client, plan_id) == after

    # The same rows in new places: what was cooked still is.
    rows = {e["id"]: e for e in (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()}
    assert {n: (rows[i]["day_index"], rows[i]["meal_index"]) for n, i in ids.items()} == {
        "Goulash": (1, 1), "Pasta": (1, 2), "Curry": (2, 1), "Chicken": (3, 1), "Leftovers: Chicken": (4, 1), "Soup": (4, 2),
    }
    assert [i for i, e in rows.items() if e["cooked_at"]] == [ids["Pasta"]]
    leftover = (await db_session.execute(
        select(MealEntry).where(col(MealEntry.id) == ids["Leftovers: Chicken"]).execution_options(populate_existing=True)
    )).scalar_one()
    assert (leftover.leftover_of_day_index, leftover.leftover_of_meal_index) == (3, 1)
    assert PlannedMeal.model_validate_json(leftover.meal_json).leftover_of == LeftoverRef(
        day_index=2, meal_index=0, storage="fridge",
    )

    # The calendar shows the day the plan got.
    last = (TODAY + timedelta(days=2)).isoformat()
    [cell] = (await client.get(f"/api/plan/calendar?from={last}&to={last}", headers=auth_headers)).json()["plans"]
    assert [m["name"] for d in cell["days"] if d["date"] == last for m in d["meals"]] == ["Leftovers: Chicken", "Soup"]

    # A second tap on the old screen changes nothing.
    again = await client.post(url, headers=auth_headers, json=seen)
    assert again.status_code == 409
    assert await _days(client, plan_id) == after


async def test_only_what_was_shown_is_moved(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """A meal cooked between the preview and the tap stays, so the others would go elsewhere."""
    plan_id, ids = await _running(db_session, test_user)
    url = f"/api/plan/{plan_id}/meals/{ids['Pasta']}/later"
    seen = {"content_version": (await client.get(url, headers=auth_headers)).json()["content_version"]}
    await client.post(f"/api/plan/{plan_id}/meals/{ids['Chicken']}/cook", headers=auth_headers)
    before = await _days(client, plan_id)
    assert (await client.post(url, headers=auth_headers, json=seen)).status_code == 409
    assert await _days(client, plan_id) == before
    # Only a meal that did move is counted (the admin's "How it works").
    moved = select(col(RuleCount.count)).where(col(RuleCount.rule) == "meals_moved")
    assert (await db_session.execute(moved)).scalar_one_or_none() is None
    seen = {"content_version": (await client.get(url, headers=auth_headers)).json()["content_version"]}
    resp = await client.post(url, headers=auth_headers, json=seen)
    assert (resp.status_code, resp.json()["plan_id"]) == (200, plan_id)
    assert (await db_session.execute(moved)).scalar_one() == 1


async def test_the_calendar_shows_the_end_of_a_plan_longer_than_a_week(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _running(db_session, test_user, start=TODAY)
    for _ in range(7):
        url = f"/api/plan/{plan_id}/meals/{ids['Soup']}/later"
        seen = {"content_version": (await client.get(url, headers=auth_headers)).json()["content_version"]}
        assert (await client.post(url, headers=auth_headers, json=seen)).status_code == 200
    days = await _days(client, plan_id)
    assert (len(days), days[-1]) == (10, ["Soup"])
    for ahead, shown in ((9, 1), (10, 0)):
        day = (TODAY + timedelta(days=ahead)).isoformat()
        cells = (await client.get(f"/api/plan/calendar?from={day}&to={day}", headers=auth_headers)).json()["plans"]
        assert len(cells) == shown


async def test_an_edit_follows_a_meal_that_was_moved(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """The editor was open on the meal when a partner moved it: what is saved
    lands on that meal, not on the one in its old place."""
    plan_id, ids = await _running(db_session, test_user, start=TODAY)
    shown = (await client.get(f"/api/plan/{plan_id}")).json()
    assert shown["entry_ids"] == [
        [ids["Goulash"], ids["Pasta"]], [ids["Curry"], ids["Chicken"]], [ids["Leftovers: Chicken"], ids["Soup"]],
    ]
    url = f"/api/plan/{plan_id}/meals/{ids['Goulash']}/later"
    seen = {"content_version": (await client.get(url, headers=auth_headers)).json()["content_version"]}
    moved = (await client.post(url, headers=auth_headers, json=seen)).json()
    assert moved["entry_ids"][1] == [ids["Goulash"], ids["Chicken"]]
    # Its old place is another meal's now (here: the dinner's, which moved up).
    goulash = shown["days"][0]["meals"][0]
    body = {"name": "Hot goulash", "ingredients": goulash["ingredients"], "steps": goulash["steps"], "seen": goulash}
    old_place = f"/api/plan/{plan_id}/days/0/meals/0"
    assert (await client.patch(old_place, headers=auth_headers, json=body)).status_code == 409
    body |= {"meal_entry_id": ids["Goulash"]}
    assert (await client.patch(old_place, headers=auth_headers, json=body)).status_code == 200
    assert (await _days(client, plan_id))[:2] == [["Pasta"], ["Hot goulash", "Chicken"]]


async def test_no_entry_stands_beside_another_meal(db_session: AsyncSession, test_user: User) -> None:
    """A partner's move saved between reading the plan and reading its entries."""
    plan_id, _ids = await _running(db_session, test_user)
    plan = await db_session.get(MealPlan, plan_id)
    assert plan is not None
    days = MealPlanResponse.model_validate_json(plan.response_json).days
    db_session.expunge(plan)
    assert None not in sum(await _entry_ids(db_session, plan, days), [])
    plan.response_json += " "  # what was read is not what is stored any more
    assert set(sum(await _entry_ids(db_session, plan, days), [])) == {None}


async def test_an_open_edit_of_another_meal_is_not_disturbed(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """A move writes on every meal of the plan, which changed none of their recipes."""
    plan_id, ids = await _running(db_session, test_user, start=TODAY)
    plan = (await client.get(f"/api/plan/{plan_id}")).json()
    url = f"/api/plan/{plan_id}/meals/{ids['Soup']}/later"
    seen = {"content_version": (await client.get(url, headers=auth_headers)).json()["content_version"]}
    assert (await client.post(url, headers=auth_headers, json=seen)).status_code == 200
    goulash = plan["days"][0]["meals"][0]
    body = {"name": "Hot goulash", "ingredients": goulash["ingredients"], "steps": goulash["steps"], "seen": goulash}
    saved = await client.patch(f"/api/plan/{plan_id}/days/0/meals/0", headers=auth_headers, json=body)
    assert saved.status_code == 200


async def test_a_regenerated_plan_remembers_the_move(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _running(db_session, test_user, start=TODAY)
    url = f"/api/plan/{plan_id}/meals/{ids['Soup']}/later"
    seen = {"content_version": (await client.get(url, headers=auth_headers)).json()["content_version"]}
    assert (await client.post(url, headers=auth_headers, json=seen)).status_code == 200
    assert (await client.post(f"/api/plan/{plan_id}/unconfirm", headers=auth_headers)).status_code == 200
    plan = await db_session.get(MealPlan, plan_id)
    assert plan is not None
    plan.request_json = MealPlanRequest(meals_per_day=2, people_count=2).model_dump_json()
    await db_session.commit()
    with patch("app.api.plan.generate_partial_day", new_callable=AsyncMock) as partial:
        partial.return_value = SingleDayResponse(meals=[_meal("Risotto", MealType.HOT_DINNER)])
        frozen = [{"day_index": d, "meal_index": m} for d, m in ((0, 0), (0, 1), (1, 0), (1, 1), (2, 0))]
        made = await client.post(f"/api/plan/{plan_id}/regenerate", headers=auth_headers, json={"frozen_meals": frozen})
    assert made.status_code == 200, made.text
    last = made.json()["days"][-1]
    assert (last["added"], last["meals"][0]["name"], last["meals"][0]["day_slot"]) == (True, "Risotto", "5 dinner 1")


async def test_moving_twice_keeps_dinners_after_lunches(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """Both main courses are only "main_course": alone on its day a dinner must not turn into a lunch."""
    assert test_user.household_id is not None
    plan_obj = MealPlanResponse(plan_id=None, shopping_list=[], days=[
        SingleDayResponse(meals=[_meal(f"Lunch {d}", MealType.MAIN_COURSE), _meal(f"Dinner {d}", MealType.MAIN_COURSE)])
        for d in (1, 2, 3)
    ])
    plan = MealPlan(
        household_id=test_user.household_id, created_by_user_id=test_user.id, days=3, meals_per_day=2, people_count=2,
        start_date=TODAY, request_json="{}", response_json=plan_obj.model_dump_json(), confirmed_at=datetime.now(UTC),
    )
    db_session.add(plan)
    await db_session.flush()
    assert plan.id is not None
    entries = persist_meal_entries(db_session, HouseholdId(test_user.household_id), plan.id, plan_obj)
    await db_session.commit()
    ids = {e.name: e.id for e in entries}
    for name in ("Dinner 1", "Dinner 1", "Lunch 1"):
        url = f"/api/plan/{plan.id}/meals/{ids[name]}/later"
        seen = {"content_version": (await client.get(url, headers=auth_headers)).json()["content_version"]}
        assert (await client.post(url, headers=auth_headers, json=seen)).status_code == 200
    assert await _days(client, plan.id) == [
        [], ["Lunch 1"], ["Lunch 2", "Dinner 1"], ["Lunch 3", "Dinner 2"], ["Dinner 3"],
    ]


async def test_says_what_else_the_new_days_mean(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    """Food that is past its date already, and another plan on a day this one gets."""
    plan_id, ids = await _running(db_session, test_user, start=TODAY - timedelta(days=2))
    assert test_user.household_id is not None
    db_session.add(StockItem(
        household_id=test_user.household_id, name="chicken breast", quantity_grams=500,
        expiration_date=TODAY - timedelta(days=1),
    ))
    await db_session.commit()
    url = f"/api/plan/{plan_id}/meals/{ids['Chicken']}/later"
    preview = (await client.get(url, headers=auth_headers)).json()
    assert (preview["past_date"], preview["expired"], preview["taken_day"]) == ([], ["chicken breast"], None)
    await _running(db_session, test_user, start=TODAY + timedelta(days=1))
    assert (await client.get(url, headers=auth_headers)).json()["taken_day"] == 4


async def test_says_what_does_not_last_until_then(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _running(db_session, test_user)
    assert test_user.household_id is not None
    for name, good_for in (("chicken breast", 0), ("rice", 90)):
        db_session.add(StockItem(
            household_id=test_user.household_id, name=name, quantity_grams=500, expiration_date=TODAY + timedelta(days=good_for),
        ))
    await db_session.commit()
    url = f"/api/plan/{plan_id}/meals/{{}}/later"
    chicken = (await client.get(url.format(ids["Chicken"]), headers=auth_headers)).json()
    assert chicken["past_date"] == ["chicken breast"]
    assert (await client.get(url.format(ids["Curry"]), headers=auth_headers)).json()["past_date"] == []


async def test_yesterdays_meal_waits_for_today(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _running(db_session, test_user, start=TODAY - timedelta(days=2))
    moves = (await client.get(f"/api/plan/{plan_id}/meals/{ids['Goulash']}/later", headers=auth_headers)).json()["moves"]
    # Two days on, past the leftovers that stay with their dinner.
    assert (moves[0]["name"], moves[0]["to_day"]) == ("Goulash", 4)
    undated, ids = await _running(db_session, test_user, start=None)
    moves = (await client.get(f"/api/plan/{undated}/meals/{ids['Goulash']}/later", headers=auth_headers)).json()["moves"]
    assert (moves[0]["name"], moves[0]["to_day"]) == ("Goulash", 2)


async def test_what_is_refused(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _running(db_session, test_user)
    url = f"/api/plan/{plan_id}/meals/{{}}/later"
    assert (await client.get(url.format(ids["Leftovers: Chicken"]), headers=auth_headers)).status_code == 409
    await client.post(f"/api/plan/{plan_id}/meals/{ids['Pasta']}/cook", headers=auth_headers)
    assert (await client.get(url.format(ids["Pasta"]), headers=auth_headers)).status_code == 409
    other, _ = await _running(db_session, test_user)
    assert (await client.get(f"/api/plan/{other}/meals/{ids['Chicken']}/later", headers=auth_headers)).status_code == 404
    await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
    version = (await client.get(f"/api/plan/{plan_id}")).json()["content_version"]
    done = await client.post(url.format(ids["Chicken"]), headers=auth_headers, json={"content_version": version})
    assert done.status_code == 409
    assert (await _days(client, plan_id))[1] == ["Curry", "Chicken"]
