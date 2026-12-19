"""Schemas for the billing API."""

from typing import Literal

from pydantic import BaseModel, Field


class CheckoutRequest(BaseModel):
    """Body for POST /billing/checkout — which plan to subscribe to. Defaults to
    monthly so an empty/legacy body still works; annual is validated + only accepted
    when configured (the endpoint 400s otherwise)."""

    plan: Literal["monthly", "annual"] = "monthly"


class CheckoutConfirmRequest(BaseModel):
    """Body for POST /billing/checkout/confirm: the Checkout Session id Stripe put
    in the success URL. Comes from the address bar, so its shape is checked."""

    session_id: str = Field(pattern=r"^cs_[A-Za-z0-9_]{1,250}$")


class AppleTransactionRequest(BaseModel):
    """Body for POST /billing/apple/transaction: what StoreKit gave the app after
    a purchase or a restore (``VerificationResult.jwsRepresentation``). ``move``
    takes the subscription over from another account of ours; the app sends it
    only after the person confirmed that."""

    signed_transaction: str = Field(min_length=1, max_length=50_000)
    move: bool = False


class AppleNotification(BaseModel):
    """An App Store Server Notification, version 2, exactly as Apple posts it."""

    signedPayload: str = Field(min_length=1, max_length=200_000)


class BillingUrlResponse(BaseModel):
    """A redirect target — a Stripe Checkout or Customer Portal URL."""

    url: str


class WebhookAck(BaseModel):
    """Ack returned to Stripe or Apple after a webhook is received. A typed schema
    (not a bare dict) per the project's FastAPI rule; the body is informational,
    they only care about the 2xx status."""

    received: bool
