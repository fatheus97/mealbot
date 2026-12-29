"""The people a household cooks for who have no account (docs/who-we-cook-for.md,
slice 1): saving, seeing, leaving, joining, withdrawing, the export."""
from datetime import date, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.api.deps import get_current_user
from app.core import legal
from app.core.config import settings
from app.core.errors import LocalizedHTTPException
from app.core.legal import HEALTH_CONSENT_VERSION
from app.models.db_models import HouseholdPerson, PersonDiet, User
from app.services import health_consent
from app.services.household import join_household, mint_invite, move_to_own_household
from app.services.kitchen import Kitchen, check_households_flag, people_enabled
from tests.test_household_eaters import _member

URL = "/api/household/people"
EGGS: dict[str, object] = {"allergens": ["eggs"], "vouched": True, "updated_at": None}
NOTHING: dict[str, object] = {"vouched": True, "updated_at": None}

pytestmark = pytest.mark.usefixtures("people_on")


def _act_as(user: User) -> None:
    from app.main import app

    app.dependency_overrides[get_current_user] = lambda: user


async def _add(client: AsyncClient, name: str, diet: dict[str, object] | None = None) -> int:
    created = await client.post(URL, json={"name": name, "born": "2026-05-17"})
    assert created.status_code == 201, created.text
    person_id = created.json()["id"]
    assert isinstance(person_id, int)
    if diet is not None:
        saved = await client.put(f"{URL}/{person_id}/diet", json=diet)
        assert saved.status_code == 200, saved.text
    return person_id


async def _seen(client: AsyncClient) -> dict[str, dict[str, object]]:
    household = (await client.get("/api/household")).json()
    return {p["name"]: p for p in household["people"]}


async def _stored(db: AsyncSession, user: User) -> dict[str, list[str] | None]:
    """The people of this user's household, each with the saved allergens (None: nothing saved)."""
    db.expire_all()
    await db.refresh(user)
    found = await db.execute(
        select(HouseholdPerson, PersonDiet)
        .outerjoin(PersonDiet, col(PersonDiet.person_id) == col(HouseholdPerson.id))
        .where(col(HouseholdPerson.household_id) == user.household_id)
    )
    return {p.name: d.allergens if d is not None else None for p, d in found.all()}


class TestTheSwitch:
    async def test_nobody_can_be_saved_before_the_consent_text_covers_them(
        self, client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        person_id = await _add(client, "Ella", EGGS)
        monkeypatch.setattr(legal, "PEOPLE_CONSENT_VERSION", None)
        assert people_enabled() is False
        check_households_flag()
        assert "PEOPLE_ENABLED is set but has no effect" in caplog.text

        assert (await client.post(URL, json={"name": "Max", "born": None})).status_code == 404
        assert (await client.put(f"{URL}/{person_id}", json={"name": "Max", "born": None})).status_code == 404
        assert (await client.put(f"{URL}/{person_id}/diet", json=NOTHING)).status_code == 404
        # Who is there already is still seen and can still be deleted.
        assert (await _seen(client))["Ella"]["diet"] is not None
        assert (await client.delete(f"{URL}/{person_id}/diet")).status_code == 204
        assert (await client.delete(f"{URL}/{person_id}")).status_code == 204
        assert await _seen(client) == {}

    def test_it_needs_shared_households(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(settings, "households_enabled", False)
        assert people_enabled() is False

    async def test_turned_off_again_whoever_is_saved_can_be_corrected(
        self, client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """They still count for every plan (health_consent._eaters)."""
        person_id = await _add(client, "Ella", NOTHING)
        monkeypatch.setattr(settings, "people_enabled", False)
        assert (await client.post(URL, json={"name": "Max", "born": None})).status_code == 404
        renamed = await client.put(f"{URL}/{person_id}", json={"name": "Ela", "born": "2024-05-01"})
        assert renamed.status_code == 200, renamed.text
        saved = await client.put(
            f"{URL}/{person_id}/diet", json={**EGGS, "updated_at": renamed.json()["diet"]["updated_at"]}
        )
        assert saved.status_code == 200, saved.text


class TestThePerson:
    async def test_the_day_of_birth_is_not_kept(self, client: AsyncClient, test_user: User) -> None:
        await _add(client, "  Ella\n M. ")
        ella = (await _seen(client))["Ella M."]
        assert ella["born"] == "2026-05-01"
        assert (ella["diet"], ella["diet_hidden"], ella["diet_yours"]) == (None, False, False)

    @pytest.mark.parametrize(
        "body",
        [
            {"name": "Max"},  # adult or child was never said
            {"name": " \n", "born": None},
            {"name": "x" * 31, "born": None},
            {"name": "Max", "born": (date.today() + timedelta(days=40)).isoformat()},
            {"name": "Max", "born": "2005-01-01"},
        ],
    )
    async def test_refused(self, client: AsyncClient, body: dict[str, object]) -> None:
        assert (await client.post(URL, json=body)).status_code == 422

    async def test_somebody_grown_up_since_can_be_renamed(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        assert test_user.household_id is not None
        person = HouseholdPerson(household_id=test_user.household_id, name="Max", born=date(2005, 1, 1))
        db_session.add(person)
        await db_session.flush()
        ok = await client.put(f"{URL}/{person.id}", json={"name": "Maxi", "born": "2005-01-01"})
        assert (ok.status_code, ok.json()["name"]) == (200, "Maxi")

    async def test_ten_at_most(self, client: AsyncClient) -> None:
        for n in range(10):
            await _add(client, f"p{n}")
        full = await client.post(URL, json={"name": "one more", "born": None})
        assert full.status_code == 409 and "10" in full.json()["detail"]


class TestTheDiet:
    async def test_nothing_to_avoid_is_an_answer_and_needs_no_consent(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        test_user.health_consent_at = None
        await db_session.flush()
        await _add(client, "Grandma", NOTHING)
        diet = (await _seen(client))["Grandma"]["diet"]
        assert isinstance(diet, dict) and diet["allergens"] == [] and diet["updated_at"]

    async def test_an_allergy_needs_the_savers_consent_and_their_word(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        test_user.health_consent_at = None
        await db_session.flush()
        person_id = await _add(client, "Ella")
        assert (await client.put(f"{URL}/{person_id}/diet", json=EGGS)).status_code == 403
        unvouched = {"updated_at": None, "vouched": False}
        assert (await client.put(f"{URL}/{person_id}/diet", json=unvouched)).status_code == 422

    async def test_a_save_from_an_older_copy_is_refused(self, client: AsyncClient, test_user: User) -> None:
        person_id = await _add(client, "Ella", EGGS)
        assert (await client.put(f"{URL}/{person_id}/diet", json=NOTHING)).status_code == 409
        diet = (await _seen(client))["Ella"]["diet"]
        assert isinstance(diet, dict) and diet["allergens"] == ["eggs"]
        again = {**NOTHING, "allergens": ["eggs", "milk"], "updated_at": diet["updated_at"]}
        assert (await client.put(f"{URL}/{person_id}/diet", json=again)).status_code == 200

    async def test_a_partner_sees_it_and_becomes_who_saved_it(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        person_id = await _add(client, "Ella", EGGS)
        _act_as(partner)
        ella = (await _seen(client))["Ella"]
        assert isinstance(ella["diet"], dict) and ella["diet_yours"] is False
        # The name is not the diet: whoever saved that stays.
        await client.put(f"{URL}/{person_id}", json={"name": "Elinka", "born": None})
        assert (await _seen(client))["Elinka"]["diet_yours"] is False
        body = {**EGGS, "updated_at": ella["diet"]["updated_at"]}
        saved = await client.put(f"{URL}/{person_id}/diet", json=body)
        assert saved.status_code == 200 and saved.json()["diet_yours"] is True

    async def test_under_a_lapsed_consent_it_is_neither_shown_nor_replaced(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        person_id = await _add(client, "Ella", EGGS)
        await _add(client, "Grandma", NOTHING)
        test_user.health_consent_version = "2020-01-01"
        await db_session.flush()
        # Whoever saved it still sees their own words.
        assert (await _seen(client))["Ella"]["diet"] is not None
        _act_as(partner)
        seen = await _seen(client)
        assert seen["Ella"]["diet"] is None and seen["Ella"]["diet_hidden"] is True
        # "Nothing to avoid" is no health data and needs no consent.
        assert seen["Grandma"]["diet"] is not None
        row = await db_session.get(PersonDiet, person_id)
        assert row is not None
        for guess in (None, row.updated_at.isoformat()):
            body = {**EGGS, "updated_at": guess}
            assert (await client.put(f"{URL}/{person_id}/diet", json=body)).status_code == 409
        assert (await client.delete(f"{URL}/{person_id}/diet")).status_code == 204
        assert (await client.put(f"{URL}/{person_id}/diet", json=EGGS)).status_code == 200


class TestWhoTakesWhom:
    async def test_withdrawing_deletes_what_they_saved_and_keeps_the_people(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        await _add(client, "Ella", EGGS)
        _act_as(partner)
        await _add(client, "Max", EGGS)
        await health_consent.withdraw(db_session, test_user)
        assert await _stored(db_session, partner) == {"Ella": None, "Max": ["eggs"]}

    @pytest.mark.parametrize(
        ("ticked", "taken"),
        [
            (None, {"Ella": ["eggs"]}),
            (["Max"], {"Max": None}),
            (["Ella", "Max"], {"Ella": ["eggs"], "Max": None}),
            ([], {}),
        ],
    )
    async def test_leaving_takes_a_copy_and_leaves_none_of_their_entries(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession,
        ticked: list[str] | None, taken: dict[str, list[str] | None],
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        ids = {"Ella": await _add(client, "Ella", EGGS)}
        _act_as(partner)
        ids["Max"] = await _add(client, "Max", EGGS)
        _act_as(test_user)
        stranger = await _member(db_session, None, "stranger")
        assert stranger.household_id is not None
        foreign = HouseholdPerson(household_id=stranger.household_id, name="foreign")
        db_session.add(foreign)
        await db_session.flush()
        body = None if ticked is None else {"people": [*(ids[n] for n in ticked), foreign.id, 999999]}
        left = await client.post("/api/household/leave", json=body)
        assert left.status_code == 204, left.text
        assert await _stored(db_session, test_user) == taken
        assert await _stored(db_session, partner) == {"Ella": None, "Max": ["eggs"]}

    async def test_a_deactivated_member_takes_only_a_copy_of_theirs(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        await _add(client, "Ella", EGGS)
        await move_to_own_household(db_session, test_user)
        assert await _stored(db_session, test_user) == {"Ella": ["eggs"]}
        assert await _stored(db_session, partner) == {"Ella": None}

    async def test_a_deleted_account_leaves_the_person_unknown(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        _act_as(partner)
        await _add(client, "Ella", EGGS)
        await db_session.delete(partner)
        await db_session.flush()
        assert await _stored(db_session, test_user) == {"Ella": None}

    async def test_joining_brings_them_along_unless_a_consent_lapsed(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        host = await _member(db_session, None, "host")
        await _add(client, "Ella", EGGS)
        for user in (host, test_user):
            user.is_comped = True
            db_session.add(user)
        _, code = await mint_invite(db_session, Kitchen.of(host), test_user.email)
        await db_session.flush()
        test_user.health_consent_version = "2020-01-01"
        await db_session.flush()
        with pytest.raises(LocalizedHTTPException) as refused:
            async with db_session.begin_nested():
                await join_household(db_session, test_user, code)
        assert refused.value.status_code == 409
        await db_session.refresh(test_user)
        test_user.health_consent_version = HEALTH_CONSENT_VERSION
        await db_session.flush()
        await join_household(db_session, test_user, code)
        assert await _stored(db_session, host) == {"Ella": ["eggs"]}

    async def test_the_export_holds_the_people_and_only_your_own_words(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        partner = await _member(db_session, test_user.household_id, "partner")
        await _add(client, "Ella", EGGS)
        _act_as(partner)
        await _add(client, "Max", EGGS)
        _act_as(test_user)
        people = {p["name"]: p for p in (await client.get("/api/users/export")).json()["household_people"]}
        assert people["Ella"]["diet"]["allergens"] == ["eggs"] and people["Ella"]["born"] == "2026-05-01"
        assert people["Max"]["diet"] is None
