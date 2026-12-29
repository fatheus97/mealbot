"""Billing-alert orchestration: decide which operator emails to send and dedupe
them via BillingAlert. Pure logic (session + now + a send-callback are injected)
so it's testable without a real inbox or scheduler; the thin CLI wrapper lives in
app/scripts/billing_alerts.py.
"""

import calendar
import html as markup
import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.config import settings
from app.models.admin_schemas import ThresholdProgress
from app.models.db_models import AppleTransaction, BillingAlert, GoogleOrder, GoogleReport
from app.services.google_books import describe
from app.services.revenue_service import compute_revenue_stats

logger = logging.getLogger(__name__)

# subject, html -> sent?
SendEmail = Callable[[str, str], Awaitable[bool]]

# Alert once when a threshold reaches 80%, again at 100%.
_ALERT_LEVELS: tuple[float, ...] = (0.8, 1.0)

# Thresholds whose window is a calendar year, so the dedupe key includes the year
# (a new year is a genuinely new window and may legitimately re-cross). Everything
# else is treated as a one-way latch — a rolling/registration threshold that has
# been crossed stays crossed, so its key omits the year and never re-fires.
_ANNUAL_THRESHOLDS: frozenset[str] = frozenset({"eu_oss"})


async def _already_sent(session: AsyncSession, key: str) -> bool:
    result = await session.execute(
        select(col(BillingAlert.id)).where(col(BillingAlert.dedupe_key) == key)
    )
    return result.scalars().first() is not None


async def _record(session: AsyncSession, key: str, kind: str, now: datetime) -> None:
    """Persist the dedupe record. Send-then-record (not reserve-then-send) so a
    send failure never leaves a phantom 'sent' row — the alert simply retries next
    run. The unique dedupe_key is the backstop for an accidental overlapping run:
    the losing commit raises IntegrityError, which we swallow (a concurrent run
    already recorded it) rather than crashing the job."""
    session.add(BillingAlert(dedupe_key=key, kind=kind, sent_at=now))
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        logger.info("billing alert already recorded by a concurrent run: %s", key)


def _threshold_key(threshold_key: str, level: float, now: datetime) -> str:
    level_pct = int(level * 100)
    if threshold_key in _ANNUAL_THRESHOLDS:
        return f"threshold:{threshold_key}:{now.year}:{level_pct}"
    return f"threshold:{threshold_key}:{level_pct}"


def _threshold_email(t: ThresholdProgress, level: float) -> tuple[str, str]:
    # Title by the fired LEVEL, not the live rounded pct (which could read "100%"
    # at 99.5%, making the 80%-band email indistinguishable from the 100% one).
    level_pct = int(level * 100)
    subject = f"⚠️ Mealbot VAT alert — {t.label} reached {level_pct}%"
    html = (
        f"<h2>{t.label} — {level_pct}% threshold reached</h2>"
        f"<p>Currently <strong>{t.current:,.0f} {t.unit}</strong> of "
        f"<strong>{t.threshold:,.0f} {t.unit}</strong> ({round(t.pct * 100)}%).</p>"
        f"<p>{t.note}</p>"
        "<p>This is an early-warning aid, not tax advice — check your exact "
        "position with your accountant.</p>"
    )
    return subject, html


def _reminder_email(
    now: datetime, apple_charges: int, google_charges: int, google_month: str | None
) -> tuple[str, str]:
    subject = "Mealbot — monthly identifikovaná osoba VAT reminder"
    deadline = f"<strong>by the 25th of {now.month:02d}/{now.year}</strong>"
    html = (
        "<h2>Monthly VAT reminder (identifikovaná osoba)</h2>"
        "<p>Self-assess 21% Czech VAT on every service you bought from a foreign "
        "business last month (hosting, domains, AI, email, ads, developer tools, "
        f"Stripe's fees) and file/pay it to the FÚ {deadline}. It is not "
        "reclaimable as a neplátce.</p>"
    )
    if apple_charges:
        html += (
            f"<p>Our records show <strong>{apple_charges}</strong> App Store charge(s) "
            "last month. Download Apple's financial report, check it against them, "
            "issue your invoice to Apple, and file the EC sales list (souhrnné "
            f"hlášení) {deadline}.</p>"
        )
    if google_charges or google_month:
        html += (
            f"<p>Our records show <strong>{google_charges}</strong> Google Play charge(s) "
            "last month. Issue your invoice to Google and file the EC sales list (souhrnné "
            f"hlášení) {deadline}.</p>"
        )
        html += f"<pre>{markup.escape(google_month)}</pre>" if google_month else (
            "<p>The figures for both come from Google's earnings report, and it is not here "
            "yet. Download it from the Play Console and give the file to Claude in the "
            "Mealbot project.</p>"
        )
    html += (
        "<p>See the admin dashboard's Revenue &amp; VAT section for the current "
        "threshold figures. Sales through Apple and Google are not in them.</p>"
    )
    return subject, html


def _previous_month(now: datetime) -> tuple[datetime, datetime]:
    """[start, end) of the calendar month before ``now``'s, in ``now``'s frame."""
    end = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return (end - timedelta(days=1)).replace(day=1), end


async def _apple_charges(session: AsyncSession, start: datetime, end: datetime) -> int:
    """App Store charges in [start, end), refunded ones included: Apple's report has
    both. Sandbox purchases are free, so they are left out."""
    return (
        await session.execute(
            select(func.count())
            .select_from(AppleTransaction)
            .where(
                col(AppleTransaction.environment) == "Production",
                col(AppleTransaction.purchased_at) >= start,
                col(AppleTransaction.purchased_at) < end,
            )
        )
    ).scalar_one()


async def _google_charges(session: AsyncSession, start: datetime, end: datetime) -> int:
    """The same for Google Play. A period that cost nothing is no charge."""
    return (
        await session.execute(
            select(func.count())
            .select_from(GoogleOrder)
            .where(
                col(GoogleOrder.is_test).is_(False),
                col(GoogleOrder.total_milliunits) > 0,
                col(GoogleOrder.charged_at) >= start,
                col(GoogleOrder.charged_at) < end,
            )
        )
    ).scalar_one()


async def _google_month(session: AsyncSession, start: datetime) -> str | None:
    """Last month's figures from Google's earnings report, None before it is imported."""
    month = start.date()
    held = await session.execute(select(col(GoogleReport.id)).where(col(GoogleReport.month) == month))
    return await describe(session, month) if held.scalars().first() is not None else None


async def _maybe_send_rules_check(
    session: AsyncSession, now: datetime, send_email: SendEmail
) -> str | None:
    """Once, in March 2027. From the first of that month the developer sells in the
    EU instead of Google, and that Google keeps paying the VAT is our assumption."""
    key = "google_rules_check:2027-03"
    if not datetime(2027, 3, 1, tzinfo=UTC) <= now < datetime(2027, 6, 1, tzinfo=UTC):
        return None
    if await _already_sent(session, key):
        return None
    if await send_email(
        "Mealbot: check who sells on Google Play and who pays the VAT",
        "<p>Since 1 March 2027 you are the seller on Google Play in the EU, not Google. We "
        "assume that Google still pays the VAT there. Check it on Google's pages and in "
        "the first report for March, and ask your Finance project.</p>"
        "<p>If it is different, tell Claude in the Mealbot project: the rules are changed with "
        "one command, on past charges too. The seller also has to give a customer who asks "
        "a receipt for the purchase, so have that built as well.</p>",
    ):
        await _record(session, key, "google_rules_check", now)
        return key
    logger.warning("google rules check send failed; will retry")
    return None


async def _maybe_send_reminder(
    session: AsyncSession, now: datetime, send_email: SendEmail
) -> str | None:
    """Monthly identifikovaná-osoba reminder. Runs independently of the revenue
    aggregation (a stats failure must not suppress it). Fires on/after the configured
    day, clamped to the month's length as a defensive guard (config already bounds
    vat_reminder_day to 1..25, so the clamp only matters if that constraint is ever
    bypassed).

    Every month, whatever Stripe charged: the server alone is a foreign service
    bought monthly, so there is always something to file."""
    last_day = calendar.monthrange(now.year, now.month)[1]
    trigger_day = min(settings.vat_reminder_day, last_day)
    if now.day < trigger_day:
        return None
    key = f"vat_reminder:{now.year}-{now.month:02d}"
    if await _already_sent(session, key):
        return None
    month = _previous_month(now)
    subject, html = _reminder_email(
        now,
        await _apple_charges(session, *month),
        await _google_charges(session, *month),
        await _google_month(session, month[0]),
    )
    if await send_email(subject, html):
        await _record(session, key, "vat_reminder", now)
        return key
    logger.warning("vat reminder send failed; will retry: %s", key)
    return None


async def run_billing_alerts(
    session: AsyncSession, now: datetime, send_email: SendEmail
) -> list[str]:
    """Send any due reminder / threshold emails and return the dedupe keys fired.

    The reminder runs first and independently of compute_revenue_stats, so a
    threshold-aggregation failure can't suppress it. An email is recorded (deduped)
    only after it's actually sent, so a send failure retries next run.
    """
    fired: list[str] = []

    reminder_key = await _maybe_send_reminder(session, now, send_email)
    if reminder_key:
        fired.append(reminder_key)
    rules_key = await _maybe_send_rules_check(session, now, send_email)
    if rules_key:
        fired.append(rules_key)

    stats = await compute_revenue_stats(session, now=now)
    for t in stats.thresholds:
        for level in _ALERT_LEVELS:
            if t.pct < level:
                continue
            key = _threshold_key(t.key, level, now)
            if await _already_sent(session, key):
                continue
            subject, html = _threshold_email(t, level)
            if await send_email(subject, html):
                await _record(session, key, "threshold", now)
                fired.append(key)
            else:
                logger.warning("threshold alert send failed; will retry: %s", key)

    return fired
