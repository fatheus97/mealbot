from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.email_normalize import normalize_email
from app.core.meal_types import MealType
from app.core.security import get_password_hash
from app.models.db_models import MealPlan, User
from app.models.plan_models import (
    IngredientAmount,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
)


def _fake_day(num_meals: int = 1) -> SingleDayResponse:
    """Create a fake day with the given number of meals."""
    meal_types: list[MealType] = [
        MealType.SAVORY_BREAKFAST,
        MealType.LIGHT_LUNCH,
        MealType.HOT_DINNER,
    ]
    meals = []
    for i in range(num_meals):
        meals.append(
            PlannedMeal(
                name=f"Test Meal {i + 1}",
                meal_type=meal_types[i % len(meal_types)],
                ingredients=[
                    IngredientAmount(name="chicken breast", quantity_grams=200),
                ],
                steps=["Cook it"],
            )
        )
    return SingleDayResponse(meals=meals)


async def _create_plan(
    client: AsyncClient,
    auth_headers: dict[str, str],
    meals_per_day: int = 3,
) -> dict[str, Any]:
    """Helper: generate a plan and return the response body."""
    with patch(
        "app.services.plan_service.generate_single_day",
        new_callable=AsyncMock,
        return_value=_fake_day(meals_per_day),
    ):
        resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": meals_per_day, "people_count": 2},
        )
        assert resp.status_code == 200
        payload: dict[str, Any] = resp.json()
        return payload


async def _create_and_confirm_plan(
    client: AsyncClient,
    auth_headers: dict[str, str],
    meals_per_day: int = 3,
) -> dict[str, Any]:
    """Helper: generate + confirm a plan."""
    body = await _create_plan(client, auth_headers, meals_per_day)
    plan_id = body["plan_id"]
    resp = await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
    assert resp.status_code == 200
    return body


async def _seed_fridge(client: AsyncClient, auth_headers: dict[str, str], items: list[StockItemDTO]) -> None:
    """Helper: set fridge contents."""
    resp = await client.put(
        "/api/fridge",
        headers=auth_headers,
        json=[i.model_dump() for i in items],
    )
    assert resp.status_code == 200


def _get_chicken_grams(fridge: list[dict[str, Any]]) -> float:
    """Extract chicken breast quantity from fridge list."""
    chicken = [i for i in fridge if i["name"].lower() == "chicken breast"]
    assert len(chicken) == 1
    grams: float = chicken[0]["quantity_grams"]
    return grams


class TestConfirmPlan:
    async def test_confirm_creates_entries_all_uncooked(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        body = await _create_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        # Before confirm: no entries
        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        assert entries_resp.json() == []

        # Confirm
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        # After confirm: all entries UNCOOKED
        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entries = entries_resp.json()
        assert len(entries) == 3
        assert all(e["cooked_at"] is None for e in entries)

    async def test_confirm_subtracts_fridge(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        # Seed fridge with 1000g chicken
        await _seed_fridge(client, auth_headers, [
            StockItemDTO(name="chicken breast", quantity_grams=1000, need_to_use=False),
        ])

        body = await _create_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        # 3 meals x 200g chicken = 600g subtracted -> 400g remaining
        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 400.0

    async def test_confirm_idempotent(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        await _seed_fridge(client, auth_headers, [
            StockItemDTO(name="chicken breast", quantity_grams=1000, need_to_use=False),
        ])

        body = await _create_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        # Confirm twice
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        # Fridge should only be subtracted once
        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 400.0

    async def test_own_draft_listed_with_status_draft(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        # Was test_unconfirmed_plan_not_in_list: drafts joined the list in B1.
        body = await _create_plan(client, auth_headers, meals_per_day=3)

        resp = await client.get("/api/plan", headers=auth_headers)
        [draft] = resp.json()
        assert draft["id"] == body["plan_id"]
        assert draft["status"] == "draft"
        # Meal entries are made on confirm, so a draft counts none yet.
        assert (draft["total_meals"], draft["cooked_meals"]) == (0, 0)

    async def test_confirm_turns_the_draft_into_a_plan(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)

        resp = await client.get("/api/plan", headers=auth_headers)
        assert [(p["id"], p["status"], p["total_meals"]) for p in resp.json()] == [
            (body["plan_id"], "planned", 3)
        ]


class TestListPlans:
    async def test_list_plans_empty(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        resp = await client.get("/api/plan", headers=auth_headers)
        assert resp.status_code == 200
        assert resp.json() == []

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_list_plans_returns_summary(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day(2)

        resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 2, "people_count": 3},
        )
        plan_id = resp.json()["plan_id"]

        # Must confirm before plan appears in list
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        resp = await client.get("/api/plan", headers=auth_headers)
        assert resp.status_code == 200
        plans = resp.json()
        assert len(plans) == 1

        plan = plans[0]
        assert plan["days"] == 1
        assert plan["meals_per_day"] == 2
        assert plan["people_count"] == 3
        assert plan["total_meals"] == 2
        # After confirm, all meals are UNCOOKED -> status "planned"
        assert plan["cooked_meals"] == 0
        assert plan["status"] == "planned"
        assert plan["finished_at"] is None

    async def _household_plan_ids(self, db_session: AsyncSession, household_id: int) -> set[int]:
        await db_session.commit()
        rows = await db_session.execute(
            select(MealPlan).where(col(MealPlan.household_id) == household_id)
        )
        return {p.id for p in rows.scalars().all() if p.id is not None}

    async def test_new_plan_deletes_prior_unconfirmed(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        hid = test_user.household_id
        assert hid is not None
        a = await _create_plan(client, auth_headers)  # unconfirmed
        b = await _create_plan(client, auth_headers)  # its creation clears A
        ids = await self._household_plan_ids(db_session, hid)
        assert a["plan_id"] not in ids
        assert b["plan_id"] in ids

    async def test_confirmed_plan_survives_new_plan(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        hid = test_user.household_id
        assert hid is not None
        a = await _create_and_confirm_plan(client, auth_headers, meals_per_day=1)
        b = await _create_plan(client, auth_headers)  # A is confirmed → kept
        ids = await self._household_plan_ids(db_session, hid)
        assert a["plan_id"] in ids
        assert b["plan_id"] in ids

    async def test_clear_unconfirmed_is_per_user(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        # Another user's unconfirmed plan must survive test_user creating a plan.
        # The other user is in a household of their own.
        other = User(
            email="other-clear@example.com",
            normalized_email=normalize_email("other-clear@example.com"),
            hashed_password=get_password_hash("x"),
        )
        db_session.add(other)
        await db_session.flush()
        assert other.id is not None
        assert other.household_id is not None
        other_plan = MealPlan(
            household_id=other.household_id, created_by_user_id=other.id,
            days=1, meals_per_day=1, people_count=1,
            request_json="{}", response_json="{}",  # unconfirmed
        )
        db_session.add(other_plan)
        await db_session.flush()

        await _create_plan(client, auth_headers)  # clears only test_user's plans
        await db_session.commit()
        assert await db_session.get(MealPlan, other_plan.id) is not None

    async def test_list_plans_limit_offset_paginate(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        for _ in range(3):
            await _create_and_confirm_plan(client, auth_headers, meals_per_day=1)

        # No params → all (backward-compatible; the frontend passes nothing).
        all_plans = (await client.get("/api/plan", headers=auth_headers)).json()
        assert len(all_plans) == 3

        first_page = (await client.get("/api/plan?limit=2", headers=auth_headers)).json()
        assert len(first_page) == 2
        second_page = (
            await client.get("/api/plan?limit=2&offset=2", headers=auth_headers)
        ).json()
        assert len(second_page) == 1

        # limit+offset partition the set cleanly — no overlap, covers all.
        paged_ids = {p["id"] for p in first_page} | {p["id"] for p in second_page}
        assert paged_ids == {p["id"] for p in all_plans}
        assert len(paged_ids) == 3


class TestPlanStatus:
    async def test_plan_status_planned_after_confirm(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """After confirm, all meals are uncooked -> status = 'planned'."""
        await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)

        resp = await client.get("/api/plan", headers=auth_headers)
        plans = resp.json()
        assert plans[0]["status"] == "planned"
        assert plans[0]["cooked_meals"] == 0

    async def test_plan_status_active_after_cook_some(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Cooking 1 of 3 -> status = 'active'."""
        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entries = entries_resp.json()

        # Cook one meal
        await client.post(
            f"/api/plan/{plan_id}/meals/{entries[0]['id']}/cook",
            headers=auth_headers,
        )

        resp = await client.get("/api/plan", headers=auth_headers)
        plans = resp.json()
        assert plans[0]["status"] == "active"
        assert plans[0]["cooked_meals"] == 1

    async def test_plan_status_cooked_after_cook_all(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Cooking all meals -> status = 'cooked'."""
        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entries = entries_resp.json()

        for entry in entries:
            await client.post(
                f"/api/plan/{plan_id}/meals/{entry['id']}/cook",
                headers=auth_headers,
            )

        resp = await client.get("/api/plan", headers=auth_headers)
        plans = resp.json()
        assert plans[0]["status"] == "cooked"
        assert plans[0]["cooked_meals"] == 3


class TestGetPlanDetail:
    async def test_get_plan_detail(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        body = await _create_plan(client, auth_headers, meals_per_day=2)
        plan_id = body["plan_id"]

        resp = await client.get(
            f"/api/plan/{plan_id}", headers=auth_headers
        )
        assert resp.status_code == 200
        detail = resp.json()
        assert detail["plan_id"] == plan_id
        assert len(detail["days"]) == 1
        assert len(detail["days"][0]["meals"]) == 2

    async def test_says_whether_the_plan_is_confirmed(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """The planner starts from this flag, so a plan reads as confirmed
        exactly while confirmed_at is set: not as generated, yes once
        confirmed, not again after an unconfirm."""
        body = await _create_plan(client, auth_headers)
        plan_id = body["plan_id"]
        assert body["confirmed"] is False

        async def detail() -> bool:
            resp = await client.get(f"/api/plan/{plan_id}", headers=auth_headers)
            assert resp.status_code == 200
            confirmed: bool = resp.json()["confirmed"]
            return confirmed

        assert await detail() is False
        resp = await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        assert resp.status_code == 200
        assert await detail() is True
        resp = await client.post(f"/api/plan/{plan_id}/unconfirm", headers=auth_headers)
        assert resp.status_code == 200
        assert await detail() is False

    async def test_says_when_the_plan_was_finished(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """The planner reads whether a plan is finished from the plan itself,
        so it must say what the list says, through a finish and a reopen."""
        body = await _create_plan(client, auth_headers)
        url = f"/api/plan/{body['plan_id']}"
        assert body["finished_at"] is None

        async def told() -> tuple[str | None, str | None]:
            detail = (await client.get(url, headers=auth_headers)).json()
            (listed,) = (await client.get("/api/plan", headers=auth_headers)).json()
            return detail["finished_at"], listed["finished_at"]

        assert (await client.post(f"{url}/confirm", headers=auth_headers)).status_code == 200
        assert await told() == (None, None)
        finish = await client.post(f"{url}/finish", headers=auth_headers)
        assert finish.status_code == 200
        assert finish.json()["finished_at"] is not None
        assert await told() == (finish.json()["finished_at"],) * 2
        assert (await client.post(f"{url}/reopen", headers=auth_headers)).status_code == 200
        assert await told() == (None, None)

    async def test_get_plan_not_found(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        resp = await client.get(
            "/api/plan/99999", headers=auth_headers
        )
        assert resp.status_code == 404


class TestDeletePlan:
    async def test_delete_plan(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        body = await _create_and_confirm_plan(client, auth_headers)
        plan_id = body["plan_id"]

        resp = await client.delete(
            f"/api/plan/{plan_id}", headers=auth_headers
        )
        assert resp.status_code == 204

        # Verify plan is gone
        list_resp = await client.get("/api/plan", headers=auth_headers)
        assert list_resp.json() == []

    async def test_delete_plan_not_found(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        resp = await client.delete(
            "/api/plan/99999", headers=auth_headers
        )
        assert resp.status_code == 404

    async def test_delete_returns_food_taken_for_uncooked_meals(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Deleting a confirmed, unfinished plan gives back exactly what Finish
        would: the confirm-time batches of every meal not marked cooked, into
        their original dated bucket with need_to_use kept. Before the fix that
        food was simply lost."""
        resp = await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[{
                "name": "chicken breast", "quantity_grams": 1000,
                "expiration_date": "2099-04-25", "need_to_use": True,
            }],
        )
        assert resp.status_code == 200

        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]
        entries = (
            await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        ).json()
        cook = await client.post(
            f"/api/plan/{plan_id}/meals/{entries[0]['id']}/cook", headers=auth_headers,
        )
        assert cook.status_code == 200

        resp = await client.delete(f"/api/plan/{plan_id}", headers=auth_headers)
        assert resp.status_code == 204

        # 1000 - 3 x 200 at confirm, + 2 uncooked x 200 back = 800g, one bucket.
        fridge = (await client.get("/api/fridge", headers=auth_headers)).json()
        chicken = [i for i in fridge if i["name"] == "chicken breast"]
        assert len(chicken) == 1, chicken
        assert chicken[0]["quantity_grams"] == 800.0
        assert chicken[0]["expiration_date"] == "2099-04-25"
        assert chicken[0]["need_to_use"] is True

    async def test_delete_finished_plan_does_not_return_food_twice(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        await _seed_fridge(client, auth_headers, [
            StockItemDTO(name="chicken breast", quantity_grams=1000, need_to_use=False),
        ])
        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]
        finish = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        assert finish.status_code == 200

        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 1000.0

        resp = await client.delete(f"/api/plan/{plan_id}", headers=auth_headers)
        assert resp.status_code == 204

        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 1000.0

    async def test_delete_unconfirmed_plan_leaves_fridge_alone(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        await _seed_fridge(client, auth_headers, [
            StockItemDTO(name="chicken breast", quantity_grams=1000, need_to_use=False),
        ])
        body = await _create_plan(client, auth_headers, meals_per_day=3)

        resp = await client.delete(f"/api/plan/{body['plan_id']}", headers=auth_headers)
        assert resp.status_code == 204

        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 1000.0

    async def test_delete_failure_commits_nothing(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        """The restore and the delete must commit together. If the food went
        back in a commit of its own and the delete then failed, the plan would
        still hold its snapshots, and a retry or a Finish would return the
        same food twice.

        In prod a failed request's session is closed without a commit, which
        discards everything staged. So "atomic" is "no commit before the
        failure". That is asserted directly: this harness cannot show a real
        rollback (its commits never reach the outer test transaction, and a
        rollback here unwinds the test's own fixtures too).
        """
        await _seed_fridge(client, auth_headers, [
            StockItemDTO(name="chicken breast", quantity_grams=1000, need_to_use=False),
        ])
        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        commit_spy = AsyncMock(wraps=db_session.commit)
        with (
            patch.object(db_session, "commit", commit_spy),
            # Fails after the restore is staged (the plan row goes last).
            patch.object(db_session, "delete", side_effect=RuntimeError("db down")),
            pytest.raises(RuntimeError, match="db down"),
        ):
            await client.delete(f"/api/plan/{plan_id}", headers=auth_headers)

        commit_spy.assert_not_awaited()

    async def test_delete_plan_with_favorites_returns_409(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """Cookbook membership outlives the plan; delete must refuse.

        Without this guard, deleting a plan would silently destroy starred
        recipes the user explicitly chose to keep.
        """
        from unittest.mock import AsyncMock, patch

        with patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock):
            body = await _create_and_confirm_plan(client, auth_headers)
        plan_id = body["plan_id"]

        entries_resp = await client.get(
            f"/api/plan/{plan_id}/meals", headers=auth_headers,
        )
        entry_id = entries_resp.json()[0]["id"]

        with patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock):
            fav_resp = await client.post(
                f"/api/plan/{plan_id}/meals/{entry_id}/favorite",
                headers=auth_headers,
                json={"is_favorite": True},
            )
        assert fav_resp.status_code == 200

        del_resp = await client.delete(
            f"/api/plan/{plan_id}", headers=auth_headers,
        )
        assert del_resp.status_code == 409
        assert "cookbook" in del_resp.json()["detail"].lower()

        # Plan still exists
        list_resp = await client.get("/api/plan", headers=auth_headers)
        assert any(p["id"] == plan_id for p in list_resp.json())

        # Un-favoriting unblocks the delete
        with patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock):
            await client.post(
                f"/api/plan/{plan_id}/meals/{entry_id}/favorite",
                headers=auth_headers,
                json={"is_favorite": False},
            )
        del_resp_after = await client.delete(
            f"/api/plan/{plan_id}", headers=auth_headers,
        )
        assert del_resp_after.status_code == 204

    async def test_unconfirm_plan_with_favorites_returns_409(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        """Un-confirm bulk-deletes MealEntry rows; cookbook entries must be
        protected the same way `delete_plan` is. Without this guard, a user
        who stars a recipe and then un-confirms the plan loses the cookbook
        entry silently.
        """
        from unittest.mock import AsyncMock, patch

        with patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock):
            body = await _create_and_confirm_plan(client, auth_headers)
        plan_id = body["plan_id"]

        entries_resp = await client.get(
            f"/api/plan/{plan_id}/meals", headers=auth_headers,
        )
        entry_id = entries_resp.json()[0]["id"]

        with patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock):
            await client.post(
                f"/api/plan/{plan_id}/meals/{entry_id}/favorite",
                headers=auth_headers,
                json={"is_favorite": True},
            )

        unc_resp = await client.post(
            f"/api/plan/{plan_id}/unconfirm", headers=auth_headers,
        )
        assert unc_resp.status_code == 409
        assert "cookbook" in unc_resp.json()["detail"].lower()

        # Un-favoriting unblocks the un-confirm
        with patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock):
            await client.post(
                f"/api/plan/{plan_id}/meals/{entry_id}/favorite",
                headers=auth_headers,
                json={"is_favorite": False},
            )
        unc_resp_after = await client.post(
            f"/api/plan/{plan_id}/unconfirm", headers=auth_headers,
        )
        assert unc_resp_after.status_code == 200


class TestCookMeal:
    async def test_cook_uncooked_meal(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """After confirm, meals start uncooked. Cook one."""
        body = await _create_and_confirm_plan(client, auth_headers)
        plan_id = body["plan_id"]

        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entry = entries_resp.json()[0]
        assert entry["cooked_at"] is None  # starts uncooked after confirm

        # Cook
        cook_resp = await client.post(
            f"/api/plan/{plan_id}/meals/{entry['id']}/cook", headers=auth_headers,
        )
        assert cook_resp.json()["cooked_at"] is not None

    async def test_cook_then_uncook(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Cook then uncook a meal."""
        body = await _create_and_confirm_plan(client, auth_headers)
        plan_id = body["plan_id"]

        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entry = entries_resp.json()[0]

        # Cook
        cook_resp = await client.post(
            f"/api/plan/{plan_id}/meals/{entry['id']}/cook", headers=auth_headers,
        )
        assert cook_resp.json()["cooked_at"] is not None

        # Uncook
        uncook_resp = await client.post(
            f"/api/plan/{plan_id}/meals/{entry['id']}/uncook", headers=auth_headers,
        )
        assert uncook_resp.json()["cooked_at"] is None

    async def test_cook_meal_idempotent(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Cooking an already-cooked meal is a no-op."""
        body = await _create_and_confirm_plan(client, auth_headers)
        plan_id = body["plan_id"]

        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entry_id = entries_resp.json()[0]["id"]

        # Cook twice
        first = await client.post(
            f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=auth_headers,
        )
        second = await client.post(
            f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=auth_headers,
        )

        # Same timestamp -- idempotent
        assert first.json()["cooked_at"] == second.json()["cooked_at"]

    async def test_cook_does_not_change_fridge(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Confirm took all the meal needs, so cook and uncook move nothing."""
        await _seed_fridge(client, auth_headers, [
            StockItemDTO(name="chicken breast", quantity_grams=1000, need_to_use=False),
        ])

        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=1)
        plan_id = body["plan_id"]

        # After confirm: 1000 - 200 = 800g (reservation)
        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 800.0

        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entry_id = entries_resp.json()[0]["id"]

        # Cook -- fridge stays 800
        await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=auth_headers)
        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 800.0

        # Uncook -- fridge stays 800
        await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/uncook", headers=auth_headers)
        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 800.0


class TestFinishPlan:
    async def test_finish_returns_uncooked_ingredients(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Confirm (reserves), cook 1 of 3, finish -> 2 meals' ingredients return to fridge."""
        await _seed_fridge(client, auth_headers, [
            StockItemDTO(name="chicken breast", quantity_grams=1000, need_to_use=False),
        ])

        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        # After confirm: 1000 - 600 = 400g
        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 400.0

        # Cook 1 meal
        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entries = entries_resp.json()
        await client.post(
            f"/api/plan/{plan_id}/meals/{entries[0]['id']}/cook", headers=auth_headers,
        )

        # Finish -> 2 uncooked meals' ingredients (2 x 200g = 400g) return
        resp = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        assert resp.status_code == 200
        result = resp.json()
        assert result["status"] == "finished"
        assert result["returned_meals"] == 2

        # Fridge: 400 + 400 = 800g
        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 800.0

    async def test_finish_all_cooked_no_fridge_change(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Cook all, finish -> no fridge change."""
        await _seed_fridge(client, auth_headers, [
            StockItemDTO(name="chicken breast", quantity_grams=1000, need_to_use=False),
        ])

        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        # Cook all
        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        for entry in entries_resp.json():
            await client.post(
                f"/api/plan/{plan_id}/meals/{entry['id']}/cook", headers=auth_headers,
            )

        # Fridge after confirm: 400g
        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 400.0

        # Finish -> 0 uncooked, no change
        resp = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        assert resp.json()["returned_meals"] == 0

        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 400.0

    async def test_finish_idempotent(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Finish twice -> fridge only restored once."""
        await _seed_fridge(client, auth_headers, [
            StockItemDTO(name="chicken breast", quantity_grams=1000, need_to_use=False),
        ])

        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        # Finish twice
        resp1 = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        resp2 = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        assert resp1.status_code == 200
        assert resp2.status_code == 200
        assert resp1.json()["finished_at"] == resp2.json()["finished_at"]

        # All 3 uncooked -> 600g returned once -> 1000g total
        fridge_resp = await client.get("/api/fridge", headers=auth_headers)
        assert _get_chicken_grams(fridge_resp.json()) == 1000.0

    async def test_finish_unconfirmed_409(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Cannot finish an unconfirmed plan."""
        body = await _create_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        resp = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        assert resp.status_code == 409

    async def test_cook_after_finish_409(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Cannot cook a meal after plan is finished."""
        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=1)
        plan_id = body["plan_id"]

        await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)

        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entry_id = entries_resp.json()[0]["id"]

        resp = await client.post(
            f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=auth_headers,
        )
        assert resp.status_code == 409

    async def test_uncook_after_finish_409(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Cannot uncook a meal after plan is finished."""
        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=1)
        plan_id = body["plan_id"]

        # Cook the meal first, then finish
        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        entry_id = entries_resp.json()[0]["id"]
        await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=auth_headers)
        await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)

        resp = await client.post(
            f"/api/plan/{plan_id}/meals/{entry_id}/uncook", headers=auth_headers,
        )
        assert resp.status_code == 409

    async def test_finish_sets_status_finished(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """After finish, plan status in list is 'finished'."""
        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=3)
        plan_id = body["plan_id"]

        await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)

        resp = await client.get("/api/plan", headers=auth_headers)
        plans = resp.json()
        assert plans[0]["status"] == "finished"
        assert plans[0]["finished_at"] is not None


class TestOwnershipChecks:
    async def test_nonexistent_plan_id_returns_404(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Hitting a plan_id that doesn't exist at all returns 404 on every verb."""
        await _create_plan(client, auth_headers)

        resp = await client.get("/api/plan/99999", headers=auth_headers)
        assert resp.status_code == 404

        resp = await client.delete("/api/plan/99999", headers=auth_headers)
        assert resp.status_code == 404

        resp = await client.post(
            "/api/plan/99999/meals/1/cook", headers=auth_headers
        )
        assert resp.status_code == 404

    async def test_non_owner_cannot_touch_another_users_plan(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession,
    ) -> None:
        """User B must not be able to touch any verb on User A's plan or
        meal entries. Every endpoint returns 404 (not 403) on purpose — it
        masks existence so an attacker can't enumerate valid plan_ids or
        meal_entry_ids by watching for 403 vs 404. This test exists because
        the previous "ownership" test hit a nonexistent plan_id and proved
        nothing about cross-user access.
        """
        from app.api.deps import get_current_user
        from app.core.security import get_password_hash
        from app.main import app

        # User A creates + confirms a plan so meal entries exist (cook /
        # uncook / rate only work on confirmed plans).
        body = await _create_and_confirm_plan(client, auth_headers, meals_per_day=1)
        plan_id: int = body["plan_id"]

        # Grab a real meal_entry_id while still authenticated as User A —
        # we need it to prove the cross-user 404 on the meal-level verbs.
        entries_resp = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        assert entries_resp.status_code == 200
        meal_entry_id: int = entries_resp.json()[0]["id"]

        # Stand up User B. Conftest overrides get_current_user to always
        # return test_user, so a fresh JWT alone isn't enough — we have to
        # swap the override itself to simulate a different caller.
        user_b = User(
            email="userb@test.com",
            normalized_email=normalize_email("userb@test.com"),
            hashed_password=get_password_hash("userb-pw"),
            # Verified: this test is about OWNERSHIP (expects 404 on someone
            # else's plan). An unverified user would 403 at
            # require_verified_email before the ownership check ever runs,
            # which would silently stop testing what it claims to.
            email_verified_at=datetime.now(UTC),
        )
        db_session.add(user_b)
        await db_session.flush()
        assert user_b.id is not None

        async def override_as_user_b() -> User:
            return user_b

        # Save-and-restore: immune to conftest changes, explicit about
        # what we're temporarily shadowing.
        original_override = app.dependency_overrides[get_current_user]
        app.dependency_overrides[get_current_user] = override_as_user_b
        try:
            # Plan-level verbs → 404 for user B.
            resp = await client.get(f"/api/plan/{plan_id}")
            assert resp.status_code == 404, "User B could read User A's plan"

            resp = await client.get(f"/api/plan/{plan_id}/meals")
            assert resp.status_code == 404, "User B could list meal entries"

            resp = await client.post(
                f"/api/plan/{plan_id}/regenerate",
                json={"frozen_meals": []},
            )
            assert resp.status_code == 404, "User B could regenerate the plan"

            resp = await client.post(f"/api/plan/{plan_id}/confirm")
            # Already confirmed; either way must 404 on cross-user.
            assert resp.status_code == 404, "User B could confirm the plan"

            resp = await client.post(f"/api/plan/{plan_id}/finish")
            assert resp.status_code == 404, "User B could finish the plan"

            # Meal-entry-level verbs → 404 for user B with a real meal_entry_id
            # that belongs to user A. The handlers check both the meal
            # entry's household_id and the plan_id in the path.
            resp = await client.post(
                f"/api/plan/{plan_id}/meals/{meal_entry_id}/cook"
            )
            assert resp.status_code == 404, "User B could cook User A's meal"

            resp = await client.post(
                f"/api/plan/{plan_id}/meals/{meal_entry_id}/uncook"
            )
            assert resp.status_code == 404, "User B could uncook User A's meal"

            resp = await client.post(
                f"/api/plan/{plan_id}/meals/{meal_entry_id}/favorite",
                json={"is_favorite": True},
            )
            assert resp.status_code == 404, "User B could favorite User A's meal"

            resp = await client.delete(f"/api/plan/{plan_id}")
            assert resp.status_code == 404, "User B could delete the plan"
        finally:
            app.dependency_overrides[get_current_user] = original_override

        # The plan still belongs to User A and is untouched.
        resp = await client.get(f"/api/plan/{plan_id}", headers=auth_headers)
        assert resp.status_code == 200
        assert resp.json()["plan_id"] == plan_id
