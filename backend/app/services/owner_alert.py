"""Ping the owner's phone when something needs him and would otherwise stay silent.

Through his life-os notify service (a Telegram message within seconds). Six
kinds: the whole LLM chain failed, so a user got an error instead of a plan; one
model of the chain is off for good (no credit, or retired), so the users are down
to the rest of it; a user mail (confirmation, password reset) did not go out;
the app crashed in somebody's browser (api/crash_report); somebody sent
feedback, which otherwise waits until he happens to open the admin; and the
website sold to a new country outside the EU, where the tax is his to handle.

Not the Resend operator-alert path the scheduled jobs use
(``email_service.send_email``): a failed user mail usually means Resend itself is
failing, and an alert sent through Resend would fail with it.

Rules, because the callers sit in or next to the request path:

* ``alert_owner`` schedules the POST and returns at once. It never awaits the
  network and never raises.
* At most one ping per kind per clock hour per process, so an outage gives one
  ping, not one per failed request. The service also drops a repeated
  ``dedupe_key`` for 30 minutes and allows 30 sends an hour per token, so a
  flood would otherwise starve the other kind's ping.
* The body carries the kind, a count and an error class. Never a user, an
  address or a token.
"""

import asyncio
import logging
from datetime import UTC, datetime
from typing import Literal

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

AlertKind = Literal[
    "llm-chain-failed", "llm-model-off", "user-mail-failed", "app-crashed", "new-feedback", "sale-outside-eu",
    "google-sale-no-rule", "trials-full",
]

_URL = "https://life-os-notify.fatheus97.workers.dev/send"
# Off the request path already; short so a hung service cannot pile up tasks.
_TIMEOUT = 5.0
# Cloudflare in front of the service refuses default library User-Agents.
_USER_AGENT = "mealbot-backend"

_TITLES: dict[AlertKind, str] = {
    "llm-chain-failed": "Mealbot: AI calls failing",
    "llm-model-off": "Mealbot: an AI model stopped, check its credit",
    "user-mail-failed": "Mealbot: user mail failing",
    "app-crashed": "Mealbot: the app crashed for somebody",
    "new-feedback": "Mealbot: new feedback in the admin",
    "sale-outside-eu": "Mealbot: first sale to a country outside the EU",
    "google-sale-no-rule": "Mealbot: Google sold in a country without a tax rule",
    "trials-full": "Mealbot: no more free trials start today",
}

# kind -> the UTC hour it last pinged in.
# ponytail: per process. One uvicorn worker today; with N workers up to N pings
# an hour, most folded by the service's 30-minute dedupe.
_last_hour: dict[AlertKind, str] = {}
# The loop holds tasks weakly; an unreferenced task can be collected unrun.
_tasks: set[asyncio.Task[None]] = set()
_warned_unconfigured = False


def alert_owner(kind: AlertKind, body: str) -> None:
    """Schedule one ping about ``kind`` unless one went out this hour. Never raises."""
    global _warned_unconfigured
    try:
        token = settings.lifeos_notify_token
        if not token:
            if not _warned_unconfigured:
                _warned_unconfigured = True
                logger.warning(
                    "owner_alert_unconfigured: LIFEOS_NOTIFY_TOKEN unset, no phone "
                    "alerts (first kind=%s)",
                    kind,
                )
            return
        hour = datetime.now(UTC).strftime("%Y%m%d%H")
        if _last_hour.get(kind) == hour:
            return
        task = asyncio.get_running_loop().create_task(
            _send(token, kind, body, f"{kind}-{hour}")
        )
        # After scheduling, so a call that could not schedule does not mute the
        # hour. No await in between, so concurrent failures cannot both pass.
        _last_hour[kind] = hour
        _tasks.add(task)
        task.add_done_callback(_tasks.discard)
    except Exception:
        # No running loop, or anything else: an alert must never become the
        # failure in the request that tried to report one.
        logger.exception("owner_alert_schedule_failed kind=%s", kind)


async def _send(token: str, kind: AlertKind, body: str, dedupe_key: str) -> None:
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            resp = await client.post(
                _URL,
                headers={"Authorization": f"Bearer {token}", "User-Agent": _USER_AGENT},
                json={
                    "title": _TITLES[kind],
                    "body": body,
                    "dedupe_key": dedupe_key,
                    "priority": "normal" if kind == "new-feedback" else "high",
                },
            )
    except Exception:
        # The last frame of a fire-and-forget task: nothing above it would catch
        # or log this. httpx errors carry the URL, never the auth header.
        logger.exception("owner_alert_send_failed kind=%s", kind)
        return
    if resp.status_code != 200:
        logger.error("owner_alert_rejected kind=%s status=%s", kind, resp.status_code)
        return
    logger.info("owner_alert_sent kind=%s", kind)
