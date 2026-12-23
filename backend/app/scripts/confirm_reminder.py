"""Scheduled job: remind people who signed up about a day ago and never confirmed
their email address, once each (services/email_verification.remind_unconfirmed).
Safe to run again: a second run finds nobody left to remind.

Usage (wire to a systemd timer / the host scheduler):

    docker compose exec backend python -m app.scripts.confirm_reminder
"""

import asyncio
import logging
from datetime import UTC, datetime

from app.services.email_verification import remind_unconfirmed


async def main() -> None:
    sent = await remind_unconfirmed(datetime.now(UTC))
    print(f"confirm_reminder: sent {sent} reminder(s)")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())
