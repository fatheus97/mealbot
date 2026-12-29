from datetime import date

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.food_key import food_key
from app.core.rate_limit import limiter, user_id_key_func
from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.db import get_session
from app.models.db_models import User
from app.models.plan_models import SharedShoppingList, SharedTickRequest, SharedTickResult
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

# The user's day, sent by the app: "from today on" is theirs, and the server's
# clock is UTC (just after midnight in Prague it still says yesterday). Without
# ?today= the X-User-Date header every app request carries stands in.
_TODAY = Query(default=None, description="The user's local date, YYYY-MM-DD.")


# GET /api/shopping
@router.get("", response_model=SharedShoppingList)
async def get_shopping_list(
    today: date | None = _TODAY,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> SharedShoppingList:
    """The household's one shopping list and its ticks (app.services.shopping).
    Every member gets the same list: it is built from confirmed plans, the
    fridge and the staples, which they all share."""
    kitchen = Kitchen.of(current_user)
    # ponytail: no lock on a read, so a confirm landing between its queries can
    # skew one answer; the next read (focus, or the confirm's refetch) is right.
    shared = await shared_shopping_list(session, kitchen.household_id, users_today(today or user_date_var.get()))
    ticks = await stored_ticks(session, kitchen.household_id)
    return await shared_response(session, current_user, shared, live_ticks(shared, ticks))


# PUT /api/shopping/ticks
@router.put("/ticks", response_model=SharedTickResult)
@limiter.limit("120/minute", key_func=user_id_key_func)
async def tick_shopping_list(
    request: Request,
    body: SharedTickRequest,
    today: date | None = _TODAY,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> SharedTickResult:
    """Tick or untick lines, the state wanted for each, so a retry or two people
    ticking one line cannot flip it. Writes back only the ticks that still
    cover their line, so the stored ones never outgrow the list. The limit
    leaves room for a whole list ticked off in an aisle, one line at a time."""
    kitchen = Kitchen.of(current_user)
    # Before any read: two people ticking at once would each write back the
    # ticks they read, and one tick would vanish (see lock_kitchen).
    await lock_kitchen(session, kitchen)
    shared = await shared_shopping_list(session, kitchen.household_id, users_today(today or user_date_var.get()))
    before = live_ticks(shared, await stored_ticks(session, kitchen.household_id))
    ticks = live_ticks(shared, apply_lines(shared, before, body.lines))
    await save_ticks(session, kitchen.household_id, shared, ticks)
    response = await shared_response(session, current_user, shared, ticks)
    await session.commit()
    return SharedTickResult(
        items=response.items,
        ticked=response.ticked,
        traces=response.traces,
        changed=[
            i.name
            for i in shared.items
            if (food_key(i.name) in before) != (food_key(i.name) in ticks)
        ],
    )
