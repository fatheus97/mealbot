import os
from collections.abc import AsyncGenerator, Iterator
from datetime import UTC, datetime

import pytest
from fastapi import Request
from httpx import ASGITransport, AsyncClient
from sqlalchemy import URL, inspect, make_url, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlmodel import SQLModel

from app.api.deps import get_current_user
from app.core import legal
from app.core.config import settings
from app.core.email_normalize import normalize_email
from app.core.i18n import locale_for_language
from app.core.legal import HEALTH_CONSENT_VERSION
from app.core.rate_limit import limiter
from app.core.security import get_password_hash
from app.db import SESSION_UTC, get_session
from app.models.db_models import User
from app.services.fridge_service import _KITCHEN_LOCKED

_BASE_TEST_DATABASE_URL = make_url(
    os.environ.get(
        "TEST_DATABASE_URL",
        "postgresql+psycopg://testuser:testpassword@test-db:5432/mealbot_test",
    )
)

# Arbitrary stable bigint used to serialise CREATE DATABASE across xdist workers
# (see _ensure_database): every CREATE DATABASE clones template1, and concurrent
# clones error with "source database template1 is being accessed by other users".
_CREATE_DB_LOCK_KEY = 8_472_913

TEST_EMAIL = "test@example.com"
TEST_PASSWORD = "TestPassword123"

#: The longest test by far. It starts first, or the other workers wait for it at the end.
_LONGEST = "test_our_rules_still_make_the_same_of_the_recorded_answers"


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    items.sort(key=lambda item: item.name != _LONGEST)


def _worker_database_url(worker: str | None) -> URL:
    """Database URL for the given xdist ``PYTEST_XDIST_WORKER`` value.

    pytest-xdist runs each worker in its own process, so the session-scoped
    ``test_engine`` fixture runs once per worker. Pointed at one shared database
    the workers would race on the drop_all/create_all below and corrupt each
    other's schema mid-run, so each worker gets its own DB (mealbot_test_gw0,
    _gw1, …) keyed off its worker id. A falsy ``worker`` (not running under
    xdist) returns the base URL unchanged — byte-for-byte the previous
    single-database behaviour.
    """
    if not worker:
        return _BASE_TEST_DATABASE_URL
    return _BASE_TEST_DATABASE_URL.set(
        database=f"{_BASE_TEST_DATABASE_URL.database}_{worker}"
    )


async def _ensure_database(url: URL, *, fresh: bool = False) -> None:
    """Create the per-worker database if it does not exist yet. With ``fresh``,
    drop it first, so nothing from an earlier run survives.

    Connects to the always-present base test database as a maintenance DB and
    issues CREATE DATABASE, serialised cluster-wide with a Postgres advisory
    lock — every CREATE DATABASE clones template1, and concurrent clones from
    parallel workers error with "template1 is being accessed by other users".
    CREATE DATABASE cannot run inside a transaction block, hence AUTOCOMMIT.
    """
    admin_engine = create_async_engine(
        _BASE_TEST_DATABASE_URL, isolation_level="AUTOCOMMIT"
    )
    try:
        async with admin_engine.connect() as conn:
            await conn.execute(
                text("SELECT pg_advisory_lock(:k)"), {"k": _CREATE_DB_LOCK_KEY}
            )
            try:
                if fresh:
                    await conn.execute(
                        text(f'DROP DATABASE IF EXISTS "{url.database}" WITH (FORCE)')
                    )
                already_exists = await conn.scalar(
                    text("SELECT 1 FROM pg_database WHERE datname = :name"),
                    {"name": url.database},
                )
                if not already_exists:
                    # url.database is derived from PYTEST_XDIST_WORKER (gw0, gw1,
                    # …) plus fixed suffixes, never user input, so interpolating
                    # it as a quoted identifier is safe — and CREATE/DROP
                    # DATABASE can't be bound.
                    await conn.execute(text(f'CREATE DATABASE "{url.database}"'))
            finally:
                await conn.execute(
                    text("SELECT pg_advisory_unlock(:k)"), {"k": _CREATE_DB_LOCK_KEY}
                )
    finally:
        await admin_engine.dispose()


@pytest.fixture(scope="session")
async def test_engine() -> AsyncGenerator[AsyncEngine]:
    worker = os.environ.get("PYTEST_XDIST_WORKER")
    db_url = _worker_database_url(worker)
    if worker:
        await _ensure_database(db_url)

    engine = create_async_engine(db_url, echo=False, connect_args=SESSION_UTC)

    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        await conn.run_sync(SQLModel.metadata.drop_all)
        await conn.run_sync(SQLModel.metadata.create_all)
        # Household ids start far from user ids. In prod they coincide for
        # every account that existed at household_01 (id = user.id), so a test
        # schema where they also coincide would pass a swapped-id bug that
        # hands a user id to something expecting a household id. Load-bearing.
        await conn.execute(text("ALTER SEQUENCE household_id_seq RESTART WITH 1000001"))

    yield engine

    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.drop_all)

    await engine.dispose()


@pytest.fixture(autouse=True)
def _disable_rate_limiting() -> Iterator[None]:
    """Disable rate limiting for all tests to prevent cross-test interference."""
    limiter.enabled = False
    yield
    limiter.enabled = True


@pytest.fixture(autouse=True)
def _reset_parse_executor_latch() -> Iterator[None]:
    """The parse executor (app.core.executors) is a process-global singleton with
    a _shutting_down latch. Any test that runs the app lifespan (e.g. the
    embedding-model init test does `async with lifespan(app)`) trips the latch on
    lifespan shutdown, after which every later test that embeds/parses would hit
    the refuse-to-resurrect RuntimeError. Clear the latch after each test so the
    next lazy caller starts cleanly. The pool itself (pool is None ⇒ lazy-start)
    is self-healing, so we only reset the latch, not the whole pool."""
    yield
    from app.core import executors

    executors._shutting_down = False


@pytest.fixture(autouse=True)
def _reset_llm_demotions() -> Iterator[None]:
    """llm_client is a process-wide singleton, and a model that times out is
    demoted on it for minutes. Clear that after each test so one test's timeout
    can't reorder another test's chain."""
    yield
    from app.llm.client import llm_client

    llm_client._demoted_until.clear()


@pytest.fixture(autouse=True)
def _disable_csrf(monkeypatch: pytest.MonkeyPatch) -> None:
    """Disable CSRF middleware for the default test client.

    The bulk of the test suite uses the dependency-overridden `client`
    fixture and never carries auth cookies; requiring CSRF would force
    every mutation test to plumb the X-CSRF-Token header. Tests that
    specifically exercise CSRF re-enable it locally.
    """
    monkeypatch.setattr(settings, "csrf_enabled", False)


@pytest.fixture(autouse=True)
def _disable_cookie_secure(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests use httpx ASGITransport over plain http://test, so cookies set
    with Secure would be silently dropped by the client and break every
    cookie-driven test. Production keeps cookie_secure=True (the default)."""
    monkeypatch.setattr(settings, "cookie_secure", False)


@pytest.fixture(autouse=True)
def _billing_disabled_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    """Force the paygate OFF for every test by default, so the suite is
    deterministic regardless of the ambient BILLING_ENABLED (a developer's local
    .env may have it on for manual Stripe testing). Without this, every gated
    generation endpoint would 402 whenever billing happens to be enabled in the
    environment. Billing tests that exercise the paywall re-enable it locally via
    ``monkeypatch.setattr(settings, "billing_enabled", True)``."""
    monkeypatch.setattr(settings, "billing_enabled", False)


@pytest.fixture(autouse=True)
def _no_owner_phone_alerts(monkeypatch: pytest.MonkeyPatch) -> None:
    """Never ping the owner's phone from a test run, whatever a local .env holds:
    the suite fails LLM chains and user mail on purpose. test_owner_alert.py
    sets a fake token and mocks the HTTP."""
    monkeypatch.setattr(settings, "lifeos_notify_token", None)


@pytest.fixture(autouse=True)
def _fast_bcrypt_rounds(monkeypatch: pytest.MonkeyPatch) -> None:
    """Hash test passwords at bcrypt's minimum work factor.

    The ``test_user``/``client`` fixtures plus the auth-flow tests hash a
    throwaway password for essentially every test in the suite; at the
    production cost factor (12, ~250 ms/hash) bcrypt alone dominates CI
    wall-clock for zero security value. Dropping to bcrypt's 4 floor makes each
    hash ~2 ms. Verifying still works — ``bcrypt.checkpw`` reads the cost from
    the stored hash, so a cost-4 hash round-trips fine, as does a cost-12
    ``DUMMY_PASSWORD_HASH`` (computed once at import). Prod is untouched:
    Settings defaults to 12 and only this test process mutates the value.
    """
    monkeypatch.setattr(settings, "bcrypt_rounds", 4)


@pytest.fixture
def people_on(monkeypatch: pytest.MonkeyPatch) -> None:
    """People without an account can be saved (docs/who-we-cook-for.md)."""
    monkeypatch.setattr(settings, "households_enabled", True)
    monkeypatch.setattr(settings, "people_enabled", True)
    monkeypatch.setattr(legal, "HOUSEHOLD_CONSENT_VERSION", legal.HEALTH_CONSENT_VERSION)
    monkeypatch.setattr(legal, "PEOPLE_CONSENT_VERSION", legal.HEALTH_CONSENT_VERSION)


@pytest.fixture
async def db_session(test_engine: AsyncEngine) -> AsyncGenerator[AsyncSession]:
    """
    Each test gets a session inside a top-level transaction that is always
    rolled back. The session works in SAVEPOINTs of it, so commit() and
    rollback() in endpoint code do what they do in production: what was
    committed outlives a later rollback.
    """
    async with test_engine.connect() as conn:
        # Start a real transaction that we will roll back at the end
        await conn.begin()

        # Create a session bound to this connection
        session = AsyncSession(bind=conn, expire_on_commit=False, join_transaction_mode="create_savepoint")

        yield session

        await session.close()
        await conn.rollback()


@pytest.fixture
async def test_user(db_session: AsyncSession) -> User:
    user = User(
        email=TEST_EMAIL,
        normalized_email=normalize_email(TEST_EMAIL),
        hashed_password=get_password_hash(TEST_PASSWORD),
        # Verified by default: this fixture stands in for an ordinary existing
        # account, which in production is exactly what the email_verify_01
        # migration backfills. Leaving it NULL would make every generation
        # test 403 on require_verified_email — the same lockout the backfill
        # exists to prevent, just in miniature. Tests that care about the
        # UNVERIFIED state set email_verified_at=None explicitly.
        email_verified_at=datetime.now(UTC),
        # Consented to diet/allergy processing by default, for the same reason:
        # plenty of generation tests send allergens or diets, and without this
        # every one of them would 403 on require_health_consent. Tests about
        # the consent itself (test_health_consent.py) clear both fields.
        health_consent_at=datetime.now(UTC),
        health_consent_version=HEALTH_CONSENT_VERSION,
    )
    db_session.add(user)
    await db_session.commit()
    return user


@pytest.fixture
async def auth_headers(test_user: User) -> dict[str, str]:
    """Decorative fixture, kept for test ergonomics.

    The `client` fixture below overrides get_current_user with a function
    that just returns test_user, so auth is not actually validated. We
    return an empty dict — tests that historically passed `headers=auth_headers`
    keep compiling and the override does the real work.
    """
    assert test_user.id is not None
    return {}


@pytest.fixture
async def client(
    db_session: AsyncSession, test_user: User
) -> AsyncGenerator[AsyncClient]:
    from app.main import app

    async def override_get_session() -> AsyncGenerator[AsyncSession]:
        # Prod gives every request a fresh session; this harness shares one, so
        # drop an earlier request's lock record or it would hide a missing lock.
        db_session.info.pop(_KITCHEN_LOCKED, None)
        yield db_session

    async def override_get_current_user(request: Request) -> User:
        # Prod loads the user for every request; this one is shared, and a
        # rollback in an earlier request has expired it.
        if inspect(test_user).expired_attributes:
            await db_session.refresh(test_user)
        # As the real one does: the language of a request that names none.
        request.state.locale = locale_for_language(test_user.language)
        return test_user

    app.dependency_overrides[get_session] = override_get_session
    app.dependency_overrides[get_current_user] = override_get_current_user

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()


@pytest.fixture
async def unauthed_client(
    db_session: AsyncSession,
) -> AsyncGenerator[AsyncClient]:
    from app.main import app

    async def override_get_session() -> AsyncGenerator[AsyncSession]:
        # Prod gives every request a fresh session; this harness shares one, so
        # drop an earlier request's lock record or it would hide a missing lock.
        db_session.info.pop(_KITCHEN_LOCKED, None)
        yield db_session

    app.dependency_overrides[get_session] = override_get_session

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()
