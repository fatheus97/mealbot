"""An allergy saved after a shared plan was made reaches that plan
(app.services.health_consent.with_saved_now, saved_about_its_people).

Pinned here:
* regenerating and "something is missing" use what the plan's members have saved
  since, also of someone who had nothing saved when the plan was made, and of
  the one who is alone in the household by now;
* they only add: what was taken out of a profile stays with the plan;
* the two lists of ingredients to avoid together may be longer than one request
  may carry: nothing stores them;
* a product that may hold the new allergen gets its label in a rewritten recipe;
* someone the plan is not for does not count;
* a lapsed consent refuses the new meal by name, and is skipped by the warning
  after an edit;
* the plan's list of meals names what each holds of the allergies saved since,
  a leftover the same as the meal it comes from, and nothing the plan was made
  for;
* someone alone in their household, and households switched off, are unchanged.
"""
from collections.abc import Mapping
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, delete, select, update

from app.core.meal_types import MealType
from app.models.db_models import DietaryProfile, MealEntry, PlanHealth, User
from app.models.plan_models import (
    MealPlanRequest,
    MissingIngredientResponse,
    PlannedMeal,
    avoid_ingredients_cap,
)
from tests.test_health_data_flows import CREAM_EDIT, _forget
from tests.test_household_eaters import (
    PARTNER,
    TYPED,
    _export_as,
    _generate,
    _member,
    _profile,
)
from tests.test_household_eaters import households_on as households_on
from tests.test_plan_catalog import _fake_day

#: PARTNER without milk, vegan and okra, and with eggs and kiwi.
CHANGED = {"diet_types": ["keto"], "allergens": ["fish", "eggs"], "avoid_ingredients": ["kiwi"]}


async def _save(db: AsyncSession, user: User, lists: Mapping[str, list[str]]) -> None:
    assert user.id is not None
    await db.execute(delete(DietaryProfile).where(col(DietaryProfile.user_id) == user.id))
    db.add(_profile(user.id, lists))
    await db.flush()
    _forget(db)


async def _plan(client: AsyncClient, db: AsyncSession, body: Mapping[str, object] = TYPED) -> int:
    resp, _ = await _generate(client, db, body)
    assert resp.status_code == 200, resp.text
    plan_id = resp.json()["plan_id"]
    assert isinstance(plan_id, int)
    return plan_id


async def _subjects(db: AsyncSession, plan_id: int) -> list[int | None]:
    """Whom the plan's rows are about, empty rows too."""
    rows = await db.execute(
        select(col(PlanHealth.subject_user_id))
        .where(col(PlanHealth.meal_plan_id) == plan_id)
        .order_by(col(PlanHealth.id))
    )
    return list(rows.scalars())


def _lists(call: AsyncMock, position: int) -> tuple[list[str], list[str], list[str]]:
    """The diets, allergies and ingredients to avoid a mocked call got."""
    assert call.await_args is not None
    request = call.await_args.args[position]
    return (
        [d.value for d in request.diet_types],
        [a.value for a in request.allergens],
        list(request.avoid_ingredients),
    )


async def _regenerate(client: AsyncClient, plan_id: int) -> tuple[Response, AsyncMock]:
    with patch(
        "app.api.plan.generate_partial_day", new_callable=AsyncMock, return_value=_fake_day()
    ) as model:
        resp = await client.post(f"/api/plan/{plan_id}/regenerate", json={})
    return resp, model


async def _edit(client: AsyncClient, db: AsyncSession, plan_id: int) -> list[str]:
    """The allergens an edit to cream (milk) and egg yolk (eggs) warns about."""
    resp = await client.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=CREAM_EDIT)
    assert resp.status_code == 200, resp.text
    _forget(db)
    return [w["allergen"] for w in resp.json()["allergen_warnings"]]


async def _meals(client: AsyncClient, db: AsyncSession, plan_id: int) -> list[list[tuple[str, str]]]:
    """Per meal of the plan, the allergens its card warns about and in what."""
    resp = await client.get(f"/api/plan/{plan_id}/meals")
    assert resp.status_code == 200, resp.text
    _forget(db)
    return [[(w["allergen"], w["ingredient"]) for w in m["allergen_warnings"]] for m in resp.json()]


async def _confirmed(client: AsyncClient, db: AsyncSession) -> int:
    """A confirmed plan with one meal, cream (milk) and egg yolk (eggs)."""
    plan_id = await _plan(client, db)
    assert await _edit(client, db, plan_id) == ["milk"]
    resp = await client.post(f"/api/plan/{plan_id}/confirm", json={})
    assert resp.status_code == 200, resp.text
    _forget(db)
    return plan_id


@pytest.mark.usefixtures("households_on")
class TestSharedPlan:
    async def test_its_meals_warn_about_what_was_saved_since(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        plan_id = await _confirmed(client, db_session)
        assert await _meals(client, db_session, plan_id) == [[]]
        await _save(db_session, partner, CHANGED)
        # Eggs. Not the milk: the plan was made without it and the edit warned.
        assert await _meals(client, db_session, plan_id) == [[("eggs", "egg yolk")]]

        entry = (
            await db_session.execute(select(MealEntry).where(col(MealEntry.meal_plan_id) == plan_id))
        ).scalar_one()
        leftover = PlannedMeal(name="Leftovers", meal_type=MealType.HOT_DINNER, ingredients=[], steps=["Reheat"])
        db_session.add(MealEntry(
            **entry.model_dump(exclude={"id", "meal_index", "meal_json", "leftover_of_day_index", "leftover_of_meal_index"}),
            meal_index=2, meal_json=leftover.model_dump_json(),
            leftover_of_day_index=1, leftover_of_meal_index=1,
        ))
        await db_session.flush()
        assert await _meals(client, db_session, plan_id) == [[("eggs", "egg yolk")]] * 2

    async def test_a_meal_nobody_can_read_does_not_hide_the_plan(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        plan_id = await _confirmed(client, db_session)
        await _save(db_session, partner, CHANGED)
        await db_session.execute(
            update(MealEntry).where(col(MealEntry.meal_plan_id) == plan_id).values(meal_json="{}")
        )
        _forget(db_session)
        assert await _meals(client, db_session, plan_id) == [[]]

    async def test_regenerate_adds_what_was_saved_since_and_drops_nothing(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner", profile=PARTNER)
        plan_id = await _plan(client, db_session)
        await _save(db_session, partner, CHANGED)
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 200, resp.text
        assert _lists(model, 0) == (
            ["vegan", "vegetarian", "keto"], ["milk", "fish", "eggs"], ["peanuts", "okra", "kiwi"]
        )

    async def test_a_dish_suggested_before_it_was_saved_does_not_go_in(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        """The screens have passed it for the people as they were."""
        partner = await _member(db_session, test_user.household_id, "partner")
        plan_id = await _confirmed(client, db_session)
        path = f"/api/plan/{plan_id}/days/0/meals"

        async def suggest(no: str | None = None) -> str:
            version = (await client.get(f"/api/plan/{plan_id}")).json()["content_version"]
            with patch("app.api.plan.generate_partial_day", new_callable=AsyncMock, return_value=_fake_day()):
                offer = await client.post(f"{path}/proposal", json={"meal_type": "lunch", "content_version": version, "rejected": no})
            assert offer.status_code == 200, offer.text
            _forget(db_session)
            return str(offer.json()["proposal"])

        before = await suggest()
        await _save(db_session, partner, CHANGED)
        late = await client.post(path, json={"proposal": before})
        assert late.status_code == 409 and "Ask for another one" in late.json()["detail"], late.text
        _forget(db_session)
        assert len(await _meals(client, db_session, plan_id)) == 1
        taken = await client.post(path, json={"proposal": await suggest(no=before)})
        assert taken.status_code == 200, taken.text

    async def test_someone_who_had_nothing_saved_counts_too(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        plan_id = await _plan(client, db_session)
        # Both are on the plan by name, though neither had a profile.
        assert await _subjects(db_session, plan_id) == [None, test_user.id, partner.id]
        # That is not health data, so it does not open the draft to the partner.
        assert (await _export_as(client, partner))["plans"] == []
        await _save(db_session, partner, CHANGED)
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 200, resp.text
        assert _lists(model, 0) == (["vegan", "keto"], ["milk", "fish", "eggs"], ["peanuts", "kiwi"])
        assert await _edit(client, db_session, plan_id) == ["milk", "eggs"]

    async def test_the_other_member_leaving_takes_only_their_own(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        plan_id = await _plan(client, db_session)
        await _save(db_session, test_user, CHANGED)
        await db_session.execute(delete(User).where(col(User.id) == partner.id))
        _forget(db_session)
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 200, resp.text
        assert _lists(model, 0) == (["vegan", "keto"], ["milk", "fish", "eggs"], ["peanuts", "kiwi"])
        assert await _edit(client, db_session, plan_id) == ["milk", "eggs"]

    async def test_more_to_avoid_than_one_request_may_carry(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        many = [f"food {n}" for n in range(avoid_ingredients_cap(MealPlanRequest))]
        partner = await _member(db_session, test_user.household_id, "partner")
        plan_id = await _plan(client, db_session, {**TYPED, "avoid_ingredients": many})
        await _save(db_session, partner, CHANGED)
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 200, resp.text
        assert _lists(model, 0)[2] == [*many, "kiwi"]

    async def test_something_is_missing_uses_them(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        plan_id = await _plan(client, db_session)
        await _save(db_session, partner, CHANGED)
        with patch(
            "app.api.plan.answer_missing", new_callable=AsyncMock,
            return_value=MissingIngredientResponse(answers=[], recipe=None),
        ) as model:
            resp = await client.post(
                f"/api/plan/{plan_id}/days/0/meals/0/missing", json={"missing": ["pasta"]}
            )
        assert resp.status_code == 200, resp.text
        assert _lists(model, 3) == (["vegan", "keto"], ["milk", "fish", "eggs"], ["peanuts", "kiwi"])
        assert model.await_args is not None
        assert model.await_args.kwargs["saved_since"] == ["fish", "eggs"]

    async def test_someone_the_plan_is_not_for_does_not_count(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        plan_id = await _plan(client, db_session, {**TYPED, "eaters": [test_user.id]})
        await _save(db_session, partner, CHANGED)
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 200, resp.text
        assert _lists(model, 0) == (["vegan"], ["milk"], ["peanuts"])
        assert await _edit(client, db_session, plan_id) == ["milk"]

    async def test_a_lapsed_consent_refuses_the_meal_and_is_skipped_by_an_edit(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner", consent="2000-01-01")
        plan_id = await _plan(client, db_session)
        await _save(db_session, partner, CHANGED)
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 403, resp.text
        assert partner.email in resp.json()["detail"]
        model.assert_not_awaited()
        assert await _edit(client, db_session, plan_id) == ["milk"]


class TestUnchanged:
    async def test_someone_alone(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User, households_on: None
    ) -> None:
        plan_id = await _plan(client, db_session)
        assert await _subjects(db_session, plan_id) == [None]
        await _save(db_session, test_user, CHANGED)
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 200, resp.text
        assert _lists(model, 0) == (["vegan"], ["milk"], ["peanuts"])
        assert await _edit(client, db_session, plan_id) == ["milk"]
        confirmed = await client.post(f"/api/plan/{plan_id}/confirm", json={})
        assert confirmed.status_code == 200, confirmed.text
        _forget(db_session)
        assert await _meals(client, db_session, plan_id) == [[]]

    async def test_households_switched_off_after_the_plan(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User,
        households_on: None, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        plan_id = await _plan(client, db_session)
        await _save(db_session, partner, CHANGED)
        monkeypatch.setattr("app.core.config.settings.households_enabled", False)
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 200, resp.text
        assert _lists(model, 0) == (["vegan"], ["milk"], ["peanuts"])
