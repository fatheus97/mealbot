"""The month's figures for sales through Google Play, from Google's own report.

Google's monthly earnings report is what the books are made from. ``GoogleOrder``,
our record of the same charges, only checks it: a difference is reported and never
put right by a guess. Written from Google's description of the file
(https://support.google.com/googleplay/android-developer/answer/6135870); no real
report has been read yet, so whatever does not fit is said and not worked around.

Money is ``Decimal`` from the file to the last sum.
"""

import csv
import hashlib
import io
import json
import zipfile
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Final
from zoneinfo import ZoneInfo

import httpx
from pydantic import BaseModel, TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.config import settings
from app.models.db_models import GoogleOrder, GooglePayout, GoogleReport, GoogleReportLine

PRAGUE: Final = ZoneInfo("Europe/Prague")
# Google writes a report's dates in Pacific time.
PACIFIC: Final = ZoneInfo("America/Los_Angeles")
CNB_URL: Final = "https://api.cnb.cz/cnbapi/exrates/daily"
MAX_FILE: Final = 50_000_000
HALER: Final = Decimal("0.01")

CHARGE: Final = "charge"
CHARGE_REFUND: Final = "charge refund"
FEE: Final = "google fee"
FEE_REFUND: Final = "google fee refund"
_SUMMED: Final = frozenset({CHARGE, CHARGE_REFUND, FEE, FEE_REFUND})
# The VAT Google collects and pays itself. Not ours, so in no sum.
_TAX: Final = frozenset({"tax", "tax refund"})


class BadReport(ValueError):
    """The file is not a report we can read. Nothing of it is kept."""


class RatesUnavailable(Exception):
    """The Czech National Bank did not answer, or has no rate for a currency."""


# --- Reading the file ---


def _tables(content: bytes) -> list[bytes]:
    """The CSV files in what was downloaded: a zip of them, or one alone."""
    if not content.startswith(b"PK"):
        return [content]
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            inside = [i for i in archive.infolist() if i.filename.lower().endswith(".csv")]
            if sum(i.file_size for i in inside) > MAX_FILE:
                raise BadReport("the zip is far too large for a monthly report")
            return [archive.read(i) for i in inside]
    except zipfile.BadZipFile as exc:
        raise BadReport("a broken zip file") from exc


def _text(table: bytes) -> str:
    utf16 = table.startswith((b"\xff\xfe", b"\xfe\xff"))
    try:
        return table.decode("utf-16" if utf16 else "utf-8-sig")
    except UnicodeDecodeError as exc:
        raise BadReport("neither UTF-8 nor UTF-16") from exc


def _amount(value: str) -> Decimal:
    try:
        amount = Decimal(value.replace(",", "").strip())
    except InvalidOperation as exc:
        raise BadReport(f"not an amount: {value!r}") from exc
    if not amount.is_finite():
        raise BadReport(f"not an amount: {value!r}")
    return amount


def _day(value: str) -> date:
    try:
        return datetime.strptime(value.strip(), "%b %d, %Y").date()
    except ValueError as exc:
        raise BadReport(f"not a date like 'Nov 30, 2027': {value!r}") from exc


def read_report(content: bytes) -> tuple[str, list[GoogleReportLine]]:
    """The fingerprint and the lines of a report. The fingerprint is of what the
    tables hold, so a zip and the file inside it are the same report."""
    texts = [_text(t) for t in _tables(content)]
    lines: list[GoogleReportLine] = []
    for text in texts:
        reader = csv.DictReader(io.StringIO(text, newline=""))
        names = {(name or "").strip().casefold(): name for name in reader.fieldnames or ()}

        def cell(row: dict[str, str], name: str, names: dict[str, str] = names) -> str:
            # By name: Google adds columns and says not to rely on their number.
            if name.casefold() not in names:
                raise BadReport(f"no column {name!r}")
            return (row[names[name.casefold()]] or "").strip()

        for row in reader:
            if None in row or None in row.values():
                raise BadReport(f"line {reader.line_num} has another number of columns than the header")
            percent = cell(row, "Service Fee %").rstrip("%")
            lines.append(GoogleReportLine(
                order_id=cell(row, "Description") or None,
                kind=cell(row, "Transaction Type"),
                sold_on=_day(cell(row, "Transaction Date")),
                country=cell(row, "Buyer Country").upper() or None,
                currency=cell(row, "Buyer Currency").upper(),
                amount=_amount(cell(row, "Amount (Buyer Currency)")),
                fee_percent=_amount(percent) if percent else None,
                row=json.dumps(row, ensure_ascii=False),
            ))
    if not lines:
        raise BadReport("no lines in it")
    return hashlib.sha256("\0".join(texts).encode()).hexdigest(), lines


async def import_report(session: AsyncSession, month: date, content: bytes, now: datetime) -> int | None:
    """Keep a report as it came and its lines, and commit. How many lines, or None
    when this very file is here already: it moves to ``month`` then, which is how
    a mistyped month is put right. A second file for a month is Google's
    correction and holds the corrected lines only, so it adds to the first."""
    digest, lines = read_report(content)
    held = await session.execute(select(GoogleReport).where(col(GoogleReport.sha256) == digest))
    if (known := held.scalar_one_or_none()) is not None:
        known.month = month
        await session.commit()
        return None
    report = GoogleReport(month=month, sha256=digest, content=content, imported_at=now)
    session.add(report)
    await session.flush()
    assert report.id is not None
    for line in lines:
        line.report_id = report.id
    session.add_all(lines)
    await session.commit()
    return len(lines)


# --- Crowns ---


class _Rate(BaseModel):
    validFor: date
    amount: int
    currencyCode: str
    rate: Decimal


async def _rates_of(day: date) -> dict[str, tuple[Decimal, date]]:
    """Crowns for one unit of each currency on a day, and the day the bank set them
    (a weekend has Friday's)."""
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            answer = await client.get(CNB_URL, params={"date": day.isoformat(), "lang": "EN"})
            answer.raise_for_status()
        rates = TypeAdapter(list[_Rate]).validate_python(json.loads(answer.text, parse_float=Decimal)["rates"])
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        raise RatesUnavailable(f"the Czech National Bank gave no rates for {day}: {type(exc).__name__}") from exc
    return {r.currencyCode: (r.rate / r.amount, r.validFor) for r in rates}


async def add_rates(session: AsyncSession, month: date) -> None:
    """Give every line that is summed the bank's rate and commit. Of the day of the
    charge, for its fee and its refund too, so that the three stay comparable."""
    lines = [
        line for line in await _lines(session, month)
        if line.czk_rate is None and line.kind.casefold() in _SUMMED
    ]
    orders = await _orders(session, {line.order_id for line in lines if line.order_id})
    await session.commit()  # gives the connection back while the bank answers
    by_day: dict[date, list[GoogleReportLine]] = defaultdict(list)
    for line in lines:
        order = orders.get(line.order_id or "")
        day = order.charged_at.astimezone(PRAGUE).date() if order else line.sold_on
        if line.currency == "CZK":
            line.czk_rate, line.rate_day = Decimal(1), day
        else:
            by_day[day].append(line)
    for day, some in by_day.items():
        rates = await _rates_of(day)
        for line in some:
            if line.currency not in rates:
                raise RatesUnavailable(f"the Czech National Bank has no rate for {line.currency} on {day}")
            line.czk_rate, line.rate_day = rates[line.currency]
    await session.commit()


# --- The month ---


@dataclass
class Sum:
    """One country and currency. Refunds are taken off already."""

    gross: Decimal = Decimal(0)  # without VAT: the income for the income tax
    fee: Decimal = Decimal(0)
    gross_czk: Decimal = Decimal(0)
    fee_czk: Decimal = Decimal(0)


@dataclass
class Month:
    month: date
    files: int = 0
    sums: dict[tuple[str, str], Sum] = field(default_factory=dict)
    # What somebody has to look at. Empty is a month that fits.
    problems: list[str] = field(default_factory=list)
    has_rates: bool = True

    @property
    def gross_czk(self) -> Decimal:
        return _crowns(s.gross_czk for s in self.sums.values())

    @property
    def net_czk(self) -> Decimal:
        """What the invoice to Google and the EC sales list are made from."""
        return _crowns(s.gross_czk - s.fee_czk for s in self.sums.values())


def _crowns(parts: Iterable[Decimal]) -> Decimal:
    return sum(parts, Decimal(0)).quantize(HALER, ROUND_HALF_UP)


async def _lines(session: AsyncSession, month: date) -> Sequence[GoogleReportLine]:
    rows = await session.execute(
        select(GoogleReportLine)
        .join(GoogleReport, col(GoogleReport.id) == col(GoogleReportLine.report_id))
        .where(col(GoogleReport.month) == month)
        .order_by(col(GoogleReportLine.id))
    )
    return rows.scalars().all()


async def _orders(session: AsyncSession, ids: set[str]) -> dict[str, GoogleOrder]:
    rows = await session.execute(select(GoogleOrder).where(col(GoogleOrder.order_id).in_(ids)))
    return {o.order_id: o for o in rows.scalars().all()}


async def read_month(session: AsyncSession, month: date) -> Month:
    """The sums of a month and everything about it that does not fit."""
    out = Month(month)
    files = await session.execute(select(GoogleReport.id).where(col(GoogleReport.month) == month))
    out.files = len(files.scalars().all())
    lines = await _lines(session, month)
    orders = await _orders(session, {line.order_id for line in lines if line.order_id})
    by_order: dict[str, list[GoogleReportLine]] = defaultdict(list)
    # A report may reach into the next month, so what counts is where most of it is.
    for [(most, _)] in (days.most_common(1) for days in _months_of(lines).values()):
        if most != month:
            out.problems.append(
                f"a file with mostly {most:%Y-%m} in it. If that is its month, import it again for {most:%Y-%m}"
            )
    for line in lines:
        kind = line.kind.casefold()
        # Tax withheld from us is another matter, whatever type Google gives it.
        if kind in _TAX and "withh" not in line.row.casefold():
            continue
        if kind not in _SUMMED or not line.country or not line.order_id:
            # "Charge rebill", "Adjustment", withholding tax, a type we do not know.
            out.problems.append(
                f"not in the sums, look at it by hand: {line.kind or 'no type'}, {line.order_id or 'no order'}, "
                f"{line.country or 'no country'}, {line.amount} {line.currency}"
            )
            continue
        by_order[line.order_id].append(line)
        total = out.sums.setdefault((line.country, line.currency), Sum())
        # Google writes a refund and a fee with a minus, or may not: the type says it.
        size = abs(line.amount) if kind in (CHARGE, FEE) else -abs(line.amount)
        crowns = size * line.czk_rate if line.czk_rate is not None else Decimal(0)
        out.has_rates = out.has_rates and line.czk_rate is not None
        if kind in (CHARGE, CHARGE_REFUND):
            total.gross += size
            total.gross_czk += crowns
        else:
            total.fee += size
            total.fee_czk += crowns
    for order_id, some in by_order.items():
        out.problems += _order_problems(order_id, some, orders.get(order_id))
    out.problems += await _not_in_a_report(session, month)
    return out


def _months_of(lines: Sequence[GoogleReportLine]) -> dict[int | None, Counter[date]]:
    """How many lines each file has from each month."""
    out: dict[int | None, Counter[date]] = defaultdict(Counter)
    for line in lines:
        out[line.report_id][line.sold_on.replace(day=1)] += 1
    return out


def _order_problems(order_id: str, lines: Sequence[GoogleReportLine], order: GoogleOrder | None) -> list[str]:
    said: list[str] = []
    charges = [abs(x.amount) for x in lines if x.kind.casefold() == CHARGE]
    fees = [x for x in lines if x.kind.casefold() == FEE]
    # A cent, or what the smallest unit of the currency is, for each rounded line.
    decimals = max(_decimals(x.amount) for x in lines)
    slack = Decimal(1).scaleb(-decimals) * (len(fees) + len(charges))
    if len(charges) > 1:
        said.append(f"{order_id}: charged {len(charges)} times")
    if charges and fees:
        percent = sum((x.fee_percent or Decimal(0) for x in fees), Decimal(0))
        fee = sum((abs(x.amount) for x in fees), Decimal(0))
        if abs(fee - sum(charges) * percent / 100) > slack:
            said.append(f"{order_id}: a fee of {fee} is not {percent} % of {sum(charges)}. Does the charge include VAT?")
    elif charges:
        said.append(f"{order_id}: a charge without a fee")
    if order is None:
        said.append(f"{order_id}: in the report, not in our records")
        return said
    if order.is_test:
        said.append(f"{order_id}: a test purchase in our records")
    if order.vat_payer != "google":
        said.append(f"{order_id}: {'no rule for its country' if order.vat_payer is None else 'its VAT is ours to pay'}")
    if order.country != lines[0].country:
        said.append(f"{order_id}: {lines[0].country} in the report, {order.country} in our records")
    without_vat = Decimal(order.total_milliunits - (order.tax_milliunits or 0)) / 1000
    if charges and order.currency == lines[0].currency and abs(charges[0] - without_vat) > slack:
        said.append(f"{order_id}: {charges[0]} in the report, {without_vat} without VAT in our records")
    return said


def _decimals(amount: Decimal) -> int:
    exponent = amount.as_tuple().exponent
    return max(-exponent, 0) if isinstance(exponent, int) else 0


async def _not_in_a_report(session: AsyncSession, month: date) -> list[str]:
    """Our charges of the month that no report has, whatever month it is for."""
    start = datetime(month.year, month.month, 1, tzinfo=PACIFIC)
    end = (start + timedelta(days=32)).replace(day=1)
    rows = await session.execute(
        select(GoogleOrder.order_id)
        .where(
            col(GoogleOrder.is_test).is_(False),
            col(GoogleOrder.total_milliunits) > 0,
            col(GoogleOrder.charged_at) >= start,
            col(GoogleOrder.charged_at) < end,
            col(GoogleOrder.order_id).not_in(
                select(GoogleReportLine.order_id).where(col(GoogleReportLine.order_id).is_not(None))
            ),
        )
        .order_by(col(GoogleOrder.order_id))
    )
    return [f"{order_id}: in our records, in no report" for order_id in rows.scalars().all()]


async def describe(session: AsyncSession, month: date) -> str:
    """The month in plain lines, for the command and the reminder mail."""
    found = await read_month(session, month)
    out = [f"Google Play {month:%Y-%m}: {found.files} report file(s)"]
    for (country, currency), s in sorted(found.sums.items()):
        out.append(f"{country}: price without VAT {s.gross} {currency}, fee {s.fee}, left {s.gross - s.fee}")
    if found.sums and found.has_rates:
        out += [
            f"Income for the income tax: {found.gross_czk} CZK",
            f"Invoice to Google and EC sales list: {found.net_czk} CZK, code 3, customer {settings.google_vat_id}",
        ]
    elif found.sums:
        out.append("No sum in crowns: the exchange rates are missing. Run the command again.")
    payouts = await session.execute(
        select(GooglePayout).where(col(GooglePayout.month) == month).order_by(col(GooglePayout.paid_on))
    )
    out += [f"Paid out on {p.paid_on}: {p.amount} {p.currency} by {p.payer}" for p in payouts.scalars().all()]
    out += [f"CHECK {problem}" for problem in found.problems]
    return "\n".join(out)
