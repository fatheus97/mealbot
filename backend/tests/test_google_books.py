"""Google Play's monthly report: reading the file, the sums and what does not fit.

The files are made up after Google's description; no real one has been seen yet.
"""

from __future__ import annotations

import io
import json
import sys
import zipfile
from datetime import UTC, date, datetime
from decimal import Decimal

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.db_models import GoogleCountryRule, GoogleOrder, GoogleReport, GoogleReportLine
from app.scripts import google_books as command
from app.scripts.google_books import _arguments, drop_rule
from app.services.google_books import (
    BadReport,
    RatesUnavailable,
    add_rates,
    describe,
    import_report,
    read_month,
    read_report,
)

APRIL = date(2027, 4, 1)
NOW = datetime(2027, 5, 6, 8, tzinfo=UTC)
COLUMNS = (
    "Description", "Transaction Date", "Transaction Time", "Tax Type", "Transaction Type", "Refund Type",
    "SKU ID", "Buyer Country", "Buyer Postcode", "Buyer Currency", "Amount (Buyer Currency)",
    "Currency Conversion Rate", "Merchant Currency", "Amount (Merchant Currency)", "Service Fee %", "Fee Description",
)
FULL_RATES = {"2027-04-12": {"EUR": (1, "24.500"), "HUF": (100, "6.250")}, "2027-04-20": {"EUR": (1, "25.000")}}


def _line(order: str, kind: str, amount: str, *, country: str = "DE", currency: str = "EUR",
          percent: str = "", day: str = "Apr 12, 2027") -> dict[str, str]:
    return dict.fromkeys(COLUMNS, "") | {
        "Description": order, "Transaction Date": day, "Transaction Type": kind, "Buyer Country": country,
        "Buyer Currency": currency, "Amount (Buyer Currency)": amount, "Service Fee %": percent,
    }


def _sale(order: str, **where: str) -> list[dict[str, str]]:
    """4.99 EUR with German VAT, 15 % for Google in its two parts."""
    return [
        _line(order, "Charge", "4.19", **where), _line(order, "Tax", "0.80", **where),
        _line(order, "Google fee", "-0.42", percent="10", **where),
        _line(order, "Google fee", "-0.21", percent="5", **where),
    ]


def _csv(rows: list[dict[str, str]], columns: tuple[str, ...] = COLUMNS) -> str:
    quoted = [columns, *([row[c] for c in columns] for row in rows)]
    return "\r\n".join(",".join(f'"{cell}"' for cell in row) for row in quoted) + "\r\n"


def _zip(text: str, name: str = "earnings_202704.csv") -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr(name, text.encode("utf-16"))
    return out.getvalue()


def _order(order_id: str, **fields: object) -> GoogleOrder:
    order = GoogleOrder(
        order_id=order_id, charged_at=datetime(2027, 4, 12, 20, tzinfo=UTC), total_milliunits=4990,
        tax_milliunits=800, currency="EUR", country="DE", seller="developer", vat_payer="google",
        state="PROCESSED", asked_ms=1,
    )
    for name, value in fields.items():
        setattr(order, name, value)
    return order


@pytest.fixture
def bank(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The bank's rates by day; the days it was asked about."""
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        day = request.url.params["date"]
        asked.append(day)
        if day not in FULL_RATES:
            return httpx.Response(503)
        rates = ",".join(
            f'{{"validFor":"{day}","currencyCode":"{code}","amount":{per},"rate":{rate},"country":"x"}}'
            for code, (per, rate) in FULL_RATES[day].items()
        )
        return httpx.Response(200, text=f'{{"rates":[{rates}]}}')

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(answer), **kw))
    return asked


class TestFile:
    def test_the_same_report_zipped_or_not_in_either_encoding(self) -> None:
        text = _csv(_sale("GPA.1"))
        read = [read_report(c) for c in (_zip(text), text.encode("utf-16"), text.encode(), text.encode("utf-8-sig"))]
        assert len({digest for digest, _ in read}) == 1
        for _, lines in read:
            assert [(x.kind, x.amount, x.fee_percent) for x in lines] == [
                ("Charge", Decimal("4.19"), None), ("Tax", Decimal("0.80"), None),
                ("Google fee", Decimal("-0.42"), Decimal(10)), ("Google fee", Decimal("-0.21"), Decimal(5)),
            ]
            assert lines[0].sold_on == date(2027, 4, 12) and json.loads(lines[0].row)["Description"] == "GPA.1"

    def test_columns_are_found_by_name_and_new_ones_are_kept(self) -> None:
        rows = [r | {"Sales Channel": "In-app"} for r in _sale("GPA.1")]
        shuffled = ("Sales Channel", *reversed(COLUMNS))
        _, lines = read_report(_csv(rows, shuffled).encode())
        assert (lines[0].order_id, lines[0].country, lines[0].amount) == ("GPA.1", "DE", Decimal("4.19"))
        assert json.loads(lines[0].row)["Sales Channel"] == "In-app"

    @pytest.mark.parametrize(("content", "says"), [
        (b"", "no lines"),
        (b"PK\x03\x04 not a zip", "broken zip"),
        (b"\xff\xff\x00", "neither UTF-8"),
        (_csv([]).encode(), "no lines"),
        (_zip("", "readme.txt"), "no lines"),
        (_csv(_sale("GPA.1"), COLUMNS[1:]).encode(), "no column 'Description'"),
        (_csv([_line("GPA.1", "Charge", "NaN")]).encode(), "not an amount"),
        (_csv([_line("GPA.1", "Charge", "")]).encode(), "not an amount"),
        (_csv([_line("GPA.1", "Charge", "1", day="2027-04-12")]).encode(), "not a date"),
        (_csv(_sale("GPA.1")).encode() + b'"GPA.2","x"\r\n', "another number of columns"),
    ])
    def test_what_is_no_report_is_refused_whole(self, content: bytes, says: str) -> None:
        with pytest.raises(BadReport, match=says):
            read_report(content)

    async def test_a_file_counts_once_and_a_correction_adds_to_it(self, db_session: AsyncSession, bank: list[str]) -> None:
        text = _csv(_sale("GPA.1"))
        zipped = _zip(text)  # once: a zip carries the time it was made
        assert await import_report(db_session, APRIL, zipped, NOW) == 4
        assert await import_report(db_session, APRIL, text.encode(), NOW) is None
        fix = _csv([_line("GPA.1", "Charge refund", "-1.00"), _line("GPA.1", "Google fee refund", "0.15")])
        assert await import_report(db_session, APRIL, fix.encode(), NOW) == 2
        month = await read_month(db_session, APRIL)
        assert month.files == 2
        assert (month.sums["DE", "EUR"].gross, month.sums["DE", "EUR"].fee) == (Decimal("3.19"), Decimal("0.48"))
        kept = (await db_session.execute(select(GoogleReport.content).order_by(col(GoogleReport.id)))).scalars().all()
        assert kept == [zipped, fix.encode()]


    async def test_a_mistyped_month_is_said_and_put_right(self, db_session: AsyncSession) -> None:
        may, text = date(2027, 5, 1), _csv(_sale("GPA.1") + [_line("GPA.2", "Charge", "4.19", day="May 1, 2027")])
        await import_report(db_session, may, _zip(text), NOW)
        wrong = await read_month(db_session, may)
        assert "a file with mostly 2027-04 in it. If that is its month, import it again for 2027-04" in wrong.problems
        assert await import_report(db_session, APRIL, text.encode(), NOW) is None
        assert (await read_month(db_session, may)).files == 0
        right = await read_month(db_session, APRIL)
        assert right.files == 1 and not any("mostly" in p for p in right.problems)

    async def test_only_what_is_summed_needs_a_rate(self, db_session: AsyncSession, bank: list[str]) -> None:
        rows = [*_sale("GPA.1"), _line("GPA.1", "Tax", "1", currency="XXX"), _line("", "Adjustment", "1", currency="")]
        await import_report(db_session, APRIL, _csv(rows).encode(), NOW)
        await add_rates(db_session, APRIL)
        assert (await read_month(db_session, APRIL)).net_czk == Decimal("87.22")


class TestMonth:
    async def _import(self, session: AsyncSession, rows: list[dict[str, str]]) -> None:
        await import_report(session, APRIL, _csv(rows).encode(), NOW)

    async def test_the_sums_and_the_crowns(self, db_session: AsyncSession, bank: list[str]) -> None:
        hungary = {"country": "HU", "currency": "HUF"}
        await self._import(db_session, [
            *_sale("GPA.1"),
            *_sale("GPA.2..0", day="May 1, 2027"),  # ours says 20 April, and ours is the day that counts
            _line("GPA.3", "Charge", "1,574", **hungary), _line("GPA.3", "Google fee", "-236", percent="15", **hungary),
            _line("GPA.4", "Charge", "81.82", country="CZ", currency="CZK"),
            _line("GPA.4", "Google fee", "-12.27", percent="15%", country="CZ", currency="CZK"),
            # Refunded in full in the same month.
            *_sale("GPA.5"), _line("GPA.5", "Charge refund", "-4.19"), _line("GPA.5", "Tax", "-0.80"),
            _line("GPA.5", "Google fee refund", "0.63"),
        ])
        db_session.add_all([
            _order("GPA.1"), _order("GPA.2..0", charged_at=datetime(2027, 4, 19, 23, tzinfo=UTC)), _order("GPA.5"),
            _order("GPA.3", country="HU", currency="HUF", total_milliunits=1_999_000, tax_milliunits=425_000),
            _order("GPA.4", country="CZ", currency="CZK", total_milliunits=99_000, tax_milliunits=17_180),
        ])
        await db_session.commit()
        await add_rates(db_session, APRIL)
        month = await read_month(db_session, APRIL)
        assert month.problems == []
        assert {k: (s.gross, s.fee) for k, s in month.sums.items()} == {
            ("DE", "EUR"): (Decimal("8.38"), Decimal("1.26")), ("HU", "HUF"): (Decimal(1574), Decimal(236)),
            ("CZ", "CZK"): (Decimal("81.82"), Decimal("12.27")),
        }
        # 4.19 x 24.5 + 4.19 x 25 + 1574 x 0.0625 + 81.82, and the fees the same way.
        assert month.gross_czk == Decimal("387.60")
        assert month.net_czk == Decimal("329.40")
        assert sorted(bank) == ["2027-04-12", "2027-04-20"]  # crowns are not exchanged
        await add_rates(db_session, APRIL)
        assert len(bank) == 2  # what has a rate keeps it
        said = await describe(db_session, APRIL)
        assert "EC sales list: 329.40 CZK, code 3, customer IE9825613N" in said and "CHECK" not in said

    @pytest.mark.parametrize(("rows", "order", "says"), [
        ([_line("GPA.1", "Adjustment", "-3.00")], None, "not in the sums, look at it by hand: Adjustment, GPA.1, DE, -3.00 EUR"),
        ([_line("", "Withholding", "-1.00", country="")], None, "by hand: Withholding, no order, no country, -1.00 EUR"),
        ([_line("GPA.1", "Tax", "-1.00") | {"Tax Type": "TAIWAN_WITHHOLDING_TAX"}], None, "by hand: Tax, GPA.1, DE"),
        ([_line("GPA.1", "Charge rebill", "4.19")], None, "by hand: Charge rebill"),
        (_sale("GPA.1"), None, "GPA.1: in the report, not in our records"),
        (_sale("GPA.1") + _sale("GPA.1"), _order("GPA.1"), "GPA.1: charged 2 times"),
        ([_line("GPA.1", "Charge", "4.99"), _line("GPA.1", "Google fee", "-0.63", percent="15")], _order("GPA.1"),
         "a fee of 0.63 is not 15 % of 4.99. Does the charge include VAT?"),
        ([_line("GPA.1", "Charge", "4.19")], _order("GPA.1"), "GPA.1: a charge without a fee"),
        (_sale("GPA.1"), _order("GPA.1", total_milliunits=9990), "4.19 in the report, 9.19 without VAT in our records"),
        (_sale("GPA.1"), _order("GPA.1", country="FR"), "GPA.1: DE in the report, FR in our records"),
        (_sale("GPA.1"), _order("GPA.1", vat_payer="developer"), "GPA.1: its VAT is ours to pay"),
        (_sale("GPA.1"), _order("GPA.1", vat_payer=None), "GPA.1: no rule for its country"),
        (_sale("GPA.1"), _order("GPA.1", is_test=True), "GPA.1: a test purchase in our records"),
    ])
    async def test_what_does_not_fit_is_said(
        self, db_session: AsyncSession, rows: list[dict[str, str]], order: GoogleOrder | None, says: str,
    ) -> None:
        await self._import(db_session, rows)
        if order is not None:
            db_session.add(GoogleOrder(**order.model_dump(exclude={"id"})))
            await db_session.commit()
        assert any(says in p for p in (await read_month(db_session, APRIL)).problems)

    async def test_our_charges_that_no_report_has(self, db_session: AsyncSession) -> None:
        await import_report(db_session, date(2027, 5, 1), _csv(_sale("GPA.late")).encode(), NOW)
        db_session.add_all([
            _order("GPA.lost"), _order("GPA.late"),  # Google put it into May
            _order("GPA.free", total_milliunits=0), _order("GPA.test", is_test=True),
            # Still March in California, and already May there an hour after this one.
            _order("GPA.march", charged_at=datetime(2027, 4, 1, 6, 59, tzinfo=UTC)),
            _order("GPA.last", charged_at=datetime(2027, 5, 1, 6, 59, tzinfo=UTC)),
        ])
        await db_session.commit()
        assert (await read_month(db_session, APRIL)).problems == [
            "GPA.last: in our records, in no report", "GPA.lost: in our records, in no report",
        ]

    async def test_without_a_rate_there_is_no_sum_in_crowns(self, db_session: AsyncSession, bank: list[str]) -> None:
        await self._import(db_session, _sale("GPA.1", day="Apr 13, 2027"))
        with pytest.raises(RatesUnavailable, match="2027-04-13"):
            await add_rates(db_session, APRIL)
        said = await describe(db_session, APRIL)
        assert "No sum in crowns" in said and "CZK" not in said
        await import_report(db_session, date(2027, 6, 1), _csv(_sale("GPA.9", currency="XXX")).encode(), NOW)
        with pytest.raises(RatesUnavailable, match="no rate for XXX"):
            await add_rates(db_session, date(2027, 6, 1))


class TestCommand:
    @pytest.fixture(autouse=True)
    def _session(self, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
        class Factory:
            async def __aenter__(self) -> AsyncSession:
                return db_session

            async def __aexit__(self, *_: object) -> None:
                return None

        monkeypatch.setattr(command, "async_session_factory", Factory)

    async def test_import_then_payout(
        self, db_session: AsyncSession, bank: list[str], monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        class Stdin:
            buffer = io.BytesIO(_zip(_csv(_sale("GPA.1"))))

        monkeypatch.setattr(sys, "stdin", Stdin)
        db_session.add(_order("GPA.1"))
        await db_session.commit()
        await command.main(["import", "2027-04"])
        said = capsys.readouterr().out
        assert "4 lines imported" in said and "EC sales list: 87.22 CZK" in said
        Stdin.buffer.seek(0)
        await command.main(["import", "2027-04"])
        assert "this file is here already" in capsys.readouterr().out
        await command.main(["payout", "2027-04", "2027-05-17", "3.56", "eur", "Google Commerce Limited"])
        assert "Paid out on 2027-05-17: 3.56 EUR by Google Commerce Limited" in capsys.readouterr().out

    async def test_a_file_that_is_no_report_says_why(self, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
        class Stdin:
            buffer = io.BytesIO(b"PK broken")

        monkeypatch.setattr(sys, "stdin", Stdin)
        with pytest.raises(SystemExit, match="nothing imported: a broken zip file"):
            await command.main(["import", "2027-04"])
        assert (await db_session.execute(select(GoogleReportLine))).scalars().all() == []

    async def test_a_rule_that_was_a_mistake_goes_and_its_mark_with_it(self, db_session: AsyncSession) -> None:
        db_session.add(GoogleCountryRule(country="DE", valid_from=APRIL, seller="developer", vat_payer="google"))
        order = _order("GPA.1")
        db_session.add(order)
        await db_session.commit()
        await drop_rule(db_session, "DE", APRIL)
        await db_session.refresh(order)
        assert (order.seller, order.vat_payer) == (None, None)
        with pytest.raises(SystemExit, match="no rule for DE"):
            await drop_rule(db_session, "DE", APRIL)

    @pytest.mark.parametrize("wrong", [
        ["import", "April"], ["month", "2027-13"], ["payout", "2027-04", "2027-05-17", "a lot", "EUR", "Google"],
    ])
    def test_a_mistyped_command_is_refused(self, wrong: list[str]) -> None:
        with pytest.raises(SystemExit):
            _arguments(wrong)
