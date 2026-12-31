"""What a cook leaves of a pack (docs/opened-packs.md): which part of a fridge
row is open, how long it keeps, and that an uncook closes the pack again."""

import random
from datetime import date, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db_models import User
from app.models.plan_models import ConsumedBatch, IngredientAmount, StockItemDTO
from app.services.fridge_dates import shipped_dates
from app.services.fridge_service import group_and_sort_fridge, merge_into_fridge_buckets
from app.services.opened_packs import cook_from, put_back
from app.services.planned_food import AtHome, as_said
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
            ("eidam", 21), ("strouhaný eidam", 0), ("čedar v plátcích", 0), ("smetana na vaření", 0),
            ("smetana ke šlehání", 7), ("mléko", 5), ("rajčatový protlak", 5), ("passata", 5),
            ("fazole v nálevu", 3), ("kokosové mléko", 4), ("šunka", 3), ("ovesné mléko", 7), ("ham", 3),
        ],
    )
    def test_it_keeps_as_long_as_an_open_pack_does(self, name: str, days: int | None) -> None:
        """A name the table does not know changes nothing, as for its dates; one
        with no time once opened (0 here) is to be used soon."""
        fridge, _ = _cook([_row(name, 200)], (name, 60))
        assert fridge == [
            (name, 140, None, FAR, "best_before", False) if days is None
            else (name, 140, TODAY, FAR, "best_before", True) if days == 0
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

    @pytest.mark.parametrize(
        ("name", "days"),
        [
            ("mleté vepřové a hovězí maso", 2), ("ground pork and beef", 2), ("libové mleté hovězí maso", 2), ("kuřecí prsa", 2),
            ("losos", 2), ("treska", 2), ("vepřová kýta", 3), ("hovězí maso na guláš", 3),
            ("hovězí maso", 3), ("kuřecí křídla", 2), ("pstruh", 2),
            # Meat with no figure: to be used soon, by the date it has.
            ("klobása", 0), ("sekaná", 0),
            # No pack that goes off, and what is no meat at all.
            ("kuřecí bujón v kostce", None), ("vepřové sádlo", None), ("mražená kuřecí prsa", None), ("sušené hovězí maso", None),
            ("želatina", None), ("mletá paprika", None), ("mleté mandle", None),
        ],
    )
    def test_an_open_pack_of_meat_is_said_to_be_open(self, name: str, days: int | None) -> None:
        """Owner's report, 29 December: 300 g out of a 500 g pack of minced meat,
        and the rest looked sealed, with the date of a sealed one."""
        fridge, _ = _cook([_row(name, 500, pack_grams=500)], (name, 300))
        assert fridge == [
            (name, 200, None, FAR, "best_before", False) if days is None
            else (name, 200, TODAY, FAR, "best_before", True) if days == 0
            else (name, 200, TODAY, _in(days), "estimated_table", False)
        ]

    def test_two_of_four_chicken_breasts_leave_the_pack_open(self) -> None:
        row = _row("kuřecí prsa", 600, unit="ks", piece_grams=150, expiration_date=_in(1), date_kind="use_by")
        assert _cook([row], ("kuřecí prsa", 300))[0] == [("kuřecí prsa", 300, TODAY, _in(1), "use_by", False)]

    def test_no_meat_gets_longer_than_its_figure(self) -> None:
        dates = shipped_dates()
        meat = {food: row.unopened for food, row in dates.storage.foods.items() if row.cook_category not in (None, "egg") and row.unopened}
        assert meat
        for food, time in meat.items():
            opened = dates._meat_opened(food, "")
            assert opened is not None and opened.days is not None and 2 <= opened.days <= (time.high_days() or 0), food
        assert dates.storage.foods["6254"].cook_category == "minced"  # what minced meat of no known kind reads

    @pytest.mark.parametrize(
        ("name", "opens"),
        [("low fat minced beef", True), ("fat-free ground turkey", True), ("beef fat", False), ("chicken stock cubes", False), ("duck fat", False)],
    )
    def test_low_fat_mince_is_meat_and_fat_is_not(self, name: str, opens: bool) -> None:
        assert (shipped_dates().once_opened(name) is not None) is opens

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


    @pytest.mark.parametrize(
        ("name", "piece", "opens"),
        [
            ("rajčatový protlak", 70, False), ("sardinky v oleji", 90, False), ("droždí", 42, False),
            ("párky", 50, True), ("párky", 100, True), ("tortilla", 62, True), ("houskový knedlík", 50, True), ("šunka", 15, True),
        ],
    )
    def test_a_whole_tub_eaten_opens_no_other(self, name: str, piece: float, opens: bool) -> None:
        fridge, _ = _cook([_row(name, 4 * piece, unit="ks", piece_grams=piece)], (name, piece))
        assert [(grams, opened) for _, grams, opened, *_ in fridge] == [(3 * piece, TODAY if opens else None)]

    def test_a_meal_of_an_earlier_day_moves_the_day_back(self) -> None:
        stock = [_row("mléko", 800, opened_on=TODAY, expiration_date=_in(5), date_kind="estimated_table")]
        fridge, used = _cook(stock, ("mléko", 200), day=_in(-2))
        assert fridge == [("mléko", 600, _in(-2), _in(3), "estimated_table", False)]
        left = [i for i in stock if i.quantity_grams == 0] + [used[0].left_open or stock[0]]
        assert put_back(left, used, shipped_dates()) == stock


class TestAPackOfKnownSize:
    @pytest.mark.parametrize(
        ("fields", "taken", "left"),
        [
            # 2 x 100 g of cheese: one is opened, the other waits.
            ({"quantity_grams": 200, "pack_grams": 100}, 60, [(40, TODAY), (100, None)]),
            ({"quantity_grams": 200, "pack_grams": 100}, 100, [(100, None)]),
            ({"quantity_grams": 200, "pack_grams": 200}, 100, [(100, TODAY)]),
            # Three tubs in one sleeve: the tub is the pack.
            ({"quantity_grams": 210, "unit": "ks", "piece_grams": 70, "pack_grams": 210}, 70, [(140, None)]),
        ],
    )
    def test_only_its_own_rest_is_open(
        self, fields: dict[str, object], taken: float, left: list[tuple[float, date | None]]
    ) -> None:
        fridge, _ = _cook([_row("eidam", 0, **fields)], ("eidam", taken))
        assert sorted(((g, o) for _, g, o, *_ in fridge), key=lambda r: r[0]) == left

    def test_a_carton_of_coconut_milk_is_no_tin(self) -> None:
        fridge, _ = _cook([_row("kokosové mléko", 1000, unit="ml", pack_grams=1000)], ("kokosové mléko", 200))
        assert [(g, o) for _, g, o, *_ in fridge] == [(800, TODAY)]

    @pytest.mark.parametrize(
        ("mine", "added", "both"), [(100, 100, 100), (None, 100, 100), (100, None, 100), (100, 250, None), (None, None, None)]
    )
    def test_a_row_two_buys_share_has_a_size_when_they_agree(
        self, mine: float | None, added: float | None, both: float | None
    ) -> None:
        [row] = merge_into_fridge_buckets([_row("eidam", 200, pack_grams=mine)], [_row("eidam", 500, pack_grams=added)])
        assert (row.quantity_grams, row.pack_grams) == (700, both)

    async def test_an_older_client_keeps_it_and_a_newer_one_can_clear_it(self, client: AsyncClient) -> None:
        async def put(row: dict[str, object]) -> dict[str, Any]:
            resp = await client.put("/api/fridge", json=[row])
            assert resp.status_code == 200, resp.text
            stored: dict[str, Any] = resp.json()[0]
            return stored

        row = await put({"name": "eidam", "quantity_grams": 200, "pack_grams": 100})
        assert row["pack_grams"] == 100
        del row["pack_grams"]
        row = await put({**row, "quantity_grams": 150})
        assert row["pack_grams"] == 100
        assert (await put({**row, "pack_grams": None}))["pack_grams"] is None
        assert (await client.put("/api/fridge", json=[{**row, "pack_grams": 0}])).status_code == 422


def _meals_on(
    stock: list[StockItemDTO], pick: random.Random, days: list[int], grams: float | None = None
) -> tuple[list[StockItemDTO], list[list[ConsumedBatch]]]:
    records = []
    for day in days:
        needs = [IngredientAmount(name=stock[0].name, quantity_grams=grams or pick.choice([30, 70, 120, 200, 240, 250]))]
        by_name = group_and_sort_fridge(stock, past_last=_in(day))
        stock, used = cook_from(by_name, needs, day=_in(day), dates=shipped_dates())
        records.append(used)
    return stock, records


def _said(stock: list[StockItemDTO]) -> list[Row]:
    return sorted(
        ((i.name, round(i.quantity_grams, 3), i.opened_on, i.expiration_date, i.date_kind, i.need_to_use) for i in stock),
        key=str,
    )


class TestUncookInAnyOrder:
    @pytest.mark.parametrize("seed", range(60))
    def test_the_last_one_first_leaves_no_trace(self, seed: int) -> None:
        pick = random.Random(seed)
        stock = [
            _row("olivy", 635), _row("olivy", 200, expiration_date=_in(400)),
            _row("olivy", 90, opened_on=_in(-1), expiration_date=_in(13), date_kind="estimated_table"),
        ]
        left, records = _meals_on(stock, pick, sorted(pick.randint(-3, 0) for _ in range(4)))
        for used in reversed(records):
            left = put_back(left, used, shipped_dates())
        assert _said(left) == _said(stock)

    @pytest.mark.parametrize("seed", range(60))
    def test_no_food_is_lost_and_no_part_of_a_tin_counts_as_closed(self, seed: int) -> None:
        pick = random.Random(seed)
        stock = [_row("cizrna v konzervě", 960, unit="ks", piece_grams=240)]
        left, records = _meals_on(stock, pick, sorted(pick.randint(-2, 0) for _ in range(3)))
        pick.shuffle(records)
        for used in records:
            left = put_back(left, used, shipped_dates())
            assert sum(i.quantity_grams for i in left if i.opened_on is None) % 240 == 0
        assert sum(i.quantity_grams for i in left) == 960

    @pytest.mark.parametrize("seed", range(60))
    def test_closed_food_never_gets_a_later_date(self, seed: int) -> None:
        pick = random.Random(seed)
        stock = [
            _row("olivy", 500, expiration_date=_in(60), pack_grams=pick.choice([100, 250, None])),
            _row("olivy", 700, pack_grams=pick.choice([350, None])), _row("olivy", 300, expiration_date=None),
        ]
        left, records = _meals_on(stock, pick, [pick.randint(-3, 0) for _ in range(5)])
        pick.shuffle(records)
        for used in records:
            left = put_back(left, used, shipped_dates())
        assert sum(i.quantity_grams for i in left) == 1500
        for before in stock:
            again = [i for i in left if i.opened_on is None and i.expiration_date == before.expiration_date]
            assert sum(i.quantity_grams for i in again) <= before.quantity_grams

    def test_two_dates_do_not_become_one(self) -> None:
        """Both packs opened today share the row of what is open."""
        stock = [_row("olivy", 500, expiration_date=_in(60)), _row("olivy", 500)]
        left, records = _meals_on(stock, random.Random(), [0, 0], grams=300)
        for used in records:
            left = put_back(left, used, shipped_dates())
        assert [(g, d) for _, g, _, d, *_ in _said(left)] == [(500, FAR), (500, _in(14))]

    def test_grams_go_back_to_a_pack_whose_day_moved_back(self) -> None:
        left, records = _meals_on([_row("mléko", 1000)], random.Random(), [0, -4], grams=200)
        assert _said(put_back(left, records[0], shipped_dates())) == [
            ("mléko", 800, _in(-4), _in(1), "estimated_table", False)
        ]

    def test_a_pack_opened_since_is_another_one(self) -> None:
        """What the cook left was thrown away, and today a new pack opened."""
        _, [used] = _meals_on([_row("mléko", 1000)], random.Random(), [-4], grams=200)
        today = _row("mléko", 900, opened_on=TODAY, expiration_date=_in(5), date_kind="estimated_table")
        assert [(g, o) for _, g, o, *_ in _said(put_back([today], used, shipped_dates()))] == [(200, _in(-4)), (900, TODAY)]

    def test_two_meals_of_one_day_undone_in_the_order_they_were_cooked(self) -> None:
        stock = [_row("cizrna v konzervě", 480, unit="ks", piece_grams=240)]
        left = stock
        records = []
        for _ in range(2):
            needs = [IngredientAmount(name="cizrna v konzervě", quantity_grams=140)]
            left, used = cook_from(group_and_sort_fridge(left), needs, day=TODAY, dates=shipped_dates())
            records.append(used)
        left = put_back(left, records[0], shipped_dates())
        assert [(g, o) for _, g, o, *_ in _said(left)] == [(100, TODAY), (240, None)]
        assert _said(put_back(left, records[1], shipped_dates())) == _said(stock)


class TestTheOtherWriters:
    @pytest.mark.parametrize(
        ("said", "left"), [(500, [(100, TODAY), (400, None)]), (250, [(50, TODAY), (200, None)])]
    )
    def test_i_have_this_much_adds_no_sealed_food_to_an_open_pack(
        self, said: float, left: list[tuple[float, date | None]]
    ) -> None:
        stock = [_row("olivy", 100, opened_on=TODAY, expiration_date=_in(14)), _row("olivy", 200)]
        rows, _ = as_said(stock, "olivy", AtHome(grams=said), TODAY)
        assert [(i.quantity_grams, i.opened_on) for i in rows] == left

    def test_i_have_less_takes_it_from_the_open_pack_whichever_goes_off_first(self) -> None:
        stock = [_row("olivy", 200, expiration_date=_in(3)), _row("olivy", 100, opened_on=TODAY, expiration_date=_in(14))]
        rows, _ = as_said(stock, "olivy", AtHome(grams=250), TODAY)
        assert [i.quantity_grams for i in rows] == [200, 50]

    def test_i_have_this_much_is_about_that_food_alone(self) -> None:
        rows, too_much = as_said([_row("parmazán", 100)], "tvrdý sýr", AtHome(grams=40), TODAY)
        assert [(i.name, i.quantity_grams) for i in rows] == [("parmazán", 100), ("tvrdý sýr", 40)]
        assert too_much == -40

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

    @pytest.mark.parametrize(("row", "change", "saved"), [
        # Of two packs one is opened; olives keep two weeks then.
        ({"quantity_grams": 200, "pack_grams": 100}, {}, [(100, False, FAR, False), (100, True, _in(14), False)]),
        # A pack and a half: the half is the open one.
        ({"quantity_grams": 150, "pack_grams": 100}, {}, [(50, True, _in(14), False), (100, False, FAR, False)]),
        ({"quantity_grams": 150}, {}, [(150, True, _in(14), False)]),
        # A date typed in the same save is the user's, and an early one stays.
        ({"quantity_grams": 150}, {"expiration_date": _in(40).isoformat()}, [(150, True, _in(40), False)]),
        ({"quantity_grams": 150, "expiration_date": _in(3).isoformat()}, {}, [(150, True, _in(3), False)]),
        # No figure for it: to use soon. Not a food the table knows: only the day.
        ({"name": "strouhaný eidam", "quantity_grams": 150}, {}, [(150, True, FAR, True)]),
        ({"name": "jahodový džem", "quantity_grams": 150}, {}, [(150, True, FAR, False)]),
    ])
    async def test_a_pack_opened_by_hand(
        self, client: AsyncClient, row: dict[str, object], change: dict[str, object],
        saved: list[tuple[float, bool, date, bool]],
    ) -> None:
        closed = {"name": "olivy", "expiration_date": FAR.isoformat(), "date_kind": "best_before", **row}
        [before] = await self._put(client, closed)
        after = await self._put(client, {**before, **change, "opened_on": TODAY.isoformat()})

        def said(rows: list[dict[str, Any]]) -> list[tuple[float, bool, str, bool]]:
            return sorted((i["quantity_grams"], bool(i["opened_on"]), i["expiration_date"], i["need_to_use"]) for i in rows)

        want = sorted((grams, is_open, day.isoformat(), soon) for grams, is_open, day, soon in saved)
        assert said(after) == want
        # Saving the list again opens nothing more.
        assert said(await self._put(client, *after)) == want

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

    async def test_past_meals_of_one_tin_leave_the_other_closed(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        """What the first one left is past its date today, but was not on the
        day of the second."""
        name = "cizrna v konzervě"
        entries = await _plan(db_session, test_user, [[_meal((name, 120))], [_meal((name, 120))]], start=_in(-6))
        tins = {"unit": "ks", "piece_grams": 240, "expiration_date": FAR.isoformat()}
        await self._put(client, {"name": name, "quantity_grams": 480, **tins})
        resp = await client.post("/api/plan/past-meals/cook", json={"meal_entry_ids": [e.id for e in entries]})
        assert resp.status_code == 200, resp.text
        assert await self._fridge(client) == [(240, None, FAR.isoformat(), None)]

    async def test_a_past_meal_ticked_on_its_own_card_opened_it_that_day(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        [entry] = await _plan(db_session, test_user, [[_meal(("olivy", 60))]], start=_in(-3))
        await self._put(client, {"name": "olivy", "quantity_grams": 200, "expiration_date": FAR.isoformat()})
        await self._do(client, f"/api/plan/{entry.meal_plan_id}/meals/{entry.id}", "cook")
        assert await self._fridge(client) == [(140, _in(-3).isoformat(), _in(11).isoformat(), "estimated_table")]

    async def test_cook_now_opens_packs_too(self, client: AsyncClient) -> None:
        await self._put(client, {"name": "olivy", "quantity_grams": 200, "expiration_date": FAR.isoformat()})
        resp = await client.post("/api/recipe/cook", json={
            "meal_type": "dinner", "people_count": 2, "taste_preferences": [], "avoid_ingredients": [],
            "ingredients_to_use": [], "stock_only": False, "recipe": _meal(("olivy", 60)).model_dump(mode="json"),
        })
        assert resp.status_code == 200, resp.text
        assert await self._fridge(client) == [(140, TODAY.isoformat(), _in(14).isoformat(), "estimated_table")]
