"""Tests for the /api/cookbook endpoints (list, count, delete)."""
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.email_normalize import normalize_email
from app.core.security import get_password_hash
from app.models.db_models import MealEntry, MealPlan, User
from tests.test_household_eaters import _member, _profile
from tests.test_household_eaters import households_on as households_on

SAMPLE_MEAL_JSON = (
    '{"name":"Chicken Curry","meal_type":"main_course","meal_type_label":"Main Course",'
    '"ingredients":[{"name":"chicken breast","quantity_grams":300,"is_spice":false}],'
    '"steps":["Dice chicken","Cook with curry powder"],"total_time_minutes":35}'
)


async def _seed_favorite(
    db_session: AsyncSession,
    user: User,
    name: str = "Chicken Curry",
    meal_type: str = "main_course",
    is_favorite: bool = True,
) -> int:
    """Create a confirmed plan + favorited MealEntry in the user's household.
    Returns meal_entry_id."""
    assert user.id is not None
    assert user.household_id is not None
    plan = MealPlan(
        household_id=user.household_id,
        created_by_user_id=user.id,
        days=1,
        meals_per_day=1,
        people_count=1,
        request_json="{}",
        response_json="{}",
        confirmed_at=datetime.now(UTC),
    )
    db_session.add(plan)
    await db_session.flush()
    assert plan.id is not None

    entry = MealEntry(
        household_id=plan.household_id,
        meal_plan_id=plan.id,
        day_index=1,
        meal_index=1,
        name=name,
        meal_type=meal_type,
        meal_json=SAMPLE_MEAL_JSON.replace("Chicken Curry", name).replace("main_course", meal_type),
        is_favorite=is_favorite,
    )
    db_session.add(entry)
    await db_session.flush()
    assert entry.id is not None
    return entry.id


class TestCookbookList:
    async def test_empty_cookbook_returns_zero(
        self, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        resp = await client.get("/api/cookbook", headers=auth_headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["total"] == 0
        assert body["items"] == []

    async def test_an_old_recipe_is_worded_like_a_new_one(
        self, client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
    ) -> None:
        entry = await db_session.get(MealEntry, await _seed_favorite(db_session, test_user))
        assert entry is not None
        entry.meal_json = entry.meal_json.replace("chicken breast", "canned chickpeas").replace(
            "Dice chicken", "Fry the chickpeas with 5 g salt",
        )
        await db_session.flush()

        item = (await client.get("/api/cookbook", headers=auth_headers)).json()["items"][0]
        assert item["steps"][0] == "Drain and rinse the canned chickpeas. Fry the chickpeas with 1 teaspoon of salt"

    async def test_lists_only_favorites(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _seed_favorite(db_session, test_user, "Kept", is_favorite=True)
        await _seed_favorite(db_session, test_user, "Tossed", is_favorite=False)

        resp = await client.get("/api/cookbook", headers=auth_headers)
        body = resp.json()
        assert body["total"] == 1
        assert [item["name"] for item in body["items"]] == ["Kept"]

    async def test_includes_full_recipe_data(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _seed_favorite(db_session, test_user, "Chicken Curry")

        resp = await client.get("/api/cookbook", headers=auth_headers)
        item = resp.json()["items"][0]
        assert item["name"] == "Chicken Curry"
        assert item["ingredients"][0]["name"] == "chicken breast"
        assert item["steps"] == ["Dice chicken", "Cook with curry powder"]
        assert item["total_time_minutes"] == 35

    async def test_name_filter(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _seed_favorite(db_session, test_user, "Chicken Curry")
        await _seed_favorite(db_session, test_user, "Tofu Stirfry")

        resp = await client.get("/api/cookbook?q=curry", headers=auth_headers)
        body = resp.json()
        assert body["total"] == 1
        assert body["items"][0]["name"] == "Chicken Curry"

    async def test_meal_type_filter(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _seed_favorite(db_session, test_user, "Curry", meal_type="main_course")
        await _seed_favorite(db_session, test_user, "Toast", meal_type="savory_breakfast")

        resp = await client.get(
            "/api/cookbook?meal_type=savory_breakfast", headers=auth_headers,
        )
        body = resp.json()
        assert body["total"] == 1
        assert body["items"][0]["name"] == "Toast"

    async def test_pagination(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        for i in range(5):
            await _seed_favorite(db_session, test_user, f"Recipe {i}")

        resp = await client.get("/api/cookbook?limit=2&offset=0", headers=auth_headers)
        body = resp.json()
        assert body["total"] == 5
        assert len(body["items"]) == 2

        resp = await client.get("/api/cookbook?limit=2&offset=4", headers=auth_headers)
        assert len(resp.json()["items"]) == 1

    @staticmethod
    async def _walk(client: AsyncClient, auth_headers: dict[str, str]) -> list[str]:
        """Every page from offset 0, following next_offset like the client."""
        names: list[str] = []
        offset: int | None = 0
        while offset is not None:
            resp = await client.get(f"/api/cookbook?limit=2&offset={offset}", headers=auth_headers)
            body = resp.json()
            names += [item["name"] for item in body["items"]]
            assert body["next_offset"] is None or body["next_offset"] > offset
            offset = body["next_offset"]
        return names

    async def test_next_offset_walks_every_recipe_once_and_ends(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        for i in range(5):
            await _seed_favorite(db_session, test_user, f"Recipe {i}")

        first = (await client.get("/api/cookbook?limit=2&offset=0", headers=auth_headers)).json()
        assert first["next_offset"] == 2
        last = (await client.get("/api/cookbook?limit=2&offset=4", headers=auth_headers)).json()
        assert last["next_offset"] is None
        assert sorted(await self._walk(client, auth_headers)) == [f"Recipe {i}" for i in range(5)]

    async def test_saved_at_the_same_instant_pages_newest_id_first(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        # Postgres orders rows that tie on created_at arbitrarily per query, so
        # without a tiebreak one page can repeat a row the last one showed.
        same = datetime(2026, 4, 1, 12, 0, tzinfo=UTC)
        for i in range(5):
            entry = await db_session.get(MealEntry, await _seed_favorite(db_session, test_user, f"Recipe {i}"))
            assert entry is not None
            entry.created_at = same
        await db_session.flush()

        assert await self._walk(client, auth_headers) == [f"Recipe {i}" for i in reversed(range(5))]

    async def test_next_offset_steps_past_a_corrupt_row(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        for i in range(5):
            await _seed_favorite(db_session, test_user, f"Recipe {i}")
        # Newest first, so Recipe 3 is on the first page with Recipe 4.
        corrupt = (await db_session.execute(
            select(MealEntry).where(col(MealEntry.name) == "Recipe 3")
        )).scalar_one()
        corrupt.meal_json = "{not json"
        await db_session.flush()

        first = (await client.get("/api/cookbook?limit=2&offset=0", headers=auth_headers)).json()
        assert [item["name"] for item in first["items"]] == ["Recipe 4"]
        # Counting the items would give 1 and show Recipe 4 again.
        assert first["next_offset"] == 2
        assert await self._walk(client, auth_headers) == ["Recipe 4", "Recipe 2", "Recipe 1", "Recipe 0"]

    async def test_per_user_scoping(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        other = User(
            email="other@example.com",
            normalized_email=normalize_email("other@example.com"),
            hashed_password=get_password_hash("x"),
        )
        db_session.add(other)
        await db_session.flush()

        await _seed_favorite(db_session, other, "Other's recipe")
        await _seed_favorite(db_session, test_user, "Mine")

        resp = await client.get("/api/cookbook", headers=auth_headers)
        body = resp.json()
        assert body["total"] == 1
        assert body["items"][0]["name"] == "Mine"


class TestCookbookCount:
    async def test_empty(
        self, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        resp = await client.get("/api/cookbook/count", headers=auth_headers)
        assert resp.status_code == 200
        assert resp.json() == {"count": 0}

    async def test_counts_only_favorites(
        self, client: AsyncClient, auth_headers: dict[str, str],
        db_session: AsyncSession, test_user: User,
    ) -> None:
        await _seed_favorite(db_session, test_user, "A", is_favorite=True)
        await _seed_favorite(db_session, test_user, "B", is_favorite=True)
        await _seed_favorite(db_session, test_user, "C", is_favorite=False)

        resp = await client.get("/api/cookbook/count", headers=auth_headers)
        assert resp.json() == {"count": 2}


class TestCookbookDelete:
    @patch("app.api.plan.embed_meal_entry", new_callable=AsyncMock)
    async def test_remove_unfavorites_and_clears_embedding(
        self,
        _mock_embed: AsyncMock,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        entry_id = await _seed_favorite(db_session, test_user, "Goodbye")
        # seed an embedding so we can verify it gets cleared
        entry = await db_session.get(MealEntry, entry_id)
        assert entry is not None
        entry.embedding = [0.1] * 384
        db_session.add(entry)
        await db_session.flush()

        resp = await client.delete(
            f"/api/cookbook/{entry_id}", headers=auth_headers,
        )
        assert resp.status_code == 200
        assert resp.json() == {"count": 0}

        await db_session.refresh(entry)
        assert entry.is_favorite is False
        assert entry.embedding is None

    async def test_remove_other_user_recipe_returns_404(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
    ) -> None:
        other = User(
            email="stranger@example.com",
            normalized_email=normalize_email("stranger@example.com"),
            hashed_password=get_password_hash("x"),
        )
        db_session.add(other)
        await db_session.flush()

        entry_id = await _seed_favorite(db_session, other, "Theirs")

        resp = await client.delete(
            f"/api/cookbook/{entry_id}", headers=auth_headers,
        )
        assert resp.status_code == 404

    async def test_remove_nonexistent_returns_404(
        self, client: AsyncClient, auth_headers: dict[str, str],
    ) -> None:
        resp = await client.delete("/api/cookbook/99999", headers=auth_headers)
        assert resp.status_code == 404


EGGS = {"diet_types": [], "allergens": ["eggs"], "avoid_ingredients": []}
MILK = {"diet_types": [], "allergens": ["milk"], "avoid_ingredients": []}


class TestAllergiesSavedSince:
    """A saved recipe was made for whoever ate it then. The list says what it
    holds of the allergies the household has saved now."""

    @staticmethod
    async def _found(client: AsyncClient, db: AsyncSession, user: User) -> dict[str, list[tuple[str, str]]]:
        """Each recipe's warnings as (allergen, source)."""
        await _seed_favorite(db, user, "Curry")
        entry = await db.get(MealEntry, await _seed_favorite(db, user, "Creamy pasta"))
        assert entry is not None
        entry.meal_json = (
            entry.meal_json.replace("chicken breast", "smetana ke šlehání")
            .replace("Dice chicken", "Beat in one egg")
        )
        await db.flush()
        resp = await client.get("/api/cookbook")
        assert resp.status_code == 200, resp.text
        return {
            item["name"]: [(w["allergen"], w["source"]) for w in item["allergen_warnings"]]
            for item in resp.json()["items"]
        }

    @pytest.mark.usefixtures("households_on")
    async def test_warns_about_every_members_allergies(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        assert test_user.id is not None
        db_session.add(_profile(test_user.id, MILK))
        await _member(db_session, test_user.household_id, "partner", profile=EGGS)
        assert await self._found(client, db_session, test_user) == {
            "Curry": [], "Creamy pasta": [("milk", "ingredient"), ("eggs", "step")]
        }

    @pytest.mark.usefixtures("households_on")
    async def test_a_lapsed_consent_is_left_out_and_refuses_nothing(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        assert test_user.id is not None
        db_session.add(_profile(test_user.id, MILK))
        await _member(
            db_session, test_user.household_id, "partner", consent="2000-01-01", profile=EGGS
        )
        found = await self._found(client, db_session, test_user)
        assert found["Creamy pasta"] == [("milk", "ingredient")]

    @pytest.mark.usefixtures("households_on")
    async def test_nothing_for_someone_alone(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        # Their saved profile fills in the form of each plan and applies nowhere else.
        assert test_user.id is not None
        db_session.add(_profile(test_user.id, MILK))
        assert (await self._found(client, db_session, test_user))["Creamy pasta"] == []

    async def test_nothing_with_households_off(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        await _member(db_session, test_user.household_id, "partner", profile=EGGS)
        assert (await self._found(client, db_session, test_user))["Creamy pasta"] == []
