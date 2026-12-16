"""Machine-read feeds for the owner's own jobs: no cookie, no user.

GET /api/feed/ads gives, for each ad id the caller names (the ``utm_content``
of a paid Meta ad is its id), how many access requests and signups a date
range brought. Counts only: no names, no emails, no ids of people, and never a
tag the caller did not already know. The marketing repo's daily job puts them
next to Meta's spend per ad, which lives only there.

The key is one bearer token, AD_RESULTS_TOKEN, compared in constant time.
Unset, the route answers 404 like a path that does not exist. The check runs
in the route's body, not as a dependency: slowapi applies a route's limit in
its decorator, after FastAPI has resolved the dependencies, so a dependency's
401 would never count against the limit and guesses would go unthrottled.
"""

import hmac
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import StringConstraints
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.rate_limit import limiter
from app.db import get_session
from app.models.admin_schemas import AdCountsResponse
from app.services.ad_money import MAX_ADS, ad_counts

MAX_RANGE_DAYS = 366
AdId = Annotated[str, StringConstraints(pattern=r"^[0-9]{1,30}$")]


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
    ad: Annotated[list[AdId], Query(min_length=1, max_length=MAX_ADS)],
    since: date,
    until: date,
    session: AsyncSession = Depends(get_session),
) -> AdCountsResponse:
    """Requests and signups for each ``ad`` (repeat the parameter), created
    from ``since`` to ``until``: UTC days, both included, ``until`` clamped to
    today, at most 366 days apart."""
    _require_token(request)
    until = min(until, datetime.now(UTC).date())
    if since > until or (until - since).days > MAX_RANGE_DAYS:
        raise HTTPException(
            status_code=422,
            detail=f"since must be on or before until, at most {MAX_RANGE_DAYS} days apart",
        )
    rows = await ad_counts(
        session,
        ads=list(dict.fromkeys(ad)),
        start=datetime.combine(since, time(), UTC),
        end=datetime.combine(until + timedelta(days=1), time(), UTC),
    )
    return AdCountsResponse(since=since, until=until, ads=rows)
