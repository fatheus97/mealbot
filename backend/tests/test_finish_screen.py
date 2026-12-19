"""The finish screen (B7): a preview of what finishing does, and its answers
about food past its date applied in the finish's own transaction.

An answer is for one row of the preview's list, in its order, and applies only
to the fridge it was given about: the preview's version token must still be
current and the list must still hold exactly those rows, else nothing applies."""

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.db_models import MealEntry, User, WasteRecord
from app.services.plan_service import STILL_FINE_EXTENSION_DAYS
from tests.test_past_dated_stock import _day

# users_today falls back to the server's UTC day, so the tests count from it.
TODAY = datetime.now(UTC).date()
PAST = (TODAY - timedelta(days=3)).isoformat()
FAR = (TODAY + timedelta(days=30)).isoformat()
PUSHED = (TODAY + timedelta(days=STILL_FINE_EXTENSION_DAYS)).isoformat()

type Row = dict[str, Any]


async def _make_plan(
    client: AsyncClient, headers: dict[str, str], mock_gen: AsyncMock, db_session: AsyncSession,
    extra: list[Row] | None = None,
) -> int:
    """A confirmed plan whose one uncooked meal took yogurt (best before) and
    milk (use by) while they were in date, now past it, beside a fridge that
    also holds cheese past its date and food still in date."""
    resp = await client.put("/api/fridge", headers=headers, json=[
        {"name": "Yogurt", "quantity_grams": 300, "expiration_date": FAR, "date_kind": "best_before"},
        {"name": "milk", "quantity_grams": 200, "expiration_date": FAR, "date_kind": "use_by"},
        {"name": "cheese", "quantity_grams": 100, "expiration_date": PAST, "date_kind": "best_before"},
        {"name": "rice", "quantity_grams": 500},
        *(extra or []),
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


async def _cook_the_meal(client: AsyncClient, headers: dict[str, str], plan_id: int) -> None:
    """Cooked, the meal gives nothing back: the fridge is then left unmerged."""
    entry_id = (await client.get(f"/api/plan/{plan_id}/meals", headers=headers)).json()[0]["id"]
    cooked = await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=headers)
    assert cooked.status_code == 200, cooked.text


async def _preview(
    client: AsyncClient, headers: dict[str, str], plan_id: int, today: str | None = None,
) -> Row:
    params = {"today": today} if today else {}
    resp = await client.get(f"/api/plan/{plan_id}/finish/preview", headers=headers, params=params)
    assert resp.status_code == 200, resp.text
    body: Row = resp.json()
    return body


def _answers(preview: Row, choices: list[str | None]) -> Row:
    """The body the screen sends: one answer per preview row, in its order."""
    rows: list[Row] = preview["past_date"]
    assert len(rows) == len(choices)
    return {
        "fridge_version": preview["fridge_version"],
        "past_date": [
            {
                "name": r["name"],
                "expiration_date": r["expiration_date"],
                "quantity_grams": r["quantity_grams"],
                "date_kind": r["date_kind"],
                "choice": c,
            }
            for r, c in zip(rows, choices, strict=True)
        ],
    }


def _by_name(preview: Row, **choice: str) -> list[str | None]:
    return [choice.get(r["name"]) for r in preview["past_date"]]


async def _fridge(client: AsyncClient, headers: dict[str, str]) -> set[tuple[str, float, str | None, str | None]]:
    items: list[Row] = (await client.get("/api/fridge", headers=headers)).json()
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


async def _finished(client: AsyncClient, headers: dict[str, str], plan_id: int) -> bool:
    plans = (await client.get("/api/plan", headers=headers)).json()
    return next(p for p in plans if p["id"] == plan_id)["finished_at"] is not None


class TestPreview:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_lists_the_food_that_comes_back_past_its_date(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        before = await _fridge(client, auth_headers)

        body = await _preview(client, auth_headers, plan_id)

        assert body["returned_meals"] == 1
        # The returned food is in it, though the fridge holds none of it past
        # its date yet; the in-date and undated food is not.
        assert {(i["name"], i["quantity_grams"], i["expiration_date"], i["date_kind"]) for i in body["past_date"]} == {
            ("Yogurt", 100, PAST, "best_before"),
            ("milk", 100, PAST, "use_by"),
            ("cheese", 100, PAST, "best_before"),
        }
        # The token the fridge itself hands out, for the finish to check.
        assert body["fridge_version"] == (await client.get("/api/fridge", headers=auth_headers)).headers["X-Fridge-Version"]
        # A preview: nothing moved, nothing finished.
        assert await _fridge(client, auth_headers) == before
        assert not await _finished(client, auth_headers, plan_id)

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

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_past_its_date_is_counted_from_the_users_day(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        # Kefir dated the server's today: still in date there, and not in the
        # list. Just after midnight in Prague the user's day is a day on, and
        # it is past its date there.
        kefir = {"name": "kefir", "quantity_grams": 50, "expiration_date": TODAY.isoformat(), "date_kind": "best_before"}
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session, extra=[kefir])

        utc = await _preview(client, auth_headers, plan_id)
        ahead = await _preview(client, auth_headers, plan_id, (TODAY + timedelta(days=1)).isoformat())
        # A day no real clock shows: the server's own day instead.
        forged = await _preview(client, auth_headers, plan_id, (TODAY + timedelta(days=3)).isoformat())

        assert "kefir" not in {r["name"] for r in utc["past_date"]}
        assert "kefir" in {r["name"] for r in ahead["past_date"]}
        assert "kefir" not in {r["name"] for r in forged["past_date"]}


class TestFinishWithAnswers:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_applies_the_answers_and_logs_them(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _waste_tracking(client, auth_headers, True)
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        preview = await _preview(client, auth_headers, plan_id)

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json=_answers(preview, _by_name(preview, Yogurt="still_fine", cheese="thrown_out")),
        )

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
    async def test_keep_moves_the_date_on_from_the_users_day(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        tomorrow = (TODAY + timedelta(days=1)).isoformat()
        preview = await _preview(client, auth_headers, plan_id, tomorrow)

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json={**_answers(preview, _by_name(preview, cheese="still_fine")), "today": tomorrow},
        )

        assert resp.status_code == 200, resp.text
        # The week the screen promised, from the user's day: not the server's.
        pushed = (TODAY + timedelta(days=1 + STILL_FINE_EXTENSION_DAYS)).isoformat()
        assert ("cheese", 100, pushed, "best_before") in await _fridge(client, auth_headers)

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_without_waste_tracking_the_fridge_changes_and_nothing_is_logged(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _waste_tracking(client, auth_headers, False)
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        preview = await _preview(client, auth_headers, plan_id)

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json=_answers(preview, _by_name(preview, cheese="thrown_out")),
        )

        assert resp.status_code == 200, resp.text
        assert not any(name == "cheese" for name, *_ in await _fridge(client, auth_headers))
        assert await _waste(db_session, test_user) == set()

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_two_rows_with_one_name_and_date_are_answered_one_by_one(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        # PUT /fridge does not merge, so two "Eggs" rows with one date can
        # stand side by side, and the screen shows them apart.
        await _waste_tracking(client, auth_headers, True)
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        await _cook_the_meal(client, auth_headers, plan_id)
        resp = await client.put("/api/fridge", headers=auth_headers, json=[
            {"name": "Eggs", "quantity_grams": 120, "expiration_date": PAST, "date_kind": "best_before"},
            {"name": "Eggs", "quantity_grams": 240, "expiration_date": PAST, "date_kind": "best_before"},
        ])
        assert resp.status_code == 200, resp.text
        preview = await _preview(client, auth_headers, plan_id)
        assert [r["quantity_grams"] for r in preview["past_date"]] == [120, 240]

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers, json=_answers(preview, ["thrown_out", None]),
        )

        assert resp.status_code == 200, resp.text
        assert await _fridge(client, auth_headers) == {("Eggs", 240, PAST, "best_before")}
        assert await _waste(db_session, test_user) == {("Eggs", "thrown_out", PAST, "best_before", "finish_plan")}

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_a_fridge_changed_since_the_preview_applies_nothing(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _waste_tracking(client, auth_headers, True)
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        preview = await _preview(client, auth_headers, plan_id)
        # A partner adds food meanwhile, none of it past its date: the rows are
        # the same, but the fridge is not the one the user answered about.
        merged = await client.post(
            "/api/fridge/merge", headers=auth_headers,
            json=[{"name": "butter", "quantity_grams": 50, "expiration_date": FAR, "date_kind": "best_before"}],
        )
        assert merged.status_code == 200, merged.text
        before = await _fridge(client, auth_headers)

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json=_answers(preview, _by_name(preview, cheese="thrown_out")),
        )

        assert resp.status_code == 409
        assert resp.json()["detail"].startswith("The fridge changed in the meantime, so nothing was updated.")
        assert await _fridge(client, auth_headers) == before
        assert await _waste(db_session, test_user) == set()
        assert not await _finished(client, auth_headers, plan_id)

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_a_meal_cooked_since_the_preview_applies_nothing(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        # With nothing in date to take, cooking writes no fridge, so the version
        # stays; what goes back does not. With yogurt and milk already past
        # their date in the fridge, the list keeps its rows, names and dates:
        # only the amounts shrink, and "thrown out" would log 50 g of yogurt as
        # the 150 g the user saw.
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        assert (await client.put("/api/fridge", headers=auth_headers, json=[
            {"name": "Yogurt", "quantity_grams": 50, "expiration_date": PAST, "date_kind": "best_before"},
            {"name": "milk", "quantity_grams": 30, "expiration_date": PAST, "date_kind": "use_by"},
        ])).status_code == 200
        preview = await _preview(client, auth_headers, plan_id)
        await _cook_the_meal(client, auth_headers, plan_id)
        after_cooking = await _preview(client, auth_headers, plan_id)
        assert [(r["name"], r["expiration_date"]) for r in after_cooking["past_date"]] == [
            (r["name"], r["expiration_date"]) for r in preview["past_date"]
        ]
        assert after_cooking["fridge_version"] == preview["fridge_version"]
        before = await _fridge(client, auth_headers)

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json=_answers(preview, _by_name(preview, Yogurt="thrown_out")),
        )

        assert resp.status_code == 409
        assert await _fridge(client, auth_headers) == before
        assert not await _finished(client, auth_headers, plan_id)

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_answers_land_on_a_plan_finished_elsewhere_meanwhile(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        # Finished on another phone, with nothing to give back: the fridge is
        # as the user saw it, so the answers still apply.
        await _waste_tracking(client, auth_headers, True)
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        await _cook_the_meal(client, auth_headers, plan_id)
        preview = await _preview(client, auth_headers, plan_id)
        assert (await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)).status_code == 200

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json=_answers(preview, _by_name(preview, cheese="thrown_out")),
        )

        assert resp.status_code == 200, resp.text
        assert not any(name == "cheese" for name, *_ in await _fridge(client, auth_headers))
        assert await _waste(db_session, test_user) == {("cheese", "thrown_out", PAST, "best_before", "finish_plan")}

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_answers_after_a_finish_that_gave_food_back_apply_nothing(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        # Finished elsewhere first, and its food went back into the buckets
        # the user answered about: "thrown out" would bin food they never saw.
        await _waste_tracking(client, auth_headers, True)
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        preview = await _preview(client, auth_headers, plan_id)
        assert (await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)).status_code == 200
        after_first = await _fridge(client, auth_headers)

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json=_answers(preview, _by_name(preview, Yogurt="thrown_out", cheese="thrown_out")),
        )

        assert resp.status_code == 409
        assert await _fridge(client, auth_headers) == after_first
        assert await _waste(db_session, test_user) == set()

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_keep_past_a_use_by_date_is_refused(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        # The screen never offers it; a request that sends it is refused whole.
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        preview = await _preview(client, auth_headers, plan_id)
        before = await _fridge(client, auth_headers)

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json=_answers(preview, _by_name(preview, milk="still_fine", cheese="thrown_out")),
        )

        assert resp.status_code == 422
        assert resp.json()["detail"] == (
            "Only food with a best-before date can be kept for another week."
        )
        assert await _fridge(client, auth_headers) == before
        assert not await _finished(client, auth_headers, plan_id)

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_answers_without_the_preview_version_are_refused(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        preview = await _preview(client, auth_headers, plan_id)
        body = _answers(preview, _by_name(preview, cheese="thrown_out"))
        del body["fridge_version"]

        resp = await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers, json=body)

        assert resp.status_code == 422
        assert not await _finished(client, auth_headers, plan_id)

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_answers_with_nothing_to_return_still_land(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        await _cook_the_meal(client, auth_headers, plan_id)
        preview = await _preview(client, auth_headers, plan_id)

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json=_answers(preview, _by_name(preview, cheese="thrown_out")),
        )

        assert resp.status_code == 200, resp.text
        assert resp.json()["returned_meals"] == 0
        assert not any(name == "cheese" for name, *_ in await _fridge(client, auth_headers))

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_more_answers_than_a_fridge_holds_are_refused(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        plan_id = await _make_plan(client, auth_headers, mock_gen, db_session)
        preview = await _preview(client, auth_headers, plan_id)
        answers = [
            {"name": f"item {i}", "expiration_date": PAST, "quantity_grams": 1, "choice": "thrown_out"}
            for i in range(501)
        ]

        resp = await client.post(
            f"/api/plan/{plan_id}/finish", headers=auth_headers,
            json={"fridge_version": preview["fridge_version"], "past_date": answers},
        )

        assert resp.status_code == 422
        assert not await _finished(client, auth_headers, plan_id)

