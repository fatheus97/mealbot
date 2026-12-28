"""The people a household cooks for who have no account: children, grandparents,
guests (docs/who-we-cook-for.md).

Two tables, because only the second is health data. A person without a
``persondiet`` row is somebody nobody has said anything about; an empty row
says "nothing to avoid". Whoever saved a row is who its consent is: it goes
when they withdraw (health_consent.withdraw), leave (part_with_people) or
delete their account (the cascade), and then the person reads as unknown again.
"""
from collections.abc import Collection
from datetime import UTC, date, datetime

from fastapi import status
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, delete, select

from app.core.errors import LocalizedHTTPException
from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.models.db_models import HouseholdPerson, PersonDiet, User
from app.models.people_schemas import MAX_PEOPLE, PersonBody, PersonDietBody, PersonRead
from app.models.plan_models import DietaryProfileRead
from app.services.health_consent import HealthEntry, _lock_people, has_health_consent
from app.services.kitchen import HouseholdId, Kitchen

_LISTS = {"diet_types", "allergens", "avoid_ingredients"}


async def load_person(session: AsyncSession, kitchen: Kitchen, person_id: int) -> HouseholdPerson:
    """The person, if this household saved them; 404 otherwise."""
    person = await session.get(HouseholdPerson, person_id)
    if person is None or person.household_id != kitchen.household_id:
        raise LocalizedHTTPException(status.HTTP_404_NOT_FOUND, "person_not_found")
    return person


def _may_see(user_id: int, diet: PersonDiet, enterer: User) -> bool:
    """Your own entry always, somebody else's while their consent is current.
    One that says "nothing to avoid" is no health data and needs none."""
    return enterer.id == user_id or not HealthEntry.of_person(diet).carries() or has_health_consent(enterer)


def diet_read(diet: PersonDiet) -> DietaryProfileRead:
    return DietaryProfileRead(
        diet_types=list(diet.diet_types),
        allergens=list(diet.allergens),
        avoid_ingredients=list(diet.avoid_ingredients),
        updated_at=diet.updated_at,
    )


def _read(person: HouseholdPerson, saved: tuple[PersonDiet, User] | None, user_id: int) -> PersonRead:
    assert person.id is not None
    seen = saved is not None and _may_see(user_id, *saved)
    return PersonRead(
        id=person.id,
        name=person.name,
        born=person.born,
        diet=diet_read(saved[0]) if saved is not None and seen else None,
        diet_hidden=saved is not None and not seen,
        diet_yours=saved is not None and saved[1].id == user_id,
    )


async def _people(session: AsyncSession, household_id: HouseholdId) -> list[HouseholdPerson]:
    return list(
        (
            await session.execute(
                select(HouseholdPerson)
                .where(col(HouseholdPerson.household_id) == household_id)
                .order_by(col(HouseholdPerson.id))
            )
        ).scalars()
    )


async def _diets(session: AsyncSession, person_ids: Collection[int | None]) -> dict[int, tuple[PersonDiet, User]]:
    """What is saved for these people, each with the account that saved it."""
    found = await session.execute(
        select(PersonDiet, User)
        .join(User, col(User.id) == col(PersonDiet.entered_by_user_id))
        .where(col(PersonDiet.person_id).in_(person_ids))
    )
    return {diet.person_id: (diet, enterer) for diet, enterer in found.all()}


async def people_read(session: AsyncSession, kitchen: Kitchen) -> list[PersonRead]:
    """The household's people as this member may see them, in the order added."""
    people = await _people(session, kitchen.household_id)
    diets = await _diets(session, [p.id for p in people])
    return [_read(p, diets.get(p.id or 0), kitchen.user_id) for p in people]


async def people_with_own_diets(
    session: AsyncSession, kitchen: Kitchen
) -> list[tuple[HouseholdPerson, PersonDiet | None]]:
    """The household's people, each with what THIS member saved about them."""
    people = await _people(session, kitchen.household_id)
    diets = await _diets(session, [p.id for p in people])
    found = [(p, diets.get(p.id or 0)) for p in people]
    return [(p, s[0] if s is not None and s[1].id == kitchen.user_id else None) for p, s in found]


async def person_read(session: AsyncSession, kitchen: Kitchen, person: HouseholdPerson) -> PersonRead:
    diets = await _diets(session, [person.id])
    return _read(person, diets.get(person.id or 0), kitchen.user_id)


def _check_born(born: date | None) -> None:
    """A month of birth is for a child: not ahead of the user's own today, and no
    more than 18 years back."""
    today = users_today(user_date_var.get())
    if born is not None and not (today.replace(year=today.year - 18, day=1) <= born <= today):
        raise LocalizedHTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "person_born_invalid")


async def add_person(session: AsyncSession, kitchen: Kitchen, body: PersonBody) -> HouseholdPerson:
    """Staged. The caller holds lock_kitchen, so the cap cannot be raced. Two
    households that join can be over it together, and add nobody until they are
    under it again."""
    _check_born(body.born)
    if len(await _people(session, kitchen.household_id)) >= MAX_PEOPLE:
        raise LocalizedHTTPException(status.HTTP_409_CONFLICT, "people_full", maximum=str(MAX_PEOPLE))
    person = HouseholdPerson(household_id=kitchen.household_id, name=body.name, born=body.born)
    session.add(person)
    await session.flush()
    return person


def change_person(person: HouseholdPerson, body: PersonBody) -> None:
    """The name and the month of birth. Never touches the diet, nor who saved it."""
    # Only a new month is checked: somebody who has turned 18 can still be renamed.
    if body.born != person.born:
        _check_born(body.born)
    person.name = body.name
    person.born = body.born


async def save_diet(
    session: AsyncSession, kitchen: Kitchen, person: HouseholdPerson, body: PersonDietBody
) -> None:
    """Save what this person must avoid, under the saver's own consent. Staged;
    the caller holds lock_kitchen, which a withdrawal takes too.

    409 when the saved row is not the one the saver started from, or is one they
    may not see: two parents can write here, and neither may erase what the other
    added without having read it."""
    assert person.id is not None
    lists = body.model_dump(mode="json", include=_LISTS)
    # The saver's user row before the diet's: an account being deleted holds the
    # first and then wants the second (its cascade).
    entry = HealthEntry(kitchen.user_id, None, **lists)
    _, consenting = await _lock_people(session, kitchen, [entry])
    if entry.carries() and kitchen.user_id not in consenting:
        raise LocalizedHTTPException(status.HTTP_403_FORBIDDEN, "health_consent_required")
    saved = (await _diets(session, [person.id])).get(person.id)
    if (saved[0].updated_at if saved else None) != body.updated_at or (
        saved is not None and not _may_see(kitchen.user_id, *saved)
    ):
        raise LocalizedHTTPException(status.HTTP_409_CONFLICT, "person_changed")
    now = datetime.now(UTC)
    diet = saved[0] if saved else PersonDiet(person_id=person.id, **lists)
    diet.entered_by_user_id = kitchen.user_id
    diet.vouched_at = now
    diet.diet_types = lists["diet_types"]
    diet.allergens = lists["allergens"]
    diet.avoid_ingredients = lists["avoid_ingredients"]
    diet.updated_at = now
    session.add(diet)
    await session.flush()


async def forget_diet(session: AsyncSession, person: HouseholdPerson) -> None:
    """Back to "nobody has said". Any member may, whoever saved it. Staged."""
    await session.execute(delete(PersonDiet).where(col(PersonDiet.person_id) == person.id))


async def move_people(session: AsyncSession, own: HouseholdId, target: HouseholdId) -> None:
    """Joining: the people come along with the kitchen. A child both parents had
    saved is then there twice, and either of them deletes one."""
    await session.execute(
        update(HouseholdPerson)
        .where(col(HouseholdPerson.household_id) == own)
        .values(household_id=target)
    )


async def part_with_people(
    session: AsyncSession,
    leaver_id: int,
    own: HouseholdId,
    new: HouseholdId,
    along: Collection[int] | None,
) -> None:
    """Leaving: a copy of the people the leaver takes along, with what the leaver
    saved about them, and none of the leaver's entries left behind. ``along`` is
    who they ticked, None (an old client, a deactivation) everybody they saved
    something about. An id that is not there is passed over: a partner may have
    deleted that person a second ago, and leaving must always work.

    The people stay in the old household too, and read as unknown where the diet
    went. That holds for one the leaver did not take: the entry stands on their
    consent, and it gave it to a household they are no longer in."""
    people = await _people(session, own)
    theirs = {
        person_id: diet
        for person_id, (diet, enterer) in (await _diets(session, [p.id for p in people])).items()
        if enterer.id == leaver_id
    }
    for person in people:
        assert person.id is not None
        diet = theirs.get(person.id)
        if person.id not in (theirs if along is None else along):
            continue
        copy = HouseholdPerson(household_id=new, name=person.name, born=person.born)
        session.add(copy)
        await session.flush()
        if diet is not None and copy.id is not None:
            session.add(
                PersonDiet(
                    person_id=copy.id,
                    entered_by_user_id=leaver_id,
                    vouched_at=diet.vouched_at,
                    diet_types=list(diet.diet_types),
                    allergens=list(diet.allergens),
                    avoid_ingredients=list(diet.avoid_ingredients),
                    updated_at=diet.updated_at,
                )
            )
    await session.flush()
    await session.execute(delete(PersonDiet).where(col(PersonDiet.person_id).in_(theirs)))


