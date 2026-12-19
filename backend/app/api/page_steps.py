"""Anonymous step counter for our own pages (owner, Q88).

A page posts here once when it is opened, when its sign-up dialog is opened and
when its demo starts; src/landing/countStep.ts is the caller. The answer is
always an empty 204 and the page never waits for it. What is kept is in
app.services.page_steps: daily totals, nothing about the visit.

The step and the tags travel in the body, never in the address, so the access
logs (which do hold IP addresses) never say what was counted.
"""

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.i18n import locale_from_accept_language
from app.core.rate_limit import limiter
from app.db import get_session
from app.services.page_steps import BrowserStep, count_step

router = APIRouter(prefix="/page-steps", tags=["page-steps"])


class PageStepBody(BaseModel):
    step: BrowserStep
    # The page cuts them to the same 200 (src/utils/attribution.ts).
    utm_source: str | None = Field(default=None, max_length=200)
    utm_campaign: str | None = Field(default=None, max_length=200)
    utm_content: str | None = Field(default=None, max_length=200)


@router.post("", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("60/minute")
async def count_page_step(
    request: Request,
    body: PageStepBody,
    session: AsyncSession = Depends(get_session),
) -> None:
    await count_step(
        session,
        body.step,
        locale_from_accept_language(request.headers.get("accept-language")),
        body.utm_source,
        body.utm_campaign,
        body.utm_content,
    )
