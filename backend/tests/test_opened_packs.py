"""What a cook leaves of a pack (docs/opened-packs.md): which part of a fridge
row is open, how long it keeps, and that an uncook closes the pack again."""

from datetime import date, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db_models import User
from app.models.plan_models import ConsumedBatch, IngredientAmount, StockItemDTO
from app.services.fridge_dates import shipped_dates
from app.services.fridge_service import group_and_sort_fridge, merge_into_fridge_buckets
from app.services.opened_packs import cook_from
from tests.test_shared_shopping import TODAY, _meal, _plan

FAR = date(2029, 6, 30)  # printed on a tin

# name, grams, opened_on, date, date_kind, need_to_use
type Row = tuple[str, float, date | None, date | None, str | None, bool]


def _cook(
    stock: list[StockItemDTO], *food: tuple[str, float], day: date = TODAY
) -> tuple[list[Row], list[ConsumedBatch]]:
    by_name = group_and_sort_fridge(stock)
    needs = [IngredientAmount(name=name, quantity_grams=grams) for name, grams in food]
    fridge, used = cook_from(by_name, needs, day=day, dates=shipped_dates())
    return [
        (i.name, round(i.quantity_grams, 3), i.opened_on, i.expiration_date, i.date_kind, i.need_to_use) for i in fridge
    ], used


def _row(name: str, grams: float, **fields: Any) -> StockItemDTO:
    return StockItemDTO.model_validate({
        "name": name, "quantity_grams": grams, "expiration_date": FAR, "date_kind": "best_before", **fields,
    })


def _in(days: int) -> date:
    return TODAY + timedelta(days=days)


class TestWhatIsLeftOpen:
    @pytest.mark.parametrize(
        ("name", "days"),
        [
            ("olivy", 14), ("black olives", 14), ("olivy z trhu", None), ("hummus", 7), ("pesto", 3),
            ("eidam", 21), ("smetana ke šlehání", 7), ("mléko", 5), ("rajčatový protlak", 5), ("passata", 5),
            ("fazole v nálevu", 3), ("kokosové mléko", 4), ("šunka", 3), ("ovesné mléko", 7), ("ham", 3),
        ],
    )
    def test_it_keeps_as_long_as_an_open_pack_does(self, name: str, days: int | None) -> None:
        """A name the table does not know changes nothing, as for its dates."""
        fridge, _ = _cook([_row(name, 200)], (name, 60))
        assert fridge == [
            (name, 140, None, FAR, "best_before", False) if days is None
            else (name, 140, TODAY, _in(days), "estimated_table", False)
        ]

    def test_the_whole_pack_leaves_nothing(self) -> None:
        assert _cook([_row("olivy", 200)], ("olivy", 200))[0] == []

    @pytest.mark.parametrize("kind", ["use_by", "best_before", "estimated_ai", None])
    def test_an_earlier_date_stays_with_its_kind(self, kind: str | None) -> None:
        fridge, _ = _cook([_row("olivy", 200, expiration_date=_in(9), date_kind=kind)], ("olivy", 60))
        assert fridge == [("olivy", 140, TODAY, _in(9), kind, False)]

    def test_a_pack_without_a_date_gets_one(self) -> None:
        fridge, _ = _cook([_row("olivy", 200, expiration_date=None)], ("olivy", 60))
        assert fridge == [("olivy", 140, TODAY, _in(14), "estimated_table", False)]

    @pytest.mark.parametrize("name", ["mozzarella", "bílý jogurt", "tofu", "těsto na pizzu", "kefír"])
    def test_a_food_with_no_figure_keeps_its_date_and_goes_first(self, name: str) -> None:
        assert _cook([_row(name, 500)], (name, 60))[0] == [(name, 440, TODAY, FAR, "best_before", True)]

    @pytest.mark.parametrize("name", ["hladká mouka", "cibule", "vejce", "máslo", "jahodový džem", "rýže", "fazole"])
    def test_food_that_keeps_as_long_either_way_stays_one_row(self, name: str) -> None:
        assert _cook([_row(name, 500)], (name, 60))[0] == [(name, 440, None, FAR, "best_before", False)]

    def test_a_meal_ticked_off_later_opened_it_on_its_own_day(self) -> None:
        fridge, _ = _cook([_row("olivy", 200)], ("olivy", 60), day=_in(-2))
        assert fridge == [("olivy", 140, _in(-2), _in(12), "estimated_table", False)]

    def test_an_open_pack_keeps_the_day_it_was_opened(self) -> None:
        opened = _row("olivy", 140, opened_on=_in(-5), expiration_date=_in(9), date_kind="estimated_table")
        assert _cook([opened], ("olivy", 60))[0] == [("olivy", 80, _in(-5), _in(9), "estimated_table", False)]


class TestHowMuchIsOpen:
    @pytest.mark.parametrize(
        ("row", "cooked", "closed", "opened"),
        [
            # Tins count in tins, whatever unit the row is in.
            (_row("fazole v nálevu", 480, unit="ks", piece_grams=240), 100, 240, 140),
            (_row("fazole v nálevu", 480, unit="ks", piece_grams=240), 240, 240, None),
            (_row("fazole v nálevu", 480), 340, None, 140),
            # A tin whose name leads to no food of the table.
            (_row("cizrna (konzerva)", 240), 100, None, 140),
            # A yoghurt is a pack, a frankfurter is one of several in one.
            (_row("bílý jogurt", 600, unit="ks", piece_grams=150), 200, 300, 100),
            (_row("bílý jogurt", 600, unit="ks", piece_grams=150), 300, 300, None),
            (_row("párky", 400, unit="ks", piece_grams=50), 100, None, 300),
            # Two litres of milk are not one open bottle.
            (_row("mléko", 2000, unit="ml"), 300, 1000, 700),
            (_row("mléko", 2000, unit="ml"), 1000, 1000, None),
            # Rounding is no open pack: 3 x 100 / 3 g of a tin.
            (_row("fazole v nálevu", 480, unit="ks", piece_grams=240), 239.7, 240.3, None),
            (_row("fazole v nálevu", 480, unit="ks", piece_grams=240), 0.5, 479.5, None),
        ],
    )
    def test_full_packs_stay_closed(
        self, row: StockItemDTO, cooked: float, closed: float | None, opened: float | None
    ) -> None:
        fridge, _ = _cook([row], (row.name, cooked))
        assert [(grams, day) for _, grams, day, *_ in fridge] == [
            *([(closed, None)] if closed else []), *([(opened, TODAY)] if opened else []),
        ]

    def test_an_open_pack_is_used_before_a_closed_one(self) -> None:
        """Also when the closed one goes off first: nobody opens a second jar."""
        opened = _row("olivy", 100, opened_on=_in(-1), expiration_date=_in(13))
        closed = _row("olivy", 200, expiration_date=_in(4))
        assert [(grams, day) for _, grams, day, *_ in _cook([closed, opened], ("olivy", 100))[0]] == [(200, None)]


class TestTheOtherWriters:
    def test_an_open_and_a_closed_pack_of_one_date_stay_two_rows(self) -> None:
        rows = [_row("olivy", 100, opened_on=TODAY), _row("olivy", 200)]
        merged = merge_into_fridge_buckets(rows, [_row("olivy", 50), _row("Olivy", 7, opened_on=TODAY)])
        assert [(i.quantity_grams, i.opened_on) for i in merged] == [(107, TODAY), (250, None)]

    async def _put(self, client: AsyncClient, *rows: dict[str, object]) -> list[dict[str, Any]]:
        resp = await client.put("/api/fridge", json=list(rows))
        assert resp.status_code == 200, resp.text
        body: list[dict[str, Any]] = resp.json()
        return body

    async def test_an_older_client_does_not_close_a_pack(self, client: AsyncClient) -> None:
        day = TODAY.isoformat()
        [row] = await self._put(client, {"name": "olivy", "quantity_grams": 100, "opened_on": day})
        assert row["opened_on"] == day
        del row["opened_on"]
        [row] = await self._put(client, {**row, "name": "zelené olivy", "quantity_grams": 80})
        assert (row["name"], row["opened_on"]) == ("zelené olivy", day)
        [row] = await self._put(client, {"name": "zelené olivy", "quantity_grams": 60})  # no id either
        assert row["opened_on"] == day
        [row] = await self._put(client, {**row, "opened_on": None})
        assert row["opened_on"] is None

    async def test_a_day_that_is_none_is_refused(self, client: AsyncClient) -> None:
        resp = await client.put("/api/fridge", json=[{"name": "olivy", "quantity_grams": 1, "opened_on": "soon"}])
        assert resp.status_code == 422


class TestCookAndUncook:
    async def _put(self, client: AsyncClient, *rows: dict[str, object]) -> None:
        assert (await client.put("/api/fridge", json=list(rows))).status_code == 200

    async def _fridge(self, client: AsyncClient) -> list[tuple[float, str | None, str | None, str | None]]:
        rows = (await client.get("/api/fridge")).json()
        return sorted(
            ((i["quantity_grams"], i["opened_on"], i["expiration_date"], i["date_kind"]) for i in rows),
            key=lambda r: r[0],
        )

    async def _meals(self, user: User, db: AsyncSession, *grams: float) -> list[str]:
        """A running plan with one meal of olives a day; the address of each."""
        entries = await _plan(db, user, [[_meal(("olivy", g))] for g in grams])
        return [f"/api/plan/{e.meal_plan_id}/meals/{e.id}" for e in entries]

    async def _do(self, client: AsyncClient, meal: str, what: str) -> None:
        resp = await client.post(f"{meal}/{what}")
        assert resp.status_code == 200, resp.text

    async def test_an_uncook_closes_the_pack_again(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        [meal] = await self._meals(test_user, db_session, 60)
        await self._put(
            client,
            {"name": "olivy", "quantity_grams": 200, "expiration_date": FAR.isoformat(), "date_kind": "best_before"},
        )
        before = await self._fridge(client)
        await self._do(client, meal, "cook")
        assert await self._fridge(client) == [(140, TODAY.isoformat(), _in(14).isoformat(), "estimated_table")]
        await self._do(client, meal, "uncook")
        assert await self._fridge(client) == before == [(200, None, FAR.isoformat(), "best_before")]

    async def test_a_pack_another_meal_used_too_stays_open(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        first, second = await self._meals(test_user, db_session, 60, 40)
        await self._put(client, {"name": "olivy", "quantity_grams": 200, "expiration_date": FAR.isoformat()})
        await self._do(client, first, "cook")
        await self._do(client, second, "cook")
        opened = (TODAY.isoformat(), _in(14).isoformat(), "estimated_table")
        assert await self._fridge(client) == [(100, *opened)]
        await self._do(client, first, "uncook")
        assert await self._fridge(client) == [(160, *opened)]
        await self._do(client, second, "uncook")
        assert await self._fridge(client) == [(200, *opened)]

    async def test_the_last_one_first_closes_it(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        first, second = await self._meals(test_user, db_session, 60, 40)
        await self._put(client, {"name": "olivy", "quantity_grams": 200, "expiration_date": FAR.isoformat()})
        for meal, what in ((first, "cook"), (second, "cook"), (second, "uncook"), (first, "uncook")):
            await self._do(client, meal, what)
        assert await self._fridge(client) == [(200, None, FAR.isoformat(), None)]

    async def test_what_was_eaten_of_it_meanwhile_does_not_come_back(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        [meal] = await self._meals(test_user, db_session, 60)
        await self._put(client, {"name": "olivy", "quantity_grams": 200, "expiration_date": FAR.isoformat()})
        await self._do(client, meal, "cook")
        await self._put(client)  # the rest is gone
        await self._do(client, meal, "uncook")
        assert await self._fridge(client) == [(60, TODAY.isoformat(), _in(14).isoformat(), "estimated_table")]

    async def test_a_record_from_before_opened_packs_still_goes_back(self) -> None:
        batch = ConsumedBatch.model_validate({"name": "olivy", "quantity_grams": 60})
        assert (batch.opened_on, batch.left_open) == (None, None)

    async def test_past_meals_opened_it_on_their_own_day(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        [entry] = await _plan(db_session, test_user, [[_meal(("olivy", 60))]], start=_in(-3))
        await self._put(client, {"name": "olivy", "quantity_grams": 200, "expiration_date": FAR.isoformat()})
        resp = await client.post("/api/plan/past-meals/cook", json={"meal_entry_ids": [entry.id]})
        assert resp.status_code == 200, resp.text
        assert await self._fridge(client) == [(140, _in(-3).isoformat(), _in(11).isoformat(), "estimated_table")]

    async def test_cook_now_opens_packs_too(self, client: AsyncClient) -> None:
        await self._put(client, {"name": "olivy", "quantity_grams": 200, "expiration_date": FAR.isoformat()})
        resp = await client.post("/api/recipe/cook", json={
            "meal_type": "dinner", "people_count": 2, "taste_preferences": [], "avoid_ingredients": [],
            "ingredients_to_use": [], "stock_only": False, "recipe": _meal(("olivy", 60)).model_dump(mode="json"),
        })
        assert resp.status_code == 200, resp.text
        assert await self._fridge(client) == [(140, TODAY.isoformat(), _in(14).isoformat(), "estimated_table")]
