"""Names a scan does not know, the one question after a scan, and the owner's
queue (app/services/food_names.py)."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.db_models import LearnedName, RuleCount, User
from app.models.plan_models import ReceiptScanResponse, ScannedReceiptItem
from app.scripts import food_lookup
from app.services.food_names import ENOUGH_ANSWERS, FORGET_DAYS

CZECH = {"Accept-Language": "cs"}
NEW = "kozí rohy v medu"  # not in our table, and never will be


async def _scan(client: AsyncClient, *names: str, kind: str = "ingredient", language: str = "cs") -> dict[str, object]:
    items = [
        ScannedReceiptItem(name=name, quantity_grams=100, item_type=kind, shelf_life_days=9)  # type: ignore[arg-type]
        for name in names
    ]
    with patch(
        "app.api.fridge.extract_items_from_receipt", new_callable=AsyncMock,
        return_value=ReceiptScanResponse(purchase_date=None, items=items),
    ):
        resp = await client.post(
            "/api/fridge/scan", headers={"Accept-Language": language},
            files={"file": ("r.jpg", b"\xff\xd8\xff\xe0" + b"\0" * 64, "image/jpeg")},
        )
    assert resp.status_code == 200, resp.text
    body: dict[str, object] = resp.json()
    return body


async def _rows(db: AsyncSession) -> dict[str, LearnedName]:
    db.expire_all()
    return {row.name: row for row in (await db.execute(select(LearnedName))).scalars()}


@pytest.fixture
async def admin(db_session: AsyncSession, test_user: User) -> None:
    test_user.is_admin = True
    db_session.add(test_user)
    await db_session.commit()


class TestWhatAScanKeeps:
    async def test_only_names_nobody_knows(self, client: AsyncClient, db_session: AsyncSession) -> None:
        await _scan(client, NEW.capitalize(), "Grana Padano", "parmazán", "sýr eidam")
        await _scan(client, NEW, NEW)
        rows = await _rows(db_session)
        assert {name: (row.lang, row.seen) for name, row in rows.items()} == {NEW: ("cs", 2)}
        assert rows[NEW].last_month == date.today().replace(day=1)

    async def test_languages_apart(self, client: AsyncClient, db_session: AsyncSession) -> None:
        await _scan(client, "goat horns in honey", language="en")
        assert {row.lang for row in (await _rows(db_session)).values()} == {"en"}

    async def test_snacks_only_of_somebody_who_tracks_them(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User,
    ) -> None:
        test_user.track_snacks = False
        db_session.add(test_user)
        await db_session.commit()
        body = await _scan(client, NEW, kind="ready_to_eat")
        assert body["items"] == [] and body["question"] is None
        assert await _rows(db_session) == {}

    async def test_every_night_the_names_long_unseen_go_but_a_food_stays(
        self, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        @asynccontextmanager
        async def session() -> AsyncIterator[AsyncSession]:
            yield db_session

        monkeypatch.setattr(food_lookup, "async_session_factory", session)
        monkeypatch.setattr(food_lookup, "stored_plans", AsyncMock(return_value=[]))
        month = date.today().replace(day=1)
        old = (month - timedelta(days=FORGET_DAYS + 1)).replace(day=1)
        decided = datetime(2026, 1, 1, tzinfo=UTC)
        db_session.add_all([
            LearnedName(lang="cs", name="staré", seen=1, last_month=old),
            LearnedName(lang="cs", name="stará záloha", seen=1, last_month=old, decided_at=decided),
            LearnedName(lang="cs", name="rozhodnuté", seen=1, last_month=old, shelf="nové", decided_at=decided),
            LearnedName(lang="cs", name="letošní", seen=1, last_month=month),
        ])
        await db_session.commit()
        await food_lookup.main(["nightly"])
        assert set(await _rows(db_session)) == {"rozhodnuté", "letošní"}

    async def test_a_scan_survives_a_failed_write(self, client: AsyncClient, db_session: AsyncSession) -> None:
        with patch("app.api.fridge.note_unknown", side_effect=RuntimeError("no database")):
            body = await _scan(client, NEW)
        assert [i["name"] for i in body["items"]] == [NEW]  # type: ignore[attr-defined]
        assert body["question"] is None
        # The record of the scan is there all the same: the merge learns from it.
        assert body["generation_id"] is not None

    async def test_a_name_the_column_would_refuse(self, client: AsyncClient, db_session: AsyncSession) -> None:
        body = await _scan(client, "neznámá\0 věc", "İ" * 100)
        assert body["question"] == {"index": 0, "read": "neznámá\0 věc"}
        assert set(await _rows(db_session)) == {"neznámá věc", ("İ" * 100).lower()[:100]}


class TestTheOneQuestion:
    async def test_a_new_name_first_then_one_we_changed(self, client: AsyncClient) -> None:
        body = await _scan(client, "grana padano", NEW, "parmazán")
        assert body["question"] == {"index": 1, "read": NEW}
        body = await _scan(client, "parmazán", "Grana Padano")
        assert body["question"] == {"index": 1, "read": "Grana Padano"}
        assert body["items"][1]["name"] == "tvrdý sýr italského typu"  # type: ignore[index]
        assert (await _scan(client, "parmazán"))["question"] is None

    async def test_the_most_seen_new_name(self, client: AsyncClient) -> None:
        await _scan(client, "druhá neznámá věc")
        body = await _scan(client, "první neznámá věc", "druhá neznámá věc")
        assert body["question"] == {"index": 1, "read": "druhá neznámá věc"}

    async def test_not_after_enough_answers(self, client: AsyncClient, db_session: AsyncSession) -> None:
        await _scan(client, NEW)
        for name in (NEW, "grana padano"):
            for good in [True] * ENOUGH_ANSWERS + [False]:
                resp = await client.post("/api/fridge/name-answer", json={"name": name, "good": good}, headers=CZECH)
                assert resp.status_code == 204
        rows = await _rows(db_session)
        assert {n: (r.seen, r.good, r.bad) for n, r in rows.items()} == {NEW: (1, 1, 1), "grana padano": (0, 1, 1)}
        assert (await _scan(client, NEW, "grana padano"))["question"] is None
        counts = (await db_session.execute(select(col(RuleCount.rule), col(RuleCount.count)))).tuples().all()
        assert dict(counts) == {"names_asked": 1, "names_answered": 2 * (ENOUGH_ANSWERS + 1)}

    async def test_an_answer_about_anything_else_is_dropped(self, client: AsyncClient, db_session: AsyncSession) -> None:
        for name in ("Jan Novák", "parmazán"):
            resp = await client.post("/api/fridge/name-answer", json={"name": name, "good": False}, headers=CZECH)
            assert resp.status_code == 204
        assert await _rows(db_session) == {}

    async def test_an_answer_changes_no_name(self, client: AsyncClient) -> None:
        await client.post("/api/fridge/name-answer", json={"name": "grana padano", "good": False}, headers=CZECH)
        body = await _scan(client, "grana padano")
        assert [i["name"] for i in body["items"]] == ["tvrdý sýr italského typu"]  # type: ignore[attr-defined]


@pytest.mark.usefixtures("admin")
class TestTheQueue:
    async def _queue(self, client: AsyncClient) -> list[dict[str, object]]:
        resp = await client.get("/api/admin/food-names")
        assert resp.status_code == 200
        rows: list[dict[str, object]] = resp.json()["rows"]
        assert resp.json()["total"] == len(rows)
        return rows

    async def _decide(self, client: AsyncClient, row: dict[str, object], shelf: str | None) -> Response:
        return await client.patch("/api/admin/food-names", json={"lang": row["lang"], "name": row["name"], "shelf": shelf})

    async def test_doubted_names_first_then_the_most_seen(self, client: AsyncClient) -> None:
        for names in (["jednou viděno", "ani jednou"], ["dvakrát viděno"], ["dvakrát viděno"]):
            await _scan(client, *names)
        await client.post("/api/fridge/name-answer", json={"name": "grana padano", "good": False}, headers=CZECH)
        await client.post("/api/fridge/name-answer", json={"name": "gran moravia", "good": True}, headers=CZECH)
        rows = await self._queue(client)
        assert [(r["name"], r["shelf"], r["seen"], r["good"], r["bad"]) for r in rows] == [
            ("grana padano", "tvrdý sýr italského typu", 0, 0, 1),
            ("dvakrát viděno", "dvakrát viděno", 2, 0, 0),
            # By name, not in the order they were scanned.
            ("ani jednou", "ani jednou", 1, 0, 0),
            ("jednou viděno", "jednou viděno", 1, 0, 0),
        ]

    async def test_a_decision_works_in_the_next_scan(self, client: AsyncClient, db_session: AsyncSession) -> None:
        await _scan(client, NEW)
        row = (await self._queue(client))[0]
        resp = await self._decide(client, row, "  Nakládané   PAPRIKY ")
        assert resp.status_code == 204, resp.text
        assert await self._queue(client) == []
        # In any word order, and not asked about or counted again.
        body = await _scan(client, "v medu kozí rohy", NEW)
        assert [i["name"] for i in body["items"]] == ["nakládané papriky"] * 2  # type: ignore[attr-defined]
        assert body["question"] is None
        assert (await _rows(db_session))[NEW].seen == 1

    @pytest.mark.parametrize("shelf", ["grana padano", None])
    async def test_the_owner_goes_before_the_table(self, client: AsyncClient, shelf: str | None) -> None:
        await client.post("/api/fridge/name-answer", json={"name": "grana padano", "good": False}, headers=CZECH)
        row = (await self._queue(client))[0]
        await self._decide(client, row, shelf)
        body = await _scan(client, "Grana Padano")
        assert [i["name"].lower() for i in body["items"]] == ["grana padano"]  # type: ignore[attr-defined]

    async def test_no_food_stays_as_read_and_is_done(self, client: AsyncClient) -> None:
        await _scan(client, "záloha na lahev")
        row = (await self._queue(client))[0]
        assert (await self._decide(client, row, None)).status_code == 204
        body = await _scan(client, "záloha na lahev")
        assert body["question"] is None and await self._queue(client) == []

    async def test_a_name_that_hides_an_allergen_is_refused(self, client: AsyncClient) -> None:
        await _scan(client, "kozí rohy plněné sýrem s ořechy")
        row = (await self._queue(client))[0]
        resp = await self._decide(client, row, "plněné papriky")
        assert resp.status_code == 409
        assert "Milk" in resp.json()["detail"] and "nut" in resp.json()["detail"].lower()
        assert len(await self._queue(client)) == 1

    @pytest.mark.parametrize("shelf", ["", "   ", "x" * 101])
    async def test_a_bad_name_is_refused(self, client: AsyncClient, shelf: str) -> None:
        await _scan(client, NEW)
        row = (await self._queue(client))[0]
        assert (await self._decide(client, row, shelf)).status_code == 422

    async def test_an_unknown_id(self, client: AsyncClient) -> None:
        assert (await self._decide(client, {"lang": "cs", "name": "nic"}, "x")).status_code == 404


async def test_the_queue_is_for_admins(client: AsyncClient) -> None:
    assert (await client.get("/api/admin/food-names")).status_code == 403
    body = {"lang": "cs", "name": "x", "shelf": "x"}
    assert (await client.patch("/api/admin/food-names", json=body)).status_code == 403


async def test_a_row_of_a_fridge_follows_the_decision(client: AsyncClient, db_session: AsyncSession) -> None:
    """A row saved before the decision does not keep the old name alive."""
    from app.services.receipt_scanner import named_as_at_home

    item = ScannedReceiptItem(name="grana padano", quantity_grams=1, item_type="ingredient", shelf_life_days=1)
    for decided, at_home, named in (
        ({"grana padano": "grana padano"}, ["Grana Padano"], "Grana Padano"),
        ({"grana padano": "ostrý sýr"}, ["Grana Padano"], "ostrý sýr"),
        ({}, ["Grana Padano"], "tvrdý sýr italského typu"),
    ):
        assert [i.name for i in named_as_at_home([item], at_home, "Czech", decided)] == [named]
