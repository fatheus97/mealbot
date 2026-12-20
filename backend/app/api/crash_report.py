"""The app's crash screen tells us it was shown (components/ErrorBoundary.tsx).

Without it a crash on a visitor's phone stays in that phone's console and nobody
here ever learns of it. It pings the owner (services/owner_alert, at most once an
hour) and writes one log line.

Open to anyone, because a crash can come before the sign-in, so it accepts only
what a crash has: the kind of the error, a position in our own script and the
screen. Never the error's message, which can quote what the person typed, and
nothing about who they are.
"""

import logging

from fastapi import APIRouter, Request, status
from pydantic import BaseModel, Field

from app.core.rate_limit import limiter
from app.services.owner_alert import alert_owner

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/crash-report", tags=["crash-report"])


class CrashReportBody(BaseModel):
    # "TypeError", "NotFoundError"
    error: str = Field(max_length=40, pattern=r"^[A-Za-z]+$")
    # "app-C1x9_2.js:12:34567", empty when the browser gave no stack
    at: str = Field(default="", max_length=100, pattern=r"^([\w.-]+:\d+:\d+)?$")
    # "/app/fridge"
    screen: str = Field(max_length=60, pattern=r"^/[a-z/-]*$")


@router.post("", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("5/minute")
async def report_crash(request: Request, body: CrashReportBody) -> None:
    what = f"{body.error} at {body.at or 'an unknown place'} on {body.screen}"
    logger.error("app_crashed: %s", what)
    alert_owner("app-crashed", f"Somebody saw the crash screen: {what}")
