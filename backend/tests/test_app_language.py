"""One language: what the model writes follows the app's language.

The SPA names its language in Accept-Language on every request (authFetch), so
the request itself says which language to write in. The account's
``User.language`` only follows it (AuthContext's sync) and may still lag when a
plan is asked for right after a switch or a login: every test here keeps the two
apart on purpose, and the header has to win.
"""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.meal_types import MealType
from app.models.db_models import MealPlan, User
from app.models.plan_models import (
    FoodPhotoScanResponse,
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
    ReceiptScanResponse,
    SingleDayResponse,
)

JPEG = b"\xff\xd8\xff\xe0" + b"\0" * 64

#: (the account's language, the app's, the one the model must write in)
CASES = pytest.mark.parametrize(
    ("account", "app", "written"),
    [
        ("English", "cs", "Czech"),
        ("Czech", "en", "English"),
        # Not the SPA: no header, or one naming no language of the app. The
        # account answers, as it does for an error message.
        ("Czech", None, "Czech"),
        ("Czech", "de-DE,fr;q=0.8", "Czech"),
        # A language the app no longer offers reads as English, as its emails do.
        ("German", None, "English"),
    ],
)


def _headers(app: str | None) -> dict[str, str]:
    return {} if app is None else {"Accept-Language": app}


def _day() -> SingleDayResponse:
    return SingleDayResponse(meals=[
        PlannedMeal(
            name="Dish", meal_type=MealType.LIGHT_LUNCH, steps=["Cook"],
            ingredients=[IngredientAmount(name="rice", name_en="rice", quantity_grams=200)],
        )
    ])


class TestTheModelWritesInTheAppsLanguage:
    @CASES
    async def test_a_plan(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User,
        account: str, app: str | None, written: str,
    ) -> None:
        test_user.language = account
        with patch(
            "app.services.plan_service.generate_single_day", new_callable=AsyncMock, return_value=_day(),
        ) as generate:
            resp = await client.post(
                "/api/plan?days=1", headers=_headers(app),
                # What a request body says about it never counts.
                json={"meals_per_day": 1, "people_count": 2, "language": "Klingon"},
            )
        assert resp.status_code == 200, resp.text
        assert generate.call_args.args[0].language == written
        # Stored with the plan: regenerate, edits and leftovers read it there.
        plan = await db_session.get(MealPlan, resp.json()["plan_id"])
        assert plan is not None
        assert json.loads(plan.request_json)["language"] == written

    @CASES
    async def test_cook_now(
        self, client: AsyncClient, test_user: User, account: str, app: str | None, written: str,
    ) -> None:
        test_user.language = account
        with patch(
            "app.api.recipe.generate_partial_day", new_callable=AsyncMock, return_value=_day(),
        ) as generate:
            resp = await client.post(
                "/api/recipe/generate", headers=_headers(app),
                json={"meal_type": "main_course", "people_count": 2},
            )
        assert resp.status_code == 200, resp.text
        assert generate.call_args.args[0].language == written

    @CASES
    @pytest.mark.parametrize("source", ["receipt", "food_photo"])
    async def test_a_scan(
        self, client: AsyncClient, test_user: User, source: str,
        account: str, app: str | None, written: str,
    ) -> None:
        test_user.language = account
        empty: ReceiptScanResponse | FoodPhotoScanResponse = (
            ReceiptScanResponse(items=[]) if source == "receipt" else FoodPhotoScanResponse(items=[])
        )
        with (
            patch(f"app.api.fridge.extract_items_from_{source}", new_callable=AsyncMock, return_value=empty) as extract,
            patch("app.api.fridge.normalize_item_names", new_callable=AsyncMock, return_value=[]),
        ):
            resp = await client.post(
                f"/api/fridge/scan?source={source}", headers=_headers(app),
                files={"file": ("f.jpg", JPEG, "image/jpeg")},
            )
        assert resp.status_code == 200, resp.text
        assert extract.call_args.kwargs["language"] == written


class TestNamesAreReadInTheAppsLanguage:
    """Tables keyed by language: a Czech name must find the Czech one."""

    async def test_the_keep_time_of_a_food_added_by_hand(self, client: AsyncClient, test_user: User) -> None:
        test_user.language = "English"
        ask = {"name": "kuřecí prsa"}
        assert (await client.post("/api/fridge/keep-time", json=ask)).json()["keeps"] is None
        resp = await client.post("/api/fridge/keep-time", json=ask, headers=_headers("cs"))
        assert resp.json()["keeps"] is not None

    async def test_the_cooking_temperatures_of_an_unsaved_recipe(
        self, client: AsyncClient, test_user: User,
    ) -> None:
        test_user.language = "English"
        ask = {"ingredients": [{"name": "kuřecí prsa", "quantity_grams": 200}], "meal_entry_id": None}
        resp = await client.post("/api/plan/cook-temperatures", json=ask, headers=_headers("cs"))
        assert [line["category"] for line in resp.json()["lines"]] == ["poultry"]


class TestAStoredPlanKeepsItsLanguage:
    async def test_regenerating_a_czech_plan_from_an_english_app_stays_czech(
        self, client: AsyncClient, test_user: User,
    ) -> None:
        test_user.language = "English"
        with patch(
            "app.services.plan_service.generate_single_day", new_callable=AsyncMock, return_value=_day(),
        ):
            made = await client.post(
                "/api/plan?days=1", headers=_headers("cs"), json={"meals_per_day": 1, "people_count": 2},
            )
        with patch("app.api.plan.generate_partial_day", new_callable=AsyncMock, return_value=_day()) as again:
            resp = await client.post(
                f"/api/plan/{made.json()['plan_id']}/regenerate", headers=_headers("en"), json={"frozen_meals": []},
            )
        assert resp.status_code == 200, resp.text
        req = again.call_args.kwargs.get("req") or again.call_args.args[0]
        assert isinstance(req, MealPlanRequest)
        assert req.language == "Czech"


def _llm_day(name: str, name_en: str | None) -> LlmDayResponse:
    return LlmDayResponse(meals=[
        GeneratedMeal(
            name="Jídlo", meal_type=MealType.LIGHT_LUNCH, steps=["Uvařte."],
            ingredients=[IngredientAmount(name=name, name_en=name_en, quantity_grams=100)],
        )
    ])


class TestACzechAppIsStillScreened:
    """The screens' term lists are English. On a Czech plan they read the
    ``name_en`` the prompt asks for, so a Czech app on an English account must
    turn that on, or a declared allergen passes as a clean screen."""

    async def _generate(
        self, client: AsyncClient, url: str, body: dict[str, object], day: LlmDayResponse,
    ) -> tuple[int, str]:
        """The status, and the prompt the model was sent."""
        llm = MagicMock()
        llm.chat_json = AsyncMock(return_value=day)
        with patch("app.services.meal_planner.llm_client", llm):
            resp = await client.post(url, headers=_headers("cs"), json=body)
        return resp.status_code, llm.chat_json.call_args.kwargs["user_prompt"]

    @pytest.mark.parametrize(("url", "body"), [
        ("/api/plan?days=1", {"meals_per_day": 1, "people_count": 2}),
        ("/api/recipe/generate", {"meal_type": "light_lunch", "people_count": 2}),
    ])
    @pytest.mark.parametrize(("diet", "name", "name_en", "status"), [
        ({"allergens": ["milk"]}, "čedar", "cheddar cheese", 422),
        # No English name: the screen cannot read it, so it fails closed.
        ({"allergens": ["milk"]}, "čedar", None, 422),
        ({"allergens": ["milk"]}, "rýže", "rice", 200),
        ({"diet_types": ["baby_food"]}, "med", "honey", 422),
        ({"diet_types": ["baby_food"]}, "med", None, 422),
        ({"diet_types": ["baby_food"]}, "rýže", "rice", 200),
    ])
    async def test_an_english_account_in_a_czech_app(
        self, client: AsyncClient, test_user: User, url: str, body: dict[str, object],
        diet: dict[str, object], name: str, name_en: str | None, status: int,
    ) -> None:
        test_user.language = "English"
        got, prompt = await self._generate(client, url, {**body, **diet}, _llm_day(name, name_en))
        assert got == status
        assert "MUST be written in Czech" in prompt
        assert '"name_en"' in prompt
