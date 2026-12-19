"""The anonymous daily step counter (owner, Q88): POST /api/page-steps, the
count a registration adds, and GET /api/admin/stats/steps.

What has to hold: one row per day, step, page language and link tags, counted
up atomically; nothing else about a visit anywhere; no free text through an
open endpoint; and a count that fails never fails what it counts.
"""

import asyncio
from datetime import UTC, date, datetime, timedelta
from unittest.mock import patch

import pytest
from httpx import AsyncClient
from sqlalchemy import delete
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from sqlmodel import col, select

from app.core.config import settings
from app.core.rate_limit import limiter
from app.models.db_models import PageStepCount, User
from app.services import page_steps
from app.services.page_steps import count_step, prague_day
from tests.conftest import TEST_EMAIL, TEST_PASSWORD

ENDPOINT = "/api/page-steps"
REGISTER = "/api/users/register"
AD = {"utm_source": "meta", "utm_campaign": "x", "utm_content": "c-0012"}


async def _rows(session: AsyncSession) -> dict[tuple[str, ...], int]:
    rows = (await session.execute(select(PageStepCount))).scalars().all()
    return {(r.step, r.locale, r.utm_source, r.utm_campaign, r.utm_content): r.count for r in rows}


class TestBrowserSteps:
    async def test_each_step_counts_up_its_own_row(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        for step in ("landing", "landing", "register_open", "demo"):
            resp = await unauthed_client.post(
                ENDPOINT, json={"step": step, **AD}, headers={"Accept-Language": "cs"}
            )
            assert resp.status_code == 204
            assert resp.content == b""
        tags = ("meta", "x", "c-0012")
        assert await _rows(db_session) == {
            ("landing", "cs", *tags): 2,
            ("register_open", "cs", *tags): 1,
            ("demo", "cs", *tags): 1,
        }

    async def test_a_visit_without_tags_counts_under_empty_ones(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        assert (await unauthed_client.post(ENDPOINT, json={"step": "landing"})).status_code == 204
        assert await _rows(db_session) == {("landing", "en", "", "", ""): 1}

    @pytest.mark.parametrize(
        "body",
        [
            {"step": "register_sent"},  # the server's own step: not for a browser to claim
            {"step": "Jan Novak, +420 777 123 456"},
            {"step": ""},
            {},
            {"step": "landing", "utm_content": ["a", "list"]},
            {"step": "landing", "utm_content": "c" * 201},
        ],
    )
    async def test_refuses_anything_outside_the_closed_set(
        self, unauthed_client: AsyncClient, db_session: AsyncSession, body: dict[str, object]
    ) -> None:
        assert (await unauthed_client.post(ENDPOINT, json=body)).status_code == 422
        assert await _rows(db_session) == {}

    @pytest.mark.parametrize(
        ("sent", "stored"),
        [
            ("120212345678901234", "120212345678901234"),  # Meta's {{ad.id}}
            (" CS-Test_1.b ", "cs-test_1.b"),
            ("jan@novak.cz", "other"),
            ("Zavolejte mi prosim", "other"),
            ("{{ad.id}}", "other"),  # a macro Meta did not fill in
            ("<script>alert(1)</script>", "other"),
            ("léto", "other"),
            ("c-1\n", "c-1"),
            ("c\x00-1", "c-1"),
            ("-leading-dash", "other"),
            ("c" * 64, "c" * 64),
            ("c" * 65, "other"),
            ("   ", ""),
        ],
    )
    async def test_stores_a_tag_only_in_a_strict_shape(
        self, unauthed_client: AsyncClient, db_session: AsyncSession, sent: str, stored: str
    ) -> None:
        resp = await unauthed_client.post(ENDPOINT, json={"step": "landing", "utm_content": sent})
        assert resp.status_code == 204
        assert await _rows(db_session) == {("landing", "en", "", "", stored): 1}

    async def test_the_page_language_is_one_of_ours(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        await unauthed_client.post(
            ENDPOINT, json={"step": "landing"}, headers={"Accept-Language": "free text, here"}
        )
        assert await _rows(db_session) == {("landing", "en", "", "", ""): 1}

    async def test_invented_tags_past_the_daily_limit_share_one_row(
        self,
        unauthed_client: AsyncClient,
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(page_steps, "MAX_TAGS_PER_DAY", 2)
        # Yesterday's tags do not use up today's room.
        db_session.add(
            PageStepCount(
                day=prague_day(datetime.now(UTC)) - timedelta(days=1),
                step="landing", locale="en",
                utm_source="", utm_campaign="", utm_content="old", count=1,
            )
        )  # fmt: skip
        await db_session.commit()
        for tag in ("a1", "a2", "a3", "a4", "a1", None):
            await unauthed_client.post(ENDPOINT, json={"step": "landing", "utm_content": tag})
        # A tag already counted today keeps its own row for its other steps too.
        await unauthed_client.post(ENDPOINT, json={"step": "demo", "utm_content": "a2"})
        assert await _rows(db_session) == {
            ("landing", "en", "", "", "old"): 1,
            ("landing", "en", "", "", "a1"): 2,
            ("landing", "en", "", "", "a2"): 1,
            ("landing", "en", "other", "", ""): 2,
            ("landing", "en", "", "", ""): 1,
            ("demo", "en", "", "", "a2"): 1,
        }

    async def test_needs_no_csrf_cookie(
        self, unauthed_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "csrf_enabled", True)
        resp = await unauthed_client.post(ENDPOINT, json={"step": "landing"})
        assert resp.status_code == 204
        assert "set-cookie" not in resp.headers

    async def test_is_rate_limited_per_ip(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        limiter.reset()
        limiter.enabled = True  # conftest switches it off for every test
        try:
            codes = [
                (await unauthed_client.post(ENDPOINT, json={"step": "landing"})).status_code
                for _ in range(61)
            ]
        finally:
            limiter.enabled = False
            limiter.reset()
        assert codes == [204] * 60 + [429]
        assert await _rows(db_session) == {("landing", "en", "", "", ""): 60}


class TestRegistrationSent:
    async def test_a_new_account_counts_once_under_its_tags(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        body = {"email": "new@example.com", "accept_terms": True, "password": TEST_PASSWORD, **AD}
        with patch.object(settings, "registration_enabled", True):
            resp = await unauthed_client.post(REGISTER, json=body, headers={"Accept-Language": "cs"})
        assert resp.status_code == 201
        assert await _rows(db_session) == {("register_sent", "cs", "meta", "x", "c-0012"): 1}

    async def test_a_refused_registration_does_not_count(
        self, unauthed_client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        taken = {"email": TEST_EMAIL, "accept_terms": True, "password": TEST_PASSWORD}
        weak = {"email": "weak@example.com", "accept_terms": True, "password": "short"}
        with patch.object(settings, "registration_enabled", True):
            assert (await unauthed_client.post(REGISTER, json=taken)).status_code == 409
            assert (await unauthed_client.post(REGISTER, json=weak)).status_code == 422
        with patch.object(settings, "registration_enabled", False):
            assert (await unauthed_client.post(REGISTER, json=taken)).status_code == 403
        assert await _rows(db_session) == {}

    async def test_a_count_that_fails_does_not_fail_the_registration(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        def broken(*_: object) -> None:
            raise OperationalError("INSERT", {}, Exception("connection lost"))

        with (
            patch.object(settings, "registration_enabled", True),
            patch.object(page_steps, "insert", broken),
        ):
            resp = await unauthed_client.post(
                REGISTER,
                json={"email": "kept@example.com", "accept_terms": True, "password": TEST_PASSWORD},
            )
        assert resp.status_code == 201
        kept = await db_session.execute(select(User).where(User.email == "kept@example.com"))
        assert kept.scalars().one().id is not None
        assert await _rows(db_session) == {}


class TestTheTable:
    def test_holds_daily_totals_and_nothing_about_a_visit(self) -> None:
        """The privacy policy promises exactly this ("Which link brought you").
        A new column here needs that text read again first."""
        assert set(PageStepCount.model_fields) == {
            "day", "step", "locale", "utm_source", "utm_campaign", "utm_content", "count",
        }  # fmt: skip
        assert PageStepCount.model_fields["day"].annotation is date

    @pytest.mark.parametrize(
        ("at", "day"),
        [
            (datetime(2026, 12, 19, 22, 59, tzinfo=UTC), date(2026, 12, 19)),
            (datetime(2026, 12, 19, 23, 0, tzinfo=UTC), date(2026, 12, 20)),
            (datetime(2026, 7, 1, 22, 0, tzinfo=UTC), date(2026, 7, 2)),  # summer time
        ],
    )
    def test_a_day_is_a_prague_day(self, at: datetime, day: date) -> None:
        assert prague_day(at) == day

    async def test_visits_at_the_same_moment_all_count(self, test_engine: AsyncEngine) -> None:
        """Real connections, real commits: a read-then-write count would lose some."""
        factory = async_sessionmaker(test_engine, expire_on_commit=False)

        async def visit() -> None:
            async with factory() as session:
                await count_step(session, "landing", "en", "race", None, None)

        mine = col(PageStepCount.utm_source) == "race"
        try:
            await asyncio.gather(*(visit() for _ in range(12)))
            async with factory() as session:
                counts = (await session.execute(select(PageStepCount.count).where(mine))).scalars()
                assert list(counts) == [12]
        finally:
            async with factory() as session:
                await session.execute(delete(PageStepCount).where(mine))
                await session.commit()


class TestAdminSteps:
    async def test_non_admin_gets_403(self, client: AsyncClient) -> None:
        assert (await client.get("/api/admin/stats/steps")).status_code == 403

    async def test_one_row_per_day_language_and_tags_with_the_steps_as_columns(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        test_user.is_admin = True
        db_session.add(test_user)
        today = prague_day(datetime.now(UTC))

        def row(days_ago: int, step: str, ad: str, count: int, locale: str = "cs") -> PageStepCount:
            return PageStepCount(
                day=today - timedelta(days=days_ago), step=step, locale=locale,
                utm_source="meta" if ad else "", utm_campaign="", utm_content=ad, count=count,
            )  # fmt: skip

        db_session.add_all(
            [
                row(0, "landing", "a1", 9),
                row(0, "register_open", "a1", 3),
                row(0, "register_sent", "a1", 1),
                row(0, "landing", "a2", 20),
                row(0, "demo", "", 2, "en"),
                row(29, "landing", "a1", 5),
                row(30, "landing", "a1", 100),  # out of the 30 days
            ]
        )
        await db_session.commit()
        resp = await client.get("/api/admin/stats/steps")
        assert resp.status_code == 200
        assert resp.json()["days"] == 30
        got = [
            (
                r["day"], r["locale"], r["utm_content"],
                r["landing"], r["register_open"], r["register_sent"], r["demo"],
            )
            for r in resp.json()["rows"]
        ]  # fmt: skip
        assert got == [
            (today.isoformat(), "cs", "a2", 20, 0, 0, 0),
            (today.isoformat(), "cs", "a1", 9, 3, 1, 0),
            (today.isoformat(), "en", "", 0, 0, 0, 2),
            ((today - timedelta(days=29)).isoformat(), "cs", "a1", 5, 0, 0, 0),
        ]
