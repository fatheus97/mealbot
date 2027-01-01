"""Fridge persistence + FIFO allocation helpers.

Extracted from `app.api.fridge` so the meal-plan pipeline can depend on
fridge business logic without reaching into a sibling router module.
The HTTP handlers in `app.api.fridge` are thin wrappers over these
functions; tests import the pure helpers directly.
"""
import re
import unicodedata
from collections import defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from itertools import chain
from typing import Final, Literal, cast

from sqlalchemy import event, func, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, Session, SessionTransaction
from sqlmodel import col, delete, select

from app.core.error_copy import ErrorKey
from app.core.errors import LocalizedHTTPException
from app.core.food_key import does_as_well, food_key
from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.models.db_models import Household, StockItem, User, WasteRecord
from app.models.plan_models import (
    ConsumedBatch,
    DateKind,
    FridgeUnit,
    IngredientAmount,
    MealPlanRequest,
    StockItemDTO,
    WasteEntryDTO,
)
from app.services.fridge_dates import shipped_dates, suggested_date
from app.services.kitchen import HouseholdId, Kitchen

__all__ = [
    "Saved",
    "allocate_fifo",
    "expected_version",
    "get_fridge_items",
    "group_and_sort_fridge",
    "lock_kitchen",
    "fridge_bucket",
    "merge_into_fridge_buckets",
    "must_be_eaten",
    "record_waste_entries",
    "replace_fridge_items",
    "shelf_version",
    "stock_key",
    "taken_from",
    "version_token",
]

# First half of the (namespace, household_id) advisory-lock key, so this lock
# can't collide with any other pg_advisory lock taken on the same database.
# "KTCH". household_01 made household id = user id for every account that
# existed then, so the key value did not change for them when it moved from the
# user to the household.
_KITCHEN_LOCK_NAMESPACE = 0x4B544348
# session.info key recording which household's kitchen THIS transaction locked.
_KITCHEN_LOCKED = "kitchen_locked_household_id"

#: Per-item bounds live on StockItemDTO; this caps the LIST so a single PUT/merge
#: can't ship thousands of items (prompt-size/DoS at the list level). A real
#: fridge/pantry is well under this. A join checks it too: past it, no whole-list
#: save could get back under.
MAX_FRIDGE_ITEMS: Final = 500

# The two whole lists a household keeps, each with its own version
# (docs/household-design.md, "Concurrency for two phones").
type Shelf = Literal["fridge", "staples"]
_CHANGED: dict[Shelf, ErrorKey] = {"fridge": "fridge_changed", "staples": "staples_changed"}
_TOKEN = re.compile(r"([0-9]{1,10}):([0-9]{1,10})")
# The versions are INTEGER columns: a bigger number in a token would fail its
# bind (a 500), so it is refused as stale like any other bad token.
_MAX_VERSION = 2**31 - 1

#: A fridge list unchanged this long is offered a restock ("start fresh",
#: docs/restock-design.md). The owner's own example; a code constant on purpose.
RESTOCK_AFTER: Final = timedelta(days=14)


def restock_due(
    written_at: datetime | None, answered_at: datetime | None, now: datetime
) -> bool:
    """Ask once: the fridge was last written RESTOCK_AFTER ago or more, and
    this person has not answered since that write. Never before a first write
    (NULL), so a new household is left to onboarding."""
    if written_at is None or now - written_at < RESTOCK_AFTER:
        return False
    return answered_at is None or answered_at < written_at


def _version_column(shelf: Shelf) -> Mapped[int]:
    return col(Household.fridge_version) if shelf == "fridge" else col(Household.staples_version)


@dataclass(frozen=True)
class Saved[T]:
    """What a whole-list write left: the list read back, and the version token
    it wrote, ``<household_id>:<version>``. The token comes from the write's
    own count, under the kitchen lock, not from a read after its commit: a
    partner's write landing in between then makes it too old (a harmless 409
    later), never too new (a lost update)."""

    items: list[T]
    token: str


def version_token(household_id: HouseholdId, version: int) -> str:
    """The token a client sends back with its next whole-list PUT. Scoped to
    the household, so a token from a household the member has left can never
    match the one they are in now."""
    return f"{household_id}:{version}"


def expected_version(token: str | None, household_id: HouseholdId, shelf: Shelf) -> int | None:
    """The version a whole-list PUT was built from. None without a token: an
    old bundle sends none and is accepted as before. A token for another
    household, or one that does not parse, is as stale as an old one: 409, so
    the client reloads as after any other conflict."""
    if token is None:
        return None
    match = _TOKEN.fullmatch(token)
    if match is None or int(match[1]) != household_id or int(match[2]) > _MAX_VERSION:
        raise LocalizedHTTPException(409, _CHANGED[shelf])
    return int(match[2])


async def shelf_version(session: AsyncSession, household_id: HouseholdId, shelf: Shelf) -> int:
    """The current version, for a read's token. Read it BEFORE the list it
    goes with: a write between the two then makes the token too old, never
    too new."""
    version = (
        await session.execute(
            select(_version_column(shelf)).where(col(Household.id) == household_id)
        )
    ).scalar_one_or_none()
    # A join that committed after this request read its user deleted the household.
    if version is None:
        raise LocalizedHTTPException(409, "household_changed")
    return int(version)


async def _count_write(
    session: AsyncSession, household_id: HouseholdId, shelf: Shelf, expected: int | None
) -> int:
    """Count one write of ``shelf``; the caller holds lock_kitchen. With
    ``expected``, only from exactly that version (equality: a restored
    database can go backwards): anything else is a 409, raised before the
    caller writes anything. Returns the new version. A fridge write also
    stamps fridge_written_at (the restock clock) with the database's wall
    clock at this statement; a staples write does not."""
    column = _version_column(shelf)
    statement = update(Household).where(col(Household.id) == household_id)
    if expected is not None:
        statement = statement.where(column == expected)
    statement = statement.values({column: column + 1})
    if shelf == "fridge":
        # clock_timestamp, not now(): now() is when the transaction began, and
        # a write may have waited on the kitchen lock since, long enough for
        # an answer to land in between and be wrongly counted as later.
        statement = statement.values(fridge_written_at=func.clock_timestamp())
    version = (await session.execute(statement.returning(column))).scalar_one_or_none()
    if version is None:
        raise LocalizedHTTPException(409, _CHANGED[shelf])
    return int(version)


async def lock_kitchen(session: AsyncSession, kitchen: Kitchen) -> None:
    """Serialize this household's fridge and plan-state writes. Call it FIRST.

    Keyed on the household, not the member: two members writing at once (Finish
    on one phone, Merge on the other) are exactly the race below.

    replace_fridge_items rewrites the whole fridge (delete every row, insert the
    new list), and every caller computes that list from an earlier read. Two such
    transactions for one user, interleaved, either lose one write or, each DELETE
    missing the other's fresh INSERTs, keep both lists: the food doubles. Two
    concurrent Finishes of one plan did exactly that, and so can any two writers
    (Cook on two phones, Merge + Cook).

    Plan endpoints that write no fridge but the state its accounting reads take
    it too: Confirm/Finish/Delete/Unconfirm act on the meals they read as
    uncooked and unfavourited, so a Cook or Favorite landing between that read
    and the commit would lose its record or its cookbook entry.

    A transaction-scoped Postgres advisory lock, released at commit/rollback. It
    protects only what is read AFTER it, so take it before loading the plan or
    the fridge, not just before writing. Never hold it across an LLM call.
    """
    await _advisory_lock(session, kitchen.household_id)
    await _still_a_member(session, kitchen)
    session.info[_KITCHEN_LOCKED] = kitchen.household_id


async def lock_kitchen_and(session: AsyncSession, kitchen: Kitchen, other: HouseholdId) -> None:
    """lock_kitchen for a join, which also needs a household the caller is not in
    yet: both locks, in ascending id so that joins cannot deadlock each other. It
    records neither, since a join rewrites no whole list and no guard should read
    this transaction as holding only one."""
    for household_id in sorted((kitchen.household_id, other)):
        await _advisory_lock(session, household_id)
    await _still_a_member(session, kitchen)


async def _advisory_lock(session: AsyncSession, household_id: HouseholdId) -> None:
    await session.execute(
        text("SELECT pg_advisory_xact_lock(CAST(:ns AS integer), CAST(:key AS integer))"),
        {"ns": _KITCHEN_LOCK_NAMESPACE, "key": household_id},
    )


async def _still_a_member(session: AsyncSession, kitchen: Kitchen) -> None:
    """Re-read membership under the lock: joining or leaving takes this lock too,
    so a member who moved while this request waited would otherwise write into a
    household they have left."""
    current = (
        await session.execute(select(User.household_id).where(col(User.id) == kitchen.user_id))
    ).scalar_one_or_none()
    if current != kitchen.household_id:
        raise LocalizedHTTPException(409, "household_changed")


@event.listens_for(Session, "after_transaction_end")
def _forget_kitchen_lock(session: Session, transaction: SessionTransaction) -> None:
    # The advisory lock ends with the database transaction; so does our record
    # of holding it. A savepoint ending (transaction.parent set) releases nothing.
    if transaction.parent is None:
        session.info.pop(_KITCHEN_LOCKED, None)


def record_waste_entries(
    session: AsyncSession,
    user_id: int,
    entries: Iterable[WasteEntryDTO],
    *,
    waste_tracking_enabled: bool,
) -> int:
    """Stage one WasteRecord per entry and return how many were staged.

    Caller commits — same contract as the telemetry writers, so the rows land
    atomically with whatever else the request is already doing.

    ``waste_tracking_enabled=False`` stages NOTHING and returns 0. The gate is
    here rather than only in the client because a preference that a crafted
    request can walk around is not a preference; a user who switched this off
    has to be able to rely on the table staying empty for them. Returning 0
    (instead of raising) keeps a stale client — one that still has the prompt
    on screen from before the toggle flipped — from failing a fridge edit over
    a preference change; the count is what tells the caller nothing was kept.
    """
    if not waste_tracking_enabled:
        return 0
    staged = 0
    for entry in entries:
        session.add(
            WasteRecord(
                user_id=user_id,
                name=entry.name.strip(),
                quantity_grams=entry.quantity_grams,
                expiration_date=entry.expiration_date,
                date_kind=entry.date_kind,
                reason=entry.reason,
                source=entry.source,
            )
        )
        staged += 1
    return staged


# Which kind a fold keeps: the strictest. None (legacy or unknown) counts as
# use_by, so only a printed use-by outranks it.
_KIND_RANK: Final[dict[DateKind | None, int]] = {
    "use_by": 0,
    None: 1,
    "best_before": 2,
    "estimated_table": 3,
    "estimated_ai": 4,
}


def stricter_kind(a: DateKind | None, b: DateKind | None) -> DateKind | None:
    return a if _KIND_RANK[a] <= _KIND_RANK[b] else b


def stock_key(name: str) -> str:
    """The name two fridge rows share when they are one row: the merge folds by
    it, so "rajče" and "rajčata" stay the two rows the user typed. What a recipe
    takes from them goes by food_key. NFC first: some keyboards send decomposed
    accents, and "mléko" typed either way is one food."""
    return unicodedata.normalize("NFC", name).strip().lower()


def fridge_bucket(item: StockItemDTO | ConsumedBatch) -> tuple[str, date | None, date | None]:
    return stock_key(item.name), item.expiration_date, item.opened_on


def merge_into_fridge_buckets(
    existing: list[StockItemDTO],
    incoming: Iterable[StockItemDTO | ConsumedBatch],
) -> list[StockItemDTO]:
    """Merge ``incoming`` into ``existing`` fridge buckets keyed by
    (stock_key(name), expiration_date, opened_on): an open pack and a closed
    one stay two rows even with one date.

    On a key match, quantities sum, need_to_use ORs, the stricter date kind
    wins (``stricter_kind``) and the bucket keeps its own unit and piece weight
    (the existing row's, whatever unit the incoming one was shown in: grams are
    summed either way); otherwise the incoming item starts a fresh bucket. The single source of truth for the merge key,
    shared by POST /fridge/merge (StockItemDTO input) and consumed-batch restore
    (ConsumedBatch input) so the two paths can never key the fridge differently.
    Returns a fresh list; callers persist via replace_fridge_items.
    """
    merged: dict[tuple[str, date | None, date | None], StockItemDTO] = {}
    # Existing rows too: two can share a key (a join brings both sides' batches),
    # and a dict built from them directly kept only the last.
    for item in chain(existing, incoming):
        key = fridge_bucket(item)
        if key in merged:
            merged[key] = StockItemDTO(
                name=merged[key].name,
                quantity_grams=merged[key].quantity_grams + item.quantity_grams,
                need_to_use=merged[key].need_to_use or item.need_to_use,
                expiration_date=merged[key].expiration_date,
                date_kind=stricter_kind(merged[key].date_kind, item.date_kind),
                unit=merged[key].unit,
                piece_grams=merged[key].piece_grams,
                opened_on=merged[key].opened_on,
                pack_grams=_one_pack(merged[key].pack_grams, item.pack_grams),
            )
        else:
            merged[key] = StockItemDTO(
                name=item.name,
                quantity_grams=item.quantity_grams,
                need_to_use=item.need_to_use,
                expiration_date=item.expiration_date,
                date_kind=item.date_kind,
                unit=item.unit,
                piece_grams=item.piece_grams,
                opened_on=item.opened_on,
                pack_grams=item.pack_grams,
            )
    return list(merged.values())


def _one_pack(a: float | None, b: float | None) -> float | None:
    """The pack size of a row two batches share: the one that is known, none
    when their packs differ."""
    if a is None or b is None:
        return a or b
    return a if abs(a - b) <= 0.02 * a else None


async def get_fridge_items(
    session: AsyncSession, household_id: HouseholdId, need_to_use_enabled: bool = True,
) -> list[StockItemDTO]:
    """Return fridge items to the user in API schema form. Auto-ticks near-expiry items.

    ``need_to_use_enabled=False`` (the user's master-off preference, see
    User.need_to_use_enabled) masks every item's need_to_use to False instead
    of reading the stored value — callers stop seeing/prompting on it without
    the underlying StockItem rows ever being touched, so re-enabling instantly
    restores whatever was there before.
    """
    result = await session.execute(
        select(StockItem).where(col(StockItem.household_id) == household_id)
    )
    rows = result.scalars().all()

    today = date.today()
    threshold = today + timedelta(days=2)

    items: list[StockItemDTO] = []
    for r in rows:
        is_expiring = r.expiration_date is not None and r.expiration_date <= threshold
        items.append(StockItemDTO(
            id=r.id,
            name=r.name,
            quantity_grams=float(r.quantity_grams),
            need_to_use=need_to_use_enabled and (r.need_to_use or is_expiring),
            expiration_date=r.expiration_date,
            # Loose str columns; the DTO still validates them at runtime.
            date_kind=cast("DateKind | None", r.date_kind),
            unit=cast("FridgeUnit", r.unit),
            piece_grams=r.piece_grams,
            opened_on=r.opened_on,
            pack_grams=r.pack_grams,
        ))
    return items


def plannable_stock(
    items: list[StockItemDTO], today: date
) -> tuple[list[StockItemDTO], int]:
    """``items`` without the ones dated before ``today``, and how many rows that
    left out. Undated items are always kept. Pure, so tests pass the date."""
    kept = [i for i in items if i.expiration_date is None or i.expiration_date >= today]
    return kept, len(items) - len(kept)


def must_be_eaten(req: MealPlanRequest, items: list[StockItemDTO], until: date) -> list[StockItemDTO]:
    """All that a plan ending on ``until`` tells the AI of the fridge, unless it is asked to
    cook from home: what they want used up, what is marked to use soon, and what will not keep
    past the plan or two days, an open pack for some weeks more. Told of the whole fridge, the AI built
    nearly every dish on the same few foods (the owner, 2027-01-01). What is at home is still
    not bought: the shopping list reads the fridge itself."""
    if req.from_home_only:
        return items
    wanted = {food_key(food) for food in req.ingredients_to_use}
    times = shipped_dates()
    until = max(until, date.today() + timedelta(days=2))

    def spoils(item: StockItemDTO) -> bool:
        # Food without a date keeps at most as long as if it was bought today.
        best = item.expiration_date or suggested_date(None, date.today(), times.keep_time(item.name, None, req.language))
        return best is not None and (best <= until or item.opened_on is not None)

    return [i for i in items if i.need_to_use or food_key(i.name) in wanted or spoils(i)]


async def _prune_shopping_ticks(session: AsyncSession, household_id: HouseholdId) -> None:
    """After a fridge or staples write: the shopping ticks its food made moot
    go (app.services.shopping.prune_ticks). Imported here, not at the top:
    that module reads the fridge through this one. On the day of the user
    whose request this is (X-User-Date), so a write halfway through the shop
    judges the ticks on the list they are shopping from, not on UTC's."""
    from app.services.shopping import prune_ticks

    await prune_ticks(session, household_id, users_today(user_date_var.get()))


async def replace_fridge_items(
    session: AsyncSession,
    household_id: HouseholdId,
    items: list[StockItemDTO],
    commit: bool = True,
    need_to_use_enabled: bool = True,
    expected_version: int | None = None,
) -> Saved[StockItemDTO]:
    """Replace fridge items for a user (delete old, insert new).

    The one writer of a household's fridge: PUT and merge /fridge, cook and
    uncook, a finish's past-date answers, and Cook Now. Each write
    counts up ``household.fridge_version``; ``expected_version`` (a client's
    whole-list PUT) refuses with 409 ``fridge_changed`` unless the fridge is
    still at that version, before anything is written.

    ``need_to_use_enabled=False`` means the caller's ``items`` came from a
    client that only ever sees a masked (always-False) need_to_use — e.g. the
    fridge UI round-trips its last GET response wholesale on every edit, even
    one unrelated to need_to_use (PUT /fridge replaces the whole fridge, not
    a single row). Trusting that blind value verbatim would silently zero out
    every item's real need_to_use on the next unrelated edit. So when
    disabled, each incoming item's need_to_use is IGNORED in favor of
    whatever is actually stored right now — a masked client can neither read
    nor write this field, only re-enabling the preference can.

    Matched primarily by ``StockItem.id`` (round-tripped via ``StockItemDTO.id``
    — see that field's docstring), so an item survives the reconciliation even
    if its name or expiration_date was ALSO edited in the same masked PUT, not
    just its untouched siblings. Falls back to the (name, expiration_date)
    natural key for an item with no id (an older cached client, or one that
    genuinely predates this field) — same OR-combine safety net as before.
    A key with no existing match by either (a genuinely new item) has no
    stored value to preserve, so it falls back to False.

    ``date_kind`` gets the same protection from a client that predates it: an
    item whose payload has no ``date_kind`` key keeps the stored kind, matched
    by id while its date is unchanged (a new date drops it to unknown), else by
    (name, expiration_date) among the rows no item claims by id, strictest
    first. An explicit null still clears it.

    ``unit`` and ``piece_grams`` likewise: an item whose payload has no ``unit``
    key keeps the stored unit and piece weight, matched by id (a new date keeps
    them: the unit belongs to the food, not the date), else by
    (name, expiration_date) among the unclaimed rows, else grams. And so does
    ``opened_on``, else a closed pack, and ``pack_grams``, else unknown.

    The caller must hold ``lock_kitchen`` for this household in this transaction,
    taken before it read whatever ``items`` was computed from. Writing without
    it raises: an unlocked whole-fridge rewrite races every other writer.
    """
    if session.info.get(_KITCHEN_LOCKED) != household_id:
        raise RuntimeError(
            f"replace_fridge_items(household_id={household_id}) without lock_kitchen() "
            "in this transaction"
        )
    version = await _count_write(session, household_id, "fridge", expected_version)
    if not need_to_use_enabled:
        existing = (
            await session.execute(
                select(StockItem).where(col(StockItem.household_id) == household_id)
            )
        ).scalars().all()
        stored_by_id: dict[int, bool] = {
            r.id: r.need_to_use for r in existing if r.id is not None
        }
        # OR-combine rather than overwrite: (name, expiration_date) has no DB
        # uniqueness constraint, so two rows CAN legitimately share a key (e.g.
        # two batches of the same item with no expiration set). Preferring the
        # last-seen row for a key would be arbitrary (no ORDER BY) and could
        # silently drop a True on one of them. ORing means a stray True never
        # goes missing — worst case a duplicate that was actually False also
        # reads True once re-enabled, which is the safe direction to be wrong
        # in (a false "use soon" hint costs nothing; losing one outright does).
        stored_by_key: dict[tuple[str, date | None], bool] = {}
        for r in existing:
            key = (r.name.strip().lower(), r.expiration_date)
            stored_by_key[key] = stored_by_key.get(key, False) or r.need_to_use

        def _preserved(it: StockItemDTO) -> bool:
            if it.id is not None and it.id in stored_by_id:
                return stored_by_id[it.id]
            return stored_by_key.get((it.name.strip().lower(), it.expiration_date), False)

        items = [it.model_copy(update={"need_to_use": _preserved(it)}) for it in items]

    if any(not {"date_kind", "unit", "opened_on", "pack_grams"} <= it.model_fields_set for it in items):
        stored = await get_fridge_items(session, household_id)
        stored_by_row = {s.id: s for s in stored if s.id is not None}
        # A row the payload already carries by id is not up for a key match: an
        # id-less item beside it is a new batch, and its kind is unknown.
        claimed = {it.id for it in items if it.id is not None}
        kind_by_key: dict[tuple[str, date | None], DateKind | None] = {}
        # The lowest-id unclaimed row of a key gives its unit, opened day and pack.
        row_by_key: dict[tuple[str, date | None], StockItemDTO] = {}
        for s in sorted(stored, key=lambda s: s.id or 0):
            if s.id in claimed:
                continue
            k = (s.name.strip().lower(), s.expiration_date)
            kind_by_key[k] = stricter_kind(kind_by_key[k], s.date_kind) if k in kind_by_key else s.date_kind
            row_by_key.setdefault(k, s)

        def _stored_kind(it: StockItemDTO) -> DateKind | None:
            row = stored_by_row.get(it.id) if it.id is not None else None
            if row is not None:
                return row.date_kind if row.expiration_date == it.expiration_date else None
            return kind_by_key.get((it.name.strip().lower(), it.expiration_date))

        def _kept(it: StockItemDTO) -> StockItemDTO:
            row = stored_by_row.get(it.id) if it.id is not None else None
            row = row or row_by_key.get((it.name.strip().lower(), it.expiration_date))
            update: dict[str, object] = {}
            if "date_kind" not in it.model_fields_set:
                update["date_kind"] = _stored_kind(it)
            if "unit" not in it.model_fields_set:
                update |= {"unit": row.unit if row else "g", "piece_grams": row.piece_grams if row else None}
            if "opened_on" not in it.model_fields_set:
                update["opened_on"] = row.opened_on if row else None
            if "pack_grams" not in it.model_fields_set:
                update["pack_grams"] = row.pack_grams if row else None
            return it.model_copy(update=update) if update else it

        items = [_kept(it) for it in items]

    await session.execute(delete(StockItem).where(col(StockItem.household_id) == household_id))

    for it in items:
        qty = float(it.quantity_grams or 0.0)
        if qty <= 0:
            continue

        session.add(
            StockItem(
                household_id=household_id,
                name=it.name,
                quantity_grams=qty,
                need_to_use=it.need_to_use,
                expiration_date=it.expiration_date,
                date_kind=it.date_kind,
                unit=it.unit,
                piece_grams=it.piece_grams,
                opened_on=it.opened_on,
                pack_grams=it.pack_grams,
            )
        )

    await _prune_shopping_ticks(session, household_id)
    if commit:
        await session.commit()
    return Saved(
        await get_fridge_items(session, household_id, need_to_use_enabled),
        version_token(household_id, version),
    )


def taken_from(row: StockItemDTO, grams: float, left_open: StockItemDTO | None = None) -> ConsumedBatch:
    return ConsumedBatch(
        name=row.name,
        quantity_grams=grams,
        expiration_date=row.expiration_date,
        need_to_use=row.need_to_use,
        date_kind=row.date_kind,
        unit=row.unit,
        piece_grams=row.piece_grams,
        opened_on=row.opened_on,
        pack_grams=row.pack_grams,
        left_open=left_open,
    )


def _past(batch: StockItemDTO, day: date | None) -> bool:
    return day is not None and batch.expiration_date is not None and batch.expiration_date < day


def allocate_fifo(
    batches_by_name: dict[str, list[StockItemDTO]],
    ingredients: list[IngredientAmount],
    *,
    skip_dated_before: date | None = None,
    day: date | None = None,
    spoken_for: Mapping[str, float] | None = None,
) -> list[ConsumedBatch]:
    """Deduct `ingredients` from `batches_by_name` in-place (FIFO: earliest expiration first)
    and return the per-batch debits actually applied. Caller owns the dict and is responsible
    for the initial sort and final flattening.

    What does as well (food_key.does_as_well) is taken when the food itself runs
    out, and before it when it is open and the food is not. Never when it is past
    its date on `day`, and only what nobody asks for by name: this recipe, or the
    grams of each food in `spoken_for` (planned_food.asked_by_name).

    Batches dated before `skip_dated_before` are never touched: the meal was
    generated without them (planned_food.stock_for_generation), so the user is
    still to check them in the Fridge. They stay in the dict, so the flattened
    write keeps them."""
    allocations: list[ConsumedBatch] = []
    day = day or skip_dated_before
    named = defaultdict(float, spoken_for or {})
    for ing in ingredients:
        named[food_key(ing.name)] += ing.quantity_grams
    for ing in ingredients:
        key = food_key(ing.name)
        named[key] -= ing.quantity_grams
        batches = [
            (key, batch) for batch in batches_by_name.get(key, []) if not _past(batch, skip_dated_before)
        ] + [
            (other, batch) for other in does_as_well(key)
            for batch in batches_by_name.get(other, []) if not _past(batch, day)
        ]
        spare = {
            other: sum(batch.quantity_grams for k, batch in batches if k == other) - named[other]
            for other in does_as_well(key)
        }
        remaining = ing.quantity_grams
        for k, batch in sorted(batches, key=lambda b: (_past(b[1], day), b[1].opened_on is None)):
            deducted = min(remaining, batch.quantity_grams, spare.get(k, remaining))
            if deducted <= 0:
                continue
            if k in spare:
                spare[k] -= deducted
            batch.quantity_grams = batch.quantity_grams - deducted
            remaining -= deducted
            allocations.append(taken_from(batch, deducted))
    return allocations


def group_and_sort_fridge(
    items: list[StockItemDTO], *, past_last: date | None = None
) -> dict[str, list[StockItemDTO]]:
    """Group fridge items by food_key, as the shopping list counts them: food it
    leaves off a recipe's "rajče" because there are "rajčata" is the food that
    recipe then takes. Sort each group open packs first (nobody opens a second
    one beside them), then earliest-expiration first (None last), smaller qty
    first for the same date; food dated before ``past_last`` after all the rest.
    Returns mutable copies safe to deduct."""
    by_name: dict[str, list[StockItemDTO]] = {}
    for item in items:
        # copy so callers can mutate quantity_grams without touching source DTOs
        by_name.setdefault(food_key(item.name), []).append(item.model_copy())
    for batches in by_name.values():
        batches.sort(key=lambda x: (
            past_last is not None and x.expiration_date is not None and x.expiration_date < past_last,
            x.opened_on is None,
            x.expiration_date is None,
            x.expiration_date or date.max,
            x.quantity_grams,
        ))
    return by_name
