"""Whose kitchen a request acts on (docs/household-design.md).

A kitchen is a household's fridge, pantry staples, plans and cookbook. Every
kitchen query is scoped by ``Kitchen.household_id``, and the only way to get a
Kitchen is ``Kitchen.of(user)``, from the account the request authenticated as:
it never comes from the client.

Plans and their meals are reached through ``load_plan`` / ``load_entry`` only,
which answer 404 for another household's ids, exactly as for ids that do not
exist, so an id says nothing about whether it belongs to someone else. Of the
household's own drafts ``load_plan`` finds those this member holds (visible_to).
"""
import logging
from collections.abc import Collection
from dataclasses import dataclass
from typing import NewType

from sqlalchemy import ColumnElement, and_, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core import legal
from app.core.config import settings
from app.core.errors import LocalizedHTTPException
from app.models.db_models import (
    HouseholdInvite,
    HouseholdPerson,
    MealEntry,
    MealPlan,
    PersonDiet,
    User,
)

logger = logging.getLogger(__name__)

#: A household id, a different type from a user id for mypy, so a user id
#: cannot be passed where a household id belongs. Constructed only in this
#: file (a test pins that). It cannot catch a comparison of two plain
#: ints such as ``plan.household_id != user.id``; the test schema's household
#: id offset (conftest) is what makes that one fail.
HouseholdId = NewType("HouseholdId", int)


@dataclass(frozen=True)
class Kitchen:
    user_id: int
    household_id: HouseholdId

    @classmethod
    def of(cls, user: User) -> Kitchen:
        # A user loaded from the database always has both; household_id is
        # None only on an object that was never flushed.
        if user.id is None or user.household_id is None:
            raise ValueError("Kitchen.of needs a persisted user")
        return cls(user_id=user.id, household_id=HouseholdId(user.household_id))


async def invited_household(session: AsyncSession, token_hash: str) -> HouseholdId | None:
    """The household an invite code leads to, whoever is asking, so only a redeem
    may use this: it hands out a household the caller is not in. A plain read, to
    know which locks to take. Whether this caller may use the code is decided
    under them."""
    found = (
        await session.execute(
            select(col(HouseholdInvite.household_id)).where(
                col(HouseholdInvite.token_hash) == token_hash
            )
        )
    ).scalar_one_or_none()
    return None if found is None else HouseholdId(found)


def visible_to(kitchen: Kitchen) -> ColumnElement[bool]:
    """The plans this member can see and change: every confirmed one of the
    household, and the drafts they hold. Two people can hold a draft: its
    creator, and the member who last un-confirmed it, who did that to change it.
    The one rule for the lists, the calendar and every route with a plan id."""
    return and_(
        col(MealPlan.household_id) == kitchen.household_id,
        or_(
            col(MealPlan.confirmed_at).is_not(None),
            col(MealPlan.created_by_user_id) == kitchen.user_id,
            col(MealPlan.unconfirmed_by_user_id) == kitchen.user_id,
        ),
    )


def unheld_draft(user_id: int) -> ColumnElement[bool]:
    """A draft no member of its household holds (visible_to), leaving this one
    out: theirs alone, or nobody's. What goes when they generate a new plan,
    leave or delete their account. One a partner un-confirmed is still being
    worked on, so it stays with the partner."""
    holder = (
        select(col(User.id))
        .where(
            col(User.household_id) == col(MealPlan.household_id),
            col(User.id) != user_id,
            or_(
                col(User.id) == col(MealPlan.created_by_user_id),
                col(User.id) == col(MealPlan.unconfirmed_by_user_id),
            ),
        )
        .correlate(MealPlan)
    )
    return and_(col(MealPlan.confirmed_at).is_(None), ~holder.exists())


async def load_plan(session: AsyncSession, kitchen: Kitchen, plan_id: int) -> MealPlan:
    """The plan, if it is visible_to this member; 404 otherwise."""
    plan = (
        await session.execute(
            select(MealPlan).where(col(MealPlan.id) == plan_id, visible_to(kitchen))
        )
    ).scalar_one_or_none()
    if plan is None:
        raise LocalizedHTTPException(404, "plan_not_found")
    return plan


async def load_entry(
    session: AsyncSession, kitchen: Kitchen, plan_id: int, meal_entry_id: int
) -> MealEntry:
    """The meal, if it belongs to that plan in this kitchen; 404 otherwise. Only
    confirmed plans have meal rows, so a draft's are nobody's to find."""
    entry = await session.get(MealEntry, meal_entry_id)
    if (
        entry is None
        or entry.meal_plan_id != plan_id
        or entry.household_id != kitchen.household_id
    ):
        raise LocalizedHTTPException(404, "plan_meal_not_found")
    return entry


def households_enabled() -> bool:
    """HOUSEHOLDS_ENABLED, once the consent text users agree to covers shared
    households (app.core.legal.household_consent_ready). Set before that, the
    flag stays without effect and check_households_flag logs an ERROR at
    startup. Not a refusal to start: a crash-looping backend would take the
    whole site down for one feature."""
    return settings.households_enabled and legal.household_consent_ready()


def people_enabled() -> bool:
    """PEOPLE_ENABLED, inside shared households and once the consent text covers
    the people somebody cooks for. It decides about the screens and about saving
    somebody new. What is saved already always counts, switch or no switch: an
    allergy must not vanish with a rollback."""
    return settings.people_enabled and households_enabled() and legal.people_consent_ready()


def check_households_flag() -> None:
    """Startup check: say so loudly when a flag is set too early. Never raises."""
    if settings.people_enabled and not people_enabled():
        logger.error(
            "PEOPLE_ENABLED is set but has no effect: it needs shared households and a "
            "consent text that covers people without an account (PEOPLE_CONSENT_VERSION=%s, "
            "HEALTH_CONSENT_VERSION=%s)",
            legal.PEOPLE_CONSENT_VERSION,
            legal.HEALTH_CONSENT_VERSION,
        )
    if settings.households_enabled and not legal.household_consent_ready():
        logger.error(
            "HOUSEHOLDS_ENABLED is set but the consent text does not cover households "
            "yet (HOUSEHOLD_CONSENT_VERSION=%s, HEALTH_CONSENT_VERSION=%s): the flag "
            "has no effect until it does",
            legal.HOUSEHOLD_CONSENT_VERSION,
            legal.HEALTH_CONSENT_VERSION,
        )


async def household_members(session: AsyncSession, kitchen: Kitchen) -> list[User]:
    """Everyone in this kitchen's household, the caller included, by id."""
    return list(
        (
            await session.execute(
                select(User)
                .where(col(User.household_id) == kitchen.household_id)
                .order_by(col(User.id))
            )
        ).scalars()
    )


async def household_people(session: AsyncSession, household_id: HouseholdId) -> list[HouseholdPerson]:
    """The people without an account this household has saved, in the order added."""
    return list(
        (
            await session.execute(
                select(HouseholdPerson)
                .where(col(HouseholdPerson.household_id) == household_id)
                .order_by(col(HouseholdPerson.id))
            )
        ).scalars()
    )


async def person_diets(
    session: AsyncSession, person_ids: Collection[int | None]
) -> dict[int, tuple[PersonDiet, User]]:
    """What is saved for these people, each with the account that saved it."""
    found = await session.execute(
        select(PersonDiet, User)
        .join(User, col(User.id) == col(PersonDiet.entered_by_user_id))
        .where(col(PersonDiet.person_id).in_(person_ids))
    )
    return {diet.person_id: (diet, enterer) for diet, enterer in found.all()}
