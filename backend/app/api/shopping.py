from datetime import date

from fastapi import APIRouter, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.rate_limit import limiter, user_id_key_func
from app.db import get_session
from app.models.db_models import User
from app.models.plan_models import SharedShoppingList, SharedTickRequest
from app.services.fridge_service import lock_kitchen
from app.services.kitchen import Kitchen
from app.services.shopping import (
    apply_lines,
    live_ticks,
    save_ticks,
    shared_response,
    shared_shopping_list,
    stored_ticks,
)

router = APIRouter(prefix="/shopping", tags=["shopping"])


# GET /api/shopping
@router.get("", response_model=SharedShoppingList)
async def get_shopping_list(
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> SharedShoppingList:
    """The household's one shopping list and its ticks (app.services.shopping).
    Every member gets the same list: it is built from confirmed plans, the
    fridge and the staples, which they all share."""
    kitchen = Kitchen.of(current_user)
    # ponytail: no lock on a read, so a confirm landing between its queries can
    # skew one answer; the next read (focus, or the confirm's refetch) is right.
    shared = await shared_shopping_list(session, kitchen.household_id, date.today())
    ticks = await stored_ticks(session, kitchen.household_id)
    return shared_response(shared, live_ticks(shared, ticks))


# PUT /api/shopping/ticks
@router.put("/ticks", response_model=SharedShoppingList)
@limiter.limit("120/minute", key_func=user_id_key_func)
async def tick_shopping_list(
    request: Request,
    body: SharedTickRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> SharedShoppingList:
    """Tick or untick lines, the state wanted for each, so a retry or two people
    ticking one line cannot flip it. Writes back only the ticks that still
    cover their line, so the stored ones never outgrow the list. The limit
    leaves room for a whole list ticked off in an aisle, one line at a time."""
    kitchen = Kitchen.of(current_user)
    # Before any read: two people ticking at once would each write back the
    # ticks they read, and one tick would vanish (see lock_kitchen).
    await lock_kitchen(session, kitchen)
    shared = await shared_shopping_list(session, kitchen.household_id, date.today())
    ticks = apply_lines(
        shared,
        live_ticks(shared, await stored_ticks(session, kitchen.household_id)),
        body.lines,
    )
    await save_ticks(session, kitchen.household_id, ticks)
    await session.commit()
    return shared_response(shared, live_ticks(shared, ticks))
