"""The rules for who sells a Google Play subscription in a country and who pays its VAT.

    docker compose exec backend python -m app.scripts.google_books rules
    docker compose exec backend python -m app.scripts.google_books rule DE 2027-03-01 developer google

``rule`` adds one, or changes the one of that day, and writes it onto the charges it
covers. A rule holds until the next one for the same country.
"""

import argparse
import asyncio
from collections.abc import Sequence
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.db import async_session_factory
from app.models.db_models import GoogleCountryRule
from app.services.google_play_service import settle_orders

PARTIES = ("google", "developer")


def _country(value: str) -> str:
    if len(value) != 2 or not value.isascii() or not value.isalpha():
        raise argparse.ArgumentTypeError("two letters, such as DE (Greece is GR)")
    return value.upper()


def _arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="google_books")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("rules", help="list the rules")
    rule = commands.add_parser("rule", help="add or change one")
    rule.add_argument("country", type=_country)
    rule.add_argument("valid_from", type=date.fromisoformat)
    rule.add_argument("seller", choices=PARTIES)
    rule.add_argument("vat_payer", choices=PARTIES)
    return parser.parse_args(argv)


async def set_rule(session: AsyncSession, rule: GoogleCountryRule) -> None:
    await session.merge(rule)
    await session.flush()
    await settle_orders(session)
    await session.commit()


async def main(argv: Sequence[str] | None = None) -> None:
    args = _arguments(argv)
    async with async_session_factory() as session:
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
