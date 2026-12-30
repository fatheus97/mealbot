"""Schemas for the self-service data export (GET /api/users/export).

Explicitly-picked fields, NOT a dump of the SQLModel table classes. Tempting as
``list[MealPlan]`` is, a table model auto-exports every column a future migration
adds, and two of these tables carry data that is *about* the user rather than
*theirs*: ``FeedbackReport`` holds advisory LLM triage output and the id of the
admin who moderated it. An export is a place to be deliberate about that, so the
field list is the contract and adding a column is a decision, not a default.

``JsonValue`` (Pydantic's recursive JSON union) rather than ``Any`` for the three
stored blobs — the plan request/response and per-meal detail live in the DB as
JSON *strings*, and re-parsing them makes the export readable instead of a wall
of escaped quotes. It stays a ``str`` when a legacy or truncated blob will not
parse: a data export must not 500 on one bad row.
"""
from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, JsonValue

from app.models.feedback_schemas import FeedbackContext
from app.models.plan_models import DietaryProfileRead
from app.models.user_schemas import UserRead


class ExportedPlan(BaseModel):
    """One meal plan. ``request``/``response`` are the stored generation blobs."""

    id: int
    kind: str
    created_at: datetime
    start_date: date | None
    days: int
    meals_per_day: int
    people_count: int
    confirmed_at: datetime | None
    finished_at: datetime | None
    request: JsonValue
    response: JsonValue


class ExportedMeal(BaseModel):
    """One meal inside a plan. ``is_favorite`` is cookbook membership."""

    id: int
    plan_id: int
    day_index: int
    meal_index: int
    name: str
    meal_type: str
    created_at: datetime
    cooked_at: datetime | None
    is_favorite: bool
    rest_portions: int | None
    rest_until: date | None
    detail: JsonValue


class ExportedFridgeItem(BaseModel):
    name: str
    quantity_grams: float
    need_to_use: bool
    expiration_date: date | None
    date_kind: str | None
    unit: str
    piece_grams: float | None
    opened_on: date | None
    pack_grams: float | None


class ExportedShoppingTick(BaseModel):
    """A line ticked off the household's shopping list: its name, lowercased, and
    the amount it showed when ticked."""

    name: str
    quantity_grams: float


class ExportedFeedback(BaseModel):
    """A bug report / feature request the user submitted.

    Their own words and their own attachment. The ``triage_*`` columns (model
    output) and ``reviewed_by_admin_id`` are deliberately absent — internal
    moderation state about the report, not the user's data.
    """

    kind: str
    message: str
    page: str | None
    status: str
    created_at: datetime
    screenshot_base64: str | None
    screenshot_content_type: str | None
    context: FeedbackContext | None = None  # where on the screen it was sent from
    ai_consent: bool  # whether they let Claude read it and Anthropic train on it


class ExportedInvoice(BaseModel):
    """A paid invoice, from the VAT ledger. Amounts are in the currency's minor
    unit exactly as Stripe reported them (no lossy FX at read time)."""

    stripe_invoice_id: str
    amount_cents: int
    currency: str
    country: str | None
    is_business: bool
    occurred_at: datetime


class ExportedRefund(BaseModel):
    """A refund of one of the invoices above, matched to it by
    ``stripe_invoice_id``. ``status`` is Stripe's: "failed" or "canceled" means
    no money went back."""

    stripe_refund_id: str
    stripe_invoice_id: str
    amount_cents: int
    currency: str
    status: str | None
    occurred_at: datetime


class ExportedApplePurchase(BaseModel):
    """The App Store subscription on this account, as Apple last reported it.

    ``account_token`` is the random id this account has at Apple. Every account
    has one; the rest is null without a purchase. The charges are in
    ``apple_transactions``."""

    account_token: UUID
    original_transaction_id: str | None
    product_id: str | None
    environment: str | None
    status: str | None
    expires_at: datetime | None
    auto_renew: bool
    reported_at: datetime | None


class ExportedGooglePurchase(BaseModel):
    """The Google Play subscription on this account, as Google last reported it.

    ``account_token`` is the random id this account has at Google. Every account
    has one; the rest is null without a purchase. The charges are in
    ``google_orders``."""

    account_token: UUID
    purchase_token: str | None
    base_plan_id: str | None
    test_purchase: bool
    status: str | None
    expires_at: datetime | None
    auto_renew: bool
    reported_at: datetime | None


class ExportedGoogleOrder(BaseModel):
    """One charge by Google Play. Google has the receipts; amounts are in thousandths
    of the currency."""

    order_id: str
    purchase_token: str | None
    account_token: UUID | None
    product_id: str | None
    base_plan_id: str | None
    offer_id: str | None
    test_purchase: bool
    charged_at: datetime
    paid_until: datetime | None
    total_milliunits: int
    tax_milliunits: int | None
    currency: str | None
    country: str | None
    state: str
    refunded_milliunits: int
    refunded_at: datetime | None


class ExportedAppleTransaction(BaseModel):
    """One charge by Apple. Apple is the seller and has the receipts; the price is
    in thousandths of the currency, as Apple reports it."""

    transaction_id: str
    product_id: str
    purchased_at: datetime
    price_milliunits: int | None
    currency: str | None
    storefront: str | None
    revoked_at: datetime | None
    # The confirmation as Apple signed it (a JWS), with everything else it says:
    # the subscription's number, an offer, the end of the paid period.
    signed_confirmation: str


class ExportedWasteRecord(BaseModel):
    """What happened to food that left the fridge, as the user declared it."""

    name: str
    quantity_grams: float
    expiration_date: date | None
    date_kind: str | None
    reason: str
    source: str
    created_at: datetime


class ExportedConsentEvent(BaseModel):
    """One grant (``granted``) or withdrawal of the consent to process diets,
    allergens and ingredients to avoid, with the consent text version."""

    granted: bool
    version: str
    created_at: datetime


class ExportedSignupAttribution(BaseModel):
    """Which campaign link brought this account (privacy policy: "Which link
    brought you"). Stored with the account at signup, so it is theirs to see."""

    utm_source: str | None
    utm_medium: str | None
    utm_campaign: str | None
    utm_content: str | None
    referrer: str | None


class ExportedAccount(BaseModel):
    """What we keep about the account itself and the profile does not show."""

    registered_at: datetime
    terms_version: str | None
    terms_accepted_at: datetime | None
    stripe_customer_id: str | None
    stripe_subscription_id: str | None


class ExportedPerson(BaseModel):
    """Somebody the household cooks for who has no account. ``diet`` is what this
    user saved about them; what another member saved is that member's to export."""

    name: str
    born: date | None
    created_at: datetime
    diet: DietaryProfileRead | None


class UserDataExport(BaseModel):
    """The whole export, as downloaded.

    ``excluded`` is part of the payload on purpose: an export that silently omits
    something reads as complete, and the privacy policy points at this file for
    what "a copy of your data" means. It names what is NOT here so the omission
    is visible to the person holding the file, not just to whoever wrote the code.
    """

    exported_at: datetime
    profile: UserRead
    account: ExportedAccount
    plans: list[ExportedPlan]
    meals: list[ExportedMeal]
    fridge: list[ExportedFridgeItem]
    pantry_staples: list[str]
    # The household's one shopping list's ticks (Q86); the list itself is
    # worked out from the plans, meals, fridge and staples above.
    shopping_ticks: list[ExportedShoppingTick]
    feedback_reports: list[ExportedFeedback]
    invoices: list[ExportedInvoice]
    refunds: list[ExportedRefund]
    apple_purchase: ExportedApplePurchase
    apple_transactions: list[ExportedAppleTransaction]
    google_purchase: ExportedGooglePurchase
    google_orders: list[ExportedGoogleOrder]
    health_consent_history: list[ExportedConsentEvent]
    # Null when the signup carried no campaign tags or referrer.
    signup_attribution: ExportedSignupAttribution | None
    waste_records: list[ExportedWasteRecord]
    # Saved diets, allergens and ingredients to avoid (shared households);
    # null when there is none.
    dietary_profile: DietaryProfileRead | None
    household_people: list[ExportedPerson]
    # Says that plans, meals, fridge and staples are shared; null when alone.
    shared_kitchen: str | None
    excluded: list[str]
