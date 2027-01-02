from enum import Enum
from typing import Literal

from pydantic import BaseModel, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class LLMProvider(str, Enum):
    OPENAI = "openai"
    GEMINI = "gemini"
    DEEPSEEK = "deepseek"
    ANTHROPIC = "anthropic"


class ModelEntry(BaseModel):
    provider: LLMProvider
    model: str

    @property
    def label(self) -> str:
        """"provider/model", the LLM_MODELS spelling."""
        return f"{self.provider.value}/{self.model}"


# Values that mean "not configured". The .env.example ships literal placeholders
# (your_key_here); an operator who copies it without editing leaves a truthy-but-
# useless key. Treating these as unset turns a confusing runtime 401 ("Incorrect
# API key: your_..._here", raised only when the provider is actually hit) into an
# honest "provider has no key" — surfaced at startup by check_model_chain_keys()
# and as a clear 500 from LLMClient._get_client instead.
_PLACEHOLDER_API_KEYS = frozenset({"your_key_here", "changeme", "change_me"})


def normalize_optional_key(value: str | None) -> str | None:
    """Collapse blank / placeholder API keys to None; pass real keys through."""
    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    lowered = value.lower()
    if lowered in _PLACEHOLDER_API_KEYS or (
        lowered.startswith("your_") and lowered.endswith("_here")
    ):
        return None
    return value


class Settings(BaseSettings):
    # Ordered model fallback chain — "provider/model,provider/model,..."
    # First model is primary; subsequent models are tried on quota errors (429).
    #
    # ⚠️ EVERY entry receives the full generation prompt, including declared
    # allergens and diet types. frontend/privacy.html names Google and OpenAI as
    # the only recipients, so adding another provider here makes that published
    # policy false — see DISCLOSED_PROVIDERS in app/llm/client.py, which logs an
    # ERROR at startup if the chain and the policy disagree.
    # Typed as str | list so pydantic-settings passes the raw env string through
    # to our field_validator instead of attempting JSON decode.
    llm_models: str | list[ModelEntry] = [
        ModelEntry(provider=LLMProvider.GEMINI, model="gemini-2.5-flash"),
        ModelEntry(provider=LLMProvider.GEMINI, model="gemini-2.5-flash-lite"),
    ]

    # Model experiment, OFF when empty: "provider/model=percent,...". That
    # percent of meal-plan generations (create and regenerate) try the model
    # first, with the LLM_MODELS chain behind it as fallback; the rest run the
    # chain as usual (the control). An arm runs only if its model is in
    # EVAL_APPROVED and its provider in DISCLOSED_PROVIDERS (app/llm/experiment.py,
    # app/llm/client.py); any other arm is logged at startup and never rolled.
    # Kept a raw string, parsed by app/llm/experiment.py: a typo in an optional
    # experiment is logged and skipped there, never a reason to refuse boot.
    llm_experiment: str = ""

    # API keys (still per-provider)
    openai_api_key: str | None = None
    gemini_api_key: str | None = None
    deepseek_api_key: str | None = None
    anthropic_api_key: str | None = None

    @field_validator(
        "openai_api_key", "gemini_api_key", "deepseek_api_key", "anthropic_api_key", mode="after"
    )
    @classmethod
    def _blank_placeholder_keys(cls, v: str | None) -> str | None:
        return normalize_optional_key(v)

    # Bearer token for GET /api/feed/ads, the marketing repo's daily read of
    # requests per ad (app/api/feed.py). Unset: that route answers 404. So does
    # one shorter than 32 characters: the limiter is per IP, so the token's own
    # length is the real guard, and refusing to start would take prod down over
    # a marketing feed.
    ad_results_token: str | None = None

    @field_validator("ad_results_token", mode="after")
    @classmethod
    def _usable_feed_token(cls, v: str | None) -> str | None:
        v = normalize_optional_key(v)
        return v if v is not None and len(v) >= 32 else None

    # When True, LLMClient will return a deterministic fake JSON response
    llm_mock: bool = False

    use_rag: bool = False

    # Master switch for leftover planning ("cook a bigger dinner, eat it as
    # tomorrow's lunch"). ON — the feature is complete:
    #   schema + invariants (#227), shopping-list and fridge accounting (#228),
    #   server-side assignment + batch-cooking prompt (#229), regeneration
    #   group-freezing and the edit fan-out (#232), planner and calendar UI (#234).
    #
    # Kept as a setting rather than deleted so it stays a kill switch: if
    # leftovers misbehave in the wild, LEFTOVERS_ENABLED=false in the prod .env
    # stops NEW links being created without a deploy or a code change. Existing
    # plans keep their links and stay coherent — the flag gates creation only,
    # and regeneration's group-expansion runs regardless (see plan.py).
    #
    # This is the rollout gate, deliberately NOT the request field:
    # MealPlanRequest is bound straight from the public request body, so the
    # endpoint overwrites payload.leftover_policy from this setting the same way
    # it overwrites include_spices. That overwrite is unconditional in BOTH
    # directions — a client can neither opt in nor opt out.
    leftovers_enabled: bool = True

    # Kill switch for the week outline (app/services/week_outline.py): one short
    # call before the days of a plan that decides which dish and which wanted
    # food goes where. WEEK_OUTLINE_ENABLED=false makes plans as before it, each
    # day on its own.
    week_outline_enabled: bool = True
    # How many days of one plan may be written at the same time, once the
    # outline has dealt the week out to them. 1 = one after another, the kill
    # switch. Plans without an outline and USE_RAG always run one day after
    # another.
    plan_parallel_days: int = Field(default=4, ge=1, le=7)

    # Shared households (docs/household-design.md): saved dietary profiles so
    # far; eaters and joins come in later PRs. Off until the owner flips it,
    # and without effect until the consent text covers households (see
    # app.services.kitchen.households_enabled).
    households_enabled: bool = False
    # People without an account in a household (docs/who-we-cook-for.md). Off
    # until the consent text and the privacy policy name them, and without
    # effect before that (app.services.kitchen.people_enabled).
    people_enabled: bool = False

    # RAG thresholds
    rag_min_results: int = 3
    rag_max_distance: float = 0.4
    rag_user_boost: float = 0.7

    # RAG retrieval sizing, over the household's own cookbook only (decision 11
    # in docs/household-design.md: another account's recipes never reach this
    # household's prompt). rag_own_user_fetch is how many a small cookbook
    # offers, rag_max_context_meals caps the set that reaches the LLM prompt:
    # token cost is linear, quality gains plateau.
    rag_own_user_fetch: int = 5
    rag_max_context_meals: int = 8

    # A cookbook this large is searched deeper (rag_cookbook_only_fetch) and
    # without rag_user_boost: its taste model is well defined by then.
    rag_cookbook_threshold: int = 100
    rag_cookbook_only_fetch: int = 20

    run_llm_tests: bool = False


    registration_enabled: bool = False

    # --- Billing (Stripe subscriptions) ---
    # Master switch. While False, the generation endpoints are NOT gated and
    # nothing about billing is enforced — lets the code ship + deploy before the
    # Stripe account is live. Flip True (with live keys) to turn the paywall on.
    billing_enabled: bool = False
    stripe_secret_key: str | None = None
    stripe_webhook_secret: str | None = None
    # The recurring MONTHLY Price the Checkout subscribes the user to (the baseline
    # plan; billing_configured() requires it).
    stripe_price_id: str | None = None
    # The recurring ANNUAL Price ("€2.99/mo billed annually"). Optional: when unset,
    # the checkout offers monthly only and an annual request is rejected. Kept
    # separate from stripe_price_id so annual is additive and the monthly baseline
    # never depends on it.
    stripe_price_id_annual: str | None = None
    # Comma-separated HISTORICAL annual Price ids (retired via reprice). is_annual()
    # counts a user as annual if their subscription Price is the current annual id OR
    # any of these — so rotating the annual Price never misreads grandfathered annual
    # subscribers as monthly (which would wrongly grant them the monthly-only feedback
    # credit). Fixes the rotation blind spot flagged in #287's review; matters now that
    # 6b keys money off is_annual.
    stripe_price_ids_annual_legacy: str | None = None
    # Per-LOCALE Price overrides, so Checkout can show Czech product copy.
    #
    # Stripe renders the PRODUCT's name and description on the Checkout page and
    # stores exactly one of each per Product — there is no localized-name field,
    # and no way to override it per session (``price_data`` would mint an ad-hoc
    # Price and break the annual allow-list above). Czech copy therefore needs a
    # second Product, which needs its own Prices. That is what these are.
    #
    # OPTIONAL: unset means every locale uses the baseline Prices above, exactly
    # as before these existed — so the code ships inert and starts working when
    # the operator creates the Czech Product. Setup: docs/stripe-localized-checkout.md.
    #
    # ⚠️ A new annual id here MUST also be counted by ``annual_price_ids()``, or a
    # Czech annual subscriber reads as monthly and is wrongly granted the
    # monthly-only feedback credit. That is real money, so it is wired rather
    # than left to be remembered — see the test that asserts it.
    stripe_price_id_cs: str | None = None
    stripe_price_id_annual_cs: str | None = None
    # Absolute base URL of the SPA — Checkout/Portal redirect back here.
    frontend_base_url: str = "http://localhost:5173"

    @field_validator("frontend_base_url", mode="after")
    @classmethod
    def _strip_trailing_slash(cls, v: str) -> str:
        """Normalize away surrounding whitespace and a trailing slash so
        every `f"{base}/app?..."` link builder (invite/reset/checkout/portal)
        is correct regardless of how the operator's env var is set — a
        trailing slash would otherwise produce a double slash, and a stray
        trailing space (surviving whenever the value comes from a real OS
        env var / docker-compose `environment:` entry rather than an
        unquoted .env file, which python-dotenv already strips) would break
        every emitted link outright."""
        return v.strip().rstrip("/")

    # 10-day free trial before the first charge.
    trial_period_days: int = 10
    # The free trial starts without a card and ends by itself (owner, 2 January
    # 2027, for a month). False: Checkout starts it and takes a card. The public
    # pages and the terms promise it, so they change together with this.
    trial_without_card: bool = True
    # Without a card only a confirmed address stands between a script and one
    # trial after another, each worth usage_cap_trial_eur of AI. Past this many
    # in a day no more start, and the owner's phone says so.
    trials_without_card_per_day: int = 100

    # --- Billing (Apple In-App Purchase, docs/mobile-apps.md) ---
    # OFF until every value here is set (the annual product is optional): the two
    # Apple endpoints answer 404 (apple_service.configured()). An Apple
    # subscription already on an account keeps its access until it runs out.
    apple_bundle_id: str | None = None
    # The app's numeric "Apple ID" in App Store Connect, not a person's login.
    apple_app_id: int | None = None
    apple_product_id_monthly: str | None = None
    apple_product_id_annual: str | None = None
    # The key of the App Store Server API: Users and Access, Integrations,
    # In-App Purchase. The private key is the .p8 file, newlines written as \n.
    apple_issuer_id: str | None = None
    apple_key_id: str | None = None
    apple_private_key: str | None = None
    # The server's own App Store. No other value: Apple's library
    # checks no signature at all in its "Xcode" and "LocalTesting" environments.
    apple_environment: Literal["Production", "Sandbox"] = "Production"
    # Whether a production server takes sandbox purchases as well, which cost
    # nothing. App Review buys there, on whatever account it registers. So do our
    # TestFlight builds and the ones signed for our own phones, and nobody else:
    # an app from the App Store always buys for real.
    apple_accept_sandbox: bool = False

    @field_validator(
        "apple_bundle_id", "apple_app_id", "apple_product_id_monthly", "apple_product_id_annual",
        "apple_issuer_id", "apple_key_id", "apple_private_key",
        mode="before",
    )
    @classmethod
    def _blank_apple_values(cls, v: str | int | None) -> str | int | None:
        return normalize_optional_key(v) if isinstance(v, str) else v

    @field_validator("apple_accept_sandbox", mode="before")
    @classmethod
    def _blank_accept_sandbox(cls, v: str | bool) -> str | bool:
        return False if isinstance(v, str) and not v.strip() else v

    # --- Billing (Google Play, docs/mobile-apps.md) ---
    # OFF until every value here is set (the annual plan and the test account are
    # optional): the two Google endpoints answer 404. A subscription already on an
    # account keeps its access until it runs out.
    google_play_package_name: str | None = None
    # One subscription in the Play Console with a base plan for each period.
    google_play_product_id: str | None = None
    google_play_base_plan_monthly: str | None = None
    google_play_base_plan_annual: str | None = None
    # The service account's key file, as JSON on one line. A secret.
    google_play_service_account: str | None = None
    # What the Pub/Sub push subscription is set to: the audience of its token and
    # the service account that signs it. Without both checks anyone could post.
    google_play_push_audience: str | None = None
    google_play_push_email: str | None = None
    # The one account whose free test purchases give access, by id.
    google_play_test_user_id: int | None = None

    @field_validator(
        "google_play_package_name", "google_play_product_id", "google_play_base_plan_monthly",
        "google_play_base_plan_annual", "google_play_service_account",
        "google_play_push_audience", "google_play_push_email", "google_play_test_user_id",
        mode="before",
    )
    @classmethod
    def _blank_google_play_values(cls, v: str | int | None) -> str | int | None:
        return normalize_optional_key(v) if isinstance(v, str) else v

    # --- Trial-abuse guard (one free trial per physical card) ---
    # Gate A: an account that has had a trial (user.has_used_trial) gets a Checkout
    # with NO trial, where Stripe shows the price before they pay. Gate B: a card
    # that already had a trial on another account gets its new trial cancelled on
    # the webhook, uncharged (trial_guard.py). trial_abuse_guard_enabled is the kill switch
    # (mirrors leftovers_enabled); trial_fingerprint_hmac_secret domain-separates the
    # stored fingerprint HMAC (falls back to secret_key when unset).
    trial_abuse_guard_enabled: bool = True
    trial_fingerprint_hmac_secret: str | None = None
    # Outbound-Stripe network policy (per .claude/rules/fastapi.md: every external
    # call needs an explicit timeout + retry). The SDK default is 80s / 2 retries;
    # 20s is plenty for control-plane calls and keeps a hung request from tying up
    # an asyncio.to_thread worker for over a minute.
    stripe_timeout_seconds: int = 20
    stripe_max_retries: int = 2

    # --- Per-user LLM cost cap (usage budget) ---
    # Bounds monthly LLM spend per user (EUR summed from LlmUsage — see
    # app.services.usage_budget — NOT a raw request count, so a €0.06 seven-day
    # plan and a €0.009 recipe weigh correctly). One mechanism contains a power
    # user, a trial farmer, and a runaway-generation bug. Enforced even while
    # billing_enabled is false: LLM cost is incurred regardless of the paywall.
    # usage_cap_enabled is the kill switch (mirrors leftovers_enabled) — flip it
    # false in the prod .env to disable enforcement without a deploy.
    usage_cap_enabled: bool = True
    usage_cap_paid_eur: float = 2.0
    usage_cap_trial_eur: float = 0.75
    usage_soft_warn_ratio: float = Field(default=0.8, ge=0.0, le=1.0)

    # --- User feedback intake (bug reports / feature requests) ---
    # A logged-in user submits a report; a CHEAP regex/abuse gate rejects junk at
    # the edge, the report is stored, and (behind feedback_llm_triage_enabled) an
    # ADVISORY LLM triage pre-classifies it for the admin moderation queue. The LLM
    # NEVER authorizes anything — the €1 launch feedback credit + a private-repo
    # ticket are a later, human-Accept-gated slice. feedback_enabled is the kill
    # switch for the submit endpoint (mirrors leftovers_enabled); triage has its own
    # switch so the queue keeps working (raw reports, no advisory triage) if the LLM
    # misbehaves or costs spike.
    feedback_enabled: bool = True
    feedback_llm_triage_enabled: bool = True
    # Who may send feedback. "registered": every signed-in account
    # (the launch default). "paying": only paying customers, comped testers
    # and admins, never a free trial (owner, 2026-12-06: the switch for when
    # feedback turns noisy or spammy). See feedback_intake.may_send_feedback.
    feedback_audience: Literal["registered", "paying"] = "registered"

    # --- Feedback credit + ticket (6b) — the money-mover half of the feedback loop ---
    # An admin ACCEPT on a report queues a small labeled Stripe invoice-item credit (a
    # "Feedback reward" line on the next invoice — the launch feedback discount) and opens
    # a GitHub ticket. The LLM never triggers this; a human admin Accept is the sole trigger.
    #
    # feedback_credit_enabled defaults OFF (opt-in): it grants REAL money, so it stays
    # dark until the owner switches the launch discount on. When off, Accept still marks
    # the report accepted + files a ticket, just no credit.
    feedback_credit_enabled: bool = False
    # €1 per accepted report. The cap trio below guarantees an invoice never hits €0:
    # a rolling per-user rate cap AND a hard "outstanding credit balance" floor kept
    # strictly below the monthly price (3 × €1 = €3 < €4.99).
    feedback_credit_eur: float = 1.0
    feedback_credit_window_days: int = Field(default=30, ge=1, le=366)
    feedback_credit_max_per_window: int = Field(default=3, ge=1, le=100)
    # Never let the customer's pending feedback credit reach this (must stay < the
    # monthly Price so applying it can't zero an invoice — the sum of pending feedback
    # invoice items is the authoritative check, read right before each grant).
    feedback_credit_max_outstanding_eur: float = 3.0
    # GitHub private tickets repo ("owner/repo") + a token with issues:write. The code
    # repo is PUBLIC and reports carry PII, so tickets go to a SEPARATE PRIVATE repo.
    # Both unset → ticket creation is a no-op (Accept still works, sans ticket).
    feedback_ticket_repo: str | None = None
    github_token: str | None = None

    @field_validator("github_token", mode="after")
    @classmethod
    def _blank_placeholder_github_token(cls, v: str | None) -> str | None:
        return normalize_optional_key(v)
    # Anti-flood caps on the intake (enforced in services.feedback_intake, on top of
    # the per-user route rate limit): the most OPEN (new/reviewing) reports a
    # single user may have queued at once, and the window in which an identical
    # resubmission from the same user is treated as a duplicate and refused. Both
    # bound queue spam + the LLM-triage cost an accepted report incurs.
    feedback_max_open_per_user: int = Field(default=20, ge=1, le=1000)
    feedback_dedup_window_hours: int = Field(default=24, ge=1, le=720)

    # --- VAT threshold tracking (revenue dashboard) ---
    # EU cross-border B2C distance-selling / OSS threshold: once cumulative B2C
    # sales to OTHER EU countries pass €10k, destination VAT (OSS) is required.
    vat_eu_oss_threshold_eur: float = 10_000.0
    # CZ domestic VAT-registration turnover threshold (obrat), CZK.
    vat_cz_domestic_threshold_czk: float = 2_000_000.0
    # Approximate EUR→CZK rate for the (EUR-priced) CZK threshold display. This is
    # an early-warning aid, not accounting — override with the real rate as needed.
    eur_czk_rate: float = 25.0

    # --- Alert emails (Resend) ---
    # The scheduled billing-alerts job emails the operator at 80%/100% of a VAT
    # threshold and once a month (identifikovaná-osoba reminder). All optional —
    # alerts are a no-op until an API key + recipient are set.
    resend_api_key: str | None = None
    # Default sender works without domain verification (Resend's shared domain);
    # switch to a verified from-address on your own domain for production.
    alert_email_from: str = "onboarding@resend.dev"
    alert_email_to: str | None = None
    # Day of month to send the monthly identifikovaná-osoba reminder — ahead of
    # the FÚ 25th deadline for self-assessing VAT on services bought abroad.
    # Bounded to 1..25 so the reminder can never fire after the 25th it references.
    vat_reminder_day: int = Field(default=20, ge=1, le=25)
    # Google Commerce Limited, the customer of the invoice for sales through Google
    # Play (https://support.google.com/googleplay/answer/6034670).
    google_vat_id: str = "IE9825613N"
    # Cap on bulk notice emails (services/policy_notice) per rolling 24 hours.
    # The Resend key is SHARED with password-reset and verification mail, and
    # Resend's free tier allows 100 a day, so a campaign that used them all
    # would silently take down account recovery. 50 leaves half for that mail;
    # raise it only together with the Resend plan.
    campaign_daily_send_limit: int = Field(default=50, ge=0, le=10_000)

    # --- Owner phone alerts (services/owner_alert) ---
    # Bearer token for the owner's life-os notify service. With it set, a failed
    # LLM chain or a failed user mail pings his phone, once per kind per hour.
    # Unset = no pings, logged once. A secret: prod .env only, never committed.
    lifeos_notify_token: str | None = None

    # --- Password reset ---
    # A reset link sits in an inbox, so its lifetime is the window in which
    # mailbox access converts into account access. 30 min is short enough to
    # bound that and long enough for a real person to notice the mail. Bounded
    # so a typo'd env var can't mint effectively-permanent links.
    password_reset_token_expire_minutes: int = Field(default=30, ge=5, le=1440)

    # --- Admin invite links ---
    # An admin-generated invite link lets a hand-picked beta tester self-register
    # while public registration stays closed. Like a reset link it sits in an
    # inbox/DM, so the TTL is the window in which link access converts to account
    # creation. Default 48h; bounded (1h..14d) so a typo'd env var can't mint an
    # effectively-permanent open-registration hole behind the closed gate.
    invite_token_expire_hours: int = Field(default=48, ge=1, le=336)

    # Short-lived access JWT lives in an HttpOnly cookie. 15 min bounds the
    # window of a stolen access token; refresh keeps active sessions alive
    # without re-prompting the user.
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 30

    # Grace window for refresh-token rotation collisions. Two tabs that both
    # have an expired access token will race to /auth/refresh — the loser
    # finds the row already revoked and would otherwise trigger the theft
    # alarm. If the row was revoked within this many seconds AND has a
    # replaced_by_id, treat it as a benign tab race and mint the caller a
    # fresh session instead. Tight enough that real exfil-and-replay
    # (minutes-to-hours) still trips the alarm.
    refresh_grace_seconds: int = 10

    # Cookie attributes — apply to mealbot_at, mealbot_rt, mealbot_csrf.
    # secure=True requires HTTPS at the browser. Same-origin in dev (Vite
    # proxy) means SameSite=Lax is sufficient — no need for SameSite=None.
    cookie_secure: bool = True
    cookie_samesite: str = "lax"

    # Double-submit-cookie CSRF middleware. Off only as an emergency lever.
    csrf_enabled: bool = True

    db_echo: bool = False

    # Max concurrent untrusted-input parse ops (PDF extraction + embedding) on
    # the dedicated pool in app.core.executors. Bounded so a burst of malicious
    # uploads can't starve the default thread pool that offloads bcrypt logins.
    # Small on purpose: parsing is CPU-bound, so oversubscribing cores past a
    # low cap only adds contention. Tune per box (CX23 = 2 vCPU).
    parse_executor_workers: int = Field(default=2, ge=1, le=32)

    # bcrypt work factor for password hashing. 12 (~250 ms/hash on the prod box)
    # is a sane 2020s default and the cost every stored hash currently carries.
    # The test suite overrides this to bcrypt's 4 floor (see conftest): the suite
    # hashes throwaway passwords ~1000× across fixtures + auth-flow tests, and at
    # cost 12 that alone adds minutes to CI wall-clock for zero security value.
    # Bounded to bcrypt's valid 4..31 range so a typo'd env var can neither
    # silently weaken prod hashing nor wedge it with an out-of-range cost.
    bcrypt_rounds: int = Field(default=12, ge=4, le=31)

    secret_key: str
    database_url: str

    @field_validator("secret_key")
    @classmethod
    def validate_secret_key(cls, v: str) -> str:
        if v == "CHANGE_ME" or len(v) < 32:
            raise ValueError(
                "SECRET_KEY is insecure. Generate a proper key with: "
                "python -c \"import secrets; print(secrets.token_urlsafe(64))\""
            )
        return v

    allowed_origins: str = "http://localhost:5173,http://localhost:5174"

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore"
    )

    @property
    def model_chain(self) -> list[ModelEntry]:
        """Return llm_models as a typed list (always resolved after validation)."""
        assert isinstance(self.llm_models, list)  # guaranteed by validator
        return self.llm_models

    @field_validator("llm_models", mode="before")
    @classmethod
    def parse_model_chain(cls, v: object) -> list[ModelEntry]:
        if isinstance(v, str):
            entries: list[ModelEntry] = []
            for item in v.split(","):
                item = item.strip()
                provider_str, model = item.split("/", 1)
                entries.append(ModelEntry(provider=LLMProvider(provider_str), model=model))
            return entries
        if isinstance(v, list):
            return v  # already parsed (e.g. default)
        raise ValueError(f"llm_models must be a comma-separated string or list, got {type(v)}")


# noinspection PyArgumentList
settings = Settings()  # type: ignore[call-arg]  # pydantic-settings reads from env vars
