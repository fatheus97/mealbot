import base64
import json
import logging
from datetime import date, datetime, timedelta
from typing import Final, Literal

from fastapi import (
    APIRouter,
    Depends,
    File,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from pydantic import TypeAdapter
from sqlalchemy import func, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.api.deps import app_language, get_current_user, require_generation_budget, usage_capture
from app.core.errors import LocalizedHTTPException
from app.core.rate_limit import limiter, user_id_key_func
from app.core.tins import bought_tins, tin_of
from app.db import get_session
from app.llm.usage import LlmCallUsage
from app.models.db_models import Household, MachineGeneration, User
from app.models.plan_models import (
    MAX_PIECE_GRAMS,
    MIN_PIECE_GRAMS,
    FoodPhotoItem,
    FoodPhotoScanResponse,
    FridgeItemDTO,
    FridgeUnit,
    KeepTimeRequest,
    KeepTimeResponse,
    MealsAtHome,
    NameAnswer,
    NameQuestion,
    ReceiptScanResponse,
    RestockStatus,
    ScannedItemDTO,
    ScannedItemsResponse,
    ScannedReceiptItem,
    StockItemDTO,
    WasteEntryDTO,
    WasteRecordedResponse,
)
from app.services.food_names import count_answer, decided_names, note_unknown, question_for
from app.services.fridge_dates import FridgeDates, fridge_dates, keep_time_of, scan_date
from app.services.fridge_service import (
    MAX_FRIDGE_ITEMS,
    expected_version,
    get_fridge_items,
    lock_kitchen,
    merge_into_fridge_buckets,
    record_waste_entries,
    replace_fridge_items,
    restock_due,
    shelf_version,
    version_token,
)
from app.services.kitchen import Kitchen
from app.services.opened_packs import opened_by_hand
from app.services.planned_food import shown_fridge, stock_for_generation, with_planned
from app.services.receipt_scanner import (
    MAX_COPIED_TEXT_CHARS,
    extract_items_from_food_photo,
    extract_items_from_pdf,
    extract_items_from_receipt,
    extract_items_from_text,
    named_as_at_home,
)
from app.services.recipe_wording import EGG_GRAMS, is_egg
from app.services.rule_counts import add_to_today, count_rule
from app.services.stock_meals import meals_at_home
from app.services.telemetry import (
    record_correction,
    record_generation,
    resolve_owned_generation,
)
from app.services.token_usage import record_llm_usage

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/fridge", tags=["fridge"])

# text/plain is what a person copied: an order confirmation, a list.
ALLOWED_CONTENT_TYPES = {"image/jpeg", "image/png", "application/pdf", "text/plain"}
MAX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB

# The fridge's version token (docs/household-design.md, "Concurrency for two
# phones"): sent on GET, PUT and merge, and sent back by the client with its
# next PUT.
VERSION_HEADER = "X-Fridge-Version"

# Reused to serialize/parse the telemetry snapshots for the scan→merge surface.
_SCAN_ITEMS_ADAPTER = TypeAdapter(list[ScannedItemDTO])
_STOCK_ITEMS_ADAPTER = TypeAdapter(list[StockItemDTO])


def _canonical_scan_fields(
    items: list[ScannedItemDTO] | list[StockItemDTO],
) -> list[tuple[str, float, str]]:
    """Sorted (name, quantity, expiration) triples for scan↔merge comparison.

    Only the scan-derived, user-editable fields count. item_type isn't in the
    merge shape, and need_to_use's initial value is seeded from the existing
    fridge (not the scan), so neither is a "scan correction" signal. Sorted so
    reordering doesn't read as an edit; dropped/added rows change the multiset.

    Missing expirations map to "" (never a real isoformat) rather than None so
    the sort key is a TOTAL order — a None mixed with a str would raise
    TypeError when two rows tie on (name, quantity).
    """
    return sorted(
        (
            i.name.strip().lower(),
            float(i.quantity_grams),
            i.expiration_date.isoformat() if i.expiration_date else "",
        )
        for i in items
    )


async def _record_scan_corrections(
    session: AsyncSession,
    user_id: int,
    generation_ids: list[int],
    payload: list[StockItemDTO],
    via: Literal["merge", "replace"],
) -> None:
    """Stage a receipt_merge correction per scan if the saved list differs from them.

    The scans' outputs are concatenated and compared with the payload. An
    unedited save (names, quantities and expirations all match) records
    nothing: the accept-as-is signal. With several scans, any edit marks every
    scan in the batch as corrected. That over-counts but never reports a false
    "accepted as is", and context.batch tells batched rows apart. Foreign,
    missing and cross-surface ids are skipped (owner-checked). Staged on the
    caller's session so it commits atomically with the write.

    Never raises: a telemetry failure (corrupt output_json, any edge in the
    comparison) must never break the save, so it degrades to "not edited".
    """
    try:
        scans: list[tuple[MachineGeneration, list[ScannedItemDTO]]] = []
        # dict.fromkeys dedupes: a repeated id would double its scan in the
        # concatenation and read as an edit.
        for gid in dict.fromkeys(generation_ids):
            gen = await resolve_owned_generation(
                session, gid, user_id, surface="receipt_scan"
            )
            if gen is not None:
                scans.append((gen, _SCAN_ITEMS_ADAPTER.validate_json(gen.output_json)))
        combined = [item for _, items in scans for item in items]
        if not scans or _canonical_scan_fields(combined) == _canonical_scan_fields(payload):
            return
    except Exception:
        logger.exception(
            "Failed to diff scans %s vs the saved list — skipping corrections",
            generation_ids,
        )
        return
    after_json = _STOCK_ITEMS_ADAPTER.dump_json(payload).decode()
    for gen, items in scans:
        record_correction(
            session,
            user_id=user_id,
            surface="receipt_merge",
            before_json=gen.output_json,
            after_json=after_json,
            generation_id=gen.id,
            context={
                "batch": len(scans),
                "scanned_count": len(items),
                "submitted_count": len(payload),
                "via": via,
            },
        )


# //api/fridge
@router.get("", response_model=list[FridgeItemDTO])
async def get_fridge(
    response: Response,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[FridgeItemDTO]:
    """What is at home, and how much of each row the meals still to cook will
    use (app.services.planned_food)."""
    kitchen = Kitchen.of(current_user)
    # Version first, then the list (see shelf_version).
    version = await shelf_version(session, kitchen.household_id, "fridge")
    items = await shown_fridge(
        session, kitchen.household_id, current_user.need_to_use_enabled
    )
    response.headers[VERSION_HEADER] = version_token(kitchen.household_id, version)
    return items


# //api/fridge
@router.put("", response_model=list[FridgeItemDTO])
async def put_fridge(
    response: Response,
    payload: list[StockItemDTO],
    # Start fresh saves its scans with a PUT; same contract as merge's list.
    generation_id: list[int] = Query(
        default_factory=list,
        max_length=20,
        description="ids from /fridge/scan, one per scan in the list; links the "
        "user's edits to those scans for telemetry. Owner-checked; never trusted "
        "for logic.",
    ),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
    x_fridge_version: str | None = Header(default=None),
    dates: FridgeDates = Depends(fridge_dates),
) -> list[FridgeItemDTO]:
    """Replace the whole fridge with the client's list. A row the user has just
    marked as open is one pack of it (opened_packs.opened_by_hand). With the version
    token of the list it was built from (X-Fridge-Version), refused with 409
    ``fridge_changed`` if anyone wrote the fridge since; without one (an old
    bundle), accepted as before."""
    if current_user.id is None:
        raise HTTPException(status_code=500, detail="Invalid user state")
    kitchen = Kitchen.of(current_user)
    if len(payload) > MAX_FRIDGE_ITEMS:
        raise LocalizedHTTPException(
            422,
            "fridge_too_many_items",
            count_given=str(len(payload)),
            maximum=str(MAX_FRIDGE_ITEMS),
        )
    expected = expected_version(x_fridge_version, kitchen.household_id, "fridge")
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    await lock_kitchen(session, kitchen)
    rows = payload
    if any(row.opened_on is not None for row in payload):
        rows = opened_by_hand(payload, await get_fridge_items(session, kitchen.household_id), dates)
    saved = await replace_fridge_items(
        session,
        kitchen.household_id,
        rows,
        commit=False,
        need_to_use_enabled=current_user.need_to_use_enabled,
        expected_version=expected,
    )
    # After the version check, so a 409 stages nothing; one commit for both.
    await _record_scan_corrections(
        session, current_user.id, generation_id, payload, via="replace"
    )
    await session.commit()
    response.headers[VERSION_HEADER] = saved.token
    return await with_planned(session, kitchen.household_id, saved.items)


# //api/fridge/meals
@router.get("/meals", response_model=MealsAtHome)
async def get_meals_at_home(
    request: Request,
    people: int = Query(ge=1, le=20),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MealsAtHome:
    """How many whole meals for ``people`` the food at home is enough for, read
    as a new plan reads it: without food past its date and without what the
    meals ahead will use."""
    stock, _ = await stock_for_generation(
        session, Kitchen.of(current_user).household_id, current_user.need_to_use_enabled
    )
    return MealsAtHome(meals=meals_at_home(stock, people, app_language(request)))


# //api/fridge/restock
@router.get("/restock", response_model=RestockStatus)
async def get_restock_status(
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> RestockStatus:
    """Whether to ask this person once to start the fridge list fresh
    (docs/restock-design.md): the household's list unchanged for RESTOCK_AFTER,
    and no answer from them since. Keyed on the household, so a partner who
    kept the fridge current keeps it not due for both. Somebody
    still in onboarding is never asked. Read-only, no lock."""
    if not current_user.onboarding_completed:
        return RestockStatus(due=False)
    # A column read, not session.get: an identity-mapped Household would not
    # see the UPDATE that _count_write stamped earlier in the same session.
    # "Now" comes from the same database clock that stamped both times, so app
    # server skew cannot move the 14-day boundary.
    row = (
        await session.execute(
            select(col(Household.fridge_written_at), func.clock_timestamp()).where(
                col(Household.id) == Kitchen.of(current_user).household_id
            )
        )
    ).one_or_none()
    if row is None or row[0] is None:
        return RestockStatus(due=False)
    written_at: datetime = row[0]
    now: datetime = row[1]
    return RestockStatus(
        due=restock_due(written_at, current_user.restock_prompt_answered_at, now),
        days_since_write=max((now - written_at).days, 0),
    )


# //api/fridge/restock/answer
@router.post("/restock/answer", response_model=RestockStatus)
@limiter.limit("10/minute", key_func=user_id_key_func)
async def answer_restock_prompt(
    request: Request,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> RestockStatus:
    """Record that this person answered the restock question, either way.
    The database's wall clock (clock_timestamp), the same one that stamps
    fridge_written_at, so the two compare without skew; no body is read.
    Nothing in the fridge changes, so no kitchen lock. Not a PATCH /users
    field on purpose: a preference there needs both payload builders, and
    this is not a preference."""
    if current_user.id is None:
        raise HTTPException(status_code=500, detail="Invalid user state")
    await session.execute(
        update(User)
        .where(col(User.id) == current_user.id)
        .values(restock_prompt_answered_at=func.clock_timestamp())
    )
    await session.commit()
    await session.refresh(current_user, ["restock_prompt_answered_at"])
    return RestockStatus(due=False)


@router.post("/waste", response_model=WasteRecordedResponse)
@limiter.limit("30/minute", key_func=user_id_key_func)
async def record_waste(
    request: Request,
    payload: list[WasteEntryDTO],
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> WasteRecordedResponse:
    """Record where fridge items went — eaten, or thrown out.

    Deliberately SEPARATE from the fridge write that removes the items. The
    fridge has no delete endpoint (PUT /fridge replaces the whole list), so the
    server cannot infer a removal, let alone its reason; the answer has to be
    stated. Keeping it a second call also means a waste-capture failure can
    never cost the user their fridge edit — the edit is already committed.

    Answering is optional at every prompt, so an empty list is a normal request,
    not a client bug. ``recorded`` may be 0 for a non-empty payload when the
    user has waste tracking switched off — see record_waste_entries.
    """
    if current_user.id is None:
        raise HTTPException(status_code=500, detail="Invalid user state")
    # Same list-level cap as the fridge itself: removing a whole group posts one
    # entry per batch, so the bound has to cover the largest fridge, and nothing
    # here should accept more rows than the fridge could ever hold.
    if len(payload) > MAX_FRIDGE_ITEMS:
        raise LocalizedHTTPException(
            422,
            "fridge_too_many_items",
            count_given=str(len(payload)),
            maximum=str(MAX_FRIDGE_ITEMS),
        )
    recorded = record_waste_entries(
        session,
        current_user.id,
        payload,
        waste_tracking_enabled=current_user.waste_tracking_enabled,
    )
    if recorded:
        await session.commit()
    return WasteRecordedResponse(recorded=recorded)


# Saffron and yeast come in packs of a few grams.
_SMALLEST_PACK: Final = 5.0


def _scan_unit(item: ScannedReceiptItem) -> tuple[FridgeUnit, float | None]:
    """The unit a scanned row is shown in, and for pieces the grams of one.
    The model only says how it counts the item; the weight is derived here
    from its grams, which stay the amount. Anything doubtful is grams: pieces
    with no count, or a "piece" outside MIN_PIECE_GRAMS..MAX_PIECE_GRAMS
    (a zero or negative amount, or an absurd count)."""
    if item.unit == "ml":
        return "ml", None
    if item.unit == "ks" and item.count is not None:
        piece = item.quantity_grams / item.count
        if MIN_PIECE_GRAMS <= piece <= MAX_PIECE_GRAMS:
            return "ks", piece
    return "g", None


def _pack_grams(item: ScannedReceiptItem) -> float | None:
    """The grams of one pack. None for loose food, where the model counts no
    packs, and for a count that makes a pack too small to be one."""
    if item.packs is None or item.quantity_grams / item.packs < _SMALLEST_PACK:
        return None
    return item.quantity_grams / item.packs


def _scanned_item(
    item: ScannedReceiptItem, base_date: date, language: str, dates: FridgeDates
) -> ScannedItemDTO:
    """One scanned row with its date (docs/food-storage-design.md, slice 6).

    * An opened pack from a food photo is marked use soon (design check 4):
      its unopened shelf life no longer applies. It gets the date FoodKeeper
      gives an open pack, counted from the photo, or none.
    * Otherwise the FoodKeeper time when the table gives one in days or
      weeks and the model's guess does not say the pack keeps far longer
      (estimated_table, fridge_dates.scan_date), else the model's guess
      (estimated_ai).
    """
    unit, piece_grams = _scan_unit(item)
    grams = item.quantity_grams
    pack_grams = _pack_grams(item)
    # A tin is counted in tins and weighed drained, whichever of its two weights
    # the shop printed (app.core.tins).
    tins = bought_tins(item.name, item.name_en, grams, item.count if item.unit == "ks" else None)
    if tins is not None and MIN_PIECE_GRAMS <= tins[1] <= MAX_PIECE_GRAMS:
        unit, piece_grams, pack_grams = "ks", tins[1], None
        grams = tins[0] * tins[1]
    # A pack prints 53 to 63 g an egg with its shell. A recipe takes EGG_GRAMS, so
    # two eggs cooked are two eggs gone.
    elif piece_grams and 40 <= piece_grams <= 80 and is_egg(item.name_en or item.name):
        grams, piece_grams, pack_grams = grams / piece_grams * EGG_GRAMS, float(EGG_GRAMS), None
    if isinstance(item, FoodPhotoItem) and item.opened:
        opened = dates.once_opened(item.name, item.name_en)
        until = base_date + timedelta(days=opened.days) if opened and opened.days is not None else None
        return ScannedItemDTO(
            name=item.name,
            quantity_grams=grams,
            need_to_use=True,
            item_type=item.item_type,
            expiration_date=until,
            date_kind="estimated_table" if until else None,
            opened=True,
            opened_on=base_date,
            pack_grams=pack_grams,
            unit=unit,
            piece_grams=piece_grams,
            name_en=item.name_en,
        )
    table = scan_date(base_date, dates.keep_time(item.name, item.name_en, language), item.shelf_life_days)
    return ScannedItemDTO(
        name=item.name,
        quantity_grams=grams,
        need_to_use=False,
        item_type=item.item_type,
        expiration_date=table if table is not None else base_date + timedelta(days=item.shelf_life_days),
        date_kind="estimated_table" if table is not None else "estimated_ai",
        opened=False,
        unit=unit,
        piece_grams=piece_grams,
        pack_grams=pack_grams,
        name_en=item.name_en,
    )


@router.post("/keep-time", response_model=KeepTimeResponse)
@limiter.limit("60/minute", key_func=user_id_key_func)
async def get_keep_time(
    request: Request,
    body: KeepTimeRequest,
    current_user: User = Depends(get_current_user),
    dates: FridgeDates = Depends(fridge_dates),
) -> KeepTimeResponse:
    """The FoodKeeper fridge time for an item added by hand, which the
    client prefills as today + its low end while the user says the pack
    has no date (docs/food-storage-design.md, slice 6b). The name is looked
    up exactly, in the app's language, through the same resolver as a
    scan; a manual add has no name_en and never calls the LLM. Nothing is
    read from or written to the kitchen."""
    return KeepTimeResponse(
        keeps=keep_time_of(dates.keep_time(body.name, None, app_language(request))), tin=tin_of(body.name)
    )


@router.post("/scan", response_model=ScannedItemsResponse)
@limiter.limit("5/minute", key_func=user_id_key_func)
async def scan_receipt(
    request: Request,
    file: UploadFile = File(...),
    source: Literal["receipt", "food_photo"] = Query(
        default="receipt",
        description="What the image shows: a shopping receipt, or the food itself "
        "(produce, packages, a shelf).",
    ),
    current_user: User = Depends(require_generation_budget),
    session: AsyncSession = Depends(get_session),
    usages: list[LlmCallUsage] = Depends(usage_capture("receipt_scan")),
    dates: FridgeDates = Depends(fridge_dates),
) -> ScannedItemsResponse:
    """Upload a receipt (image, PDF or copied text) or a photo of food and extract grocery items via LLM.

    Persists the raw scan as a best-effort ``receipt_scan`` machine_generation
    and returns its id; the client echoes it back on /fridge/merge so edits to
    the scan can be captured. No fridge write happens here — only the scan.
    """
    kitchen = Kitchen.of(current_user)
    # Validate content type
    if file.content_type is None:
        raise LocalizedHTTPException(422, "upload_missing_content_type")
    if file.content_type not in ALLOWED_CONTENT_TYPES:
        raise LocalizedHTTPException(
            422, "upload_bad_file_type", content_type=str(file.content_type)
        )

    # Early reject based on Content-Length header (avoids reading entire file into RAM)
    if file.size is not None and file.size > MAX_FILE_SIZE:
        raise LocalizedHTTPException(
            413,
            "upload_file_too_large",
            size=str(file.size),
            maximum=str(MAX_FILE_SIZE),
        )

    # Read and validate actual size (Content-Length can be spoofed)
    file_bytes = await file.read()
    if len(file_bytes) > MAX_FILE_SIZE:
        raise LocalizedHTTPException(
            413,
            "upload_file_too_large",
            size=str(len(file_bytes)),
            maximum=str(MAX_FILE_SIZE),
        )

    is_pdf = file.content_type == "application/pdf"
    is_text = file.content_type == "text/plain"
    if (is_pdf or is_text) and source == "food_photo":
        raise LocalizedHTTPException(422, "food_photo_needs_image")
    copied_text = file_bytes.decode("utf-8", errors="replace").strip() if is_text else ""
    if is_text and not 0 < len(copied_text) <= MAX_COPIED_TEXT_CHARS:
        raise LocalizedHTTPException(422, "receipt_text_length", maximum=str(MAX_COPIED_TEXT_CHARS))
    method = (
        "food_photo" if source == "food_photo"
        else "pdf_text" if is_pdf
        else "copied_text" if is_text
        else "image_vision"
    )
    logger.info(
        "Receipt scan requested by user_id=%s, size=%d bytes, method=%s",
        current_user.id, len(file_bytes), method,
    )

    language = app_language(request)

    scan_result: ReceiptScanResponse | FoodPhotoScanResponse
    if is_pdf:
        scan_result = await extract_items_from_pdf(
            pdf_bytes=file_bytes,
            language=language,
        )
    elif is_text:
        scan_result = await extract_items_from_text(copied_text, language)
    elif source == "food_photo":
        scan_result = await extract_items_from_food_photo(
            image_base64=base64.b64encode(file_bytes).decode("ascii"),
            image_media_type=file.content_type,
            language=language,
        )
    else:
        scan_result = await extract_items_from_receipt(
            image_base64=base64.b64encode(file_bytes).decode("ascii"),
            image_media_type=file.content_type,
            language=language,
        )

    if current_user.id is None:
        raise HTTPException(status_code=500, detail="Invalid user state")
    fridge_items = await get_fridge_items(session, kitchen.household_id)
    # Snacks are left out for somebody who does not track them.
    read = [i for i in scan_result.items if current_user.track_snacks or i.item_type == "ingredient"]
    decided = await decided_names(session, language)
    items = named_as_at_home(read, [i.name for i in fridge_items], language, decided)

    purchase_date = scan_result.purchase_date if isinstance(scan_result, ReceiptScanResponse) else None
    today = date.today()
    # The model reads the receipt's date and nothing checks it: a misread
    # future date would carry every estimate past its time.
    base_date = min(purchase_date, today) if purchase_date is not None else today
    scanned_items = [_scanned_item(item, base_date, language, dates) for item in items]

    # Telemetry: persist the raw scan so /fridge/merge can capture the user's
    # corrections. With the names below, the ONLY DB writes on the scan path
    # (fridge is only read), so the commit is guarded — a telemetry-insert failure must not 500
    # an already-successful, already-paid-for OCR/LLM scan. On failure we roll
    # back and degrade to generation_id=None; the items are returned regardless.
    generation_id: int | None = None
    gen = record_generation(
        session,
        user_id=current_user.id,
        surface="receipt_scan",
        output_json=_SCAN_ITEMS_ADAPTER.dump_json(scanned_items).decode(),
        request_json=json.dumps(
            {
                "method": method,
                "size_bytes": len(file_bytes),
                "language": language,
            }
        ),
    )
    # Token accounting for the scan call, same guarded commit.
    record_llm_usage(
        session,
        user_id=current_user.id,
        surface="receipt_scan",
        usages=usages,
    )
    try:
        await session.commit()
        generation_id = gen.id if gen is not None else None
    except Exception:
        logger.exception(
            # Not current_user.id: the failed write has expired that row.
            "Failed to persist receipt_scan generation for user %s", kitchen.user_id
        )
        await session.rollback()

    # The names our table lacks, on their own: a failure here must cost neither
    # the scan nor the record of it above.
    question: NameQuestion | None = None
    try:
        read_names = [item.name for item in read]
        await note_unknown(session, language, read_names, decided, today)
        index = await question_for(session, language, read_names, decided)
        await session.commit()
        question = None if index is None else NameQuestion(index=index, read=read_names[index])
        count_rule("names_asked", question is not None)
    except Exception:
        logger.exception("Failed to keep the names of a scan")
        await session.rollback()

    return ScannedItemsResponse(items=scanned_items, generation_id=generation_id, question=question)


@router.post("/name-answer", status_code=204)
@limiter.limit("20/minute", key_func=user_id_key_func)
async def answer_name_question(
    request: Request,
    body: NameAnswer,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> None:
    """Count one answer to a scan's question (services/food_names.py). Kept
    without the account; the owner decides, not the count."""
    await count_answer(session, app_language(request), body.name, good=body.good, today=date.today())
    await add_to_today(session, {"names_answered": 1})
    await session.commit()


@router.post("/merge", response_model=list[FridgeItemDTO])
@limiter.limit("10/minute", key_func=user_id_key_func)
async def merge_fridge_items(
    request: Request,
    response: Response,
    payload: list[StockItemDTO],
    # Repeated, one per scan in the review list (`?generation_id=1&generation_id=2`);
    # a single `?generation_id=5` from an older bundle still parses.
    generation_id: list[int] = Query(
        default_factory=list,
        max_length=20,
        description="ids from /fridge/scan, one per scan in the list; links the "
        "user's edits to those scans for telemetry. Owner-checked; never trusted "
        "for logic.",
    ),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[FridgeItemDTO]:
    """Merge scanned items into the existing fridge (auto-sum matching names + expiration)."""
    if current_user.id is None:
        raise HTTPException(status_code=500, detail="Invalid user state")
    kitchen = Kitchen.of(current_user)
    if len(payload) > MAX_FRIDGE_ITEMS:
        raise LocalizedHTTPException(
            422,
            "fridge_too_many_items",
            count_given=str(len(payload)),
            maximum=str(MAX_FRIDGE_ITEMS),
        )
    # Before any read: concurrent writers for this household serialize here (see lock_kitchen).
    await lock_kitchen(session, kitchen)
    existing = await get_fridge_items(session, kitchen.household_id)

    await _record_scan_corrections(
        session, current_user.id, generation_id, payload, via="merge"
    )

    merged = merge_into_fridge_buckets(existing, payload)
    # Merged into what is stored now, under the lock, so never refused as
    # stale; it still counts as a write, and the reply carries the new token.
    saved = await replace_fridge_items(
        session,
        kitchen.household_id,
        merged,
        need_to_use_enabled=current_user.need_to_use_enabled,
    )
    response.headers[VERSION_HEADER] = saved.token
    return await with_planned(session, kitchen.household_id, saved.items)
