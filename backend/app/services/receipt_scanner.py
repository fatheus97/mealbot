import asyncio
import io
import logging
import re
from collections.abc import Mapping, Sequence
from pathlib import Path

from jinja2 import FileSystemLoader
from jinja2.sandbox import SandboxedEnvironment
from pypdf import PdfReader
from pypdf.errors import PdfReadError

from app.core.errors import LocalizedHTTPException
from app.core.executors import run_in_parse_executor
from app.core.food_key import food_key
from app.core.shelf_names import is_given_up, shelf_name
from app.llm.client import llm_client
from app.models.plan_models import (
    FoodPhotoScanResponse,
    ReceiptScanResponse,
    ScannedReceiptItem,
)

logger = logging.getLogger(__name__)

MAX_PDF_PAGES = 10
MIN_EXTRACTABLE_CHARS = 50
#: Copied text, once trimmed. An order confirmation is a few thousand characters.
MAX_COPIED_TEXT_CHARS = 20_000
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


async def extract_items_from_receipt(
    image_base64: str,
    image_media_type: str,
    language: str = "English",
) -> ReceiptScanResponse:
    """Send a receipt image to the LLM and return structured grocery items."""
    template = _prompts_env.get_template("receipt_scan.jinja")
    user_prompt = template.render(language=language)

    return await llm_client.chat_vision_json(
        system_prompt=SYSTEM_PROMPT,
        user_prompt=user_prompt,
        image_base64=image_base64,
        image_media_type=image_media_type,
        response_model=ReceiptScanResponse,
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
) -> ReceiptScanResponse:
    """Extract grocery items from a PDF receipt using text extraction + LLM."""
    try:
        receipt_text = await asyncio.wait_for(
            run_in_parse_executor(_extract_pdf_text, pdf_bytes),
            timeout=PDF_PARSE_TIMEOUT_S,
        )
    except TimeoutError as exc:
        logger.warning("PDF text extraction exceeded %ss", PDF_PARSE_TIMEOUT_S)
        raise LocalizedHTTPException(504, "receipt_pdf_timeout") from exc
    return await extract_items_from_text(receipt_text, language)


async def extract_items_from_text(receipt_text: str, language: str = "English") -> ReceiptScanResponse:
    """Items named in the text of a PDF receipt, or in text a person copied."""
    template = _prompts_env.get_template("receipt_scan_text.jinja")
    # Neutralize the fence delimiter before rendering: unlike the name fields
    # (bounded + validator-stripped), receipt_text is raw, unbounded, unsanitized
    # PDF text, so a literal </user_content> in it could forge a break-out of the
    # prompt fence. No angle bracket matters for grocery extraction.
    safe_text = _EMAIL.sub("", receipt_text.replace("<", "").replace(">", ""))
    user_prompt = template.render(receipt_text=safe_text, language=language)

    return await llm_client.chat_json(
        system_prompt=PDF_SYSTEM_PROMPT,
        user_prompt=user_prompt,
        response_model=ReceiptScanResponse,
    )


def named_as_at_home(
    items: Sequence[ScannedReceiptItem], fridge_names: Sequence[str], language: str,
    decided: Mapping[str, str] | None = None,
) -> list[ScannedReceiptItem]:
    """A scanned food under its name from our table (core/shelf_names.py), then
    under the name the fridge has for the same purchase, so that "cherry
    rajčata" joins the row "rajčata cherry". food_key alone says
    what is the same: a model asked to match the names made toast bread
    "chléb", prosciutto "šunka" and smoked salmon "losos" as soon as the fridge
    held those. Every other food keeps the name read from the receipt.
    ``decided``: names the owner decided since (services/food_names.py)."""
    decided = decided or {}
    known = {
        food_key(name): name for name in reversed(fridge_names)
        if decided.get(name.lower(), name.lower()) == name.lower()
        and (name.lower() in decided or not is_given_up(name, language))
    }
    by_key = {food_key(name): shelf for name, shelf in decided.items()}
    # Validated again (model_copy would not), so the name gets the same checks;
    # type(item) keeps a FoodPhotoItem's `opened`.
    named = [(item, shelf_name(item.name, item.name_en, language, by_key)) for item in items]
    return [
        type(item).model_validate({**item.model_dump(), "name": known.get(food_key(name), name)})
        for item, name in named
    ]
