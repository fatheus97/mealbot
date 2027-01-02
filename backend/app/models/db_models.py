from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import UUID, uuid4

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Connection,
    DateTime,
    FetchedValue,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    LargeBinary,
    MetaData,
    Numeric,
    Text,
    UniqueConstraint,
    event,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine.default import DefaultExecutionContext
from sqlmodel import Column, Field, Relationship, SQLModel, String

from app.core.email_normalize import normalize_email


def _default_normalized_email(context: DefaultExecutionContext) -> str:
    """SQLAlchemy insert-time default: derive normalized_email from the row's email
    when it isn't set explicitly, so EVERY User insert (register, invite, admin,
    CLI, and all test fixtures) gets a value without a per-call hook — the
    missed-hook class of bug simply can't happen. Explicit callers may still pass
    normalized_email, in which case this is not invoked."""
    # SQLAlchemy ships no annotation for get_current_parameters, so it returns
    # Any. Re-check on every SQLAlchemy bump — once they annotate it, this
    # ignore becomes an unused-ignore error under strict.
    params = context.get_current_parameters()  # type: ignore[no-untyped-call]
    return normalize_email(str(params["email"]))


class Household(SQLModel, table=True):
    """The people who share one kitchen (docs/household-design.md). Every
    account is in exactly one; a solo account is a household of one.

    The database creates and deletes these, not the app: HOUSEHOLD_TRIGGERS_SQL
    gives a new user a household of their own and deletes a household when its
    last member is deleted. Both delete paths are a bare ``DELETE FROM "user"``
    that runs no app code (admin, self-delete), so only a trigger
    can keep "no household without a member" true.
    """

    id: int | None = Field(default=None, primary_key=True)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        nullable=False,
    )
    # Counted up by every write of the fridge / the staples (replace_fridge_items,
    # replace_staples), so a phone's whole-list PUT built from an older list is
    # refused (docs/household-design.md, "Concurrency for two phones"). The
    # server default matters: the trigger creates households naming created_at
    # only.
    fridge_version: int = Field(default=0, sa_column_kwargs={"server_default": "0"}, nullable=False)
    staples_version: int = Field(default=0, sa_column_kwargs={"server_default": "0"}, nullable=False)
    # Stamped with the database clock by every counted fridge write (_count_write),
    # never by a staples write. The restock question is asked once it is 14 days
    # old (fridge_service.restock_due). NULL until the first write after
    # restock_01: a new household is never asked before it has used its fridge.
    fridge_written_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    # The ticks of the household's one shopping list (Q86), by the line's
    # lowercased name: {name: {"missing_grams", "meals"}}, read
    # and written only through app.services.shopping. A column on the household
    # rather than a table: one basket per household, gone with it, and the list
    # bounds it (every write drops the ticks the list no longer holds).
    shopping_ticks: dict[str, dict[str, object]] = Field(
        default_factory=dict,
        sa_column=Column(JSONB, nullable=False, server_default=text("'{}'::jsonb")),
    )


#: The two triggers on "user" that own a household's life. The latest migration
#: that installs them (utc_timestamps_01) keeps a frozen copy, and a test pins
#: the two equal; this copy is what create_all (the test schema) gets, through
#: the listener below.
#:
#: * BEFORE INSERT: a user inserted without a household gets a new one, whatever
#:   inserted it (ORM, Core, scripts/create_user.py, hand-run SQL, or the old
#:   container during a deploy, which knows nothing of the column).
#: * AFTER DELETE: a household left with no member is deleted. It locks the
#:   household row before looking, so two last members deleted at once cannot
#:   both see the other still there and leave the household behind.
HOUSEHOLD_TRIGGERS_SQL = """
CREATE OR REPLACE FUNCTION household_for_new_user() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.household_id IS NULL THEN
        INSERT INTO household (created_at) VALUES (now())
        RETURNING id INTO NEW.household_id;
    END IF;
    RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION household_drop_if_empty() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM household WHERE id = OLD.household_id FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM "user" WHERE household_id = OLD.household_id) THEN
        DELETE FROM household WHERE id = OLD.household_id;
    END IF;
    RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS user_household_before_insert ON "user";
CREATE TRIGGER user_household_before_insert BEFORE INSERT ON "user"
    FOR EACH ROW EXECUTE FUNCTION household_for_new_user();

DROP TRIGGER IF EXISTS user_household_after_delete ON "user";
CREATE TRIGGER user_household_after_delete AFTER DELETE ON "user"
    FOR EACH ROW EXECUTE FUNCTION household_drop_if_empty();
"""


class User(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    email: str = Field(sa_column=Column(String, unique=True, index=True, nullable=False))
    # The household whose kitchen this account uses. Assigned by the database
    # (HOUSEHOLD_TRIGGERS_SQL), never by the caller: FetchedValue tells the ORM to
    # leave the column out of the INSERT and read the trigger's value back, so
    # it is None in Python only before the first flush.
    household_id: int | None = Field(
        default=None,
        foreign_key="household.id",
        index=True,
        nullable=False,
        sa_column_kwargs={"server_default": FetchedValue()},
    )
    # Canonical anti-abuse uniqueness key (app.core.email_normalize). The raw
    # `email` above stays verbatim for delivery/display/Stripe; uniqueness + all
    # auth/reset lookups key off THIS. Auto-populated at insert from `email` via
    # _default_normalized_email; the real insert sites also set it explicitly.
    normalized_email: str = Field(
        sa_column=Column(
            String,
            unique=True,
            index=True,
            nullable=False,
            default=_default_normalized_email,
        )
    )

    hashed_password: str = Field(nullable=False)

    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
    )

    # Whitelisted against app.core.country_whitelist at the API layer. Capped
    # at 60 chars to bound prompt-token use and match the longest canonical
    # name ("Saint Vincent and the Grenadines" is 32 chars — 60 is ample).
    country: str | None = Field(default=None, index=True, max_length=60)

    # "none" | "metric" | "imperial"
    measurement_system: str = Field(default="metric")

    # "traditional" | "experimental"
    variability: str = Field(default="traditional")

    # include spices in shopping list + stock
    include_spices: bool = Field(default=True)

    # The language of the person's app ("English", "Czech"), which the SPA keeps
    # in step: emails are written in it. Nobody sets it as such, and what the
    # model writes follows the request itself (api/deps.app_language).
    language: str = Field(
        default="English", max_length=50, sa_column_kwargs={"server_default": "English"}
    )

    # include snacks/ready-to-eat items from receipt scans
    track_snacks: bool = Field(default=True, sa_column_kwargs={"server_default": "true"})

    # Show countable ingredients as a piece count ("2 eggs") instead of grams.
    # DISPLAY ONLY — grams stay the single stored quantity and the only thing any
    # arithmetic reads, so this can never change what a plan buys or debits.
    # On for accounts made since January 2027 (Q139): grams of eggs or onions
    # say little to somebody who cooks. Earlier ones keep what they have, and the
    # column's own default, which only ever filled those in, stays.
    show_pieces: bool = Field(default=True, sa_column_kwargs={"server_default": "false"})

    # Show approximate energy and macros per serving on plan meals
    # (docs/nutrition-design.md). DISPLAY ONLY: the figures are computed on
    # read and nothing else reads this flag. Opt-in (owner decision 3), so a
    # user who never opens Settings never sees a calorie number.
    show_nutrition: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )

    # Master switch for the "need to use" (use-it-soon) ingredient feature.
    # Defaults True to preserve existing behavior for users already relying on
    # it. When False, every fridge read masks need_to_use to False (see
    # fridge_service.get_fridge_items) instead of surfacing it in the UI or
    # feeding it into meal-plan urgency prompts — so a user who doesn't want to
    # triage this per-ingredient can turn it off in one place. StockItem rows
    # keep their real stored value untouched, so re-enabling instantly restores
    # whatever was there before.
    need_to_use_enabled: bool = Field(default=True, sa_column_kwargs={"server_default": "true"})

    # Master switch for food-waste capture (WasteRecord). When False the client
    # hides every "ate it / threw it out" prompt AND the /fridge/waste endpoint
    # records nothing — the gate is enforced server-side, not just in the UI, so
    # turning this off is a real guarantee rather than a cosmetic one.
    #
    # Defaults FALSE, unlike need_to_use_enabled above, and the difference is
    # what the default costs a user who never touches it: need_to_use only
    # re-ranks ingredients the app already had, while this one adds a question
    # to a flow the user did not ask to be questioned in. Opt-in is the honest
    # default for a prompt; existing rows therefore keep today's behaviour.
    waste_tracking_enabled: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )

    # if false, frontend shows onboarding popup
    onboarding_completed: bool = Field(default=False, index=True)

    # Preferred per-day meal-slot shape, e.g.
    #   ["sweet_breakfast", "snack", "main_course", "hot_dinner"]
    # NULL means the user hasn't set one — plan generation falls back to the
    # legacy meals_per_day counter. Values are validated against MealType at
    # the API layer; the column itself is a loose JSONB so historical or
    # migrated rows with legacy values don't break reads.
    default_day_layout: list[str] | None = Field(
        default=None,
        sa_column=Column(JSONB, nullable=True),
    )

    # What they like to eat (plan_models.Tastes), NULL until they say. Goes to
    # the model with their own plans only, never with another member's.
    tastes: dict[str, list[str]] | None = Field(
        default=None,
        sa_column=Column(JSONB, nullable=True),
    )

    # Which version of the first-run questions they have had, answered or not
    # (QUESTIONS_VERSION in the frontend's utils/tastes.ts). A question added
    # later is put once to everybody below its number.
    questions_seen: int = Field(default=0, sa_column_kwargs={"server_default": "0"}, nullable=False)

    # Incremented on logout to revoke all outstanding JWTs for this user.
    # Tokens carry the version they were issued under ("tv" claim); requests
    # with a mismatched version are rejected in get_current_user.
    token_version: int = Field(default=0, sa_column_kwargs={"server_default": "0"}, nullable=False)

    # Grants access to the admin API (require_admin dependency). Set server-side
    # ONLY — via the create_user CLI (--admin) or a direct DB update; there is no
    # self-service path and no endpoint that writes it. Defaults false.
    is_admin: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )

    # Complimentary ("friendlist") access — bypasses the subscription paywall like
    # an admin does (see stripe_service.is_entitled). Used to grandfather existing
    # users when billing is switched on, and to comp friends/testers. Server-set
    # only, no self-service path. For an existing account use the admin page
    # (PATCH /admin/users), which ends a subscription they pay for; a direct DB
    # update leaves Stripe charging them.
    is_comped: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )

    # Account enablement. False = disabled by an admin: the disable gate in
    # get_current_user + the login/refresh paths rejects the user, so they can
    # neither act on an existing access token nor obtain a new one. Reversible
    # (reactivate flips it back). Server-set only — no self-service path; the
    # admin user-management endpoints (and the create_user CLI, implicitly true)
    # are the only writers. Defaults true so every existing row is enabled.
    is_active: bool = Field(
        default=True, sa_column_kwargs={"server_default": "true"}, nullable=False
    )
    # When the user proved control of their address by following the emailed
    # link. NULL = unverified: they can still log in, but generation and
    # checkout are gated (see deps.require_verified_email).
    #
    # ⚠️ EVERY PRE-EXISTING ACCOUNT IS BACKFILLED TO NOW BY THE MIGRATION.
    # Verification only makes sense for addresses captured after it shipped;
    # leaving existing rows NULL would silently lock every current user out of
    # generation the moment this deploys, for an address they never had a
    # chance to confirm. New accounts start NULL and must verify.
    email_verified_at: datetime | None = Field(default=None)

    # When the user ticked the box accepting the Terms and Privacy Policy, and
    # which published version they were shown (app.core.legal.TERMS_VERSION).
    #
    # ⚠️ DELIBERATELY *NOT* BACKFILLED — the opposite call to email_verified_at
    # above, for the opposite reason. Backfilling that one restores access the
    # user already had; backfilling this one would fabricate a legal record,
    # asserting that a specific person agreed to a specific text on a specific
    # date when no such thing happened. NULL is the truthful value for accounts
    # created before the checkbox existed, and for the operator-created paths
    # (POST /admin/users, the create_user CLI) where the user is not present to
    # consent at all. It means "no explicit record", not "refused".
    terms_accepted_at: datetime | None = Field(default=None)
    terms_version: str | None = Field(default=None, max_length=32)

    # The user's CURRENT explicit consent (GDPR Art. 9(2)(a)) to process diets,
    # allergens and ingredients to avoid, and which consent text they were shown
    # (app.core.legal.HEALTH_CONSENT_VERSION). Both NULL = no consent, which is
    # every account until its owner ticks the box: never backfilled, for the
    # same reason as terms_accepted_at. Withdrawal sets both back to NULL; the
    # history (who granted and withdrew what, when) is HealthConsentEvent.
    health_consent_at: datetime | None = Field(default=None)
    health_consent_version: str | None = Field(default=None, max_length=32)

    # When this person last answered the "start fresh" question (either button),
    # server clock. Asked again only after the household fridge is written later
    # than this and goes stale (fridge_service.restock_due).
    restock_prompt_answered_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )

    # --- Billing (Stripe) — mirror of Stripe state, kept current via webhooks so
    # entitlement checks are a local read, not a Stripe round-trip. Stripe is the
    # source of truth. ---
    stripe_customer_id: str | None = Field(default=None, index=True)
    stripe_subscription_id: str | None = Field(default=None)
    # "none" | "trialing" | "active" | "past_due" | "canceled" — loose str (mirrors
    # Stripe's subscription.status). Entitlement = trialing/active/past_due.
    subscription_status: str = Field(
        default="none", sa_column_kwargs={"server_default": "none"}, nullable=False
    )
    current_period_end: datetime | None = Field(default=None)
    # Mirror of Stripe's cancel_at_period_end, or a cancel_at no later than the
    # period end (a Portal cancel on flexible billing): the customer has canceled
    # but still has access until current_period_end. Status stays trialing/active
    # in this window, so this flag is what distinguishes "will renew" from "will
    # end" in the UI.
    cancel_at_period_end: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )
    # Monotonic ordering watermark: the Unix-epoch ``created`` of the most recent
    # Stripe subscription event we applied. Stripe does NOT guarantee webhook
    # delivery order, so apply_subscription ignores any event older than this —
    # stopping a delayed pre-cancellation "active" from resurrecting a canceled
    # user (revenue leak) and a stale "canceled" from locking out a payer. Stored
    # as an epoch int (not a datetime) so the comparison is timezone-unambiguous;
    # BigInteger so it survives 2038.
    subscription_event_ts: int | None = Field(
        default=None, sa_column=Column(BigInteger, nullable=True)
    )
    # The Stripe Price id the active subscription is on (from the subscription's
    # first item), mirrored by apply_subscription. This is how we tell the MONTHLY
    # plan from the ANNUAL one — e.g. so the launch feedback €1 credit (6b) can
    # exclude annual subscribers (already effectively discounted). NULL until the
    # first subscription event lands (and for every pre-reprice row). Server-set only.
    subscription_price_id: str | None = Field(default=None)

    # One free trial per account, EVER (trial-abuse guard, Gate A). Set True once a
    # user has started a trial (or had one refused for reusing a card); a repeat
    # checkout then OMITS the trial, so Checkout shows the full price and charges
    # it at completion. Server-set only — see services.trial_guard +
    # stripe_service.create_checkout_session.
    has_used_trial: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )
    # The subscription Gate B cancelled, without charging, because its card had
    # already had a trial on another account. Drives the in-app notice while it is
    # the user's current subscription, keeps a late "trialing" webhook for it from
    # being mirrored, and makes the notice email go out once. Server-set only.
    trial_refused_subscription_id: str | None = Field(default=None)

    # --- Billing (Apple In-App Purchase): the second source of entitlement ---
    # Written only by apple_service.apply_state, from what Apple signed. Columns
    # here, like the Stripe mirror above, because is_entitled reads a User and
    # nothing else.
    #
    # Our name for this account at Apple: the app passes it with a purchase
    # (appAccountToken) and Apple repeats it in every transaction. Random, so it
    # says nothing about the person. It goes along when a subscription is moved to
    # another account, and this one gets a new one. The server default fills
    # existing rows, and rows the old backend inserts during a deploy.
    apple_app_account_token: UUID = Field(
        default_factory=uuid4,
        unique=True,
        nullable=False,
        sa_column_kwargs={"server_default": text("gen_random_uuid()")},
    )
    # One Apple subscription, for its whole life. UNIQUE: it entitles one
    # account at a time.
    apple_original_transaction_id: str | None = Field(default=None, unique=True)
    apple_product_id: str | None = Field(default=None)
    # "Production" | "Sandbox". Which of them give access: apple_service.environments.
    apple_environment: str | None = Field(default=None)
    # Apple's status, named as in its library: "active" | "expired" |
    # "billing_retry" | "billing_grace_period" | "revoked".
    apple_status: str | None = Field(default=None)
    # End of the paid period, or of the grace period while in one.
    apple_expires_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    apple_auto_renew: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )
    # As of when Apple said what is above, in epoch milliseconds: a notification's
    # signature, or the moment we asked. Same job as subscription_event_ts:
    # anything older is ignored.
    apple_signed_ms: int | None = Field(
        default=None, sa_column=Column(BigInteger, nullable=True)
    )

    # --- Billing (Google Play): the third source of entitlement ---
    # Written only by google_play_service.apply_state, from what Google answered.
    #
    # What the Android app gives Google with a purchase (obfuscatedAccountId), so
    # the purchase names the account it was made for. Random, no personal data in it.
    google_account_token: UUID = Field(
        default_factory=uuid4,
        unique=True,
        nullable=False,
        sa_column_kwargs={"server_default": text("gen_random_uuid()")},
    )
    # The purchase as Google knows it now. A plan change or a new subscription
    # before the old one ran out replaces it. UNIQUE: it entitles one account.
    google_purchase_token: str | None = Field(default=None, unique=True)
    google_base_plan_id: str | None = Field(default=None)
    # Bought by a licence tester, for free. Counts on the test account only.
    google_is_test: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )
    # Google's subscriptionState without its prefix: "active" | "canceled" |
    # "in_grace_period" | "on_hold" | "paused" | "expired".
    google_status: str | None = Field(default=None)
    google_expires_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    google_auto_renew: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )
    # When we asked Google for what is above, in epoch milliseconds. An answer
    # asked for earlier is ignored.
    google_asked_ms: int | None = Field(
        default=None, sa_column=Column(BigInteger, nullable=True)
    )

    # --- Acquisition attribution (first-touch, captured once at signup) ---
    # UTM parameters + referrer from the URL that first brought this user to the
    # app, threaded through /users/register. This is the ONLY funnel data that
    # cannot be derived from existing tables — every downstream milestone
    # (generated / confirmed / cooked / paid) is read from MachineGeneration /
    # MealPlan / MealEntry / SaleRecord at query time, so nothing else is stored.
    #
    # Attacker-controllable (they come from query params), so treated as
    # untrusted: bounded length, stored verbatim, and only ever rendered as
    # escaped React text on the admin dashboard — never interpolated anywhere.
    # Nullable with no server_default: existing users (and any future
    # UTM-less/direct signup) are simply NULL, which the funnel buckets as
    # "direct". max_length mirrors the `country` cap rationale (bound
    # pathological input); referrer is a URL so it gets a longer cap.
    signup_utm_source: str | None = Field(default=None, max_length=200)
    signup_utm_medium: str | None = Field(default=None, max_length=200)
    signup_utm_campaign: str | None = Field(default=None, max_length=200)
    signup_utm_content: str | None = Field(default=None, max_length=200)
    signup_referrer: str | None = Field(default=None, max_length=500)

    # --- Deleting a user: the rule, enforced by the DATABASE ---
    #
    # EVERY FK pointing at ``user.id`` must declare an ``ondelete``, and there are
    # only two answers:
    #   * ``CASCADE``  — the row is the user's own data and is meaningless without
    #     them (plans, entries, fridge, staples, sessions, tokens, telemetry,
    #     feedback). It dies with the account.
    #   * ``SET NULL`` — the row must OUTLIVE the account: ``SaleRecord`` and
    #     ``AppleTransaction`` and ``GoogleOrder`` (revenue ledgers) and ``InviteToken``
    #     (audit trail). Anonymised, not deleted.
    # There is no third option. A bare ``foreign_key="user.id"`` means Postgres
    # NO ACTION, which turns a hard-delete into an IntegrityError — which is
    # exactly how #337 wedged a deletion job in production when
    # ``PantryStaple`` was missing from an app-level purge list.
    #
    # That list is gone (see migration ``user_cascade_01``). The delete paths —
    # admin ``DELETE /api/admin/users/{id}`` and self-delete — now issue a
    # single ``DELETE FROM "user"`` and let the DB do the rest, so a new
    # user-owned table can no longer be forgotten in one path and not the other.
    # ``tests/test_user_cascade.py`` fails if a future FK omits its ``ondelete``.
    auth_sessions: list[AuthSession] = Relationship(back_populates="user")


class AuthSession(SQLModel, table=True):
    """One row per logged-in device. The refresh token is stored as its
    sha256 hex (never plaintext) — leak of a DB dump must not yield usable
    tokens. Rotation marks the old row revoked and chains via replaced_by_id
    so a replayed (already-rotated) refresh signals theft and we revoke the
    whole user."""

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(
        foreign_key="user.id", index=True, nullable=False, ondelete="CASCADE"
    )
    refresh_token_hash: str = Field(
        sa_column=Column(String(64), unique=True, index=True, nullable=False),
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    # The same as created_at until the first request signed with this session,
    # which is how a refresh knows that its answer arrived. Then the time of that
    # request, and of the rotation once there is one.
    last_used_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    # Indexed (standalone) so the periodic cleanup sweep — a global
    # DELETE ... WHERE expires_at < cutoff — is index-served. The existing
    # composite (user_id, expires_at) index is user_id-leading and can't serve
    # a filter on expires_at alone. See services/authsession_cleanup.
    expires_at: datetime = Field(
        sa_column=Column(DateTime(timezone=True), nullable=False, index=True)
    )
    revoked_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    # Truncated User-Agent for future "Active sessions" UI; pure metadata,
    # never trusted for auth decisions.
    user_agent: str | None = Field(default=None, max_length=256)
    # Forensic chain pointer. When this row is rotated, we set replaced_by_id
    # to the new row's id; if a refresh comes in for this (revoked) row we
    # know the new row is still trusted, but the request itself is reuse.
    #
    # No ondelete, and that is safe under the user CASCADE above: a rotation
    # chain never crosses users, so the cascade's single
    # ``DELETE FROM authsession WHERE user_id = ...`` removes referrer and
    # referent together, and the end-of-statement NO ACTION check sees nothing
    # dangling. (Contrast ``MealEntry.meal_plan_id``, which spans two tables and
    # therefore two cascade statements — it needs its own CASCADE.)
    replaced_by_id: int | None = Field(
        default=None, foreign_key="authsession.id"
    )

    user: User = Relationship(back_populates="auth_sessions")

    __table_args__ = (
        # Both mirror the migration (p6q7r8s9t0u1). The constraint duplicates the
        # unique index on refresh_token_hash; prod has both, so the model does.
        UniqueConstraint("refresh_token_hash"),
        Index("ix_authsession_user_expires", "user_id", "expires_at"),
    )


class PasswordResetToken(SQLModel, table=True):
    """One issued password-reset link.

    Stored as sha256 hex, never plaintext — same rule as
    ``AuthSession.refresh_token_hash``, and it matters more here: a leaked DB
    dump of *usable* reset tokens is direct account takeover on every row,
    with no password needed.

    Single-use via ``used_at`` (kept rather than deleted so a replayed link is
    distinguishable from an expired/forged one in the logs). ``expires_at`` is
    indexed standalone so the retention sweep (a global
    ``DELETE ... WHERE expires_at < cutoff``) can be index-served — the
    ``user_id`` index is user_id-leading and cannot serve a global cutoff
    filter. This said "**that sweep does not exist yet**" until 2026-08-08; it
    is now ``services/passwordresettoken_cleanup`` (daily timer, 30-day
    retention), landing after its index exactly as
    ``services/authsession_cleanup`` followed ``ix_authsession_expires_at``
    (z6a7b8c9d0e1).

    No ORM relationship to ``User`` on purpose: redemption looks the row up by
    ``token_hash`` and then loads the user by id, so a back-reference would be
    unused machinery on both sides.
    """

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(
        foreign_key="user.id", index=True, nullable=False, ondelete="CASCADE"
    )
    token_hash: str = Field(
        sa_column=Column(String(64), unique=True, index=True, nullable=False),
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False
    )
    expires_at: datetime = Field(nullable=False, index=True)
    used_at: datetime | None = Field(default=None)

    __table_args__ = (
        # "At most one LIVE token per user", enforced by the database rather
        # than by the service remembering to supersede first. The mint path is
        # a SELECT-then-INSERT with no lock, so concurrent requests can both
        # pass the cooldown check; this turns that race into an IntegrityError
        # the service handles, instead of two simultaneously-valid reset links.
        # Declared here (not only in the migration) because the test schema is
        # built from SQLModel.metadata — a migration-only constraint would be
        # absent under pytest and the race handling would go untested.
        Index(
            "uq_passwordresettoken_one_live_per_user",
            "user_id",
            unique=True,
            postgresql_where=text("used_at IS NULL"),
        ),
    )


class EmailVerificationToken(SQLModel, table=True):
    """One issued "confirm your email address" link.

    Deliberately a near-copy of ``PasswordResetToken``: same sha256-only
    storage (a leaked DB dump can't be turned into a confirmed address), same
    single-use ``used_at``, same TTL, and the same one-live-token-per-user
    partial unique index so a resend can't leave two simultaneously-valid
    links outstanding. That symmetry is the point — one proven shape for
    "emailed secret that proves control of an inbox", not two divergent ones.

    ``user_id`` CASCADEs (unlike the invite/audit tables): the token is
    meaningless without its user and carries no money or ledger record, so it
    should disappear with the account — same reasoning as
    ``PasswordResetToken``.
    """

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(
        foreign_key="user.id", index=True, nullable=False, ondelete="CASCADE"
    )
    token_hash: str = Field(
        sa_column=Column(String(64), unique=True, index=True, nullable=False),
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False
    )
    # Indexed standalone for a future retention sweep, mirroring
    # PasswordResetToken.expires_at.
    expires_at: datetime = Field(nullable=False, index=True)
    used_at: datetime | None = Field(default=None)

    __table_args__ = (
        # Same rationale as uq_passwordresettoken_one_live_per_user: the mint
        # path is a SELECT-then-INSERT with no lock, so a double-tapped resend
        # can otherwise produce two live links. Declared here as well as in the
        # migration because the test schema is built from SQLModel.metadata.
        Index(
            "uq_emailverificationtoken_one_live_per_user",
            "user_id",
            unique=True,
            postgresql_where=text("used_at IS NULL"),
        ),
    )


class AdminAuditLog(SQLModel, table=True):
    """Append-only audit trail of admin actions on user accounts.

    Deliberately **not** FK-linked to ``user`` on either side. An audited action
    can be the *deletion* of the target user (a later slice), and the whole point
    of an audit log is to outlive the row it describes — so actor and target are
    stored as bare ids plus an email snapshot taken at action time, fully
    decoupled from the user-row lifecycle. Rows are only ever INSERTed, never
    updated or deleted.
    """

    id: int | None = Field(default=None, primary_key=True)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False, index=True
    )
    # The admin who performed the action. Bare id (no FK) + email snapshot; see
    # the class docstring for why it isn't a relationship.
    actor_user_id: int = Field(nullable=False, index=True)
    actor_email: str = Field(nullable=False)
    # Dotted action name, e.g. "user.deactivate" / "user.grant_admin". A plain
    # str (not an enum column) so adding an action in a later slice needs no
    # migration; the writer side constrains the vocabulary.
    action: str = Field(nullable=False, index=True)
    # The user acted upon. Nullable: some actions (none yet) may not target a
    # user. No FK so a later hard-delete of the target can't cascade or block.
    target_user_id: int | None = Field(default=None, index=True)
    target_email: str | None = Field(default=None)
    # Optional structured context (e.g. {"field": "is_admin", "from": "false",
    # "to": "true"}). String-valued so the blob stays schema'd (no Any) and
    # trivially JSON-serialisable; loose JSONB so older rows never break reads.
    detail: dict[str, str] | None = Field(
        default=None, sa_column=Column(JSONB, nullable=True)
    )


class TrialFingerprint(SQLModel, table=True):
    """One row per physical card that has consumed a free trial — the key for
    cross-account trial-abuse detection (Gate B) — and one per address that started
    one without a card (``stripe_service.address_code``), so that deleting the
    account and signing up again does not start another.

    Stores an HMAC of Stripe's ``PaymentMethod.card.fingerprint`` (never the raw
    fingerprint: we only ever do equality checks, so a one-way hash is strictly
    better and keeps a leaked DB dump useless). ``first_user_id`` is a bare id with
    NO FK — this is fraud data retained under legitimate interest and must OUTLIVE a
    hard-deleted account (same keep-the-record, decoupled-from-user-lifecycle
    philosophy as ``AdminAuditLog`` / ``SaleRecord``). A later account deletion thus
    leaves a *stale* first_user_id, which still reads as "not the current user" → a
    reuse on a new account is still caught. A row goes five years after the trial
    (``trial_guard.sweep_old_fingerprints``): no card lives longer.
    """

    id: int | None = Field(default=None, primary_key=True)
    # HMAC-SHA256 hex of the card fingerprint. UNIQUE (declared in __table_args__)
    # — one trial per physical card, ever.
    fingerprint_hash: str = Field(nullable=False)
    # The account that first used this card for a trial. Bare id, no FK (see class
    # docstring). NULL only if a writer couldn't resolve the user.
    first_user_id: int | None = Field(default=None, index=True)
    stripe_customer_id: str | None = Field(default=None)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False
    )

    __table_args__ = (
        Index(
            "ix_trialfingerprint_fingerprint_hash", "fingerprint_hash", unique=True
        ),
    )


class InviteToken(SQLModel, table=True):
    """One admin-generated invite link.

    A single-use, time-limited token that lets whoever holds it self-register a
    **new** account while public registration is closed (``registration_enabled``
    stays False) — the beta-onboarding path. Same hash-not-plaintext rule as
    ``PasswordResetToken``/``AuthSession``: only the sha256 hex is stored, so a
    leaked DB dump can't be turned into free account creation behind the closed
    gate.

    Single-use via ``used_at`` (kept, not deleted, so a replayed link is
    distinguishable from expired/revoked in the logs). ``revoked_at`` is separate
    so an admin can kill a leaked/unwanted link *before* it's redeemed.
    ``expires_at`` is indexed standalone for a future retention sweep, same as
    ``PasswordResetToken.expires_at``.

    Unlike ``PasswordResetToken`` there is no subject ``user_id`` — the invitee
    has no account yet and supplies their own email at redemption. The two user
    FKs here are attribution only (who minted it / who redeemed it), both
    nullable + ``ondelete="SET NULL"`` so a later hard-delete of that admin or
    invitee *anonymises* this row rather than cascade-deleting it — the same
    keep-the-record philosophy as ``SaleRecord.user_id``. No ORM relationships:
    redemption looks the row up by ``token_hash`` alone, so there's no
    caller-supplied identity to tamper with.

    ``is_comped`` is baked in at generation by the admin and copied onto the
    created account at redemption — it is NEVER read from the invitee's request,
    keeping ``is_comped`` server-set-only like everywhere else.
    """

    id: int | None = Field(default=None, primary_key=True)
    token_hash: str = Field(
        sa_column=Column(String(64), unique=True, index=True, nullable=False),
    )
    # Entitlement decided by the admin at mint time, copied onto the new account
    # on redeem. Never trusted from the invitee's body.
    is_comped: bool = Field(default=False, nullable=False)
    # Optional admin label ("for Alice") so the active-invites list is legible.
    note: str | None = Field(default=None, max_length=200)
    # Attribution only — nullable + SET NULL so a hard-deleted admin/invitee
    # anonymises this row instead of cascade-deleting it (cf. SaleRecord.user_id).
    created_by_admin_id: int | None = Field(
        default=None, foreign_key="user.id", index=True, ondelete="SET NULL"
    )
    redeemed_by_user_id: int | None = Field(
        default=None, foreign_key="user.id", index=True, ondelete="SET NULL"
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False
    )
    expires_at: datetime = Field(nullable=False, index=True)
    used_at: datetime | None = Field(default=None)
    revoked_at: datetime | None = Field(default=None)


class AccessRequest(SQLModel, table=True):
    """Someone asking for access from the public landing page while
    registration is closed.

    Replaces the landing page's old ``mailto:`` link so requests land in a
    queue the admin can act on (Invites tab) instead of an inbox. The intended
    close-out is "generate an invite from this request", which is why this
    table deliberately stores nothing more than what's needed to contact the
    person and decide, plus the first-touch campaign tags (the only conversion
    an ad campaign has while registration is closed).

    **This is the only UNAUTHENTICATED WRITE of free text in the app**, so the
    hazards are spam and PII rather than privilege:

    * ``email``/``message`` are USER INPUT — length-bounded at the API layer,
      stored verbatim, and only ever rendered as escaped React text on the
      admin dashboard. Nothing downstream interpolates them.
    * ``normalized_email`` is the dedup key (same ``normalize_email`` used for
      accounts). The plain index is deliberately **NOT unique**: a request that
      was dismissed months ago shouldn't permanently bar that address from
      asking again. One-pending-per-address is instead a PARTIAL unique index
      (``uq_accessrequest_pending_email``, ``WHERE status='pending'``) declared
      in ``__table_args__`` below, so the invariant is a DB fact rather than a
      racy check-then-insert on an endpoint anyone can call.
    * There is no ``user_id`` — by definition the requester has no account.
      Submitting NEVER reveals whether the address already has one.
    * ``handled_by_admin_id`` is a bare id with no FK so it survives a later
      admin hard-delete (cf. ``FeedbackReport.reviewed_by_admin_id`` /
      ``AdminAuditLog``).

    GDPR: rows hold a third party's email + free text, so the admin API
    exposes a real DELETE (not just a status flip), and a handled or
    dismissed request is deleted 30 days after it was closed
    (``sweep_closed_access_requests``, mealbot-accessrequest-cleanup timer).
    """

    # Mirrors uq_accessrequest_pending_email in migration access_request_01 —
    # keep the two in step or the model and the DB drift.
    __table_args__ = (
        Index(
            "uq_accessrequest_pending_email",
            "normalized_email",
            unique=True,
            postgresql_where=text("status = 'pending'"),
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    # As typed, for display and for actually contacting them.
    email: str = Field(nullable=False, max_length=254)
    # Canonical form, for one-pending-per-address dedup. Indexed, NOT unique.
    normalized_email: str = Field(nullable=False, index=True, max_length=254)
    # Why they want access. Bounded at the API layer; may be empty.
    message: str = Field(default="", nullable=False)
    # "pending" | "handled" | "dismissed". Loose str (not an enum column) so a
    # new state needs no migration — same choice as FeedbackReport.status.
    status: str = Field(default="pending", nullable=False, index=True)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False, index=True
    )
    handled_at: datetime | None = Field(default=None)
    handled_by_admin_id: int | None = Field(default=None)
    # First-touch attribution, as on User.signup_utm_*: which campaign link
    # brought them. Disclosed in the privacy policy ("Which link brought you").
    utm_source: str | None = Field(default=None, max_length=200)
    utm_medium: str | None = Field(default=None, max_length=200)
    utm_campaign: str | None = Field(default=None, max_length=200)
    utm_content: str | None = Field(default=None, max_length=200)
    referrer: str | None = Field(default=None, max_length=500)


class StockItem(SQLModel, table=True):
    """One fridge batch of a household's kitchen (docs/household-design.md).
    Rewritten wholesale on every fridge write, so it carries no "added by"."""

    id: int | None = Field(default=None, primary_key=True)
    household_id: int = Field(foreign_key="household.id", index=True, ondelete="CASCADE")
    name: str = Field(index=True)
    quantity_grams: float = Field(ge=0)
    need_to_use: bool = Field(default=False, index=True)
    expiration_date: date | None = Field(default=None, index=True)
    # What expiration_date is: "use_by" or "best_before" printed on the pack, or
    # "estimated_table" / "estimated_ai", our guess (docs/food-storage-design.md).
    # NULL is legacy or unknown, and every check treats it as use_by. A loose str
    # like WasteRecord.reason; StockItemDTO's Literal stops anything else.
    date_kind: str | None = Field(default=None)
    # The unit the user sees and types: "g", "ml" (the grams number, 1 ml = 1 g)
    # or "ks" (quantity_grams / piece_grams pieces). Display only: quantity_grams
    # stays the stored amount and the only thing any calculation reads. A loose
    # str like date_kind; StockItemDTO's Literal stops anything else.
    unit: str = Field(default="g", sa_column_kwargs={"server_default": "g"}, nullable=False)
    # Grams of one piece, set only when unit is "ks" (StockItemDTO checks it).
    piece_grams: float | None = Field(default=None)
    # The day the pack was opened (docs/opened-packs.md). NULL is a closed pack,
    # or a food that keeps as long either way. expiration_date is already the
    # shorter one an open pack has.
    opened_on: date | None = Field(default=None)
    # Grams of one pack of this row, when a scan read it: 2 x 100 g is 200 g with
    # 100 here. NULL is not known, and the size is guessed (opened_packs.py).
    pack_grams: float | None = Field(default=None)


class WasteRecord(SQLModel, table=True):
    """One user-declared disposition of food that left the fridge: eaten, or
    thrown out.

    ⚠️ WRITE-ONLY TODAY — nothing in the app reads this table except the
    user's own data export (GDPR Art. 15), which consumes no signal. That is
    deliberate, not an unfinished half: the value of the signal is the TIME
    SERIES, and a time series cannot be backfilled. Waiting for a reader before
    capturing would mean the reader ships with an empty history. The intended
    consumers are portion sizing, shopping-list suggestions, and calibrating the
    scan estimates, the LLM's ``shelf_life_days`` guess from receipt_scan and
    the FoodKeeper table (neither has a feedback loop today).

    If nothing consumes it within a couple of months, delete the table — a
    write-only table nobody ever reads is cost with no payoff, and that
    judgement is the whole reason this warning is written down.

    Deliberately NOT an aggregate or a counter on User: an aggregate throws away
    the per-item detail (which ingredient, how much, how far past its date) that
    every intended consumer needs, and it cannot be recomputed once lost.

    No ORM back-relationship, following PantryStaple below: the write path is
    insert-only and nothing loads these through ``User``, so a relationship
    would be unused machinery. ``ondelete="CASCADE"`` is NOT optional — a bare
    user_id FK is exactly what wedged a deletion job in #337.
    """

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True, ondelete="CASCADE")
    name: str
    quantity_grams: float = Field(ge=0)
    # The item's expiration date at the moment it left the fridge, when it had
    # one. Kept rather than reduced to a "was expired" bool so the DISTANCE past
    # (or before) the date survives — that gap against created_at is the whole
    # shelf-life calibration signal.
    expiration_date: date | None = Field(default=None)
    # The item's StockItem.date_kind when it left, so the storage table can later
    # be checked against still_fine and thrown_out by kind (the design's "Later").
    # NULL for rows from before it existed, and for unknown kinds.
    date_kind: str | None = Field(default=None)
    # "thrown_out" | "eaten" | "still_fine". Loose str, not an enum column, so a
    # further disposition needs no migration — the same choice FeedbackReport.status
    # and AccessRequest.status made, and "still_fine" is that bet already paying
    # off once. Constrained to the known set by a Literal at the API boundary,
    # which is where untrusted input is actually stopped.
    #
    # NOTE "still_fine" is NOT waste: the item reached its expiry date and the
    # user kept it. Those rows are the DENOMINATOR — a count of binned items
    # alone has no base rate to compare against. Any query that sums "waste"
    # must therefore filter on reason, not just count rows for a user.
    reason: str
    # "fridge_delete" | "finish_plan" — which surface captured the answer.
    # Same loose-str reasoning as `reason`.
    source: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False
    )

    # Indexed on user_id ONLY (via the FK above). Every other column is
    # unindexed on purpose: with no reader there is no query plan to serve, and
    # a speculative index is write cost paid for a query nobody has written yet.
    # Add them alongside the first consumer, when its access pattern is known.


class PantryStaple(SQLModel, table=True):
    """A household's "always have" staple (salt, oil, flour…). Its name is
    excluded from the generated shopping list AT GENERATION TIME, so staples stop
    landing on every list.

    Deliberately a name-only collection, the StockItem shape minus the stock
    fields, because a staple is a membership set, not inventory (no quantity, no
    expiry). No ORM back-relationship: the write path is delete-all-then-insert.
    The service dedups case-insensitively on that write, and the unique index
    below holds it once two members can write the same list.

    This is the table that shipped with a bare FK and no ondelete, which is what
    wedged a deletion job in #337."""
    id: int | None = Field(default=None, primary_key=True)
    household_id: int = Field(foreign_key="household.id", index=True, ondelete="CASCADE")
    name: str = Field(index=True)

    __table_args__ = (
        Index(
            "uq_pantrystaple_household_name",
            "household_id",
            text("lower(name)"),
            unique=True,
        ),
    )


# Columns the database still has and no model maps any more. Dropping a column
# takes two deploys: while a deploy starts the new backend the old one keeps
# serving, and SQLModel selects every mapped column, so a column dropped in the
# same deploy that unmaps it 500s the old backend's queries. So a column is
# unmapped and listed here first, and a migration in a later PR drops it and
# takes it out of here. alembic/env.py keeps autogenerate from dropping it early,
# and tests/test_schema_matches_migrations.py from reading it as drift. Each must
# be NOT NULL with a server default, or nullable: the new code's INSERTs leave
# it out.
RETIRED_COLUMNS: frozenset[tuple[str, str]] = frozenset()


class MealPlan(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    household_id: int = Field(foreign_key="household.id", index=True, ondelete="CASCADE")
    # Who generated it: drafts are per member, and the admin funnel counts by
    # person. SET NULL, so a member's deletion leaves the shared plan in place.
    created_by_user_id: int | None = Field(
        default=None, foreign_key="user.id", index=True, ondelete="SET NULL"
    )
    # Who last un-confirmed it, if anyone did: while it is a draft they hold it
    # along with its creator (app.services.kitchen.visible_to). Beside
    # created_by_user_id, never in its place: a withdrawal of health consent
    # finds a person's plans through that one.
    unconfirmed_by_user_id: int | None = Field(
        default=None, foreign_key="user.id", index=True, ondelete="SET NULL"
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
    )
    days: int
    meals_per_day: int
    people_count: int

    # Calendar scheduling: the real-world date the plan's Day 1 falls on. Day N
    # (1-based, MealEntry.day_index) maps to start_date + (N - 1). NULL =
    # unscheduled — every legacy plan backfills to NULL, and the frontend renders
    # those by positional day index exactly as before. The API stamps it onto
    # MealPlanResponse from this column on every read, the same pattern as
    # plan_id: whatever placeholder sits in the serialized response_json is
    # always overwritten from here, so this column stays the single source of
    # truth (no authoritative second copy to drift).
    start_date: date | None = Field(default=None)

    # "planned" = the classic multi-day plan flow; "cook_now" = a one-shot
    # single-recipe cook (Phase 4). Kept as a plain str (not an enum column)
    # because future kinds are plausible and loose str avoids a migration
    # round-trip. The value is validated at the API layer.
    kind: str = Field(
        default="planned",
        sa_column_kwargs={"server_default": "planned"},
        nullable=False,
    )

    # For simplicity, we persist the raw request/response as JSON blobs.
    request_json: str  # store MealPlanRequest.model_dump_json()
    response_json: str  # store MealPlanResponse.model_dump_json()
    confirmed_at: datetime | None = Field(default=None)
    finished_at: datetime | None = Field(default=None)
    stock_after_json: str | None = Field(default=None)

    __table_args__ = (
        # Partial composite index matching the plan-catalog query (list_plans):
        # WHERE household_id = ? AND confirmed_at IS NOT NULL AND kind = 'planned'
        # ORDER BY created_at DESC. Postgres scans it backward for the DESC order.
        Index(
            "ix_mealplan_catalog",
            "household_id",
            "created_at",
            postgresql_where=text("confirmed_at IS NOT NULL AND kind = 'planned'"),
        ),
        # Target of MealEntry's composite FK, which pins an entry to its plan's
        # household.
        UniqueConstraint("id", "household_id", name="uq_mealplan_id_household_id"),
    )

class MealEntry(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    # Always the plan's household: the composite FK below makes an entry in
    # another household than its plan impossible, and ON UPDATE CASCADE moves
    # the entries when a plan moves (a join). No FK of its own to household: the
    # plan's cascade is the one path a household delete takes to these rows.
    # Every kitchen query filters on it.
    household_id: int = Field(index=True)
    # CASCADE is load-bearing, not cosmetic: deleting a household fires one
    # cascade statement per referencing FK, in an order that depends on
    # constraint OIDs. If the plan FK were NO ACTION, the mealplan cascade's RI
    # check could run while these rows still exist -> IntegrityError,
    # non-deterministically.
    meal_plan_id: int = Field(index=True)
    day_index: int = Field(description="Which day of the plan this meal belongs to (1-based).")
    meal_index: int = Field(description="Index of the meal within the day (1-based).")
    name: str = Field(index=True)
    # Loose str at the DB layer: the values are validated via
    # PlannedMeal.meal_type (MealType enum).
    meal_type: str = Field(index=True)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC)
    )
    cooked_at: datetime | None = Field(default=None)
    # Cookbook membership: starring a meal sets this True and triggers embedding
    # generation; un-starring clears both. Replaces the legacy 1–5 rating column —
    # we lost the granularity intentionally to keep the cookbook UX a single bit.
    #
    # No standalone index here: the composite (household_id, is_favorite)
    # index in __table_args__ covers every hot path (cookbook list, count, RAG
    # threshold check).
    is_favorite: bool = Field(
        default=False,
        sa_column=Column(Boolean, nullable=False, server_default="false"),
    )
    # Keep details as JSON for now (ingredients, steps, etc.)
    meal_json: str = Field(
        description="Full PlannedMeal JSON (ingredients, steps, etc.)."
    )

    # What the meal took from the fridge when it was cooked: JSON
    # list[ConsumedBatch], so an uncook puts back exactly that. Until it is
    # cooked it says nothing ("[]"; NULL or an old list on finished plans from
    # before 2026-12-27, when confirming took the food).
    consumed_snapshot_json: str | None = Field(
        default=None, sa_column=Column(Text, nullable=True)
    )

    # --- Leftover projection (see app/services/leftovers.py) ---
    #
    # Derived from PlannedMeal.leftover_of in response_json, which stays
    # canonical; these columns are recomputed by persist_meal_entries on every
    # (re-)confirm. Denormalized here because meal_json is an opaque `str`, not
    # JSONB — nothing inside it is SQL-queryable, and the calendar endpoint
    # reads plain columns precisely so it never has to parse (and risk a
    # ValidationError 500 on) every blob in a 92-day window.
    #
    # 1-BASED, matching day_index/meal_index on this table — NOT the 0-based
    # LeftoverRef in the blob. Cross only via plan_service._ref_to_entry_coords.
    #
    # Intentionally no FK: these rows are bulk-deleted on unconfirm and
    # re-minted on re-confirm, so entry ids aren't stable enough to reference.
    # NULL on every existing row and on any non-leftover meal.
    leftover_of_day_index: int | None = Field(default=None)
    leftover_of_meal_index: int | None = Field(default=None)
    # Denormalized source name so the calendar and plan lists can show
    # provenance with no extra query and no blob parsing. Also the identity
    # check that detects a link silently retargeted by regeneration — which
    # never goes out of bounds, so a bounds check alone would not catch it.
    leftover_source_name: str | None = Field(default=None)

    # What was left once the meal was cooked (app/services/rests.py): portions,
    # and the last day to eat them from the fridge, None in the freezer.
    rest_portions: int | None = Field(default=None)
    rest_until: date | None = Field(default=None)

    # RAG embedding — 384d from all-MiniLM-L6-v2, generated when is_favorite=True
    embedding: list[float] | None = Field(
        default=None, sa_column=Column(Vector(384), nullable=True)
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["meal_plan_id", "household_id"],
            ["mealplan.id", "mealplan.household_id"],
            ondelete="CASCADE",
            onupdate="CASCADE",
        ),
        Index("ix_mealentry_household_id_is_favorite", "household_id", "is_favorite"),
        Index(
            "ix_mealentry_embedding_hnsw",
            "embedding",
            postgresql_using="hnsw",
            postgresql_with={"m": 16, "ef_construction": 64},
            postgresql_ops={"embedding": "vector_cosine_ops"},
        ),
    )


class PlanHealth(SQLModel, table=True):
    """One contributor's diets, allergens and ingredients to avoid for one plan
    (docs/household-design.md, "Data model"). GDPR Art. 9 data, kept only
    under ``entered_by_user_id``'s current consent (app.services.health_consent).

    A plan's stored request keeps these four fields EMPTY and names its
    contributors in ``health_contributors``; readers rebuild the request from
    these rows. ``subject_user_id`` is the member the row describes,
    ``subject_person_id`` the person without an account; with neither, it was
    typed for this plan only. Both user FKs CASCADE: the data goes with the
    member.
    """

    id: int | None = Field(default=None, primary_key=True)
    meal_plan_id: int = Field(foreign_key="mealplan.id", index=True, ondelete="CASCADE")
    entered_by_user_id: int = Field(foreign_key="user.id", index=True, ondelete="CASCADE")
    subject_user_id: int | None = Field(
        default=None, foreign_key="user.id", index=True, ondelete="CASCADE"
    )
    # The saved person without an account this row is about (householdperson.id).
    # No foreign key on purpose: a cascade would take the row with the person and
    # nobody would notice the lost allergy, and SET NULL would turn it into an
    # entry typed for this plan. An id that finds nobody says what happened.
    # Negative: a baby nobody chose (health_consent.HealthEntry).
    subject_person_id: int | None = Field(default=None)
    # As the request validator leaves them: diet_types reconciled from the
    # legacy diet_type, in the order typed (it drives the prompt and the screen).
    diet_types: list[str] = Field(sa_column=Column(JSONB, nullable=False))
    allergens: list[str] = Field(sa_column=Column(JSONB, nullable=False))
    avoid_ingredients: list[str] = Field(sa_column=Column(JSONB, nullable=False))
    # Those of the allergens of which even traces matter. Never screened, nothing
    # shows them: the recipe and the shopping list say to read the label.
    # The default is for the release before this column, still running at the deploy.
    traces: list[str] = Field(
        default_factory=list, sa_column=Column(JSONB, nullable=False, server_default=text("'[]'::jsonb"))
    )


class HouseholdInvite(SQLModel, table=True):
    """A code that lets one address join a household (docs/household-design.md,
    "Join and leave"). No status columns: redeeming and revoking delete the row,
    so a code is single-use by construction, and the daily sweep deletes the
    expired ones, because a row holds a third party's address.

    The code unlocks a kitchen holding other people's allergy data, so only its
    sha256 is stored, and it is 256 bits, never a short human-friendly code.
    ``expires_at`` is TIMESTAMPTZ, declared rather than inferred, so comparing it
    with now() does not depend on the session's time zone.
    """

    id: int | None = Field(default=None, primary_key=True)
    household_id: int = Field(
        foreign_key="household.id", index=True, nullable=False, ondelete="CASCADE"
    )
    invited_normalized_email: str = Field(nullable=False)
    token_hash: str = Field(
        sa_column=Column(String(64), unique=True, index=True, nullable=False),
    )
    created_by_user_id: int = Field(
        foreign_key="user.id", index=True, nullable=False, ondelete="CASCADE"
    )
    expires_at: datetime = Field(
        sa_column=Column(DateTime(timezone=True), nullable=False, index=True),
    )


class DietaryProfile(SQLModel, table=True):
    """A person's saved diets, allergens and ingredients to avoid, which a
    shared household's plans are generated with (docs/household-design.md,
    "Data model"). GDPR Art. 9 data: written only under the person's current
    consent, deleted when they withdraw it (health_consent.withdraw) and with
    the account (CASCADE). One row per person. No relationship on User, like
    the kitchen tables: nothing loads it along with the user by accident.
    """

    user_id: int = Field(
        sa_column=Column(
            Integer,
            ForeignKey("user.id", ondelete="CASCADE"),
            primary_key=True,
            autoincrement=False,
        )
    )
    # As DietaryProfileBody validated them: order kept, duplicates dropped.
    diet_types: list[str] = Field(sa_column=Column(JSONB, nullable=False))
    allergens: list[str] = Field(sa_column=Column(JSONB, nullable=False))
    avoid_ingredients: list[str] = Field(sa_column=Column(JSONB, nullable=False))
    traces: list[str] = Field(  # as PlanHealth.traces
        default_factory=list, sa_column=Column(JSONB, nullable=False, server_default=text("'[]'::jsonb"))
    )
    updated_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        nullable=False,
    )


class HouseholdPerson(SQLModel, table=True):
    """Somebody a household cooks for who has no account: a child, a
    grandparent, a guest (docs/who-we-cook-for.md, "Data"). The name is seen by
    the members only and never goes to a model or a log. What they must avoid is
    in PersonDiet, because that is health data under somebody's consent and this
    row is not.
    """

    id: int | None = Field(default=None, primary_key=True)
    household_id: int = Field(
        foreign_key="household.id", index=True, nullable=False, ondelete="CASCADE"
    )
    name: str = Field(sa_column=Column(String(30), nullable=False))
    # The first day of a child's month of birth, NULL for an adult.
    born: date | None = Field(default=None)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        nullable=False,
    )


class PersonDiet(SQLModel, table=True):
    """What a HouseholdPerson must avoid. GDPR Art. 9 data under the current
    consent of ``entered_by_user_id``, and gone with that account (CASCADE).

    No row means nobody has said, which is not "nothing to avoid": that is a row
    with three empty lists. ``vouched_at`` is when whoever saved it ticked that
    they are the parent or guardian, or that the person agreed.
    """

    person_id: int = Field(
        sa_column=Column(
            Integer,
            ForeignKey("householdperson.id", ondelete="CASCADE"),
            primary_key=True,
            autoincrement=False,
        )
    )
    entered_by_user_id: int = Field(foreign_key="user.id", index=True, ondelete="CASCADE")
    vouched_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        nullable=False,
    )
    # As PersonDietBody validated them: order kept, duplicates dropped.
    diet_types: list[str] = Field(sa_column=Column(JSONB, nullable=False))
    allergens: list[str] = Field(sa_column=Column(JSONB, nullable=False))
    avoid_ingredients: list[str] = Field(sa_column=Column(JSONB, nullable=False))
    traces: list[str] = Field(  # as PlanHealth.traces
        default_factory=list, sa_column=Column(JSONB, nullable=False, server_default=text("'[]'::jsonb"))
    )
    # Every save sends back the one it started from (services.people.save_diet).
    updated_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        nullable=False,
    )


class MachineGeneration(SQLModel, table=True):
    """Append-only record of a raw machine/LLM/OCR output, captured at
    generation time BEFORE any user edits.

    Paired with MachineCorrection rows (via ``generation_id``) to reconstruct
    the machine-output → user-correction delta for offline quality analysis.
    Capturing every generation — not just edited ones — also yields an
    "accepted as-is" signal for free (a generation with no linked corrections).

    Best-effort telemetry: it shares the user action's transaction (so it's
    only persisted if that action commits — no phantom rows), but a failed
    write here must never surface to the user. See app.services.telemetry.
    """

    id: int | None = Field(default=None, primary_key=True)
    # CASCADE: telemetry is scoped to a user; when the user goes
    # their signal goes with them.
    user_id: int = Field(
        foreign_key="user.id", index=True, nullable=False, ondelete="CASCADE"
    )
    # Which flow produced this: "meal_plan" | "single_recipe" | "receipt_scan"
    # | "regenerate" | "add_meal" | "missing_ingredient". Loose str (not an enum column) so new surfaces need no
    # migration; the value is set from a server-side constant set (never user
    # input) — see telemetry.GENERATION_SURFACES.
    surface: str = Field(index=True, nullable=False)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), index=True, nullable=False),
    )
    # Loose link to the owning plan when the surface has one (meal_plan,
    # regenerate); NULL for plan-less surfaces (receipt_scan, single_recipe).
    # SET NULL, not CASCADE: deleting a plan must not destroy the durable
    # learning signal — the generation↔correction link and user_id survive.
    meal_plan_id: int | None = Field(
        default=None, foreign_key="mealplan.id", index=True, ondelete="SET NULL"
    )
    # The inputs that produced the output (request params / prompt inputs),
    # JSON. NULL when not meaningfully captured.
    request_json: str | None = Field(default=None)
    # The pristine machine output, JSON. The core signal.
    output_json: str = Field(nullable=False)


class LlmUsage(SQLModel, table=True):
    """Per-call LLM token usage, captured at call time. One row per model a
    non-mock LLM call reached that answered at all: the one that succeeded, and
    any that answered and then failed before the chain moved on.

    Best-effort telemetry: it rides the user action's transaction, or its own
    when the action failed, and a failed write never surfaces to the user. See
    app.services.token_usage.
    ``surface``/``provider``/``model`` are server-controlled (``surface`` is a
    constant; ``provider``/``model`` come from our LLM_MODELS config), but the
    token counts are **provider-supplied, not server-controlled** — they're
    clamped in app.llm.usage._as_int to fit the int32 columns. That clamp is load-bearing,
    not belt-and-suspenders: it's the only thing stopping a malformed provider
    count from raising at flush and poisoning the caller's (on the plan paths,
    unguarded) transaction.

    ``total_tokens`` is stored as its own column, not derived: providers count
    reasoning/"thinking" tokens that are billed but excluded from prompt+
    completion (e.g. Gemini 2.5's total ≫ prompt+candidates), so total is the
    billing-relevant figure.

    Scope — this is a **lower bound on billed spend, not exact billing**:
    * A request that raises has its calls recorded too (record_failed_usage),
      with no ``meal_plan_id``. One killed with the process does not.
    * A row sums every request instructor made to its model, the re-asks after
      invalid output included. A request cut mid-flight (timeout, attempt cap)
      never returned its usage, so it is billed but not captured.
    Good enough for cost trends / relative per-user & per-surface comparison;
    reconcile against the provider's own billing for exact figures.
    """

    id: int | None = Field(default=None, primary_key=True)
    # SET NULL: the household's allowance still counts what a deleted member spent.
    user_id: int | None = Field(
        default=None, foreign_key="user.id", index=True, ondelete="SET NULL"
    )
    # The household it was spent in, not the one the person is in today. CASCADE:
    # a person alone takes the rows along. NULL once they joined
    # another household, which does not pay for what they spent before.
    household_id: int | None = Field(
        default=None, foreign_key="household.id", ondelete="CASCADE"
    )
    # Which flow the call served: "meal_plan" | "single_recipe" | "receipt_scan"
    # | "regenerate" | "add_meal" | "missing_ingredient" | "food_lookup" (the nightly job,
    # which has no user). Loose str, server-set from token_usage.USAGE_SURFACES.
    surface: str = Field(index=True, nullable=False)
    # "gemini" | "openai" | "deepseek" | "anthropic".
    provider: str = Field(nullable=False)
    # The concrete model that served the call, e.g. "gemini-2.5-flash".
    model: str = Field(nullable=False)
    prompt_tokens: int = Field(nullable=False)
    completion_tokens: int = Field(nullable=False)
    total_tokens: int = Field(nullable=False)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), index=True, nullable=False),
    )
    # Loose link to the owning plan when the surface has one (meal_plan,
    # regenerate); NULL otherwise. SET NULL so deleting a plan doesn't destroy
    # the cost signal.
    meal_plan_id: int | None = Field(
        default=None, foreign_key="mealplan.id", index=True, ondelete="SET NULL"
    )

    __table_args__ = (
        # Serves the per-user windowed cost SUM behind the usage budget cap
        # (user_id AND created_at >= window); the single-column indexes don't.
        Index("ix_llmusage_user_created", "user_id", "created_at"),
        # The same sum over a household.
        Index("ix_llmusage_household_created", "household_id", "created_at"),
    )


class MachineCorrection(SQLModel, table=True):
    """Append-only record of a user editing/committing machine-generated
    content.

    Links to the MachineGeneration it derives from (``generation_id``) when the
    server can resolve one. One row per edit hop: replaying a target's rows
    ordered by ``created_at`` reconstructs the full edit chain, and the first
    hop's ``before_json`` is the pristine generation for that item.

    Best-effort telemetry with the same transactional semantics as
    MachineGeneration.
    """

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(
        foreign_key="user.id", index=True, nullable=False, ondelete="CASCADE"
    )
    # "meal_edit" | "recipe_cook" | "receipt_merge" | ... — see
    # telemetry.CORRECTION_SURFACES.
    surface: str = Field(index=True, nullable=False)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), index=True, nullable=False),
    )
    # CASCADE: a correction is meaningless once its generation is gone.
    generation_id: int | None = Field(
        default=None,
        foreign_key="machinegeneration.id",
        index=True,
        ondelete="CASCADE",
    )
    # SET NULL for the same reason as MachineGeneration.meal_plan_id.
    meal_plan_id: int | None = Field(
        default=None, foreign_key="mealplan.id", index=True, ondelete="SET NULL"
    )
    # Small structured coords (day/meal index, item counts, a short enum such as
    # receipt_merge's "via") for slicing without parsing the big blobs. JSONB so
    # it's queryable. Anything richer belongs in the JSON snapshots.
    context_json: dict[str, int | str] | None = Field(
        default=None, sa_column=Column(JSONB, nullable=True)
    )
    # Immediate pre-edit state (JSON) when the server has it (e.g. meal_edit
    # reads the old meal); NULL when only the committed version is available.
    before_json: str | None = Field(default=None)
    # What the user committed (JSON). The core signal.
    after_json: str = Field(nullable=False)


class SaleRecord(SQLModel, table=True):
    """One successful subscription payment, captured from the Stripe
    ``invoice.paid`` webhook. An append-only revenue ledger that powers VAT
    threshold tracking (EU €10k OSS cross-border-B2C; CZ 2M CZK turnover).

    Rows persist beyond the user (``ondelete="SET NULL"``): a deleted account
    (e.g. GDPR erasure) must not destroy the revenue/tax record.
    ``country`` + ``is_business`` are the categorisation axes; amounts are stored
    in the currency's minor unit exactly as Stripe reports them (no lossy FX at
    write time — conversion to CZK for the domestic threshold is done at read
    time with a configurable rate).
    """

    id: int | None = Field(default=None, primary_key=True)
    # Idempotency key: one row per Stripe invoice, so a webhook replay is a no-op
    # (the recorder checks for an existing row before inserting).
    stripe_invoice_id: str = Field(
        sa_column=Column(String, unique=True, index=True, nullable=False)
    )
    stripe_customer_id: str | None = Field(default=None, index=True)
    # SET NULL (not CASCADE): the sale outlives the user for tax record-keeping.
    user_id: int | None = Field(
        default=None, foreign_key="user.id", index=True, ondelete="SET NULL"
    )
    # Amount actually paid, in the currency's minor unit (e.g. euro cents), as
    # Stripe's invoice.amount_paid reports it. int is ample per invoice.
    amount_cents: int = Field(nullable=False)
    # ISO-4217, lowercase (Stripe's convention), e.g. "eur".
    currency: str = Field(nullable=False)
    # Billing country, ISO-3166-1 alpha-2 upper (e.g. "DE"), from the invoice's
    # customer address. NULL when Stripe supplied none. Drives EU-vs-CZ split.
    country: str | None = Field(default=None, index=True)
    # True when the customer supplied a (VAT) tax id → B2B, which is excluded
    # from the €10k cross-border B2C threshold.
    is_business: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )
    # Economic time of the sale (Stripe invoice paid time). Indexed for
    # rolling-window aggregation.
    occurred_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), index=True, nullable=False
    )


class SaleRefund(SQLModel, table=True):
    """One Stripe refund of a sale, captured from the ``refund.*`` webhooks, so
    the revenue totals and VAT bars net it out (see revenue_service).

    It nets against its ``SaleRecord`` by ``stripe_invoice_id``, joined at READ
    time and not by FK, so webhook order does not matter: a refund that lands
    before its ``invoice.paid`` counts once the sale arrives.

    No user or customer column on purpose: the person hangs off the sale, so the
    sale's anonymisation (``user_id`` ON DELETE SET NULL) covers this row too,
    and the row outlives the account like the sale does.
    """

    id: int | None = Field(default=None, primary_key=True)
    # Idempotency key: one row per Stripe refund, so a replay never nets twice.
    stripe_refund_id: str = Field(
        sa_column=Column(String, unique=True, index=True, nullable=False)
    )
    stripe_invoice_id: str = Field(index=True, nullable=False)
    # Refunded amount in the currency's minor unit, positive, as Stripe reports it.
    amount_cents: int = Field(nullable=False)
    # ISO-4217 lowercase, the refund's own (its amount is in it).
    currency: str = Field(nullable=False)
    # Stripe's refund status, mirrored from the latest event. "failed" and
    # "canceled" mean no money went back, so such a row stops counting.
    status: str | None = Field(default=None)
    # When the refund was made (Stripe's ``created``). A refund counts
    # in THIS period, not the sale's: that is how a VAT correction lands.
    occurred_at: datetime = Field(index=True, nullable=False)


class AppleTransaction(SQLModel, table=True):
    """One charge by Apple (a purchase or a renewal), as Apple signed it.

    The source for the books is Apple's monthly financial report; this ledger is
    what the report is checked against, and what says whose a charge was. Not a
    ``SaleRecord``: Apple is the seller, so these never count towards the VAT
    thresholds. Rows with ``environment`` "Sandbox" are free test purchases and
    not sales.

    A refund fills ``revoked_at`` on the row it is about; no row is ever deleted.
    What has no column (offer, renewal or first purchase, share of a partial
    refund) is in ``signed_payload``, which anyone can decode and check.
    """

    __table_args__ = (
        # The two App Stores number their transactions on their own.
        UniqueConstraint("environment", "transaction_id", name="uq_appletransaction_env_id"),
    )

    id: int | None = Field(default=None, primary_key=True)
    environment: str = Field(nullable=False)
    transaction_id: str = Field(nullable=False)
    # The same for every renewal of one subscription.
    original_transaction_id: str = Field(index=True, nullable=False)
    # SET NULL: the record outlives the account, like SaleRecord. NULL also when
    # no account of ours has the subscription.
    user_id: int | None = Field(
        default=None, foreign_key="user.id", index=True, ondelete="SET NULL"
    )
    product_id: str = Field(nullable=False)
    purchased_at: datetime = Field(index=True, nullable=False)
    # What the customer paid, tax included, in thousandths of the currency.
    price_milliunits: int | None = Field(
        default=None, sa_column=Column(BigInteger, nullable=True)
    )
    currency: str | None = Field(default=None)
    # The country of the App Store, ISO 3166-1 alpha-3.
    storefront: str | None = Field(default=None)
    revoked_at: datetime | None = Field(default=None)
    # When Apple signed the payload (ms since 1970): a newer one replaces it.
    signed_ms: int = Field(sa_column=Column(BigInteger, nullable=False))
    signed_payload: str = Field(sa_column=Column(Text, nullable=False))


class GoogleOrder(SQLModel, table=True):
    """One charge by Google Play (a purchase or a renewal), as its Orders API gives it.

    The source for the books is Google's monthly earnings report; this ledger is
    what the report is checked against, and what says whose a charge was. Not a
    ``SaleRecord``, for the reason ``AppleTransaction`` is not one. Rows with
    ``is_test`` are free test purchases and not sales.

    A refund fills ``refunded_*`` on the row it is about; no row is ever deleted.
    Money is in thousandths of ``currency``, as in ``AppleTransaction``.
    """

    id: int | None = Field(default=None, primary_key=True)
    # A renewal's ends in "..0", "..1" and so on.
    order_id: str = Field(unique=True, nullable=False)
    # The same for every renewal of one subscription.
    purchase_token: str | None = Field(default=None)
    # SET NULL: the record outlives the account, like SaleRecord. NULL also when
    # no account of ours has the subscription.
    user_id: int | None = Field(
        default=None, foreign_key="user.id", index=True, ondelete="SET NULL"
    )
    # The random id our app gave Google with the purchase (User.google_account_token).
    account_token: UUID | None = Field(default=None)
    is_test: bool = Field(default=False, nullable=False)
    product_id: str | None = Field(default=None)
    base_plan_id: str | None = Field(default=None)
    offer_id: str | None = Field(default=None)
    charged_at: datetime = Field(index=True, nullable=False)
    # The end of the period this charge paid for.
    paid_until: datetime | None = Field(default=None)
    # What the customer paid, tax included.
    total_milliunits: int = Field(sa_column=Column(BigInteger, nullable=False))
    tax_milliunits: int | None = Field(default=None, sa_column=Column(BigInteger, nullable=True))
    currency: str | None = Field(default=None)
    # What Google says is left for us, after the tax, its fee and refunds.
    revenue_milliunits: int | None = Field(
        default=None, sa_column=Column(BigInteger, nullable=True)
    )
    # ISO 3166-1 alpha-2. Google can have more of the address; we keep none of it.
    country: str | None = Field(default=None)
    # "google" or "developer", by the GoogleCountryRule for the country and the day.
    # NULL while no rule says.
    seller: str | None = Field(default=None)
    vat_payer: str | None = Field(default=None)
    # Google's word for it: PROCESSED, REFUNDED, PARTIALLY_REFUNDED and so on.
    state: str = Field(nullable=False)
    last_event_at: datetime | None = Field(default=None)
    refunded_milliunits: int = Field(
        default=0, sa_column=Column(BigInteger, nullable=False, server_default="0")
    )
    refunded_at: datetime | None = Field(default=None)
    # When we asked Google (ms since 1970): a later answer replaces an earlier one.
    asked_ms: int = Field(sa_column=Column(BigInteger, nullable=False))
    # The answer itself, as JSON, with the address cut down to the country.
    answer: str | None = Field(default=None, sa_column=Column(Text, nullable=True))


class GoogleCountryRule(SQLModel, table=True):
    """Who sells a subscription on Google Play in one country, and who pays its VAT.

    A rule holds from its day (Prague) until the next one for the same country. A
    country without one is a country we must not sell in: the owner is told when
    Google charges somebody there. Changed with app.scripts.google_books.
    """

    __table_args__ = (
        CheckConstraint("seller IN ('google', 'developer')", name="ck_googlecountryrule_seller"),
        CheckConstraint(
            "vat_payer IN ('google', 'developer')", name="ck_googlecountryrule_vat_payer"
        ),
    )

    # ISO 3166-1 alpha-2, so Greece is GR.
    country: str = Field(primary_key=True)
    valid_from: date = Field(primary_key=True)
    seller: str = Field(nullable=False)
    vat_payer: str = Field(nullable=False)


class GoogleReport(SQLModel, table=True):
    """One earnings report as downloaded from the Play Console. The books are made
    from it, so it is kept as it came, at least ten years, and nothing deletes it.

    A month has one, and another when Google corrects something: that one holds the
    corrected lines only. Read by app.services.google_books.
    """

    id: int | None = Field(default=None, primary_key=True)
    # The first day of the month the report is for. The file says which, not the
    # dates in it: they are in Pacific time and can fall into the next month.
    month: date = Field(index=True, nullable=False)
    # Of the text inside, so the same file never counts twice, zipped or not.
    sha256: str = Field(unique=True, nullable=False)
    content: bytes = Field(sa_column=Column(LargeBinary, nullable=False))
    imported_at: datetime = Field(nullable=False)


class GoogleReportLine(SQLModel, table=True):
    """One line of a GoogleReport. Nobody is named in it: an order id, the
    country and the postcode, as Google writes them (``row`` has every column)."""

    id: int | None = Field(default=None, primary_key=True)
    report_id: int | None = Field(
        default=None, foreign_key="googlereport.id", index=True, nullable=False
    )
    order_id: str | None = Field(default=None, index=True)
    # "Charge", "Google fee", "Tax" and so on, in Google's words.
    kind: str = Field(nullable=False)
    sold_on: date = Field(nullable=False)
    country: str | None = Field(default=None)
    currency: str = Field(nullable=False)
    amount: Decimal = Field(sa_column=Column(Numeric, nullable=False))
    fee_percent: Decimal | None = Field(default=None, sa_column=Column(Numeric, nullable=True))
    # Crowns for one unit of ``currency`` and the day the Czech National Bank set
    # it. NULL until the bank was asked.
    czk_rate: Decimal | None = Field(default=None, sa_column=Column(Numeric, nullable=True))
    rate_day: date | None = Field(default=None)
    row: str = Field(sa_column=Column(Text, nullable=False))


class GooglePayout(SQLModel, table=True):
    """Money Google sent for a month, typed in from the bank statement."""

    month: date = Field(primary_key=True)
    paid_on: date = Field(primary_key=True)
    currency: str = Field(primary_key=True)
    amount: Decimal = Field(sa_column=Column(Numeric, nullable=False))
    # Which Google company it came from.
    payer: str = Field(nullable=False)


class FeedbackReport(SQLModel, table=True):
    """One user-submitted bug report / feature request.

    Intake pipeline: a CHEAP regex/abuse gate (``core.feedback_gate``) rejects junk
    at submit time; the survivor is stored here as ``status="new"`` and — when
    ``feedback_llm_triage_enabled`` — an ADVISORY LLM triage (``services.
    feedback_triage``) fills the ``triage_*`` columns. An admin then moderates from
    the queue. **No money and no ticket are created here**: the €1 launch feedback
    credit + the private-repo GitHub issue are a later slice (6b), gated on a human
    admin *Accept*, NEVER on the LLM (untrusted input + a real reward = a
    prompt-injection/fraud surface, so the model only advises).

    ``kind`` / ``message`` / ``page`` are USER INPUT: length-bounded at the API
    layer, stored verbatim, only ever rendered as escaped React text on the admin
    dashboard, and — in ``feedback_triage`` — fed to the model under an explicit
    "treat this as data, not instructions" contract. The ``triage_*`` fields are
    MODEL OUTPUT, equally untrusted; nothing downstream acts on them automatically.

    ``user_id`` is ``ondelete="CASCADE"`` — a report carries no money/tax record (the
    credit lands on Stripe's ledger in 6b, not here), so it is safe to remove with
    the account, unlike ``SaleRecord``. ``reviewed_by_admin_id`` is a bare id with no
    FK so it survives a later admin deletion (cf. ``AdminAuditLog``).
    """

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(
        foreign_key="user.id", index=True, nullable=False, ondelete="CASCADE"
    )
    # The reporter's self-declared category: "bug" | "feature" | "other". Validated
    # at the API layer against a server-side set; advisory only (the LLM may
    # reclassify into triage_type). Loose str so a new category needs no migration.
    kind: str = Field(nullable=False)
    # The report body — user input, length-bounded at the API layer.
    message: str = Field(nullable=False)
    # Optional client-supplied context (the app view/route the user was on when they
    # reported). Untrusted, bounded at the API layer. NULL when not supplied.
    page: str | None = Field(default=None)
    # Optional user-attached screenshot, stored as base64 (no blob/object storage
    # exists in this app; a low-volume, admin-reviewed-only image doesn't justify
    # adding one). Content-type/size are validated at the API layer (FeedbackCreate),
    # not here. Both NULL when no screenshot was attached. Deliberately NOT sent to
    # services.feedback_ticket — see that module's PII note.
    screenshot_base64: str | None = Field(default=None)
    screenshot_content_type: str | None = Field(default=None)
    # FeedbackContext as JSON text (like triage_json): where on the screen the
    # report was made. Validated on the way in, re-validated on every read.
    context_json: str | None = Field(default=None)
    # The box in the form: Claude (Anthropic) may read the report and Anthropic may
    # train on it (GDPR Art. 6(1)(a), and Art. 9(2)(a) for health the text mentions).
    # Without it the report is never filed as a ticket (services.feedback_ticket).
    # created_at says when; the wording is ``feedback.aiConsent`` in the frontend.
    ai_consent: bool = Field(
        default=False, sa_column_kwargs={"server_default": "false"}, nullable=False
    )
    # Moderation lifecycle: "new" (unmoderated) | "reviewing" | "accepted" |
    # "rejected" | "spam". Loose str (not an enum column) so a new state needs no
    # migration; allowed transitions are enforced in the admin API. This tracks the
    # HUMAN decision only — advisory triage state is separate (triage_status below),
    # so a report stays "new" (in the admin queue) after auto-triage. "accepted" is
    # reserved for the money-moving 6b slice and is NOT settable by the 6a PATCH.
    status: str = Field(
        default="new", sa_column_kwargs={"server_default": "new"}, nullable=False, index=True
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), index=True, nullable=False
    )

    # --- Advisory LLM triage (services.feedback_triage). All nullable: absent until
    # triage runs and STAYS absent when the LLM is disabled/unavailable. NEVER
    # authorizes anything — a human Accept is the sole money/ticket trigger. ---
    # "pending" (scheduled) | "done" | "failed" | NULL (never attempted).
    triage_status: str | None = Field(default=None)
    triage_is_actionable: bool | None = Field(default=None)
    # The model's own classification, richer than user `kind`: e.g. "bug" |
    # "feature" | "question" | "spam" | "praise" | "other".
    triage_type: str | None = Field(default=None)
    triage_severity: str | None = Field(default=None)  # "low" | "medium" | "high"
    triage_title: str | None = Field(default=None)
    triage_summary: str | None = Field(default=None)
    # Full FeedbackTriage.model_dump_json() (title, summary, repro, dedupe_hint, …)
    # kept for the record so 6b ticket creation needs no second LLM call.
    triage_json: str | None = Field(default=None)

    # --- Moderation bookkeeping ---
    # Bare id, no FK (survives a later admin hard-delete — see class docstring).
    reviewed_by_admin_id: int | None = Field(default=None)
    reviewed_at: datetime | None = Field(default=None)
    # What the admin typed next to Accept: goes to the top of the ticket
    # (services.feedback_ticket). Kept here so a failed ticket can be retried.
    admin_comment: str | None = Field(default=None)

    # --- 6b: credit + ticket (set on admin ACCEPT only; NEVER by the LLM/triage) ---
    # The Stripe invoice-item credit ("Feedback reward" line) queued for this accepted
    # report, in minor units (e.g. 100 = €1). NULL = no credit granted. credit_granted_at
    # doubles as the
    # idempotency marker (a report is credited at most once) and feeds the per-user
    # rolling-window rate cap. Both stay NULL when the credit is disabled/ineligible/
    # capped, or the grant failed (retryable via a repeat Accept).
    credit_cents: int | None = Field(default=None)
    credit_granted_at: datetime | None = Field(default=None)
    # URL of the GitHub Issue opened for this report in the private tickets repo. NULL
    # when ticketing is unconfigured or the create failed (retryable). Never the raw
    # issue body — just the link.
    ticket_url: str | None = Field(default=None)


class HealthConsentEvent(SQLModel, table=True):
    """Append-only record of each grant and withdrawal of the health-data
    consent (see User.health_consent_at).

    GDPR Art. 7(1) puts the burden of proof on us: we must be able to show that
    a person consented, to which text, and when. The User columns only hold the
    current state and are cleared on withdrawal, which would erase the evidence
    for everything processed before it. CASCADE on user deletion: once the
    account and all its data are gone there is nothing left to justify.
    """

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(
        foreign_key="user.id", index=True, nullable=False, ondelete="CASCADE"
    )
    granted: bool = Field(nullable=False)  # False = withdrawn
    # The consent text version shown (grant) or held at withdrawal.
    version: str = Field(max_length=32, nullable=False)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False
    )


class BillingAlert(SQLModel, table=True):
    """Dedupe ledger for operator alert emails so the scheduled billing-alerts job
    sends each one exactly once. ``dedupe_key`` is unique — a job re-run (or an
    accidental overlapping run) can't double-send.

    Keys:
      threshold:<key>:<year>:<level>   e.g. "threshold:eu_oss:2026:80"
      vat_reminder:<year>-<month>      e.g. "vat_reminder:2026-07"
    """

    id: int | None = Field(default=None, primary_key=True)
    dedupe_key: str = Field(
        sa_column=Column(String, unique=True, index=True, nullable=False)
    )
    kind: str = Field(nullable=False)  # "threshold" | "vat_reminder"
    sent_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False
    )


class EmailCampaignSend(SQLModel, table=True):
    """One user's copy of one bulk notice email (``services/policy_notice``).

    The row is the idempotency key, and it is written BEFORE the send: the
    UNIQUE (campaign, user_id) constraint makes the claim atomic, so a re-run, a
    second admin, or the CLI racing the admin button can never mail anyone twice.
    ``sent_at`` stays NULL until Resend accepts the message; a failed send
    deletes its claim so the next run retries it. A process that dies between
    claim and send leaves a NULL row that is counted as "unconfirmed" and never
    retried automatically: that mail may or may not have gone out, and a
    duplicate is the outcome this table exists to rule out.

    Same claim ledger idea as BillingAlert, but per user, and claim-first because
    the recipient here is a customer rather than the operator.

    ``ondelete="CASCADE"``: an erased account takes its send history with it
    (and a bare user FK is what wedged a deletion job in #337).
    """

    # Mirrors uq_emailcampaignsend_campaign_user in migration email_campaign_01.
    __table_args__ = (
        UniqueConstraint("campaign", "user_id", name="uq_emailcampaignsend_campaign_user"),
    )

    id: int | None = Field(default=None, primary_key=True)
    # e.g. "policy-2026-11-01" (policy_notice.campaign_id).
    campaign: str = Field(nullable=False, max_length=64)
    user_id: int = Field(foreign_key="user.id", index=True, ondelete="CASCADE")
    claimed_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), nullable=False
    )
    # NULL = claimed but not confirmed sent (in flight, or the process died).
    sent_at: datetime | None = Field(default=None)


class PageStepCount(SQLModel, table=True):
    """How many times a day a step on our own pages happened (owner, Q88).

    Totals only, and that is the point: no IP address, user agent, time, page
    address or id of any kind, and nothing that points at an account. The
    privacy policy says so ("Which link brought you"), so a new column here is
    a change of that text first. Written only by services/page_steps.py.

    The key is the whole row but the count, so the first visit of a day inserts
    and every later one adds (INSERT ... ON CONFLICT).
    """

    day: date = Field(primary_key=True)  # Europe/Prague calendar day
    step: str = Field(primary_key=True, max_length=20)  # page_steps.Step
    locale: str = Field(primary_key=True, max_length=2)  # the page's language
    # "" when the link carried none, "other" when it was not in our shape.
    utm_source: str = Field(primary_key=True, max_length=64)
    utm_campaign: str = Field(primary_key=True, max_length=64)
    utm_content: str = Field(primary_key=True, max_length=64)
    count: int = Field(nullable=False)


class RuleCount(SQLModel, table=True):
    """How many times a day one of our rules caught something in an answer of the AI,
    and how long people waited for one. Totals only: no account, no food, no allergy. Written only by
    services/rule_counts.py, whose docstring says why."""

    day: date = Field(primary_key=True)  # UTC
    rule: str = Field(primary_key=True, max_length=30)  # rule_counts.Rule, or "seconds.meal_plan"
    count: int = Field(nullable=False)


class ProviderBill(SQLModel, table=True):
    """What an AI provider says a month cost so far, all keys of ours together
    (app.services.ai_costs). Typed in on the admin's Costs tab: Google has
    no API for it. What the app did not use of it are our own tests."""

    month: date = Field(primary_key=True)  # its first day
    provider: str = Field(primary_key=True, max_length=20)  # as LlmUsage.provider
    czk: Decimal = Field(sa_column=Column(Numeric(10, 2), nullable=False))
    read_on: date = Field(nullable=False)


class CostItem(SQLModel, table=True):
    """Something we pay for, as it leaves the account: once, every month or every
    year (app.services.costs). The AI is not here, it is counted from LlmUsage and
    ProviderBill, nor are the fees on payments: costs works those out."""

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(max_length=80, nullable=False)
    category: str = Field(max_length=20, nullable=False)  # costs.CostCategory
    every: str = Field(max_length=10, nullable=False)  # costs.Every
    czk: Decimal = Field(sa_column=Column(Numeric(10, 2), nullable=False))
    starts: date = Field(nullable=False)  # the first payment
    ends: date | None = Field(default=None)  # no payment after this day
    note: str = Field(default="", max_length=200, nullable=False)


class MoneyGoal(SQLModel, table=True):
    """The month the owner wants to be in profit by. One row, id 1, or none."""

    id: int = Field(default=1, primary_key=True, sa_column_kwargs={"autoincrement": False})
    in_profit_by: date = Field(nullable=False)  # its first day


class LearnedFood(SQLModel, table=True):
    """An ingredient name the reviewed nutrition table lacks, and the row of
    Ciqual a nightly job matched it to (services/learned_foods.py,
    docs/nutrition-design.md "Names matched by a nightly job").

    The name of a food and nothing about who cooks it: no account, household or
    plan, so there is nothing here to export or to delete with an account.

    ``food`` alone is in use. ``food`` and ``other_food``: the models chose two
    different foods, so neither is used until the weekly job or the owner
    settles it. Neither: nothing in the table fits; the row stops the name from
    being asked about every night and goes after NOTHING_FITS_DAYS.
    """

    __table_args__ = (UniqueConstraint("lang", "key", name="uq_learnedfood_lang_key"),)

    id: int | None = Field(default=None, primary_key=True)
    lang: str = Field(max_length=2)
    key: str = Field(max_length=200)  # as nutrition.missing_key gives it
    english: str = Field(max_length=200)
    food: str | None = Field(default=None, max_length=60)  # a nutrition_reference Food.id
    other_food: str | None = Field(default=None, max_length=60)
    checked_at: datetime = Field(default_factory=lambda: datetime.now(UTC), nullable=False)
    # Set once the models are done with the row for good: the owner was mailed
    # about it, he settled it, or both models said it is a food of its own.
    closed_at: datetime | None = Field(default=None)


class LearnedName(SQLModel, table=True):
    """A food name a scan read and our table lacks, or one the table changes and
    somebody answered about (services/food_names.py, docs/food-names.md).

    The name of a food and nothing about who bought it: no account, household or
    scan, so there is nothing here to export or to delete with an account. Nor does
    it say what was scanned together: no number that counts up, and only the month.
    """

    lang: str = Field(primary_key=True, max_length=2)
    name: str = Field(primary_key=True, max_length=100)  # lower case
    seen: int = Field(default=0, nullable=False, sa_column_kwargs={"server_default": "0"})
    good: int = Field(default=0, nullable=False, sa_column_kwargs={"server_default": "0"})
    bad: int = Field(default=0, nullable=False, sa_column_kwargs={"server_default": "0"})
    last_month: date = Field(nullable=False)  # of the last scan, its first day
    # The owner's word. Decided without a shelf name: it is no food.
    shelf: str | None = Field(default=None, max_length=100)
    decided_at: datetime | None = Field(default=None)


def _install_household_triggers(target: MetaData, connection: Connection, **kw: object) -> None:
    """After create_all has made every table: the test schema gets the same
    household triggers as a migrated database."""
    if connection.dialect.name == "postgresql":
        connection.exec_driver_sql(HOUSEHOLD_TRIGGERS_SQL)


event.listen(SQLModel.metadata, "after_create", _install_household_triggers)
