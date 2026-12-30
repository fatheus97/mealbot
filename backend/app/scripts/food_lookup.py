"""Nutrition data for ingredient names the reviewed table lacks
(docs/nutrition-design.md, "Names matched by a nightly job").

    python -m app.scripts.food_lookup nightly   # match the names plans still miss
    python -m app.scripts.food_lookup weekly    # one row per food, settle disputes
    python -m app.scripts.food_lookup settle 12 first|second|none   # the owner's word

``nightly`` and ``weekly`` run from systemd timers (deploy/systemd). What they
print are counts; the mail to the owner names foods and nobody.
"""

from __future__ import annotations

import argparse
import asyncio
import html
from collections.abc import Awaitable, Callable, Mapping, Sequence
from datetime import UTC, datetime, timedelta
from itertools import batched
from typing import TYPE_CHECKING, Final, Literal, cast

from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import col, delete, select

from app.core.food_state import WASTE
from app.core.log_config import configure_logging
from app.core.nutrition_reference import (
    Food,
    Lang,
    all_foods,
    english_form,
    is_refused,
    nutrition_reference,
    sorted_form,
)
from app.db import async_session_factory
from app.llm.usage import capture_llm_usage
from app.models.db_models import LearnedFood
from app.scripts.nutrition_gaps import Gap, rank_gaps, stored_plans
from app.services.email_service import alerts_configured, send_email
from app.services.food_lookup import (
    BATCH,
    MAX_FAILURES,
    Dispute,
    Failures,
    Match,
    Name,
    Ruling,
    alike,
    judge,
    match_names,
    same_foods,
)
from app.services.food_names import forget_names
from app.services.nutrition import learned_key
from app.services.token_usage import record_llm_usage

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

# A night costs about 0.0006 EUR a name on the models of December 2026. The rest
# waits for the next night, the names with the most grams first.
MAX_NAMES_A_NIGHT: Final = 60
NOTHING_FITS_DAYS: Final = 30
MAX_KEY: Final = 200  # what the column holds

SendEmail = Callable[[str, str], Awaitable[bool]]


def _askable(gap: Gap) -> bool:
    """Whether the models may be asked about a name at all. Bones and peel count
    in the cook's own words too, which the key can have lost."""
    return (
        len(gap.key) <= MAX_KEY and gap.key.isprintable()
        and not is_refused(gap.lang, gap.key) and not WASTE.search(f"{gap.key} / {gap.written.lower()}")
    )


async def learn(session: AsyncSession, gaps: Sequence[Gap], now: datetime) -> str:
    """Match the missing names nobody asked about yet and store what came out."""
    ref = nutrition_reference()
    foods = all_foods()
    rows = (await session.execute(select(LearnedFood))).scalars().all()
    # A name a review gave a row or refused since, one whose food left the table,
    # and one that found nothing long ago, unless "nothing" is the owner's word.
    old = [
        r for r in rows
        if ref.lookup(cast("Lang", r.lang), r.key) is not None
        or is_refused(cast("Lang", r.lang), r.key) or is_refused("en", r.english)
        or any(f is not None and f not in foods for f in (r.food, r.other_food))
        or (r.food is None and r.closed_at is None and r.checked_at < now - timedelta(days=NOTHING_FITS_DAYS))
    ]
    if old:
        await session.execute(delete(LearnedFood).where(col(LearnedFood.id).in_([r.id for r in old])))
    kept = [r for r in rows if r not in old]
    by_english = {
        english_form(r.english): foods[r.food] for r in kept if r.food and r.other_food is None
    }

    def known(english: str) -> Food | None:
        hit = ref.lookup("en", english)
        return hit[1] if hit is not None else by_english.get(english_form(english))

    new: dict[tuple[str, str], Gap] = {}
    tried = {learned_key(r.lang, r.key) for r in kept}
    for gap in gaps:
        if (key := learned_key(gap.lang, gap.key)) not in tried and _askable(gap):
            new.setdefault(key, gap)
    tonight = list(new.values())[:MAX_NAMES_A_NIGHT]
    # Nothing stays open while the models think, and each batch is kept even
    # when a later one fails.
    await session.commit()
    matched = disputed = nothing = 0
    failures = Failures()

    def store(matches: Sequence[Match]) -> None:
        nonlocal matched, disputed, nothing
        for m in matches:
            session.add(LearnedFood(
                lang=m.name.lang, key=m.name.key, english=m.english,
                food=m.food.id if m.food else None, other_food=m.other.id if m.other else None,
                checked_at=now,
            ))
            if m.food and m.other is None:
                by_english[english_form(m.english)] = m.food
            matched += m.food is not None and m.other is None
            disputed += m.other is not None
            nothing += m.food is None

    for batch in batched(tonight, BATCH, strict=False):
        with capture_llm_usage() as usages:
            try:
                matches = await match_names([Name(g.key, g.written or g.key, g.lang) for g in batch], known, failures)
            finally:
                record_llm_usage(session, user_id=None, surface="food_lookup", usages=usages)
                await session.commit()
        store(matches)
        await session.commit()
    # A name no model answers for while others get an answer is the name's own
    # fault: it counts as "nothing fits", or it would fail every night.
    down = failures.count >= MAX_FAILURES or (failures.count > 0 and not matched + disputed + nothing)
    if not down:
        store([Match(name, "") for name in failures.alone])
        await session.commit()
    waiting = len(new) - matched - disputed - nothing
    said = (
        f"{matched} matched, {disputed} disputed, {nothing} with nothing that fits, "
        f"{waiting} wait; {len(old)} old rows removed"
    )
    if down:
        # What is stored stays; the exit code wakes the failure alert.
        raise SystemExit(f"food_lookup nightly: the models did not answer. {said}")
    return said


async def tidy(session: AsyncSession, now: datetime, send: SendEmail) -> str:
    """One food, one row: names that mean the same thing share it. Where the
    rows differ two models decide, and what they cannot goes to the owner. A
    row with closed_at set stays as it is: a new name can only join its food."""
    foods = all_foods()
    everything = (await session.execute(select(LearnedFood).order_by(col(LearnedFood.id)))).scalars().all()
    rows = [r for r in everything if r.food in foods and (r.other_food is None or r.other_food in foods)]
    await session.commit()  # nothing stays open while the models think
    merged = settled = 0
    with capture_llm_usage() as usages:
        try:
            # ponytail: every name in one question; by first letter or by food
            # group once there are more than a few hundred.
            groups = _same_words(rows) + await same_foods([(r.english, r.key) for r in rows])
            open_rows: list[tuple[list[LearnedFood], str, str]] = [
                ([r], r.food, r.other_food) for r in rows if r.food and r.other_food and r.closed_at is None
            ]
            for group in groups:
                live = sorted((rows[i] for i in group if rows[i].other_food is None), key=lambda r: r.closed_at is None)
                for first, row in zip(live[:1] * len(live), live, strict=True):
                    if not first.food or not row.food or first.food == row.food or row.closed_at is not None:
                        continue
                    if alike(foods[first.food], foods[row.food]):
                        row.food = first.food
                        merged += 1
                    elif not any(row in pair and first in pair for pair, _, _ in open_rows):
                        open_rows.append(([first, row], first.food, row.food))
            rulings = await _rule(open_rows, foods)
        finally:
            record_llm_usage(session, user_id=None, surface="food_lookup", usages=usages)
            await session.commit()
    why: dict[int | None, str] = {}
    for (pair, a, b), ruling in zip(open_rows, rulings, strict=True):
        asked = [(a, b)] if len(pair) == 1 else [(a, None), (b, None)]
        if ruling is None or [(r.food, r.other_food) for r in pair] != asked:
            # No verdict, or an earlier pair changed one of the rows after this
            # was asked: next week.
            continue
        # The first of two may be closed: then only the other moves.
        moves = [r for r in pair if r.closed_at is None]
        if ruling.answer == "different" and len(pair) > 1:
            # Two foods after all, each name keeps its row. One name is never two.
            for row in moves:
                row.closed_at = now
            continue
        if ruling.answer not in ("unsure", "different"):
            for row in moves:
                _settle(row, {"first": a, "second": b}.get(ruling.answer), now)
            settled += 1
            continue
        for row in moves:
            # Unsettled: no figure from either until somebody decides.
            row.food, row.other_food = a, b
            why[row.id] = ruling.why
    await session.commit()
    untold = [r for r in rows if r.id in why]
    told = 0
    if untold and alerts_configured() and await send(*_mail(untold, why, foods)):
        for row in untold:
            row.closed_at = now
        told = len(untold)
        await session.commit()
    return f"{merged} merged, {settled} settled, {len(why)} open, {told} mailed"


def _same_words(rows: Sequence[LearnedFood]) -> list[list[int]]:
    """Groups of rows whose English name is the same words in some order."""
    by_words: dict[str, list[int]] = {}
    for i, row in enumerate(rows):
        by_words.setdefault(sorted_form("en", row.english), []).append(i)
    return [group for group in by_words.values() if len(group) > 1]


async def _rule(
    open_rows: Sequence[tuple[list[LearnedFood], str, str]], foods: Mapping[str, Food],
) -> list[Ruling | None]:
    out: list[Ruling | None] = []
    for batch in batched(open_rows, BATCH, strict=False):
        out += await judge([
            Dispute(" / ".join(dict.fromkeys(f"{r.english} ({r.key})" for r in pair)), foods[a], foods[b])
            for pair, a, b in batch
        ])
    return out


def _settle(row: LearnedFood, food: str | None, now: datetime) -> None:
    row.food, row.other_food, row.checked_at = food, None, now


def _mail(rows: Sequence[LearnedFood], why: Mapping[int | None, str], foods: Mapping[str, Food]) -> tuple[str, str]:
    """The owner's mail: each open name, both rows and what the models said."""
    def line(food_id: str | None) -> str:
        food = foods[food_id or ""]
        return html.escape(
            f"{food.name}: {food.kcal:.0f} kcal, protein {food.protein:.0f} g, "
            f"fat {food.fat:.0f} g, carbohydrate {food.carbohydrate:.0f} g"
        )

    items = "".join(
        f"<li><p><b>{html.escape(r.key)}</b> (no. {r.id})<br>first: {line(r.food)}<br>second: {line(r.other_food)}</p>"
        f"<p>{html.escape(why.get(r.id, ''))}</p></li>"
        for r in rows
    )
    return (
        f"Mealbot: which food is it? ({len(rows)})",
        "<p>The nightly job found two different foods for these ingredient names and could not decide. "
        "Until somebody does, meals with them show no figure for that ingredient.</p>"
        f"<ol>{items}</ol>"
        "<p>To settle one, tell Claude in the Mealbot project just its number, for example "
        "\"food 12 is the first one\", or \"none\" when neither is right.</p>",
    )


async def settle(session: AsyncSession, row_id: int, answer: Literal["first", "second", "none"], now: datetime) -> str:
    row = await session.get(LearnedFood, row_id)
    if row is None or row.other_food is None:
        raise SystemExit(f"no open question number {row_id}")
    _settle(row, {"first": row.food, "second": row.other_food}.get(answer), now)
    row.closed_at = now
    await session.commit()
    # Without the name: whoever runs this may be a session on Claude, which
    # never sees a name from fewer than MIN_HOUSEHOLDS kitchens (nutrition_gaps).
    return f"number {row_id} is settled: {row.food or 'nothing fits'}"


async def main(argv: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Nutrition data for names the reviewed table lacks.")
    jobs = parser.add_subparsers(dest="job", required=True)
    jobs.add_parser("nightly")
    jobs.add_parser("weekly")
    one = jobs.add_parser("settle")
    one.add_argument("id", type=int)
    one.add_argument("answer", choices=["first", "second", "none"])
    args = parser.parse_args(argv)
    try:
        print(f"food_lookup {args.job}: {await _run(args)}")
    except (SQLAlchemyError, OSError) as exc:
        # The kind of error only: the database's own words quote the row, and
        # with it a name out of somebody's plan.
        raise SystemExit(f"food_lookup {args.job}: the database failed: {type(exc).__name__}") from None
    except HTTPException as exc:
        # The AI client's error can quote an answer, and an answer names foods.
        raise SystemExit(f"food_lookup {args.job}: no model answered: {exc.status_code}") from None


async def _run(args: argparse.Namespace) -> str:
    now = datetime.now(UTC)
    gaps = rank_gaps(await stored_plans(), nutrition_reference(), min_households=1)[0] if args.job == "nightly" else []
    async with async_session_factory() as session:
        if args.job == "nightly":
            await forget_names(session, now.date())
            await session.commit()
            return await learn(session, gaps, now)
        if args.job == "weekly":
            return await tidy(session, now, send_email)
        return await settle(session, args.id, args.answer, now)


if __name__ == "__main__":
    configure_logging()  # It strips the values an error quotes; basicConfig prints them.
    asyncio.run(main())
