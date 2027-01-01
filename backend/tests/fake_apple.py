"""An App Store that signs like the real one, with a certificate chain of our own.

Only three things are faked: the root certificate we trust, the revocation check
(it would ask Apple about our made-up certificates) and the HTTP call to the App
Store Server API. Signature, chain, certificate purposes, bundle id, app id and
environment all go through Apple's own library.
"""

import json
from base64 import b64encode
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import NamedTuple
from uuid import UUID

import jwt
import pytest
import requests
from appstoreserverlibrary.signed_data_verifier import (
    VerificationException,
    VerificationStatus,
)
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from app.core.config import settings
from app.services import apple_service
from tests.fake_google import steady_clock

BUNDLE = "com.example.mealbot"
APP_ID = 1234567890
MONTHLY = "mealbot.monthly"
ANNUAL = "mealbot.annual"
DAY_MS = 86_400_000

# Apple marks the certificates that may sign App Store data with these.
_LEAF_OID = "1.2.840.113635.100.6.11.1"
_INTERMEDIATE_OID = "1.2.840.113635.100.6.2.1"


#: One clock for what Apple signs and for when we ask.
_CLOCK = steady_clock()


def now_ms() -> int:
    return int(_CLOCK.time() * 1000)


class Chain(NamedTuple):
    root: bytes
    x5c: list[str]
    key: ec.EllipticCurvePrivateKey


@lru_cache
def chain(name: str = "apple", *, marked: bool = True, days_left: int = 30) -> Chain:
    """A root, an intermediate and a signing certificate, a month old. ``marked=False``
    leaves out Apple's marks: a certificate Apple issued for some other purpose."""
    now = datetime.now(UTC)

    def certificate(
        subject: str,
        key: ec.EllipticCurvePrivateKey,
        issuer: str,
        issuer_key: ec.EllipticCurvePrivateKey,
        *,
        ca: bool,
        oid: str | None,
    ) -> x509.Certificate:
        builder = (
            x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, subject)]))
            .issuer_name(x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, issuer)]))
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=30))
            .not_valid_after(now + timedelta(days=days_left))
            .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
            .add_extension(
                x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False
            )
            .add_extension(
                x509.AuthorityKeyIdentifier.from_issuer_public_key(issuer_key.public_key()),
                critical=False,
            )
            .add_extension(
                x509.KeyUsage(
                    digital_signature=not ca, key_cert_sign=ca, crl_sign=ca,
                    content_commitment=False, key_encipherment=False, data_encipherment=False,
                    key_agreement=False, encipher_only=False, decipher_only=False,
                ),
                critical=True,
            )
        )
        if oid is not None and marked:
            builder = builder.add_extension(
                x509.UnrecognizedExtension(x509.ObjectIdentifier(oid), b"\x05\x00"), critical=False
            )
        return builder.sign(issuer_key, hashes.SHA256())

    root_key, middle_key, leaf_key = (ec.generate_private_key(ec.SECP256R1()) for _ in range(3))
    root, middle, leaf = (f"{name} {part}" for part in ("root", "middle", "leaf"))
    certificates = (
        certificate(leaf, leaf_key, middle, middle_key, ca=False, oid=_LEAF_OID),
        certificate(middle, middle_key, root, root_key, ca=True, oid=_INTERMEDIATE_OID),
        certificate(root, root_key, root, root_key, ca=True, oid=None),
    )
    der = [c.public_bytes(serialization.Encoding.DER) for c in certificates]
    return Chain(der[2], [b64encode(d).decode() for d in der], leaf_key)


type Payload = dict[str, object]


def sign(payload: Payload, by: Chain | None = None) -> str:
    by = by or chain()
    return jwt.encode(payload, by.key, algorithm="ES256", headers={"x5c": by.x5c})


@dataclass
class FakeApple:
    """The subscriptions Apple knows, and whether it answers."""

    subscriptions: dict[str, Payload] = field(default_factory=dict)
    api_error: type[requests.RequestException] | None = None
    api_status: int | None = None
    revocation_check_down: bool = False
    revocation_checks: int = 0
    api_calls: int = 0

    def transaction(self, otid: str = "1000", **changes: object) -> Payload:
        payload: Payload = {
            "originalTransactionId": otid,
            "transactionId": otid,
            "bundleId": BUNDLE,
            "productId": MONTHLY,
            "type": "Auto-Renewable Subscription",
            "purchaseDate": now_ms(),
            "expiresDate": now_ms() + 30 * DAY_MS,
            "environment": settings.apple_environment,
            "signedDate": now_ms(),
        }
        return {k: v for k, v in (payload | changes).items() if v is not None}

    def subscription(
        self,
        otid: str = "1000",
        *,
        status: int = 1,
        token: UUID | None = None,
        renews: bool = True,
        renews_as: str = MONTHLY,
        grace_until: int | None = None,
        **changes: object,
    ) -> Payload:
        """Put a subscription on Apple's books and return what Apple says of it:
        the ``data`` of a notification, and one item of the API's answer."""
        renewal: Payload = {
            "originalTransactionId": otid,
            "autoRenewStatus": int(renews),
            "autoRenewProductId": renews_as,
            "environment": changes.get("environment", settings.apple_environment),
            "signedDate": changes.get("signedDate", now_ms()),
        }
        if grace_until is not None:
            renewal["gracePeriodExpiresDate"] = grace_until
        transaction = self.transaction(
            otid, appAccountToken=None if token is None else str(token), **changes
        )
        self.subscriptions[otid] = {
            "status": status,
            "environment": changes.get("environment", settings.apple_environment),
            "originalTransactionId": otid,
            "signedTransactionInfo": sign(transaction),
            "signedRenewalInfo": sign(renewal),
        }
        return self.subscriptions[otid]

    def purchase(self, otid: str = "1000") -> str:
        """What StoreKit hands the app."""
        return str(self.subscriptions[otid]["signedTransactionInfo"])

    def notification(
        self, data: Payload | None, kind: str = "DID_RENEW", signed_ms: int | None = None
    ) -> str:
        about: Payload = {
            "bundleId": BUNDLE,
            "appAppleId": APP_ID,
            "environment": settings.apple_environment,
        } | (data or {})
        if about["environment"] == "Sandbox":
            del about["appAppleId"]  # the sandbox leaves it out
        return sign({
            "notificationType": kind,
            "notificationUUID": "n",
            "version": "2.0",
            "signedDate": signed_ms or now_ms(),
            "data": about,
        })

    def answer(self, method: str, url: str, **_: object) -> requests.Response:
        self.api_calls += 1
        if self.api_error is not None:
            raise self.api_error("down")
        known = self.subscriptions.get(url.rsplit("/", 1)[1])
        # Two App Stores that know nothing of each other.
        if known and (known["environment"] == "Sandbox") != ("storekit-sandbox" in url):
            known = None
        response = requests.Response()
        if self.api_status is not None:
            response.status_code = self.api_status
            return response
        response.status_code = 200 if known else 404
        response.headers["content-type"] = "application/json"
        response._content = json.dumps(
            {
                "environment": settings.apple_environment,
                "bundleId": BUNDLE,
                "data": [{"subscriptionGroupIdentifier": "g", "lastTransactions": [known]}],
            }
            if known
            else {"errorCode": 4040005, "errorMessage": "Original transaction id not found."}
        ).encode()
        return response


def install(monkeypatch: pytest.MonkeyPatch) -> FakeApple:
    """Configure Apple and answer for it."""
    fake = FakeApple()
    monkeypatch.setattr(apple_service, "time", _CLOCK)
    key = ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    for name, value in {
        "billing_enabled": True,
        "apple_bundle_id": BUNDLE,
        "apple_app_id": APP_ID,
        "apple_product_id_monthly": MONTHLY,
        "apple_product_id_annual": ANNUAL,
        "apple_issuer_id": "issuer",
        "apple_key_id": "key",
        # As it sits in an .env file: on one line.
        "apple_private_key": key.decode().replace("\n", "\\n"),
        "apple_environment": "Production",
    }.items():
        monkeypatch.setattr(settings, name, value)
    monkeypatch.setattr(apple_service, "APPLE_ROOT_CA", chain().root)

    def revocation_check(*_: object) -> None:
        fake.revocation_checks += 1
        if fake.revocation_check_down:
            raise VerificationException(VerificationStatus.RETRYABLE_VERIFICATION_FAILURE)

    monkeypatch.setattr(
        "appstoreserverlibrary.signed_data_verifier._ChainVerifier.check_ocsp_status",
        revocation_check,
    )
    monkeypatch.setattr("appstoreserverlibrary.api_client.requests.request", fake.answer)
    apple_service._verifier.cache_clear()
    return fake
