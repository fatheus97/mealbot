"""Tests for POST /api/auth/demo — ephemeral user creation and expiry cleanup."""
import itertools
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from unittest.mock import patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select, update

from app.core.cookies import ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME
from app.core.country_whitelist import COUNTRY_CODES, SUPPORTED_COUNTRIES, normalize_country
from app.core.language_whitelist import normalize_language
from app.core.legal import HEALTH_CONSENT_VERSION
from app.llm.client import LLMClient
from app.llm.demo_cs import CS
from app.models.db_models import MachineGeneration, PantryStaple, StockItem, User
from app.models.plan_models import SingleDayResponse
from app.scripts import demouser_cleanup
from app.services.demo_user import _FRIDGE_SEED
from app.services.meal_planner import _demo_dishes_to_avoid


class TestPublicConfig:
    async def test_config_reports_demo_mode_true(self, unauthed_client: AsyncClient) -> None:
        with (
            patch("app.core.config.settings.demo_mode", True),
            patch("app.core.config.settings.registration_enabled", False),
            patch("app.core.config.settings.stripe_price_id_annual", None),
        ):
            resp = await unauthed_client.get("/api/config")
        assert resp.status_code == 200
        assert resp.json() == {
            "demo_mode": True,
            "registration_enabled": False,
            "annual_billing_available": False,
            "households_enabled": False,
        }

    async def test_config_reports_demo_mode_false(self, unauthed_client: AsyncClient) -> None:
        with (
            patch("app.core.config.settings.demo_mode", False),
            patch("app.core.config.settings.registration_enabled", False),
            patch("app.core.config.settings.stripe_price_id_annual", None),
        ):
            resp = await unauthed_client.get("/api/config")
        assert resp.status_code == 200
        assert resp.json() == {
            "demo_mode": False,
            "registration_enabled": False,
            "annual_billing_available": False,
            "households_enabled": False,
        }

    async def test_config_reports_registration_enabled(
        self, unauthed_client: AsyncClient
    ) -> None:
        # Frontend gates the Register UI on this — a value change here is a
        # user-visible behavior change, so the shape is locked in tests.
        with (
            patch("app.core.config.settings.demo_mode", False),
            patch("app.core.config.settings.registration_enabled", True),
            patch("app.core.config.settings.stripe_price_id_annual", None),
        ):
            resp = await unauthed_client.get("/api/config")
        assert resp.status_code == 200
        assert resp.json() == {
            "demo_mode": False,
            "registration_enabled": True,
            "annual_billing_available": False,
            "households_enabled": False,
        }


class TestCountriesEndpoint:
    async def test_countries_returns_every_entry_with_its_code(
        self, unauthed_client: AsyncClient
    ) -> None:
        # Unauthenticated — the country list is public, same trust level as
        # /api/config. The frontend picker fetches this on mount so the
        # picker can never offer a value PATCH will reject.
        resp = await unauthed_client.get("/api/countries")
        assert resp.status_code == 200
        entries = resp.json()["entries"]
        names = [e["name"] for e in entries]
        # Must contain every canonical entry — the set is the source of truth.
        assert set(names) == SUPPORTED_COUNTRIES
        # Sorted for deterministic responses / caching.
        assert names == sorted(names)
        # The picker names each entry from its code: one without a code would
        # show up blank.
        assert {e["name"]: e["code"] for e in entries} == COUNTRY_CODES

    def test_every_country_has_a_distinct_alpha2_code(self) -> None:
        assert set(COUNTRY_CODES) == SUPPORTED_COUNTRIES
        codes = list(COUNTRY_CODES.values())
        assert [c for c in codes if not re.fullmatch(r"[A-Z]{2}", c)] == []
        # Two names on one code would show the same label twice.
        assert len(set(codes)) == len(codes)


class TestDemoSession:
    async def test_happy_path_creates_user_and_seeds_fridge(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        with patch("app.core.config.settings.demo_mode", True):
            resp = await unauthed_client.post("/api/auth/demo")
        assert resp.status_code == 200
        body = resp.json()
        # Cookies set, not access_token in body.
        assert ACCESS_COOKIE_NAME in unauthed_client.cookies
        assert REFRESH_COOKIE_NAME in unauthed_client.cookies
        assert body["is_demo"] is True
        assert body["email"].startswith("demo+")

        result = await db_session.execute(select(User).where(User.is_demo == True))  # noqa: E712
        users = result.scalars().all()
        assert len(users) == 1

        assert users[0].household_id is not None
        stock = await db_session.execute(
            select(StockItem).where(col(StockItem.household_id) == users[0].household_id)
        )
        assert len(stock.scalars().all()) > 0

    async def test_a_czech_visitor_gets_a_czech_kitchen(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # „Vyzkoušet demo" stands on the Czech ad pages. It opened an American
        # account with "Chicken breast" in the fridge and English recipes.
        with patch("app.core.config.settings.demo_mode", True):
            resp = await unauthed_client.post(
                "/api/auth/demo", headers={"Accept-Language": "cs"}
            )
        assert resp.status_code == 200
        assert (resp.json()["language"], resp.json()["country"]) == ("Czech", "Czech Republic")

        rows = await db_session.execute(select(StockItem.name))
        names = {name.lower() for name in rows.scalars().all()}
        # What the ready plan left of it: the chicken is spoken for.
        assert {"rýže", "řecký jogurt"} <= names

        # The recipes cook from that fridge: every ingredient is in it by name.
        names = {CS[name.lower()] for name, *_ in _FRIDGE_SEED}
        for day in range(1, 7):
            plan = LLMClient._mock_response(
                SingleDayResponse, {"meals_per_day": 4, "day_index": day, "language": "Czech"}
            )
            for meal in plan.meals:
                assert {i.name for i in meal.ingredients} <= names, meal.name

    async def test_the_demo_opens_on_todays_meals(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # It opened on "you have no plan yet", and the visitor had to fill in a
        # form before there was anything to see.
        with (
            patch("app.core.config.settings.demo_mode", True),
            patch.object(LLMClient, "_mock_response", wraps=LLMClient._mock_response) as mock_llm,
        ):
            resp = await unauthed_client.post("/api/auth/demo", headers={"Accept-Language": "cs"})
        assert resp.status_code == 200
        assert mock_llm.call_count == 3  # canned answers, one per day, never a paid call

        plans = (await unauthed_client.get("/api/plan")).json()
        assert [(p["start_date"], p["status"]) for p in plans] == [(date.today().isoformat(), "planned")]
        entries = (await unauthed_client.get(f"/api/plan/{plans[0]['id']}/meals")).json()
        assert len(entries) == 9  # three days, three meals
        assert len({e["name"] for e in entries}) == 9
        assert not any(e["cooked_at"] for e in entries)

        # The plan took its food, and the fridge still has something to show.
        fridge = (await unauthed_client.get("/api/fridge")).json()
        assert len(fridge) >= 6
        to_buy = (await unauthed_client.get("/api/shopping")).json()
        assert "Kuřecí prsa" in str(to_buy)  # three days need more than there was
        generated = await db_session.execute(select(MachineGeneration))
        assert generated.scalars().all() == []  # not a person's plan: nothing to learn from

    async def test_regenerate_in_a_czech_demo_gives_other_czech_dishes(
        self, unauthed_client: AsyncClient
    ) -> None:
        # It answered in English, with the same three dishes for every day and
        # a second breakfast where the lunch was.
        with patch("app.core.config.settings.demo_mode", True):
            await unauthed_client.post("/api/auth/demo", headers={"Accept-Language": "cs"})
        unauthed_client.headers.update({
            "X-CSRF-Token": unauthed_client.cookies["mealbot_csrf"], "Accept-Language": "cs",
        })
        draft = await unauthed_client.post("/api/plan", params={"days": 3}, json={"meals_per_day": 3})
        assert draft.status_code == 200, draft.text
        before = [m for d in draft.json()["days"] for m in d["meals"]]
        # Not the dishes of the plan the demo opened with.
        ready = (await unauthed_client.get("/api/plan")).json()[-1]["id"]
        had = {e["name"] for e in (await unauthed_client.get(f"/api/plan/{ready}/meals")).json()}
        assert had and not had & {m["name"] for m in before}
        again = await unauthed_client.post(
            f"/api/plan/{draft.json()['plan_id']}/regenerate",
            json={"frozen_meals": [{"day_index": 0, "meal_index": 0}]},
        )
        assert again.status_code == 200, again.text
        after = [m for d in again.json()["days"] for m in d["meals"]]
        assert after[0]["name"] == before[0]["name"]  # the locked one
        assert [m["meal_type"] for m in after] == [m["meal_type"] for m in before]
        assert not {m["name"] for m in before[1:]} & {m["name"] for m in after}
        assert {m["name"] for m in after} <= set(CS.values())

    @pytest.mark.parametrize(
        ("avoid", "never"),
        [
            (["cibule"], {"cibule"}),
            (["Cibuli", "rajce"], {"cibule", "cherry rajčata"}),  # as people type it
            (["kuře"], {"kuřecí prsa"}),
            (["sýr", "onion"], {"čedar", "cibule"}),  # a kind of food; the other language
        ],
    )
    async def test_the_demo_leaves_out_what_somebody_avoids(
        self, unauthed_client: AsyncClient, avoid: list[str], never: set[str]
    ) -> None:
        # Somebody who typed "cibule" got onion in the next plan.
        with patch("app.core.config.settings.demo_mode", True):
            await unauthed_client.post("/api/auth/demo", headers={"Accept-Language": "cs"})
        unauthed_client.headers.update({
            "X-CSRF-Token": unauthed_client.cookies["mealbot_csrf"], "Accept-Language": "cs",
        })
        consent = await unauthed_client.post(
            "/api/users/health-consent", json={"version": HEALTH_CONSENT_VERSION}
        )
        assert consent.status_code == 200, consent.text
        draft = await unauthed_client.post(
            "/api/plan", params={"days": 3}, json={"meals_per_day": 3, "avoid_ingredients": avoid}
        )
        assert draft.status_code == 200, draft.text
        again = await unauthed_client.post(
            f"/api/plan/{draft.json()['plan_id']}/regenerate",
            json={"frozen_meals": [{"day_index": 0, "meal_index": 0}]},
        )
        assert again.status_code == 200, again.text
        one = await unauthed_client.post(
            "/api/recipe/generate", json={"meal_type": "main_course", "avoid_ingredients": avoid}
        )
        assert one.status_code == 200, one.text
        meals = [m for plan in (draft, again) for d in plan.json()["days"] for m in d["meals"]]
        for meal in [*meals, one.json()["recipe"]]:
            assert not never & {i["name"] for i in meal["ingredients"]}, meal["name"]

    async def test_a_demo_that_cannot_avoid_everything_still_answers(self) -> None:
        # Every breakfast has eggs or rice or potatoes. An avoided food is a
        # wish: the last of them gives way, an allergy never does.
        avoided = _demo_dishes_to_avoid(["vejce", "rýže", "brambory", "olivový olej", "", "xyz"])
        assert [bool(dishes) for dishes in avoided] == [True, True, True, False, False, False]
        plan = LLMClient._mock_response(
            SingleDayResponse, {"slots": ["breakfast"], "avoided": avoided, "language": "Czech"}
        )
        assert not {"vejce", "rýže"} & {i.name for i in plan.meals[0].ingredients}

    @pytest.mark.parametrize("allergens", [[], ["milk", "eggs"]], ids=["anybody", "no milk or eggs"])
    async def test_cook_now_in_the_demo_does_not_repeat_itself(
        self, unauthed_client: AsyncClient, allergens: list[str]
    ) -> None:
        # Every request was answered with the first dish of the list.
        with patch("app.core.config.settings.demo_mode", True):
            await unauthed_client.post("/api/auth/demo", headers={"Accept-Language": "cs"})
        unauthed_client.headers.update({
            "X-CSRF-Token": unauthed_client.cookies["mealbot_csrf"], "Accept-Language": "cs",
        })
        if allergens:
            consent = await unauthed_client.post(
                "/api/users/health-consent", json={"version": HEALTH_CONSENT_VERSION}
            )
            assert consent.status_code == 200, consent.text
        dishes = []
        for _ in range(4):
            resp = await unauthed_client.post(
                "/api/recipe/generate", json={"meal_type": "savory_breakfast", "allergens": allergens}
            )
            assert resp.status_code == 200, resp.text
            dishes.append(resp.json()["recipe"]["name"])
        assert all(a != b for a, b in itertools.pairwise(dishes)), dishes
        assert len(set(dishes)) >= 3, dishes

    async def test_each_session_creates_distinct_user(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        with patch("app.core.config.settings.demo_mode", True):
            r1 = await unauthed_client.post("/api/auth/demo")
            r2 = await unauthed_client.post("/api/auth/demo")
        assert r1.json()["email"] != r2.json()["email"]
        assert r1.json()["id"] != r2.json()["id"]

    async def test_demo_mode_disabled_returns_404(self, unauthed_client: AsyncClient) -> None:
        with patch("app.core.config.settings.demo_mode", False):
            resp = await unauthed_client.post("/api/auth/demo")
        assert resp.status_code == 404

    # Demo session refresh-row expiry is asserted in
    # tests/test_auth_api.py::TestDemoSession::test_demo_session_capped_at_demo_session_expire,
    # which goes through the cookie-aware AsyncClient. No duplicate here.

    async def test_expired_demo_users_cleaned_up_on_next_session(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        with patch("app.core.config.settings.demo_mode", True):
            await unauthed_client.post("/api/auth/demo")

        # Back-date the existing demo user so it looks expired
        result = await db_session.execute(select(User).where(User.is_demo == True))  # noqa: E712
        old_user = result.scalars().first()
        assert old_user is not None
        old_id = old_user.id
        old_user.created_at = datetime.now(UTC) - timedelta(hours=3)
        db_session.add(old_user)
        await db_session.commit()

        # Next session call should sweep the old user and create a fresh one
        with patch("app.core.config.settings.demo_mode", True):
            resp = await unauthed_client.post("/api/auth/demo")
        assert resp.status_code == 200

        result2 = await db_session.execute(select(User).where(User.is_demo == True))  # noqa: E712
        remaining = result2.scalars().all()
        assert len(remaining) == 1
        assert remaining[0].id != old_id

    async def test_sweep_purges_pantry_staples(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # Regression: PUT /api/staples has no demo guard, so a demo visitor can own a
        # PantryStaple, and PantryStaple.user_id had no ondelete. When the sweep's
        # purge list omitted the table, the final delete(User) raised IntegrityError —
        # and since the sweep runs FIRST in POST /api/auth/demo, that wedged demo
        # session creation for every later visitor until the rows were cleaned by hand.
        # Staples now belong to the household, which goes with its last member, so
        # this pins that the sweep still takes them along and still succeeds.
        with patch("app.core.config.settings.demo_mode", True):
            await unauthed_client.post("/api/auth/demo")

        result = await db_session.execute(select(User).where(User.is_demo == True))  # noqa: E712
        old_user = result.scalars().first()
        assert old_user is not None and old_user.household_id is not None
        old_household_id = old_user.household_id
        db_session.add(PantryStaple(household_id=old_household_id, name="Olive oil"))
        old_user.created_at = datetime.now(UTC) - timedelta(hours=3)
        db_session.add(old_user)
        await db_session.commit()

        with patch("app.core.config.settings.demo_mode", True):
            resp = await unauthed_client.post("/api/auth/demo")
        assert resp.status_code == 200

        staples = await db_session.execute(
            select(PantryStaple).where(col(PantryStaple.household_id) == old_household_id)
        )
        assert staples.scalars().all() == []
        result2 = await db_session.execute(select(User).where(User.is_demo == True))  # noqa: E712
        assert [u.id for u in result2.scalars().all()] == [resp.json()["id"]]

    async def test_the_scheduled_job_sweeps_without_a_next_visitor(
        self,
        unauthed_client: AsyncClient,
        db_session: AsyncSession,
        test_user: User,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        with patch("app.core.config.settings.demo_mode", True):
            expired = (await unauthed_client.post("/api/auth/demo")).json()["id"]
            fresh = (await unauthed_client.post("/api/auth/demo")).json()["id"]
        three_hours_ago = datetime.now(UTC) - timedelta(hours=3)
        await db_session.execute(
            update(User).where(col(User.id).in_([expired, test_user.id])).values(created_at=three_hours_ago)
        )

        @asynccontextmanager
        async def _session() -> AsyncIterator[AsyncSession]:
            yield db_session
            # What the job left uncommitted, its own session would lose.
            assert not db_session.in_transaction()

        monkeypatch.setattr(demouser_cleanup, "async_session_factory", _session)
        await demouser_cleanup.main()

        left = (await db_session.execute(select(User.id))).scalars().all()
        assert set(left) == {fresh, test_user.id}

    async def test_seeded_preferences_pass_their_own_whitelists(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # Regression: the seed set country="US", an ISO code. `normalize_country`
        # only accepts names from SUPPORTED_COUNTRIES, so PATCH /api/users would
        # have 400'd it — but the user never got that far, because
        # PreferencesForm validates `country` against the same canonical list
        # (GET /api/countries) and DISABLES "Save preferences" while it doesn't
        # match. Result: a demo session could not change ANY preference at all.
        #
        # Asserting through the normalizers rather than against a literal string
        # so this catches the next bad seed too, not just the one that shipped.
        with patch("app.core.config.settings.demo_mode", True):
            resp = await unauthed_client.post("/api/auth/demo")
        assert resp.status_code == 200

        result = await db_session.execute(select(User).where(User.is_demo == True))  # noqa: E712
        user = result.scalars().first()
        assert user is not None
        assert user.country is not None
        assert normalize_country(user.country) == user.country
        assert user.language is not None
        assert normalize_language(user.language) == user.language
