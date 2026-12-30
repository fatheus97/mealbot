"""What a phone's health store can still be given: every meal the household marked as
cooked, with one serving's figures (owner, 2026-12-30: "import all past cooked meals").

The figures are worked out now, by the code that shows them in the app, and nothing is
stored. A meal with incomplete ones is only counted: in Health an "at least" would
stand as an exact number.
"""

import asyncio
import logging
from collections.abc import Sequence
from datetime import timedelta

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.nutrition_reference import NutritionReference
from app.models.db_models import MealEntry, MealPlan
from app.models.plan_models import (
    CookedFigures,
    CookedMealFigures,
    MealPlanRequest,
    MealPlanResponse,
)
from app.services.health_consent import merged_request_json, plan_health_rows
from app.services.kitchen import HouseholdId
from app.services.learned_foods import learned_table
from app.services.nutrition import Learned, plan_nutrition

logger = logging.getLogger(__name__)


async def cooked_figures(session: AsyncSession, household_id: HouseholdId, ref: NutritionReference) -> CookedFigures:
    rows = (await session.execute(
        select(MealEntry, MealPlan)
        .join(MealPlan, col(MealPlan.id) == col(MealEntry.meal_plan_id))
        .where(col(MealEntry.household_id) == household_id, col(MealEntry.cooked_at).is_not(None))
        .order_by(col(MealEntry.cooked_at), col(MealEntry.id))
    )).tuples().all()
    plans = {plan.id: plan for _, plan in rows if plan.id is not None and plan.kind == "planned"}
    health = await plan_health_rows(session, list(plans))
    requests = {plan_id: merged_request_json(plan, health.get(plan_id, [])) for plan_id, plan in plans.items()}
    return await asyncio.to_thread(_figures, rows, requests, ref, await learned_table(session))


def _figures(
    rows: Sequence[tuple[MealEntry, MealPlan]], requests: dict[int, str], ref: NutritionReference, learned: Learned,
) -> CookedFigures:
    # ponytail: every plan with a cooked meal is worked out anew at each ask, about 4 ms
    # a plan. It is asked for by one tap in Settings; keep the figures if that changes.
    known = {}
    for plan in {plan.id: plan for _, plan in rows}.values():
        if plan.id is None or plan.id not in requests:
            continue  # Cook Now keeps no language, so it has no figures (GET /plan/{id}/nutrition)
        try:
            known[plan.id] = plan_nutrition(
                MealPlanRequest.model_validate_json(requests[plan.id]),
                MealPlanResponse.model_validate_json(plan.response_json).days,
                people_count=plan.people_count, ref=ref, learned=learned,
            ).days
        except ValidationError:
            logger.warning("Plan %d cannot be read for its cooked figures", plan.id, exc_info=True)
    meals = []
    for entry, plan in rows:
        days = known.get(entry.meal_plan_id, [])
        if not (0 < entry.day_index <= len(days) and 0 < entry.meal_index <= len(days[entry.day_index - 1].meals)):
            continue
        figure = days[entry.day_index - 1].meals[entry.meal_index - 1]
        if entry.id is None or entry.cooked_at is None or figure.per_serving is None or not figure.complete:
            continue
        meals.append(CookedMealFigures(
            meal_entry_id=entry.id, name=entry.name, meal_type=entry.meal_type, cooked_at=entry.cooked_at,
            day=None if plan.start_date is None else plan.start_date + timedelta(days=entry.day_index - 1),
            per_serving=figure.per_serving,
        ))
    return CookedFigures(meals=meals, incomplete=len(rows) - len(meals))
