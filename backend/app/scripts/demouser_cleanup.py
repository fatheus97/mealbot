"""Scheduled job: delete demo accounts older than demo_session_expire_minutes,
with everything they own. The privacy policy promises about 2 hours. POST
/api/auth/demo sweeps too, but only when the next visitor starts a demo, so the
last account of a quiet day stayed until then. Idempotent (a second run finds
nothing left to delete), so it is safe to run hourly and to catch up.

Usage (wire to a systemd timer / the host scheduler):

    docker compose exec backend python -m app.scripts.demouser_cleanup
"""

import asyncio
import logging

from app.core.config import settings
from app.db import async_session_factory
from app.services.demo_user import cleanup_expired_demo_users


async def main() -> None:
    async with async_session_factory() as session:
        deleted = await cleanup_expired_demo_users(session, settings.demo_session_expire_minutes)
        await session.commit()
    print(f"demouser_cleanup: deleted {deleted} expired demo account(s)")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())
