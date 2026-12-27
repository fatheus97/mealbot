"""Unit tests for the shared fridge/plan service helpers extracted to remove
the duplicated bucket-merge / flatten / snapshot-decode / entry-mapping logic."""
import json
from datetime import date
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.core.meal_types import MealType
from app.models.db_models import MealEntry
from app.models.plan_models import (
    ConsumedBatch,
    IngredientAmount,
    MealEntrySummary,
    PlannedMeal,
    StockItemDTO,
)
from app.services.fridge_service import (
    flatten_fridge_batches,
    merge_into_fridge_buckets,
)
from app.services.kitchen import HouseholdId
from app.services.plan_service import put_food_back

_MEAL_JSON = PlannedMeal(
    name="Soup",
    meal_type=MealType.SOUP,
    ingredients=[
        IngredientAmount(name="rice", quantity_grams=200),
        IngredientAmount(name="salt", quantity_grams=1, is_spice=True),  # excluded
    ],
    steps=["Simmer"],
).model_dump_json()


def _entry(meal_json: str = _MEAL_JSON, snapshot: str | None = None, id: int | None = 1) -> MealEntry:
    return MealEntry(
        id=id, household_id=1, meal_plan_id=1, day_index=1, meal_index=1,
        name="Soup", meal_type="soup", meal_json=meal_json,
        consumed_snapshot_json=snapshot,
    )


class TestMergeIntoFridgeBuckets:
    def test_sums_on_key_match_preserving_existing_name(self) -> None:
        out = merge_into_fridge_buckets(
            [StockItemDTO(name="Rice", quantity_grams=200)],
            [StockItemDTO(name="rice", quantity_grams=300)],  # case-insensitive match
        )
        assert len(out) == 1
        assert out[0].name == "Rice"  # existing casing kept
        assert out[0].quantity_grams == 500

    def test_ors_need_to_use(self) -> None:
        out = merge_into_fridge_buckets(
            [StockItemDTO(name="rice", quantity_grams=100, need_to_use=False)],
            [StockItemDTO(name="rice", quantity_grams=1, need_to_use=True)],
        )
        assert out[0].need_to_use is True

    def test_distinct_expiration_are_separate_buckets(self) -> None:
        out = merge_into_fridge_buckets(
            [],
            [
                StockItemDTO(name="milk", quantity_grams=100, expiration_date=date(2026, 1, 1)),
                StockItemDTO(name="milk", quantity_grams=100, expiration_date=date(2026, 2, 1)),
            ],
        )
        assert len(out) == 2

    def test_accepts_consumed_batch_incoming(self) -> None:
        # The whole point of the shared helper: restore passes ConsumedBatch.
        out = merge_into_fridge_buckets(
            [StockItemDTO(name="rice", quantity_grams=100)],
            [ConsumedBatch(name="rice", quantity_grams=50)],
        )
        assert out[0].quantity_grams == 150


class TestFlattenFridgeBatches:
    def test_drops_fully_consumed_batches(self) -> None:
        out = flatten_fridge_batches({
            "rice": [
                StockItemDTO(name="rice", quantity_grams=100),
                StockItemDTO(name="rice", quantity_grams=0),  # consumed → dropped
            ],
            "milk": [StockItemDTO(name="milk", quantity_grams=50)],
        })
        assert sorted((i.name, i.quantity_grams) for i in out) == [
            ("milk", 50.0), ("rice", 100.0),
        ]


class TestPutFoodBack:
    @pytest.mark.parametrize(
        "snapshot",
        [None, "{not valid json", '[{"name": "rice", "quantity_grams": 200}, {"bad": 1}]'],
    )
    async def test_an_unreadable_record_puts_nothing_back(self, snapshot: str | None) -> None:
        # Never a guess from the recipe, never the readable part of a record:
        # either would invent food. No session is needed to do nothing.
        session = MagicMock()
        with patch(
            "app.services.plan_service.restore_consumed_batches", new_callable=AsyncMock
        ) as restore:
            await put_food_back(session, HouseholdId(1), _entry(snapshot=snapshot))
        restore.assert_not_awaited()

    async def test_what_the_cook_took_goes_back_once_with_its_date(self) -> None:
        batch = {"name": "rice", "quantity_grams": 200, "expiration_date": "2026-01-01", "need_to_use": True}
        entry = _entry(snapshot=json.dumps([batch]))
        with patch(
            "app.services.plan_service.restore_consumed_batches", new_callable=AsyncMock
        ) as restore:
            await put_food_back(MagicMock(), HouseholdId(1), entry)
            await put_food_back(MagicMock(), HouseholdId(1), entry)
        restore.assert_awaited_once()
        (_, _, used) = restore.await_args.args if restore.await_args else (None, None, [])
        assert [(b.name, b.quantity_grams, b.expiration_date, b.need_to_use) for b in used] == [
            ("rice", 200, date(2026, 1, 1), True)
        ]


class TestMealEntrySummaryFromEntry:
    def test_maps_fields(self) -> None:
        entry = _entry(id=42)
        entry.is_favorite = True
        summary = MealEntrySummary.from_entry(entry)
        assert summary.id == 42
        assert summary.name == "Soup"
        assert summary.is_favorite is True

    def test_requires_populated_id(self) -> None:
        with pytest.raises(AssertionError):
            MealEntrySummary.from_entry(_entry(id=None))


def test_merge_sums_existing_rows_that_share_a_key() -> None:
    """A join brings both sides' batches of one item; a merge must keep them all."""
    existing = [
        StockItemDTO(name="Rice", quantity_grams=100),
        StockItemDTO(name="rice", quantity_grams=500, need_to_use=True),
    ]

    merged = merge_into_fridge_buckets(existing, [StockItemDTO(name="RICE", quantity_grams=50)])

    assert [(m.name, m.quantity_grams, m.need_to_use) for m in merged] == [("Rice", 650, True)]
