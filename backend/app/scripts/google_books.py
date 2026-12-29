"""The books for sales through Google Play.

Who sells in a country and who pays the VAT:

    docker compose exec backend python -m app.scripts.google_books rules
    docker compose exec backend python -m app.scripts.google_books rule DE 2027-03-01 developer google
    docker compose exec backend python -m app.scripts.google_books drop-rule DE 2027-03-01

``rule`` adds one, or changes the one of that day. Both write the result onto the
charges it covers. A rule holds until the next one for the same country.

The month, from the earnings report of the Play Console (Download reports,
Financial), which is there about the fifth of the next month:

    docker compose exec -T backend python -m app.scripts.google_books import 2027-04 < earnings_202704.zip
    docker compose exec backend python -m app.scripts.google_books month 2027-04
    docker compose exec backend python -m app.scripts.google_books payout 2027-04 2027-05-17 123.45 EUR "Google Commerce Limited"

A report imported for the wrong month moves when it is imported again for the right one.
``month`` prints the income, what to invoice Google and every line that does not fit.
"""

import argparse
import asyncio
import sys
from collections.abc import Sequence
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation

from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.db import async_session_factory
from app.models.db_models import GoogleCountryRule, GooglePayout
from app.services.google_books import (
    BadReport,
    RatesUnavailable,
    add_rates,
    describe,
    import_report,
)
from app.services.google_play_service import settle_orders

PARTIES = ("google", "developer")


def _country(value: str) -> str:
    if len(value) != 2 or not value.isascii() or not value.isalpha():
        raise argparse.ArgumentTypeError("two letters, such as DE (Greece is GR)")
    return value.upper()


def _month(value: str) -> date:
    try:
        return datetime.strptime(value, "%Y-%m").date()
    except ValueError as exc:
        raise argparse.ArgumentTypeError("a month such as 2027-04") from exc


def _money(value: str) -> Decimal:
    try:
        return Decimal(value)
    except InvalidOperation as exc:
        raise argparse.ArgumentTypeError("an amount such as 123.45") from exc


def _arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="google_books")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("rules", help="list the rules")
    rule = commands.add_parser("rule", help="add or change one")
    rule.add_argument("country", type=_country)
    rule.add_argument("valid_from", type=date.fromisoformat)
    rule.add_argument("seller", choices=PARTIES)
    rule.add_argument("vat_payer", choices=PARTIES)
    drop = commands.add_parser("drop-rule", help="remove one that was a mistake")
    drop.add_argument("country", type=_country)
    drop.add_argument("valid_from", type=date.fromisoformat)
    for name, does in (("import", "keep an earnings report, read from stdin"), ("month", "print a month")):
        commands.add_parser(name, help=does).add_argument("month", type=_month)
    payout = commands.add_parser("payout", help="note what Google sent")
    payout.add_argument("month", type=_month)
    payout.add_argument("paid_on", type=date.fromisoformat)
    payout.add_argument("amount", type=_money)
    payout.add_argument("currency", type=str.upper)
    payout.add_argument("payer")
    return parser.parse_args(argv)


async def set_rule(session: AsyncSession, rule: GoogleCountryRule) -> None:
    await session.merge(rule)
    await session.flush()
    await settle_orders(session)
    await session.commit()


async def drop_rule(session: AsyncSession, country: str, valid_from: date) -> None:
    rule = await session.get(GoogleCountryRule, (country, valid_from))
    if rule is None:
        raise SystemExit(f"no rule for {country} from {valid_from}")
    await session.delete(rule)
    await session.flush()
    await settle_orders(session)
    await session.commit()


async def _of_month(session: AsyncSession, args: argparse.Namespace) -> None:
    if args.command == "import":
        try:
            count = await import_report(session, args.month, sys.stdin.buffer.read(), datetime.now(UTC))
        except BadReport as exc:
            raise SystemExit(f"nothing imported: {exc}") from None
        print(f"this file is here already, now for {args.month:%Y-%m}" if count is None else f"{count} lines imported")
    elif args.command == "payout":
        await session.merge(GooglePayout(
            month=args.month, paid_on=args.paid_on, amount=args.amount, currency=args.currency, payer=args.payer,
        ))
        await session.commit()
    try:
        await add_rates(session, args.month)
    except RatesUnavailable as exc:
        print(exc)
    print(await describe(session, args.month))


async def main(argv: Sequence[str] | None = None) -> None:
    args = _arguments(argv)
    async with async_session_factory() as session:
        if args.command in ("import", "month", "payout"):
            return await _of_month(session, args)
        if args.command == "drop-rule":
            await drop_rule(session, args.country, args.valid_from)
        if args.command == "rule":
            await set_rule(
                session,
                GoogleCountryRule(
                    country=args.country, valid_from=args.valid_from,
                    seller=args.seller, vat_payer=args.vat_payer,
                ),
            )
        rules = (
            await session.execute(
                select(GoogleCountryRule).order_by(
                    col(GoogleCountryRule.country), col(GoogleCountryRule.valid_from)
                )
            )
        ).scalars().all()
    for r in rules:
        print(f"{r.country} from {r.valid_from}: sold by {r.seller}, VAT paid by {r.vat_payer}")


if __name__ == "__main__":
    asyncio.run(main())
