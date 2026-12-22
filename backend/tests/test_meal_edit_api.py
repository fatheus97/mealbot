"""Tests for PATCH /api/plan/{plan_id}/days/{day_index}/meals/{meal_index}.

Covers the two edit regimes (pre- vs post-confirm), the food an edited
confirmed meal holds following its new recipe, favorite re-embedding,
validation, and addressing errors.
"""
import unicodedata
from collections.abc import Iterator
from datetime import date, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.dietary import Allergen
from app.core.meal_types import MealType
from app.models.db_models import MealEntry
from app.models.plan_models import (
    IngredientAmount,
    PlannedMeal,
    SingleDayResponse,
)
from app.services.allergen_screen import UNSCREENABLE_TERM, screen_meals_for_allergens


def _fake_day() -> SingleDayResponse:
    """One light-lunch meal: chicken 300g + rice 200g."""
    return SingleDayResponse(
        meals=[
            PlannedMeal(
                name="Test Lunch",
                meal_type=MealType.LIGHT_LUNCH,
                ingredients=[
                    IngredientAmount(name="chicken breast", quantity_grams=300),
                    IngredientAmount(name="rice", quantity_grams=200),
                ],
                steps=["Cook chicken", "Serve with rice"],
            )
        ]
    )


_EDIT_BODY = {
    "name": "Edited Tofu Bowl",
    "ingredients": [
        {"name": "tofu", "quantity_grams": 250},
        {"name": "rice", "quantity_grams": 150},
    ],
    "steps": ["Press tofu", "Fry", "Serve over rice"],
    "total_time_minutes": 25,
}


async def _create_plan(client: AsyncClient, auth_headers: dict[str, str]) -> int:
    resp = await client.post(
        "/api/plan?days=1",
        headers=auth_headers,
        json={"meals_per_day": 1, "people_count": 2},
    )
    assert resp.status_code == 200
    plan_id: int = resp.json()["plan_id"]
    return plan_id


class TestMealEdit:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_preconfirm_updates_response_json(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day()
        plan_id = await _create_plan(client, auth_headers)

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        assert resp.status_code == 200
        edited = resp.json()
        assert edited["name"] == "Edited Tofu Bowl"
        # meal_type is preserved from the original meal, not overwritten.
        assert edited["meal_type"] == "light_lunch"
        assert edited["total_time_minutes"] == 25

        # GET the plan detail — response_json must reflect the edit.
        detail = await client.get(f"/api/plan/{plan_id}", headers=auth_headers)
        assert detail.status_code == 200
        meal = detail.json()["days"][0]["meals"][0]
        assert meal["name"] == "Edited Tofu Bowl"
        assert {i["name"] for i in meal["ingredients"]} == {"tofu", "rice"}
        assert meal["steps"] == ["Press tofu", "Fry", "Serve over rice"]

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_postconfirm_syncs_response_and_meal_entry(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day()
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[
                {"name": "chicken breast", "quantity_grams": 600},
                {"name": "rice", "quantity_grams": 400},
            ],
        )
        plan_id = await _create_plan(client, auth_headers)
        assert (
            await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        ).status_code == 200

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        assert resp.status_code == 200

        # response_json updated…
        detail = await client.get(f"/api/plan/{plan_id}", headers=auth_headers)
        assert detail.json()["days"][0]["meals"][0]["name"] == "Edited Tofu Bowl"

        # …and the denormalized MealEntry.name updated (drives history/cookbook).
        meals = await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        assert meals.json()[0]["name"] == "Edited Tofu Bowl"

        # …and MealEntry.meal_json rewritten (the copy cookbook/RAG read from).
        from app.db import get_session
        from app.main import app
        from app.models.db_models import MealEntry

        # Look the session override up by key, not by positional index —
        # robust if another dependency is overridden before this point.
        session_dep = app.dependency_overrides[get_session]
        async for session in session_dep():
            entry = (
                await session.execute(
                    select(MealEntry).where(MealEntry.meal_plan_id == plan_id)
                )
            ).scalars().first()
            assert entry is not None
            stored = PlannedMeal.model_validate_json(entry.meal_json)
            assert stored.name == "Edited Tofu Bowl"
            assert {i.name for i in stored.ingredients} == {"tofu", "rice"}
            break

    @patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock)
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_reembeds_favorite(
        self,
        mock_gen: AsyncMock,
        mock_embed: AsyncMock,
        client: AsyncClient,
        auth_headers: dict[str, str],
    ) -> None:
        mock_gen.return_value = _fake_day()
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[
                {"name": "chicken breast", "quantity_grams": 600},
                {"name": "rice", "quantity_grams": 400},
            ],
        )
        plan_id = await _create_plan(client, auth_headers)
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        entry_id = (
            await client.get(f"/api/plan/{plan_id}/meals", headers=auth_headers)
        ).json()[0]["id"]

        # Favorite it (embeds once), then reset so we isolate the edit's call.
        await client.post(
            f"/api/plan/{plan_id}/meals/{entry_id}/favorite",
            headers=auth_headers,
            json={"is_favorite": True},
        )
        mock_embed.reset_mock()

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        assert resp.status_code == 200
        mock_embed.assert_awaited_once()

    @patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock)
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_nonfavorite_does_not_embed(
        self,
        mock_gen: AsyncMock,
        mock_embed: AsyncMock,
        client: AsyncClient,
        auth_headers: dict[str, str],
    ) -> None:
        mock_gen.return_value = _fake_day()
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[
                {"name": "chicken breast", "quantity_grams": 600},
                {"name": "rice", "quantity_grams": 400},
            ],
        )
        plan_id = await _create_plan(client, auth_headers)
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        assert resp.status_code == 200
        mock_embed.assert_not_awaited()

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_rejects_oversized_name(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day()
        plan_id = await _create_plan(client, auth_headers)

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json={**_EDIT_BODY, "name": "x" * 201},
        )
        assert resp.status_code == 422

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_rejects_overlong_step(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day()
        plan_id = await _create_plan(client, auth_headers)

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json={**_EDIT_BODY, "steps": ["y" * 1001]},
        )
        assert resp.status_code == 422

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_rejects_empty_name(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        # min_length=1 closes the server-side gap the frontend guards client-side.
        mock_gen.return_value = _fake_day()
        plan_id = await _create_plan(client, auth_headers)

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json={**_EDIT_BODY, "name": ""},
        )
        assert resp.status_code == 422

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_finished_plan_rejected(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        # A finished plan is a historical record — editing is blocked (reopen first).
        mock_gen.return_value = _fake_day()
        await client.put(
            "/api/fridge",
            headers=auth_headers,
            json=[
                {"name": "chicken breast", "quantity_grams": 600},
                {"name": "rice", "quantity_grams": 400},
            ],
        )
        plan_id = await _create_plan(client, auth_headers)
        await client.post(f"/api/plan/{plan_id}/confirm", headers=auth_headers)
        assert (
            await client.post(f"/api/plan/{plan_id}/finish", headers=auth_headers)
        ).status_code == 200

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        assert resp.status_code == 409
        assert "finished" in resp.json()["detail"].lower()

    async def test_edit_nonexistent_plan_404(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        resp = await client.patch(
            "/api/plan/99999/days/0/meals/0",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        assert resp.status_code == 404

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_day_index_out_of_bounds(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day()
        plan_id = await _create_plan(client, auth_headers)

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/5/meals/0",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        assert resp.status_code == 422
        assert "day_index" in resp.json()["detail"]

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_meal_index_out_of_bounds(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day()
        plan_id = await _create_plan(client, auth_headers)

        resp = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/9",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        assert resp.status_code == 422
        assert "meal_index" in resp.json()["detail"]


# Confirm's date rule reads the server's day.
TODAY = date.today()
SOON, LATER = TODAY + timedelta(days=2), TODAY + timedelta(days=9)

Grams = dict[tuple[str, str | None], float]


def _stock(name: str, grams: float, on: date | None = None) -> dict[str, object]:
    return {"name": name, "quantity_grams": grams, "expiration_date": on.isoformat() if on else None}


def _edit(*ingredients: tuple[str, float], steps: list[str] | None = None) -> dict[str, object]:
    return {
        "name": "Test Lunch",
        "ingredients": [{"name": n, "quantity_grams": g} for n, g in ingredients],
        "steps": steps or ["Cook chicken", "Serve with rice"],
    }


class TestEditMovesHeldFood:
    """Confirm moves each meal's food out of the fridge into the meal
    (consumed_snapshot_json). An edit of an uncooked confirmed meal moves food
    back and forth so the meal holds what its new recipe needs: cooking it then
    uses up only that, and the rest stays in the kitchen."""

    @pytest.fixture(autouse=True)
    def _day(self) -> Iterator[None]:
        with patch(
            "app.services.plan_service.generate_single_day",
            new_callable=AsyncMock,
            return_value=_fake_day(),  # chicken breast 300 g, rice 200 g
        ):
            yield

    async def _fridge(self, client: AsyncClient) -> Grams:
        grams: Grams = {}
        for i in (await client.get("/api/fridge")).json():
            key = (i["name"], i["expiration_date"])
            grams[key] = grams.get(key, 0.0) + i["quantity_grams"]
        return grams

    async def _confirmed(self, client: AsyncClient, *stock: dict[str, object]) -> int:
        assert (await client.put("/api/fridge", json=list(stock))).status_code == 200
        plan_id = await _create_plan(client, {})
        assert (await client.post(f"/api/plan/{plan_id}/confirm")).status_code == 200
        return plan_id

    async def _patch(
        self, client: AsyncClient, plan_id: int, body: dict[str, object],
        headers: dict[str, str] | None = None,
    ) -> None:
        resp = await client.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=body, headers=headers)
        assert resp.status_code == 200, resp.text

    async def _cook(
        self, client: AsyncClient, plan_id: int, action: str = "cook",
        headers: dict[str, str] | None = None,
    ) -> None:
        entry_id = (await client.get(f"/api/plan/{plan_id}/meals")).json()[0]["id"]
        resp = await client.post(f"/api/plan/{plan_id}/meals/{entry_id}/{action}", headers=headers)
        assert resp.status_code == 200, resp.text

    async def _second(self, client: AsyncClient) -> None:
        """Another plan with the same meal, confirmed on what the fridge has left."""
        second = await _create_plan(client, {})
        assert (await client.post(f"/api/plan/{second}/confirm")).status_code == 200

    async def _bought(
        self, client: AsyncClient, *stock: dict[str, object], headers: dict[str, str] | None = None
    ) -> None:
        merged = await client.post("/api/fridge/merge", json=list(stock), headers=headers)
        assert merged.status_code == 200, merged.text

    async def _tick(self, client: AsyncClient, name: str, grams: float) -> None:
        line = {"name": name, "quantity_grams": grams, "ticked": True}
        assert (await client.put("/api/shopping/ticks", json={"lines": [line]})).status_code == 200

    async def _list(
        self, client: AsyncClient, headers: dict[str, str] | None = None
    ) -> tuple[dict[str, float], list[str]]:
        body = (await client.get("/api/shopping", headers=headers)).json()
        return {i["name"]: i["quantity_grams"] for i in body["items"]}, body["ticked"]

    async def test_edit_down_returns_the_excess_with_its_date(self, client: AsyncClient) -> None:
        plan_id = await self._confirmed(
            client, _stock("chicken breast", 200, SOON), _stock("chicken breast", 400, LATER),
            _stock("rice", 400),
        )
        # Confirm took the soonest first: 200 g of SOON, 100 g of LATER.
        assert await self._fridge(client) == {
            ("chicken breast", LATER.isoformat()): 300, ("rice", None): 200,
        }

        await self._patch(client, plan_id, _edit(("chicken breast", 100), ("rice", 200)))

        # The meal keeps the 100 g that goes off first; the rest goes back
        # with the dates it came with.
        assert await self._fridge(client) == {
            ("chicken breast", SOON.isoformat()): 100,
            ("chicken breast", LATER.isoformat()): 400,
            ("rice", None): 200,
        }

    async def test_edit_down_gives_back_food_past_its_date_first(
        self, client: AsyncClient
    ) -> None:
        plan_id = await self._confirmed(
            client, _stock("chicken breast", 200, TODAY), _stock("chicken breast", 400, LATER),
            _stock("rice", 400),
        )
        # Confirm took 200 g dated today and 100 g of LATER. On the user's day,
        # tomorrow, the 200 g are past their date.
        tomorrow = {"X-User-Date": (TODAY + timedelta(days=1)).isoformat()}

        await self._patch(client, plan_id, _edit(("chicken breast", 100), ("rice", 200)), tomorrow)

        # The meal keeps fresh food; the past-dated batch goes back to the
        # fridge, where the finish screen asks about it.
        assert await self._fridge(client) == {
            ("chicken breast", TODAY.isoformat()): 200,
            ("chicken breast", LATER.isoformat()): 300,
            ("rice", None): 200,
        }

    async def test_a_decomposed_name_still_matches_what_the_meal_holds(
        self, client: AsyncClient
    ) -> None:
        nfc = "mléko"
        nfd = unicodedata.normalize("NFD", nfc)
        assert nfd != nfc
        day = SingleDayResponse(meals=[_fake_day().meals[0].model_copy(
            update={"ingredients": [IngredientAmount(name=nfc, quantity_grams=300)]}
        )])
        with patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock, return_value=day):
            plan_id = await self._confirmed(client, _stock(nfc, 600))

        # Retyped on a keyboard that sends "é" decomposed: the same milk.
        await self._patch(client, plan_id, _edit((nfd, 300)))
        assert await self._fridge(client) == {(nfc, None): 300}
        await self._patch(client, plan_id, _edit((nfd, 100)))
        assert await self._fridge(client) == {(nfc, None): 500}
        # Stored composed, as confirm and the fridge spell it.
        meal = (await client.get(f"/api/plan/{plan_id}")).json()["days"][0]["meals"][0]
        assert [i["name"] for i in meal["ingredients"]] == [nfc]

    async def test_uncooking_an_edited_meal_gives_back_what_it_holds_beyond_its_recipe(
        self, client: AsyncClient
    ) -> None:
        plan_id = await self._confirmed(client, _stock("chicken breast", 600, LATER), _stock("rice", 400))
        await self._cook(client, plan_id)
        # Edited while cooked: nothing moves yet (a cooked meal used its food).
        await self._patch(client, plan_id, _edit(("chicken breast", 100), ("rice", 200)))
        assert await self._fridge(client) == {
            ("chicken breast", LATER.isoformat()): 300, ("rice", None): 200,
        }

        await self._cook(client, plan_id, "uncook")

        # Uncooked, it holds the 100 g its recipe needs; the rest is back with
        # its date, and a finish returns only what it still holds.
        assert await self._fridge(client) == {
            ("chicken breast", LATER.isoformat()): 500, ("rice", None): 200,
        }
        assert (await client.post(f"/api/plan/{plan_id}/finish")).status_code == 200
        assert await self._fridge(client) == {
            ("chicken breast", LATER.isoformat()): 600, ("rice", None): 400,
        }

    async def test_uncooking_takes_nothing_new(self, client: AsyncClient) -> None:
        plan_id = await self._confirmed(client, _stock("chicken breast", 600), _stock("rice", 400))
        await self._cook(client, plan_id)
        await self._patch(client, plan_id, _edit(("chicken breast", 450), ("rice", 200)))

        await self._cook(client, plan_id, "uncook")

        # Only an edit of an uncooked meal takes more; an uncook only gives back.
        assert await self._fridge(client) == {("chicken breast", None): 300, ("rice", None): 200}

    async def test_edit_up_takes_more_as_confirm_would(self, client: AsyncClient) -> None:
        yesterday = TODAY - timedelta(days=1)
        plan_id = await self._confirmed(
            client, _stock("chicken breast", 400), _stock("chicken breast", 50, yesterday),
            _stock("rice", 200),
        )

        # 600 g wanted, 100 g free: it takes those, never the food past its
        # date (confirm does not either), and saves short rather than failing.
        await self._patch(client, plan_id, _edit(("chicken breast", 600), ("rice", 200)))

        assert await self._fridge(client) == {("chicken breast", yesterday.isoformat()): 50}

    async def test_a_swapped_ingredient_returns_the_old_and_takes_the_new(
        self, client: AsyncClient
    ) -> None:
        plan_id = await self._confirmed(
            client, _stock("chicken breast", 600), _stock("rice", 400), _stock("tofu", 500)
        )

        await self._patch(client, plan_id, _EDIT_BODY)  # tofu 250 g, rice 150 g

        assert await self._fridge(client) == {
            ("chicken breast", None): 600, ("rice", None): 250, ("tofu", None): 250,
        }
        # Unconfirm gives back what the meal holds now: all of it, once.
        assert (await client.post(f"/api/plan/{plan_id}/unconfirm")).status_code == 200
        assert await self._fridge(client) == {
            ("chicken breast", None): 600, ("rice", None): 400, ("tofu", None): 500,
        }

    async def test_cooking_after_an_edit_down_uses_up_only_the_new_recipe(
        self, client: AsyncClient
    ) -> None:
        plan_id = await self._confirmed(client, _stock("chicken breast", 600), _stock("rice", 400))
        await self._patch(client, plan_id, _edit(("chicken breast", 100), ("rice", 200)))

        await self._cook(client, plan_id)
        assert (await client.post(f"/api/plan/{plan_id}/finish")).status_code == 200

        assert await self._fridge(client) == {("chicken breast", None): 500, ("rice", None): 200}

    async def test_finish_after_an_edit_up_and_cook_uses_up_the_new_recipe(
        self, client: AsyncClient
    ) -> None:
        plan_id = await self._confirmed(client, _stock("chicken breast", 600), _stock("rice", 400))
        await self._patch(client, plan_id, _edit(("chicken breast", 450), ("rice", 200)))

        await self._cook(client, plan_id)
        assert (await client.post(f"/api/plan/{plan_id}/finish")).status_code == 200

        assert await self._fridge(client) == {("chicken breast", None): 150, ("rice", None): 200}

    async def test_finish_and_reopen_after_an_edit_move_the_new_recipe(
        self, client: AsyncClient
    ) -> None:
        plan_id = await self._confirmed(client, _stock("chicken breast", 600), _stock("rice", 400))
        await self._patch(client, plan_id, _edit(("chicken breast", 450), ("rice", 200)))

        # Uncooked: the finish gives back everything the meal holds…
        assert (await client.post(f"/api/plan/{plan_id}/finish")).status_code == 200
        assert await self._fridge(client) == {("chicken breast", None): 600, ("rice", None): 400}
        # …and a reopen takes the new recipe again, not the confirm-time one.
        assert (await client.post(f"/api/plan/{plan_id}/reopen")).status_code == 200
        assert await self._fridge(client) == {("chicken breast", None): 150, ("rice", None): 200}

    async def test_the_shopping_list_counts_what_an_edit_gave_back(
        self, client: AsyncClient
    ) -> None:
        # The first plan's meal takes all 300 g of chicken; the second finds none.
        first = await self._confirmed(client, _stock("chicken breast", 300), _stock("rice", 400))
        second = await _create_plan(client, {})
        assert (await client.post(f"/api/plan/{second}/confirm")).status_code == 200

        await self._patch(client, first, _edit(("chicken breast", 100), ("rice", 200)))
        await self._cook(client, first)

        # Cooking used 100 g. The 200 g left are in the kitchen for the second
        # meal, so the list buys only the rest.
        items = {i["name"]: i["quantity_grams"] for i in (await client.get("/api/shopping")).json()["items"]}
        assert items == {"chicken breast": 100}

    async def test_a_text_only_edit_moves_nothing_and_leaves_a_shortfall_alone(
        self, client: AsyncClient
    ) -> None:
        # Confirm found 100 g of the 300 g; 400 g were bought since.
        plan_id = await self._confirmed(client, _stock("chicken breast", 100), _stock("rice", 400))
        merged = await client.post("/api/fridge/merge", json=[_stock("chicken breast", 400)])
        assert merged.status_code == 200

        await self._patch(
            client, plan_id, _edit(("chicken breast", 300), ("rice", 200), steps=["Fry it"])
        )

        # Fixing a step claims nothing: what the meal lacked stays on the list.
        assert await self._fridge(client) == {("chicken breast", None): 400, ("rice", None): 200}

    async def test_cooking_takes_the_food_the_meal_lacked_at_confirm(
        self, client: AsyncClient
    ) -> None:
        # Confirm found 100 g of the 300 g; the rest was bought since, with a
        # pack nobody threw out.
        yesterday = TODAY - timedelta(days=1)
        plan_id = await self._confirmed(client, _stock("chicken breast", 100), _stock("rice", 400))
        merged = await client.post("/api/fridge/merge", json=[
            _stock("chicken breast", 400, LATER), _stock("chicken breast", 50, yesterday),
        ])
        assert merged.status_code == 200
        left = {
            ("chicken breast", LATER.isoformat()): 200,
            ("chicken breast", yesterday.isoformat()): 50,
            ("rice", None): 200,
        }

        # Undone, the fridge is as it was before the cook, however often. A
        # second tap on either takes or gives nothing more.
        for _ in range(2):
            await self._cook(client, plan_id)
            await self._cook(client, plan_id)
            assert await self._fridge(client) == left
            await self._cook(client, plan_id, "uncook")
            await self._cook(client, plan_id, "uncook")
            assert await self._fridge(client) == {**left, ("chicken breast", LATER.isoformat()): 400}

        # It still holds what it took at confirm, which the finish gives back.
        assert (await client.post(f"/api/plan/{plan_id}/finish")).status_code == 200
        assert await self._fridge(client) == {
            ("chicken breast", None): 100,
            ("chicken breast", LATER.isoformat()): 400,
            ("chicken breast", yesterday.isoformat()): 50,
            ("rice", None): 400,
        }

    async def test_food_a_cooked_meal_used_is_not_counted_for_the_next(
        self, client: AsyncClient
    ) -> None:
        first = await self._confirmed(client, _stock("rice", 400))
        second = await _create_plan(client, {})
        assert (await client.post(f"/api/plan/{second}/confirm")).status_code == 200
        assert (await client.post(
            "/api/fridge/merge", json=[_stock("chicken breast", 300)]
        )).status_code == 200

        await self._cook(client, first)

        # The 300 g went into the first meal; the second still has to buy its own.
        items = {i["name"]: i["quantity_grams"] for i in (await client.get("/api/shopping")).json()["items"]}
        assert items == {"chicken breast": 300}

    async def test_cooking_takes_the_food_bought_for_what_went_off(
        self, client: AsyncClient
    ) -> None:
        # The first meal took a pack at confirm that is past its date when it
        # is cooked, a day later. The list asked for both meals' 300 g, and
        # 300 g are in the fridge so far.
        day = {"X-User-Date": (TODAY + timedelta(days=1)).isoformat()}
        first = await self._confirmed(client, _stock("chicken breast", 300, TODAY), _stock("rice", 400))
        await self._second(client)
        await self._bought(client, _stock("chicken breast", 300, LATER), headers=day)
        assert await self._list(client, day) == ({"chicken breast": 300}, [])

        await self._cook(client, first, headers=day)

        # It used the new pack, so the second meal still has to buy its own.
        assert await self._fridge(client) == {}
        assert await self._list(client, day) == ({"chicken breast": 300}, [])
        # The undo gives back the new pack. The old one stays with the meal.
        await self._cook(client, first, "uncook", headers=day)
        assert await self._fridge(client) == {("chicken breast", LATER.isoformat()): 300}

    @pytest.mark.parametrize("loose", [200, 300])
    async def test_cooking_with_fridge_food_leaves_the_basket_to_the_other_meals(
        self, client: AsyncClient, loose: float
    ) -> None:
        # Two meals of 300 g and some in the fridge: the rest is in the basket.
        first = await self._confirmed(client, _stock("rice", 400))
        await self._second(client)
        await self._bought(client, _stock("chicken breast", loose))
        await self._tick(client, "chicken breast", 600 - loose)

        await self._cook(client, first)

        # The first meal used up the fridge's, then the basket's for what that
        # lacked. The basket still covers the second.
        assert await self._fridge(client) == {}
        assert await self._list(client) == ({"chicken breast": 300}, ["chicken breast"])

    async def test_an_undo_keeps_a_tick_that_still_covers_its_line(self, client: AsyncClient) -> None:
        # Two meals of 300 g, all ticked; 400 g of it reach the fridge.
        first = await self._confirmed(client, _stock("rice", 400))
        await self._second(client)
        await self._tick(client, "chicken breast", 600)
        await self._bought(client, _stock("chicken breast", 400))
        assert await self._list(client) == ({"chicken breast": 200}, ["chicken breast"])

        await self._cook(client, first)
        await self._cook(client, first, "uncook")

        # The 300 g are back in the fridge and no longer in the meal. Counted
        # in both, they would cover the line and end its tick.
        assert await self._list(client) == ({"chicken breast": 200}, ["chicken breast"])

    async def test_an_edit_down_keeps_another_meals_tick(self, client: AsyncClient) -> None:
        first = await self._confirmed(client, _stock("chicken breast", 300), _stock("rice", 400))
        await self._second(client)
        await self._tick(client, "chicken breast", 300)

        await self._patch(client, first, _edit(("chicken breast", 100), ("rice", 200)))

        # 200 g went back to the fridge for the second meal; the basket covers
        # the rest. The edited meal needs nothing more.
        assert await self._list(client) == ({"chicken breast": 100}, ["chicken breast"])

    async def test_a_cooked_meal_keeps_what_it_used(self, client: AsyncClient) -> None:
        plan_id = await self._confirmed(client, _stock("chicken breast", 600), _stock("rice", 400))
        await self._cook(client, plan_id)

        # After the cook the food is gone; an edit is the recipe's, not the
        # kitchen's. An uncook later gives back what it holds beyond it.
        await self._patch(client, plan_id, _edit(("chicken breast", 100), ("rice", 400)))

        assert await self._fridge(client) == {("chicken breast", None): 300, ("rice", None): 200}

    async def test_a_draft_holds_nothing_so_its_edit_moves_nothing(
        self, client: AsyncClient
    ) -> None:
        assert (await client.put("/api/fridge", json=[_stock("chicken breast", 600)])).status_code == 200
        plan_id = await _create_plan(client, {})

        await self._patch(client, plan_id, _edit(("chicken breast", 100)))

        assert await self._fridge(client) == {("chicken breast", None): 600}

    @patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock)
    @patch("app.api.recipe.embed_meal_entry", new_callable=AsyncMock)
    async def test_a_cookbook_only_cook_now_recipe_takes_nothing(
        self, _embed: AsyncMock, _reembed: AsyncMock, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # Starred in Cook Now without cooking: a record that never touched the
        # fridge (recipe.favorite_recipe), so an edit must not start to.
        assert (await client.put("/api/fridge", json=[_stock("chicken breast", 600)])).status_code == 200
        recipe = _fake_day().meals[0].model_dump(mode="json")
        starred = await client.post(
            "/api/recipe/favorite",
            json={"meal_type": recipe["meal_type"], "people_count": 1, "recipe": recipe},
        )
        assert starred.status_code == 200, starred.text
        entry = await db_session.get(MealEntry, starred.json()["id"])
        assert entry is not None

        await self._patch(client, entry.meal_plan_id, _edit(("chicken breast", 500)))

        assert await self._fridge(client) == {("chicken breast", None): 600}


def _czech_day() -> SingleDayResponse:
    """A Czech meal as the model writes it: localized names, English keys."""
    return SingleDayResponse(
        meals=[
            PlannedMeal(
                name="Omeleta",
                meal_type=MealType.LIGHT_LUNCH,
                ingredients=[
                    IngredientAmount(name="mléko", quantity_grams=100, name_en="milk"),
                    IngredientAmount(
                        name="vejce", quantity_grams=120, name_en="egg", canonical_name="egg"
                    ),
                    IngredientAmount(name="voda", quantity_grams=50, name_en="water"),
                ],
                steps=["Rozšlehejte", "Smažte"],
            )
        ]
    )


class TestEditKeepsEnglishKeys:
    """Check-in Q13: the editor sends only name, grams and the spice flag, so an
    edit used to drop every ingredient's English keys, and a Czech meal became
    unreadable to the allergen screen of every later step."""

    async def _czech_plan(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str],
        allergens: list[str] | None = None,
    ) -> int:
        mock_gen.return_value = _czech_day()
        resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={
                "meals_per_day": 1, "people_count": 2, "language": "cs",
                "allergens": allergens or [],
            },
        )
        assert resp.status_code == 200
        plan_id: int = resp.json()["plan_id"]
        return plan_id

    async def _edit(
        self, client: AsyncClient, auth_headers: dict[str, str], plan_id: int,
        ingredients: list[dict[str, object]],
    ) -> dict[str, object]:
        edit = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json={"name": "Omeleta", "ingredients": ingredients, "steps": ["Smažte"]},
        )
        assert edit.status_code == 200, edit.text
        detail = await client.get(f"/api/plan/{plan_id}", headers=auth_headers)
        stored: dict[str, object] = {
            ing["name"]: ing for ing in detail.json()["days"][0]["meals"][0]["ingredients"]
        }
        return {"response": edit.json(), "stored": stored}

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_unchanged_ingredients_keep_their_english_keys(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        plan_id = await self._czech_plan(mock_gen, client, auth_headers)

        # Grams changed, a name typed in other case: still the same ingredient.
        out = await self._edit(client, auth_headers, plan_id, [
            {"name": "MLÉKO", "quantity_grams": 200},
            {"name": "vejce", "quantity_grams": 180},
        ])

        stored = out["stored"]
        assert isinstance(stored, dict)
        assert stored["MLÉKO"]["name_en"] == "milk"
        assert stored["vejce"]["name_en"] == "egg"
        assert stored["vejce"]["canonical_name"] == "egg"

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_a_decomposed_accent_still_matches(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """Some keyboards send "é" as "e" plus a combining accent (NFD)."""
        plan_id = await self._czech_plan(mock_gen, client, auth_headers)
        nfd = "mléko"
        assert nfd != "mléko"

        out = await self._edit(client, auth_headers, plan_id, [{"name": nfd, "quantity_grams": 100}])

        stored = out["stored"]
        assert isinstance(stored, dict)
        # Stored composed: the fridge lookup compares code points.
        assert nfd not in stored
        assert stored[unicodedata.normalize("NFC", nfd)]["name_en"] == "milk"

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_a_renamed_ingredient_does_not_keep_the_old_english_name(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        plan_id = await self._czech_plan(mock_gen, client, auth_headers)

        out = await self._edit(client, auth_headers, plan_id, [
            {"name": "smetana", "quantity_grams": 50},
        ])

        stored = out["stored"]
        assert isinstance(stored, dict)
        # "voda" was water; what replaced it must not read as water.
        assert stored["smetana"]["name_en"] is None
        assert stored["smetana"]["canonical_name"] is None

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_an_english_name_sent_by_the_client_is_not_trusted(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        plan_id = await self._czech_plan(mock_gen, client, auth_headers)

        out = await self._edit(client, auth_headers, plan_id, [
            {"name": "mléko", "quantity_grams": 100, "name_en": "water"},
            {"name": "smetana", "quantity_grams": 50, "name_en": "water", "canonical_name": "egg"},
        ])

        stored = out["stored"]
        assert isinstance(stored, dict)
        assert stored["mléko"]["name_en"] == "milk"
        assert stored["smetana"]["name_en"] is None
        assert stored["smetana"]["canonical_name"] is None

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_the_edited_czech_meal_stays_readable_to_later_screens(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        """What Q13 is for: repeat and leftovers screen a stored Czech meal with
        the plan's language, which reads `name_en`; without it every ingredient
        was UNSCREENABLE and a repeat for someone with a milk allergy refused
        the meal as unreadable instead of finding the milk."""
        plan_id = await self._czech_plan(mock_gen, client, auth_headers)
        await self._edit(client, auth_headers, plan_id, [
            {"name": "mléko", "quantity_grams": 100},
            {"name": "vejce", "quantity_grams": 120},
        ])
        detail = await client.get(f"/api/plan/{plan_id}", headers=auth_headers)
        meal = PlannedMeal.model_validate(detail.json()["days"][0]["meals"][0])

        violations = screen_meals_for_allergens([meal], [Allergen.MILK], language="cs")

        assert [v.ingredient for v in violations if v.source == "ingredient"] == ["mléko"]
        assert all(v.matched_term != UNSCREENABLE_TERM for v in violations)


class TestEditAllergenWarning:
    """A user's own edit is WARNED about, never blocked.

    Withholding is right for OUR output — generation fails closed. An edit is
    the user's own recipe and their own declared allergy, so hard-blocking would
    be patronising, is trivially routed around, and would push people to keep a
    "real" copy somewhere we cannot check at all.
    """

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_edit_that_adds_a_declared_allergen_saves_and_warns(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day()
        resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2, "allergens": ["milk"]},
        )
        assert resp.status_code == 200
        plan_id = resp.json()["plan_id"]

        edit = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json={
                "name": "Creamy Pasta",
                "ingredients": [{"name": "double cream", "quantity_grams": 100}],
                "steps": ["Stir"],
                "total_time_minutes": 10,
            },
        )
        # SAVED — not rejected.
        assert edit.status_code == 200
        body = edit.json()
        assert body["name"] == "Creamy Pasta"

        warnings = body["allergen_warnings"]
        assert [w["allergen"] for w in warnings] == ["milk"]
        assert warnings[0]["source"] == "ingredient"
        assert "cream" in warnings[0]["ingredient"].lower()
        assert warnings[0]["label"]  # non-empty, for the UI

        # And it really persisted.
        detail = await client.get(f"/api/plan/{plan_id}", headers=auth_headers)
        assert detail.json()["days"][0]["meals"][0]["name"] == "Creamy Pasta"

    @pytest.mark.parametrize("typed", ["double cream", "zakysaná smetana"])
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_warns_on_a_non_english_plan_too(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str], typed: str
    ) -> None:
        """The regression that already shipped once in this PR.

        An edit body has no `name_en` and never can — no field in the editor, no
        LLM call on this path. Screening it with the PLAN's language therefore
        tagged every edited ingredient UNSCREENABLE, and the warning filter
        dropped it, so a Czech user could type "cream" back into a milk-free
        plan and be told nothing. `edit_warnings` reads the typed name itself
        for exactly this reason, against the English words and the Czech ones;
        without this test, reverting that would pass CI in silence.
        """
        mock_gen.return_value = _fake_day()
        resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={
                "meals_per_day": 1,
                "people_count": 2,
                "allergens": ["milk"],
                "language": "cs",
            },
        )
        assert resp.status_code == 200
        plan_id = resp.json()["plan_id"]

        edit = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json={
                "name": "Smetanova omacka",
                "ingredients": [{"name": typed, "quantity_grams": 100}],
                "steps": ["Michejte"],
                "total_time_minutes": 10,
            },
        )
        assert edit.status_code == 200
        warnings = edit.json()["allergen_warnings"]
        assert [w["allergen"] for w in warnings] == ["milk"], (
            "non-English plan lost its ingredient warning — is the edit screen "
            "passing the plan language again?"
        )
        assert warnings[0]["source"] == "ingredient"

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_an_allergen_added_only_in_a_step_is_warned(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day()
        resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2, "allergens": ["milk"]},
        )
        plan_id = resp.json()["plan_id"]

        edit = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json={
                "name": "Toast",
                "ingredients": [{"name": "rice", "quantity_grams": 100}],
                "steps": ["Brush with butter and serve."],
                "total_time_minutes": 5,
            },
        )
        assert edit.status_code == 200
        warnings = edit.json()["allergen_warnings"]
        assert [w["source"] for w in warnings] == ["step"]

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_clean_edit_warns_nothing(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        mock_gen.return_value = _fake_day()
        resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2, "allergens": ["milk"]},
        )
        plan_id = resp.json()["plan_id"]

        edit = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        assert edit.status_code == 200
        assert edit.json()["allergen_warnings"] == []

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_no_declared_allergens_means_no_screening(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        # The plan was never built to avoid anything, so there is nothing to
        # warn against — adding cream is just cooking.
        mock_gen.return_value = _fake_day()
        plan_id = await _create_plan(client, auth_headers)

        edit = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json={
                "name": "Creamy Pasta",
                "ingredients": [{"name": "double cream", "quantity_grams": 100}],
                "steps": ["Stir"],
                "total_time_minutes": 10,
            },
        )
        assert edit.status_code == 200
        assert edit.json()["allergen_warnings"] == []

    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_response_still_carries_every_planned_meal_field(
        self, mock_gen: AsyncMock, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        # MealEditResponse SUBCLASSES PlannedMeal precisely so old clients keep
        # working. If someone ever swaps it for a {meal, warnings} wrapper, this
        # fails instead of silently breaking the editor.
        mock_gen.return_value = _fake_day()
        plan_id = await _create_plan(client, auth_headers)
        edit = await client.patch(
            f"/api/plan/{plan_id}/days/0/meals/0",
            headers=auth_headers,
            json=_EDIT_BODY,
        )
        body = edit.json()
        for key in ("name", "meal_type", "meal_type_label", "ingredients", "steps"):
            assert key in body, key
