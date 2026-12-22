"""Transactional email via Resend.

A thin wrapper over Resend's REST API (a direct httpx call — no SDK, per the
project's "simple function over a framework" bias). Two callers with different
failure semantics:

* **Operator alerts** (`send_email`) — VAT thresholds + the monthly reminder.
  Always to `alert_email_to`. A failure just logs and returns False; the
  scheduled job retries on its next run and nothing user-facing depends on it.
* **User mail** (`send_transactional`) — password-reset links. Goes to an
  arbitrary recipient, so it cannot reuse the operator recipient/config gate.

⚠️ Both are dead letters until a sender domain is verified in Resend: the
default `alert_email_from` is Resend's shared `onboarding@resend.dev`, which
only delivers to the Resend account owner. That's tolerable for operator alerts
(the owner *is* the recipient) and silently breaks user mail. Set
`ALERT_EMAIL_FROM` to an address on a verified domain before relying on
password reset.
"""

import logging
from email.utils import formataddr, parseaddr
from typing import Literal, NamedTuple

import httpx

from app.core.config import settings
from app.services.owner_alert import alert_owner

logger = logging.getLogger(__name__)

_RESEND_URL = "https://api.resend.com/emails"
_TIMEOUT = 15.0

#: Where an answer goes. The mails are sent from noreply@, which nobody reads,
#: and some of them ask for an answer ("if this wasn't you, reply to this
#: email"). The legal pages name the same address as our contact.
_REPLY_TO = "info@trymealbot.com"

#: No text colour on purpose: a mail app in dark mode picks its own. The wrap is
#: for the link printed in full, which is wider than a phone.
_LAYOUT = (
    '<div style="font-family: Arial, Helvetica, sans-serif; font-size: 16px; '
    'line-height: 1.5; max-width: 480px; overflow-wrap: anywhere;">{}</div>'
)


def _sender() -> str:
    """The configured sender, with our name in front unless it brings its own.

    With a bare address an inbox shows "noreply" as the sender, which says
    nothing to somebody looking for the link they were just promised.
    """
    name, address = parseaddr(settings.alert_email_from)
    return formataddr((name or "Mealbot", address))


def alerts_configured() -> bool:
    """True when both an API key and an operator recipient are set."""
    return bool(settings.resend_api_key and settings.alert_email_to)


def transactional_configured() -> bool:
    """True when user-facing mail can be sent.

    Deliberately does NOT require `alert_email_to` — that's the *operator*
    recipient and has nothing to do with mailing a user.
    """
    return bool(settings.resend_api_key)


#: What became of one send, for a caller that must not mail anyone twice.
#: "unknown" is the case a bool hides: the request may have reached Resend (a
#: read timeout, a dropped connection, a 5xx from a gateway in front of it), so
#: "not sent" and "try again" would both be guesses.
SendOutcome = Literal["sent", "rejected", "unknown"]


class _Delivery(NamedTuple):
    outcome: SendOutcome
    #: What went wrong ("ConnectError", "HTTP 429"), empty when sent. Never the
    #: recipient or Resend's body, so it is safe to put in an owner alert.
    error: str
    #: Resend's HTTP status; None when no response came back.
    status: int | None


#: Resend statuses that point at the key, the account or the quota rather than
#: at one recipient. Only these (plus "unknown" and no response at all) page the
#: owner. A 400 or 422 for an address a visitor typed at signup must not: anyone
#: could page him at will, and that ping would use the hour's only slot, so a
#: real Resend outage in the same hour would arrive silent.
_SYSTEM_FAILURE_STATUSES = frozenset({401, 403, 429})


async def _post(to: str, subject: str, html: str, *, log_response_body: bool) -> bool:
    """POST one email to Resend. Returns True on 2xx. Never raises.

    Transport blips are retried by httpx (transport retries=2); a 4xx/5xx or a
    hard failure returns False. `subject` is safe to log; `to` and `html` are
    not (recipient PII / a live reset token), so neither is passed to the
    logger directly.

    `log_response_body` gates whether Resend's error body is logged on a 4xx/5xx.
    Resend echoes the offending field back on a validation error, so for
    **user** mail (`send_transactional`) that body can contain the recipient's
    real email — logging it would leak exactly the PII the rest of this codebase
    fingerprints to keep out of logs. Operator alerts pass True (the only
    recipient is the operator's own address, and the body is genuinely useful
    for debugging a misconfigured alert); user mail passes False and logs the
    status code alone.
    """
    delivery = await _deliver(to, subject, html, log_response_body=log_response_body)
    return delivery.outcome == "sent"


async def _deliver(
    to: str,
    subject: str,
    html: str,
    *,
    log_response_body: bool,
    idempotency_key: str | None = None,
) -> _Delivery:
    """`_post` with the ambiguity kept: see SendOutcome. Never raises.

    "rejected" means Resend certainly did not take the message: the connection
    never opened, or it answered 4xx (bad request, auth, rate limit). Its 409 is
    the exception, an idempotency-key conflict with a request still in flight,
    so that one is "unknown" like a 5xx or a timeout after connecting.
    """
    headers = {"Authorization": f"Bearer {settings.resend_api_key}"}
    if idempotency_key is not None:
        # Resend drops a repeat of the same key for 24 hours, so a retry of an
        # "unknown" send inside that window cannot deliver twice.
        headers["Idempotency-Key"] = idempotency_key
    transport = httpx.AsyncHTTPTransport(retries=2)
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT, transport=transport) as client:
            resp = await client.post(
                _RESEND_URL,
                headers=headers,
                json={
                    "from": _sender(),
                    "to": [to],
                    "reply_to": _REPLY_TO,
                    "subject": subject,
                    "html": _LAYOUT.format(html),
                },
            )
    except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
        logger.exception("Resend unreachable for: %s", subject)
        return _Delivery("rejected", type(exc).__name__, None)
    except httpx.HTTPError as exc:
        logger.exception("Resend request failed for: %s", subject)
        return _Delivery("unknown", type(exc).__name__, None)

    if resp.status_code >= 400:
        if log_response_body:
            logger.error(
                "Resend returned %s for '%s': %s",
                resp.status_code, subject, resp.text[:300],
            )
        else:
            logger.error("Resend returned %s for '%s'", resp.status_code, subject)
        error = f"HTTP {resp.status_code}"
        if resp.status_code >= 500 or resp.status_code == 409:
            return _Delivery("unknown", error, resp.status_code)
        return _Delivery("rejected", error, resp.status_code)
    return _Delivery("sent", "", resp.status_code)


async def send_email(subject: str, html: str) -> bool:
    """Send one operator alert to `alert_email_to`.

    Signature is (subject, html) — it is injected as the `SendEmail` callable
    into `run_billing_alerts`, so don't widen it here.
    """
    if not alerts_configured():
        logger.warning("Alert email not configured; skipping send: %s", subject)
        return False
    assert settings.alert_email_to is not None  # narrowed by alerts_configured
    # Recipient is the operator's own address, so the Resend error body is safe
    # to log and useful for diagnosing a misconfigured alert.
    return await _post(settings.alert_email_to, subject, html, log_response_body=True)


async def send_campaign_email(
    to: str, subject: str, html: str, *, idempotency_key: str
) -> SendOutcome:
    """Send one bulk-notice email (services/policy_notice), keeping the
    sent / rejected / unknown distinction that its at-most-once rule needs."""
    if not transactional_configured():
        logger.warning("RESEND_API_KEY unset; skipping campaign email: %s", subject)
        return "rejected"
    # Same PII rule as send_transactional: never log Resend's error body.
    delivery = await _deliver(
        to, subject, html, log_response_body=False, idempotency_key=idempotency_key
    )
    return delivery.outcome


async def send_transactional(to: str, subject: str, html: str) -> bool:
    """Send one user-facing email. Returns True on a 2xx from Resend.

    A system failure pings the owner (services/owner_alert): its callers run
    after the response and only log, so a confirmation or reset link that never
    left would otherwise be noticed by nobody but the user who gave up waiting.
    A failure about one recipient only logs; see _SYSTEM_FAILURE_STATUSES.
    """
    if not transactional_configured():
        logger.warning("RESEND_API_KEY unset; skipping user email: %s", subject)
        alert_user_mail_failed("RESEND_API_KEY unset")
        return False
    # `to` is an arbitrary user's real address; Resend's error body can echo it,
    # so keep it out of the logs and record only the status code.
    delivery = await _deliver(to, subject, html, log_response_body=False)
    if delivery.outcome == "sent":
        return True
    if (
        delivery.outcome == "unknown"
        or delivery.status is None
        or delivery.status in _SYSTEM_FAILURE_STATUSES
    ):
        alert_user_mail_failed(delivery.error)
    return False


def alert_user_mail_failed(error: str) -> None:
    """Ping the owner that a user mail did not go out. Never raises."""
    alert_owner(
        "user-mail-failed",
        "A user mail (confirmation, password reset or notice) did not send. "
        f"Error: {error}. Resend's status is in the backend log.",
    )
