"""Tests for the billing-alert orchestration: threshold alerts fire once and
dedupe, a failed send isn't recorded (so it retries), and the monthly reminder
respects its day-of-month gate and per-month dedupe."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.models.db_models import (
    AppleTransaction,
    BillingAlert,
    GoogleOrder,
    GoogleReport,
    GoogleReportLine,
    SaleRecord,
)
from app.scripts import billing_alerts as billing_alerts_job
from app.services.billing_alerts import run_billing_alerts


class _Sender:
    """Fake send-email callback recording calls; `ok` controls success."""

    def __init__(self, ok: bool = True) -> None:
        self.calls: list[tuple[str, str]] = []
        self.ok = ok

    async def __call__(self, subject: str, html: str) -> bool:
        self.calls.append((subject, html))
        return self.ok


def _sale(invoice_id: str, amount_cents: int, country: str, occurred_at: datetime) -> SaleRecord:
    return SaleRecord(
        stripe_invoice_id=invoice_id,
        amount_cents=amount_cents,
        currency="eur",
        country=country,
        is_business=False,
        occurred_at=occurred_at,
    )


async def _alert_keys(db_session: AsyncSession) -> list[str]:
    rows = (
        await db_session.execute(select(col(BillingAlert.dedupe_key)))
    ).scalars().all()
    return sorted(rows)


async def test_threshold_alert_fires_and_dedupes(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "vat_eu_oss_threshold_eur", 10_000.0)
    monkeypatch.setattr(settings, "vat_reminder_day", 20)
    now = datetime(2026, 7, 10, tzinfo=UTC)  # day < 20 → no monthly reminder this run
    # €8,000 EU cross-border B2C in the current year → EU OSS at exactly 80%.
    db_session.add(_sale("in_eu", 800_000, "DE", datetime(2026, 3, 1, tzinfo=UTC)))
    await db_session.flush()

    sender = _Sender(ok=True)
    fired = await run_billing_alerts(db_session, now, sender)

    assert fired == ["threshold:eu_oss:2026:80"]
    assert len(sender.calls) == 1
    assert "80%" in sender.calls[0][0]
    assert await _alert_keys(db_session) == ["threshold:eu_oss:2026:80"]

    # Re-run: already recorded → no second send.
    sender2 = _Sender(ok=True)
    fired2 = await run_billing_alerts(db_session, now, sender2)
    assert fired2 == []
    assert sender2.calls == []


async def test_threshold_100pct_fires_both_levels(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "vat_eu_oss_threshold_eur", 10_000.0)
    monkeypatch.setattr(settings, "vat_reminder_day", 20)
    now = datetime(2026, 7, 10, tzinfo=UTC)
    db_session.add(_sale("in_eu", 1_000_000, "DE", datetime(2026, 3, 1, tzinfo=UTC)))  # €10,000 = 100%
    await db_session.flush()

    fired = await run_billing_alerts(db_session, now, _Sender(ok=True))
    assert set(fired) == {"threshold:eu_oss:2026:80", "threshold:eu_oss:2026:100"}


async def test_failed_send_is_not_recorded(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "vat_eu_oss_threshold_eur", 10_000.0)
    monkeypatch.setattr(settings, "vat_reminder_day", 20)
    now = datetime(2026, 7, 10, tzinfo=UTC)
    db_session.add(_sale("in_eu", 800_000, "DE", datetime(2026, 3, 1, tzinfo=UTC)))
    await db_session.flush()

    sender = _Sender(ok=False)  # send fails
    fired = await run_billing_alerts(db_session, now, sender)

    assert fired == []
    assert len(sender.calls) == 1  # attempted
    assert await _alert_keys(db_session) == []  # but not recorded → retries next run


async def test_monthly_reminder_gated_by_day(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "vat_reminder_day", 20)
    # Before the 20th → no reminder.
    early = _Sender(ok=True)
    assert await run_billing_alerts(db_session, datetime(2026, 7, 19, tzinfo=UTC), early) == []
    assert early.calls == []

    # On/after the 20th → reminder fires once, then dedupes.
    sender = _Sender(ok=True)
    fired = await run_billing_alerts(db_session, datetime(2026, 7, 20, tzinfo=UTC), sender)
    assert fired == ["vat_reminder:2026-07"]
    assert "identifikovaná osoba" in sender.calls[0][0].lower() or "reminder" in sender.calls[0][0].lower()

    sender2 = _Sender(ok=True)
    assert await run_billing_alerts(db_session, datetime(2026, 7, 25, tzinfo=UTC), sender2) == []
    assert sender2.calls == []


async def test_cz_threshold_uses_yearless_latch_key(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    """The CZ threshold is a rolling/registration window, so its dedupe key omits
    the year (a permanent latch) — otherwise a sustained breach re-alerts every
    January. The EU (calendar-year) key keeps its year."""
    monkeypatch.setattr(settings, "vat_cz_domestic_threshold_czk", 2_000_000.0)
    monkeypatch.setattr(settings, "eur_czk_rate", 25.0)
    monkeypatch.setattr(settings, "vat_reminder_day", 20)
    now = datetime(2026, 7, 10, tzinfo=UTC)  # no reminder
    # €64,000 CZ turnover → 1,600,000 CZK = 80% of the 2M CZK threshold.
    db_session.add(_sale("in_cz", 6_400_000, "CZ", datetime(2026, 3, 1, tzinfo=UTC)))
    await db_session.flush()

    fired = await run_billing_alerts(db_session, now, _Sender(ok=True))
    assert fired == ["threshold:cz_domestic:80"]  # no year component


async def test_reminder_fires_on_clamped_day_in_short_month(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    """A vat_reminder_day past the month's length (e.g. 31 in February) is clamped
    to the last day, so the reminder still fires."""
    monkeypatch.setattr(settings, "vat_reminder_day", 31)
    sender = _Sender(ok=True)
    fired = await run_billing_alerts(db_session, datetime(2026, 2, 28, tzinfo=UTC), sender)
    assert fired == ["vat_reminder:2026-02"]


async def test_no_alerts_when_below_threshold(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "vat_eu_oss_threshold_eur", 10_000.0)
    monkeypatch.setattr(settings, "vat_reminder_day", 20)
    now = datetime(2026, 7, 10, tzinfo=UTC)
    db_session.add(_sale("in_small", 1_000, "DE", datetime(2026, 3, 1, tzinfo=UTC)))  # €10 → 0.1%
    await db_session.flush()
    assert await run_billing_alerts(db_session, now, _Sender(ok=True)) == []


def _charge(
    transaction_id: str, purchased_at: datetime, environment: str = "Production"
) -> AppleTransaction:
    return AppleTransaction(
        environment=environment,
        transaction_id=transaction_id,
        original_transaction_id="1000",
        product_id="monthly",
        purchased_at=purchased_at,
        signed_ms=1,
        signed_payload="a.b.c",
    )


async def test_the_reminder_covers_every_foreign_service_and_not_apple_without_a_sale(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "vat_reminder_day", 20)
    db_session.add_all(
        [
            _charge("before", datetime(2025, 11, 30, 23, 59, tzinfo=UTC)),
            _charge("this month", datetime(2026, 1, 1, tzinfo=UTC)),
            _charge("free test", datetime(2025, 12, 5, tzinfo=UTC), "Sandbox"),
        ]
    )
    await db_session.flush()
    sender = _Sender()
    await run_billing_alerts(db_session, datetime(2026, 1, 20, tzinfo=UTC), sender)
    [(_, html)] = sender.calls
    assert "hosting" in html and "by the 25th of 01/2026" in html
    assert "souhrnné" not in html and "charge(s)" not in html


async def test_after_a_month_with_apple_sales_the_reminder_adds_the_ec_sales_list(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The month before January is December of the year before, both ends included."""
    monkeypatch.setattr(settings, "vat_reminder_day", 20)
    db_session.add_all(
        [
            _charge("first", datetime(2025, 12, 1, tzinfo=UTC)),
            _charge("last", datetime(2025, 12, 31, 23, 59, tzinfo=UTC)),
        ]
    )
    await db_session.flush()
    sender = _Sender()
    await run_billing_alerts(db_session, datetime(2026, 1, 25, 8, 30, tzinfo=UTC), sender)
    [(_, html)] = sender.calls
    assert "souhrnné hlášení" in html and "<strong>2</strong> App Store charge(s)" in html


async def test_the_reminder_counts_what_google_charged(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "vat_reminder_day", 20)

    def order(name: str, at: datetime, total: int = 119_900, is_test: bool = False) -> GoogleOrder:
        return GoogleOrder(
            order_id=name, charged_at=at, total_milliunits=total, is_test=is_test,
            state="PROCESSED", asked_ms=1,
        )

    db_session.add_all(
        [
            order("first", datetime(2025, 12, 1, tzinfo=UTC)),
            order("last", datetime(2025, 12, 31, 23, 59, tzinfo=UTC)),
            order("before", datetime(2025, 11, 30, 23, 59, tzinfo=UTC)),
            order("this month", datetime(2026, 1, 1, tzinfo=UTC)),
            order("free period", datetime(2025, 12, 5, tzinfo=UTC), total=0),
            order("free test", datetime(2025, 12, 5, tzinfo=UTC), is_test=True),
        ]
    )
    await db_session.flush()
    sender = _Sender()
    await run_billing_alerts(db_session, datetime(2026, 1, 25, 8, 30, tzinfo=UTC), sender)
    [(_, html)] = sender.calls
    assert "<strong>2</strong> Google Play charge(s)" in html
    assert "souhrnné hlášení" in html and "it is not here yet" in html
    assert "App Store charge(s)" not in html


async def test_the_reminder_carries_the_figures_of_googles_report(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "vat_reminder_day", 20)
    report = GoogleReport(
        month=date(2025, 12, 1), sha256="x", content=b"", imported_at=datetime(2026, 1, 6, tzinfo=UTC)
    )
    db_session.add(report)
    await db_session.flush()
    db_session.add(GoogleReportLine(
        report_id=report.id, order_id="GPA.<1>", kind="Charge", sold_on=date(2025, 12, 3), country="CZ",
        currency="CZK", amount=Decimal("81.82"), czk_rate=Decimal(1), row="{}",
    ))
    await db_session.flush()
    sender = _Sender()
    await run_billing_alerts(db_session, datetime(2026, 1, 20, tzinfo=UTC), sender)
    [(_, html)] = sender.calls
    assert "EC sales list: 81.82 CZK, code 3, customer IE9825613N" in html
    assert "CHECK GPA.&lt;1&gt;: in the report, not in our records" in html
    assert "it is not here yet" not in html


async def test_the_rules_for_google_play_are_checked_once_in_march_2027(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "vat_reminder_day", 25)
    sender = _Sender()
    for day in (datetime(2027, 2, 24, tzinfo=UTC), datetime(2027, 3, 1, 9, tzinfo=UTC), datetime(2027, 3, 2, tzinfo=UTC)):
        await run_billing_alerts(db_session, day, sender)
    assert [subject for subject, _ in sender.calls] == [
        "Mealbot: check who sells on Google Play and who pays the VAT"
    ]


async def test_the_scheduled_job_runs_on_the_real_clock(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The timer's entry point builds its own ``now``. BillingAlert.sent_at refuses a
    naive time, and the alert email goes out BEFORE its row is written, so a naive
    clock there would send the same alert again every day."""

    @asynccontextmanager
    async def _session() -> AsyncIterator[AsyncSession]:
        yield db_session

    sender = _Sender(ok=True)
    monkeypatch.setattr(settings, "vat_eu_oss_threshold_eur", 10_000.0)
    monkeypatch.setattr(billing_alerts_job, "alerts_configured", lambda: True)
    monkeypatch.setattr(billing_alerts_job, "send_email", sender)
    monkeypatch.setattr(billing_alerts_job, "async_session_factory", _session)
    now = datetime.now(UTC)
    db_session.add(_sale("in_job", 1_000_000, "DE", now))  # EUR 10,000 = 100%
    await db_session.flush()

    await billing_alerts_job.main()

    assert sender.calls
    assert f"threshold:eu_oss:{now.year}:100" in await _alert_keys(db_session)
