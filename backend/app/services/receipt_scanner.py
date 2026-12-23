import asyncio
import io
import logging
import re
from collections.abc import Sequence
from pathlib import Path

from jinja2 import FileSystemLoader
from jinja2.sandbox import SandboxedEnvironment
from pypdf import PdfReader
from pypdf.errors import PdfReadError

from app.core.config import settings
from app.core.errors import LocalizedHTTPException
from app.core.executors import run_in_parse_executor
from app.llm.client import llm_client
from app.models.plan_models import (
    FoodPhotoScanResponse,
    NormalizationResponse,
    ReceiptScanResponse,
    ScannedReceiptItem,
)

logger = logging.getLogger(__name__)

MAX_PDF_PAGES = 10
MIN_EXTRACTABLE_CHARS = 50
# Bounds pypdf parsing of a pathological / decompression-bomb PDF. wait_for
# can't cancel the worker thread (it keeps running), but it stops the request
# from blocking indefinitely and returns a clean error instead of hanging.
PDF_PARSE_TIMEOUT_S = 20

# An online shop's receipt carries the buyer's address. The model needs only the
# food, so this never leaves the server. "2@4.99" is a price and stays. The
# lookbehind keeps it linear on a page of text without a space.
_EMAIL = re.compile(r"(?<![^\s@])[^\s@]++@(?=[^\s@]*\.[^\W\d]{2})[^\s@]++")

_prompts_env = SandboxedEnvironment(
    loader=FileSystemLoader(str(Path(__file__).resolve().parents[2] / "prompts")),
    autoescape=False,
)

SYSTEM_PROMPT = (
    "You are an expert at reading grocery receipts. "
    "Extract all food items with estimated gram weights. "
    "Return ONLY valid JSON."
)

# The shopping-list naming hint (_shopping_list_hint.jinja): enough names for a
# week's list, none long enough to carry a paragraph.
MAX_HINT_NAMES = 80
MAX_HINT_NAME_CHARS = 60


def _hint_names(names: Sequence[str]) -> list[str]:
    """The list's names as the prompt may show them. They are user text (an
    edited meal names its own ingredients), rendered inside a <user_content>
    fence: no angle brackets, which could forge its end, and one line each, so
    a newline cannot add an entry of its own. A name over the cap is dropped,
    not cut: the model may copy a hint name as it stands."""
    cleaned = (" ".join(n.replace("<", "").replace(">", "").split()) for n in names)
    return [n for n in cleaned if 0 < len(n) <= MAX_HINT_NAME_CHARS][:MAX_HINT_NAMES]


async def extract_items_from_receipt(
    image_base64: str,
    image_media_type: str,
    language: str = "English",
    mock: bool = False,
    shopping_names: Sequence[str] = (),
) -> ReceiptScanResponse:
    """Send a receipt image to the LLM and return structured grocery items.
    ``shopping_names`` (the household's shopping list) only helps name lines."""
    template = _prompts_env.get_template("receipt_scan.jinja")
    user_prompt = template.render(language=language, shopping_names=_hint_names(shopping_names))

    return await llm_client.chat_vision_json(
        system_prompt=SYSTEM_PROMPT,
        user_prompt=user_prompt,
        image_base64=image_base64,
        image_media_type=image_media_type,
        response_model=ReceiptScanResponse,
        mock=mock,
    )


FOOD_PHOTO_SYSTEM_PROMPT = (
    "You are an expert at recognizing groceries in photos. "
    "Identify every food product you can see, its package size, and whether it is opened. "
    "Return ONLY valid JSON."
)


async def extract_items_from_food_photo(
    image_base64: str,
    image_media_type: str,
    language: str = "English",
    mock: bool = False,
) -> FoodPhotoScanResponse:
    """Send a photo of food (produce, packages, a shelf) to the LLM and return the items it can see.

    The receipt prompt can't be reused: it tells the model to return nothing for
    an image that isn't a receipt. How much is left in an opened package is not
    guessed from the photo; the item is flagged and the user is asked.
    """
    template = _prompts_env.get_template("food_photo_scan.jinja")
    user_prompt = template.render(language=language)

    return await llm_client.chat_vision_json(
        system_prompt=FOOD_PHOTO_SYSTEM_PROMPT,
        user_prompt=user_prompt,
        image_base64=image_base64,
        image_media_type=image_media_type,
        response_model=FoodPhotoScanResponse,
        mock=mock,
    )


def _extract_pdf_text(pdf_bytes: bytes, max_pages: int = MAX_PDF_PAGES) -> str:
    """Extract text from a PDF. Raises 422 if corrupt, too many pages, or no text."""
    try:
        reader = PdfReader(io.BytesIO(pdf_bytes))
    except PdfReadError as exc:
        logger.warning("PDF parsing failed: %s", exc)
        raise LocalizedHTTPException(422, "receipt_pdf_unreadable") from exc

    if len(reader.pages) > max_pages:
        raise LocalizedHTTPException(
            422,
            "receipt_pdf_too_many_pages",
            count=len(reader.pages),
            maximum=str(max_pages),
        )

    text_parts: list[str] = []
    for page in reader.pages:
        page_text = page.extract_text()
        if page_text:
            text_parts.append(page_text)

    full_text = "\n".join(text_parts).strip()

    if len(full_text) < MIN_EXTRACTABLE_CHARS:
        raise LocalizedHTTPException(422, "receipt_pdf_no_text")

    return full_text


PDF_SYSTEM_PROMPT = (
    "You are an expert at reading grocery receipts. "
    "Extract all food items with estimated gram weights from the provided receipt text. "
    "Return ONLY valid JSON."
)


async def extract_items_from_pdf(
    pdf_bytes: bytes,
    language: str = "English",
    mock: bool = False,
    shopping_names: Sequence[str] = (),
) -> ReceiptScanResponse:
    """Extract grocery items from a PDF receipt using text extraction + LLM.
    ``shopping_names`` as for extract_items_from_receipt."""
    try:
        receipt_text = await asyncio.wait_for(
            run_in_parse_executor(_extract_pdf_text, pdf_bytes),
            timeout=PDF_PARSE_TIMEOUT_S,
        )
    except TimeoutError as exc:
        logger.warning("PDF text extraction exceeded %ss", PDF_PARSE_TIMEOUT_S)
        raise LocalizedHTTPException(504, "receipt_pdf_timeout") from exc

    template = _prompts_env.get_template("receipt_scan_text.jinja")
    # Neutralize the fence delimiter before rendering: unlike the name fields
    # (bounded + validator-stripped), receipt_text is raw, unbounded, unsanitized
    # PDF text, so a literal </user_content> in it could forge a break-out of the
    # prompt fence. No angle bracket matters for grocery extraction.
    safe_text = _EMAIL.sub("", receipt_text.replace("<", "").replace(">", ""))
    user_prompt = template.render(
        receipt_text=safe_text, language=language, shopping_names=_hint_names(shopping_names)
    )

    return await llm_client.chat_json(
        system_prompt=PDF_SYSTEM_PROMPT,
        user_prompt=user_prompt,
        response_model=ReceiptScanResponse,
        mock=mock,
    )


NORMALIZE_SYSTEM_PROMPT = (
    "You are an expert at normalizing grocery ingredient names. "
    "Return ONLY valid JSON."
)


async def normalize_item_names(
    scanned_items: Sequence[ScannedReceiptItem],
    fridge_item_names: list[str],
    mock: bool = False,
) -> list[ScannedReceiptItem]:
    """Normalize scanned item names against existing fridge items via LLM."""
    if mock or settings.llm_mock:
        return list(scanned_items)

    if not scanned_items:
        return []

    scanned_names = [item.name for item in scanned_items]

    template = _prompts_env.get_template("normalize_names.jinja")
    user_prompt = template.render(
        fridge_names=fridge_item_names,
        scanned_names=scanned_names,
    )

    normalization = await llm_client.chat_json(
        system_prompt=NORMALIZE_SYSTEM_PROMPT,
        user_prompt=user_prompt,
        response_model=NormalizationResponse,
        mock=mock,
    )

    # Build original → normalized lookup. A rename may only land on a name that
    # already exists: a fridge name (dedupe against stock) or another scanned
    # name (merge synonyms). Any other target is the model inventing a name, and
    # the one it invents is English: with an empty fridge it turned all 8 Czech
    # names of the owner's food photo into English ones (2026-12-16). The scan's
    # own name, already in the user's language, stays instead.
    # Matched on strip().lower(), the key the fridge merge itself uses, and
    # mapped back to the existing spelling (a fridge name wins a tie), so case
    # drift in the model's answer is still a match rather than an invention.
    allowed = {n.strip().lower(): n for n in [*scanned_names, *fridge_item_names]}
    name_map: dict[str, str] = {
        entry.original: allowed[entry.normalized.strip().lower()]
        for entry in normalization.items
        if entry.normalized.strip().lower() in allowed
    }

    logger.info(
        "Name normalization: %d items, %d renamed, %d invented names dropped",
        len(scanned_items),
        sum(1 for item in scanned_items if name_map.get(item.name, item.name) != item.name),
        sum(1 for entry in normalization.items if entry.normalized.strip().lower() not in allowed),
    )

    # Apply mapping; if LLM dropped an item, keep its original name. Re-validated
    # (not model_copy, which skips validators) so the new name gets the same
    # fence-strip and length checks; type(item) keeps a FoodPhotoItem's `opened`.
    return [
        type(item).model_validate(
            {**item.model_dump(), "name": name_map.get(item.name, item.name)}
        )
        for item in scanned_items
    ]
