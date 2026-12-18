"""Saved shopping ticks (B3): GET/PUT /api/plan/{id}/shopping-ticks.

Ticks live on the plan row, keyed by app.utils.shopping_item_key, so they
survive a reload and show on every device of every household member. Another
household's plan and a partner's draft are 404s here (the shared matrix in
test_household_kitchen covers the first for every route; the lock placement is
pinned in test_kitchen_lock).
"""
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.meal_types import MealType
from app.models.db_models import MealPlan, User
from app.models.plan_models import (
    IngredientAmount,
    MealPlanResponse,
    PlannedMeal,
    ShoppingListItem,
    SingleDayResponse,
)
from tests.test_household_kitchen import _user

_LIST = ["Eggs", "milk", "Leeks"]


async def _plan(
    session: AsyncSession,
    creator: User,
    *,
    confirmed: bool = True,
    ticked: list[str] | None = None,
) -> int:
    assert creator.id is not None and creator.household_id is not None
    plan = MealPlan(
        household_id=creator.household_id,
        created_by_user_id=creator.id,
        days=1,
        meals_per_day=1,
        people_count=1,
        request_json="{}",
        response_json=MealPlanResponse(
            plan_id=None,
            days=[],
            shopping_list=[ShoppingListItem(name=n, quantity_grams=100) for n in _LIST],
        ).model_dump_json(),
        confirmed_at=datetime.now(UTC) if confirmed else None,
        shopping_ticked=ticked or [],
    )
    session.add(plan)
    await session.flush()
    assert plan.id is not None
    return plan.id


async def _stored(session: AsyncSession, plan_id: int) -> list[str]:
    plan = await session.get(MealPlan, plan_id)
    assert plan is not None
    await session.refresh(plan)
    return plan.shopping_ticked


async def _tick(client: AsyncClient, plan_id: int, name: str, ticked: bool = True) -> list[str]:
    resp = await client.put(
        f"/api/plan/{plan_id}/shopping-ticks", json={"name": name, "ticked": ticked}
    )
    assert resp.status_code == 200, resp.text
    ticks: list[str] = resp.json()["ticked"]
    return ticks


class TestTicking:
    async def test_a_tick_is_saved_and_read_back(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        plan_id = await _plan(db_session, test_user)
        assert (await client.get(f"/api/plan/{plan_id}/shopping-ticks")).json() == {"ticked": []}

        assert await _tick(client, plan_id, "Eggs") == ["Eggs"]
        assert await _tick(client, plan_id, "Leeks") == ["Eggs", "Leeks"]

        # In list order, named as the list names them, from a fresh read.
        assert (await client.get(f"/api/plan/{plan_id}/shopping-ticks")).json() == {
            "ticked": ["Eggs", "Leeks"]
        }
        assert await _stored(db_session, plan_id) == ["eggs", "leeks"]

        assert await _tick(client, plan_id, "Eggs", ticked=False) == ["Leeks"]
        assert await _stored(db_session, plan_id) == ["leeks"]

    async def test_the_state_wanted_not_a_toggle(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # A retried request, or two people ticking one line, must not flip it.
        plan_id = await _plan(db_session, test_user)
        assert await _tick(client, plan_id, "milk") == ["milk"]
        assert await _tick(client, plan_id, "milk") == ["milk"]
        assert await _stored(db_session, plan_id) == ["milk"]
        assert await _tick(client, plan_id, "milk", ticked=False) == []
        assert await _tick(client, plan_id, "milk", ticked=False) == []
        assert await _stored(db_session, plan_id) == []

    async def test_a_line_is_one_line_whatever_its_casing(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The key is the list's own aggregation key, so "EGGS" is the Eggs line.
        plan_id = await _plan(db_session, test_user)
        assert await _tick(client, plan_id, "EGGS") == ["Eggs"]
        assert await _tick(client, plan_id, "eggs") == ["Eggs"]
        assert await _stored(db_session, plan_id) == ["eggs"]


class TestRefused:
    async def test_a_name_the_list_lacks_is_refused_and_nothing_is_written(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        plan_id = await _plan(db_session, test_user, ticked=["eggs"])
        for body in (
            {"name": "caviar", "ticked": True},
            {"name": "", "ticked": True},
            {"name": "x" * 101, "ticked": True},
            {"name": "Eggs"},
            {"name": "Eggs", "ticked": "maybe"},
        ):
            resp = await client.put(f"/api/plan/{plan_id}/shopping-ticks", json=body)
            assert resp.status_code == 422, (body, resp.text)
        assert await _stored(db_session, plan_id) == ["eggs"]

    async def test_a_plan_with_no_list_accepts_no_tick(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # A Cook Now plan stores an empty list.
        plan_id = await _plan(db_session, test_user)
        plan = await db_session.get(MealPlan, plan_id)
        assert plan is not None
        plan.response_json = MealPlanResponse(
            plan_id=None, days=[], shopping_list=[]
        ).model_dump_json()
        await db_session.flush()
        resp = await client.put(
            f"/api/plan/{plan_id}/shopping-ticks", json={"name": "Eggs", "ticked": True}
        )
        assert resp.status_code == 422
        assert resp.json()["detail"] == "This item is no longer on the plan's shopping list. Reload the page."
        resp = await client.put(
            f"/api/plan/{plan_id}/shopping-ticks",
            json={"name": "Eggs", "ticked": True},
            headers={"Accept-Language": "cs"},
        )
        assert resp.json()["detail"].startswith("Tato položka už v nákupním seznamu")
        assert (await client.get(f"/api/plan/{plan_id}/shopping-ticks")).json() == {"ticked": []}

    async def test_a_missing_plan_is_404(self, client: AsyncClient) -> None:
        assert (await client.get("/api/plan/999999/shopping-ticks")).status_code == 404
        resp = await client.put(
            "/api/plan/999999/shopping-ticks", json={"name": "Eggs", "ticked": True}
        )
        assert resp.status_code == 404


class TestWhoSeesThem:
    async def test_a_household_shares_a_confirmed_plans_ticks(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        partner = _user("partner@example.com", household_id=test_user.household_id)
        db_session.add(partner)
        await db_session.flush()
        # The partner made the plan and ticked milk on their phone.
        plan_id = await _plan(db_session, partner, ticked=["milk"])

        assert (await client.get(f"/api/plan/{plan_id}/shopping-ticks")).json() == {
            "ticked": ["milk"]
        }
        # And a tick from this member lands in the one basket they share.
        assert await _tick(client, plan_id, "Eggs") == ["Eggs", "milk"]
        assert await _stored(db_session, plan_id) == ["milk", "eggs"]

    async def test_a_partners_draft_is_404_and_untouched(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        partner = _user("partner@example.com", household_id=test_user.household_id)
        db_session.add(partner)
        await db_session.flush()
        theirs = await _plan(db_session, partner, confirmed=False, ticked=["milk"])
        mine = await _plan(db_session, test_user, confirmed=False)

        assert (await client.get(f"/api/plan/{theirs}/shopping-ticks")).status_code == 404
        resp = await client.put(
            f"/api/plan/{theirs}/shopping-ticks", json={"name": "Eggs", "ticked": True}
        )
        assert resp.status_code == 404
        assert await _stored(db_session, theirs) == ["milk"]

        # Your own draft is yours to tick.
        assert await _tick(client, mine, "Eggs") == ["Eggs"]

    async def test_another_households_plan_is_404_and_untouched(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        stranger = _user("stranger@example.com")
        db_session.add(stranger)
        await db_session.flush()
        plan_id = await _plan(db_session, stranger, ticked=["milk"])

        assert (await client.get(f"/api/plan/{plan_id}/shopping-ticks")).status_code == 404
        resp = await client.put(
            f"/api/plan/{plan_id}/shopping-ticks", json={"name": "milk", "ticked": False}
        )
        assert resp.status_code == 404
        assert await _stored(db_session, plan_id) == ["milk"]


def _day(*names: str) -> SingleDayResponse:
    return SingleDayResponse(
        meals=[
            PlannedMeal(
                name="Lunch",
                meal_type=MealType.LIGHT_LUNCH,
                ingredients=[IngredientAmount(name=n, quantity_grams=200) for n in names],
                steps=["Cook"],
            )
        ]
    )


class TestALineThatGoesTakesItsTick:
    async def test_a_stale_key_is_neither_shown_nor_kept(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Stored before the list lost the line: never shown, and the next write
        # drops it.
        plan_id = await _plan(db_session, test_user, ticked=["caviar", "milk"])
        assert (await client.get(f"/api/plan/{plan_id}/shopping-ticks")).json() == {
            "ticked": ["milk"]
        }
        assert await _tick(client, plan_id, "Eggs") == ["Eggs", "milk"]
        assert await _stored(db_session, plan_id) == ["milk", "eggs"]

    @patch("app.api.plan.generate_partial_day", new_callable=AsyncMock)
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_regenerate_drops_the_ticks_of_lines_it_removed(
        self,
        mock_gen: AsyncMock,
        mock_partial: AsyncMock,
        client: AsyncClient,
        db_session: AsyncSession,
    ) -> None:
        mock_gen.return_value = _day("rice", "chicken breast")
        plan_id = (
            await client.post("/api/plan?days=1", json={"meals_per_day": 1, "people_count": 2})
        ).json()["plan_id"]
        await _tick(client, plan_id, "rice")
        await _tick(client, plan_id, "chicken breast")

        mock_partial.return_value = _day("rice", "lentils")
        regen = await client.post(f"/api/plan/{plan_id}/regenerate", json={"frozen_meals": []})
        assert regen.status_code == 200, regen.text

        # rice is still on the list, so still ticked; chicken is gone.
        assert (await client.get(f"/api/plan/{plan_id}/shopping-ticks")).json() == {
            "ticked": ["rice"]
        }
        assert await _stored(db_session, plan_id) == ["rice"]

        # Dropped, not hidden: a list that brings it back shows it unticked.
        mock_partial.return_value = _day("rice", "chicken breast")
        regen = await client.post(f"/api/plan/{plan_id}/regenerate", json={"frozen_meals": []})
        assert regen.status_code == 200, regen.text
        assert (await client.get(f"/api/plan/{plan_id}/shopping-ticks")).json() == {
            "ticked": ["rice"]
        }

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_a_new_plan_starts_with_nothing_ticked(
        self, mock_gen: AsyncMock, client: AsyncClient
    ) -> None:
        mock_gen.return_value = _day("rice")
        first = (
            await client.post("/api/plan?days=1", json={"meals_per_day": 1, "people_count": 2})
        ).json()["plan_id"]
        await _tick(client, first, "rice")
        assert (await client.post(f"/api/plan/{first}/confirm")).status_code == 200

        copy = await client.post(f"/api/plan/{first}/repeat", json={"start_date": None})
        assert copy.status_code == 200, copy.text
        copy_id = copy.json()["plan_id"]
        assert (await client.get(f"/api/plan/{copy_id}/shopping-ticks")).json() == {"ticked": []}
