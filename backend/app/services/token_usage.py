"""Best-effort persistence of per-call LLM token usage.

Pairs with app.llm.usage: the client captures each call's ``LlmCallUsage`` into a
request-scoped bucket; the route drains that bucket and calls
``record_llm_usage`` next to its ``record_generation`` call, so the usage rows
ride the same transaction. A request that fails has its usage recorded by the
capture itself, with ``record_failed_usage``.

Same contract as app.services.telemetry — never raises. ``surface`` is a
server-side constant and ``provider``/``model`` come from our LLM_MODELS config
(client.py passes ``entry.provider``/``entry.model``), so all three are
server-controlled. The ONLY provider-supplied values are the token counts, read
from the provider response — they are bounded in app.llm.usage._as_int so a
malformed count can't raise at flush and poison the caller's (on the plan paths,
unguarded) commit.
"""

import logging
from collections.abc import Iterable, Sequence
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.llm.usage import LlmCallUsage
from app.models.db_models import LlmUsage, User

logger = logging.getLogger(__name__)

# Surfaces that produce billable LLM calls. Mirrors telemetry.GENERATION_SURFACES;
# kept as its own set so a usage-only surface (should one appear) needn't be a
# generation surface. Checked so a typo'd surface is logged-and-skipped.
USAGE_SURFACES = frozenset(
    # food_lookup is the nightly job's own (learned_foods.py): no user, no household.
    {"meal_plan", "single_recipe", "receipt_scan", "regenerate", "add_meal", "missing_ingredient", "food_lookup"}
)


def record_llm_usage(
    session: AsyncSession,
    *,
    user_id: int | None,
    surface: str,
    usages: Iterable[LlmCallUsage],
    meal_plan_id: int | None = None,
) -> None:
    """Stage one LlmUsage row per captured call on ``session`` (committed by the
    caller). No-op for an empty ``usages``. Never raises.

    Rides the caller's transaction: if the request raises before it commits,
    these rows are gone and ``record_failed_usage`` writes them again.
    """
    try:
        if surface not in USAGE_SURFACES:
            raise ValueError(f"unknown usage surface {surface!r}")
        # Read by the INSERT itself, so no caller has to know it. The ORM takes an
        # expression for a column's value; the field's type cannot say so.
        household = cast(
            int, select(col(User.household_id)).where(col(User.id) == user_id).scalar_subquery()
        )
        for usage in usages:
            session.add(
                LlmUsage(
                    user_id=user_id,
                    household_id=household,
                    surface=surface,
                    provider=usage.provider,
                    model=usage.model,
                    prompt_tokens=usage.prompt_tokens,
                    completion_tokens=usage.completion_tokens,
                    total_tokens=usage.total_tokens,
                    meal_plan_id=meal_plan_id,
                )
            )
    except Exception:
        logger.exception("Failed to record LLM usage (surface=%s)", surface)


async def record_failed_usage(
    session: AsyncSession, *, user_id: int, surface: str, usages: Sequence[LlmCallUsage],
) -> None:
    """Record the calls of a request that raised. Throws away what the request
    had not committed, as closing its session would. Never raises: the request's
    own error is the one the user must get."""
    if not usages:
        return
    try:
        await session.rollback()
        record_llm_usage(session, user_id=user_id, surface=surface, usages=usages)
        await session.commit()
    except Exception:
        logger.exception("Failed to record the LLM usage of a failed request (surface=%s)", surface)
