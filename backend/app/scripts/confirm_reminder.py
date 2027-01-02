"""Scheduled job, the day's reminders, each once ever: to people who signed up about a
day ago and never confirmed their email address
(services/email_verification.remind_unconfirmed), and to people whose trial without a
card ends within three days (services/trial_mail.remind_ending_trials).
Safe to run again: a second run finds nobody left to remind.

Usage (wire to a systemd timer / the host scheduler):

    docker compose exec backend python -m app.scripts.confirm_reminder
"""

import asyncio
import logging
from datetime import UTC, datetime

from app.services.email_verification import remind_unconfirmed
from app.services.trial_mail import remind_ending_trials


async def main() -> None:
    sent = await remind_unconfirmed(datetime.now(UTC))
    print(f"confirm_reminder: sent {sent} reminder(s)")
    ending = await remind_ending_trials(datetime.now(UTC))
    print(f"confirm_reminder: told {ending} that their trial ends")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())
