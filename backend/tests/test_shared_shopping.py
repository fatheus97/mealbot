"""The household's one shopping list (Q86): GET /api/shopping, PUT /api/shopping/ticks.

The list is what the uncooked meals of every confirmed, unfinished plan still
need from today on and the fridge does not have. Another household's list is
covered by test_household_kitchen's list check, the lock's placement by
test_kitchen_lock.
"""
import json
from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock, patch

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.core.meal_types import MealType
from app.core.user_today import users_today
from app.models.db_models import Household, MealEntry, MealPlan, PantryStaple, StockItem, User
from app.models.plan_models import (
    IngredientAmount,
    LeftoverRef,
    MealPlanResponse,
    PlannedMeal,
    SingleDayResponse,
)
from app.services.kitchen import Kitchen
from app.services.plan_service import persist_meal_entries
from tests.test_household_kitchen import _user

# The server's day. Its clock is UTC, as the containers' are.
TODAY = datetime.now(UTC).date()
Meal = tuple[tuple[str, float], ...]


def _meal(
    *ingredients: tuple[str, float], spices: Meal = (), canonical: str | None = None, name: str = "Meal"
) -> PlannedMeal:
    return PlannedMeal(
        name=name,
        meal_type=MealType.LIGHT_LUNCH,
        ingredients=[
            IngredientAmount(name=n, quantity_grams=g, canonical_name=canonical)
            for n, g in ingredients
        ]
        + [IngredientAmount(name=n, quantity_grams=g, is_spice=True) for n, g in spices],
        steps=["Cook"],
    )


def _leftover(day: int, meal: int) -> PlannedMeal:
    return PlannedMeal(
        name="Meal again",
        meal_type=MealType.LIGHT_LUNCH,
        ingredients=[],
        steps=["Reheat"],
        leftover_of=LeftoverRef(day_index=day, meal_index=meal),
    )


async def _plan(
    session: AsyncSession,
    user: User,
    days: list[list[PlannedMeal]],
    *,
    start: date | None = TODAY,
    confirmed: bool = True,
    finished: bool = False,
    kind: str = "planned",
    cooked: frozenset[tuple[int, int]] = frozenset(),
    request: dict[str, object] | None = None,
) -> list[MealEntry]:
    """A plan of ``days`` (meals per day), confirmed as confirm leaves it: one
    entry per meal. Returns the entries."""
    assert user.id is not None
    now = datetime.now(UTC)
    obj = MealPlanResponse(
        plan_id=None, days=[SingleDayResponse(meals=d) for d in days], shopping_list=[]
    )
    plan = MealPlan(
        household_id=Kitchen.of(user).household_id,
        created_by_user_id=user.id,
        days=len(days),
        meals_per_day=max(len(d) for d in days),
        people_count=1,
        start_date=start,
        kind=kind,
        request_json=json.dumps(request or {}),
        response_json=obj.model_dump_json(),
        confirmed_at=now if confirmed else None,
        finished_at=now if finished else None,
    )
    session.add(plan)
    await session.flush()
    assert plan.id is not None
    if not confirmed:
        return []
    entries = persist_meal_entries(session, Kitchen.of(user).household_id, plan.id, obj)
    for entry in entries:
        if (entry.day_index, entry.meal_index) in cooked:
            entry.cooked_at = now
    await session.flush()
    return entries


async def _fridge(
    session: AsyncSession, user: User, name: str, grams: float, on: date | None = None
) -> None:
    session.add(StockItem(
        household_id=Kitchen.of(user).household_id, name=name, quantity_grams=grams, expiration_date=on
    ))
    await session.flush()


async def _cook(session: AsyncSession, entry: MealEntry) -> None:
    entry.cooked_at = datetime.now(UTC)
    await session.flush()


async def _read(client: AsyncClient) -> tuple[dict[str, float], list[str]]:
    resp = await client.get("/api/shopping")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    return {i["name"]: round(i["quantity_grams"], 6) for i in body["items"]}, body["ticked"]


async def _tick(
    client: AsyncClient, *lines: tuple[str, float, bool]
) -> tuple[dict[str, float], list[str]]:
    resp = await client.put(
        "/api/shopping/ticks",
        json={"lines": [{"name": n, "quantity_grams": g, "ticked": t} for n, g, t in lines]},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    return {i["name"]: round(i["quantity_grams"], 6) for i in body["items"]}, body["ticked"]


async def _stored(session: AsyncSession, user: User) -> dict[str, dict[str, object]]:
    raw = (
        await session.execute(
            select(col(Household.shopping_ticks)).where(
                col(Household.id) == Kitchen.of(user).household_id
            )
        )
    ).scalar_one()
    stored: dict[str, dict[str, object]] = raw
    return stored


class TestWhatIsOnIt:
    async def test_nothing_planned_lists_nothing(self, client: AsyncClient) -> None:
        assert await _read(client) == ({}, [])

    async def test_plans_add_up_and_the_fridge_counts_once(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Each plan's own list would subtract the 150 g, buying 150 g too few.
        await _plan(db_session, test_user, [[_meal(("chicken", 200), ("rice", 100))]])
        await _plan(
            db_session, test_user, [[_meal(("Chicken", 300))]], start=TODAY + timedelta(days=1)
        )
        await _fridge(db_session, test_user, "chicken", 150)
        assert await _read(client) == ({"chicken": 350, "rice": 100}, [])

    async def test_food_past_its_date_does_not_count(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The planner's own rule (plannable_stock).
        await _plan(db_session, test_user, [[_meal(("chicken", 200)), _meal(("rice", 100))]])
        await _fridge(db_session, test_user, "chicken", 150, TODAY - timedelta(days=1))
        await _fridge(db_session, test_user, "rice", 100, TODAY)
        assert await _read(client) == ({"chicken": 200}, [])

    async def test_a_stock_only_plans_food_is_not_there_for_the_others(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("chicken", 100))]])
        await _plan(
            db_session, test_user, [[_meal(("chicken", 200))]],
            start=TODAY + timedelta(days=1), request={"stock_only": True},
        )
        await _fridge(db_session, test_user, "chicken", 250)
        assert await _read(client) == ({"chicken": 50}, [])

    async def test_a_cooked_meal_takes_its_lines_off(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The owner's case: breakfast lacked eggs and milk, he cooked it without
        # them and marked it cooked. They must not stay as if still needed.
        breakfast, dinner = await _plan(
            db_session, test_user, [[_meal(("eggs", 120), ("milk", 200)), _meal(("milk", 100))]]
        )
        assert await _read(client) == ({"eggs": 120, "milk": 300}, [])
        await _cook(db_session, breakfast)
        assert await _read(client) == ({"milk": 100}, [])
        await _cook(db_session, dinner)
        assert await _read(client) == ({}, [])

    async def test_past_days_drafts_finished_plans_and_cook_now_stay_off(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Started two days ago: day 1 is past, day 2 was yesterday, day 3 is today.
        await _plan(
            db_session,
            test_user,
            [[_meal(("past", 1))], [_meal(("yesterday", 1))], [_meal(("today", 1))]],
            start=TODAY - timedelta(days=2),
        )
        # No date: every meal still to cook counts.
        await _plan(db_session, test_user, [[_meal(("undated", 1))], [_meal(("undated", 2))]], start=None)
        await _plan(db_session, test_user, [[_meal(("draft", 1))]], confirmed=False)
        await _plan(db_session, test_user, [[_meal(("finished", 1))]], finished=True)
        await _plan(db_session, test_user, [[_meal(("cooknow", 1))]], kind="cook_now")
        assert await _read(client) == ({"today": 1, "undated": 3}, [])

    async def test_a_leftover_buys_nothing_and_its_source_counts_once(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        source, _ = await _plan(
            db_session, test_user, [[_meal(("beans", 400))], [_leftover(0, 0)]]
        )
        assert await _read(client) == ({"beans": 400}, [])
        # Cooked in a batch: the leftover still to eat needs nothing.
        await _cook(db_session, source)
        assert await _read(client) == ({}, [])

    async def test_staples_spices_and_stock_only_as_each_plan_was_made(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        db_session.add(PantryStaple(household_id=Kitchen.of(test_user).household_id, name="Salt"))
        # Made with spices off: its 1 g spice tags stay off. Made with them on:
        # they are bought like anything else.
        await _plan(
            db_session,
            test_user,
            [[_meal(("salt", 5), ("onion", 100), spices=(("paprika", 1),))]],
            request={"include_spices": False},
        )
        await _plan(db_session, test_user, [[_meal(spices=(("cumin", 3),))]])
        # Made only from home, and yet it takes something that is not there.
        await _plan(db_session, test_user, [[_meal(("lobster", 500))]], request={"stock_only": True})
        assert await _read(client) == ({"onion": 100, "cumin": 3, "lobster": 500}, [])

    async def test_lines_are_grams_with_the_piece_key(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The client shows pieces from canonical_name, as on a plan's own list.
        await _plan(db_session, test_user, [[_meal(("Vejce", 120), canonical="egg")]])
        items = (await client.get("/api/shopping")).json()["items"]
        assert items == [{"name": "vejce", "quantity_grams": 120.0, "canonical_name": "egg"}]

    async def test_the_household_shares_it_and_a_partners_draft_stays_out(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        partner = _user("partner@example.com", household_id=test_user.household_id)
        db_session.add(partner)
        await db_session.flush()
        await _plan(db_session, partner, [[_meal(("tofu", 300))]])
        await _plan(db_session, partner, [[_meal(("secret draft food", 1))]], confirmed=False)
        assert await _read(client) == ({"tofu": 300}, [])


class TestTicks:
    async def test_a_tick_is_the_households_and_reads_back(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        entries = await _plan(db_session, test_user, [[_meal(("chicken", 200), ("rice", 100))]])
        assert await _tick(client, ("Chicken", 200, True)) == (
            {"chicken": 200, "rice": 100},
            ["chicken"],
        )
        assert await _read(client) == ({"chicken": 200, "rice": 100}, ["chicken"])
        # On the household row, so every member reads the same basket.
        assert await _stored(db_session, test_user) == {
            "chicken": {"missing_grams": 200.0, "meals": {str(entries[0].id): 200.0}}
        }
        # The state wanted, never a toggle.
        assert (await _tick(client, ("chicken", 200, True)))[1] == ["chicken"]
        assert (await _tick(client, ("chicken", 200, False)))[1] == []
        assert (await _tick(client, ("chicken", 200, False)))[1] == []
        assert await _stored(db_session, test_user) == {}

    async def test_bought_everything_and_its_undo(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("chicken", 200), ("rice", 100), ("leek", 50))]])
        await _tick(client, ("leek", 50, True))
        # One request ticks every line that was not ticked yet; Undo sends the
        # same lines back, so leek stays as it was.
        lines = [("chicken", 200, True), ("rice", 100, True)]
        assert sorted((await _tick(client, *lines))[1]) == ["chicken", "leek", "rice"]
        undo = [(n, g, False) for n, g, _ in lines]
        assert (await _tick(client, *undo))[1] == ["leek"]
        # Nothing went into the fridge.
        assert (await client.get("/api/fridge")).json() == []

    async def test_a_new_plan_needing_more_unticks_the_line(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("chicken", 200))]])
        await _tick(client, ("chicken", 200, True))
        # Tomorrow's plan adds 100 g: the basket holds 200, the list needs 300.
        await _plan(db_session, test_user, [[_meal(("chicken", 100))]], start=TODAY + timedelta(days=1))
        assert await _read(client) == ({"chicken": 300}, [])

    async def test_a_line_back_from_a_new_plan_is_unticked_even_when_smaller(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Ticked, then cooked (the line left), then next week's plan needs less
        # than was ticked. Comparing amounts alone would hide it as bought.
        (meal,) = await _plan(db_session, test_user, [[_meal(("chicken", 200))]])
        await _tick(client, ("chicken", 200, True))
        await _cook(db_session, meal)
        assert await _read(client) == ({}, [])
        await _plan(db_session, test_user, [[_meal(("chicken", 100))]], start=TODAY + timedelta(days=7))
        assert await _read(client) == ({"chicken": 100}, [])

    async def test_a_meal_edited_to_need_a_ticked_line_unticks_it(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The ticked eggs went into the omelette; the soup, an older meal, is
        # then edited to need eggs too. No new plan, a smaller amount: the
        # basket still never held the soup's eggs.
        soup, omelette = await _plan(
            db_session, test_user, [[_meal(("leek", 100)), _meal(("eggs", 120))]]
        )
        await _tick(client, ("eggs", 120, True))
        await _cook(db_session, omelette)
        soup.meal_json = _meal(("leek", 100), ("eggs", 60)).model_dump_json()
        await db_session.flush()
        assert await _read(client) == ({"leek": 100, "eggs": 60}, [])

    async def test_a_tick_holds_while_the_line_shrinks(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        first, _ = await _plan(db_session, test_user, [[_meal(("chicken", 200)), _meal(("chicken", 100))]])
        await _tick(client, ("chicken", 300, True))
        await _cook(db_session, first)
        assert await _read(client) == ({"chicken": 100}, ["chicken"])
        await _fridge(db_session, test_user, "chicken", 50)
        assert await _read(client) == ({"chicken": 50}, ["chicken"])

    async def test_a_tick_covers_what_the_reader_saw_no_more(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The ticker's list said 200 g; a partner's plan made it 300 g meanwhile.
        await _plan(db_session, test_user, [[_meal(("chicken", 300))]])
        assert await _tick(client, ("chicken", 200, True)) == ({"chicken": 300}, [])

    async def test_food_gone_from_the_fridge_unticks_the_line(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("chicken", 200))]])
        await _fridge(db_session, test_user, "chicken", 150)
        await _tick(client, ("chicken", 50, True))
        # The 150 g went in the bin: 50 g in the basket no longer covers it.
        for item in (await db_session.execute(select(StockItem))).scalars():
            await db_session.delete(item)
        await db_session.flush()
        assert await _read(client) == ({"chicken": 200}, [])

    async def test_the_next_write_drops_ticks_the_list_no_longer_holds(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        meal, _ = await _plan(db_session, test_user, [[_meal(("chicken", 200)), _meal(("rice", 100))]])
        await _tick(client, ("chicken", 200, True))
        await _cook(db_session, meal)
        await _tick(client, ("rice", 100, True))
        assert set(await _stored(db_session, test_user)) == {"rice"}

    async def test_a_line_not_on_the_list_is_skipped(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Cooked on another phone a moment ago, or forged: nothing to tick.
        await _plan(db_session, test_user, [[_meal(("rice", 100))]])
        assert await _tick(client, ("caviar", 10, True), ("rice", 100, True)) == (
            {"rice": 100},
            ["rice"],
        )
        assert set(await _stored(db_session, test_user)) == {"rice"}

    async def test_a_malformed_request_is_refused_and_writes_nothing(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("rice", 100))]])
        line: dict[str, object] = {"name": "rice", "quantity_grams": 100, "ticked": True}
        bodies: list[dict[str, object]] = [
            {"lines": []},
            {"lines": [line] * 501},
            {"lines": [{**line, "name": ""}]},
            {"lines": [{**line, "name": "x" * 101}]},
            {"lines": [{**line, "quantity_grams": 0}]},
            {"lines": [{**line, "quantity_grams": -5}]},
            {"lines": [{"name": "rice", "ticked": True}]},
            {"lines": [{**line, "ticked": "maybe"}]},
            {"name": "rice", "ticked": True},
        ]
        for body in bodies:
            resp = await client.put("/api/shopping/ticks", json=body)
            assert resp.status_code == 422, (body, resp.text)
        assert await _stored(db_session, test_user) == {}

    async def test_unreadable_stored_ticks_read_as_none(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("rice", 100))]])
        household = await db_session.get(Household, test_user.household_id)
        assert household is not None
        household.shopping_ticks = {"rice": {"missing_grams": "lots"}}
        await db_session.flush()
        assert await _read(client) == ({"rice": 100}, [])
        assert (await _tick(client, ("rice", 100, True)))[1] == ["rice"]

    async def test_the_export_carries_the_ticks_that_hold(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        rice, _ = await _plan(db_session, test_user, [[_meal(("rice", 100)), _meal(("leek", 50))]])
        await _tick(client, ("rice", 100, True))
        await _tick(client, ("leek", 50, True))
        body = (await client.get("/api/users/export")).json()
        assert body["shopping_ticks"] == [
            {"name": "leek", "quantity_grams": 50.0},
            {"name": "rice", "quantity_grams": 100.0},
        ]
        # Cooked: its line is gone, so is its tick, though a cook writes none.
        await _cook(db_session, rice)
        body = (await client.get("/api/users/export")).json()
        assert body["shopping_ticks"] == [{"name": "leek", "quantity_grams": 50.0}]


class TestOneLinePerFood:
    """The line is the food's, not the spelling's (app/core/food_key.py)."""

    async def test_two_meals_spellings_are_one_line_with_one_tick(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        tomato, _ = await _plan(
            db_session, test_user, [[_meal(("rajče", 100)), _meal(("rajčata", 150), ("voda", 700))]]
        )
        assert await _read(client) == ({"rajčata": 250}, [])
        assert await _tick(client, ("rajčata", 250, True)) == ({"rajčata": 250}, ["rajčata"])
        # Stored under the line's name, which the version before this one reads.
        assert list(await _stored(db_session, test_user)) == ["rajčata"]
        # The larger need gone, the line goes by the other spelling, still ticked.
        await _fridge(db_session, test_user, "Rajče", 60)
        assert await _read(client) == ({"Rajče": 190}, ["Rajče"])
        body = (await client.get("/api/users/export")).json()
        assert body["shopping_ticks"] == [{"name": "rajče", "quantity_grams": 250.0}]

    async def test_two_foods_that_are_one_purchase_are_one_line_with_one_tick(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("pšeničná mouka", 300)), _meal(("hladká mouka", 50))]])
        assert await _read(client) == ({"hladká mouka": 350}, [])
        assert await _tick(client, ("hladká mouka", 350, True)) == ({"hladká mouka": 350}, ["hladká mouka"])
        # A new plan asks for more of it by the other name: the line is open again, and says what is missing.
        await _plan(db_session, test_user, [[_meal(("pšeničná mouka", 100))]])
        assert await _read(client) == ({"hladká mouka": 450}, [])
        # Bought by the name on the list, it does for every one of them, and the tick ends.
        resp = await client.put("/api/fridge", json=[{"name": "hladká mouka", "quantity_grams": 1000}])
        assert resp.status_code == 200, resp.text
        assert await _read(client) == ({}, [])
        assert await _stored(db_session, test_user) == {}

    async def test_ticks_stored_by_spelling_hold_once_both_lines_were_bought(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        one, two = await _plan(db_session, test_user, [[_meal(("rajče", 100)), _meal(("rajčata", 150))]])
        household = await db_session.get(Household, test_user.household_id)
        assert household is not None
        rajce: dict[str, object] = {"missing_grams": 100.0, "meals": {str(one.id): 100.0}}
        rajcata: dict[str, object] = {"missing_grams": 150.0, "meals": {str(two.id): 150.0}}
        household.shopping_ticks = {"rajče": rajce, "rajčata": rajcata}
        await db_session.flush()
        assert await _read(client) == ({"rajčata": 250}, ["rajčata"])
        # Only one of the two was bought: the line is not, so it stays open.
        household.shopping_ticks = {"rajčata": rajcata}
        await db_session.flush()
        assert await _read(client) == ({"rajčata": 250}, [])

    async def test_what_was_bought_is_used_up_by_the_recipe_that_spells_it_otherwise(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Matched by spelling, the cook would take none of it and the fridge
        # would keep food that was eaten.
        entry, _ = await _plan(db_session, test_user, [[_meal(("rajče", 100)), _meal(("rajčata", 150))]])
        await _fridge(db_session, test_user, "rajčata", 250)
        assert await _read(client) == ({}, [])
        resp = await client.post(f"/api/plan/{entry.meal_plan_id}/meals/{entry.id}/cook")
        assert resp.status_code == 200, resp.text
        fridge = (await client.get("/api/fridge")).json()
        assert [(i["name"], i["quantity_grams"]) for i in fridge] == [("rajčata", 150)]
        assert await _read(client) == ({}, [])

class TestATickEnds:
    async def test_when_its_food_reaches_the_fridge(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Milk ticked, then put in the fridge (the line leaves), then drunk:
        # the line comes back, and the basket the tick stood for is gone.
        await _plan(db_session, test_user, [[_meal(("milk", 500))]])
        await _tick(client, ("milk", 500, True))
        put = await client.put("/api/fridge", json=[{"name": "milk", "quantity_grams": 1000}])
        assert put.status_code == 200, put.text
        assert await _read(client) == ({}, [])
        assert (await client.put("/api/fridge", json=[])).status_code == 200
        assert await _read(client) == ({"milk": 500}, [])

    async def test_when_its_food_reaches_the_fridge_and_then_goes_off(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # No write brings the line back: tomorrow the milk is past its date.
        await _plan(db_session, test_user, [[_meal(("milk", 500))]], start=None)
        await _tick(client, ("milk", 500, True))
        put = await client.put(
            "/api/fridge",
            json=[{"name": "milk", "quantity_grams": 1000, "expiration_date": str(TODAY)}],
        )
        assert put.status_code == 200, put.text
        resp = await client.get(f"/api/shopping?today={TODAY + timedelta(days=1)}")
        assert resp.json()["items"] == [{"name": "milk", "quantity_grams": 500.0, "canonical_name": None}]
        assert resp.json()["ticked"] == []

    async def test_when_it_becomes_a_staple(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("flour", 500))]])
        await _tick(client, ("flour", 500, True))
        assert (await client.put("/api/staples", json=[{"name": "Flour"}])).status_code == 200
        assert await _read(client) == ({}, [])
        assert (await client.put("/api/staples", json=[])).status_code == 200
        assert await _read(client) == ({"flour": 500}, [])

    async def test_for_the_share_a_cooked_meal_used(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # 300 g ticked for A (200) and B (100). A is cooked with 200 of it, then
        # B is edited to need 300: 200 g are missing, whatever the tick said.
        a, b = await _plan(db_session, test_user, [[_meal(("chicken", 200)), _meal(("chicken", 100))]])
        await _tick(client, ("chicken", 300, True))
        await _cook(db_session, a)
        assert await _read(client) == ({"chicken": 100}, ["chicken"])
        b.meal_json = _meal(("chicken", 300)).model_dump_json()
        await db_session.flush()
        assert await _read(client) == ({"chicken": 300}, [])

    async def test_not_for_a_meal_cooked_with_what_the_fridge_had(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # 200 g of the 300 g are in the fridge, so the basket was for the rest:
        # cooking A with the fridge's keeps B's tick.
        a, _ = await _plan(db_session, test_user, [[_meal(("chicken", 200)), _meal(("chicken", 100))]])
        await _fridge(db_session, test_user, "chicken", 200)
        assert await _tick(client, ("chicken", 100, True)) == ({"chicken": 100}, ["chicken"])
        resp = await client.post(f"/api/plan/{a.meal_plan_id}/meals/{a.id}/cook")
        assert resp.status_code == 200, resp.text
        assert await _read(client) == ({"chicken": 100}, ["chicken"])

    async def test_never_covering_more_than_its_line(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # A client claiming any amount gets the line's: once the fridge's 50 g
        # are gone, 200 g are missing and the 150 g basket does not cover it.
        await _plan(db_session, test_user, [[_meal(("chicken", 200))]])
        await _fridge(db_session, test_user, "chicken", 50)
        assert (await _tick(client, ("chicken", 1e300, True)))[1] == ["chicken"]
        assert (await _stored(db_session, test_user))["chicken"]["missing_grams"] == 150.0
        for item in (await db_session.execute(select(StockItem))).scalars():
            await db_session.delete(item)
        await db_session.flush()
        assert await _read(client) == ({"chicken": 200}, [])


class TestASaveSaysWhatItChanged:
    async def test_so_undo_leaves_a_partners_ticks(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The partner ticked leek after this phone last read the list; its
        # "Bought everything" sends leek too, but only chicken and rice were
        # this save's to undo.
        await _plan(db_session, test_user, [[_meal(("chicken", 200), ("rice", 100), ("leek", 50))]])
        await _tick(client, ("leek", 50, True))
        lines = [{"name": n, "quantity_grams": g, "ticked": True} for n, g in (("chicken", 200), ("rice", 100), ("leek", 50))]
        resp = await client.put("/api/shopping/ticks", json={"lines": lines})
        assert resp.json()["changed"] == ["chicken", "rice"]
        undo = [{**line, "ticked": False} for line in lines[:2]]
        resp = await client.put("/api/shopping/ticks", json={"lines": undo})
        assert resp.json()["changed"] == ["chicken", "rice"]
        assert resp.json()["ticked"] == ["leek"]


class TestTheUsersDay:
    """Today is the user's day, sent by the app, not the server's UTC one: in
    Prague just after midnight UTC still says yesterday, and in New York in
    the evening UTC already says tomorrow."""

    async def _three_days(self, session: AsyncSession, user: User) -> None:
        # Day 1 was yesterday (UTC), day 2 is today, day 3 tomorrow.
        await _plan(
            session,
            user,
            [[_meal(("yesterday", 1))], [_meal(("today", 1))], [_meal(("tomorrow", 1))]],
            start=TODAY - timedelta(days=1),
        )

    async def test_ahead_of_utc_leaves_off_the_day_it_has_left(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await self._three_days(db_session, test_user)
        resp = await client.get(f"/api/shopping?today={TODAY + timedelta(days=1)}")
        assert resp.status_code == 200, resp.text
        assert [i["name"] for i in resp.json()["items"]] == ["tomorrow"]

    async def test_behind_utc_keeps_the_day_it_is_still_in(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await self._three_days(db_session, test_user)
        resp = await client.get(f"/api/shopping?today={TODAY - timedelta(days=1)}")
        assert [i["name"] for i in resp.json()["items"]] == ["yesterday", "today", "tomorrow"]

    async def test_no_day_or_one_no_clock_can_show_means_utc(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Every time zone is within a day of UTC; a date further out is a
        # wrong clock or a forged request, and gets the server's day.
        await self._three_days(db_session, test_user)
        for query in ("", f"?today={TODAY + timedelta(days=2)}", f"?today={TODAY - timedelta(days=2)}"):
            resp = await client.get(f"/api/shopping{query}")
            assert [i["name"] for i in resp.json()["items"]] == ["today", "tomorrow"], query

    def test_the_shared_rule_takes_a_day_either_side_of_utc_and_no_more(self) -> None:
        # app.core.user_today, which the list's endpoints call.
        for days in (-1, 0, 1):
            assert users_today(TODAY + timedelta(days=days)) == TODAY + timedelta(days=days)
        for sent in (None, TODAY + timedelta(days=2), TODAY - timedelta(days=2)):
            assert users_today(sent) == TODAY, sent

    async def test_a_malformed_day_is_refused(self, client: AsyncClient) -> None:
        assert (await client.get("/api/shopping?today=tomorrow")).status_code == 422
        resp = await client.put(
            "/api/shopping/ticks?today=2026-13-40",
            json={"lines": [{"name": "x", "quantity_grams": 1, "ticked": True}]},
        )
        assert resp.status_code == 422

    async def test_a_fridge_write_keeps_a_tick_on_the_users_day(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Behind UTC, "yesterday" is still the user's today and still to buy.
        # Every request carries the user's day (X-User-Date), so a fridge write
        # halfway through the shop prunes against the user's list, not UTC's.
        await self._three_days(db_session, test_user)
        behind = TODAY - timedelta(days=1)
        line = {"lines": [{"name": "yesterday", "quantity_grams": 1, "ticked": True}]}
        resp = await client.put(f"/api/shopping/ticks?today={behind}", json=line)
        assert resp.json()["ticked"] == ["yesterday"]
        rice = [{"name": "rice", "quantity_grams": 100}]
        put = await client.put("/api/fridge", json=rice, headers={"X-User-Date": str(behind)})
        assert put.status_code == 200, put.text
        # And the list falls back to that header when no ?today= is sent.
        resp = await client.get("/api/shopping", headers={"X-User-Date": str(behind)})
        assert resp.json()["ticked"] == ["yesterday"]

    async def test_a_bundle_from_another_origin_may_send_the_day(self, client: AsyncClient) -> None:
        # Every app request carries it, so a refused preflight would stop them all.
        resp = await client.options(
            "/api/fridge",
            headers={
                "Origin": settings.allowed_origins.split(",")[0].strip(),
                "Access-Control-Request-Method": "PUT",
                "Access-Control-Request-Headers": "x-user-date",
            },
        )
        assert resp.status_code == 200, resp.text
        assert "x-user-date" in resp.headers["access-control-allow-headers"].lower()

    async def test_a_day_header_that_is_no_day_means_utc(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await self._three_days(db_session, test_user)
        behind = TODAY - timedelta(days=1)
        line = {"lines": [{"name": "yesterday", "quantity_grams": 1, "ticked": True}]}
        await client.put(f"/api/shopping/ticks?today={behind}", json=line)
        # The compact ISO form is a day to date.fromisoformat, not to the app.
        for bad in ("yesterday", "2026-13-40", f"{behind:%Y%m%d}", f" {behind}", str(TODAY - timedelta(days=5))):
            resp = await client.get("/api/shopping", headers={"X-User-Date": bad})
            assert resp.status_code == 200, (bad, resp.text)
            assert [i["name"] for i in resp.json()["items"]] == ["today", "tomorrow"], bad
        put = await client.put("/api/fridge", json=[], headers={"X-User-Date": "garbage"})
        assert put.status_code == 200, put.text
        # Pruned on the UTC day, where the line is not on the list.
        resp = await client.get(f"/api/shopping?today={behind}")
        assert resp.json()["ticked"] == []

    async def test_a_tick_works_on_the_users_list(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # "yesterday" is on the list only for a user still in that day.
        await self._three_days(db_session, test_user)
        line = {"lines": [{"name": "yesterday", "quantity_grams": 1, "ticked": True}]}
        behind = TODAY - timedelta(days=1)
        resp = await client.put(f"/api/shopping/ticks?today={behind}", json=line)
        assert resp.status_code == 200, resp.text
        assert resp.json()["ticked"] == ["yesterday"]
        assert (await client.get(f"/api/shopping?today={behind}")).json()["ticked"] == ["yesterday"]
        # On the server's day the line is not on the list, so nothing to tick.
        assert (await client.put("/api/shopping/ticks", json=line)).json()["ticked"] == []


def _day(*ingredients: tuple[str, float]) -> SingleDayResponse:
    return SingleDayResponse(meals=[_meal(*ingredients)])


class TestThroughTheRealFlow:
    @patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock)
    async def test_confirm_cook_and_a_second_plan(
        self, mock_gen: AsyncMock, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        async def fridge() -> list[tuple[str, float, float]]:
            rows = (await client.get("/api/fridge")).json()
            return [(i["name"], i["quantity_grams"], i["planned_grams"]) for i in rows]

        await _fridge(db_session, test_user, "chicken", 150)
        mock_gen.return_value = _day(("chicken", 200), ("rice", 100))
        first = await client.post(f"/api/plan?days=1&start_date={TODAY}", json={"meals_per_day": 1, "people_count": 1})
        assert first.status_code == 200, first.text
        # A draft: its own list shows while it is open, not this one.
        assert await _read(client) == ({}, [])

        assert (await client.post(f"/api/plan/{first.json()['plan_id']}/confirm")).status_code == 200
        # The 150 g stay in the fridge, planned for this meal.
        assert await fridge() == [("chicken", 150, 150)]
        assert await _read(client) == ({"chicken": 50, "rice": 100}, [])

        # The plan's own stored list still says what it said at generation.
        mock_gen.return_value = _day(("chicken", 300))
        second = await client.post(
            f"/api/plan?days=1&start_date={TODAY + timedelta(days=1)}",
            json={"meals_per_day": 1, "people_count": 1},
        )
        # It was planned without the chicken the first one counts on.
        assert not any(i.quantity_grams for i in mock_gen.await_args_list[-1].args[0].stock_items)
        assert (await client.post(f"/api/plan/{second.json()['plan_id']}/confirm")).status_code == 200
        assert await _read(client) == ({"chicken": 350, "rice": 100}, [])

        meals = (await client.get(f"/api/plan/{first.json()['plan_id']}/meals")).json()
        cooked = await client.post(f"/api/plan/{first.json()['plan_id']}/meals/{meals[0]['id']}/cook")
        assert cooked.status_code == 200, cooked.text
        assert await fridge() == []
        assert await _read(client) == ({"chicken": 300}, [])


async def test_each_line_says_how_long_its_food_keeps(
    client: AsyncClient, test_user: User, db_session: AsyncSession
) -> None:
    """In the app's language, in both answers, and for a list longer than the 60 requests a
    minute one request per line was held to."""
    await _plan(db_session, test_user, [
        [_meal(("rukola", 100), ("rýže", 200))], [_meal(*[(f"food {n}", 10) for n in range(40)])], [_meal(*[(f"more {n}", 10) for n in range(40)])],
    ])
    czech = {"Accept-Language": "cs"}
    keeps = {"low": 3, "high": 7, "unit": "Days", "low_days": 3}

    got = (await client.get("/api/shopping", headers=czech)).json()["items"]
    assert len(got) == 82
    assert [i for i in got if "keeps" in i] == [{"name": "rukola", "quantity_grams": 100.0, "canonical_name": None, "keeps": keeps}]
    line = {"name": "rukola", "quantity_grams": 100, "ticked": True}
    put = await client.put("/api/shopping/ticks", headers=czech, json={"lines": [line]})
    assert [i.get("keeps") for i in put.json()["items"] if i["name"] == "rukola"] == [keeps]
