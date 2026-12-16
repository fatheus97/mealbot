"""Machine-read feeds for the owner's own jobs: no cookie, no user.

GET /api/feed/ads gives, per ad tag (``utm_content``, which on a paid Meta ad
is the ad id), how many access requests and signups a date range brought.
Counts only: no names, no emails, no ids of people. The marketing repo's daily
job puts them next to Meta's spend per ad, which lives only there.

The key is one bearer token, AD_RESULTS_TOKEN, compared in constant time.
Unset, the route answers 404 like a path that does not exist. The check runs
in the route's body, not as a dependency: slowapi applies a route's limit in
its decorator, after FastAPI has resolved the dependencies, so a dependency's
401 would never count against the limit and guesses would go unthrottled.
"""

import hmac
from datetime import UTC, date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import _resolve_range
from app.core.config import settings
from app.core.rate_limit import limiter
from app.db import get_session
from app.models.admin_schemas import AdCountRow, AdCountsResponse
from app.services.ad_money import ad_counts


def _require_token(request: Request) -> None:
    expected = settings.ad_results_token
    if expected is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    scheme, _, given = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(
        given.encode(), expected.encode()
    ):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, headers={"WWW-Authenticate": "Bearer"}
        )


router = APIRouter(prefix="/feed", tags=["feed"])


@router.get("/ads", response_model=AdCountsResponse)
@limiter.limit("10/minute")
async def feed_ads(
    request: Request,
    since: date | None = Query(None),
    until: date | None = Query(None),
    session: AsyncSession = Depends(get_session),
) -> AdCountsResponse:
    """Requests and signups per ad tag, created from ``since`` to ``until``:
    UTC days, both included. Same defaults and limits as the admin stats: the
    last 30 days, ``until`` clamped to today, at most 366 days."""
    _require_token(request)
    first, last = _resolve_range(since, until)
    rows = await ad_counts(
        session,
        start=datetime.combine(first, time(), UTC),
        end=datetime.combine(last + timedelta(days=1), time(), UTC),
    )
    return AdCountsResponse(
        since=first,
        until=last,
        ads=[
            AdCountRow(ad=r.ad, access_requests=r.access_requests, signups=r.signups)
            for r in rows
        ],
    )
