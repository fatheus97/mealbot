"""Of some allergens even traces matter (docs/who-we-cook-for.md, "How strict"):
kept beside the allergens, read by no check, and said at a recipe and in the
shopping list."""
import json
from collections.abc import Mapping
from datetime import UTC, datetime

import pytest
from httpx import AsyncClient
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.db_models import MachineGeneration, MealPlan, PersonDiet, PlanHealth, User
from app.services.health_consent import _cleared
from tests.test_health_data_flows import _forget
from tests.test_household_eaters import _generate, _member
from tests.test_people import _act_as
from tests.test_people_eat import _person

PROFILE_URL = "/api/users/dietary-profile"
NUTS = {"allergens": ["milk", "peanuts"], "traces": ["peanuts"]}


async def _plan(client: AsyncClient, db: AsyncSession, body: Mapping[str, object] = NUTS) -> tuple[int, list[str]]:
    resp, _ = await _generate(client, db, body)
    assert resp.status_code == 200, resp.text
    return resp.json()["plan_id"], resp.json()["traces"]


async def _traces(client: AsyncClient, db: AsyncSession, plan_id: int) -> list[str]:
    resp = await client.get(f"/api/plan/{plan_id}")
    assert resp.status_code == 200, resp.text
    _forget(db)
    traces = resp.json()["traces"]
    assert isinstance(traces, list)
    return traces


async def _confirm(client: AsyncClient, db: AsyncSession, plan_id: int) -> None:
    resp = await client.post(f"/api/plan/{plan_id}/confirm", json={})
    assert resp.status_code == 200, resp.text
    _forget(db)


class TestWhatAPlanWasMadeFor:
    async def test_a_plan_says_its_diets_and_allergies_or_that_there_are_none(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        plan_id, _ = await _plan(client, db_session, {**NUTS, "diet_types": ["vegetarian"]})
        said = (await client.get(f"/api/plan/{plan_id}")).json()
        assert (said["diet_types"], said["allergens"]) == (["vegetarian"], ["peanuts", "milk"])

        plain, _ = await _plan(client, db_session, {})
        said = (await client.get(f"/api/plan/{plain}")).json()
        assert (said["diet_types"], said["allergens"]) == ([], [])

    async def test_it_says_nothing_once_they_were_taken_off_it(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        plan_id, _ = await _plan(client, db_session, NUTS)
        await _confirm(client, db_session, plan_id)
        assert (await client.delete("/api/users/health-consent")).status_code == 200
        _forget(db_session)
        said = (await client.get(f"/api/plan/{plan_id}")).json()
        assert (said["diet_types"], said["allergens"]) == (None, None)


class TestAlone:
    async def test_a_plan_says_them_and_keeps_them_with_its_health_data(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # Eggs are not among the allergies, so their traces mean nothing.
        plan_id, traces = await _plan(client, db_session, {**NUTS, "traces": ["peanuts", "eggs"]})
        assert traces == ["peanuts"]
        assert await _traces(client, db_session, plan_id) == ["peanuts"]
        row = (await db_session.execute(select(PlanHealth).where(col(PlanHealth.meal_plan_id) == plan_id))).scalar_one()
        assert row.traces == ["peanuts"]
        plan = await db_session.get(MealPlan, plan_id)
        assert plan is not None
        # Neither stored copy, which a withdrawal would not reach.
        assert json.loads(plan.request_json)["traces"] == []
        assert json.loads(plan.response_json)["traces"] == []
        assert json.loads(plan.response_json)["allergens"] is None
        kept = (await db_session.execute(select(col(MachineGeneration.request_json)))).scalars().all()
        assert kept and not any("traces" in (raw or "") for raw in kept)

    async def test_the_list_says_them_while_something_is_left_to_cook(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        plan_id, _ = await _plan(client, db_session)
        assert (await client.get("/api/shopping")).json()["traces"] == []
        await _confirm(client, db_session, plan_id)
        listed = (await client.get("/api/shopping")).json()
        assert listed["traces"] == ["peanuts"]
        line = {"name": listed["items"][0]["name"], "ticked": True, "quantity_grams": listed["items"][0]["quantity_grams"]}
        ticked = await client.put("/api/shopping/ticks", json={"lines": [line]})
        assert ticked.status_code == 200, ticked.text
        # The screen puts this answer in the place of the list it had.
        assert ticked.json()["traces"] == ["peanuts"]

    async def test_a_withdrawal_takes_them(self, client: AsyncClient, db_session: AsyncSession) -> None:
        plan_id, _ = await _plan(client, db_session)
        assert (await client.delete("/api/users/health-consent")).status_code in (200, 204)
        _forget(db_session)
        assert await _traces(client, db_session, plan_id) == []
        # A stored request holds none; one that did would lose them too.
        cleared = _cleared(json.dumps(NUTS))
        assert cleared is not None and "peanuts" not in cleared

    async def test_a_copy_keeps_them_and_takes_a_new_one(self, client: AsyncClient, db_session: AsyncSession) -> None:
        plan_id, _ = await _plan(client, db_session)
        for now, want in (({}, ["peanuts"]), ({"allergens": ["milk", "eggs"], "traces": ["milk"]}, ["milk", "peanuts"])):
            copy = await client.post(f"/api/plan/{plan_id}/repeat", json={"start_date": None, **now})
            assert copy.status_code == 200, copy.text
            _forget(db_session)
            assert sorted(copy.json()["traces"]) == want
            rows = (await db_session.execute(
                select(PlanHealth).where(col(PlanHealth.meal_plan_id) == copy.json()["plan_id"])
            )).scalars().all()
            assert len(rows) == 1
            assert len(rows[0].allergens) == len(set(rows[0].allergens))


@pytest.mark.usefixtures("people_on")
class TestSaved:
    async def test_a_screen_that_does_not_know_them_does_not_untick_them(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        async def save(body: Mapping[str, object]) -> list[str]:
            resp = await client.put(PROFILE_URL, json=body)
            assert resp.status_code == 200, resp.text
            _forget(db_session)
            traces = resp.json()["traces"]
            assert isinstance(traces, list)
            return traces

        assert await save({"allergens": ["milk", "peanuts"], "traces": ["milk", "peanuts"]}) == ["milk", "peanuts"]
        assert await save({"allergens": ["peanuts", "eggs"]}) == ["peanuts", "eggs"]
        assert await save({"allergens": ["peanuts"], "traces": []}) == []
        exported = (await client.get("/api/users/export")).json()
        assert exported["dietary_profile"]["traces"] == []


@pytest.mark.usefixtures("people_on")
class TestTogether:
    async def test_everybody_s_count_also_when_saved_after_the_plan(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(
            db_session, test_user.household_id, "partner",
            profile={"diet_types": [], "allergens": ["fish"], "avoid_ingredients": []},
        )
        child = await _person(db_session, test_user, "Max", 80)
        plan_id, traces = await _plan(client, db_session, {"allergens": ["milk"], "traces": ["milk"]})
        assert traces == ["milk"]
        url = f"/api/household/people/{child}/diet"
        saved = (await client.get("/api/household")).json()["people"][0]["diet"]["updated_at"]
        body = {"allergens": ["eggs", "soybeans"], "traces": ["eggs"], "vouched": True, "updated_at": saved}
        resp = await client.put(url, json=body)
        assert resp.status_code == 200, resp.text
        _forget(db_session)
        assert await _traces(client, db_session, plan_id) == ["eggs", "milk"]
        # And as above, from a screen that does not know them.
        saved = resp.json()["diet"]["updated_at"]
        resp = await client.put(url, json={"allergens": ["eggs"], "vouched": True, "updated_at": saved})
        assert resp.json()["diet"]["traces"] == ["eggs"]
        _forget(db_session)
        assert await _traces(client, db_session, plan_id) == ["eggs", "milk"]
        assert partner.id is not None

    async def test_a_plan_that_lost_its_people_says_everybody_s(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        await _member(db_session, test_user.household_id, "partner")
        child = await _person(db_session, test_user, "Max", 80)
        plan_id, _ = await _plan(client, db_session)
        plan = await db_session.get(MealPlan, plan_id)
        diet = await db_session.get(PersonDiet, child)
        assert plan is not None and diet is not None
        await db_session.execute(delete(PlanHealth).where(col(PlanHealth.meal_plan_id) == plan_id))
        assert await _traces(client, db_session, plan_id) == []
        plan.request_json = json.dumps({**json.loads(plan.request_json), "health_data_removed": True})
        diet.allergens, diet.traces = ["eggs"], ["eggs"]
        db_session.add_all([plan, diet])
        await db_session.flush()
        _forget(db_session)
        assert await _traces(client, db_session, plan_id) == ["eggs"]

    async def test_the_one_left_behind_keeps_theirs(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        # The partner made the plan and typed an allergy into it, so leaving takes
        # all it says about anybody. What is saved about the other one stays true.
        partner = await _member(db_session, test_user.household_id, "partner")
        partner.email_verified_at, partner.is_comped = datetime.now(UTC), True
        saved = await client.put(PROFILE_URL, json={"allergens": ["peanuts"], "traces": ["peanuts"]})
        assert saved.status_code == 200, saved.text
        _act_as(partner)
        plan_id, traces = await _plan(client, db_session, {"allergens": ["milk"]})
        assert traces == ["peanuts"]
        await _confirm(client, db_session, plan_id)
        left = await client.post("/api/household/leave", json={})
        assert left.status_code in (200, 204), left.text
        _forget(db_session)
        _act_as(test_user)
        assert await _traces(client, db_session, plan_id) == ["peanuts"]
        listed = (await client.get("/api/shopping")).json()
        assert listed["items"] and listed["traces"] == ["peanuts"]

    async def test_they_go_along_when_a_parent_leaves(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        await _member(db_session, test_user.household_id, "partner")
        child = await _person(db_session, test_user, "Max", 80, {"diet_types": [], "allergens": ["eggs"], "avoid_ingredients": []})
        diet = await db_session.get(PersonDiet, child)
        assert diet is not None
        diet.traces = ["eggs"]
        db_session.add(diet)
        await db_session.flush()
        _forget(db_session)
        left = await client.post("/api/household/leave", json={"people": [child]})
        assert left.status_code in (200, 204), left.text
        _forget(db_session)
        people = (await client.get("/api/household")).json()["people"]
        assert [p["diet"]["traces"] for p in people] == [["eggs"]]
