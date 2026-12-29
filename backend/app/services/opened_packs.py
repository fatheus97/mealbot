"""Packs a cook leaves open (docs/opened-packs.md).

Half a tin of olives keeps two weeks, not the two years printed on it. A meal
says how much it used, so the fridge knows without being told: what is left of
a pack becomes a row of its own, with the day it was opened and the date
FoodKeeper gives an open one. From there everything that reads the date (what
to use soon, what a new plan may count on) works as for any other food.
"""

from datetime import date, timedelta
from typing import Final

from app.core.tins import tin_of
from app.models.plan_models import ConsumedBatch, IngredientAmount, StockItemDTO
from app.services.fridge_dates import FridgeDates
from app.services.fridge_service import allocate_fifo, taken_from

# ponytail: the fridge does not know its packs, only grams, so a row is one
# pack up to this size and several of it above. Until a scan keeps "2 x 100 g"
# apart, all of what is left of a smaller row counts as open.
_LARGEST_PACK: Final = 1000.0
# A piece this heavy is a pack itself (a yoghurt, a mozzarella). Lighter ones
# come several in a pack (frankfurters).
_PIECE_IS_A_PACK: Final = 100.0
# Below it what is left, or what is missing from a full pack, is rounding.
_NOISE_GRAMS: Final = 1.0


def _pack_grams(row: StockItemDTO) -> float:
    tin = tin_of(row.name)
    if row.unit == "ks" and row.piece_grams and (tin or row.piece_grams >= _PIECE_IS_A_PACK):
        return row.piece_grams
    return tin.grams if tin else _LARGEST_PACK


def left_open(row: StockItemDTO, day: date, dates: FridgeDates) -> StockItemDTO | None:
    """What is left open of ``row``, which a cook of ``day`` just took from, as
    a row of its own. None: nothing is, it was open before, or the food keeps
    as long either way.

    The date is the earlier of the pack's own and the table's, so opening never
    makes a date later. A food the table has no figure for keeps its date and is
    marked to use soon."""
    opened = dates.once_opened(row.name) if row.opened_on is None else None
    if opened is None:
        return None
    pack = _pack_grams(row)
    grams = row.quantity_grams % pack
    if min(grams, pack - grams) < _NOISE_GRAMS:
        return None
    update: dict[str, object] = {"id": None, "quantity_grams": grams, "opened_on": day}
    if opened.days is None:
        update["need_to_use"] = True
    else:
        until = day + timedelta(days=opened.days)
        if row.expiration_date is None or until < row.expiration_date:
            update |= {"expiration_date": until, "date_kind": "estimated_table"}
    return row.model_copy(update=update)


def cook_from(
    by_name: dict[str, list[StockItemDTO]],
    ingredients: list[IngredientAmount],
    *,
    day: date,
    dates: FridgeDates,
    skip_dated_before: date | None = None,
) -> tuple[list[StockItemDTO], list[ConsumedBatch]]:
    """The fridge after a cook of ``day`` took ``ingredients`` out of
    ``by_name`` (allocate_fifo), and what it took, one entry a row, so an uncook
    can put it back."""
    before = [(row, row.quantity_grams) for rows in by_name.values() for row in rows]
    allocate_fifo(by_name, ingredients, skip_dated_before=skip_dated_before)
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
