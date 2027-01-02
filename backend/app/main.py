import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from slowapi.middleware import SlowAPIMiddleware

from app.api.access_request import router as access_request_router
from app.api.admin import router as admin_router
from app.api.admin_costs import router as admin_costs_router
from app.api.apple import router as apple_router
from app.api.auth import router as auth_router
from app.api.billing import router as billing_router
from app.api.cookbook import router as cookbook_router
from app.api.crash_report import router as crash_report_router
from app.api.feature_use import router as feature_use_router
from app.api.feed import router as feed_router
from app.api.feedback import router as feedback_router
from app.api.fridge import VERSION_HEADER as FRIDGE_VERSION_HEADER
from app.api.fridge import router as fridge_router
from app.api.google_play import router as google_play_router
from app.api.history import router as history_router
from app.api.household import router as household_router
from app.api.page_steps import router as page_steps_router
from app.api.pantry import VERSION_HEADER as STAPLES_VERSION_HEADER
from app.api.pantry import router as pantry_router
from app.api.people import router as people_router
from app.api.plan import router as plan_router
from app.api.recipe import router as recipe_router
from app.api.shopping import router as shopping_router
from app.api.usage import router as usage_router
from app.api.user import router as user_router
from app.core.config import settings
from app.core.country_whitelist import COUNTRY_CODES
from app.core.csrf import csrf_middleware
from app.core.errors import register_error_handlers
from app.core.executors import shutdown_parse_executor, start_parse_executor
from app.core.log_config import configure_logging
from app.core.rate_limit import limiter
from app.core.request_context import (
    USER_DATE_HEADER,
    RequestContextMiddleware,
    unhandled_error_response,
)
from app.core.security_headers import security_headers_middleware
from app.llm.client import check_model_chain_keys
from app.llm.experiment import check_experiment_arms
from app.services.kitchen import check_households_flag, households_enabled, people_enabled
from app.services.llm_cost import check_chain_rates
from app.services.recipe_retriever import get_embedding_model

# JSON lines on stdout, each tagged with its request id (app.core.log_config).
configure_logging()

# Grab a logger specific to this file
logger = logging.getLogger(__name__)

@asynccontextmanager
async def lifespan(fastAPI: FastAPI) -> AsyncIterator[None]:
    # Initialize the sentence-transformer embedding model eagerly. The model
    # weights are baked into the image at build time (see Dockerfile), so this
    # is a pure in-process load. Doing it here — rather than on first request —
    # closes a race where two concurrent cold-path requests would each allocate
    # their own TextEmbedding instance and leak memory.
    # Offload to a thread: model load deserializes ~90MB of weights and would
    # otherwise block the event loop, starving the /health probe during startup.
    # Surface LLM-chain misconfiguration (keyless primary / dead fallback /
    # single-provider chain) in the boot logs rather than mid-incident. Cheap,
    # log-only, never raises.
    check_model_chain_keys()
    check_experiment_arms()
    check_chain_rates()
    check_households_flag()
    logger.info("Initializing embedding model")
    await asyncio.to_thread(get_embedding_model)
    logger.info("Embedding model ready")
    # Bounded pool that isolates untrusted-input parsing (PDF/embedding) from the
    # default executor used by bcrypt auth offload. See app.core.executors.
    start_parse_executor()
    yield
    # Offload the blocking pool teardown (joins parse threads, shutdown(wait=True))
    # to a thread so it can't stall the event loop — and thus the graceful drain
    # of other in-flight requests — while an already-running parse finishes.
    await asyncio.to_thread(shutdown_parse_executor)

app = FastAPI(title="Meal Planner LLM API", lifespan=lifespan)
app.state.limiter = limiter
app.add_middleware(SlowAPIMiddleware)

app.middleware("http")(security_headers_middleware)
app.middleware("http")(csrf_middleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.allowed_origins.split(",")],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Content-Type",
        "X-CSRF-Token",
        FRIDGE_VERSION_HEADER,
        STAPLES_VERSION_HEADER,
        USER_DATE_HEADER,
    ],
    # The version tokens ride on fridge/staples responses; a bundle served from
    # another origin (VITE_API_BASE) can only read a header listed here.
    expose_headers=[FRIDGE_VERSION_HEADER, STAPLES_VERSION_HEADER],
)
# Added last, so it is the outermost layer: CORS, CSRF and rate-limit
# responses get a request id and a log line too.
app.add_middleware(RequestContextMiddleware)
app.add_exception_handler(Exception, unhandled_error_response)


class HealthResponse(BaseModel):
    status: str


class PublicConfig(BaseModel):
    registration_enabled: bool
    # Whether the annual plan is offered at checkout (its Stripe Price is configured).
    # The paywall shows the monthly/annual toggle only when true. Non-secret UI-gating
    # flag, same category as the one above.
    annual_billing_available: bool
    # Whether shared households are on (HOUSEHOLDS_ENABLED, once the consent text
    # covers them). The household routes answer 404 while it is false.
    households_enabled: bool
    # Whether people without an account can be saved in a household.
    people_enabled: bool


class WhitelistEntry(BaseModel):
    # ISO code, for the frontend to name the entry in the UI language.
    code: str
    # Canonical English name: the value PATCH accepts and stores.
    name: str


class WhitelistResponse(BaseModel):
    # Was `countries`, a list of names. Renamed rather than
    # reshaped in place: a tab still running the old bundle reads the old key as
    # strings, and a missing key sends it down its "list failed to load" path
    # (server-side validation) instead of rejecting every value.
    entries: list[WhitelistEntry]


# Sorted by name once at import, so responses are deterministic. The frontend
# re-sorts by the localized name anyway.
_COUNTRY_ENTRIES = WhitelistResponse(
    entries=[WhitelistEntry(code=c, name=n) for n, c in sorted(COUNTRY_CODES.items())]
)


@app.api_route("/health", methods=["GET", "HEAD"], response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(status="ok")


@app.get("/api/config", response_model=PublicConfig)
@limiter.limit("60/minute")
async def public_config(request: Request) -> PublicConfig:
    """Non-secret runtime flags the frontend reads on load to gate UI.

    Used to hide features that the backend will reject: the Register form
    hides when `registration_enabled=False` (closed alpha). These flags are also
    enforced server-side; the UI gating is only to avoid advertising
    features that would 403.

    Rate-limited (per IP) like the other public endpoints. The data is
    constant so a legitimate caller fetches once on page load; a tight
    poll loop is abuse, not use.
    """
    return PublicConfig(
        registration_enabled=settings.registration_enabled,
        annual_billing_available=bool(settings.stripe_price_id_annual),
        households_enabled=households_enabled(),
        people_enabled=people_enabled(),
    )


@app.get("/api/countries", response_model=WhitelistResponse)
async def list_countries() -> WhitelistResponse:
    """Canonical country list the frontend picker fetches on mount. Single
    source of truth — keeps the picker in sync with the backend whitelist so
    a value the user sees is always a value PATCH will accept."""
    return _COUNTRY_ENTRIES


# Must run before the routers are exercised, not before they are registered —
# but registering it here keeps the two lines that define "how errors leave this
# app" next to each other.
register_error_handlers(app)

#routers
app.include_router(plan_router, prefix="/api")
app.include_router(fridge_router, prefix="/api")
app.include_router(pantry_router, prefix="/api")
app.include_router(shopping_router, prefix="/api")
app.include_router(household_router, prefix="/api")
app.include_router(people_router, prefix="/api")
app.include_router(history_router, prefix="/api")
app.include_router(user_router, prefix="/api")
app.include_router(auth_router, prefix="/api")
app.include_router(recipe_router, prefix="/api")
app.include_router(cookbook_router, prefix="/api")
app.include_router(usage_router, prefix="/api")
app.include_router(admin_router, prefix="/api")
app.include_router(admin_costs_router, prefix="/api")
app.include_router(billing_router, prefix="/api")
app.include_router(apple_router, prefix="/api")
app.include_router(google_play_router, prefix="/api")
app.include_router(feedback_router, prefix="/api")
app.include_router(access_request_router, prefix="/api")
app.include_router(feed_router, prefix="/api")
app.include_router(page_steps_router, prefix="/api")
app.include_router(feature_use_router, prefix="/api")
app.include_router(crash_report_router, prefix="/api")

# pro lokální vývoj:
# uvicorn app.main:app --reload
