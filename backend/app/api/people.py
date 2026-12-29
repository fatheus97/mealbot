"""Saving the people a household cooks for who have no account
(docs/who-we-cook-for.md). They are read with the household (GET /api/household).

Adding somebody is behind PEOPLE_ENABLED, a 404 while it is off. Changing and
deleting them is not: whoever is saved still counts for every plan with the switch
turned off again, so a new allergy or a wrong month of birth must be correctable."""
import logging

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.legal import people_consent_ready
from app.core.rate_limit import limiter, user_id_key_func
from app.db import get_session
from app.models.db_models import User
from app.models.people_schemas import PersonBody, PersonDietBody, PersonRead
from app.services.fridge_service import lock_kitchen
from app.services.kitchen import Kitchen, people_enabled
from app.services.people import (
    add_person,
    change_person,
    forget_diet,
    load_person,
    person_read,
    save_diet,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/household/people", tags=["household"])


def _require(allowed: bool) -> None:
    if not allowed:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")


# /api/household/people
@router.post("", response_model=PersonRead, status_code=status.HTTP_201_CREATED)
@limiter.limit("30/minute", key_func=user_id_key_func)
async def create_person(
    request: Request,
    body: PersonBody,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> PersonRead:
    _require(people_enabled())
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    person = await add_person(session, kitchen, body)
    read = await person_read(session, kitchen, person)
    await session.commit()
    logger.info("person_added user_id=%s person_id=%s", kitchen.user_id, read.id)
    return read


# /api/household/people/{person_id}
@router.put("/{person_id}", response_model=PersonRead)
@limiter.limit("30/minute", key_func=user_id_key_func)
async def update_person(
    request: Request,
    person_id: int,
    body: PersonBody,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> PersonRead:
    _require(people_consent_ready())
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    person = await load_person(session, kitchen, person_id)
    change_person(person, body)
    session.add(person)
    read = await person_read(session, kitchen, person)
    await session.commit()
    return read


# /api/household/people/{person_id}/diet
@router.put("/{person_id}/diet", response_model=PersonRead)
@limiter.limit("30/minute", key_func=user_id_key_func)
async def save_person_diet(
    request: Request,
    person_id: int,
    body: PersonDietBody,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> PersonRead:
    _require(people_consent_ready())
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    person = await load_person(session, kitchen, person_id)
    await save_diet(session, kitchen, person, body)
    read = await person_read(session, kitchen, person)
    await session.commit()
    logger.info("person_diet_saved user_id=%s person_id=%s", kitchen.user_id, person_id)
    return read


@router.delete("/{person_id}/diet", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("30/minute", key_func=user_id_key_func)
async def delete_person_diet(
    request: Request,
    person_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> None:
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    await forget_diet(session, await load_person(session, kitchen, person_id))
    await session.commit()
    logger.info("person_diet_deleted user_id=%s person_id=%s", kitchen.user_id, person_id)


@router.delete("/{person_id}", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("30/minute", key_func=user_id_key_func)
async def delete_person(
    request: Request,
    person_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> None:
    """Any member may: there are no roles."""
    kitchen = Kitchen.of(current_user)
    await lock_kitchen(session, kitchen)
    await session.delete(await load_person(session, kitchen, person_id))
    await session.commit()
    logger.info("person_deleted user_id=%s person_id=%s", kitchen.user_id, person_id)
