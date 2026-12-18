"""The finish screen (B7): a preview of what finishing does, and its answers
about food past its date applied in the finish's own transaction."""

import json
from datetime import date, timedelta
from typing import Any
from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.db_models import MealEntry, User, WasteRecord
from app.models.plan_models import PastDateAnswer, StockItemDTO
from app.services.plan_service import STILL_FINE_EXTENSION_DAYS, apply_past_date_answers
from tests.test_past_dated_stock import _day

TODAY = date.today()
PAST = (TODAY - timedelta(days=3)).isoformat()
FAR = (TODAY + timedelta(days=30)).isoformat()
PUSHED = (TODAY + timedelta(days=STILL_FINE_EXTENSION_DAYS)).isoformat()


async def _make_plan(
    client: AsyncClient, headers: dict[str, str], mock_gen: AsyncMock, db_session: AsyncSession,
) -> int:
    """A confirmed plan whose one uncooked meal took yogurt (best before) and
    milk (use by) while they were in date, now past it, beside a fridge that
    also holds cheese past its date and food still in date."""
    resp = await client.put("/api/fridge", headers=headers, json=[
        {"name": "Yogurt", "quantity_grams": 300, "expiration_date": FAR, "date_kind": "best_before"},
        {"name": "milk", "quantity_grams": 200, "expiration_date": FAR, "date_kind": "use_by"},
        {"name": "cheese", "quantity_grams": 100, "expiration_date": PAST, "date_kind": "best_before"},
        {"name": "rice", "quantity_grams": 500},
    ])
    assert resp.status_code == 200, resp.text
    mock_gen.return_value = _day("Yogurt", "milk")
    plan = await client.post(
        "/api/plan?days=1", headers=headers, json={"meals_per_day": 1, "people_count": 2}
    )
    plan_id: int = plan.json()["plan_id"]
    assert (await client.post(f"/api/plan/{plan_id}/confirm", headers=headers)).status_code == 200

    # The week went by: what the meal took is past its date now. Finishing puts
    # it back with that date, so it is past-dated only AFTER the finish.
    entries = (
        await db_session.execute(select(MealEntry).where(col(MealEntry.meal_plan_id) == plan_id))
    ).scalars().all()
    for entry in entries:
        batches = json.loads(entry.consumed_snapshot_json or "[]")
        for batch in batches:
            batch["expiration_date"] = PAST
        entry.consumed_snapshot_json = json.dumps(batches)
        db_session.add(entry)
    await db_session.flush()
    return plan_id


async def _fridge(client: AsyncClient, headers: dict[str, str]) -> set[tuple[str, float, str | None, str | None]]:
    items: list[dict[str, Any]] = (await client.get("/api/fridge", headers=headers)).json()
    return {(i["name"], i["quantity_grams"], i["expiration_date"], i["date_kind"]) for i in items}


async def _waste(db_session: AsyncSession, user: User) -> set[tuple[str, str, str | None, str | None, str]]:
    rows = (
        await db_session.execute(select(WasteRecord).where(col(WasteRecord.user_id) == user.id))
    ).scalars().all()
    return {
        (r.name, r.reason, r.expiration_date.isoformat() if r.expiration_date else None, r.date_kind, r.source)
        for r in rows
    }


async def _waste_tracking(client: AsyncClient, headers: dict[str, str], on: bool) -> None:
    resp = await client.patch("/api/users", headers=headers, json={"waste_tracking_enabled": on})
    assert resp.status_code == 200, resp.text


class TestPreview:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_lists_the_food_that_comes_back_past_its_date(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        before = await _fridge(client, auth_headers)

        resp = await client.get(f"/api/plan/{plan_id}/finish/preview", headers=auth_headers)

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["returned_meals"] == 1
        # The returned food is in it, though the fridge holds none of it past
        # its date yet; the in-date and undated food is not.
        assert {(i["name"], i["quantity_grams"], i["expiration_date"], i["date_kind"]) for i in body["past_date"]} == {
            ("Yogurt", 100, PAST, "best_before"),
            ("milk", 100, PAST, "use_by"),
            ("cheese", 100, PAST, "best_before"),
        }
        # A preview: nothing moved, nothing finished.
        assert await _fridge(client, auth_headers) == before
        plans = (await client.get("/api/plan", headers=auth_headers)).json()
        assert next(p for p in plans if p["id"] == plan_id)["finished_at"] is None

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_refuses_a_draft_and_a_finished_plan(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        mock_gen.return_value = _day("rice")
        plan = await client.post(
            "/api/plan?days=1", headers=auth_headers, json={"meals_per_day": 1, "people_count": 2}
        )
        plan_id = plan.json()["plan_id"]
        draft = await client.get(f"/api/plan/{plan_id}/finish/preview", headers=auth_headers)
        assert draft.status_code == 409

        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        finished = await client.get(f"/api/plan/{plan_id}/finish/preview", headers=auth_headers)
        assert finished.status_code == 409


class TestFinishWithAnswers:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_applies_the_answers_and_logs_them(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _waste_tracking(client, auth_headers, True)
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)

        resp = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers, json={"past_date": [
            # Named as the screen showed it, case and spaces aside.
            {"name": " yogurt ", "expiration_date": PAST, "choice": "still_fine"},
            {"name": "cheese", "expiration_date": PAST, "choice": "thrown_out"},
            # A use-by date is never kept, whatever the request says.
            {"name": "milk", "expiration_date": PAST, "choice": "still_fine"},
        ]})

        assert resp.status_code == 200, resp.text
        assert resp.json()["returned_meals"] == 1
        assert await _fridge(client, auth_headers) == {
            ("Yogurt", 200, FAR, "best_before"),
            ("Yogurt", 100, PUSHED, "best_before"),
            ("milk", 100, FAR, "use_by"),
            ("milk", 100, PAST, "use_by"),
            ("rice", 500, None, None),
        }
        assert await _waste(db_session, test_user) == {
            ("Yogurt", "still_fine", PAST, "best_before", "finish_plan"),
            ("cheese", "thrown_out", PAST, "best_before", "finish_plan"),
        }

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_without_waste_tracking_the_fridge_changes_and_nothing_is_logged(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _waste_tracking(client, auth_headers, False)
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)

        resp = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers, json={
            "past_date": [{"name": "cheese", "expiration_date": PAST, "choice": "thrown_out"}],
        })

        assert resp.status_code == 200, resp.text
        assert not any(name == "cheese" for name, *_ in await _fridge(client, auth_headers))
        assert await _waste(db_session, test_user) == set()

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_an_answer_touches_only_food_past_its_date(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _waste_tracking(client, auth_headers, True)
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)

        resp = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers, json={"past_date": [
            # In date: the screen never offers it, so a request naming it is stale or crafted.
            {"name": "Yogurt", "expiration_date": FAR, "choice": "thrown_out"},
            # Gone from the fridge meanwhile.
            {"name": "butter", "expiration_date": PAST, "choice": "thrown_out"},
        ]})

        assert resp.status_code == 200, resp.text
        assert await _fridge(client, auth_headers) == {
            ("Yogurt", 200, FAR, "best_before"),
            ("Yogurt", 100, PAST, "best_before"),
            ("milk", 100, FAR, "use_by"),
            ("milk", 100, PAST, "use_by"),
            ("cheese", 100, PAST, "best_before"),
            ("rice", 500, None, None),
        }
        assert await _waste(db_session, test_user) == set()

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_answers_with_nothing_to_return_still_land(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        entry_id = (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()[0]["id"]
        cooked = await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=auth_headers)
        assert cooked.status_code == 200, cooked.text

        resp = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers, json={
            "past_date": [{"name": "cheese", "expiration_date": PAST, "choice": "thrown_out"}],
        })

        assert resp.status_code == 200, resp.text
        assert resp.json()["returned_meals"] == 0
        assert not any(name == "cheese" for name, *_ in await _fridge(client, auth_headers))

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_a_second_finish_applies_no_answers(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        assert (await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)).status_code == 200
        after_first = await _fridge(client, auth_headers)

        again = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers, json={
            "past_date": [{"name": "cheese", "expiration_date": PAST, "choice": "thrown_out"}],
        })

        assert again.status_code == 200
        assert await _fridge(client, auth_headers) == after_first

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_more_answers_than_a_fridge_holds_are_refused(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        answers = [{"name": f"item {i}", "expiration_date": PAST, "choice": "thrown_out"} for i in range(501)]

        resp = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers, json={"past_date": answers})

        assert resp.status_code == 422
        preview = await client.get(f"/api/plan/{plan_id}/finish/preview", headers=auth_headers)
        assert preview.status_code == 200  # still unfinished


class TestApplyPastDateAnswers:
    def _item(self, name: str, when: date | None, kind: str | None = "best_before") -> StockItemDTO:
        return StockItemDTO.model_validate(
            {"name": name, "quantity_grams": 50, "expiration_date": when, "date_kind": kind}
        )

    def test_food_dated_today_is_not_past_its_date(self) -> None:
        item = self._item("kefir", TODAY)
        kept, waste = apply_past_date_answers(
            [item], [PastDateAnswer(name="kefir", expiration_date=TODAY, choice="thrown_out")], TODAY
        )
        assert kept == [item]
        assert waste == []

    def test_an_estimated_date_is_not_kept(self) -> None:
        when = TODAY - timedelta(days=1)
        item = self._item("ham", when, "estimated_ai")
        kept, waste = apply_past_date_answers(
            [item], [PastDateAnswer(name="ham", expiration_date=when, choice="still_fine")], TODAY
        )
        assert kept == [item]
        assert waste == []

    def test_every_row_of_a_key_follows_its_answer(self) -> None:
        # Two rows can share a key when nothing was returned (the fridge is
        # then left unmerged): the screen showed them as one bucket.
        when = TODAY - timedelta(days=1)
        rows = [self._item("Eggs", when), self._item("eggs", when), self._item("eggs", None)]
        kept, waste = apply_past_date_answers(
            rows, [PastDateAnswer(name="EGGS", expiration_date=when, choice="thrown_out")], TODAY
        )
        assert kept == [rows[2]]
        assert [w.name for w in waste] == ["Eggs", "eggs"]
