"""Edge case tests for plan API: invalid bounds, ownership, fridge depletion."""

import json
from collections.abc import Iterator
from datetime import UTC, date, datetime
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.email_normalize import normalize_email
from app.core.meal_types import MealType
from app.models.db_models import MealEntry, MealPlan, User
from app.models.plan_models import (
    ConsumedBatch,
    IngredientAmount,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
)
from app.services.fridge_service import allocate_fifo, group_and_sort_fridge
from app.services.plan_service import derive_plan_status


def _fake_day_with_ingredients(ingredients: list[tuple[str, float]]) -> SingleDayResponse:
    return SingleDayResponse(
        meals=[
            PlannedMeal(
                name="Test Meal",
                meal_type=MealType.LIGHT_LUNCH,
                ingredients=[
                    IngredientAmount(name=name, quantity_grams=qty)
                    for name, qty in ingredients
                ],
                steps=["Cook"],
            )
        ]
    )


class TestPlanValidation:
    async def test_days_below_minimum_rejected(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        resp = await client.post(
            "/api/plan?days=0",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        assert resp.status_code == 422

    async def test_days_above_maximum_rejected(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        resp = await client.post(
            "/api/plan?days=8",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        assert resp.status_code == 422

    async def test_unauthenticated_plan_rejected(
        self, unauthed_client: AsyncClient
    ) -> None:
        resp = await unauthed_client.post(
            "/api/plan?days=1",
            json={"meals_per_day": 1, "people_count": 2},
        )
        assert resp.status_code == 401


class TestConfirmEdgeCases:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_a_meal_that_uses_all_of_a_food_takes_its_row_away_when_cooked(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[{"name": "chicken breast", "quantity_grams": 300}],
        )

        mock_gen.return_value = _fake_day_with_ingredients([("chicken breast", 300)])
        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        confirm_resp = await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        assert [(x["quantity_grams"], x["planned_grams"]) for x in confirm_resp.json()] == [(300, 300)]

        entry_id = (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()[0]["id"]
        cooked = await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=auth_headers)
        assert cooked.status_code == 200
        assert (await client.get("/api/fridge", headers=auth_headers)).json() == []

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_confirm_ingredient_not_in_fridge(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """If meal uses ingredient not in fridge, confirm should still succeed."""
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[{"name": "rice", "quantity_grams": 500}],
        )

        mock_gen.return_value = _fake_day_with_ingredients([("tofu", 200)])
        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]

        confirm_resp = await client.post(
            f"/api/plan/{plan_id}/confirm", headers=auth_headers
        )
        assert confirm_resp.status_code == 200

        fridge = confirm_resp.json()
        by_name = {x["name"]: x for x in fridge}
        # Rice should remain untouched
        assert by_name["rice"]["quantity_grams"] == 500


class TestRegenerateEdgeCases:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_regenerate_all_frozen_returns_unchanged(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """If all meals are frozen, response should be identical to original."""
        mock_gen.return_value = SingleDayResponse(
            meals=[
                PlannedMeal(
                    name="Only Meal",
                    meal_type=MealType.LIGHT_LUNCH,
                    ingredients=[IngredientAmount(name="pasta", quantity_grams=200)],
                    steps=["Boil"],
                )
            ]
        )

        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]

        regen_resp = await client.post(
            f"/api/plan/{plan_id}/regenerate",
            headers=auth_headers,
            json={"frozen_meals": [{"day_index": 0, "meal_index": 0}]},
        )
        assert regen_resp.status_code == 200
        assert regen_resp.json()["days"][0]["meals"][0]["name"] == "Only Meal"

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_regenerate_invalid_day_index(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = SingleDayResponse(
            meals=[
                PlannedMeal(
                    name="Lunch",
                    meal_type=MealType.LIGHT_LUNCH,
                    ingredients=[IngredientAmount(name="rice", quantity_grams=100)],
                    steps=["Cook"],
                )
            ]
        )

        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]

        regen_resp = await client.post(
            f"/api/plan/{plan_id}/regenerate",
            headers=auth_headers,
            json={"frozen_meals": [{"day_index": 5, "meal_index": 0}]},
        )
        assert regen_resp.status_code == 422

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_regenerate_invalid_meal_index(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = SingleDayResponse(
            meals=[
                PlannedMeal(
                    name="Lunch",
                    meal_type=MealType.LIGHT_LUNCH,
                    ingredients=[IngredientAmount(name="rice", quantity_grams=100)],
                    steps=["Cook"],
                )
            ]
        )

        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]

        regen_resp = await client.post(
            f"/api/plan/{plan_id}/regenerate",
            headers=auth_headers,
            json={"frozen_meals": [{"day_index": 0, "meal_index": 10}]},
        )
        assert regen_resp.status_code == 422

    async def test_regenerate_nonexistent_plan(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        regen_resp = await client.post(
            "/api/plan/99999/regenerate",
            headers=auth_headers,
            json={"frozen_meals": []},
        )
        assert regen_resp.status_code == 404

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    @patch("app.api.plan.generate_partial_day", new_callable=AsyncMock)
    async def test_regenerate_none_frozen_replaces_all(
        self, mock_partial: AsyncMock, mock_gen: AsyncMock,
        client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """Empty frozen_meals list should regenerate all meals."""
        original_meal = PlannedMeal(
            name="Original Meal",
            meal_type=MealType.LIGHT_LUNCH,
            ingredients=[IngredientAmount(name="pasta", quantity_grams=200)],
            steps=["Boil"],
        )
        mock_gen.return_value = SingleDayResponse(meals=[original_meal])

        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]

        replacement_meal = PlannedMeal(
            name="Replacement Meal",
            meal_type=MealType.LIGHT_LUNCH,
            ingredients=[IngredientAmount(name="rice", quantity_grams=150)],
            steps=["Cook"],
        )
        mock_partial.return_value = SingleDayResponse(meals=[replacement_meal])

        regen_resp = await client.post(
            f"/api/plan/{plan_id}/regenerate",
            headers=auth_headers,
            json={"frozen_meals": []},
        )
        assert regen_resp.status_code == 200
        assert regen_resp.json()["days"][0]["meals"][0]["name"] == "Replacement Meal"

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_regenerate_confirmed_plan_rejected(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """Regenerating a confirmed plan should return 409."""
        mock_gen.return_value = SingleDayResponse(
            meals=[
                PlannedMeal(
                    name="Meal",
                    meal_type=MealType.LIGHT_LUNCH,
                    ingredients=[IngredientAmount(name="rice", quantity_grams=100)],
                    steps=["Cook"],
                )
            ]
        )

        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]

        # Confirm the plan
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        # Try to regenerate
        regen_resp = await client.post(
            f"/api/plan/{plan_id}/regenerate",
            headers=auth_headers,
            json={"frozen_meals": []},
        )
        assert regen_resp.status_code == 409


class TestCorruptedPlanData:
    async def test_corrupted_response_json_returns_generic_error(
        self, client: AsyncClient, auth_headers: dict[str, str],
        test_user: User, db_session: AsyncSession,
    ) -> None:
        """Corrupted response_json should return generic message, not Pydantic internals."""
        assert test_user.id is not None and test_user.household_id is not None
        plan = MealPlan(
            household_id=test_user.household_id,
            created_by_user_id=test_user.id,
            days=1,
            meals_per_day=1,
            people_count=2,
            request_json="{}",
            response_json="NOT VALID JSON {{{",
        )
        db_session.add(plan)
        await db_session.flush()

        resp = await client.get(f"/api/plan/{plan.id}", headers=auth_headers)
        assert resp.status_code == 500
        detail = resp.json()["detail"]
        assert "could not be loaded" in detail
        # Must NOT contain Pydantic validation details
        assert "validation error" not in detail.lower()


class TestFinishPlan:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_finish_with_uncooked_meals_returns_ingredients(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """Finishing with uncooked meals should return ingredients to fridge."""
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[{"name": "chicken", "quantity_grams": 500}],
        )

        mock_gen.return_value = _fake_day_with_ingredients([("chicken", 300)])
        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]

        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        finish_resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers
        )
        assert finish_resp.status_code == 200
        body = finish_resp.json()
        assert body["status"] == "finished"
        assert body["returned_meals"] == 1

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_finish_already_finished_is_idempotent(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """Finishing an already-finished plan should return same result."""
        mock_gen.return_value = _fake_day_with_ingredients([("rice", 100)])
        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]

        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        resp1 = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        resp2 = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        assert resp1.status_code == 200
        assert resp2.status_code == 200
        assert resp2.json()["status"] == "finished"

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_finish_unconfirmed_plan_rejected(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """Finishing an unconfirmed plan should return 409."""
        mock_gen.return_value = _fake_day_with_ingredients([("rice", 100)])
        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]

        finish_resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers
        )
        assert finish_resp.status_code == 409

    async def test_finish_skips_entry_with_corrupt_meal_json(
        self, client: AsyncClient, auth_headers: dict[str, str],
        test_user: User, db_session: AsyncSession,
    ) -> None:
        """A legacy uncooked entry with corrupt meal_json must not 500 the finish.

        Before the fallback was guarded, parse_meal_ingredients() would let
        ValidationError propagate and the user could never finish the plan.
        Now the corrupt entry is logged and skipped; the plan still finishes.
        """
        assert test_user.id is not None and test_user.household_id is not None
        plan = MealPlan(
            household_id=test_user.household_id,
            created_by_user_id=test_user.id,
            days=1,
            meals_per_day=1,
            people_count=2,
            request_json="{}",
            response_json='{"plan_id":null,"days":[],"shopping_list":[]}',
            confirmed_at=datetime.now(UTC),
        )
        db_session.add(plan)
        await db_session.flush()

        # Legacy entry: NULL consumed_snapshot_json + corrupt meal_json.
        assert plan.id is not None
        bad_entry = MealEntry(
            household_id=plan.household_id,
            meal_plan_id=plan.id,
            day_index=1,
            meal_index=1,
            name="Corrupt Legacy Meal",
            meal_type="lunch",
            meal_json="NOT VALID JSON {{{",
            cooked_at=None,
            consumed_snapshot_json=None,
        )
        db_session.add(bad_entry)
        await db_session.flush()

        finish_resp = await client.post(
            f"/api/plan/{plan.id}/finish", headers=auth_headers,
        )
        assert finish_resp.status_code == 200, (
            f"corrupt meal_json on a legacy entry stranded finish_plan: "
            f"{finish_resp.status_code} {finish_resp.text}"
        )
        body = finish_resp.json()
        assert body["status"] == "finished"
        # returned_meals counts the uncooked entries walked, not the ones
        # successfully restored — matches the existing semantic.
        assert body["returned_meals"] == 1

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_finish_all_cooked_returns_zero(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """Finishing with all meals cooked should return returned_meals=0."""
        mock_gen.return_value = _fake_day_with_ingredients([("rice", 100)])
        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        # Get meal entries and cook them all
        meals_resp = await client.get(
            f"/api/plan/{plan_id}/meals", headers=auth_headers
        )
        for entry in meals_resp.json():
            await client.post(
                f"/api/plan/{plan_id}/meals/{entry['id']}/cook",
                headers=auth_headers,
            )

        finish_resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers
        )
        assert finish_resp.status_code == 200
        assert finish_resp.json()["returned_meals"] == 0


class TestRateLimiting:
    @pytest.fixture(autouse=True)
    def _enable_rate_limiting(self) -> Iterator[None]:
        """Re-enable rate limiting for this test class (overrides conftest disable)."""
        from app.core.rate_limit import limiter
        limiter.enabled = True
        yield
        limiter.enabled = False

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_plan_rate_limit_enforced(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """4th plan creation within a minute should be rate-limited (limit is 3/minute)."""
        mock_gen.return_value = _fake_day_with_ingredients([("rice", 100)])

        for _ in range(3):
            resp = await client.post(
                "/api/plan?days=1",
                headers=auth_headers,
                json={"meals_per_day": 1, "people_count": 2},
            )
            assert resp.status_code == 200

        resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        assert resp.status_code == 429


class TestDeriveStatus:
    def test_draft_when_not_confirmed(self) -> None:
        # A draft has no meal entries yet (confirm creates them).
        assert derive_plan_status(total=0, cooked=0, confirmed=False) == "draft"

    def test_planned_when_no_meals_cooked(self) -> None:
        assert derive_plan_status(total=3, cooked=0, confirmed=True) == "planned"

    def test_planned_when_total_is_zero(self) -> None:
        assert derive_plan_status(total=0, cooked=0, confirmed=True) == "planned"

    def test_active_when_partially_cooked(self) -> None:
        assert derive_plan_status(total=3, cooked=1, confirmed=True) == "active"

    def test_cooked_when_all_cooked(self) -> None:
        assert derive_plan_status(total=3, cooked=3, confirmed=True) == "cooked"

    def test_finished_when_finished_at_set(self) -> None:
        now = datetime.now(UTC)
        assert derive_plan_status(total=3, cooked=1, finished_at=now, confirmed=True) == "finished"

    def test_finished_overrides_cooked(self) -> None:
        now = datetime.now(UTC)
        assert derive_plan_status(total=3, cooked=3, finished_at=now, confirmed=True) == "finished"


# Far-future date keeps get_fridge_items' auto-need-to-use threshold inert.
_FAR_EXP = "2099-04-25"
_FAR_DATE = date(2099, 4, 25)
_FAR_DATE_2 = date(2099, 4, 30)


class TestConsumedSnapshot:
    def testallocate_fifo_single_batch_full_deduction(self) -> None:
        fridge = [
            StockItemDTO(name="tomato", quantity_grams=200, expiration_date=_FAR_DATE)
        ]
        by_name = group_and_sort_fridge(fridge)
        allocs = allocate_fifo(by_name, [IngredientAmount(name="tomato", quantity_grams=200)])

        assert len(allocs) == 1
        assert allocs[0].quantity_grams == 200
        assert allocs[0].expiration_date == _FAR_DATE
        # Source batch should be drained to 0
        assert by_name["tomato"][0].quantity_grams == 0

    def testallocate_fifo_multi_batch_partial_deduction(self) -> None:
        # Earlier expiration should be drained first (FIFO)
        fridge = [
            StockItemDTO(name="tomato", quantity_grams=80, expiration_date=_FAR_DATE_2),
            StockItemDTO(name="tomato", quantity_grams=100, expiration_date=_FAR_DATE),
        ]
        by_name = group_and_sort_fridge(fridge)
        allocs = allocate_fifo(by_name, [IngredientAmount(name="tomato", quantity_grams=150)])

        assert [a.quantity_grams for a in allocs] == [100, 50]
        assert [a.expiration_date for a in allocs] == [_FAR_DATE, _FAR_DATE_2]

    def testallocate_fifo_no_matching_batch_returns_empty(self) -> None:
        fridge = [StockItemDTO(name="rice", quantity_grams=300)]
        by_name = group_and_sort_fridge(fridge)
        allocs = allocate_fifo(by_name, [IngredientAmount(name="tofu", quantity_grams=100)])

        assert allocs == []
        # Untouched ingredient stays put
        assert by_name["rice"][0].quantity_grams == 300

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_each_cook_records_what_it_took(
        self, mock_gen: AsyncMock,
        client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession,
    ) -> None:
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[{
                "name": "tomato", "quantity_grams": 500,
                "expiration_date": _FAR_EXP, "need_to_use": True,
            }],
        )

        # Two meals each consuming 100g of tomato
        mock_gen.return_value = SingleDayResponse(meals=[
            PlannedMeal(
                name="Salad", meal_type=MealType.LIGHT_LUNCH,
                ingredients=[IngredientAmount(name="tomato", quantity_grams=100)],
                steps=["Mix"],
            ),
            PlannedMeal(
                name="Soup", meal_type=MealType.HOT_DINNER,
                ingredients=[IngredientAmount(name="tomato", quantity_grams=100)],
                steps=["Boil"],
            ),
        ])
        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 2, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        meals = (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()
        cooked = await client.post(
            f"/api/plan/{plan_id}/meals/{meals[0]['id']}/cook", headers=auth_headers
        )
        assert cooked.status_code == 200

        result = await db_session.execute(
            select(MealEntry)
            .where(MealEntry.meal_plan_id == plan_id)
            .order_by(MealEntry.meal_index)  # type: ignore[arg-type]
            .execution_options(populate_existing=True)
        )
        first, second = result.scalars().all()
        batches = [ConsumedBatch.model_validate(b) for b in json.loads(first.consumed_snapshot_json or "")]
        assert [(b.name, b.quantity_grams, b.expiration_date, b.need_to_use) for b in batches] == [
            ("tomato", 100, _FAR_DATE, True)
        ]
        # Not cooked: it has taken nothing.
        assert second.consumed_snapshot_json == "[]"

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_an_uncook_restores_each_batch_with_its_own_date(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """FIFO across two dated batches; the undo must put each gram back where it was."""
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[
                {"name": "tomato", "quantity_grams": 80, "expiration_date": _FAR_DATE.isoformat(), "need_to_use": True},
                {"name": "tomato", "quantity_grams": 100, "expiration_date": _FAR_DATE_2.isoformat()},
            ],
        )
        # 150g consumes all 80g of earlier batch + 70g of later batch
        mock_gen.return_value = _fake_day_with_ingredients([("tomato", 150)])
        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        entry_id = (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()[0]["id"]

        async def tomatoes() -> dict[str, tuple[float, bool]]:
            rows = (await client.get("/api/fridge", headers=auth_headers)).json()
            return {x["expiration_date"]: (x["quantity_grams"], x["need_to_use"]) for x in rows}

        before = await tomatoes()
        await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=auth_headers)
        assert await tomatoes() == {_FAR_DATE_2.isoformat(): (30, before[_FAR_DATE_2.isoformat()][1])}
        await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/uncook", headers=auth_headers)
        assert await tomatoes() == before

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_a_finish_leaves_the_fridge_as_it_is_however_often(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[{
                "name": "tomato", "quantity_grams": 200,
                "expiration_date": _FAR_EXP,
            }],
        )

        mock_gen.return_value = _fake_day_with_ingredients([("tomato", 100)])
        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        for _ in range(2):
            finished = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
            assert finished.json()["returned_meals"] == 1
            fridge = (await client.get("/api/fridge", headers=auth_headers)).json()
            assert [(x["name"], x["quantity_grams"], x["planned_grams"]) for x in fridge] == [("tomato", 200, 0)]


class TestUnconfirmPlan:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_unconfirm_ends_what_was_planned_and_deletes_entries(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[{"name": "chicken", "quantity_grams": 500}],
        )
        mock_gen.return_value = _fake_day_with_ingredients([("chicken", 300)])

        plan_resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        confirmed = (await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)).json()
        assert [(x["quantity_grams"], x["planned_grams"]) for x in confirmed] == [(500, 300)]

        unconfirm_resp = await client.post(
            f"/api/plan/{plan_id}/unconfirm", headers=auth_headers
        )
        assert unconfirm_resp.status_code == 200
        assert [(x["quantity_grams"], x["planned_grams"]) for x in unconfirm_resp.json()] == [(500, 0)]

        # Meal entries gone
        meals_resp = await client.get(
            f"/api/plan/{plan_id}/meals", headers=auth_headers
        )
        assert meals_resp.json() == []

        # Back in the catalog as the user's own draft, no longer as a plan.
        list_resp = await client.get("/api/plan", headers=auth_headers)
        assert [(p["id"], p["status"]) for p in list_resp.json()] == [(plan_id, "draft")]

    async def test_unconfirm_unconfirmed_plan_rejected(
        self, client: AsyncClient, auth_headers: dict[str, str],
        test_user: User, db_session: AsyncSession,
    ) -> None:
        """Un-confirming a plan that was never confirmed → 409."""
        assert test_user.id is not None and test_user.household_id is not None
        plan = MealPlan(
            household_id=test_user.household_id, created_by_user_id=test_user.id,
            days=1, meals_per_day=1, people_count=2,
            request_json="{}", response_json='{"plan_id":null,"days":[],"shopping_list":[]}',
            confirmed_at=None,
        )
        db_session.add(plan)
        await db_session.flush()

        resp = await client.post(
            f"/api/plan/{plan.id}/unconfirm", headers=auth_headers
        )
        assert resp.status_code == 409
        assert "not confirmed" in resp.json()["detail"].lower()

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_unconfirm_finished_plan_rejected(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """Un-confirming a finished plan → 409 (must reopen first)."""
        mock_gen.return_value = _fake_day_with_ingredients([("rice", 100)])
        plan_resp = await client.post(
            "/api/plan?days=1", headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)

        resp = await client.post(
            f"/api/plan/{plan_id}/unconfirm", headers=auth_headers
        )
        assert resp.status_code == 409
        assert "reopen" in resp.json()["detail"].lower()

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_unconfirm_with_cooked_meal_rejected(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """Cooked meals block un-confirm — user must uncook first."""
        await client.put(
            "/api/fridge", headers=auth_headers,
            json=[{"name": "rice", "quantity_grams": 200}],
        )
        mock_gen.return_value = _fake_day_with_ingredients([("rice", 100)])

        plan_resp = await client.post(
            "/api/plan?days=1", headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        meals = (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()
        await client.post(
            f"/api/plan/{plan_id}/meals/{meals[0]['id']}/cook", headers=auth_headers
        )

        resp = await client.post(
            f"/api/plan/{plan_id}/unconfirm", headers=auth_headers
        )
        assert resp.status_code == 409
        assert "uncook" in resp.json()["detail"].lower()

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_unconfirm_after_uncook_succeeds(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """confirm → cook → uncook → unconfirm should work — uncook clears the gate."""
        await client.put(
            "/api/fridge", headers=auth_headers,
            json=[{"name": "rice", "quantity_grams": 200}],
        )
        mock_gen.return_value = _fake_day_with_ingredients([("rice", 100)])

        plan_resp = await client.post(
            "/api/plan?days=1", headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        meals = (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()
        meal_id = meals[0]["id"]
        await client.post(f"/api/plan/{plan_id}/meals/{meal_id}/cook", headers=auth_headers)
        await client.post(f"/api/plan/{plan_id}/meals/{meal_id}/uncook", headers=auth_headers)

        resp = await client.post(
            f"/api/plan/{plan_id}/unconfirm", headers=auth_headers
        )
        assert resp.status_code == 200
        # Fridge fully restored
        fridge = resp.json()
        assert next(x for x in fridge if x["name"] == "rice")["quantity_grams"] == 200

    async def test_unconfirm_nonexistent_404(
        self, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        resp = await client.post("/api/plan/99999/unconfirm", headers=auth_headers)
        assert resp.status_code == 404

    async def test_unconfirm_other_users_plan_404(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession,
    ) -> None:
        """Another user's plan must surface as 404, not 403 (no enumeration)."""
        other = User(
            email="other@test.com",
            normalized_email=normalize_email("other@test.com"),
            hashed_password="x",
        )
        db_session.add(other)
        await db_session.flush()

        assert other.id is not None and other.household_id is not None
        plan = MealPlan(
            household_id=other.household_id, created_by_user_id=other.id,
            days=1, meals_per_day=1, people_count=2,
            request_json="{}", response_json='{"plan_id":null,"days":[],"shopping_list":[]}',
            confirmed_at=datetime.now(UTC),
        )
        db_session.add(plan)
        await db_session.flush()

        resp = await client.post(
            f"/api/plan/{plan.id}/unconfirm", headers=auth_headers
        )
        assert resp.status_code == 404


class TestReopenPlan:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_reopen_plans_on_the_fridge_again(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        await client.put(
            "/api/fridge", headers=auth_headers,
            json=[{"name": "chicken", "quantity_grams": 500}],
        )
        mock_gen.return_value = _fake_day_with_ingredients([("chicken", 300)])

        plan_resp = await client.post(
            "/api/plan?days=1", headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)

        reopen_resp = await client.post(
            f"/api/plan/{plan_id}/reopen", headers=auth_headers
        )
        assert reopen_resp.status_code == 200
        assert [(x["quantity_grams"], x["planned_grams"]) for x in reopen_resp.json()] == [(500, 300)]

        # Plan back in catalog with finished_at cleared
        list_resp = await client.get("/api/plan", headers=auth_headers)
        plan_summary = next(p for p in list_resp.json() if p["id"] == plan_id)
        assert plan_summary["finished_at"] is None
        assert plan_summary["status"] == "planned"  # 0 cooked / 1 total

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_reopen_with_all_cooked_no_fridge_change(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """A reopen gives no food back for the meals cooked before the finish."""
        await client.put(
            "/api/fridge", headers=auth_headers,
            json=[{"name": "rice", "quantity_grams": 300}],
        )
        mock_gen.return_value = _fake_day_with_ingredients([("rice", 100)])

        plan_resp = await client.post(
            "/api/plan?days=1", headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        meals = (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()
        await client.post(
            f"/api/plan/{plan_id}/meals/{meals[0]['id']}/cook", headers=auth_headers
        )
        await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        post_finish = (await client.get("/api/fridge", headers=auth_headers)).json()
        rice_after_finish = next(x for x in post_finish if x["name"] == "rice")["quantity_grams"]

        reopen_resp = await client.post(
            f"/api/plan/{plan_id}/reopen", headers=auth_headers
        )
        assert reopen_resp.status_code == 200
        rice_after_reopen = next(
            x for x in reopen_resp.json() if x["name"] == "rice"
        )["quantity_grams"]
        assert rice_after_reopen == rice_after_finish

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_reopen_unfinished_plan_rejected(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """Reopening a plan that was never finished → 409."""
        mock_gen.return_value = _fake_day_with_ingredients([("rice", 100)])
        plan_resp = await client.post(
            "/api/plan?days=1", headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        resp = await client.post(
            f"/api/plan/{plan_id}/reopen", headers=auth_headers
        )
        assert resp.status_code == 409
        assert "not finished" in resp.json()["detail"].lower()

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_reopen_with_too_little_food_puts_the_rest_on_the_list(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """The food was eaten between finish and reopen: no refusal, the shopping
        list says what is missing. One food in two lines counts together."""
        await client.put(
            "/api/fridge", headers=auth_headers,
            json=[{"name": "chicken", "quantity_grams": 500}],
        )
        mock_gen.return_value = _fake_day_with_ingredients([("chicken", 200), ("chicken", 100)])

        plan_resp = await client.post(
            "/api/plan?days=1", headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        plan_id = plan_resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        await client.put(
            "/api/fridge", headers=auth_headers,
            json=[{"name": "chicken", "quantity_grams": 250}],
        )

        resp = await client.post(
            f"/api/plan/{plan_id}/reopen", headers=auth_headers
        )

        assert resp.status_code == 200
        assert [(x["quantity_grams"], x["planned_grams"]) for x in resp.json()] == [(250, 250)]
        items = (await client.get("/api/shopping", headers=auth_headers)).json()["items"]
        assert [(i["name"], i["quantity_grams"]) for i in items] == [("chicken", 50)]

    async def test_reopen_nonexistent_404(
        self, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        resp = await client.post("/api/plan/99999/reopen", headers=auth_headers)
        assert resp.status_code == 404

    async def test_reopen_other_users_plan_404(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession,
    ) -> None:
        other = User(
            email="other2@test.com",
            normalized_email=normalize_email("other2@test.com"),
            hashed_password="x",
        )
        db_session.add(other)
        await db_session.flush()

        assert other.id is not None and other.household_id is not None
        plan = MealPlan(
            household_id=other.household_id, created_by_user_id=other.id,
            days=1, meals_per_day=1, people_count=2,
            request_json="{}", response_json='{"plan_id":null,"days":[],"shopping_list":[]}',
            confirmed_at=datetime.now(UTC), finished_at=datetime.now(UTC),
        )
        db_session.add(plan)
        await db_session.flush()

        resp = await client.post(
            f"/api/plan/{plan.id}/reopen", headers=auth_headers
        )
        assert resp.status_code == 404
