"""What is left of a cooked meal: GET /api/plan/rests and PUT /api/plan/rests/{meal_entry_id}."""

from datetime import UTC, date, datetime, timedelta
from unittest.mock import patch

import pytest
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.meal_types import MealType
from app.models.db_models import MealEntry, MealPlan, User
from app.models.plan_models import (
    IngredientAmount,
    LeftoverRef,
    MealPlanResponse,
    PlannedMeal,
    SingleDayResponse,
)
from app.services import rests
from app.services.kitchen import HouseholdId
from app.services.plan_service import persist_meal_entries

NOW = datetime.now(UTC)
TODAY = NOW.date()  # what users_today falls back to; a date far from the server's is not believed


def _in(days: int) -> str:
    return (TODAY + timedelta(days=days)).isoformat()


def _meal(name: str, *foods: str, of: LeftoverRef | None = None) -> PlannedMeal:
    return PlannedMeal(
        name=name, meal_type=MealType.HOT_DINNER, steps=["Cook it"], leftover_of=of,
        ingredients=[IngredientAmount(name=food, quantity_grams=300) for food in foods],
    )


async def _plan(
    session: AsyncSession, user: User, *meals: PlannedMeal, start: date | None = TODAY, cooked: datetime | None = NOW,
    kind: str = "planned",
) -> list[MealEntry]:
    """A confirmed plan with one meal a day from ``start``."""
    assert user.household_id is not None
    plan = MealPlan(
        household_id=user.household_id, created_by_user_id=user.id, days=len(meals), meals_per_day=1, people_count=2,
        start_date=start, request_json="{}", response_json="{}", confirmed_at=NOW, kind=kind,
    )
    session.add(plan)
    await session.flush()
    assert plan.id is not None
    entries = persist_meal_entries(
        session, HouseholdId(user.household_id), plan.id,
        MealPlanResponse(plan_id=plan.id, shopping_list=[], days=[SingleDayResponse(meals=[m]) for m in meals]),
        cooked_at=cooked,
    )
    await session.commit()
    return entries


async def _keep(client: AsyncClient, entry: MealEntry, portions: int, **more: bool) -> Response:
    return await client.put(f"/api/plan/rests/{entry.id}", json={"portions": portions, **more})


async def test_a_rest_is_listed_until_it_is_eaten(
    client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    [goulash] = await _plan(db_session, test_user, _meal("Goulash", "beef"))
    told = await _keep(client, goulash, 2)
    assert told.json() == [{
        "meal_entry_id": goulash.id, "name": "Goulash", "portions": 2,
        "until": _in(2),
    }]
    assert (await client.get("/api/plan/rests")).json() == told.json()

    assert (await _keep(client, goulash, 0)).json() == []


async def test_first_what_goes_first_and_the_freezer_last(
    client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    soup, risotto, stew = await _plan(
        db_session, test_user, _meal("Soup", "leek"), _meal("Risotto", "arborio rice"), _meal("Stew", "beef"),
        start=None,
    )
    await _keep(client, soup, 1, frozen=True)
    await _keep(client, stew, 1)
    told = (await _keep(client, risotto, 1)).json()
    assert [(rest["name"], rest["until"]) for rest in told] == [
        ("Risotto", _in(1)), ("Stew", _in(2)), ("Soup", None),
    ]


@pytest.mark.parametrize(("name", "days"), [
    ("rice", 1), ("rýže", 1), ("jasmínová rýže", 1), ("vařená rýže", 1), ("arborio rice", 1), ("rizoto", 1),
    ("ryža", 1), ("ryż", 1), ("rýžemi", 1), ("arborio", 1), ("basmati", 1), ("ry\u0301z\u030ce", 1), ("rice noodles", 2), ("rýžové nudle", 2), ("rýžový ocet", 2), ("rice vinegar", 2), ("ricotta", 2), ("beef", 2),
])
async def test_cooked_rice_keeps_a_day_less(
    test_user: User, db_session: AsyncSession, name: str, days: int,
) -> None:
    [entry] = await _plan(db_session, test_user, _meal("Dish", "onion", name))
    plan = await db_session.get(MealPlan, entry.meal_plan_id)
    assert plan is not None
    assert rests.eat_by(entry, plan, TODAY) == TODAY + timedelta(days=days)


@pytest.mark.parametrize(("start", "cooked", "kind", "until"), [
    pytest.param(-2, 0, "planned", 0, id="planned for Monday, marked as cooked on Wednesday"),
    pytest.param(2, -1, "planned", 1, id="Friday's dinner cooked on Tuesday"),
    pytest.param(-9, -1, "cook_now", 1, id="Cook Now has no day but the one it was cooked on"),
])
async def test_the_days_count_from_the_cooking(
    client: AsyncClient, test_user: User, db_session: AsyncSession, start: int, cooked: int, kind: str, until: int,
) -> None:
    [entry] = await _plan(
        db_session, test_user, _meal("Stew", "beef"),
        start=TODAY + timedelta(days=start), cooked=NOW + timedelta(days=cooked), kind=kind,
    )
    [rest] = (await _keep(client, entry, 1)).json()
    assert rest["until"] == _in(until)


async def test_rice_can_stand_only_in_the_title(test_user: User, db_session: AsyncSession) -> None:
    [entry] = await _plan(db_session, test_user, _meal("Kuře s rýží", "kuře"))
    plan = await db_session.get(MealPlan, entry.meal_plan_id)
    assert plan is not None
    assert rests.eat_by(entry, plan, TODAY) == TODAY + timedelta(days=1)


async def test_an_earlier_days_meal_can_be_cooked_only_today(
    client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    [entry] = await _plan(db_session, test_user, _meal("Stew", "beef"), start=TODAY - timedelta(days=3))
    assert (await _keep(client, entry, 2)).json()[0]["until"] == _in(-1)
    assert (await _keep(client, entry, 2, cooked_today=True)).json()[0]["until"] == _in(2)
    # Said once: another count keeps the day.
    assert (await _keep(client, entry, 1)).json()[0]["until"] == _in(2)


async def test_another_count_is_no_fresher_food(
    client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    [entry] = await _plan(db_session, test_user, _meal("Stew", "beef"), start=None)
    await _keep(client, entry, 3)
    with patch("app.api.plan.users_today", return_value=TODAY + timedelta(days=1)):
        [rest] = (await _keep(client, entry, 2)).json()
    assert (rest["portions"], rest["until"]) == (2, _in(2))


async def test_out_of_the_freezer_it_keeps_a_day(
    client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    [entry] = await _plan(
        db_session, test_user, _meal("Stew", "beef"), start=TODAY - timedelta(days=9), cooked=NOW - timedelta(days=9),
    )
    # First said only now, but it may well have gone in on the day.
    assert (await _keep(client, entry, 2, frozen=True)).json()[0]["until"] is None
    assert (await _keep(client, entry, 2)).json()[0]["until"] == _in(1)


async def test_what_was_kept_too_long_is_not_frozen(
    client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    [entry] = await _plan(db_session, test_user, _meal("Stew", "beef"), start=TODAY - timedelta(days=3))
    await _keep(client, entry, 2)
    assert (await _keep(client, entry, 2, frozen=True)).status_code == 409
    assert (await client.get("/api/plan/rests")).json()[0]["until"] == _in(-1)


async def test_only_a_cooked_meal_leaves_a_rest(
    client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    [raw] = await _plan(db_session, test_user, _meal("Stew", "beef"), cooked=None)
    assert (await _keep(client, raw, 1)).status_code == 409
    _, again = await _plan(
        db_session, test_user, _meal("Stew", "beef"), _meal("Leftovers", of=LeftoverRef(day_index=0, meal_index=0)),
    )
    refused = await _keep(client, again, 1)
    assert refused.status_code == 409
    assert "reheated" in refused.json()["detail"]
    assert (await _keep(client, raw, 21)).status_code == 422
    assert (await client.get("/api/plan/rests")).json() == []


async def test_a_meal_not_cooked_after_all_leaves_nothing(
    client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    [entry] = await _plan(db_session, test_user, _meal("Stew", "beef"))
    await _keep(client, entry, 1)
    assert (await client.post(f"/api/plan/{entry.meal_plan_id}/meals/{entry.id}/uncook")).status_code == 200
    assert (await client.get("/api/plan/rests")).json() == []


async def test_a_finished_plan_can_still_leave_a_rest(
    client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    [entry] = await _plan(db_session, test_user, _meal("Stew", "beef"))
    plan = await db_session.get(MealPlan, entry.meal_plan_id)
    assert plan is not None
    plan.finished_at = NOW
    await db_session.commit()
    assert (await _keep(client, entry, 1)).status_code == 200


async def test_a_meal_that_cannot_be_read_keeps_the_shorter_time(test_user: User, db_session: AsyncSession) -> None:
    [entry] = await _plan(db_session, test_user, _meal("Stew", "beef"))
    plan = await db_session.get(MealPlan, entry.meal_plan_id)
    assert plan is not None
    with patch.object(entry, "meal_json", "{}"):
        assert rests.eat_by(entry, plan, TODAY) == TODAY + timedelta(days=1)
