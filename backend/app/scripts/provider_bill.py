"""Keep what an AI provider says a month cost so far, for the admin page.

    docker compose exec backend python -m app.scripts.provider_bill 2026-12 gemini 123.45

Read it from the provider's own page (Google: aistudio.google.com/spend), all
keys together. A later figure of the same month replaces the earlier one.
"""

import argparse
import asyncio
from collections.abc import Sequence
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation

from app.core.config import LLMProvider
from app.db import async_session_factory
from app.models.db_models import ProviderBill


def _month(text: str) -> date:
    return datetime.strptime(text, "%Y-%m").date()


def _crowns(text: str) -> Decimal:
    try:
        amount = Decimal(text)
    except InvalidOperation:
        amount = Decimal(-1)
    if not (amount.is_finite() and 0 <= amount < 10**8):
        raise argparse.ArgumentTypeError(f"not an amount in crowns: {text}")
    return amount


async def main(argv: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("month", type=_month, help="YYYY-MM")
    parser.add_argument("provider", choices=[p.value for p in LLMProvider])
    parser.add_argument("czk", type=_crowns)
    args = parser.parse_args(argv)
    async with async_session_factory() as session:
        await session.merge(ProviderBill(
            month=args.month, provider=args.provider, czk=args.czk, read_on=datetime.now(UTC).date(),
        ))
        await session.commit()
    print(f"{args.month:%Y-%m} {args.provider}: {args.czk} CZK")


if __name__ == "__main__":
    asyncio.run(main())
