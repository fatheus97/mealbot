"""A draft's own shopping list (B9): GET /api/plan/{plan_id}/shopping.

While a draft is open, Nákup shows what confirming it would add to the
household's one list (test_shared_shopping): its meals' needs beyond the
fridge, the staples, and what the confirmed plans already count on.
"""
from datetime import date, timedelta

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.db_models import MealPlan, PantryStaple, User
from app.models.plan_models import PlannedMeal
from app.services.kitchen import Kitchen
from tests.test_household_kitchen import _user
from tests.test_shared_shopping import TODAY, _fridge, _leftover, _meal, _plan, _read


async def _draft(
    session: AsyncSession,
    user: User,
    days: list[list[PlannedMeal]],
    *,
    start: date | None = TODAY,
    request: dict[str, object] | None = None,
) -> int:
    """An unconfirmed plan of ``days`` and its id."""
    await _plan(session, user, days, start=start, confirmed=False, request=request)
    plan_id = (
        await session.execute(
            select(col(MealPlan.id))
            .where(col(MealPlan.confirmed_at).is_(None))
            .order_by(col(MealPlan.id).desc())
        )
    ).scalars().first()
    assert plan_id is not None
    return plan_id


async def _draft_list(client: AsyncClient, plan_id: int) -> dict[str, float]:
    resp = await client.get(f"/api/plan/{plan_id}/shopping", params={"today": TODAY.isoformat()})
    assert resp.status_code == 200, resp.text
    return {i["name"]: round(i["quantity_grams"], 6) for i in resp.json()}


class TestWhatIsOnIt:
    async def test_what_its_meals_need_beyond_the_fridge_and_the_staples(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        db_session.add(PantryStaple(household_id=Kitchen.of(test_user).household_id, name="Salt"))
        plan_id = await _draft(
            db_session,
            test_user,
            [[_meal(("chicken", 200), ("salt", 5))], [_meal(("chicken", 100), ("rice", 80))]],
        )
        await _fridge(db_session, test_user, "chicken", 120)
        assert await _draft_list(client, plan_id) == {"chicken": 180, "rice": 80}

    async def test_follows_the_fridge_as_it_is_now(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # A scan while the draft is open: the list it showed at generation
        # would still ask for the leek.
        plan_id = await _draft(db_session, test_user, [[_meal(("leek", 100), ("milk", 200))]])
        assert await _draft_list(client, plan_id) == {"leek": 100, "milk": 200}
        await _fridge(db_session, test_user, "leek", 100)
        assert await _draft_list(client, plan_id) == {"milk": 200}

    async def test_fridge_food_the_confirmed_plans_count_on_is_not_the_drafts(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Eggs bought from the shared list sit in the fridge for this week's
        # plan. The draft must not count them as its own: confirming it would
        # put them back on the shared list.
        await _plan(db_session, test_user, [[_meal(("eggs", 120))]])
        await _fridge(db_session, test_user, "eggs", 150)
        assert await _read(client) == ({}, [])
        plan_id = await _draft(
            db_session, test_user, [[_meal(("eggs", 60), ("flour", 50))]], start=TODAY + timedelta(days=7)
        )
        assert await _draft_list(client, plan_id) == {"eggs": 30, "flour": 50}

    async def test_adds_to_a_line_the_list_has_under_another_name(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("rostlinný olej", 300))]])
        plan_id = await _draft(db_session, test_user, [[_meal(("slunečnicový olej", 50))]])
        assert await _draft_list(client, plan_id) == {"slunečnicový olej": 50}

    async def test_is_exactly_what_confirming_adds_to_the_shared_list(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The promise the hint makes: confirm, and these lines join the
        # household's list.
        await _plan(db_session, test_user, [[_meal(("chicken", 300), ("rice", 100))]])
        await _fridge(db_session, test_user, "chicken", 200)
        await _fridge(db_session, test_user, "leek", 80)
        plan_id = await _draft(
            db_session, test_user, [[_meal(("chicken", 150), ("leek", 100), ("milk", 250))]]
        )
        before, _ = await _read(client)
        added = await _draft_list(client, plan_id)
        assert added == {"chicken": 150, "leek": 20, "milk": 250}

        resp = await client.post(f"/api/plan/{plan_id}/confirm", json={"start_date": TODAY.isoformat()})
        assert resp.status_code == 200, resp.text
        after, _ = await _read(client)
        expected = {name: before.get(name, 0) + added.get(name, 0) for name in {*before, *added}}
        assert after == expected

    async def test_a_leftover_buys_nothing_spices_follow_the_draft_and_what_is_missing_is_bought(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        plain = await _draft(
            db_session,
            test_user,
            [[_meal(("beans", 400), spices=(("paprika", 1),))], [_leftover(0, 0)]],
            request={"include_spices": False},
        )
        assert await _draft_list(client, plain) == {"beans": 400}
        # Also in a plan made only from home: hidden, it was a dish nobody could cook.
        stock_only = await _draft(
            db_session, test_user, [[_meal(("lobster", 500))]], request={"stock_only": True}
        )
        assert await _draft_list(client, stock_only) == {"lobster": 500}

    async def test_lines_are_grams_with_the_piece_key(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        plan_id = await _draft(db_session, test_user, [[_meal(("Vejce", 120), canonical="egg")]])
        resp = await client.get(f"/api/plan/{plan_id}/shopping")
        assert resp.json() == [{"name": "vejce", "quantity_grams": 120.0, "canonical_name": "egg"}]


class TestWhoseDraft:
    async def test_a_confirmed_plan_has_no_draft_list(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Its food is on the shared list already; a "what confirming adds"
        # answer for it would count it twice.
        await _plan(db_session, test_user, [[_meal(("tofu", 300))]])
        plan_id = (
            await db_session.execute(select(col(MealPlan.id)).order_by(col(MealPlan.id).desc()))
        ).scalars().first()
        resp = await client.get(f"/api/plan/{plan_id}/shopping")
        assert resp.status_code == 409
        assert resp.json()["detail"] == "This plan is confirmed, so its shopping is on the shared list."

    async def test_a_partners_draft_is_not_found(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # A draft is its creator's, as in the plan list.
        partner = _user("partner@example.com", household_id=test_user.household_id)
        db_session.add(partner)
        await db_session.flush()
        plan_id = await _draft(db_session, partner, [[_meal(("secret draft food", 1))]])
        resp = await client.get(f"/api/plan/{plan_id}/shopping")
        assert resp.status_code == 404
