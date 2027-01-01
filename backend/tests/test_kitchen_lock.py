"""Concurrent fridge / plan-state writes for one user serialize on lock_kitchen.

The race tests run each request on its OWN database connection with real
commits. The shared-session harness can't show this: there every request shares
one connection, so a lock never blocks anything. A rendezvous inside the
read-then-write window makes the race deterministic. Without the lock, both
requests read before either writes. With it, the second waits in Postgres, the
first stops waiting at the rendezvous after WAIT seconds and commits, and the
second then reads what the first wrote.
"""
import asyncio
import contextlib
import json
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import Depends
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlmodel import col, delete, select

from app.api.deps import get_current_user
from app.core import legal
from app.core.config import settings
from app.core.email_normalize import normalize_email
from app.core.food_key import food_key
from app.core.legal import HEALTH_CONSENT_VERSION
from app.core.security import get_password_hash
from app.db import get_session
from app.models.db_models import Household, MealEntry, MealPlan, PlanHealth, User
from app.models.plan_models import (
    IngredientAmount,
    LeftoverRef,
    MealPlanResponse,
    PlannedMeal,
    StockItemDTO,
)
from app.services import fridge_service, health_consent
from app.services.kitchen import Kitchen
from app.services.planned_food import AtHome
from tests.conftest import TEST_PASSWORD
from tests.test_plan_catalog import _fake_day

# How long one request waits at the rendezvous for the other. Without the lock
# the other arrives within milliseconds; with it, the other is blocked on the
# lock, so this is the price each serialized test pays once.
WAIT = 0.5


class Rendezvous:
    """Holds each arrival until the other arrives, or WAIT seconds pass."""

    def __init__(self) -> None:
        self.armed = False
        self.arrived = 0
        self.both = asyncio.Event()

    async def arrive(self) -> None:
        if not self.armed:
            return
        self.arrived += 1
        if self.arrived >= 2:
            self.both.set()
        # A timeout means the other request is waiting on the lock: go on alone.
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self.both.wait(), WAIT)


def _held[**P, R](rv: Rendezvous, fn: Callable[P, Awaitable[R]]) -> Callable[P, Awaitable[R]]:
    async def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        await rv.arrive()
        return await fn(*args, **kwargs)

    return wrapper


@pytest.fixture
async def kitchen(
    test_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest
) -> AsyncGenerator[tuple[AsyncClient, Rendezvous]]:
    """A committed user, an app whose every request gets its own connection, and
    a rendezvous in the fridge read of cook, uncook and Merge."""
    from app.main import app

    email = f"kitchen-{abs(hash(request.node.name))}@example.com"
    async with AsyncSession(test_engine, expire_on_commit=False) as s:
        user = User(
            email=email,
            normalized_email=normalize_email(email),
            hashed_password=get_password_hash(TEST_PASSWORD),
            email_verified_at=datetime.now(UTC),
        )
        s.add(user)
        await s.commit()
    uid = user.id

    async def own_connection() -> AsyncGenerator[AsyncSession]:
        async with AsyncSession(test_engine, expire_on_commit=False) as s:
            yield s

    async def as_user() -> User:
        return user

    async def as_user_in_request_session(session: AsyncSession = Depends(get_session)) -> User:
        # Loaded in the request's own session, as get_current_user does in
        # production, so a rollback in the handler expires this user too.
        found = await session.get(User, uid)
        assert found is not None
        return found

    rv = Rendezvous()
    try:
        # get_fridge_items in plan_service is where a cook (and taking out what
        # is missing, and an uncook) reads the fridge to rewrite it; in the fridge
        # router it is Merge's read.
        monkeypatch.setattr(
            "app.services.plan_service.get_fridge_items",
            _held(rv, fridge_service.get_fridge_items),
        )
        monkeypatch.setattr(
            "app.api.fridge.get_fridge_items", _held(rv, fridge_service.get_fridge_items)
        )
        app.dependency_overrides[get_session] = own_connection
        # The default hands back a user that opens no transaction, which
        # TestTheLockComesFirst relies on; parametrize the fixture indirectly
        # with "user_in_request_session" for production's wiring.
        in_session = getattr(request, "param", None) == "user_in_request_session"
        app.dependency_overrides[get_current_user] = (
            as_user_in_request_session if in_session else as_user
        )
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as c:
            yield c, rv
    finally:
        app.dependency_overrides.clear()
        # Real commits outlive the test: remove the user. Their household goes with
        # its last member, and that cascades plans and fridge.
        async with AsyncSession(test_engine) as s:
            await s.execute(delete(User).where(col(User.id) == uid))
            await s.commit()


async def _grams(c: AsyncClient, name: str) -> float:
    items = (await c.get("/api/fridge")).json()
    return float(sum(i["quantity_grams"] for i in items if i["name"] == name))


async def _confirmed_plan(c: AsyncClient) -> int:
    with patch(
        "app.services.plan_service.generate_single_day",
        new_callable=AsyncMock,
        return_value=_fake_day(3),
    ):
        r = await c.post("/api/plan?days=1", json={"meals_per_day": 3, "people_count": 2})
    assert r.status_code == 200, r.text
    plan_id = int(r.json()["plan_id"])
    r = await c.post(f"/api/plan/{plan_id}/confirm")
    assert r.status_code == 200, r.text
    return plan_id


async def _meals(c: AsyncClient, plan_id: int) -> list[str]:
    """The addresses of the plan's three meals, 200 g of chicken breast each."""
    rows = (await c.get(f"/api/plan/{plan_id}/meals")).json()
    return [f"/api/plan/{plan_id}/meals/{row['id']}" for row in rows]


async def _race(rv: Rendezvous, *calls: Awaitable[Response]) -> list[int]:
    rv.armed = True
    try:
        responses = await asyncio.gather(*calls)
    finally:
        rv.armed = False
    return [r.status_code for r in responses]


async def _stock(c: AsyncClient, grams: float) -> None:
    r = await c.put("/api/fridge", json=[{"name": "chicken breast", "quantity_grams": grams}])
    assert r.status_code == 200, r.text


async def test_two_accounts_of_a_household_deleted_at_once(test_engine: AsyncEngine) -> None:
    """A delete needs the other's row too, to hand over the rows that only say whom a
    plan is for. One that held its own while it waited for that would deadlock."""
    async with AsyncSession(test_engine, expire_on_commit=False) as s:
        home = Household()
        s.add(home)
        await s.flush()
        users = [
            User(email=e, normalized_email=e, hashed_password="x", household_id=home.id)
            for e in ("both-gone-1@example.com", "both-gone-2@example.com")
        ]
        s.add_all(users)
        await s.flush()
        first, second = (u.id for u in users)
        assert home.id is not None and first is not None and second is not None
        plan = MealPlan(
            household_id=home.id, created_by_user_id=second, confirmed_at=datetime.now(UTC),
            request_json="{}", response_json="{}", days=1, meals_per_day=1, people_count=1,
        )
        s.add(plan)
        await s.flush()
        assert plan.id is not None
        s.add_all(
            PlanHealth(
                meal_plan_id=plan.id, entered_by_user_id=by, subject_person_id=person,
                diet_types=[], allergens=[], avoid_ingredients=[],
            )
            for person, by in enumerate((first, second), 1)
        )
        await s.commit()
    try:
        async with AsyncSession(test_engine) as one, AsyncSession(test_engine) as other:
            await one.execute(select(col(User.id)).where(col(User.id) == first).with_for_update())
            waits = asyncio.create_task(health_consent.forget_before_delete(other, second))
            await asyncio.sleep(0.3)
            assert not waits.done()
            await one.execute(text("SET LOCAL lock_timeout = '2s'"))
            await health_consent.forget_before_delete(one, first)
            await one.execute(delete(User).where(col(User.id) == first))
            await one.commit()
            await waits
            await other.execute(delete(User).where(col(User.id) == second))
            await other.commit()
    finally:
        async with AsyncSession(test_engine) as s:
            await s.execute(delete(User).where(col(User.id).in_([first, second])))
            await s.commit()


class TestConcurrentWritesSerialize:
    async def test_two_taps_on_cooked_use_the_food_once(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        c, rv = kitchen
        await _stock(c, 1000)
        meal, *_ = await _meals(c, await _confirmed_plan(c))

        statuses = await _race(rv, c.post(f"{meal}/cook"), c.post(f"{meal}/cook"))

        assert statuses == [200, 200]  # the second finds it cooked already
        assert await _grams(c, "chicken breast") == 800

    async def test_two_taps_on_undo_give_the_food_back_once(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        c, rv = kitchen
        await _stock(c, 1000)
        meal, *_ = await _meals(c, await _confirmed_plan(c))
        assert (await c.post(f"{meal}/cook")).status_code == 200

        statuses = await _race(rv, c.post(f"{meal}/uncook"), c.post(f"{meal}/uncook"))

        assert statuses == [200, 200]
        assert await _grams(c, "chicken breast") == 1000

    async def test_two_meals_cooked_at_once_both_use_their_food(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        """Different plans, so no plan-row lock could help: the whole-fridge
        rewrite itself is what races."""
        c, rv = kitchen
        await _stock(c, 1000)
        first, *_ = await _meals(c, await _confirmed_plan(c))
        second, *_ = await _meals(c, await _confirmed_plan(c))

        statuses = await _race(rv, c.post(f"{first}/cook"), c.post(f"{second}/cook"))

        assert statuses == [200, 200]
        assert await _grams(c, "chicken breast") == 600

    async def test_delete_racing_a_cook_leaves_the_fridge_of_whoever_was_first(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        c, rv = kitchen
        await _stock(c, 1000)
        plan_id = await _confirmed_plan(c)
        meal, *_ = await _meals(c, plan_id)

        deleted, cooked = await _race(rv, c.delete(f"/api/plan/{plan_id}"), c.post(f"{meal}/cook"))

        # Delete first: there is no meal to cook. The cook first: it was eaten.
        assert deleted == 204
        assert (cooked, await _grams(c, "chicken breast")) in {(404, 1000), (200, 800)}

    async def test_merge_racing_a_cook_keeps_both_changes(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        c, rv = kitchen
        await _stock(c, 1000)
        meal, *_ = await _meals(c, await _confirmed_plan(c))

        statuses = await _race(
            rv,
            c.post("/api/fridge/merge", json=[{"name": "rice", "quantity_grams": 500}]),
            c.post(f"{meal}/cook"),
        )

        assert statuses == [200, 200]
        assert await _grams(c, "chicken breast") == 800
        assert await _grams(c, "rice") == 500

    async def test_merge_racing_an_uncook_keeps_both_changes(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        c, rv = kitchen
        await _stock(c, 1000)
        meal, *_ = await _meals(c, await _confirmed_plan(c))
        assert (await c.post(f"{meal}/cook")).status_code == 200

        statuses = await _race(
            rv,
            c.post("/api/fridge/merge", json=[{"name": "rice", "quantity_grams": 500}]),
            c.post(f"{meal}/uncook"),
        )

        assert statuses == [200, 200]
        assert await _grams(c, "chicken breast") == 1000
        assert await _grams(c, "rice") == 500

    async def test_merge_racing_missing_food_taken_out_keeps_both_changes(
        self, kitchen: tuple[AsyncClient, Rendezvous], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Taking over an answer to "something is missing" takes the food out of
        the fridge, from the edit's own read of it."""
        c, rv = kitchen
        await _stock(c, 1000)
        plan_id = await _confirmed_plan(c)
        # What the server stored of the answer; writing one needs the model.
        monkeypatch.setattr(
            "app.api.plan.suggested", lambda *a: (None, {food_key("chicken breast"): AtHome()})
        )
        tofu = {"name": "Tofu", "ingredients": [{"name": "tofu", "quantity_grams": 50}], "steps": ["Cook it"]}

        statuses = await _race(
            rv,
            c.post("/api/fridge/merge", json=[{"name": "rice", "quantity_grams": 500}]),
            c.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=tofu),
        )

        assert statuses == [200, 200]
        assert await _grams(c, "chicken breast") == 0
        assert await _grams(c, "rice") == 500


class TestRewriteNeedsTheLock:
    """The guard that makes a forgotten lock fail loudly instead of racing."""

    _ITEMS = [StockItemDTO(name="milk", quantity_grams=100)]

    async def test_rewrite_without_the_lock_is_refused(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        with pytest.raises(RuntimeError, match="without lock_kitchen"):
            await fridge_service.replace_fridge_items(
                db_session, Kitchen.of(test_user).household_id, self._ITEMS, commit=False
            )

    async def test_the_lock_ends_with_its_transaction(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        kitchen = Kitchen.of(test_user)
        await fridge_service.lock_kitchen(db_session, kitchen)
        await fridge_service.replace_fridge_items(db_session, kitchen.household_id, self._ITEMS)  # commits
        with pytest.raises(RuntimeError, match="without lock_kitchen"):
            await fridge_service.replace_fridge_items(
                db_session, kitchen.household_id, self._ITEMS, commit=False
            )

    async def test_the_lock_is_per_household(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        email = "other-kitchen@example.com"
        other = User(
            email=email,
            normalized_email=normalize_email(email),
            hashed_password=get_password_hash(TEST_PASSWORD),
        )
        db_session.add(other)
        await db_session.flush()  # the trigger gives them a household of their own
        assert other.household_id != test_user.household_id

        await fridge_service.lock_kitchen(db_session, Kitchen.of(test_user))
        with pytest.raises(RuntimeError, match="without lock_kitchen"):
            await fridge_service.replace_fridge_items(
                db_session, Kitchen.of(other).household_id, self._ITEMS, commit=False
            )



_EDIT = {"name": "Edited", "ingredients": [{"name": "rice", "quantity_grams": 100}], "steps": ["Cook"]}
_RECIPE = _fake_day(1).meals[0].model_dump(mode="json")
_COOK = {
    "meal_type": _RECIPE["meal_type"], "people_count": 1, "taste_preferences": [],
    "avoid_ingredients": [], "ingredients_to_use": [], "stock_only": False, "recipe": _RECIPE,
}
_LOCKING_HANDLERS: list[tuple[str, str, str, object]] = [
    ("plan", "post", "/api/plan/999999/confirm", None),
    ("plan", "post", "/api/plan/999999/unconfirm", None),
    ("plan", "post", "/api/plan/999999/finish", None),
    ("plan", "post", "/api/plan/999999/reopen", None),
    ("plan", "delete", "/api/plan/999999", None),
    ("plan", "post", "/api/plan/999999/meals/999999/cook", None),
    ("plan", "post", "/api/plan/999999/meals/999999/uncook", None),
    ("plan", "post", "/api/plan/999999/meals/999999/favorite", {"is_favorite": True}),
    ("plan", "post", "/api/plan/999999/meals/999999/later", {"content_version": "x"}),
    ("plan", "put", "/api/plan/rests/999999", {"portions": 1}),
    ("plan", "patch", "/api/plan/999999/days/0/meals/0", _EDIT),
    ("plan", "post", "/api/plan/999999/days/0/meals", {"proposal": "x"}),
    ("plan", "post", "/api/plan/999999/repeat", {"start_date": None}),
    (
        "shopping",
        "put",
        "/api/shopping/ticks",
        {"lines": [{"name": "x", "quantity_grams": 1, "ticked": True}]},
    ),
    ("fridge", "put", "/api/fridge", []),
    ("fridge", "post", "/api/fridge/merge", []),
    ("recipe", "post", "/api/recipe/cook", _COOK),
    (
        "recipe",
        "post",
        "/api/recipe/favorite",
        {"meal_type": _RECIPE["meal_type"], "people_count": 1, "recipe": _RECIPE},
    ),
    ("pantry", "put", "/api/staples", []),
    ("household", "post", "/api/household/invites", {"email": "someone@example.com"}),
    ("household", "delete", "/api/household/invites/999999", None),
    ("household", "post", "/api/household/leave", None),
    ("people", "post", "/api/household/people", {"name": "x", "born": None}),
    ("people", "put", "/api/household/people/999999", {"name": "x", "born": None}),
    ("people", "delete", "/api/household/people/999999", None),
    ("people", "put", "/api/household/people/999999/diet", {"vouched": True, "updated_at": None}),
    ("people", "delete", "/api/household/people/999999/diet", None),
]


class TestTheLockComesFirst:
    """The lock protects only what is read after it. Each request here gets a
    fresh session, so "no transaction open yet" when the lock is taken proves
    no read ran before it. Moving it below the first read (the double-Finish
    bug's shape) fails here for every handler that takes it."""

    @pytest.mark.parametrize(
        ("router", "method", "url", "body"),
        _LOCKING_HANDLERS,
        ids=[f"{m} {u}" for _, m, u, _ in _LOCKING_HANDLERS],
    )
    async def test_lock_is_the_first_statement(
        self,
        kitchen: tuple[AsyncClient, Rendezvous],
        monkeypatch: pytest.MonkeyPatch,
        router: str,
        method: str,
        url: str,
        body: object,
    ) -> None:
        c, _ = kitchen
        seen: list[bool] = []
        # Shared households on: the reads they add (the eaters on /recipe/cook)
        # exist only then, and must come after the lock too.
        monkeypatch.setattr(settings, "households_enabled", True)
        monkeypatch.setattr(legal, "HOUSEHOLD_CONSENT_VERSION", HEALTH_CONSENT_VERSION)
        monkeypatch.setattr(settings, "people_enabled", True)
        monkeypatch.setattr(legal, "PEOPLE_CONSENT_VERSION", HEALTH_CONSENT_VERSION)

        async def spy(session: AsyncSession, kitchen: Kitchen) -> None:
            seen.append(session.in_transaction())
            await fridge_service.lock_kitchen(session, kitchen)

        monkeypatch.setattr(f"app.api.{router}.lock_kitchen", spy)
        await c.request(method.upper(), url, json=body)

        assert seen == [False]


class TestRegenerateRechecksUnderTheLock:
    async def test_confirm_landing_during_the_llm_call_wins(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        """Regenerate holds no lock across the LLM call. A Confirm in that window
        makes the old meals the household's plan, so the regenerate must refuse
        rather than write new meals over it."""
        c, _ = kitchen
        await _stock(c, 1000)
        with patch(
            "app.services.plan_service.generate_single_day",
            new_callable=AsyncMock,
            return_value=_fake_day(3),
        ):
            r = await c.post("/api/plan?days=1", json={"meals_per_day": 3, "people_count": 2})
        assert r.status_code == 200, r.text
        plan_id = r.json()["plan_id"]

        new_day = _fake_day(3)
        for meal in new_day.meals:
            meal.name = "Regenerated " + meal.name

        async def llm_call_while_user_confirms(*args: object, **kwargs: object) -> object:
            confirm = await c.post(f"/api/plan/{plan_id}/confirm")
            assert confirm.status_code == 200, confirm.text
            return new_day

        with patch("app.api.plan.generate_partial_day", side_effect=llm_call_while_user_confirms):
            r = await c.post(f"/api/plan/{plan_id}/regenerate", json={"frozen_meals": []})

        assert r.status_code == 409
        names = [m["name"] for d in (await c.get(f"/api/plan/{plan_id}")).json()["days"] for m in d["meals"]]
        assert names and not any(n.startswith("Regenerated") for n in names)

    async def _draft(self, c: AsyncClient) -> int:
        await _stock(c, 1000)
        with patch(
            "app.services.plan_service.generate_single_day",
            new_callable=AsyncMock,
            return_value=_fake_day(3),
        ):
            r = await c.post("/api/plan?days=1", json={"meals_per_day": 3, "people_count": 2})
        assert r.status_code == 200, r.text
        return int(r.json()["plan_id"])

    @staticmethod
    async def _names(c: AsyncClient, plan_id: int) -> list[str]:
        days = (await c.get(f"/api/plan/{plan_id}")).json()["days"]
        return [m["name"] for d in days for m in d["meals"]]

    async def test_an_edit_landing_during_the_llm_call_is_kept(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        """The frozen meals are copied from the plan as Regenerate first read
        it. An edit saved while the LLM ran is newer: writing over it would
        lose it without a word, so the regenerate refuses instead."""
        c, _ = kitchen
        plan_id = await self._draft(c)
        new_day = _fake_day(3)
        for meal in new_day.meals:
            meal.name = "Regenerated " + meal.name

        async def llm_call_while_user_edits(*args: object, **kwargs: object) -> object:
            edit = await c.patch(
                f"/api/plan/{plan_id}/days/0/meals/0",
                json={"name": "Edited meanwhile", "ingredients": [], "steps": ["Eat"]},
            )
            assert edit.status_code == 200, edit.text
            return new_day

        with patch("app.api.plan.generate_partial_day", side_effect=llm_call_while_user_edits):
            r = await c.post(
                f"/api/plan/{plan_id}/regenerate",
                json={"frozen_meals": [{"day_index": 0, "meal_index": 0}]},
            )

        assert r.status_code == 409, r.text
        assert "changed" in r.json()["detail"]
        names = await self._names(c, plan_id)
        assert names[0] == "Edited meanwhile"
        assert not any(n.startswith("Regenerated") for n in names)

    async def test_of_two_overlapping_regenerates_the_later_read_wins(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        c, _ = kitchen
        plan_id = await self._draft(c)
        calls = 0

        def day(prefix: str) -> object:
            d = _fake_day(3)
            for meal in d.meals:
                meal.name = prefix + meal.name
            return d

        async def llm(*args: object, **kwargs: object) -> object:
            nonlocal calls
            calls += 1
            if calls == 1:
                inner = await c.post(f"/api/plan/{plan_id}/regenerate", json={"frozen_meals": []})
                assert inner.status_code == 200, inner.text
                return day("Outer ")
            return day("Inner ")

        with patch("app.api.plan.generate_partial_day", side_effect=llm):
            r = await c.post(f"/api/plan/{plan_id}/regenerate", json={"frozen_meals": []})

        assert r.status_code == 409, r.text
        names = await self._names(c, plan_id)
        assert names and all(n.startswith("Inner ") for n in names)


    @pytest.mark.parametrize("what", ["confirm", "another edit", "the next tap"])
    async def test_one_dish_made_again_lands_in_the_plan_as_it_is_by_then(
        self, kitchen: tuple[AsyncClient, Rendezvous], what: str
    ) -> None:
        """Each request has its own session, as in production: the draft is read again
        under the lock, or what landed meanwhile would be written over."""
        c, _ = kitchen
        plan_id = await self._draft(c)
        was = await self._names(c, plan_id)

        def dish(name: str) -> object:
            made = _fake_day(1)
            made.meals[0].name = name
            return made

        async def llm(*args: object, **kwargs: object) -> object:
            if "the next tap" in was:  # the inner call
                return dish("Second")
            if what == "confirm":
                done = await c.post(f"/api/plan/{plan_id}/confirm")
            elif what == "another edit":
                done = await c.patch(f"/api/plan/{plan_id}/days/0/meals/1", json={"name": "Second", "ingredients": [], "steps": ["Eat"]})
            else:
                was.append("the next tap")
                done = await c.post(f"/api/plan/{plan_id}/days/0/meals/1/again", json={"dish": was[1]})
            assert done.status_code == 200, done.text
            return dish("First")

        with patch("app.api.plan.generate_partial_day", side_effect=llm):
            r = await c.post(f"/api/plan/{plan_id}/days/0/meals/0/again", json={"dish": was[0]})

        assert r.status_code == (409 if what == "confirm" else 200), r.text
        assert await self._names(c, plan_id) == (was[:3] if what == "confirm" else ["First", "Second", was[2]])


class TestAWriteSaysWhichPlanItSaw:
    """Two screens hold one draft: two members, or two devices of one account.
    Regenerate and Confirm act on the whole plan, so from a screen that is behind
    they are refused; before, they overwrote or confirmed a change nobody there
    had seen. A meal edit writes one meal, so only a change to that meal stops it."""

    EDIT = {"name": "Changed elsewhere", "ingredients": [], "steps": ["Eat"]}

    @staticmethod
    async def _draft(c: AsyncClient) -> dict[str, Any]:
        await _stock(c, 1000)
        with patch(
            "app.services.plan_service.generate_single_day",
            new_callable=AsyncMock,
            return_value=_fake_day(3),
        ):
            r = await c.post("/api/plan?days=1", json={"meals_per_day": 3, "people_count": 2})
        assert r.status_code == 200, r.text
        return cast(dict[str, Any], r.json())

    @staticmethod
    async def _plan(c: AsyncClient, plan_id: int) -> dict[str, Any]:
        r = await c.get(f"/api/plan/{plan_id}")
        assert r.status_code == 200, r.text
        return cast(dict[str, Any], r.json())

    async def _edit(self, c: AsyncClient, plan_id: int, meal: int, **body: object) -> Response:
        return await c.patch(f"/api/plan/{plan_id}/days/0/meals/{meal}", json={**self.EDIT, **body})

    async def test_every_answer_with_a_plan_says_its_version(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        c, _ = kitchen
        made = await self._draft(c)
        pid = made["plan_id"]
        first = made["content_version"]
        assert first and (await self._plan(c, pid))["content_version"] == first

        edited = (await self._edit(c, pid, 0)).json()
        second = (await self._plan(c, pid))["content_version"]
        # Both, so the client can tell whether its own copy was the one edited.
        assert (edited["previous_content_version"], edited["content_version"]) == (first, second)
        assert second != first

        with patch("app.api.plan.generate_partial_day", new_callable=AsyncMock, return_value=_fake_day(3)):
            r = await c.post(f"/api/plan/{pid}/regenerate", json={"frozen_meals": []})
        third = r.json()["content_version"]
        assert third == (await self._plan(c, pid))["content_version"] != second
        everything = [{"day_index": 0, "meal_index": m} for m in range(3)]
        r = await c.post(f"/api/plan/{pid}/regenerate", json={"frozen_meals": everything})
        assert r.json()["content_version"] == third

        # Not the date or the confirm: those change no meal.
        assert (await c.patch(f"/api/plan/{pid}", json={"start_date": None})).status_code == 200
        assert (await c.post(f"/api/plan/{pid}/confirm")).status_code == 200
        assert (await self._plan(c, pid))["content_version"] == third

        copy = (await c.post(f"/api/plan/{pid}/repeat", json={"start_date": None})).json()
        assert copy["content_version"] == (await self._plan(c, copy["plan_id"]))["content_version"]

    async def test_regenerate_from_a_screen_that_is_behind_asks_no_model(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        c, _ = kitchen
        seen = await self._draft(c)
        pid = seen["plan_id"]
        assert (await self._edit(c, pid, 0)).status_code == 200

        with patch(
            "app.api.plan.generate_partial_day", new_callable=AsyncMock, return_value=_fake_day(3)
        ) as model:
            # With every meal locked too: that answer would pass for an agreement.
            for locked in ([], [{"day_index": 0, "meal_index": m} for m in range(3)]):
                r = await c.post(
                    f"/api/plan/{pid}/regenerate",
                    json={"frozen_meals": locked, "content_version": seen["content_version"]},
                )
                assert r.status_code == 409, r.text
            model.assert_not_awaited()
            now = await self._plan(c, pid)
            assert now["days"][0]["meals"][0]["name"] == "Changed elsewhere"
            # Having seen it, the same press goes through.
            r = await c.post(
                f"/api/plan/{pid}/regenerate",
                json={"frozen_meals": [], "content_version": now["content_version"]},
            )
        assert r.status_code == 200, r.text

    async def test_confirm_from_a_screen_that_is_behind_is_refused(
        self, kitchen: tuple[AsyncClient, Rendezvous]
    ) -> None:
        c, _ = kitchen
        seen = await self._draft(c)
        pid = seen["plan_id"]
        assert (await self._edit(c, pid, 0)).status_code == 200

        stale = {"content_version": seen["content_version"], "start_date": "2027-03-01"}
        r = await c.post(f"/api/plan/{pid}/confirm", json=stale)

        assert r.status_code == 409, r.text
        now = await self._plan(c, pid)
        assert (now["confirmed"], now["start_date"]) == (False, seen["start_date"])
        # Confirmed by the one who did see it, it is still news to the other.
        fresh = {"content_version": now["content_version"]}
        assert (await c.post(f"/api/plan/{pid}/confirm", json=fresh)).status_code == 200
        assert (await c.post(f"/api/plan/{pid}/confirm", json=stale)).status_code == 409
        # A second tap of the same one is not.
        assert (await c.post(f"/api/plan/{pid}/confirm", json=fresh)).status_code == 200

    async def test_confirm_waiting_behind_an_edit_sees_it(
        self, kitchen: tuple[AsyncClient, Rendezvous], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The edit holds the kitchen; Confirm arrives before it commits. Compared
        before the lock, the two versions would still be the same."""
        c, _ = kitchen
        seen = await self._draft(c)
        pid = seen["plan_id"]
        confirms: list[asyncio.Task[Response]] = []
        read = health_consent.stored_request_json

        async def while_confirm_waits(session: AsyncSession, plan: MealPlan) -> str:
            confirms.append(asyncio.create_task(c.post(
                f"/api/plan/{pid}/confirm", json={"content_version": seen["content_version"]}
            )))
            await asyncio.sleep(WAIT)
            return await read(session, plan)

        monkeypatch.setattr("app.api.plan.stored_request_json", while_confirm_waits)
        assert (await self._edit(c, pid, 0)).status_code == 200

        assert (await confirms[0]).status_code == 409
        assert (await self._plan(c, pid))["confirmed"] is False

    @pytest.mark.parametrize("confirmed", [False, True], ids=["draft", "confirmed"])
    async def test_an_edit_is_refused_only_when_that_meal_changed(
        self, kitchen: tuple[AsyncClient, Rendezvous], confirmed: bool
    ) -> None:
        c, _ = kitchen
        seen = await self._draft(c)
        pid = seen["plan_id"]
        if confirmed:
            assert (await c.post(f"/api/plan/{pid}/confirm")).status_code == 200
        breakfast, lunch = seen["days"][0]["meals"][:2]
        assert (await self._edit(c, pid, 0)).status_code == 200

        # Another meal of the same plan: nothing of the other change is lost.
        assert (await self._edit(c, pid, 1, name="Mine", seen=lunch)).status_code == 200
        # The answer got lost and it is sent again: it is saved already.
        assert (await self._edit(c, pid, 1, name="Mine", seen=lunch)).status_code == 200
        # The meal that did change.
        r = await self._edit(c, pid, 0, name="Mine", seen=breakfast)
        assert r.status_code == 409, r.text
        now = (await self._plan(c, pid))["days"][0]["meals"]
        assert [m["name"] for m in now] == ["Changed elsewhere", "Mine", "Test Meal 3"]
        # Told of it, the person saves over it.
        assert (await self._edit(c, pid, 0, name="Mine", seen=now[0])).status_code == 200

    async def test_a_meal_with_every_field_set_is_still_itself_after_the_trip(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        """The edit compares the stored meal with the one the client read and sent
        back. A field that changes on that trip would refuse every edit of a meal
        that has it, so each is set here to something other than its default."""
        meal = PlannedMeal.model_validate({
            "name": "Rýže s čočkou",
            "meal_type": "main_course",
            "meal_type_label": "Hlavní jídlo",
            "ingredients": [
                # JavaScript sends 200.0 back as 200.
                {"name": "Rýže", "quantity_grams": 200.0, "name_en": "rice",
                 "canonical_name": "rice", "is_spice": True},
                {"name": "Čočka", "quantity_grams": 400 / 3, "name_en": "lentils"},
            ],
            "steps": ["Uvařte."],
            "total_time_minutes": 35,
            "generated_by": "gemini/some-model",
            "grams_basis": 1,
            "from_home": True,
            "home_asked": True,
            "from_cookbook": True,
            "as_generated": True,
            "day_slot": "5 dinner 1",
            "tried": [{"name": "Soup", "foods": ["leek"]}],
            "wording": 1,
        })
        # Apart, because a leftover has no ingredients.
        leftover = PlannedMeal.model_validate({
            **meal.model_dump(),
            "name": "Zbytek",
            "ingredients": [],
            "leftover_of": {"day_index": 0, "meal_index": 0, "storage": "freezer"},
        })
        # A field added later fails here until it is given a value above.
        set_here = meal.model_dump(exclude_defaults=True)
        ref = leftover.model_dump(exclude_defaults=True)["leftover_of"]
        assert {*set_here, "leftover_of"} == set(PlannedMeal.model_fields)
        assert set(set_here["ingredients"][0]) == set(IngredientAmount.model_fields)
        assert set(ref) == set(LeftoverRef.model_fields)

        c, _ = kitchen
        pid = (await self._draft(c))["plan_id"]
        async with AsyncSession(test_engine) as s:
            plan = await s.get(MealPlan, pid)
            assert plan is not None
            stored = MealPlanResponse.model_validate_json(plan.response_json)
            stored.days[0].meals = [meal, leftover]
            plan.response_json = stored.model_dump_json()
            await s.commit()

        def as_javascript_sends(number: str) -> float:
            return int(float(number)) if float(number).is_integer() else float(number)

        read = (await c.get(f"/api/plan/{pid}")).text
        seen = json.loads(read, parse_float=as_javascript_sends)["days"][0]["meals"]
        for index in (1, 0):
            r = await self._edit(c, pid, index, name="Mine", seen=seen[index])
            assert r.status_code == 200, r.text


class TestFavoriteEmbedsOutsideTheLock:
    async def test_unstar_during_the_embed_is_not_blocked_and_wins(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        """The embed can wait seconds on a shared executor; it must not hold the
        kitchen lock, and its write must not resurrect an embedding on a meal
        the user un-starred meanwhile."""
        c, _ = kitchen
        await _stock(c, 1000)
        plan_id = await _confirmed_plan(c)
        entry_id = (await c.get(f"/api/plan/{plan_id}/meals")).json()[0]["id"]

        unstarred: list[int] = []

        async def slow_embed(entry: MealEntry) -> None:
            # Another request for the same user must get through right now. An
            # exception here is swallowed by the handler (a failed embed is not
            # fatal), so the outcome is recorded and asserted outside.
            unstar = await asyncio.wait_for(
                c.post(f"/api/plan/{plan_id}/meals/{entry_id}/favorite", json={"is_favorite": False}),
                timeout=5,
            )
            unstarred.append(unstar.status_code)
            entry.embedding = [0.1] * 384

        with patch("app.api.plan.embed_meal_entry", side_effect=slow_embed):
            r = await c.post(
                f"/api/plan/{plan_id}/meals/{entry_id}/favorite", json={"is_favorite": True}
            )

        assert r.status_code == 200, r.text
        assert unstarred == [200]  # not blocked behind the favorite's embed
        async with AsyncSession(test_engine) as s:
            stored = await s.get(MealEntry, entry_id)
        assert stored is not None
        assert stored.is_favorite is False
        assert stored.embedding is None


class TestCookbookSaveEmbedsOutsideTheLock:
    """Saving a Cook Now recipe to the cookbook follows the same rule as starring
    a meal: a join would otherwise sit behind the embed holding two households'
    locks."""

    _SAVE = {"meal_type": _RECIPE["meal_type"], "people_count": 1, "recipe": _RECIPE}

    async def test_another_write_during_the_embed_is_not_blocked(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        c, _ = kitchen
        written: list[int] = []

        async def slow_embed(entry: MealEntry) -> None:
            # An exception here is swallowed by the handler (a failed embed is
            # not fatal), so the outcome is recorded and asserted outside.
            write = await asyncio.wait_for(c.put("/api/fridge", json=[]), timeout=5)
            written.append(write.status_code)
            entry.embedding = [0.1] * 384

        with patch("app.api.recipe.embed_meal_entry", side_effect=slow_embed):
            r = await c.post("/api/recipe/favorite", json=self._SAVE)

        assert r.status_code == 200, r.text
        assert written == [200]  # not blocked behind the save's embed
        stored = await _stored_vector(test_engine, r.json()["id"])
        assert stored is not None and len(stored) == 384

    async def test_a_failed_embed_still_saves(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        c, _ = kitchen
        with patch("app.api.recipe.embed_meal_entry", side_effect=RuntimeError("no model")):
            r = await c.post("/api/recipe/favorite", json=self._SAVE)

        assert r.status_code == 200, r.text
        assert r.json()["is_favorite"] is True
        assert await _stored_vector(test_engine, r.json()["id"]) is None


def _edit(name: str) -> dict[str, object]:
    return {
        "name": name,
        "ingredients": [{"name": "tofu", "quantity_grams": 250}],
        "steps": ["Fry the tofu"],
        "total_time_minutes": 20,
    }


async def _stored_vector(engine: AsyncEngine, entry_id: int) -> list[float] | None:
    async with AsyncSession(engine) as s:
        stored = await s.get(MealEntry, entry_id)
    assert stored is not None
    return None if stored.embedding is None else [float(x) for x in stored.embedding]


async def _starred(
    c: AsyncClient, engine: AsyncEngine, vector: list[float] | None = None
) -> tuple[int, int]:
    """A confirmed plan whose first meal is in the cookbook, with ``vector`` as
    its embedding (checked, so a test that expects it gone starts from it):
    (plan_id, entry_id)."""
    await _stock(c, 1000)
    plan_id = await _confirmed_plan(c)
    entry_id = int((await c.get(f"/api/plan/{plan_id}/meals")).json()[0]["id"])

    async def embed(entry: MealEntry) -> None:
        entry.embedding = vector

    with patch("app.api.plan.embed_meal_entry", side_effect=embed):
        r = await c.post(
            f"/api/plan/{plan_id}/meals/{entry_id}/favorite", json={"is_favorite": True}
        )
    assert r.status_code == 200, r.text
    stored = await _stored_vector(engine, entry_id)
    if vector is None:
        assert stored is None
    else:
        assert stored == pytest.approx(vector)
    return plan_id, entry_id


class TestEditEmbedsOutsideTheLock:
    """Editing a favourite re-embeds it, after the commit: the same rule as
    favorite_meal, so another request is never stuck behind the embed."""

    async def test_unstar_during_the_edits_embed_is_not_blocked_and_wins(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        c, _ = kitchen
        plan_id, entry_id = await _starred(c, test_engine)
        unstarred: list[int] = []

        async def slow_embed(entry: MealEntry) -> None:
            unstar = await asyncio.wait_for(
                c.post(f"/api/plan/{plan_id}/meals/{entry_id}/favorite", json={"is_favorite": False}),
                timeout=5,
            )
            unstarred.append(unstar.status_code)
            entry.embedding = [0.1] * 384

        with patch("app.api.plan.embed_meal_entry", side_effect=slow_embed):
            r = await c.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=_edit("Tofu bowl"))

        assert r.status_code == 200, r.text
        assert unstarred == [200]  # not blocked behind the edit's embed
        async with AsyncSession(test_engine) as s:
            stored = await s.get(MealEntry, entry_id)
        assert stored is not None
        assert stored.name == "Tofu bowl"  # the edit itself is saved
        assert stored.is_favorite is False
        assert stored.embedding is None

    async def test_the_vector_lands_on_the_edited_favourite(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        c, _ = kitchen
        plan_id, entry_id = await _starred(c, test_engine)
        embedded: list[str] = []

        async def embed(entry: MealEntry) -> None:
            embedded.append(entry.name)
            entry.embedding = [0.3] * 384

        with patch("app.api.plan.embed_meal_entry", side_effect=embed):
            r = await c.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=_edit("Tofu bowl"))

        assert r.status_code == 200, r.text
        assert embedded == ["Tofu bowl"]  # built from the new content
        async with AsyncSession(test_engine) as s:
            stored = await s.get(MealEntry, entry_id)
        assert stored is not None and stored.embedding is not None
        assert [float(x) for x in stored.embedding[:2]] == pytest.approx([0.3, 0.3])

    async def test_a_later_edit_keeps_its_own_vector(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        """A second edit lands while the first one's embed runs. The first
        embed finishes last, and must not put the old content's vector on the
        new content."""
        c, _ = kitchen
        plan_id, entry_id = await _starred(c, test_engine)
        second: list[int] = []

        async def embed(entry: MealEntry) -> None:
            if entry.name == "First":
                r2 = await asyncio.wait_for(
                    c.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=_edit("Second")),
                    timeout=5,
                )
                second.append(r2.status_code)
                entry.embedding = [0.1] * 384
            else:
                entry.embedding = [0.2] * 384

        with patch("app.api.plan.embed_meal_entry", side_effect=embed):
            r = await c.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=_edit("First"))

        assert r.status_code == 200, r.text
        assert second == [200]
        async with AsyncSession(test_engine) as s:
            stored = await s.get(MealEntry, entry_id)
        assert stored is not None and stored.embedding is not None
        assert stored.name == "Second"
        assert [float(x) for x in stored.embedding[:2]] == pytest.approx([0.2, 0.2])


@pytest.mark.parametrize("kitchen", ["user_in_request_session"], indirect=True)
class TestAFailedVectorNeverFailsTheRequest:
    """The vector is written after the star or edit is committed. If embedding
    or storing it fails, the request still answers 200 with its change saved;
    the meal is left without a vector, for the daily backfill to embed (an edit
    drops the old vector, which describes the old content)."""

    async def test_a_failed_embed_keeps_the_edit_and_leaves_no_vector(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        c, _ = kitchen
        plan_id, entry_id = await _starred(c, test_engine, [0.4] * 384)

        with patch("app.api.plan.embed_meal_entry", side_effect=RuntimeError("model down")):
            r = await c.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=_edit("Tofu bowl"))

        assert r.status_code == 200, r.text
        async with AsyncSession(test_engine) as s:
            stored = await s.get(MealEntry, entry_id)
        assert stored is not None
        assert stored.name == "Tofu bowl"
        assert stored.is_favorite is True
        assert stored.embedding is None  # not the old content's vector

    async def test_a_failed_vector_write_after_an_edit_answers_200(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        c, _ = kitchen
        plan_id, entry_id = await _starred(c, test_engine, [0.4] * 384)

        async def wrong_size(entry: MealEntry) -> None:
            entry.embedding = [0.1] * 3  # the column is vector(384): the UPDATE fails

        with patch("app.api.plan.embed_meal_entry", side_effect=wrong_size):
            r = await c.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=_edit("Tofu bowl"))

        assert r.status_code == 200, r.text
        assert r.json()["name"] == "Tofu bowl"
        assert r.json()["allergen_warnings"] == []  # read from the user before the rollback
        async with AsyncSession(test_engine) as s:
            stored = await s.get(MealEntry, entry_id)
        assert stored is not None
        assert stored.name == "Tofu bowl"
        assert stored.embedding is None

    async def test_a_failed_vector_write_after_a_star_answers_200(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        c, _ = kitchen
        await _stock(c, 1000)
        plan_id = await _confirmed_plan(c)
        entry_id = (await c.get(f"/api/plan/{plan_id}/meals")).json()[0]["id"]

        async def wrong_size(entry: MealEntry) -> None:
            entry.embedding = [0.1] * 3

        with patch("app.api.plan.embed_meal_entry", side_effect=wrong_size):
            r = await c.post(
                f"/api/plan/{plan_id}/meals/{entry_id}/favorite", json={"is_favorite": True}
            )

        assert r.status_code == 200, r.text
        assert r.json()["is_favorite"] is True
        async with AsyncSession(test_engine) as s:
            stored = await s.get(MealEntry, entry_id)
        assert stored is not None
        assert stored.is_favorite is True
        assert stored.embedding is None

    async def test_a_failed_reread_after_a_star_answers_200(
        self,
        kitchen: tuple[AsyncClient, Rendezvous],
        test_engine: AsyncEngine,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """The star and its vector are saved; only the reread for the answer
        fails. That is still a saved star, not a 500."""
        c, _ = kitchen
        await _stock(c, 1000)
        plan_id = await _confirmed_plan(c)
        entry_id = (await c.get(f"/api/plan/{plan_id}/meals")).json()[0]["id"]

        async def embed(entry: MealEntry) -> None:
            entry.embedding = [0.2] * 384

        async def broken_refresh(self: AsyncSession, *args: object, **kwargs: object) -> None:
            raise SQLAlchemyError("connection lost")

        monkeypatch.setattr(AsyncSession, "refresh", broken_refresh)
        with patch("app.api.plan.embed_meal_entry", side_effect=embed):
            r = await c.post(
                f"/api/plan/{plan_id}/meals/{entry_id}/favorite", json={"is_favorite": True}
            )

        assert r.status_code == 200, r.text
        assert r.json()["is_favorite"] is True
        # The vector was stored, so the 200 came from the guarded reread and
        # not from the early answer a failed write takes.
        assert await _stored_vector(test_engine, entry_id) == pytest.approx([0.2] * 384)

@pytest.mark.parametrize("kitchen", ["user_in_request_session"], indirect=True)
class TestAStarsVectorFollowsItsContent:
    """A star embeds after its commit, like an edit; an edit landing in that
    window changes the content the star's vector was computed from."""

    async def test_an_edit_during_the_stars_embed_keeps_the_old_vector_off(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        """Star, and while its embed runs an edit lands whose own embed fails.
        The star's vector describes the old content: it must not be stored on
        the new content, where nothing would ever replace it. The meal is left
        without a vector, for the daily backfill."""
        c, _ = kitchen
        await _stock(c, 1000)
        plan_id = await _confirmed_plan(c)
        entry_id = (await c.get(f"/api/plan/{plan_id}/meals")).json()[0]["id"]
        edits: list[int] = []

        async def embed(entry: MealEntry) -> None:
            if entry.name == "Tofu bowl":
                raise RuntimeError("model down")  # the edit's own embed
            r = await asyncio.wait_for(
                c.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=_edit("Tofu bowl")),
                timeout=5,
            )
            edits.append(r.status_code)
            entry.embedding = [0.1] * 384

        with patch("app.api.plan.embed_meal_entry", side_effect=embed):
            r = await c.post(
                f"/api/plan/{plan_id}/meals/{entry_id}/favorite", json={"is_favorite": True}
            )

        assert r.status_code == 200, r.text
        assert edits == [200]
        assert await _stored_vector(test_engine, entry_id) is None

    async def test_an_edit_during_the_stars_embed_keeps_its_own_vector(
        self, kitchen: tuple[AsyncClient, Rendezvous], test_engine: AsyncEngine
    ) -> None:
        c, _ = kitchen
        await _stock(c, 1000)
        plan_id = await _confirmed_plan(c)
        entry_id = (await c.get(f"/api/plan/{plan_id}/meals")).json()[0]["id"]

        async def embed(entry: MealEntry) -> None:
            if entry.name == "Tofu bowl":
                entry.embedding = [0.3] * 384  # the edit's, lands first
                return
            r = await asyncio.wait_for(
                c.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=_edit("Tofu bowl")),
                timeout=5,
            )
            assert r.status_code == 200, r.text
            entry.embedding = [0.1] * 384

        with patch("app.api.plan.embed_meal_entry", side_effect=embed):
            r = await c.post(
                f"/api/plan/{plan_id}/meals/{entry_id}/favorite", json={"is_favorite": True}
            )

        assert r.status_code == 200, r.text
        assert await _stored_vector(test_engine, entry_id) == pytest.approx([0.3] * 384)
