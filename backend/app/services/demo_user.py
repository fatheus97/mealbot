"""Ephemeral demo users.

Each /api/demo/session call creates a fresh isolated User so demo visitors
can cook, rate, and finish plans without colliding with each other. Expired
users (and their data) are swept on the next session creation and every
half hour (app.scripts.demouser_cleanup).
"""
import asyncio
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, delete, select

from app.core.email_normalize import normalize_email
from app.core.security import get_password_hash
from app.llm.demo_cs import CS
from app.models.db_models import MealPlan, StockItem, User
from app.models.plan_models import MealPlanRequest, MealPlanResponse
from app.services.fridge_service import lock_kitchen
from app.services.kitchen import Kitchen
from app.services.plan_service import confirm_plan_fridge, generate_plan_days

# (name, grams, expiry_offset_days, need_to_use)
_FRIDGE_SEED: list[tuple[str, float, int | None, bool]] = [
    ("Chicken breast", 500, 3, False),
    ("Eggs", 360, 14, False),
    ("Pasta", 400, None, False),
    ("Rice", 800, None, False),
    ("Olive oil", 200, None, False),
    ("Cherry tomatoes", 450, 4, True),
    ("Baby spinach", 200, 2, True),
    ("Onions", 360, 21, False),
    ("Garlic", 50, 30, False),
    ("Cheddar cheese", 250, 10, False),
    ("Greek yogurt", 500, 5, False),
    ("Lemons", 200, 12, False),
]


#: How many days the ready plan covers: as many as there are different mock days.
_PLAN_DAYS = 3


async def _seed_plan(session: AsyncSession, user: User) -> None:
    """A confirmed plan from today on, so the demo opens on today's meals
    instead of "you have no plan yet". The mock recipes, no AI call.

    ponytail: "today" is the server's (UTC). A visitor west of it in their
    evening sees the plan start tomorrow; take their date if that ever matters."""
    assert user.id is not None and user.household_id is not None
    request = MealPlanRequest(
        country=user.country, language=user.language or "English", include_spices=user.include_spices,
    )
    days, shopping_list, _ = await generate_plan_days(session, user, request, _PLAN_DAYS)
    response = MealPlanResponse(plan_id=None, days=days, shopping_list=shopping_list)
    plan = MealPlan(
        household_id=user.household_id,
        created_by_user_id=user.id,
        days=_PLAN_DAYS,
        start_date=date.today(),
        meals_per_day=request.meals_per_day,
        people_count=request.people_count,
        request_json=request.model_dump_json(),
        response_json=response.model_dump_json(),
    )
    session.add(plan)
    await session.flush()  # the entries need plan.id
    kitchen = Kitchen.of(user)
    await lock_kitchen(session, kitchen)
    await confirm_plan_fridge(session, kitchen.household_id, plan, response)


async def create_ephemeral_demo_user(session: AsyncSession, language: str = "English") -> User:
    """Create a fresh demo user with seeded fridge and plan. Caller must commit.

    ``language`` is the language the visitor reads the site in: the recipes, the
    fridge and the country follow it, as they would for an account."""
    czech = language == "Czech"
    suffix = uuid4().hex[:8]
    # Offload bcrypt off the event loop — /api/demo/session is the hottest
    # unauthenticated path on the demo deployment.
    hashed_password = await asyncio.to_thread(get_password_hash, uuid4().hex)
    user = User(
        email=f"demo+{suffix}@trymealbot.com",
        normalized_email=normalize_email(f"demo+{suffix}@trymealbot.com"),
        # Random password — the demo user is only ever reachable via JWT issued
        # by /api/demo/session, never via /api/users/login.
        hashed_password=hashed_password,
        is_demo=True,
        onboarding_completed=True,
        # Must be a value `normalize_country` accepts — i.e. a name from
        # SUPPORTED_COUNTRIES, not an ISO code. PreferencesForm validates the
        # field against the same canonical list (`GET /api/countries`) and
        # DISABLES "Save preferences" while it doesn't match, so seeding "US"
        # here left every demo session unable to change ANY preference.
        country="Czech Republic" if czech else "United States",
        language=language,
        measurement_system="metric",
        variability="traditional",
        include_spices=True,
        track_snacks=False,
    )
    session.add(user)
    await session.flush()  # populate user.id and, from the trigger, household_id
    assert user.household_id is not None

    today = date.today()
    for name, grams, offset, need_to_use in _FRIDGE_SEED:
        expiry = today + timedelta(days=offset) if offset is not None else None
        session.add(StockItem(
            household_id=user.household_id,
            name=CS[name.lower()].capitalize() if czech else name,
            quantity_grams=grams,
            expiration_date=expiry,
            need_to_use=need_to_use,
        ))
    await session.flush()
    await _seed_plan(session, user)
    return user


async def cleanup_expired_demo_users(session: AsyncSession, ttl_minutes: int) -> int:
    """Delete demo users older than ttl_minutes plus all their owned data.

    One statement: every FK into ``user.id`` declares an ``ondelete`` (see the
    rule on ``User``), so the database removes the owned rows. This used to be an
    app-level purge list, and a table missing from it was an IntegrityError here —
    which, because the sweep is the first thing ``POST /api/auth/demo`` does,
    wedged demo session creation for every subsequent visitor (#337). A list the
    DB enforces can't be forgotten. Caller must commit.
    """
    cutoff = datetime.now(UTC) - timedelta(minutes=ttl_minutes)
    result = await session.execute(
        select(User.id).where(User.is_demo == True, User.created_at < cutoff)  # noqa: E712
    )
    expired_ids = [row for row in result.scalars().all()]
    if not expired_ids:
        return 0

    # Core delete, not ORM session.delete: the ORM would try to null-update the
    # NOT NULL child FKs instead of letting the DB cascade fire.
    await session.execute(
        delete(User).where(col(User.id).in_(expired_ids))
    )
    return len(expired_ids)
