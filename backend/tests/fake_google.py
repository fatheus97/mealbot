"""A Google that answers like the real one: the Play Developer API, the login of
the service account and the keys its Pub/Sub tokens are signed with.

Only the HTTP calls are faked. The service account signs in, and a notification's
token is checked, by Google's own library.
"""

import json
import time
from base64 import b64encode
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from types import SimpleNamespace
from typing import cast
from urllib.parse import unquote
from uuid import UUID

import jwt
import pytest
import requests
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from app.core.config import settings
from app.services import google_play_service

PACKAGE = "com.example.mealbot"
PRODUCT = "mealbot"
MONTHLY = "monthly"
ANNUAL = "annual"
AUDIENCE = "https://example.com/push"
PUSHER = "push@example.iam.gserviceaccount.com"
TOKEN = "purchase-token/1"  # with a slash: it goes into an address
API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/"

type Payload = dict[str, object]


@lru_cache
def key(name: str) -> rsa.RSAPrivateKey:
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _private_pem(name: str) -> str:
    return key(name).private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()


def _public_pem(name: str) -> str:
    return key(name).public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode()


def bearer(
    signed_by: str = "google", alg: str = "RS256", **changes: object
) -> dict[str, str]:
    """The header Pub/Sub sends."""
    now = int(time.time())
    claims: Payload = {
        "iss": "https://accounts.google.com",
        "aud": AUDIENCE,
        "email": PUSHER,
        "email_verified": True,
        "sub": "1",
        "iat": now - 10,
        "exp": now + 3000,
    } | changes
    token = jwt.encode(claims, key(signed_by), algorithm="RS256", headers={"kid": "k1"})
    if alg != "RS256":  # says one thing and is signed with another
        head = b64encode(json.dumps({"alg": alg, "kid": "k1"}).encode()).decode().rstrip("=")
        token = ".".join([head, *token.split(".")[1:]])
    return {"Authorization": f"Bearer {token}"}


def about(notification: Payload, package: str = PACKAGE) -> Payload:
    """The body Pub/Sub sends."""
    data = {"version": "1.0", "packageName": package, "eventTimeMillis": "1"} | notification
    return {
        "message": {"data": b64encode(json.dumps(data).encode()).decode(), "messageId": "1"},
        "subscription": "projects/p/subscriptions/s",
    }


def renewed(token: str = TOKEN, kind: int = 2) -> Payload:
    return about({
        "subscriptionNotification": {
            "version": "1.0", "notificationType": kind, "purchaseToken": token
        }
    })


def voided(order: str = "GPA.1", token: str = TOKEN) -> Payload:
    return about({
        "voidedPurchaseNotification": {
            "purchaseToken": token, "orderId": order, "productType": 1, "refundType": 1
        }
    })


@dataclass
class FakeGoogle:
    """The purchases Google knows, and whether it answers."""

    purchases: dict[str, Payload] = field(default_factory=dict)
    error: Exception | None = None
    status: int | None = None
    ack_status: int | None = None
    reads: int = 0
    acknowledged: list[str] = field(default_factory=list)
    cancel_status: int | None = None
    cancelled: list[str] = field(default_factory=list)
    orders: dict[str, Payload] = field(default_factory=dict)
    order_status: int | None = None
    order_reads: list[str] = field(default_factory=list)
    key_requests: int = 0
    before_answer: Callable[[], None] | None = None

    def purchase(
        self,
        token: str = TOKEN,
        *,
        state: str = "ACTIVE",
        account: UUID | str | None = None,
        plan: str = MONTHLY,
        product: str = PRODUCT,
        ends_in: timedelta = timedelta(days=30),
        renews: bool = True,
        acknowledged: bool = False,
        test: bool = False,
        order: str = "GPA.1",
        **changes: object,
    ) -> str:
        """Put a purchase on Google's books and return its token."""
        now = datetime.now(UTC)
        payload: Payload = {
            "kind": "androidpublisher#subscriptionPurchaseV2",
            "startTime": now.isoformat(),
            "regionCode": "CZ",
            "subscriptionState": f"SUBSCRIPTION_STATE_{state}",
            "acknowledgementState": "ACKNOWLEDGEMENT_STATE_"
            + ("ACKNOWLEDGED" if acknowledged else "PENDING"),
            "lineItems": [{
                "productId": product,
                # Google writes nanoseconds.
                "expiryTime": (now + ends_in).strftime("%Y-%m-%dT%H:%M:%S.%f") + "789Z",
                "autoRenewingPlan": {"autoRenewEnabled": True} if renews else {},
                "offerDetails": {"basePlanId": plan},
                "latestSuccessfulOrderId": order,
            }],
        }
        self.orders.setdefault(order, {
            "orderId": order,
            "purchaseToken": token,
            "state": "PROCESSED",
            "createTime": now.isoformat(),
            "lastEventTime": now.isoformat(),
            "buyerAddress": {"buyerCountry": "CZ", "buyerPostcode": "110 00"},
            "total": {"currencyCode": "CZK", "units": "119", "nanos": 900000000},
            "tax": {"currencyCode": "CZK", "units": "20", "nanos": 810000000},
            "developerRevenueInBuyerCurrency": {"currencyCode": "CZK", "units": "84", "nanos": 230000000},
            "lineItems": [{"productId": product, "subscriptionDetails": {
                "basePlanId": plan, "offerId": "none-yet",
                "servicePeriodEndTime": (now + ends_in).isoformat(),
            }}],
            "orderHistory": {"processedEvent": {"eventTime": now.isoformat()}},
        })
        if account is not None:
            payload["externalAccountIdentifiers"] = {"obfuscatedExternalAccountId": str(account)}
        if test:
            payload["testPurchase"] = {}
        self.purchases[token] = payload | changes
        return token

    def ends_by_itself(self, token: str = TOKEN) -> None:
        """It was cancelled, here or by the customer."""
        self.purchases[token]["subscriptionState"] = "SUBSCRIPTION_STATE_CANCELED"
        for item in cast(list[Payload], self.purchases[token]["lineItems"]):
            item["autoRenewingPlan"] = {}

    def answer(
        self, _: requests.Session, method: str, url: str, **options: object
    ) -> requests.Response:
        assert options.get("timeout"), f"no timeout on {url}"
        response = requests.Response()
        response.status_code = 200
        response.headers["content-type"] = "application/json"
        body: object = {}
        if url == "https://oauth2.googleapis.com/token":
            body = {"access_token": "access", "expires_in": 3600, "token_type": "Bearer"}
        elif url == "https://www.googleapis.com/oauth2/v1/certs":
            self.key_requests += 1
            if self.error is not None:
                raise self.error
            body = {"k1": _public_pem("google")}
        else:
            assert url.startswith((f"{API}{PACKAGE}/purchases/", f"{API}{PACKAGE}/orders/")), url
            headers = options.get("headers")
            assert isinstance(headers, dict) and headers["authorization"] == "Bearer access"
            if self.error is not None:
                raise self.error
            path = url.removeprefix(f"{API}{PACKAGE}/purchases/")
            if "/orders/" in url:
                assert method == "GET"
                order_id = unquote(url.removeprefix(f"{API}{PACKAGE}/orders/"))
                self.order_reads.append(order_id)
                body = self.orders.get(order_id)
                response.status_code = self.order_status or (200 if body else 404)
            elif method == "GET":
                self.reads += 1
                if self.before_answer is not None:
                    self.before_answer()
                token = unquote(path.removeprefix("subscriptionsv2/tokens/"))
                body = self.purchases.get(token)
                response.status_code = self.status or (200 if body else 404)
            elif path.endswith(":cancel"):
                assert options.get("json") == {
                    "cancellationContext": {
                        "cancellationType": "DEVELOPER_REQUESTED_STOP_PAYMENTS"
                    }
                }
                token = unquote(
                    path.removeprefix("subscriptionsv2/tokens/").removesuffix(":cancel")
                )
                response.status_code = self.cancel_status or 200
                if response.status_code == 200:
                    self.cancelled.append(token)
                    self.ends_by_itself(token)
            else:
                token = unquote(
                    path.removeprefix(f"subscriptions/{PRODUCT}/tokens/")
                    .removesuffix(":acknowledge")
                )
                response.status_code = self.ack_status or 200
                if response.status_code == 200:
                    self.acknowledged.append(token)
                    self.purchases[token]["acknowledgementState"] = (
                        "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED"
                    )
        response._content = json.dumps(body).encode()
        return response


def steady_clock() -> SimpleNamespace:
    """For a module's ``time``: a container's clock is now and then set back, and then the later
    of two answers looks older, which both stores' services turn down."""
    start = time.time() - time.monotonic()
    return SimpleNamespace(time=lambda: start + time.monotonic())


def install(monkeypatch: pytest.MonkeyPatch) -> FakeGoogle:
    """Configure Google Play and answer for it."""
    fake = FakeGoogle()
    monkeypatch.setattr(google_play_service, "time", steady_clock())
    for name, value in {
        "billing_enabled": True,
        "google_play_package_name": PACKAGE,
        "google_play_product_id": PRODUCT,
        "google_play_base_plan_monthly": MONTHLY,
        "google_play_base_plan_annual": ANNUAL,
        "google_play_service_account": json.dumps({
            "type": "service_account",
            "client_email": "server@example.iam.gserviceaccount.com",
            "private_key_id": "p1",
            "private_key": _private_pem("server"),
            "token_uri": "https://oauth2.googleapis.com/token",
        }),
        "google_play_push_audience": AUDIENCE,
        "google_play_push_email": PUSHER,
        "google_play_test_user_id": None,
    }.items():
        monkeypatch.setattr(settings, name, value)
    monkeypatch.setattr(
        requests.Session,
        "request",
        lambda session, method, url, **options: fake.answer(session, method, url, **options),
    )
    google_play_service._credentials.cache_clear()
    return fake
