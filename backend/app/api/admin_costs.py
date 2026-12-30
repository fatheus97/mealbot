"""The admin's Usage, Costs and "How it works" tabs: what the AI is used for, what
everything costs, what comes in, how far it is to profit, and every workflow of the
app with its numbers (owner, 2026-12-30)."""

from datetime import UTC, date, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import resolve_range
from app.api.deps import require_admin
from app.db import get_session
from app.models.cost_schemas import (
    CostItemWrite,
    CostStatsResponse,
    Granularity,
    MoneyGoalWrite,
    ProviderBillWrite,
    UsageStatsResponse,
)
from app.models.db_models import CostItem, MoneyGoal, ProviderBill, User
from app.models.workflow_schemas import WorkflowsResponse
from app.services.admin_audit import record_admin_action
from app.services.costs import cost_stats, month_of
from app.services.usage_stats import usage_stats
from app.services.workflow_numbers import workflows

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_admin)])


@router.get("/stats/usage", response_model=UsageStatsResponse)
async def stats_usage(
    from_date: date | None = Query(None, alias="from"),
    to_date: date | None = Query(None, alias="to"),
    granularity: Granularity = "day",
    session: AsyncSession = Depends(get_session),
) -> UsageStatsResponse:
    """The AI the app used in a window, in tokens and crowns, cut by day, feature,
    model, who it was for and person."""
    from_d, to_d = resolve_range(from_date, to_date)
    return await usage_stats(session, from_d, to_d, granularity)


@router.get("/stats/costs", response_model=CostStatsResponse)
async def stats_costs(session: AsyncSession = Depends(get_session)) -> CostStatsResponse:
    """Income statement by month, what we pay for, the AI bills and the break-even."""
    return await cost_stats(session, datetime.now(UTC))


@router.get("/stats/workflows", response_model=WorkflowsResponse)
async def stats_workflows(
    days: int = Query(30, ge=1, le=3650), session: AsyncSession = Depends(get_session),
) -> WorkflowsResponse:
    """How the whole app works, step by step, with what each did in the last ``days``."""
    return await workflows(session, datetime.now(UTC).date() - timedelta(days=days - 1))


async def _item(session: AsyncSession, item_id: int) -> CostItem:
    item = await session.get(CostItem, item_id)
    if item is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That cost is not there any more.")
    return item


def _said(item: CostItem) -> dict[str, str]:
    return {"name": item.name, "czk": str(item.czk), "every": item.every}


@router.post("/costs/items", status_code=status.HTTP_204_NO_CONTENT)
async def add_cost(
    body: CostItemWrite, actor: User = Depends(require_admin), session: AsyncSession = Depends(get_session),
) -> Response:
    item = CostItem(**body.model_dump())
    session.add(item)
    record_admin_action(session, actor=actor, action="cost.add", detail=_said(item))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/costs/items/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
async def change_cost(
    item_id: int, body: CostItemWrite,
    actor: User = Depends(require_admin), session: AsyncSession = Depends(get_session),
) -> Response:
    item = await _item(session, item_id)
    item.sqlmodel_update(body.model_dump())
    record_admin_action(session, actor=actor, action="cost.change", detail=_said(item))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/costs/items/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_cost(
    item_id: int, actor: User = Depends(require_admin), session: AsyncSession = Depends(get_session),
) -> Response:
    item = await _item(session, item_id)
    record_admin_action(session, actor=actor, action="cost.delete", detail=_said(item))
    await session.delete(item)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/costs/bill", status_code=status.HTTP_204_NO_CONTENT)
async def set_bill(
    body: ProviderBillWrite, actor: User = Depends(require_admin), session: AsyncSession = Depends(get_session),
) -> Response:
    """What an AI provider says a month cost so far. A later figure replaces it."""
    month = month_of(body.month)
    if month > datetime.now(UTC).date():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That month has not started yet.")
    await session.merge(ProviderBill(
        month=month, provider=body.provider.value, czk=body.czk, read_on=datetime.now(UTC).date(),
    ))
    record_admin_action(
        session, actor=actor, action="cost.bill",
        detail={"month": f"{month:%Y-%m}", "provider": body.provider.value, "czk": str(body.czk)},
    )
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/costs/goal", status_code=status.HTTP_204_NO_CONTENT)
async def set_goal(
    body: MoneyGoalWrite, actor: User = Depends(require_admin), session: AsyncSession = Depends(get_session),
) -> Response:
    """The month to be in profit by, or none."""
    goal = await session.get(MoneyGoal, 1)
    month = month_of(body.in_profit_by) if body.in_profit_by else None
    if month is None:
        if goal is not None:
            await session.delete(goal)
    else:
        await session.merge(MoneyGoal(id=1, in_profit_by=month))
    record_admin_action(session, actor=actor, action="cost.goal", detail={"in_profit_by": str(month)} if month else None)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
