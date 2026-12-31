"""Calendar scheduling: MealPlan.start_date across generation, confirm, reschedule.

Day N (1-based) of a plan maps to start_date + (N - 1). start_date is nullable
(NULL = unscheduled); it's a column stamped onto MealPlanResponse/MealPlanSummary
on read, never persisted inside response_json.
"""
import json
from datetime import date
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.email_normalize import normalize_email
from app.core.meal_types import MealType
from app.models.db_models import MealEntry, MealPlan, User
from app.models.plan_models import (
    IngredientAmount,
    LeftoverRef,
    MealPlanResponse,
    PlannedMeal,
    SingleDayResponse,
)


def _fake_day(num_meals: int = 1) -> SingleDayResponse:
    meal_types: list[MealType] = [
        MealType.SAVORY_BREAKFAST,
        MealType.LIGHT_LUNCH,
        MealType.HOT_DINNER,
    ]
    meals = [
        PlannedMeal(
            name=f"Test Meal {i + 1}",
            meal_type=meal_types[i % len(meal_types)],
            ingredients=[IngredientAmount(name="chicken breast", quantity_grams=200)],
            steps=["Cook it"],
        )
        for i in range(num_meals)
    ]
    return SingleDayResponse(meals=meals)


async def _create_plan(
    client: AsyncClient,
    *,
    days: int = 1,
    start_date: str | None = None,
    meals_per_day: int = 1,
) -> Response:
    """Generate a plan (LLM mocked). Optional start_date query param."""
    url = f"/api/plan?days={days}"
    if start_date is not None:
        url += f"&start_date={start_date}"
    with patch(
        "app.services.plan_service.generate_single_day",
        new_callable=AsyncMock,
        return_value=_fake_day(meals_per_day),
    ):
        resp = await client.post(
            url, json={"meals_per_day": meals_per_day, "people_count": 2}
        )
    return resp


class TestStartDateAtGeneration:
    async def test_start_date_persisted_and_echoed(self, client: AsyncClient) -> None:
        resp = await _create_plan(client, start_date="2026-08-01")
        assert resp.status_code == 200
        assert resp.json()["start_date"] == "2026-08-01"

        # And it round-trips on the detail read (stamped from the column).
        plan_id = resp.json()["plan_id"]
        detail = await client.get(f"/api/plan/{plan_id}")
        assert detail.status_code == 200
        assert detail.json()["start_date"] == "2026-08-01"

    async def test_a_plan_says_for_how_many_people_it_is(self, client: AsyncClient, db_session: AsyncSession) -> None:
        plan_id = (await _create_plan(client)).json()["plan_id"]
        assert (await client.get(f"/api/plan/{plan_id}")).json()["people_count"] == 2
        # From the row: the stored answer keeps no second copy that could differ.
        plan = await db_session.get(MealPlan, plan_id)
        assert plan is not None and json.loads(plan.response_json)["people_count"] is None

    async def test_no_start_date_is_null(self, client: AsyncClient) -> None:
        resp = await _create_plan(client)
        assert resp.status_code == 200
        assert resp.json()["start_date"] is None

        plan_id = resp.json()["plan_id"]
        detail = await client.get(f"/api/plan/{plan_id}")
        assert detail.json()["start_date"] is None

    async def test_bogus_year_rejected_before_generation(self, client: AsyncClient) -> None:
        # Too far past and too far future both 422 — and fail fast (no LLM call).
        past = await _create_plan(client, start_date="1999-01-01")
        assert past.status_code == 422
        future = await _create_plan(client, start_date="9999-01-01")
        assert future.status_code == 422


class TestStartDateAtConfirm:
    async def test_confirm_body_overrides_generation_date(self, client: AsyncClient) -> None:
        resp = await _create_plan(client, start_date="2026-08-01")
        plan_id = resp.json()["plan_id"]

        confirm = await client.post(
            f"/api/plan/{plan_id}/confirm", json={"start_date": "2026-09-15"}
        )
        assert confirm.status_code == 200

        detail = await client.get(f"/api/plan/{plan_id}")
        assert detail.json()["start_date"] == "2026-09-15"

    async def test_confirm_without_body_keeps_generation_date(self, client: AsyncClient) -> None:
        # Backward-compat: the existing frontend confirms with no body.
        resp = await _create_plan(client, start_date="2026-08-01")
        plan_id = resp.json()["plan_id"]

        confirm = await client.post(f"/api/plan/{plan_id}/confirm")
        assert confirm.status_code == 200

        detail = await client.get(f"/api/plan/{plan_id}")
        assert detail.json()["start_date"] == "2026-08-01"

    async def test_confirm_can_set_date_on_unscheduled_plan(self, client: AsyncClient) -> None:
        resp = await _create_plan(client)  # no date at generation
        plan_id = resp.json()["plan_id"]

        await client.post(f"/api/plan/{plan_id}/confirm", json={"start_date": "2026-10-05"})

        detail = await client.get(f"/api/plan/{plan_id}")
        assert detail.json()["start_date"] == "2026-10-05"

    async def test_confirm_bogus_date_422(self, client: AsyncClient) -> None:
        resp = await _create_plan(client)
        plan_id = resp.json()["plan_id"]
        confirm = await client.post(
            f"/api/plan/{plan_id}/confirm", json={"start_date": "1999-01-01"}
        )
        assert confirm.status_code == 422


class TestStartDateInCatalog:
    async def test_summary_exposes_start_date(self, client: AsyncClient) -> None:
        resp = await _create_plan(client, start_date="2026-08-01")
        plan_id = resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm")

        listing = await client.get("/api/plan")
        assert listing.status_code == 200
        plans = listing.json()
        assert len(plans) == 1
        assert plans[0]["start_date"] == "2026-08-01"

    async def test_legacy_plan_row_reads_null(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        # A plan row written without start_date (mirrors every pre-migration
        # plan) must read back as null, not error.
        assert test_user.id is not None
        assert test_user.household_id is not None
        plan = MealPlan(
            household_id=test_user.household_id,
            created_by_user_id=test_user.id,
            days=1,
            meals_per_day=1,
            people_count=1,
            request_json="{}",
            response_json='{"plan_id": null, "days": [], "shopping_list": []}',
        )
        db_session.add(plan)
        await db_session.flush()

        detail = await client.get(f"/api/plan/{plan.id}")
        assert detail.status_code == 200
        assert detail.json()["start_date"] is None


class TestReschedule:
    async def test_reschedule_sets_then_clears(self, client: AsyncClient) -> None:
        resp = await _create_plan(client, start_date="2026-08-01")
        plan_id = resp.json()["plan_id"]

        # Move it.
        moved = await client.patch(
            f"/api/plan/{plan_id}", json={"start_date": "2026-08-20"}
        )
        assert moved.status_code == 200
        assert moved.json() == {"plan_id": plan_id, "start_date": "2026-08-20"}
        detail = await client.get(f"/api/plan/{plan_id}")
        assert detail.json()["start_date"] == "2026-08-20"

        # Clear it (unschedule).
        cleared = await client.patch(f"/api/plan/{plan_id}", json={"start_date": None})
        assert cleared.status_code == 200
        assert cleared.json()["start_date"] is None
        detail = await client.get(f"/api/plan/{plan_id}")
        assert detail.json()["start_date"] is None

    async def test_reschedule_bogus_date_422(self, client: AsyncClient) -> None:
        resp = await _create_plan(client)
        plan_id = resp.json()["plan_id"]
        bad = await client.patch(f"/api/plan/{plan_id}", json={"start_date": "9999-01-01"})
        assert bad.status_code == 422

    async def test_reschedule_missing_plan_404(self, client: AsyncClient) -> None:
        resp = await client.patch("/api/plan/99999", json={"start_date": "2026-08-01"})
        assert resp.status_code == 404

    async def test_reschedule_rejects_cross_user(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        from app.api.deps import get_current_user
        from app.core.security import get_password_hash
        from app.main import app

        resp = await _create_plan(client, start_date="2026-08-01")
        plan_id = resp.json()["plan_id"]

        user_b = User(
            email="userb-sched@test.com",
            normalized_email=normalize_email("userb-sched@test.com"),
            hashed_password=get_password_hash("x"),
        )
        db_session.add(user_b)
        await db_session.flush()

        async def override_as_user_b() -> User:
            return user_b

        original = app.dependency_overrides[get_current_user]
        app.dependency_overrides[get_current_user] = override_as_user_b
        try:
            resp_b = await client.patch(
                f"/api/plan/{plan_id}", json={"start_date": "2026-09-01"}
            )
            assert resp_b.status_code == 404
        finally:
            app.dependency_overrides[get_current_user] = original

        # Owner's date is untouched.
        detail = await client.get(f"/api/plan/{plan_id}")
        assert detail.json()["start_date"] == "2026-08-01"


class TestStartDateThroughRegenerate:
    """Regenerate must carry start_date through like every other read — the
    column-only value is stamped onto the response, not read from response_json.
    """

    @patch("app.api.plan.generate_partial_day", new_callable=AsyncMock)
    async def test_partial_regenerate_preserves_start_date(
        self, mock_partial: AsyncMock, client: AsyncClient
    ) -> None:
        resp = await _create_plan(client, start_date="2026-08-01", meals_per_day=2)
        plan_id = resp.json()["plan_id"]
        assert resp.json()["start_date"] == "2026-08-01"

        # Freeze meal 0, regenerate meal 1 (partial path).
        mock_partial.return_value = SingleDayResponse(
            meals=[
                PlannedMeal(
                    name="Regenerated Meal",
                    meal_type=MealType.HOT_DINNER,
                    ingredients=[IngredientAmount(name="tofu", quantity_grams=250)],
                    steps=["Fry"],
                )
            ]
        )
        regen = await client.post(
            f"/api/plan/{plan_id}/regenerate",
            json={"frozen_meals": [{"day_index": 0, "meal_index": 0}]},
        )
        assert regen.status_code == 200
        assert regen.json()["start_date"] == "2026-08-01"
        assert mock_partial.await_args is not None
        assert mock_partial.await_args.args[0].first_day == date(2026, 8, 1)

    @pytest.mark.parametrize(("picked", "days"), [(None, (1, 2)), ("2026-08-08", (8, 9))])
    @patch("app.api.plan.generate_partial_day", new_callable=AsyncMock)
    async def test_new_meals_are_made_for_the_days_picked(
        self, one_day: AsyncMock, client: AsyncClient, picked: str | None, days: tuple[int, int],
    ) -> None:
        """The form keeps a new date of a draft to itself until Confirm."""
        plan = (await _create_plan(client, days=2, start_date="2026-08-01")).json()
        one_day.side_effect = lambda *_a, **_kw: _fake_day(1)
        regen = await client.post(f"/api/plan/{plan['plan_id']}/regenerate", json={"start_date": picked})
        assert regen.status_code == 200, regen.text
        assert [call.args[0].first_day.day for call in one_day.await_args_list] == list(days)
        assert regen.json()["start_date"] == "2026-08-01"
        too_far = await client.post(f"/api/plan/{plan['plan_id']}/regenerate", json={"start_date": "9999-12-31"})
        assert too_far.status_code == 422

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_every_day_knows_its_date(self, one_day: AsyncMock, client: AsyncClient) -> None:
        one_day.return_value = SingleDayResponse(meals=[
            PlannedMeal(name="Tofu", meal_type=MealType.HOT_DINNER, ingredients=[IngredientAmount(name="tofu", quantity_grams=250)], steps=["Fry"]),
        ])
        resp = await client.post("/api/plan?days=2&start_date=2026-08-01", json={"meals_per_day": 1, "people_count": 2})
        assert resp.status_code == 200, resp.text
        assert sorted(call.args[0].first_day for call in one_day.await_args_list) == [date(2026, 8, 1), date(2026, 8, 2)]

    @patch("app.api.plan.generate_partial_day", new_callable=AsyncMock)
    async def test_a_move_made_while_the_meals_are_made_stays(
        self, mock_partial: AsyncMock, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        resp = await _create_plan(client, start_date="2026-08-01", meals_per_day=2)
        plan_id = resp.json()["plan_id"]

        async def moved_meanwhile(*_: object, **__: object) -> SingleDayResponse:
            # Plain SQL: another request has its own session, so this one's
            # loaded plan does not hear of the move.
            await db_session.execute(
                text("UPDATE mealplan SET start_date = '2026-08-08' WHERE id = :id"), {"id": plan_id}
            )
            return SingleDayResponse(
                meals=[
                    PlannedMeal(
                        name="Regenerated Meal",
                        meal_type=MealType.HOT_DINNER,
                        ingredients=[IngredientAmount(name="tofu", quantity_grams=250)],
                        steps=["Fry"],
                    )
                ]
            )

        mock_partial.side_effect = moved_meanwhile
        regen = await client.post(
            f"/api/plan/{plan_id}/regenerate",
            json={"frozen_meals": [{"day_index": 0, "meal_index": 0}]},
        )
        assert regen.status_code == 200
        assert regen.json()["start_date"] == "2026-08-08"

    async def test_all_frozen_regenerate_answers_with_the_same_plan(self, client: AsyncClient) -> None:
        # response_json is stored before the plan has an id. The planner shows
        # this answer, and without the id its Confirm button did nothing.
        created = (await _create_plan(client, start_date="2026-08-01", meals_per_day=1)).json()
        regen = await client.post(
            f"/api/plan/{created['plan_id']}/regenerate",
            json={"frozen_meals": [{"day_index": 0, "meal_index": 0}]},
        )
        assert regen.json() == created

    async def test_all_frozen_regenerate_preserves_start_date(self, client: AsyncClient) -> None:
        # All meals frozen → the early-return path (no LLM call).
        resp = await _create_plan(client, start_date="2026-08-01", meals_per_day=1)
        plan_id = resp.json()["plan_id"]
        regen = await client.post(
            f"/api/plan/{plan_id}/regenerate",
            json={"frozen_meals": [{"day_index": 0, "meal_index": 0}]},
        )
        assert regen.status_code == 200
        assert regen.json()["start_date"] == "2026-08-01"


class TestCalendar:
    """GET /plan/calendar — confirmed, scheduled plans and the user's own dated
    drafts overlapping a window, expanded into per-day cells."""

    async def _confirmed_scheduled(
        self, client: AsyncClient, *, start_date: str, days: int = 1, meals_per_day: int = 1
    ) -> int:
        resp = await _create_plan(
            client, days=days, start_date=start_date, meals_per_day=meals_per_day
        )
        plan_id: int = resp.json()["plan_id"]
        confirm = await client.post(f"/api/plan/{plan_id}/confirm", json={})
        assert confirm.status_code == 200
        return plan_id

    async def test_empty_window(self, client: AsyncClient) -> None:
        resp = await client.get("/api/plan/calendar?from=2026-08-01&to=2026-08-31")
        assert resp.status_code == 200
        assert resp.json() == {"plans": []}

    async def test_scheduled_plan_expanded_with_dates_and_meals(self, client: AsyncClient) -> None:
        plan_id = await self._confirmed_scheduled(
            client, start_date="2026-08-10", days=2, meals_per_day=1
        )
        resp = await client.get("/api/plan/calendar?from=2026-08-01&to=2026-08-31")
        assert resp.status_code == 200
        plans = resp.json()["plans"]
        assert len(plans) == 1
        p = plans[0]
        assert p["plan_id"] == plan_id
        assert p["start_date"] == "2026-08-10"
        # Day N maps to start_date + (N-1).
        assert [d["date"] for d in p["days"]] == ["2026-08-10", "2026-08-11"]
        assert [d["day_index"] for d in p["days"]] == [1, 2]
        assert len(p["days"][0]["meals"]) == 1  # populated from confirmed entries
        assert p["status"] in ("planned", "active", "cooked", "finished")

    async def test_excludes_plan_outside_window(self, client: AsyncClient) -> None:
        await self._confirmed_scheduled(client, start_date="2026-09-15", days=1)
        resp = await client.get("/api/plan/calendar?from=2026-08-01&to=2026-08-31")
        assert resp.json()["plans"] == []

    async def test_includes_plan_spanning_into_window(self, client: AsyncClient) -> None:
        # A 3-day plan starting Jul 30 covers Jul 30/31 + Aug 1 → overlaps August.
        plan_id = await self._confirmed_scheduled(client, start_date="2026-07-30", days=3)
        resp = await client.get("/api/plan/calendar?from=2026-08-01&to=2026-08-31")
        plans = resp.json()["plans"]
        assert len(plans) == 1
        assert plans[0]["plan_id"] == plan_id

    async def test_excludes_plan_ending_before_window(self, client: AsyncClient) -> None:
        # A plan entirely in the [from-7, from-1] pre-window band: its start_date
        # passes the coarse SQL prefilter, but its span ends before `from`, so the
        # exact overlap re-check must drop it (no phantom entries in the list).
        await self._confirmed_scheduled(client, start_date="2026-08-02", days=1)
        resp = await client.get("/api/plan/calendar?from=2026-08-08&to=2026-08-31")
        assert resp.json()["plans"] == []

    async def test_excludes_unscheduled_plan(self, client: AsyncClient) -> None:
        # Confirmed but no start_date → never on the calendar.
        resp = await _create_plan(client, days=1)
        plan_id = resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", json={})
        cal = await client.get("/api/plan/calendar?from=2026-01-01&to=2026-03-01")
        assert cal.json()["plans"] == []

    async def test_includes_own_dated_draft(self, client: AsyncClient) -> None:
        # Was test_excludes_unconfirmed_plan: drafts joined the calendar in B1.
        resp = await _create_plan(client, days=2, start_date="2026-08-10")  # not confirmed
        plan_id = resp.json()["plan_id"]
        cal = await client.get("/api/plan/calendar?from=2026-08-01&to=2026-08-31")
        [p] = cal.json()["plans"]
        assert (p["plan_id"], p["status"]) == (plan_id, "draft")
        assert [d["date"] for d in p["days"]] == ["2026-08-10", "2026-08-11"]
        # No meal entries before confirm: the names come from the stored plan.
        assert [[m["name"] for m in d["meals"]] for d in p["days"]] == [
            ["Test Meal 1"],
            ["Test Meal 1"],
        ]

    async def test_undated_draft_is_listed_but_not_on_the_calendar(
        self, client: AsyncClient
    ) -> None:
        resp = await _create_plan(client, days=1)  # no start_date, not confirmed
        plan_id = resp.json()["plan_id"]
        listing = await client.get("/api/plan")
        assert [(p["id"], p["status"]) for p in listing.json()] == [(plan_id, "draft")]
        cal = await client.get("/api/plan/calendar?from=2026-01-01&to=2026-03-01")
        assert cal.json()["plans"] == []

    async def test_draft_leftover_carries_its_source(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        # The draft path reads LeftoverRef (0-based) off response_json, the
        # confirmed path the 1-based entry columns: both must say day 1.
        assert test_user.id is not None and test_user.household_id is not None
        response = MealPlanResponse(
            plan_id=None,
            days=[
                SingleDayResponse(meals=[
                    PlannedMeal(
                        name="Sunday Roast",
                        meal_type=MealType.HOT_DINNER,
                        ingredients=[IngredientAmount(name="beef", quantity_grams=500)],
                        steps=["Roast it"],
                    )
                ]),
                SingleDayResponse(meals=[
                    PlannedMeal(
                        name="Roast leftovers",
                        meal_type=MealType.HOT_DINNER,
                        ingredients=[],
                        steps=["Reheat"],
                        leftover_of=LeftoverRef(day_index=0, meal_index=0),
                    )
                ]),
            ],
            shopping_list=[],
        )
        plan = MealPlan(
            household_id=test_user.household_id,
            created_by_user_id=test_user.id,
            days=2,
            meals_per_day=1,
            people_count=1,
            start_date=date(2026, 8, 1),
            request_json="{}",
            response_json=response.model_dump_json(),
        )
        db_session.add(plan)
        await db_session.flush()

        cal = await client.get("/api/plan/calendar?from=2026-08-01&to=2026-08-07")
        [p] = cal.json()["plans"]
        leftover = p["days"][1]["meals"][0]
        assert leftover["is_leftover"] is True
        assert leftover["source_date"] == "2026-08-01"
        assert leftover["source_name"] == "Sunday Roast"
        assert p["days"][0]["meals"][0]["is_leftover"] is False

    async def test_unreadable_draft_shows_without_meals(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        assert test_user.id is not None and test_user.household_id is not None
        plan = MealPlan(
            household_id=test_user.household_id,
            created_by_user_id=test_user.id,
            days=1,
            meals_per_day=1,
            people_count=1,
            start_date=date(2026, 8, 1),
            request_json="{}",
            response_json="{}",
        )
        db_session.add(plan)
        await db_session.flush()

        cal = await client.get("/api/plan/calendar?from=2026-08-01&to=2026-08-07")
        assert cal.status_code == 200
        [p] = cal.json()["plans"]
        assert p["status"] == "draft"
        assert p["days"][0]["meals"] == []

    async def test_range_validation(self, client: AsyncClient) -> None:
        inverted = await client.get("/api/plan/calendar?from=2026-08-31&to=2026-08-01")
        assert inverted.status_code == 422
        too_wide = await client.get("/api/plan/calendar?from=2026-01-01&to=2026-12-31")
        assert too_wide.status_code == 422

    async def test_scoped_to_current_user(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        from app.api.deps import get_current_user
        from app.core.security import get_password_hash
        from app.main import app

        await self._confirmed_scheduled(client, start_date="2026-08-10", days=1)

        other = User(
            email="cal-other@test.com",
            normalized_email=normalize_email("cal-other@test.com"),
            hashed_password=get_password_hash("x"),
        )
        db_session.add(other)
        await db_session.flush()

        async def as_other() -> User:
            return other

        original = app.dependency_overrides[get_current_user]
        app.dependency_overrides[get_current_user] = as_other
        try:
            resp = await client.get("/api/plan/calendar?from=2026-08-01&to=2026-08-31")
            assert resp.json()["plans"] == []  # other user sees nothing
        finally:
            app.dependency_overrides[get_current_user] = original


class TestCalendarMealShape:
    """GET /api/plan/calendar returns objects per meal, not bare name strings.

    No test previously asserted the shape of `meals` at all — which is exactly
    the gap that lets a frontend `.join()` over objects render "[object Object]"
    with no type error and no test failure.
    """

    async def test_ordinary_meals_are_plain_objects(
        self, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        resp = await _create_plan(client, days=1, start_date="2026-08-01")
        plan_id = resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        cal = await client.get(
            "/api/plan/calendar?from=2026-08-01&to=2026-08-07", headers=auth_headers,
        )
        assert cal.status_code == 200
        meals = cal.json()["plans"][0]["days"][0]["meals"]
        assert meals, "expected at least one meal on day 1"
        m = meals[0]
        assert isinstance(m, dict)
        assert isinstance(m["name"], str) and m["name"]
        assert m["is_leftover"] is False
        assert m["source_date"] is None
        assert m["source_name"] is None

    async def test_leftover_meal_carries_resolved_provenance(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession,
    ) -> None:
        """source_date is resolved SERVER-side from the plan's start_date and the
        1-based projection column. The client cannot derive it — the source day
        can fall outside the rendered window."""
        resp = await _create_plan(client, days=2, start_date="2026-08-01")
        plan_id = resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        # Mark day 2's meal as leftovers of day 1's, directly on the projection
        # (the calendar reads these columns, never meal_json).
        entry = (
            await db_session.execute(
                select(MealEntry).where(
                    MealEntry.meal_plan_id == plan_id,
                    MealEntry.day_index == 2,
                    MealEntry.meal_index == 1,
                )
            )
        ).scalars().one()
        entry.leftover_of_day_index = 1
        entry.leftover_of_meal_index = 1
        entry.leftover_source_name = "Sunday Roast"
        db_session.add(entry)
        await db_session.commit()

        cal = await client.get(
            "/api/plan/calendar?from=2026-08-01&to=2026-08-07", headers=auth_headers,
        )
        assert cal.status_code == 200
        days = cal.json()["plans"][0]["days"]
        leftover = days[1]["meals"][0]
        assert leftover["is_leftover"] is True
        assert leftover["source_name"] == "Sunday Roast"
        # Plan starts 2026-08-01; source is 1-based day 1 → 2026-08-01.
        assert leftover["source_date"] == "2026-08-01"
        # Day 1's own meal is unaffected.
        assert days[0]["meals"][0]["is_leftover"] is False

    async def test_missing_source_name_degrades_without_failing(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession,
    ) -> None:
        """A link with no stored source name must still render as a leftover
        rather than 500 the whole calendar."""
        resp = await _create_plan(client, days=2, start_date="2026-08-01")
        plan_id = resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        entry = (
            await db_session.execute(
                select(MealEntry).where(
                    MealEntry.meal_plan_id == plan_id,
                    MealEntry.day_index == 2,
                    MealEntry.meal_index == 1,
                )
            )
        ).scalars().one()
        entry.leftover_of_day_index = 1
        entry.leftover_of_meal_index = 1
        entry.leftover_source_name = None
        db_session.add(entry)
        await db_session.commit()

        cal = await client.get(
            "/api/plan/calendar?from=2026-08-01&to=2026-08-07", headers=auth_headers,
        )
        assert cal.status_code == 200
        leftover = cal.json()["plans"][0]["days"][1]["meals"][0]
        assert leftover["is_leftover"] is True
        assert leftover["source_name"] is None
        assert leftover["source_date"] == "2026-08-01"

    async def test_each_meal_carries_its_type_and_whether_it_was_cooked(
        self, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        """B10: a chip per meal shows its slot and its own status, so both come
        per meal. The plan's status alone cannot say WHICH meals are cooked."""
        resp = await _create_plan(client, days=1, start_date="2026-08-01", meals_per_day=2)
        plan_id = resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        entries = (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()
        first = next(e for e in entries if e["meal_index"] == 1)
        cooked = await client.post(
            f"/api/plan/{plan_id}/meals/{first['id']}/cook", headers=auth_headers,
        )
        assert cooked.status_code == 200

        cal = await client.get(
            "/api/plan/calendar?from=2026-08-01&to=2026-08-07", headers=auth_headers,
        )
        [p] = cal.json()["plans"]
        assert p["status"] == "active"
        meals = p["days"][0]["meals"]
        assert [(m["meal_type"], m["cooked"]) for m in meals] == [
            ("savory_breakfast", True),
            ("light_lunch", False),
        ]

    async def test_each_meal_names_its_own_slot_index_across_a_gap(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession,
    ) -> None:
        """A chip opens plan.days[d].meals[meal_index - 1], so it must carry the
        entry's own meal_index, not its position in the day: with meal 2 gone,
        the third meal is still meal 3."""
        resp = await _create_plan(client, days=1, start_date="2026-08-01", meals_per_day=3)
        plan_id = resp.json()["plan_id"]
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        middle = (
            await db_session.execute(
                select(MealEntry).where(
                    MealEntry.meal_plan_id == plan_id,
                    MealEntry.day_index == 1,
                    MealEntry.meal_index == 2,
                )
            )
        ).scalars().one()
        await db_session.delete(middle)
        await db_session.commit()

        cal = await client.get(
            "/api/plan/calendar?from=2026-08-01&to=2026-08-07", headers=auth_headers,
        )
        assert cal.status_code == 200
        meals = cal.json()["plans"][0]["days"][0]["meals"]
        assert [m["meal_index"] for m in meals] == [1, 3]

    async def test_draft_meals_carry_their_type_and_are_never_cooked(
        self, client: AsyncClient,
    ) -> None:
        # A draft has no entries, so the type comes from the stored plan.
        await _create_plan(client, days=1, start_date="2026-08-01", meals_per_day=2)
        cal = await client.get("/api/plan/calendar?from=2026-08-01&to=2026-08-07")
        [p] = cal.json()["plans"]
        assert p["status"] == "draft"
        assert [
            (m["meal_index"], m["meal_type"], m["cooked"]) for m in p["days"][0]["meals"]
        ] == [
            (1, "savory_breakfast", False),
            (2, "light_lunch", False),
        ]
