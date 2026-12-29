"""Packs a cook leaves open (docs/opened-packs.md).

Half a tin of olives keeps two weeks, not the two years printed on it. A meal
says how much it used, so the fridge knows without being told: what is left of
a pack becomes a row of its own, with the day it was opened and the date
FoodKeeper gives an open one. From there everything that reads the date (what
to use soon, what a new plan may count on) works as for any other food.
"""

from collections.abc import Iterable, Mapping, Sequence
from datetime import date, timedelta
from typing import Final

from app.core.tins import tin_of
from app.models.plan_models import ConsumedBatch, IngredientAmount, StockItemDTO
from app.services.fridge_dates import FridgeDates, Opened
from app.services.fridge_service import (
    allocate_fifo,
    fridge_bucket,
    merge_into_fridge_buckets,
    stock_key,
    taken_from,
)

# ponytail: the fridge does not know its packs, only grams, so a row is one
# pack up to this size and several of it above. Until a scan keeps "2 x 100 g"
# apart, all of what is left of a smaller row counts as open.
_LARGEST_PACK: Final = 1000.0
# A piece is a pack of its own (a yoghurt, a mozzarella, a tub of paste). A
# lighter one is a slice, and Opened.several names what comes several in a pack.
_LIGHTEST_PACK: Final = 30.0
# Below it what is left, or what is missing from a full pack, is rounding.
_NOISE_GRAMS: Final = 1.0


def _pack_grams(row: StockItemDTO | ConsumedBatch, dates: FridgeDates) -> float:
    tin, opened = tin_of(row.name), dates.once_opened(row.name)
    several = opened is not None and opened.several
    sizes = [row.pack_grams] if row.pack_grams else []
    if row.unit == "ks" and row.piece_grams and (tin or (row.piece_grams >= _LIGHTEST_PACK and not several)):
        sizes.append(row.piece_grams)
    # Three tubs in one sleeve: the tub is what is opened.
    return min(sizes) if sizes else tin.grams if tin else _LARGEST_PACK


def left_open(row: StockItemDTO, day: date, dates: FridgeDates) -> StockItemDTO | None:
    """What is left open of ``row``, which a cook of ``day`` just took from, as
    a row of its own. None: nothing is, it was open by then, or the food keeps
    as long either way. A meal ticked off after one that came later opened the
    pack on its own, earlier day.

    The date is the earlier of the pack's own and the table's, so opening never
    makes a date later. A food the table has no figure for keeps its date and is
    marked to use soon."""
    opened = dates.once_opened(row.name) if row.opened_on is None or day < row.opened_on else None
    if opened is None:
        return None
    grams = row.quantity_grams
    if row.opened_on is None:
        pack = _pack_grams(row, dates)
        grams %= pack
        if pack - grams < _NOISE_GRAMS:
            return None
    if grams < _NOISE_GRAMS:
        return None
    return _as_open(row, grams, day, opened)


def _as_open(row: StockItemDTO, grams: float, day: date, opened: Opened) -> StockItemDTO:
    update: dict[str, object] = {"id": None, "quantity_grams": grams, "opened_on": day}
    if opened.days is None:
        update["need_to_use"] = True
    else:
        until = day + timedelta(days=opened.days)
        if row.expiration_date is None or until < row.expiration_date:
            update |= {"expiration_date": until, "date_kind": "estimated_table"}
    return row.model_copy(update=update)


def opened_by_hand(
    rows: Sequence[StockItemDTO], stored: Iterable[StockItemDTO], dates: FridgeDates
) -> list[StockItemDTO]:
    """``rows`` of a save, where a row that says it is open and was closed until
    now had one of its packs opened: a sandwich or a snack that no meal knows of.
    That one gets the date of an open pack, unless its date was typed in the same
    save, and the other packs stay a closed row."""
    closed = {row.id: row for row in stored if row.id is not None and row.opened_on is None}
    out: list[StockItemDTO] = []
    for row in rows:
        before = closed.get(row.id) if row.id is not None else None
        if before is None or row.opened_on is None:
            out.append(row)
            continue
        pack = _pack_grams(row, dates)
        grams = row.quantity_grams % pack
        if grams < _NOISE_GRAMS or pack - grams < _NOISE_GRAMS:
            grams = min(pack, row.quantity_grams)
        if row.quantity_grams - grams >= _NOISE_GRAMS:
            out.append(row.model_copy(update={"quantity_grams": row.quantity_grams - grams, "opened_on": None}))
        opened = dates.once_opened(row.name)
        if opened is None or row.expiration_date != before.expiration_date:
            out.append(row.model_copy(update={"id": None, "quantity_grams": grams}))
        else:
            out.append(_as_open(row, grams, row.opened_on, opened))
    return out


def cook_from(
    by_name: dict[str, list[StockItemDTO]],
    ingredients: list[IngredientAmount],
    *,
    day: date,
    dates: FridgeDates,
    skip_dated_before: date | None = None,
    spoken_for: Mapping[str, float] | None = None,
) -> tuple[list[StockItemDTO], list[ConsumedBatch]]:
    """The fridge after a cook of ``day`` took ``ingredients`` out of
    ``by_name`` (allocate_fifo), and what it took, one entry a row, so an uncook
    can put it back."""
    before = [(row, row.quantity_grams) for rows in by_name.values() for row in rows]
    allocate_fifo(by_name, ingredients, skip_dated_before=skip_dated_before, day=day, spoken_for=spoken_for)
    fridge: list[StockItemDTO] = []
    used: list[ConsumedBatch] = []
    for row, had in before:
        rest = None
        if row.quantity_grams < had:
            rest = left_open(row, day, dates)
            used.append(taken_from(row, had - row.quantity_grams, rest))
        closed = row.quantity_grams - (rest.quantity_grams if rest else 0.0)
        if closed > 0:
            fridge.append(row.model_copy(update={"quantity_grams": closed}))
        if rest:
            fridge.append(rest)
    return fridge, used


def put_back(stock: list[StockItemDTO], used: list[ConsumedBatch], dates: FridgeDates) -> list[StockItemDTO]:
    """The fridge after an uncook put ``used`` back, the reverse of cook_from.

    A pack this cook opened is closed again when what it left is still there as
    it left it. When another meal took from it since, the packs that are whole
    again close, at most as much as this cook found, and the rest stays open.

    ponytail: packs that several meals used can stay open when those are not
    undone last one first. Only the cook that opened a pack recorded its date as
    a closed one, and that record can be used up by then. It is used sooner than
    it must be, never later."""
    # A rest that is as the cook left it goes first, before anything joins its
    # row. One that is not goes last: what came out of an open pack may be the
    # same pack, and only together do they make it whole.
    def turn(batch: ConsumedBatch) -> int:
        if batch.left_open is None:
            return 1
        return 0 if _as_left(_row_of(stock, batch.left_open), batch.left_open) else 2

    for batch in sorted(used, key=turn):
        rest = batch.left_open
        if rest is None:
            stock = merge_into_fridge_buckets(stock, [batch])
            continue
        there = _row_of(stock, rest)
        if there is None:
            # A meal of an earlier day moved the day back since: the same pack.
            there = next((row for row in stock if _opened_before(row, rest)), None)
            rest = there or rest
            closed_at_most = 0.0
        else:
            closed_at_most = batch.quantity_grams + rest.quantity_grams
        total = batch.quantity_grams + (there.quantity_grams if there else 0.0)
        if closed_at_most and _as_left(there, rest):
            closed = total
        elif batch.opened_on is not None:
            closed = 0.0
        else:
            pack = _pack_grams(batch, dates)
            closed = min(total, closed_at_most, (total + _NOISE_GRAMS) // pack * pack)
        back: list[StockItemDTO | ConsumedBatch] = []
        if closed:
            back.append(batch.model_copy(update={"quantity_grams": closed}))
        if total > closed:
            back.append(rest.model_copy(update={"quantity_grams": total - closed}))
        stock = merge_into_fridge_buckets([row for row in stock if row is not there], back)
    return stock


def _row_of(stock: list[StockItemDTO], rest: StockItemDTO) -> StockItemDTO | None:
    return next((row for row in stock if fridge_bucket(row) == fridge_bucket(rest)), None)


def _opened_before(row: StockItemDTO, rest: StockItemDTO) -> bool:
    return (
        stock_key(row.name) == stock_key(rest.name)
        and row.opened_on is not None
        and rest.opened_on is not None
        and row.opened_on < rest.opened_on
    )


def _as_left(row: StockItemDTO | None, rest: StockItemDTO) -> bool:
    return row is not None and abs(row.quantity_grams - rest.quantity_grams) < _NOISE_GRAMS
