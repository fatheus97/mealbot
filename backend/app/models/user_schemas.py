from __future__ import annotations

import logging
import re
from datetime import datetime
from typing import TYPE_CHECKING, Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, ValidationError, ValidationInfo, field_validator
from sqlmodel import SQLModel

from app.core.config import settings
from app.core.i18n import Locale
from app.core.legal import CHANGE_SUMMARY, MATERIAL_CHANGE_VERSION, terms_notice_due
from app.core.meal_types import MealType
from app.models.plan_models import Tastes

if TYPE_CHECKING:
    from app.models.db_models import User
    from app.services.stripe_service import HouseholdAccess

logger = logging.getLogger(__name__)

# These are pure Pydantic/SQLModel schemas for API communication
# They do NOT have table=True because they aren't database tables

# Upper bound on default_day_layout length. Matches the per-plan MealPlanRequest
# slot cap planned for Phase 3 — keep the two in sync.
_MAX_LAYOUT_SLOTS = 8


def validate_password_complexity(v: str) -> str:
    """Shared complexity rule for any new password (registration + change).

    Length bounds live on the Field (min 8 / max 128); this enforces the
    character-class mix. Kept as a module function so UserCreate and
    PasswordChangeRequest can't drift apart on what counts as a valid password.
    """
    if not re.search(r"[A-Z]", v):
        raise ValueError("Password must contain at least one uppercase letter")
    if not re.search(r"[a-z]", v):
        raise ValueError("Password must contain at least one lowercase letter")
    if not re.search(r"\d", v):
        raise ValueError("Password must contain at least one digit")
    return v


class UserBase(SQLModel):
    email: EmailStr

_ATTRIBUTION_CAPS = {"referrer": 500}
_ATTRIBUTION_DEFAULT_CAP = 200


def _referrer_origin(v: str) -> str | None:
    """Only the referring site's scheme and host. Its path and query can carry
    an ad platform's per-click id (``?fbclid=``) or anything else the other
    site puts in its URLs, and the privacy policy promises we never store
    those with an account or request. The site is all attribution needs."""
    # .hostname and .port are lazy and raise too (a port of 99999 or "abc"),
    # so every read sits inside the guard: an error escaping this before-
    # validator would 422 a signup or an access request over a junk header.
    try:
        parts = urlsplit(v)
        host = parts.hostname
        port = parts.port
    except ValueError:
        return None
    if not parts.scheme or not host:
        return None
    if ":" in host:  # IPv6: .hostname drops the brackets the URL needs
        host = f"[{host}]"
    suffix = f":{port}" if port else ""
    return f"{parts.scheme.lower()}://{host}{suffix}"


def clean_attribution(v: object, field_name: str) -> str | None:
    """Trim, null out empties, normalise, then TRUNCATE to the column bound.
    Shared by every write that records first-touch attribution (a signup, an
    access request) so the two can never clean it differently.

    Truncation (not rejection) is deliberate: these come from the URL, so an
    over-long value must never 422 an otherwise-valid request, and it must fit
    the String(n) column or the INSERT would 500. That is why truncation comes
    LAST: lower-casing can lengthen a string (``"İ".lower()`` is two code
    points), so slicing first let a crafted tag overflow VARCHAR(200). NUL is
    dropped because Postgres rejects it in text. Non-strings are dropped
    defensively (a crafted body could send a list/number).

    The utm_* tags are lower-cased so ``Google`` and ``google`` don't fragment
    into separate funnel rows; the referrer is cut to its origin
    (``_referrer_origin``)."""
    if not isinstance(v, str):
        return None
    v = v.replace("\x00", "").strip()
    if not v:
        return None
    cleaned = _referrer_origin(v) if field_name == "referrer" else v.lower()
    if not cleaned:
        return None
    return cleaned[: _ATTRIBUTION_CAPS.get(field_name, _ATTRIBUTION_DEFAULT_CAP)]


def validate_terms_accepted(v: bool) -> bool:
    """Shared rule for every path where the user is present to consent.

    Required, not defaulted, and rejected when false. A default would let a
    client omit the field and still get a stamped acceptance row — which is the
    precise thing that makes the record worth nothing. Kept as a module function
    so the two self-registration schemas cannot drift on what counts as consent.
    """
    if not v:
        raise ValueError(
            "You must accept the Terms of Service and Privacy Policy to create an account"
        )
    return v


class Credentials(UserBase):
    """Email + password rules alone.

    Split out of ``UserCreate`` so the ``create_user`` CLI has something to
    validate against that does NOT demand consent. An operator creating an
    account cannot accept the Terms on the user's behalf, so requiring
    ``accept_terms`` on that path would only teach the operator to pass True —
    a lie dressed up as validation, against a row this deliberately leaves
    unstamped.
    """

    password: str = Field(min_length=8, max_length=128)

    @field_validator("password")
    @classmethod
    def password_complexity(cls, v: str) -> str:
        return validate_password_complexity(v)


class UserCreate(Credentials):
    # No default: an absent field is a 422, not a silent False and not a silent
    # True. See validate_terms_accepted.
    accept_terms: bool

    @field_validator("accept_terms")
    @classmethod
    def terms_accepted(cls, v: bool) -> bool:
        return validate_terms_accepted(v)

    # First-touch acquisition attribution from the landing URL. Optional so
    # existing clients and a direct (no-UTM) signup keep working. Attacker-
    # controllable, so cleaned in the validator below rather than trusted.
    utm_source: str | None = None
    utm_medium: str | None = None
    utm_campaign: str | None = None
    # Which ad or link variant (the marketing pipeline sets it per creative).
    utm_content: str | None = None
    referrer: str | None = None

    @field_validator(
        "utm_source", "utm_medium", "utm_campaign", "utm_content", "referrer", mode="before"
    )
    @classmethod
    def _clean_attribution(cls, v: object, info: ValidationInfo) -> str | None:
        """See clean_attribution."""
        return clean_attribution(v, info.field_name or "")


class InviteRedeem(BaseModel):
    """Body for POST /users/register-invite — the invitee's self-registration.

    The invite ``token`` carries the entitlement (comp, and the right to register
    at all while public registration is closed); the invitee supplies their own
    ``email`` + ``password``. Same complexity rule as normal registration, reused
    so the two can't drift. No comp/admin flags here on purpose — those are read
    from the token server-side, never trusted from this body.
    """

    token: str = Field(min_length=1, max_length=512)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    # An invitee is a first-time user creating their own account, exactly like
    # /users/register — the invite grants the right to register, not consent to
    # the Terms on their behalf.
    accept_terms: bool

    @field_validator("password")
    @classmethod
    def _password_complexity(cls, v: str) -> str:
        return validate_password_complexity(v)

    @field_validator("accept_terms")
    @classmethod
    def _terms_accepted(cls, v: bool) -> bool:
        return validate_terms_accepted(v)


class EmailChangeRequest(BaseModel):
    """Body for POST /auth/email.

    Requires the current password for the same reason PasswordChangeRequest
    does, and then some: whoever controls the address on file can drive a
    password reset, so an email change is a takeover primitive if a stolen
    access token alone is enough to perform it.

    No complexity rule to share here — EmailStr is the whole validation, and the
    128 bound matches the `email` column's practical use (RFC 5321 caps a full
    address at 254; this is comfortably inside it and keeps a hostile body from
    turning into a giant INSERT).
    """

    current_password: str = Field(min_length=1, max_length=128)
    new_email: EmailStr = Field(max_length=128)


class PasswordChangeRequest(BaseModel):
    """Body for POST /auth/password. The current password is re-verified
    server-side (a stale/hijacked access token alone must not let an attacker
    change it), so it only needs a length bound, not the complexity rule."""

    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def new_password_complexity(cls, v: str) -> str:
        return validate_password_complexity(v)

class ForgotPasswordRequest(BaseModel):
    """Body for POST /auth/forgot-password.

    ``EmailStr`` rather than a bare ``str`` so obvious junk is rejected before
    it reaches the DB — note this is the one way the endpoint can answer
    differently for different inputs (422 on a malformed address), which is
    safe: it leaks that the string isn't an email, never whether it's a user.
    """

    email: EmailStr


class VerifyEmailRequest(BaseModel):
    """Body for POST /auth/verify-email. Bounded like ResetPasswordRequest —
    the token is a 32-byte urlsafe string, so anything near the cap is junk."""

    token: str = Field(min_length=1, max_length=512)


class ResetPasswordRequest(BaseModel):
    """Body for POST /auth/reset-password.

    Possession of the emailed token stands in for the current password, so the
    full complexity rule applies here (unlike PasswordChangeRequest, where
    re-verifying the old password carries that weight).
    """

    token: str = Field(min_length=1, max_length=512)
    new_password: str = Field(min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def new_password_complexity(cls, v: str) -> str:
        return validate_password_complexity(v)


class AccountDeleteRequest(BaseModel):
    """Body for POST /auth/delete-account.

    Password-only, like PasswordChangeRequest: re-verifying the current password
    is what stands between a stolen access token and a destroyed account, and the
    request carries nothing else the server should trust. No "type DELETE to
    confirm" field — the admin bulk path uses one because it acts on OTHER
    people's accounts and has no password to ask for; here the password IS the
    deliberate step, and a second one only teaches users to click through both.
    """

    current_password: str = Field(min_length=1, max_length=128)


class TermsUpdate(BaseModel):
    """A material change to the legal documents that this user has not accepted.

    Carries the summary in EVERY locale rather than one: the person can switch
    the app's language while the banner is up, and it has to follow.
    """

    version: str
    summary: dict[Locale, str]


class TermsAcceptRequest(BaseModel):
    """Body for POST /users/terms/accept: the version the banner SHOWED.

    The server records its own TERMS_VERSION and its own clock, never anything
    from here; this field only lets it refuse a tab that was loaded before a
    deploy and is showing a summary the server no longer stands behind.
    """

    version: str = Field(min_length=1, max_length=32)


class HealthConsentRequest(BaseModel):
    """Body for POST /users/health-consent: the consent text version the SPA
    SHOWED next to the checkbox. Compared, never stored: the server records its
    own HEALTH_CONSENT_VERSION, and a mismatch is a 409, not a consent."""

    version: str = Field(min_length=1, max_length=32)


class StoreSubscriptionRead(SQLModel):
    """A subscription bought through the App Store or Google Play, while it is
    live. It is managed and cancelled there, never here."""

    plan: Literal["monthly", "annual"] | None
    # End of the paid (or grace) period, also while a payment has failed.
    expires_at: datetime
    will_renew: bool
    # The store could not collect the renewal and is retrying; the customer has to
    # fix their payment method there.
    payment_failed: bool


class UserRead(UserBase):
    id: int
    country: str | None = None
    language: str
    measurement_system: str
    variability: str
    include_spices: bool
    track_snacks: bool
    show_pieces: bool
    show_nutrition: bool
    need_to_use_enabled: bool
    waste_tracking_enabled: bool
    onboarding_completed: bool
    is_admin: bool = False
    default_day_layout: list[MealType] | None = None
    tastes: Tastes | None = None
    questions_seen: int = 0
    # Billing: the raw mirrored fields drive the status banner; ``is_subscribed``
    # is the single server-computed entitlement the SPA gates paid UI on (so it
    # never has to re-derive billing_enabled / admin bypass rules).
    subscription_status: str = "none"
    current_period_end: datetime | None = None
    cancel_at_period_end: bool = False
    # The plan of the subscription on record, for the state line in Settings
    # ("Monthly, renews ..."); None before there is one. Display only: read by
    # is_annual(), the same test the monthly-only feedback credit applies.
    subscription_plan: Literal["monthly", "annual"] | None = None
    # One subscription covers a household, so it is true for all its members.
    is_subscribed: bool = False
    # The member whose access covers them besides their own, or instead of it.
    # Settings says so, and that one subscription is enough when both pay.
    household_access_email: str | None = None
    # That access goes on past the current period, theirs or a third member's.
    household_access_lasts: bool = False
    # Complimentary ("friendlist") access — the SPA hides subscription billing UI
    # for these users (their entitlement comes from comp, not a subscription),
    # unless a subscription of theirs still bills (see has_stripe_customer).
    is_comped: bool = False
    # A Stripe customer is on record, so POST /billing/portal can open (it 400s
    # without one). With a live subscription_status it tells a comped account
    # Stripe still charges, which gets a Portal button to cancel, from a status
    # with nothing behind it. A local read; the profile never calls Stripe.
    has_stripe_customer: bool = False
    # Gate B cancelled this user's trial, uncharged, because the card had already
    # had one on another account, and that subscription is still their current one.
    # Drives the SPA's "this card already had a free trial" banner.
    trial_refused: bool = False
    # Whether Checkout would offer them the free trial (Gate A), so the paywall
    # never promises a trial the checkout page will not show.
    trial_available: bool = True
    # It starts here with one tap and without a card, not on Checkout.
    trial_without_card: bool = False
    # Set while this account has a live App Store subscription.
    apple_subscription: StoreSubscriptionRead | None = None
    # For the iPhone app: the appAccountToken to buy with. Null means do not offer
    # a purchase (stripe_service.apple_purchase_token).
    apple_purchase_token: UUID | None = None
    # What to ask the App Store for, monthly first. Empty without the token.
    apple_product_ids: list[str] = []
    # The same three for Google Play and the Android app: the obfuscatedAccountId
    # to buy with, and the subscription with its base plans, monthly first.
    google_subscription: StoreSubscriptionRead | None = None
    google_account_token: UUID | None = None
    google_product_id: str | None = None
    google_base_plan_ids: list[str] = []
    # Whether the address has been confirmed. Drives the SPA's "confirm your
    # email" banner and its disabling of generation, exactly as is_subscribed
    # drives the paywall UI — so the 403 from require_verified_email stays a
    # backstop rather than the thing the UI has to react to.
    email_verified: bool = True
    # Set while the user has not accepted the latest MATERIAL change to the
    # Terms/Privacy Policy (app.core.legal); drives the SPA's TermsUpdateBanner.
    terms_update: TermsUpdate | None = None
    # Explicit consent to process diets, allergens and ingredients to avoid
    # (app.services.health_consent), to the CURRENT consent text. Drives the
    # checkbox next to Generate, so the 403 from require_health_consent stays a
    # backstop. ``health_consent_at`` is the consent on record, current or not:
    # Settings offers to withdraw whatever is recorded.
    health_consent: bool = False
    health_consent_at: datetime | None = None
    # Whether the feedback widget shows: feedback is on and the user is in the
    # FEEDBACK_AUDIENCE. The submit endpoint's 403 stays the backstop.
    can_send_feedback: bool = False


def user_to_read(
    u: User, access: HouseholdAccess, default_day_layout: list[MealType] | None = None
) -> UserRead:
    """Single mapping of a User row → UserRead, so every producer (profile,
    login) stays in sync when a field is added. Previously duplicated in
    api/user.py and api/auth.py, which is how `is_admin` was missed on the login
    response. ``access`` is their household's (stripe_service.household_access).
    Callers pass the already-sanitized ``default_day_layout`` (login
    responses omit it → None)."""
    # Local import: keeps the schemas layer free of a module-load dependency on
    # the services layer.
    from app.services import apple_service, google_play_service
    from app.services.feedback_intake import may_send_feedback
    from app.services.health_consent import has_health_consent
    from app.services.stripe_service import (
        apple_purchase_token,
        google_account_token,
        is_annual,
        trial_available,
    )

    assert u.id is not None  # always populated post-flush
    purchase_token = apple_purchase_token(u, access)
    product_ids = (settings.apple_product_id_monthly, settings.apple_product_id_annual)
    google_token = google_account_token(u, access)
    base_plan_ids = (
        settings.google_play_base_plan_monthly, settings.google_play_base_plan_annual
    )
    return UserRead(
        id=u.id,
        email=u.email,
        country=u.country,
        language=u.language,
        measurement_system=u.measurement_system,
        variability=u.variability,
        include_spices=u.include_spices,
        track_snacks=u.track_snacks,
        show_pieces=u.show_pieces,
        show_nutrition=u.show_nutrition,
        need_to_use_enabled=u.need_to_use_enabled,
        waste_tracking_enabled=u.waste_tracking_enabled,
        onboarding_completed=u.onboarding_completed,
        is_admin=u.is_admin,
        default_day_layout=default_day_layout,
        tastes=saved_tastes(u),
        questions_seen=u.questions_seen,
        subscription_status=u.subscription_status,
        current_period_end=u.current_period_end,
        cancel_at_period_end=u.cancel_at_period_end,
        subscription_plan=(
            None if u.subscription_price_id is None else "annual" if is_annual(u) else "monthly"
        ),
        is_subscribed=access.by is not None,
        household_access_email=None if access.other is None else access.other.email,
        household_access_lasts=access.other_lasts,
        is_comped=u.is_comped,
        # The portal endpoint's own test, so the button never offers a 400.
        has_stripe_customer=bool(u.stripe_customer_id),
        trial_refused=(
            u.trial_refused_subscription_id is not None
            and u.stripe_subscription_id == u.trial_refused_subscription_id
        ),
        trial_available=trial_available(access),
        trial_without_card=settings.trial_without_card,
        apple_subscription=(
            StoreSubscriptionRead(
                plan=apple_service.plan_of(u.apple_product_id),
                expires_at=u.apple_expires_at,
                will_renew=u.apple_auto_renew,
                payment_failed=u.apple_status != "active",
            )
            if u.apple_expires_at is not None and apple_service.is_live(u)
            else None
        ),
        apple_purchase_token=purchase_token,
        apple_product_ids=[p for p in product_ids if p] if purchase_token else [],
        google_subscription=(
            StoreSubscriptionRead(
                plan=google_play_service.plan_of(u.google_base_plan_id),
                expires_at=u.google_expires_at,
                will_renew=u.google_auto_renew,
                payment_failed=u.google_status not in ("active", "canceled"),
            )
            if u.google_expires_at is not None and google_play_service.is_live(u)
            else None
        ),
        google_account_token=google_token,
        google_product_id=settings.google_play_product_id if google_token else None,
        google_base_plan_ids=[p for p in base_plan_ids if p] if google_token else [],
        email_verified=u.email_verified_at is not None,
        terms_update=(
            TermsUpdate(version=MATERIAL_CHANGE_VERSION, summary=dict(CHANGE_SUMMARY))
            if terms_notice_due(u.terms_version)
            else None
        ),
        health_consent=has_health_consent(u),
        # Raw, even for an older consent text: Settings must offer withdrawal
        # of any consent on record, not only of a current one.
        health_consent_at=u.health_consent_at,
        can_send_feedback=settings.feedback_enabled and may_send_feedback(u, access),
    )


def saved_tastes(u: User) -> Tastes | None:
    """What ``u`` said they like to eat; None when they never did. A row nobody
    can read counts as never: the profile, and with it the app, must open."""
    try:
        return Tastes.model_validate(u.tastes) if u.tastes else None
    except ValidationError:
        logger.warning("Could not read the tastes of user %s", u.id)
        return None


class UserUpdate(SQLModel):
    country: str | None = None
    language: str | None = None
    measurement_system: str | None = None
    variability: str | None = None
    include_spices: bool | None = None
    track_snacks: bool | None = None
    show_pieces: bool | None = None
    show_nutrition: bool | None = None
    need_to_use_enabled: bool | None = None
    waste_tracking_enabled: bool | None = None
    onboarding_completed: bool | None = None
    # list[MealType] enforces the enum at the API boundary — unknown slot
    # names get a 422, never reach the DB. An empty list clears the stored
    # preference; None means "no change" (the common PATCH semantic).
    default_day_layout: list[MealType] | None = Field(
        default=None,
        max_length=_MAX_LAYOUT_SLOTS,
    )
    # Replaces all of it; one with nothing in it clears it.
    tastes: Tastes | None = None
    questions_seen: int | None = Field(default=None, ge=0, le=1000)

class MessageResponse(BaseModel):
    message: str


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)
