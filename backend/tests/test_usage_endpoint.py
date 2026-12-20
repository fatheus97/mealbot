"""Tests for GET /api/usage/me (per-user aggregation) and the route→row seam
(a real generation persists an LlmUsage row)."""

from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import ClassVar
from unittest.mock import AsyncMock, MagicMock, patch

import instructor
import pytest
from fastapi import Depends
from httpx import ASGITransport, AsyncClient
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlmodel import col, delete, select

from app.api.deps import get_current_user, usage_capture
from app.core.config import settings
from app.core.email_normalize import normalize_email
from app.core.legal import HEALTH_CONSENT_VERSION
from app.core.meal_types import MealType
from app.core.security import get_password_hash
from app.db import get_session
from app.llm.client import llm_client
from app.models.db_models import LlmUsage, User
from app.models.plan_models import GeneratedMeal, IngredientAmount, LlmDayResponse
from tests.conftest import TEST_PASSWORD


def _usage(
    user_id: int, surface: str, prompt: int, completion: int, total: int
) -> LlmUsage:
    return LlmUsage(
        user_id=user_id,
        surface=surface,
        provider="gemini",
        model="gemini-2.5-flash",
        prompt_tokens=prompt,
        completion_tokens=completion,
        total_tokens=total,
    )


def _stub_provider(food: str = "chicken breast") -> MagicMock:
    """A provider client that answers every request with _fake_day, 300 tokens."""
    completion = SimpleNamespace(
        usage_metadata=SimpleNamespace(
            prompt_token_count=30, candidates_token_count=10, total_token_count=300
        )
    )

    async def create_with_completion(**kwargs: object) -> tuple[LlmDayResponse, object]:
        hooks = kwargs["hooks"]
        assert isinstance(hooks, instructor.hooks.Hooks)
        hooks.emit_completion_response(completion)  # as instructor does per request
        return _fake_day(food), completion

    stub = MagicMock()
    stub.chat.completions.create_with_completion = AsyncMock(side_effect=create_with_completion)
    return stub


def _fake_day(food: str) -> LlmDayResponse:
    # Mirrors what llm_client.chat_json returns for a day generation: the
    # LLM-facing schema (leftover_of is server-assigned and absent from it).
    return LlmDayResponse(
        meals=[
            GeneratedMeal(
                name="Test Lunch",
                meal_type=MealType.LIGHT_LUNCH,
                ingredients=[
                    IngredientAmount(name=food, quantity_grams=300),
                    IngredientAmount(name="rice", quantity_grams=200),
                ],
                steps=["Cook chicken", "Serve with rice"],
            )
        ]
    )


class TestUsageMeEndpoint:
    async def test_empty_usage(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        resp = await client.get("/api/usage/me", headers=auth_headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["by_surface"] == []
        assert body["total"] == {
            "calls": 0,
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
        }

    async def test_aggregates_by_surface(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        uid = test_user.id
        assert uid is not None
        db_session.add_all(
            [
                _usage(uid, "meal_plan", 10, 20, 100),
                _usage(uid, "meal_plan", 5, 5, 50),
                _usage(uid, "receipt_scan", 1, 2, 8),
            ]
        )
        await db_session.flush()

        resp = await client.get("/api/usage/me", headers=auth_headers)
        assert resp.status_code == 200
        body = resp.json()

        assert body["total"]["calls"] == 3
        assert body["total"]["prompt_tokens"] == 16
        assert body["total"]["total_tokens"] == 158

        by_surface = {s["surface"]: s for s in body["by_surface"]}
        assert by_surface["meal_plan"]["calls"] == 2
        assert by_surface["meal_plan"]["total_tokens"] == 150
        assert by_surface["receipt_scan"]["calls"] == 1
        assert by_surface["receipt_scan"]["total_tokens"] == 8

    async def test_ordered_by_total_desc(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        uid = test_user.id
        assert uid is not None
        db_session.add_all(
            [
                _usage(uid, "receipt_scan", 1, 1, 5),
                _usage(uid, "meal_plan", 1, 1, 500),
            ]
        )
        await db_session.flush()

        resp = await client.get("/api/usage/me", headers=auth_headers)
        surfaces = [s["surface"] for s in resp.json()["by_surface"]]
        assert surfaces == ["meal_plan", "receipt_scan"]

    async def test_does_not_leak_other_users(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        uid = test_user.id
        assert uid is not None
        other = User(
            email="other@example.com",
            normalized_email=normalize_email("other@example.com"),
            hashed_password=get_password_hash("OtherPassword123"),
        )
        db_session.add(other)
        await db_session.flush()
        other_id = other.id
        assert other_id is not None

        db_session.add_all(
            [
                _usage(uid, "meal_plan", 1, 1, 10),
                _usage(other_id, "meal_plan", 999, 999, 9999),
            ]
        )
        await db_session.flush()

        resp = await client.get("/api/usage/me", headers=auth_headers)
        body = resp.json()
        # Only the caller's own row is counted.
        assert body["total"]["total_tokens"] == 10
        assert body["total"]["calls"] == 1


class TestUsageRecordedByGenerationRoute:
    """Route→row seam: driving the REAL generation path (only the provider API
    mocked, so _call_with_fallback runs and the ContextVar bucket fills) must
    persist an LlmUsage row. Every other route test patches at the service
    layer, leaving the bucket empty — so this is the sole guard on the wiring
    (Depends(usage_capture(...)) + record_llm_usage in the route)."""

    @patch.object(llm_client, "_get_client")
    async def test_plan_generation_persists_usage_row(
        self,
        mock_get_client: MagicMock,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Force the real (non-mock) client path regardless of the CI env's
        # LLM_MOCK, and stub whatever provider heads the chain — so this is
        # independent of LLM_MOCK / LLM_MODELS.
        monkeypatch.setattr(settings, "llm_mock", False)
        mock_get_client.return_value = _stub_provider()

        resp = await client.post(
            "/api/plan?days=1",
            headers=auth_headers,
            json={"meals_per_day": 1, "people_count": 2},
        )
        assert resp.status_code == 200

        uid = test_user.id
        assert uid is not None
        rows = (
            (await db_session.execute(select(LlmUsage).where(LlmUsage.user_id == uid)))
            .scalars()
            .all()
        )
        assert len(rows) == 1
        row = rows[0]
        assert row.surface == "meal_plan"
        assert row.total_tokens == 300
        assert row.meal_plan_id is not None


@pytest.fixture
async def own_sessions(test_engine: AsyncEngine) -> AsyncGenerator[tuple[AsyncClient, int]]:
    """A committed user and an app wired as in production: every request has its
    own session and loads the user in it. The shared ``db_session`` cannot show
    what outlives a rollback, it loses the whole test's rows."""
    from app.main import app

    email = "failed-usage@example.com"
    async with AsyncSession(test_engine, expire_on_commit=False) as s:
        user = User(
            email=email, normalized_email=normalize_email(email), hashed_password=get_password_hash(TEST_PASSWORD),
            email_verified_at=datetime.now(UTC),
            health_consent_at=datetime.now(UTC), health_consent_version=HEALTH_CONSENT_VERSION,
        )
        s.add(user)
        await s.commit()
    uid = user.id
    assert uid is not None

    async def own_connection() -> AsyncGenerator[AsyncSession]:
        async with AsyncSession(test_engine, expire_on_commit=False) as s:
            yield s

    async def load_user(session: AsyncSession = Depends(get_session)) -> User:
        found = await session.get(User, uid)
        assert found is not None
        return found

    app.dependency_overrides[get_session] = own_connection
    app.dependency_overrides[get_current_user] = load_user
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            yield c, uid
    finally:
        app.dependency_overrides.clear()
        async with AsyncSession(test_engine) as s:
            await s.execute(delete(User).where(col(User.id) == uid))
            await s.commit()


class TestUsageOfAFailedRequest:
    """The calls of a request that ends in an error were paid for as well. Until
    they were recorded, someone whose diet the model cannot keep to could ask
    again and again and never reach the monthly cap."""

    #: Every answer has fish in it, so the screen refuses each one.
    BODY: ClassVar[dict[str, object]] = {"meals_per_day": 1, "people_count": 2, "allergens": ["fish"]}

    @pytest.fixture
    def asked(self, monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
        """What the provider was asked."""
        provider = _stub_provider("cod fillet")
        monkeypatch.setattr(settings, "llm_mock", False)
        monkeypatch.setattr(llm_client, "_get_client", lambda *_: provider)
        asked = provider.chat.completions.create_with_completion
        assert isinstance(asked, AsyncMock)
        return asked

    @pytest.mark.parametrize(
        ("url", "more", "surface"),
        [("/api/plan?days=1", {}, "meal_plan"), ("/api/recipe/generate", {"meal_type": "light_lunch"}, "single_recipe")],
    )
    async def test_a_refused_request_counts_against_the_cap(
        self, own_sessions: tuple[AsyncClient, int], test_engine: AsyncEngine, asked: AsyncMock,
        monkeypatch: pytest.MonkeyPatch, url: str, more: dict[str, object], surface: str,
    ) -> None:
        client, uid = own_sessions
        body = {**self.BODY, **more}
        resp = await client.post(url, json=body)
        assert resp.status_code == 422, resp.text
        calls = asked.await_count
        assert calls > 1
        async with AsyncSession(test_engine) as s:
            rows = (await s.execute(select(LlmUsage).where(LlmUsage.user_id == uid))).scalars().all()
            assert [(r.surface, r.total_tokens, r.meal_plan_id) for r in rows] == [(surface, 300, None)] * calls

        monkeypatch.setattr(settings, "usage_cap_enabled", True)
        monkeypatch.setattr(settings, "usage_cap_paid_eur", 0.000001)
        assert (await client.post(url, json=body)).status_code == 429
        assert asked.await_count == calls

    async def test_a_failed_write_leaves_the_request_its_own_error(
        self, own_sessions: tuple[AsyncClient, int], asked: AsyncMock, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        client, _ = own_sessions
        commit = AsyncMock(side_effect=SQLAlchemyError("down"))
        monkeypatch.setattr(AsyncSession, "commit", commit)
        resp = await client.post("/api/plan?days=1", json=self.BODY)
        monkeypatch.undo()
        assert resp.status_code == 422, resp.text
        assert asked.await_count and commit.await_count

    def test_an_unknown_surface_fails_at_startup(self) -> None:
        with pytest.raises(ValueError, match="unknown usage surface"):
            usage_capture("meal_plans")
