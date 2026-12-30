"""Tests for the admin stats API (Phase 3): the require_admin gate, SQL
aggregation correctness, and range/granularity validation."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.email_normalize import normalize_email
from app.core.security import get_password_hash
from app.models.db_models import LlmUsage, MachineGeneration, ProviderBill, User
from app.services.llm_cost import cost_of

_ENDPOINTS = [
    "/api/admin/stats/overview",
    "/api/admin/stats/usage",
    "/api/admin/stats/costs",
    "/api/admin/stats/activity",
]


async def _make_admin(db_session: AsyncSession, test_user: User) -> int:
    test_user.is_admin = True
    db_session.add(test_user)
    await db_session.flush()
    assert test_user.id is not None
    return test_user.id


def _usage(
    user_id: int,
    surface: str = "meal_plan",
    provider: str = "gemini",
    total: int = 100,
    prompt: int = 10,
    completion: int = 5,
    created_at: datetime | None = None,
) -> LlmUsage:
    row = LlmUsage(
        user_id=user_id,
        surface=surface,
        provider=provider,
        model="gemini-2.5-flash",
        prompt_tokens=prompt,
        completion_tokens=completion,
        total_tokens=total,
    )
    if created_at is not None:
        row.created_at = created_at
    return row


def _gen(
    user_id: int, surface: str = "meal_plan", created_at: datetime | None = None
) -> MachineGeneration:
    row = MachineGeneration(user_id=user_id, surface=surface, output_json="{}")
    if created_at is not None:
        row.created_at = created_at
    return row


class TestAdminGate:
    @pytest.mark.parametrize("path", _ENDPOINTS)
    async def test_non_admin_gets_403(
        self, client: AsyncClient, auth_headers: dict[str, str], path: str
    ) -> None:
        # test_user defaults to is_admin=False.
        resp = await client.get(path, headers=auth_headers)
        assert resp.status_code == 403


class TestOverview:
    async def test_aggregates(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        uid = await _make_admin(db_session, test_user)
        db_session.add_all(
            [
                _usage(uid, "meal_plan", total=100),
                _usage(uid, "receipt_scan", total=40),
                _gen(uid, "meal_plan"),
                _gen(uid, "meal_plan"),
                _gen(uid, "receipt_scan"),
            ]
        )
        await db_session.flush()

        resp = await client.get("/api/admin/stats/overview", headers=auth_headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["total_users"] == 1
        assert body["admin_users"] == 1
        assert body["active_users_30d"] == 1
        assert body["llm_calls"] == 2
        assert body["prompt_tokens"] == 20
        assert body["total_tokens"] == 140
        surf = {s["surface"]: s["count"] for s in body["generations_by_surface"]}
        assert surf == {"meal_plan": 2, "receipt_scan": 1}


class TestUsageStats:
    async def test_every_cut_adds_up_to_the_total(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
    ) -> None:
        uid = await _make_admin(db_session, test_user)
        trial = User(
            email="other@example.com", normalized_email=normalize_email("other@example.com"),
            hashed_password=get_password_hash("OtherPass123"), subscription_status="trialing",
        )
        db_session.add(trial)
        await db_session.flush()
        assert trial.id is not None
        now = datetime.now(UTC)
        job = _usage(uid, "food_lookup", total=20, created_at=now)
        gone = _usage(uid, "meal_plan", total=40, created_at=now)
        job.user_id = gone.user_id = None  # the nightly job, and somebody who deleted the account
        db_session.add_all([
            _usage(uid, "meal_plan", total=1_000_000, prompt=400_000, created_at=now),
            _usage(trial.id, "receipt_scan", total=50, created_at=now - timedelta(days=2)),
            _usage(uid, "meal_plan", "openai", total=30, created_at=now - timedelta(days=30)),
            job, gone,
            _usage(uid, "meal_plan", total=7, created_at=now - timedelta(days=31)),  # the window before
            _usage(uid, "meal_plan", total=9, created_at=now - timedelta(days=62)),  # before both
        ])
        await db_session.flush()

        resp = await client.get("/api/admin/stats/usage?granularity=day", headers=auth_headers)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert len(body["series"]) == 31  # the quiet days are there too
        assert [b["period"] for b in body["series"]] == sorted(b["period"] for b in body["series"])
        assert (body["totals"]["calls"], body["totals"]["total_tokens"]) == (5, 1_000_140)
        assert (body["previous"]["calls"], body["previous"]["total_tokens"]) == (1, 7)
        for cut in ("series", "by_surface", "by_model", "by_payer"):
            for field in ("calls", "prompt_tokens", "total_tokens", "czk"):
                assert sum(r[field] for r in body[cut]) == pytest.approx(body["totals"][field]), (cut, field)
        assert body["totals"]["czk"] == pytest.approx(
            sum(
                cost_of(prompt, total, provider, "gemini-2.5-flash") * settings.eur_czk_rate
                for prompt, total, provider in [
                    (400_000, 1_000_000, "gemini"), (10, 50, "gemini"), (10, 30, "openai"), (10, 20, "gemini"),
                    (10, 40, "gemini"),
                ]
            )
        )
        assert body["by_surface"][0]["key"] == "meal_plan"
        assert {r["key"]: r["total_tokens"] for r in body["by_payer"]} == {"ours": 1_000_030, "trial": 50, "job": 20, "gone": 40}
        assert [(p["email"], p["payer"], p["calls"]) for p in body["top_people"]] == [
            (test_user.email, "ours", 2), ("other@example.com", "trial", 1),
        ]
        assert body["people"] == 2

    async def test_our_own_tests_are_the_rest_of_the_bills_of_the_months_it_touches(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
    ) -> None:
        uid = await _make_admin(db_session, test_user)
        db_session.add(_usage(uid, "meal_plan", total=1_000_000, prompt=1_000_000, created_at=datetime(2026, 7, 5, tzinfo=UTC)))
        db_session.add_all([
            ProviderBill(month=date(2026, m, 1), provider=provider, czk=Decimal(czk), read_on=date(2026, m, 28))
            for m, provider, czk in ((5, "gemini", 9), (6, "gemini", 40), (7, "gemini", 90), (7, "openai", 0), (8, "gemini", 9))
        ])
        await db_session.flush()
        body = (await client.get("/api/admin/stats/usage?from=2026-06-30&to=2026-07-31", headers=auth_headers)).json()
        by_app = body["totals"]["czk"]
        assert 0 < by_app < 90
        assert [(t["month"], t["provider"], t["read_on"]) for t in body["tests"]] == [
            ("2026-07-01", "gemini", "2026-07-28"), ("2026-07-01", "openai", "2026-07-28"), ("2026-06-01", "gemini", "2026-06-28"),
        ]
        assert [t["czk"] for t in body["tests"]] == pytest.approx([90 - by_app, 0, 40])

    @pytest.mark.parametrize(("granularity", "first", "count"), [
        ("week", "2026-06-29", 5), ("month", "2026-07-01", 1),
    ])
    async def test_a_week_starts_on_monday_and_no_period_is_missing(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
        granularity: str, first: str, count: int,
    ) -> None:
        uid = await _make_admin(db_session, test_user)
        db_session.add(_usage(uid, total=5, created_at=datetime(2026, 7, 31, 23, 59, tzinfo=UTC)))
        db_session.add(_usage(uid, total=5, created_at=datetime(2026, 7, 1, tzinfo=UTC)))
        await db_session.flush()
        resp = await client.get(
            f"/api/admin/stats/usage?from=2026-07-01&to=2026-07-31&granularity={granularity}", headers=auth_headers,
        )
        series = resp.json()["series"]
        assert (series[0]["period"], len(series)) == (first, count)
        assert sum(b["calls"] for b in series) == 2


class TestActivity:
    async def test_series_and_surface(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        uid = await _make_admin(db_session, test_user)
        now = datetime.now(UTC)
        db_session.add_all(
            [
                _gen(uid, "meal_plan", now),
                _gen(uid, "receipt_scan", now),
                _gen(uid, "meal_plan", now - timedelta(days=1)),
            ]
        )
        await db_session.flush()

        resp = await client.get("/api/admin/stats/activity", headers=auth_headers)
        assert resp.status_code == 200
        body = resp.json()
        assert sum(b["generations"] for b in body["series"]) == 3
        surf = {s["surface"]: s["count"] for s in body["by_surface"]}
        assert surf == {"meal_plan": 2, "receipt_scan": 1}


class TestValidation:
    async def test_from_after_to_is_422(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        await _make_admin(db_session, test_user)
        resp = await client.get(
            "/api/admin/stats/usage?from=2026-07-10&to=2026-07-01",
            headers=auth_headers,
        )
        assert resp.status_code == 422

    async def test_bad_granularity_is_422(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        await _make_admin(db_session, test_user)
        resp = await client.get(
            "/api/admin/stats/usage?granularity=hour", headers=auth_headers
        )
        assert resp.status_code == 422

    async def test_range_too_large_is_422(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        await _make_admin(db_session, test_user)
        resp = await client.get(
            "/api/admin/stats/usage?from=2020-01-01&to=2026-01-01",
            headers=auth_headers,
        )
        assert resp.status_code == 422

    async def test_far_future_to_does_not_500(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        # `to` at date.max previously overflowed on `to + 1 day` → 500. It's now
        # clamped to today, so the request succeeds (empty window is fine).
        await _make_admin(db_session, test_user)
        for path in ("/api/admin/stats/usage", "/api/admin/stats/activity"):
            resp = await client.get(f"{path}?to=9999-12-31", headers=auth_headers)
            assert resp.status_code == 200, path
