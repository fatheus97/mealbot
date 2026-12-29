"""Fridge units (B2, ledger Q85 A): an item is shown and typed in g, ml or ks
(pieces), and quantity_grams stays the stored amount every calculation reads.
Every fridge write deletes and reinserts the rows, so the unit lives only as
long as each writer copies it; these tests walk the writers end to end. The
arithmetic tests elsewhere (FIFO, merge sums, shopping) are untouched by this
feature and still pass, which is the proof that grams stayed the basis.
"""
import re
from datetime import date, timedelta
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.api.fridge import _scan_unit
from app.core.meal_types import MealType
from app.models.db_models import StockItem, User
from app.models.plan_models import (
    ConsumedBatch,
    FoodPhotoItem,
    FoodPhotoScanResponse,
    IngredientAmount,
    MealPlanRequest,
    PlannedMeal,
    ReceiptScanResponse,
    ScannedReceiptItem,
    StockItemDTO,
)
from app.services.fridge_service import merge_into_fridge_buckets
from app.services.meal_planner import _prompts_env
from app.utils import subtract_used_from_fridge
from tests.test_household_join import URL as JOIN_URL
from tests.test_household_join import _consenting_inviter, _invite, households_on  # noqa: F401
from tests.test_past_dated_stock import _day

FAR = (date.today() + timedelta(days=30)).isoformat()
LATER = (date.today() + timedelta(days=40)).isoformat()


async def _put(client: AsyncClient, headers: dict[str, str], items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    resp = await client.put("/api/fridge", headers=headers, json=items)
    assert resp.status_code == 200, resp.text
    body: list[dict[str, Any]] = resp.json()
    return body


async def _units(client: AsyncClient, headers: dict[str, str]) -> dict[str, tuple[str, float | None]]:
    resp = await client.get("/api/fridge", headers=headers)
    return {i["name"]: (i["unit"], i["piece_grams"]) for i in resp.json()}


def _without_unit(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """What a client from before the field sends back."""
    return [{k: v for k, v in i.items() if k not in ("unit", "piece_grams")} for i in items]


class TestColumn:
    async def test_a_row_written_without_a_unit_is_grams(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User
    ) -> None:
        # The server default is what turns every existing row into grams.
        await db_session.execute(
            text(
                "INSERT INTO stockitem (household_id, name, quantity_grams, need_to_use) "
                "VALUES (:h, 'rice', 500, false)"
            ),
            {"h": test_user.household_id},
        )
        await db_session.flush()
        assert await _units(client, auth_headers) == {"rice": ("g", None)}


class TestValidation:
    def test_pieces_need_a_piece_weight(self) -> None:
        with pytest.raises(ValidationError, match="piece_grams"):
            StockItemDTO(name="eggs", quantity_grams=360, unit="ks")

    @pytest.mark.parametrize("unit", ["g", "ml"])
    def test_grams_and_ml_drop_a_piece_weight(self, unit: str) -> None:
        item = StockItemDTO.model_validate(
            {"name": "milk", "quantity_grams": 1000, "unit": unit, "piece_grams": 250}
        )
        assert (item.unit, item.piece_grams) == (unit, None)

    @pytest.mark.parametrize(
        "patch_",
        [
            {"unit": "kg"},
            {"unit": "ks", "piece_grams": 0},
            {"unit": "ks", "piece_grams": -5},
            {"unit": "ks", "piece_grams": 5000.5},
            {"unit": "ks"},
        ],
    )
    async def test_a_put_with_a_bad_unit_is_refused(
        self, client: AsyncClient, auth_headers: dict[str, str], patch_: dict[str, Any]
    ) -> None:
        resp = await client.put("/api/fridge", headers=auth_headers, json=[
            {"name": "eggs", "quantity_grams": 360, **patch_},
        ])
        assert resp.status_code == 422

    async def test_each_unit_survives_put_then_get(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        await _put(client, auth_headers, [
            {"name": "eggs", "quantity_grams": 360, "unit": "ks", "piece_grams": 60},
            {"name": "milk", "quantity_grams": 1000, "unit": "ml"},
            {"name": "rice", "quantity_grams": 500, "unit": "g"},
        ])
        assert await _units(client, auth_headers) == {
            "eggs": ("ks", 60),
            "milk": ("ml", None),
            "rice": ("g", None),
        }


class TestAnOlderClient:
    """A tab opened before this deploy PUTs the whole fridge with no unit key.
    Writing grams over every stored unit would lose them all silently."""

    async def test_an_edited_row_keeps_its_unit(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        saved = await _put(client, auth_headers, [
            {"name": "eggs", "quantity_grams": 360, "unit": "ks", "piece_grams": 60},
            {"name": "milk", "quantity_grams": 1000, "unit": "ml"},
        ])
        old = _without_unit(saved)
        old[0]["quantity_grams"] = 240  # the grams an old client typed
        old[0]["expiration_date"] = LATER  # a new date keeps it: the unit is the food's
        await _put(client, auth_headers, old)
        assert await _units(client, auth_headers) == {"eggs": ("ks", 60), "milk": ("ml", None)}

    async def test_without_an_id_the_name_and_date_match(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        await _put(client, auth_headers, [
            {"name": "eggs", "quantity_grams": 360, "expiration_date": FAR, "unit": "ks", "piece_grams": 60},
        ])
        await _put(client, auth_headers, [
            {"name": "Eggs", "quantity_grams": 360, "expiration_date": FAR},
            {"name": "flour", "quantity_grams": 1000},
        ])
        assert await _units(client, auth_headers) == {"Eggs": ("ks", 60), "flour": ("g", None)}

    async def test_a_sent_unit_wins(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        saved = await _put(client, auth_headers, [
            {"name": "eggs", "quantity_grams": 360, "unit": "ks", "piece_grams": 60},
        ])
        await _put(client, auth_headers, [{**saved[0], "unit": "g"}])
        assert await _units(client, auth_headers) == {"eggs": ("g", None)}


class TestMerge:
    def test_a_merge_keeps_the_held_rows_unit_and_sums_grams(self) -> None:
        d = date(2026, 12, 1)
        out = merge_into_fridge_buckets(
            [StockItemDTO(name="eggs", quantity_grams=300, expiration_date=d)],
            [StockItemDTO(name="Eggs", quantity_grams=360, expiration_date=d, unit="ks", piece_grams=60)],
        )
        assert [(o.quantity_grams, o.unit, o.piece_grams) for o in out] == [(660, "g", None)]

    def test_pieces_held_stay_pieces_of_their_own_weight(self) -> None:
        d = date(2026, 12, 1)
        out = merge_into_fridge_buckets(
            [StockItemDTO(name="eggs", quantity_grams=300, expiration_date=d, unit="ks", piece_grams=50)],
            [
                StockItemDTO(name="eggs", quantity_grams=360, expiration_date=d, unit="ks", piece_grams=60),
                StockItemDTO(name="eggs", quantity_grams=100, expiration_date=d, unit="ml"),
            ],
        )
        assert [(o.quantity_grams, o.unit, o.piece_grams) for o in out] == [(760, "ks", 50)]

    def test_a_new_bucket_brings_its_unit(self) -> None:
        out = merge_into_fridge_buckets(
            [],
            [StockItemDTO(name="milk", quantity_grams=1000, unit="ml")],
        )
        assert [(o.unit, o.piece_grams) for o in out] == [("ml", None)]

    async def test_post_merge_keeps_units(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        await _put(client, auth_headers, [
            {"name": "milk", "quantity_grams": 500, "expiration_date": FAR, "unit": "ml"},
        ])
        resp = await client.post("/api/fridge/merge", headers=auth_headers, json=[
            {"name": "milk", "quantity_grams": 1000, "expiration_date": FAR, "unit": "ks", "piece_grams": 500},
            {"name": "eggs", "quantity_grams": 360, "expiration_date": FAR, "unit": "ks", "piece_grams": 60},
        ])
        assert resp.status_code == 200, resp.text
        fridge = {i["name"]: (i["quantity_grams"], i["unit"], i["piece_grams"]) for i in resp.json()}
        assert fridge == {"milk": (1500, "ml", None), "eggs": (360, "ks", 60)}


class TestRestore:
    def test_a_restored_batch_brings_its_unit(self) -> None:
        out = merge_into_fridge_buckets(
            [],
            [ConsumedBatch(name="eggs", quantity_grams=120, unit="ks", piece_grams=60)],
        )
        assert [(o.unit, o.piece_grams) for o in out] == [("ks", 60)]

    @pytest.mark.parametrize(
        "fields",
        [{"unit": "ks"}, {"unit": "ks", "piece_grams": 0}, {"unit": "ks", "piece_grams": -5},
         {"unit": "ks", "piece_grams": 99_999}],
    )
    def test_a_damaged_snapshot_restores_as_grams_instead_of_failing(
        self, fields: dict[str, Any]
    ) -> None:
        batch = ConsumedBatch.model_validate({"name": "eggs", "quantity_grams": 120, **fields})
        out = merge_into_fridge_buckets([], [batch])
        assert [(o.quantity_grams, o.unit, o.piece_grams) for o in out] == [(120, "g", None)]

    def test_a_grams_snapshot_drops_a_stray_weight(self) -> None:
        batch = ConsumedBatch(name="milk", quantity_grams=900, unit="ml", piece_grams=50)
        assert (batch.unit, batch.piece_grams) == ("ml", None)

    def test_a_snapshot_stored_before_the_fields_still_parses(self) -> None:
        batch = ConsumedBatch.model_validate({"name": "eggs", "quantity_grams": 100})
        assert (batch.unit, batch.piece_grams) == ("g", None)

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_an_uncook_restores_a_used_up_batch_in_its_unit(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        # _day uses 100 g of each ingredient: the whole batch, so the cook
        # deletes the row and only the snapshot remembers it was pieces.
        await _put(client, auth_headers, [
            {"name": "eggs", "quantity_grams": 100, "expiration_date": FAR, "unit": "ks", "piece_grams": 50},
            {"name": "milk", "quantity_grams": 900, "expiration_date": FAR, "unit": "ml"},
        ])
        mock_gen.return_value = _day("eggs", "milk")
        plan = await client.post(
            "/api/plan?days=1", headers=auth_headers, json={"meals_per_day": 1, "people_count": 2}
        )
        plan_id = plan.json()["plan_id"]
        assert (await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)).status_code == 200
        entry_id = (await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)).json()[0]["id"]
        assert (await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/cook", headers=auth_headers)).status_code == 200
        assert await _units(client, auth_headers) == {"milk": ("ml", None)}

        assert (await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/uncook", headers=auth_headers)).status_code == 200
        fridge = (await client.get("/api/fridge", headers=auth_headers)).json()
        assert sorted((i["name"], i["quantity_grams"], i["unit"], i["piece_grams"]) for i in fridge) == [
            ("eggs", 100, "ks", 50),
            ("milk", 900, "ml", None),
        ]


@pytest.mark.usefixtures("households_on")
class TestHouseholdMove:
    async def test_a_moved_row_keeps_its_unit(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        inviter = await _consenting_inviter(db_session)
        assert test_user.household_id is not None and inviter.household_id is not None
        target = inviter.household_id
        db_session.add(StockItem(
            household_id=test_user.household_id, name="eggs", quantity_grams=360, unit="ks", piece_grams=60,
        ))
        await db_session.flush()
        code = await _invite(db_session, inviter, test_user.email)

        resp = await client.post(JOIN_URL, json={"code": code})

        assert resp.status_code == 204, resp.text
        db_session.expire_all()
        stock = (await db_session.execute(select(StockItem))).scalars().all()
        assert [(s.household_id, s.unit, s.piece_grams) for s in stock] == [(target, "ks", 60)]


def _scanned(**kw: Any) -> ScannedReceiptItem:
    return ScannedReceiptItem.model_validate(
        {"name": "eggs", "quantity_grams": 600, "item_type": "ingredient", "shelf_life_days": 21, **kw}
    )


class TestScan:
    @pytest.mark.parametrize(
        ("fields", "expected"),
        [
            ({"unit": "ks", "count": 10}, ("ks", 60)),
            ({"unit": "KS ", "count": 10.0}, ("ks", 60)),
            ({"unit": "ml"}, ("ml", None)),
            ({"unit": "ml", "count": 3}, ("ml", None)),
            ({"unit": "g"}, ("g", None)),
            ({}, ("g", None)),
            ({"unit": "pcs", "count": 10}, ("g", None)),
            ({"unit": 7}, ("g", None)),
            ({"unit": "ks"}, ("g", None)),
            ({"unit": "ks", "count": 0}, ("g", None)),
            ({"unit": "ks", "count": -2}, ("g", None)),
            ({"unit": "ks", "count": 2.5}, ("g", None)),
            ({"unit": "ks", "count": "ten"}, ("g", None)),
            ({"unit": "ks", "count": True}, ("g", None)),
            ({"unit": "ks", "count": float("nan")}, ("g", None)),
        ],
    )
    def test_a_bad_unit_or_count_falls_back_to_grams_and_never_fails(
        self, fields: dict[str, Any], expected: tuple[str, float | None]
    ) -> None:
        assert _scan_unit(_scanned(**fields)) == expected

    def test_a_piece_over_the_cap_is_grams(self) -> None:
        assert _scan_unit(_scanned(quantity_grams=12_000, unit="ks", count=2)) == ("g", None)

    @pytest.mark.parametrize(
        ("grams", "count"), [(0, 3), (-120, 3), (600, 1_000_000_000)]
    )
    def test_a_zero_negative_or_absurd_piece_is_grams(self, grams: float, count: int) -> None:
        # A piece weight <= 0 would pass the scan and then fail the whole
        # fridge save at the DTO's gt=0; a tiny one is a misread count.
        item = _scanned(unit="ks", count=count).model_copy(update={"quantity_grams": grams})
        assert _scan_unit(item) == ("g", None)

    def test_the_schema_adds_three_optional_fields_and_no_bounds(self) -> None:
        props = ScannedReceiptItem.model_json_schema()["properties"]
        for field in ("unit", "count", "packs"):
            assert field not in ScannedReceiptItem.model_json_schema().get("required", [])
            assert "minimum" not in str(props[field]) and "maximum" not in str(props[field])

    @patch("app.api.fridge.extract_items_from_receipt", new_callable=AsyncMock)
    async def test_the_scan_returns_the_unit_and_keeps_the_grams(
        self, mock_extract: AsyncMock, client: AsyncClient
    ) -> None:
        items = [
            _scanned(unit="ks", count=10),
            _scanned(name="milk", quantity_grams=1000, unit="ml"),
            _scanned(name="flour", quantity_grams=1000, unit="kg"),
        ]
        mock_extract.return_value = ReceiptScanResponse(purchase_date=None, items=items)
        resp = await client.post(
            "/api/fridge/scan", files={"file": ("r.jpg", b"\xff\xd8\xff\xe0" + b"\x00" * 64, "image/jpeg")}
        )
        assert resp.status_code == 200, resp.text
        got = {i["name"]: (i["quantity_grams"], i["unit"], i["piece_grams"]) for i in resp.json()["items"]}
        # An egg is stored at the weight a recipe takes for one.
        assert got == {"eggs": (550, "ks", 55), "milk": (1000, "ml", None), "flour": (1000, "g", None)}

    @pytest.mark.parametrize(
        ("fields", "pack"),
        [
            ({"name": "eidam", "quantity_grams": 200, "packs": 2}, 100),
            ({"name": "eidam", "quantity_grams": 200, "packs": 1}, 200),
            ({"name": "banana", "quantity_grams": 864}, None),
            # A count nobody means, and one that is no count.
            ({"name": "eidam", "quantity_grams": 200, "packs": 40}, 5),
            ({"name": "eidam", "quantity_grams": 200, "packs": 90}, None),
            ({"name": "eidam", "quantity_grams": 200, "packs": "two"}, None),
            ({"name": "eidam", "quantity_grams": 200, "packs": 0}, None),
            # Counted and weighed anew, so the size of the shop's pack is gone.
            ({"name": "kidney beans in brine", "quantity_grams": 800, "packs": 2, "unit": "ks", "count": 2}, None),
            ({"name": "eggs", "quantity_grams": 1200, "packs": 2, "unit": "ks", "count": 20}, None),
        ],
    )
    @patch("app.api.fridge.extract_items_from_receipt", new_callable=AsyncMock)
    async def test_the_scan_says_how_big_a_pack_is(
        self, mock_extract: AsyncMock, client: AsyncClient, fields: dict[str, Any], pack: float | None
    ) -> None:
        mock_extract.return_value = ReceiptScanResponse(purchase_date=None, items=[_scanned(**fields)])
        resp = await client.post(
            "/api/fridge/scan", files={"file": ("r.jpg", b"\xff\xd8\xff\xe0" + b"\x00" * 64, "image/jpeg")}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["items"][0]["pack_grams"] == pack

    @patch("app.api.fridge.extract_items_from_food_photo", new_callable=AsyncMock)
    async def test_an_opened_pack_keeps_its_pieces_and_full_grams(
        self, mock_extract: AsyncMock, client: AsyncClient
    ) -> None:
        pack = FoodPhotoItem(
            name="eggs", quantity_grams=600, item_type="ingredient", shelf_life_days=21,
            opened=True, unit="ks", count=10,
        )
        mock_extract.return_value = FoodPhotoScanResponse(items=[pack])
        resp = await client.post(
            "/api/fridge/scan?source=food_photo",
            files={"file": ("p.jpg", b"\xff\xd8\xff\xe0" + b"\x00" * 64, "image/jpeg")},
        )
        assert resp.status_code == 200, resp.text
        item = resp.json()["items"][0]
        # The review asks how much is left, in grams of the full pack.
        assert (item["opened"], item["quantity_grams"], item["unit"], item["piece_grams"]) == (True, 550, "ks", 55)


def _stock_lines(template: str, stock: list[StockItemDTO]) -> list[str]:
    req = MealPlanRequest(meals_per_day=1, people_count=2, stock_items=stock)
    out = _prompts_env.get_template(template).render(
        **req.model_dump(), youngest=None, frozen_meals=[], slots_to_generate=["main_course"], replaced_meals=[],
    )
    return [line.strip() for line in out.splitlines() if re.match(r"\s*— \w+: [\d.]+ g", line)]


class TestMealPlanPrompt:
    @pytest.mark.parametrize("template", ["meal_plan.jinja", "meal_plan_partial.jinja"])
    def test_pieces_add_the_count_and_grams_stay_the_amount(self, template: str) -> None:
        lines = _stock_lines(template, [
            StockItemDTO(name="eggs", quantity_grams=360, unit="ks", piece_grams=60, need_to_use=True),
            StockItemDTO(name="bananas", quantity_grams=300, unit="ks", piece_grams=120),
            StockItemDTO(name="milk", quantity_grams=1000, unit="ml"),
            StockItemDTO(name="rice", quantity_grams=500),
        ])
        assert lines == [
            "— eggs: 360.0 g (6 ks)",
            "— bananas: 300.0 g (2.5 ks)",
            "— milk: 1000.0 g",
            "— rice: 500.0 g",
        ]

    @pytest.mark.parametrize("template", ["meal_plan.jinja", "meal_plan_partial.jinja"])
    def test_open_food_has_its_own_list(self, template: str) -> None:
        today = date.today()
        stock = [
            StockItemDTO(name="olives", quantity_grams=130, opened_on=today),
            StockItemDTO(name="feta", quantity_grams=80, opened_on=today, need_to_use=True),
            StockItemDTO(name="rice", quantity_grams=500),
        ]

        def lists(items: list[StockItemDTO]) -> dict[str, list[str]]:
            req = MealPlanRequest(meals_per_day=1, people_count=2, stock_items=items)
            out = _prompts_env.get_template(template).render(
                **req.model_dump(), youngest=None, frozen_meals=[], slots_to_generate=["main_course"], replaced_meals=[],
            )
            return {
                kind: re.findall(r"— (\w+)", rows)
                for kind, rows in re.findall(r'<user_content type="(\w*stock)">(.*?)</user_content>', out, re.S)
            }

        assert lists(stock) == {"urgent_stock": ["feta"], "open_stock": ["olives"], "stock": ["rice"]}
        assert lists(stock[2:]) == {"urgent_stock": ["none"], "stock": ["rice"]}

    def test_the_simulated_fridge_keeps_the_unit(self) -> None:
        meal = PlannedMeal(
            name="Omelette", meal_type=MealType.LIGHT_LUNCH,
            ingredients=[IngredientAmount(name="eggs", quantity_grams=120)], steps=["Cook it"],
        )
        left = subtract_used_from_fridge(
            [StockItemDTO(name="eggs", quantity_grams=360, unit="ks", piece_grams=60)], [meal]
        )
        assert [(i.quantity_grams, i.unit, i.piece_grams) for i in left] == [(240, "ks", 60)]
