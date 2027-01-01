"""People without an account among those a plan is for (docs/who-we-cook-for.md,
slice 2): what is saved about them counts, and so does a child's age."""
import json
from dataclasses import replace
from datetime import date
from typing import ClassVar

import pytest
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, delete, select, update

from app.core.ages import AgeBand, age_band, months_old, people_to_cook_for, portion, youngest_of
from app.core.config import settings
from app.core.error_copy import ERROR_COPY
from app.models.db_models import HouseholdPerson, MealPlan, PersonDiet, PlanHealth, User
from app.models.plan_models import MealPlanRequest
from app.services.fridge_service import lock_kitchen
from app.services.health_consent import (
    Eaters,
    HealthEntry,
    forget_before_delete,
    portions_of,
    request_to_store,
)
from app.services.household import move_to_own_household
from app.services.kitchen import Kitchen
from tests.test_health_data_flows import _forget, _request_of
from tests.test_household_cook_now import _cook
from tests.test_household_cook_now import _generate as _generate_recipe
from tests.test_household_eaters import PARTNER, TYPED, _generate, _member, _profile, _seen
from tests.test_household_edit_notice import _edit as _edit_notice
from tests.test_household_repeat import CHICKEN, HONEY, NOTHING, _copy, _repeat, _source, _unsafe
from tests.test_household_saved_since import _edit, _meals, _plan, _regenerate

pytestmark = pytest.mark.usefixtures("people_on")

EGGS = {**NOTHING, "allergens": ["eggs"]}


def _born(months: int) -> date:
    """The month of birth of somebody ``months`` old today."""
    today = date.today()
    year, month = divmod(today.year * 12 + today.month - 1 - months - 1, 12)
    return date(year, month + 1, 1)


async def _save_diet(db: AsyncSession, person: int, by: User, diet: dict[str, list[str]]) -> None:
    assert by.id is not None
    await db.execute(delete(PersonDiet).where(col(PersonDiet.person_id) == person))
    db.add(PersonDiet(
        person_id=person, entered_by_user_id=by.id,
        diet_types=diet["diet_types"], allergens=diet["allergens"], avoid_ingredients=diet["avoid_ingredients"],
    ))
    await db.flush()
    _forget(db)


async def _person(
    db: AsyncSession, by: User, name: str, months: int | None = None, diet: dict[str, list[str]] | None = NOTHING
) -> int:
    assert by.household_id is not None
    person = HouseholdPerson(
        household_id=by.household_id, name=name, born=None if months is None else _born(months)
    )
    db.add(person)
    await db.flush()
    assert person.id is not None
    if diet is not None:
        await _save_diet(db, person.id, by, diet)
    return person.id


async def _about(db: AsyncSession, plan_id: int) -> list[tuple[int | None, int | None, list[str]]]:
    """Whom each row of the plan is about (account, saved person), and its allergens."""
    rows = await db.execute(
        select(PlanHealth).where(col(PlanHealth.meal_plan_id) == plan_id).order_by(col(PlanHealth.id))
    )
    return [(r.subject_user_id, r.subject_person_id, r.allergens) for r in rows.scalars()]


async def _child_age(db: AsyncSession, plan_id: int) -> object:
    raw = await db.scalar(select(col(MealPlan.request_json)).where(col(MealPlan.id) == plan_id))
    assert isinstance(raw, str)
    return json.loads(raw)["child_age"]


@pytest.mark.parametrize(("born", "today", "months", "band"), [
    # Counted from the last day of the month: a year old from 1 July.
    ("2026-06-01", "2027-06-30", 11, AgeBand.BABY),
    ("2026-06-01", "2027-07-01", 12, AgeBand.ONE),
    ("2026-12-01", "2026-12-28", 0, AgeBand.BABY),
    ("2024-12-01", "2026-12-31", 23, AgeBand.ONE),
    ("2024-12-01", "2027-01-01", 24, AgeBand.TWO),
    ("2023-12-01", "2027-01-01", 36, AgeBand.THREE_AND_FOUR),
    ("2021-12-01", "2026-12-31", 59, AgeBand.THREE_AND_FOUR),
    ("2021-12-01", "2027-01-01", 60, AgeBand.SCHOOL),
    ("2010-12-01", "2026-12-31", 191, AgeBand.SCHOOL),
    ("2010-12-01", "2027-01-01", 192, None),
])
def test_the_age_is_counted_from_the_last_day_of_the_month(
    born: str, today: str, months: int, band: AgeBand | None
) -> None:
    assert months_old(date.fromisoformat(born), date.fromisoformat(today)) == months
    assert age_band(date.fromisoformat(born), date.fromisoformat(today)) == band


def test_what_a_child_eats_beside_a_grown_up() -> None:
    # Public Health England 2016: 741, 1,046, 1,430 and 1,760 of 2,250 kcal a day.
    today = date.today()
    ages = (None, 8, 14, 30, 60, 100, 140)
    assert [portion(None if m is None else _born(m), today) for m in ages] == [1, 0, 0.33, 0.46, 0.64, 0.78, 1]
    assert [people_to_cook_for(p) for p in (0.33, 1.33, 2, 2.33, 2.64, 3.1, 3.28, 12)] == [1, 2, 2, 2, 3, 3, 3, 10]
    plan = MealPlanRequest(people_count=2, portions=2.33)
    assert [plan.cooked_for(1), plan.cooked_for(2)] == [2, 5]
    assert MealPlanRequest(people_count=7).cooked_for(2) == 14


@pytest.mark.parametrize(("eat", "people", "portions"), [
    (None, 3, None),   # no child
    (2.33, 2, 2.33),
    (2.33, 4, 4.33),   # two guests
    (2.33, 1, None),   # set lower by hand: as they say
    (9.5, 10, 9.5),
    (0.33, 1, 0.33),
])
def test_the_portions_of_a_plan(eat: float | None, people: int, portions: float | None) -> None:
    assert portions_of(Eaters([], None, portions=eat), people) == portions


def test_the_youngest_decides() -> None:
    assert youngest_of({AgeBand.SCHOOL, None, AgeBand.TWO}) == AgeBand.TWO
    assert youngest_of({None}) is None
    assert age_band(None, date.today()) is None


def test_a_plan_for_the_child_alone_can_be_asked_for() -> None:
    assert MealPlanRequest(eaters=[], people=[1]).eaters == []
    nothing: list[int] = []
    for nobody in ({"eaters": nothing}, {"eaters": nothing, "people": nothing}):
        with pytest.raises(ValidationError):
            MealPlanRequest.model_validate(nobody)


class TestAPlan:
    async def test_what_is_saved_about_a_child_counts_for_somebody_who_lives_alone(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        max_id = await _person(db_session, test_user, "Max", 40, EGGS)
        for switched_on in (True, False):  # the switch hides the screens, never an allergy
            monkeypatch.setattr(settings, "people_enabled", switched_on)
            monkeypatch.setattr(settings, "households_enabled", switched_on)
            resp, gen = await _generate(client, db_session, TYPED)
            assert resp.status_code == 200, resp.text
            assert _seen(gen) == (["vegan"], ["milk", "eggs"], ["peanuts"])
            assert _request_of(gen).child_age == "3_4_years"
            plan_id = resp.json()["plan_id"]
            assert await _about(db_session, plan_id) == [
                (None, None, ["milk"]), (test_user.id, None, []), (None, max_id, ["eggs"]),
            ]
            assert await _child_age(db_session, plan_id) == "3_4_years"

    async def test_neither_the_name_nor_the_id_leaves(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        max_id = await _person(db_session, test_user, "Maxipes", 40, EGGS)
        resp, gen = await _generate(client, db_session, {"people": [max_id]})
        plan = await db_session.get_one(MealPlan, resp.json()["plan_id"])
        for sent in (_request_of(gen).model_dump_json(), plan.request_json):
            assert "Maxipes" not in sent and '"people"' not in sent

    async def test_the_ticks_pick_who_eats_and_the_youngest_sets_the_age(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        await _member(db_session, test_user.household_id, "partner", profile=PARTNER)
        school = await _person(db_session, test_user, "Ella", 100, EGGS)
        toddler = await _person(db_session, test_user, "Max", 14)
        grandma = await _person(db_session, test_user, "Grandma", None, {**NOTHING, "allergens": ["fish"]})
        for people, allergens, age in (
            ([school, toddler], ["eggs"], "1_year"),
            ([school], ["eggs"], "5_15_years"),
            ([grandma], ["fish"], None),
            ([], [], None),
            (None, ["eggs", "fish"], "1_year"),
        ):
            resp, gen = await _generate(client, db_session, {"eaters": [test_user.id], "people": people})
            assert resp.status_code == 200, resp.text
            assert (_seen(gen)[1], _request_of(gen).child_age) == (allergens, age)

    async def test_the_figures_are_for_a_grown_up_when_a_child_eats_too(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        await _member(db_session, test_user.household_id, "partner", profile=PARTNER)
        toddler = await _person(db_session, test_user, "Max", 14)
        grandma = await _person(db_session, test_user, "Grandma")
        for people, count, portions in (([toddler], 2, 2.33), ([toddler, grandma], 3, 3.33), ([grandma], 3, None)):
            resp, gen = await _generate(client, db_session, {"people": people, "people_count": count, "portions": 9})
            assert (resp.status_code, _request_of(gen).portions) == (200, portions)
            days = (await client.get(f"/api/plan/{resp.json()['plan_id']}/nutrition")).json()["days"]
            assert {m["servings"] for d in days for m in d["meals"]} == {portions or count}
            assert {m["by_age"] for d in days for m in d["meals"]} == {portions is not None}

    async def test_an_age_the_browser_made_up_does_not_count(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        await _person(db_session, test_user, "Max", 14)
        _, gen = await _generate(client, db_session, {"child_age": "5_15_years"})
        assert _request_of(gen).child_age == "1_year"

    async def test_nobody_has_said_anything_about_them(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        await _person(db_session, test_user, "Max", 40, None)
        for body in ({}, {"people": [await _person(db_session, test_user, "Ella", None, None)]}):
            resp, gen = await _generate(client, db_session, body)
            name = "Ella" if body else "Max"
            assert resp.status_code == 422
            assert resp.json()["detail"] == ERROR_COPY["en"]["person_diet_unknown"].replace("$name", name)
            gen.assert_not_awaited()
        resp, _ = await _generate(client, db_session, {"people": []})
        assert resp.status_code == 200, resp.text

    async def test_whoever_entered_it_has_no_current_consent(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner", consent="2000-01-01")
        await _person(db_session, partner, "Grandma")  # nothing to avoid is no health data
        assert (await _generate(client, db_session, {}))[0].status_code == 200
        await _person(db_session, partner, "Max", 40, EGGS)
        resp, gen = await _generate(client, db_session, {})
        assert resp.status_code == 403
        assert "Max" in resp.json()["detail"] and partner.email in resp.json()["detail"]
        gen.assert_not_awaited()

    async def test_somebody_of_another_household_is_one_422(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        stranger = await _member(db_session, None, "stranger")
        theirs = await _person(db_session, stranger, "Max", 40, EGGS)
        for people in ([theirs], [10**9]):
            resp, gen = await _generate(client, db_session, {"people": people})
            assert (resp.status_code, resp.json()["detail"]) == (422, ERROR_COPY["en"]["plan_eaters_invalid"])
            gen.assert_not_awaited()


class TestABaby:
    async def test_ticked_the_whole_plan_is_for_the_baby(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        ella = await _person(db_session, test_user, "Ella", 7, EGGS)
        _, gen = await _generate(client, db_session, {"people": [ella]})
        assert (_request_of(gen).youngest, _seen(gen)[1]) == ("6_11_months", ["eggs"])

    async def test_an_old_app_never_chose_the_baby(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        ella = await _person(db_session, test_user, "Ella", 7, EGGS)
        await _person(db_session, test_user, "Max", 40)
        newborn = await _person(db_session, test_user, "Newborn", 0, None)
        resp, gen = await _generate(client, db_session, {})
        assert resp.status_code == 200, resp.text
        assert (_request_of(gen).youngest, _seen(gen)[1]) == ("3_4_years", ["eggs"])
        # Nor does a new meal of that plan become baby food: the plan is not said to be for her.
        plan_id = resp.json()["plan_id"]
        about = await _about(db_session, plan_id)
        assert {(None, -ella, ("eggs",)), (None, -newborn, ())} <= {(who, person, tuple(a)) for who, person, a in about}
        # Nobody has said what the newborn must avoid, so an edit is not checked for everybody.
        assert await _edit_notice(client, db_session, plan_id) == (["eggs"], True)
        # What is saved about either of them later still counts.
        await _save_diet(db_session, ella, test_user, {**NOTHING, "allergens": ["peanuts"]})
        await _save_diet(db_session, newborn, test_user, {**NOTHING, "allergens": ["fish"]})
        assert sorted(await _edit(client, db_session, plan_id)) == ["eggs"]
        _, model = await _regenerate(client, plan_id)
        assert model.await_args is not None
        request = model.await_args.args[0]
        assert ({*request.allergens}, request.child_age) == ({"eggs", "peanuts", "fish"}, "3_4_years")

    async def test_what_counted_for_a_baby_nobody_chose_is_no_wish_of_the_plan(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        """A copy keeps what was typed for its source. Taken for that, the baby's
        allergy would come back in every copy, long after it was corrected."""
        ella = await _person(db_session, test_user, "Ella", 7, EGGS)
        source = await _plan(client, db_session, {})
        for saved, copied in ((EGGS, [["eggs"]]), (NOTHING, [])):
            await _save_diet(db_session, ella, test_user, saved)
            resp = await _repeat(client, db_session, source)
            assert resp.status_code == 200, resp.text
            source = resp.json()["plan_id"]
            assert [a for _, _, a in await _about(db_session, source) if a] == copied

    async def test_under_six_months_nobody_can_plan_for_it(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        ella = await _person(db_session, test_user, "Ella", 5)
        resp, gen = await _generate(client, db_session, {"people": [ella]})
        assert resp.status_code == 422 and "Ella is under six months" in resp.json()["detail"]
        gen.assert_not_awaited()
        # Nor for one whose month of birth was put right after the plan was made.
        max_id = await _person(db_session, test_user, "Max", 19)
        plan_id = await _plan(client, db_session, {"people": [max_id]})
        await db_session.execute(
            update(HouseholdPerson).where(col(HouseholdPerson.id) == max_id).values(born=_born(3))
        )
        _forget(db_session)
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 422 and "Max is under six months" in resp.json()["detail"]
        model.assert_not_awaited()


class TestLaterMealsOfAPlan:
    async def test_what_was_saved_since_is_added(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        max_id = await _person(db_session, test_user, "Max")  # saved as an adult by mistake
        plan_id = await _plan(client, db_session, {})
        await _save_diet(db_session, max_id, test_user, EGGS)
        await db_session.execute(
            update(HouseholdPerson).where(col(HouseholdPerson.id) == max_id).values(born=_born(14))
        )
        assert await _edit(client, db_session, plan_id) == ["eggs"]
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 200, resp.text
        assert model.await_args is not None
        request = model.await_args.args[0]
        assert ([a.value for a in request.allergens], request.child_age) == (["eggs"], "1_year")

    async def test_a_birthday_and_a_deleted_person_loosen_nothing(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        max_id = await _person(db_session, test_user, "Max", 14, EGGS)
        plan_id = await _plan(client, db_session, {})
        await db_session.execute(
            update(HouseholdPerson).where(col(HouseholdPerson.id) == max_id).values(born=_born(40))
        )
        for gone in (False, True):
            if gone:
                await db_session.execute(delete(HouseholdPerson).where(col(HouseholdPerson.id) == max_id))
            _forget(db_session)
            resp, model = await _regenerate(client, plan_id)
            assert resp.status_code == 200, resp.text
            assert model.await_args is not None
            request = model.await_args.args[0]
            assert ([a.value for a in request.allergens], request.child_age) == (["eggs"], "1_year")


    @pytest.mark.parametrize("blob", ["not json", "[]"])
    async def test_a_plan_whose_request_cannot_be_read_can_still_be_edited(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User, blob: str
    ) -> None:
        await _person(db_session, test_user, "Max", 40, EGGS)
        plan_id = await _plan(client, db_session, {})
        assert (await client.post(f"/api/plan/{plan_id}/confirm", json={})).status_code == 200
        await db_session.execute(update(MealPlan).where(col(MealPlan.id) == plan_id).values(request_json=blob))
        _forget(db_session)
        assert await _edit(client, db_session, plan_id) == ["eggs"]
        assert (await client.get(f"/api/plan/{plan_id}/meals")).status_code == 200


class TestTheWarningAfterAnEdit:
    NUTS: ClassVar[dict[str, object]] = {
        "name": "Salad", "steps": ["Mix."], "ingredients": [{"name": "vlašské ořechy", "quantity_grams": 50}],
    }

    async def test_a_meal_of_a_plan(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        max_id = await _person(db_session, test_user, "Max")  # saved as an adult by mistake
        plan_id = await _plan(client, db_session, {})
        url = f"/api/plan/{plan_id}/days/0/meals/0"
        assert (await client.patch(url, json=self.NUTS)).json()["allergen_warnings"] == []
        assert (await client.post(f"/api/plan/{plan_id}/confirm", json={})).status_code == 200
        await db_session.execute(
            update(HouseholdPerson).where(col(HouseholdPerson.id) == max_id).values(born=_born(40))
        )
        _forget(db_session)
        warned = [{
            "allergen": "child", "label": "Not for a child this young",
            "ingredient": "vlašské ořechy", "source": "ingredient",
        }]
        # The plan did not know of a child: its meals say so, and so does the next edit.
        assert [m["allergen_warnings"] for m in (await client.get(f"/api/plan/{plan_id}/meals")).json()] == [warned]
        _forget(db_session)
        again = {**self.NUTS, "steps": ["Mix it."]}
        assert (await client.patch(url, json=again)).json()["allergen_warnings"] == warned

    async def test_a_plan_made_for_the_child_says_it_only_after_an_edit(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        await _person(db_session, test_user, "Max", 40)
        plan_id = await _plan(client, db_session, {})
        await db_session.execute(delete(HouseholdPerson))  # the plan keeps what it was made for
        _forget(db_session)
        edited = await client.patch(f"/api/plan/{plan_id}/days/0/meals/0", json=self.NUTS)
        assert [w["ingredient"] for w in edited.json()["allergen_warnings"]] == ["vlašské ořechy"]
        assert (await client.post(f"/api/plan/{plan_id}/confirm", json={})).status_code == 200
        _forget(db_session)
        assert [m["allergen_warnings"] for m in (await client.get(f"/api/plan/{plan_id}/meals")).json()] == [[]]

    async def test_a_cook_now_recipe_and_the_cookbook(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        max_id = await _person(db_session, test_user, "Max", 40)
        recipe = {**self.NUTS, "meal_type": "hot_dinner"}
        for people, found in (([max_id], ["child"]), ([], [])):
            checked = await client.post("/api/recipe/check-edit", json={
                "meal_type": "hot_dinner", "people_count": 2, "recipe": recipe, "people": people,
            })
            assert [w["allergen"] for w in checked.json()] == found
        starred = await client.post(
            "/api/recipe/favorite", json={"meal_type": "hot_dinner", "people_count": 2, "recipe": recipe}
        )
        assert starred.status_code == 200, starred.text
        _forget(db_session)
        (item,) = (await client.get("/api/cookbook")).json()["items"]
        assert [w["ingredient"] for w in item["allergen_warnings"]] == ["vlašské ořechy"]


class TestARepeat:
    async def test_is_for_who_eats_now_at_their_age_now(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        max_id = await _person(db_session, test_user, "Max", 14, EGGS)
        source = await _plan(client, db_session, TYPED)
        await _save_diet(db_session, max_id, test_user, {**NOTHING, "allergens": ["fish"]})
        await db_session.execute(
            update(HouseholdPerson).where(col(HouseholdPerson.id) == max_id).values(born=_born(40))
        )
        resp = await _repeat(client, db_session, source)
        assert resp.status_code == 200, resp.text
        # What was typed for the source stays. The eggs do not: that was Max then.
        assert await _about(db_session, resp.json()["plan_id"]) == [
            (None, None, ["milk"]), (test_user.id, None, []), (None, max_id, ["fish"]),
        ]
        assert await _child_age(db_session, resp.json()["plan_id"]) == "3_4_years"
        raw = await db_session.scalar(select(col(MealPlan.request_json)).where(col(MealPlan.id) == resp.json()["plan_id"]))
        assert raw is not None and json.loads(raw)["portions"] == 1.46  # me, and Max at three

    async def test_a_meal_that_is_not_for_the_age_copies_nothing(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        source = await _source(db_session, test_user, [CHICKEN, HONEY], [])
        ella = await _person(db_session, test_user, "Ella", 40)
        await db_session.execute(update(MealPlan).where(col(MealPlan.id) == source).values(
            response_json=func.replace(col(MealPlan.response_json), "honey", "popcorn")))
        _forget(db_session)
        resp = await client.post(f"/api/plan/{source}/repeat", json={"people": [ella]})
        assert (resp.status_code, resp.json()["detail"]) == (409, _unsafe("Honey porridge"))
        _forget(db_session)
        ok = await client.post(f"/api/plan/{source}/repeat", json={"people": []})
        await _copy(db_session, ok)


    async def test_only_baby_food_is_copied_for_a_baby(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        """Nothing in the names of a chilli goulash says that it is not mashed and mild."""
        source = await _source(db_session, test_user, [CHICKEN], [])
        ella = await _person(db_session, test_user, "Ella", 7)
        baby_food = await _plan(client, db_session, {"people": [ella]})
        _forget(db_session)
        resp = await client.post(f"/api/plan/{source}/repeat", json={"people": [ella]})
        assert (resp.status_code, resp.json()["detail"]) == (409, ERROR_COPY["en"]["plan_repeat_not_for_a_baby"])
        _forget(db_session)
        assert (await client.post(f"/api/plan/{baby_food}/repeat", json={"people": [ella]})).status_code == 200

    @pytest.mark.parametrize(("then", "now", "written_for_them"), [
        (None, 14, False), (40, 14, False), (14, 40, True), (14, None, True),
    ])
    async def test_a_dish_was_written_for_the_child_or_it_was_not(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User,
        then: int | None, now: int | None, written_for_them: bool,
    ) -> None:
        """What the cookbook goes by when it serves a dish again (cookbook_dishes)."""
        meal = CHICKEN.model_copy(update={"as_generated": True})
        max_id = await _person(db_session, test_user, "Max", then)
        source = await _source(db_session, test_user, [meal], [])
        plan = await db_session.get_one(MealPlan, source)
        made_for = None if then is None else age_band(_born(then), date.today())
        plan.request_json = json.dumps({**json.loads(plan.request_json), "child_age": made_for})
        await db_session.execute(
            update(HouseholdPerson).where(col(HouseholdPerson.id) == max_id)
            .values(born=None if now is None else _born(now))
        )
        resp = await _repeat(client, db_session, source)
        assert resp.status_code == 200, resp.text
        assert resp.json()["days"][0]["meals"][0]["as_generated"] is written_for_them


class TestWhoeverEnteredItIsGone:
    """A plan's rows say whom it is for. One without any health data must not go with
    the member who entered it, or an allergy saved later never reaches the plan."""

    @pytest.mark.parametrize("how", ["leaves", "deletes the account"])
    async def test_the_plan_is_still_for_the_child(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User, how: str
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        ella = await _person(db_session, partner, "Ella", 40, NOTHING)
        plan_id = await _plan(client, db_session, {"eaters": [test_user.id], "people": [ella]})
        await db_session.refresh(partner)
        assert partner.id is not None
        if how == "leaves":
            await move_to_own_household(db_session, partner)
        else:
            await forget_before_delete(db_session, partner.id)
            await db_session.execute(delete(User).where(col(User.id) == partner.id))
        _forget(db_session)
        assert (None, ella, []) in await _about(db_session, plan_id)
        # Nobody has said anything about her now, so no meal is made for her.
        await db_session.execute(delete(PersonDiet))
        resp, model = await _regenerate(client, plan_id)
        assert resp.status_code == 422 and "Ella" in resp.json()["detail"]
        assert model.await_args is None
        await _save_diet(db_session, ella, test_user, EGGS)
        assert await _edit(client, db_session, plan_id) == ["eggs"]
        _, model = await _regenerate(client, plan_id)
        assert model.await_args is not None
        assert [a.value for a in model.await_args.args[0].allergens] == ["eggs"]

    @pytest.mark.parametrize("how", ["after", "during"])
    async def test_nothing_they_wrote_is_handed_over(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User, how: str
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        balanced = {**NOTHING, "diet_types": ["balanced"]}  # no health data, but theirs
        ella = await _person(db_session, partner, "Ella", 40, balanced)
        plan_id = await _plan(client, db_session, {"eaters": [test_user.id], "people": [ella]})
        await db_session.refresh(partner)
        kitchen = Kitchen.of(test_user)
        await move_to_own_household(db_session, partner)
        if how == "after":
            row = await db_session.scalar(select(PlanHealth).where(
                col(PlanHealth.meal_plan_id) == plan_id, col(PlanHealth.subject_person_id) == ella))
            assert row is not None
            await db_session.refresh(row)
            entered, diets = row.entered_by_user_id, row.diet_types
        else:
            await db_session.refresh(test_user)
            await lock_kitchen(db_session, kitchen)
            entry = HealthEntry(partner.id or 0, None, ["balanced"], [], [], subject_person_id=ella)
            (kept,) = (await request_to_store(db_session, test_user, MealPlanRequest(), [entry])).entries
            entered, diets = kept.entered_by_user_id, kept.diet_types
        assert (entered, diets) == (test_user.id, [])

    async def test_they_left_while_the_plan_was_being_made(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        ella = await _person(db_session, partner, "Ella", 40, NOTHING)
        kitchen = Kitchen.of(test_user)
        assert test_user.id is not None
        entry = HealthEntry(partner.id or 0, None, [], [], [], subject_person_id=ella)
        await move_to_own_household(db_session, partner)
        await db_session.refresh(test_user)
        await lock_kitchen(db_session, kitchen)
        stored = await request_to_store(db_session, test_user, MealPlanRequest(), [entry])
        assert stored.entries == (replace(entry, entered_by_user_id=test_user.id),)

    async def test_the_last_one_leaves_nobody_to_hand_it_to(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        ella = await _person(db_session, test_user, "Ella", 40, NOTHING)
        plan_id = await _plan(client, db_session, {"people": [ella]})
        assert (await client.post(f"/api/plan/{plan_id}/confirm", json={})).status_code == 200
        assert test_user.id is not None
        await forget_before_delete(db_session, test_user.id)
        assert (None, ella, []) in await _about(db_session, plan_id)  # goes with the account and its plan


class TestNotCheckedForSomebody:
    async def test_a_lapsed_consent_and_somebody_unknown_are_said_after_an_edit(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        max_id = await _person(db_session, partner, "Max", 40, EGGS)
        plan_id = await _plan(client, db_session, {"people": [max_id]})
        assert await _edit_notice(client, db_session, plan_id) == (["eggs"], False)
        await db_session.execute(
            update(User).where(col(User.id) == partner.id).values(health_consent_version="2000-01-01")
        )
        # The plan's own allergies still count; what Max has now does not.
        assert await _edit_notice(client, db_session, plan_id) == (["eggs"], True)
        await db_session.execute(delete(PersonDiet))
        assert await _edit_notice(client, db_session, plan_id) == (["eggs"], True)


class TestADietCheckedLikeAnAllergy:
    async def test_warns_like_one(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        max_id = await _person(db_session, test_user, "Max")
        plan_id = await _plan(client, db_session, {})
        toast = {
            "name": "Toast", "steps": ["Toast it."],
            "ingredients": [{"name": "wheat bread", "quantity_grams": 50}, {"name": "cream", "quantity_grams": 50}],
        }
        url = f"/api/plan/{plan_id}/days/0/meals/0"
        assert (await client.patch(url, json=toast)).json()["allergen_warnings"] == []
        assert (await client.post(f"/api/plan/{plan_id}/confirm", json={})).status_code == 200
        recipe = {**toast, "meal_type": "hot_dinner"}
        starred = await client.post(
            "/api/recipe/favorite", json={"meal_type": "hot_dinner", "people_count": 2, "recipe": recipe}
        )
        assert starred.status_code == 200, starred.text
        await _save_diet(db_session, max_id, test_user, {**NOTHING, "diet_types": ["gluten_free", "dairy_free"]})
        both = ["cereals_with_gluten", "milk"]
        (item,) = (await client.get("/api/cookbook")).json()["items"]
        assert sorted(w["allergen"] for w in item["allergen_warnings"]) == both
        _forget(db_session)
        assert [sorted(allergen for allergen, _ in meal) for meal in await _meals(client, db_session, plan_id)] == [both]
        again = await client.patch(url, json={**toast, "steps": ["Toast it well."]})
        assert sorted(w["allergen"] for w in again.json()["allergen_warnings"]) == both


    async def test_an_ingredient_put_back_into_a_plan_made_for_the_diet(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        """The edit warned; the plan's list warns only about what was saved since."""
        max_id = await _person(db_session, test_user, "Max")
        await _save_diet(db_session, max_id, test_user, {**NOTHING, "diet_types": ["dairy_free"]})
        plan_id = await _plan(client, db_session, {"people": [max_id]})
        assert await _edit(client, db_session, plan_id) == ["milk"]
        assert (await client.post(f"/api/plan/{plan_id}/confirm", json={})).status_code == 200
        assert await _meals(client, db_session, plan_id) == [[]]


class TestAMonthCorrectedToABabys:
    @pytest.mark.parametrize("before", [None, 19])
    async def test_the_plan_becomes_a_babys(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User, before: int | None
    ) -> None:
        ella = await _person(db_session, test_user, "Ella", before)
        plan_id = await _plan(client, db_session, {"people": [ella]})
        await db_session.execute(
            update(HouseholdPerson).where(col(HouseholdPerson.id) == ella).values(born=_born(7))
        )
        _forget(db_session)
        _, model = await _regenerate(client, plan_id)
        assert model.await_args is not None and model.await_args.args[0].youngest == AgeBand.BABY


async def test_a_form_open_since_before_the_last_person_was_deleted(
    client: AsyncClient, db_session: AsyncSession, test_user: User
) -> None:
    """It says "only me", so what is saved about me counts."""
    assert test_user.id is not None
    db_session.add(_profile(test_user.id, {**NOTHING, "allergens": ["peanuts"]}))
    await db_session.flush()
    _, gen = await _generate(client, db_session, {"people": []})
    assert _seen(gen)[1] == ["peanuts"]


class TestCookNow:
    async def test_cooks_for_the_child_and_saves_for_whom(
        self, client: AsyncClient, db_session: AsyncSession, test_user: User
    ) -> None:
        max_id = await _person(db_session, test_user, "Max", 14, EGGS)
        _, gen = await _generate_recipe(client, db_session, {"people": [max_id]})
        assert gen.await_args is not None
        request = gen.await_args.args[0]
        assert ([a.value for a in request.allergens], request.child_age) == (["eggs"], "1_year")

        blob, rows = await _cook(client, db_session, {"people": [max_id]})
        assert blob["child_age"] == "1_year" and "people" not in blob
        assert [row[3] for row in rows] == [["eggs"]]

        # Deleted between the recipe and the plate: the meal is cooked all the same.
        await db_session.execute(delete(HouseholdPerson).where(col(HouseholdPerson.id) == max_id))
        blob, rows = await _cook(client, db_session, {"people": [max_id]})
        assert (blob["child_age"], rows) == (None, [])
