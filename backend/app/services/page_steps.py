"""Daily totals of what happens on our own pages (owner, Q88): where do people
who open the landing page stop?

Totals only, one row per day, step, page language and link tags. Nothing about
a visit is stored or logged here, which is what the privacy policy promises
("Which link brought you"), so read that paragraph before adding anything.
"""

import logging
import re
from datetime import UTC, date, datetime, timedelta
from typing import Final, Literal, get_args
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.i18n import Locale
from app.models.admin_schemas import PageStepRow
from app.models.db_models import PageStepCount
from app.models.user_schemas import clean_attribution

logger = logging.getLogger(__name__)

#: The steps a page may report. A sent registration is not one: register_user
#: counts it, where the account is made, so it cannot be faked or doubled.
BrowserStep = Literal["landing", "register_open", "demo"]
Step = Literal[BrowserStep, "register_sent"]

#: The endpoint is open, so invented tags could mint any number of rows. Past
#: this many tag combinations in a day, a new one counts as OTHER.
MAX_TAGS_PER_DAY = 50
OTHER = "other"
REPORT_DAYS = 30

_PRAGUE: Final = ZoneInfo("Europe/Prague")
#: An ad id or a slug. Anything else in a link (a sentence, an e-mail address,
#: a macro the ad platform did not fill in) counts as OTHER.
_TAG = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")


def prague_day(now: datetime) -> date:
    return now.astimezone(_PRAGUE).date()


def _tag(name: str, value: str | None) -> str:
    cleaned = clean_attribution(value, name)
    if cleaned is None:
        return ""
    return cleaned if _TAG.fullmatch(cleaned) else OTHER


async def count_step(
    session: AsyncSession,
    step: Step,
    locale: Locale,
    utm_source: str | None,
    utm_campaign: str | None,
    utm_content: str | None,
) -> None:
    """Add one to today's total. Commits. Never raises over the database: a
    lost count must not fail the page or the registration it counts."""
    day = prague_day(datetime.now(UTC))
    tags = (
        _tag("utm_source", utm_source),
        _tag("utm_campaign", utm_campaign),
        _tag("utm_content", utm_content),
    )
    try:
        if any(tags):
            seen = {
                (str(source), str(campaign), str(content))
                for source, campaign, content in await session.execute(
                    select(
                        col(PageStepCount.utm_source),
                        col(PageStepCount.utm_campaign),
                        col(PageStepCount.utm_content),
                    )
                    .where(col(PageStepCount.day) == day)
                    .distinct()
                )
            }
            # ponytail: read then write, so new tags arriving at the same
            # moment can pass the limit by as many as there are connections.
            if tags not in seen and len(seen) >= MAX_TAGS_PER_DAY:
                tags = (OTHER, "", "")
        await session.execute(
            insert(PageStepCount)
            .values(
                day=day,
                step=step,
                locale=locale,
                utm_source=tags[0],
                utm_campaign=tags[1],
                utm_content=tags[2],
                count=1,
            )
            .on_conflict_do_update(
                constraint="pagestepcount_pkey",
                set_={"count": col(PageStepCount.count) + 1},
            )
        )
        await session.commit()
    except SQLAlchemyError as exc:
        await session.rollback()
        # The class only: the message carries the statement's parameters.
        logger.warning("page_step_not_counted step=%s error=%s", step, type(exc).__name__)


async def step_report(session: AsyncSession) -> list[PageStepRow]:
    """The last REPORT_DAYS Prague days, newest first, the steps as columns."""
    since = prague_day(datetime.now(UTC)) - timedelta(days=REPORT_DAYS - 1)
    key = (
        col(PageStepCount.day),
        col(PageStepCount.locale),
        col(PageStepCount.utm_source),
        col(PageStepCount.utm_campaign),
        col(PageStepCount.utm_content),
    )
    total = func.sum(col(PageStepCount.count))
    steps = [
        func.coalesce(total.filter(col(PageStepCount.step) == step), 0).label(step)
        for step in (*get_args(BrowserStep), "register_sent")
    ]
    rows = await session.execute(
        select(*key, *steps)
        .where(col(PageStepCount.day) >= since)
        .group_by(*key)
        .order_by(key[0].desc(), steps[0].desc(), *key[1:])
    )
    return [PageStepRow.model_validate(row._mapping) for row in rows]
