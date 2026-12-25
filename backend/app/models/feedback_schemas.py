"""Schemas for the user-feedback intake pipeline (bug reports / feature requests).

Three groups:
  * **Public** — what a logged-in user submits (``FeedbackCreate``) and gets back
    (``FeedbackSubmitResponse``).
  * **LLM triage** — ``FeedbackTriage`` is the strict structured-output shape the
    advisory triage forces the model into. It is ADVISORY ONLY: nothing downstream
    acts on it automatically, so even a fully prompt-injected value is harmless (a
    human admin Accept is the sole money/ticket trigger — see services.feedback_triage).
  * **Admin** — the moderation-queue list/detail/patch shapes.

The intake length bounds are owned by ``core.feedback_gate`` (the lowest layer) and
re-exported through it here, so the API validation, the cheap gate, and the tests all
reference one source of truth without a models→core→models import cycle.
"""

import base64
import binascii
import logging
import re
from datetime import datetime
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    field_validator,
    model_validator,
)

from app.core.feedback_gate import MESSAGE_MAX_LEN, PAGE_MAX_LEN

# --- Shared bounds / vocabularies -------------------------------------------------

# The reporter's self-declared category. Kept deliberately small; the LLM triage may
# reclassify into the richer FeedbackTriage.type.
FeedbackKind = Literal["bug", "feature", "other"]

# Screenshot attachment bounds (fatheus97/mealbot-tickets#8). No SVG — an <img>
# can't execute a script an SVG embeds, but there's no need to carry that class of
# risk for a screenshot upload. Raw (decoded) bytes, not the base64-inflated size —
# checked in FeedbackCreate._validate_screenshot below. Kept small: this is stored
# directly on the row (no blob storage in this app) and reviewed by a single admin,
# not a general-purpose upload surface.
FeedbackScreenshotContentType = Literal["image/png", "image/jpeg"]
MAX_SCREENSHOT_BYTES = 3 * 1024 * 1024
# A structurally valid but near-solid-color PNG can compress to a few hundred
# KB while decoding to a multi-GIGABYTE bitmap (e.g. 30000x30000 8-bit
# grayscale -> 900MB) — the decoded-BYTE cap above only bounds the ENCODED
# form, not what a browser allocates to paint it. 25 megapixels comfortably
# covers any real screenshot (6K is ~20MP) while blocking that class of
# decompression bomb. Checked via _screenshot_pixel_count below.
MAX_SCREENSHOT_PIXELS = 25_000_000

# Moderation states an admin may SET via the 6a PATCH. "new" (reopen), "reviewing",
# "rejected", "spam" — but NOT "accepted": that grants the €1 credit + opens a ticket,
# the money-moving 6b action, so it's gated behind that slice, not this hand-toggle.
AdminSettableStatus = Literal["new", "reviewing", "rejected", "spam"]


def _png_dimensions(data: bytes) -> tuple[int, int] | None:
    """(width, height) from a PNG's IHDR chunk, which the spec guarantees is
    always the first chunk right after the 8-byte signature. None if `data`
    doesn't look like a well-formed PNG header."""
    if len(data) < 24 or not data.startswith(b"\x89PNG\r\n\x1a\n") or data[12:16] != b"IHDR":
        return None
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


def _jpeg_dimensions(data: bytes) -> tuple[int, int] | None:
    """(width, height) from a JPEG's first SOFn (Start Of Frame) marker, by
    walking the marker segments from the start. None if `data` doesn't look
    like a well-formed JPEG or no SOF marker is found before the data ends."""
    if len(data) < 4 or data[0:2] != b"\xff\xd8":
        return None
    i = 2
    n = len(data)
    while i + 1 < n:
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        # Markers with no payload: fixed-size TEM/RST../SOI/EOI — skip past just the marker.
        if marker == 0x01 or 0xD0 <= marker <= 0xD9:
            i += 2
            continue
        if i + 4 > n:
            return None
        seg_len = int.from_bytes(data[i + 2:i + 4], "big")
        # SOFn (Start Of Frame) markers carry the dimensions; DHT/JPG/DAC (C4/C8/CC)
        # are same numeric range but a different segment shape, so exclude them.
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            if i + 9 > n:
                return None
            height = int.from_bytes(data[i + 5:i + 7], "big")
            width = int.from_bytes(data[i + 7:i + 9], "big")
            return width, height
        if seg_len < 2:
            return None
        i += 2 + seg_len
    return None


def _reject_oversized_dimensions(content_type: str, decoded: bytes) -> None:
    """Raises ValueError if `decoded` (already known to be `content_type`,
    within MAX_SCREENSHOT_BYTES) decodes to a bitmap over MAX_SCREENSHOT_PIXELS
    — the decoded-byte cap alone doesn't stop a highly-compressible huge-canvas
    image from being small on disk yet enormous once a browser paints it.
    Fails CLOSED: dimensions that can't be parsed are rejected too, since
    "can't parse the header" is itself a way to dodge the size check.
    """
    dims = _png_dimensions(decoded) if content_type == "image/png" else _jpeg_dimensions(decoded)
    if dims is None:
        raise ValueError("could not read the image's dimensions")
    width, height = dims
    if width <= 0 or height <= 0 or width * height > MAX_SCREENSHOT_PIXELS:
        raise ValueError(
            f"screenshot dimensions exceed the {MAX_SCREENSHOT_PIXELS // 1_000_000}MP limit"
        )


# --- Where on the screen (the feedback widget) --------------------------------------
#
# What the reporter picked, so a report says WHICH thing it is about. The widget
# never reads a form field's value; texts are UI text the user saw on screen.
# Every field is bounded and extra keys are refused, so the stored blob cannot
# grow past a few kilobytes whatever a client sends.

logger = logging.getLogger(__name__)

# Text read off the screen can carry an email address (the "logged in as" line,
# a household member's address). It is masked before it is stored, so it never
# reaches the admin view as context or the issue tracker, which names the
# reporter only by user_id.
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")


def _mask_emails(text: str) -> str:
    return _EMAIL.sub("•••", text)


ContextText = Annotated[str, Field(max_length=200), AfterValidator(_mask_emails)]


class FeedbackElement(BaseModel):
    """The element under the pick: its tag, a human description such as
    ``button "Lock"``, and a short CSS selector for a developer to find it."""

    model_config = ConfigDict(extra="forbid")

    tag: str = Field(max_length=30, pattern=r"^[a-z][a-z0-9-]*$")
    description: ContextText
    selector: Annotated[str, Field(max_length=400), AfterValidator(_mask_emails)]


class FeedbackArea(BaseModel):
    """The picked rectangle, in CSS pixels of the viewport."""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(ge=0, le=20_000)
    y: float = Field(ge=0, le=20_000)
    width: float = Field(gt=0, le=20_000)
    height: float = Field(gt=0, le=20_000)


class FeedbackContext(BaseModel):
    """Where the report was made. ``page`` stays on ``FeedbackCreate`` itself
    (the screen's path), as before the widget."""

    model_config = ConfigDict(extra="forbid")

    heading: ContextText | None = None  # the nearest section heading above the pick
    element: FeedbackElement | None = None
    area: FeedbackArea | None = None
    viewport_width: int = Field(ge=1, le=20_000)
    viewport_height: int = Field(ge=1, le=20_000)
    language: Literal["en", "cs"]
    app_version: str | None = Field(default=None, max_length=40, pattern=r"^[0-9A-Za-z._-]+$")
    # The last few errors the page logged, the fastest clue to a bug.
    errors: list[Annotated[str, Field(max_length=280), AfterValidator(_mask_emails)]] = Field(
        default_factory=list, max_length=5
    )


def parse_context(context_json: str | None) -> FeedbackContext | None:
    """The stored context, re-validated; None when absent or unreadable (logged),
    so a detail view, an export or a ticket never fails on an old blob."""
    if not context_json:
        return None
    try:
        return FeedbackContext.model_validate_json(context_json)
    except ValidationError:
        logger.warning("feedback context_json failed to parse; returning None")
        return None


# --- Public (user submit) ---------------------------------------------------------


class FeedbackCreate(BaseModel):
    """Body for ``POST /feedback``. ``message`` is user input; the MAX is enforced
    here and the MIN + junk checks in ``core.feedback_gate`` (a friendlier, tunable
    422 than a bare Pydantic length error)."""

    kind: FeedbackKind
    message: str = Field(min_length=1, max_length=MESSAGE_MAX_LEN)
    page: str | None = Field(default=None, max_length=PAGE_MAX_LEN)
    # Optional screenshot, sent as base64 in the same JSON body (no multipart —
    # keeps this endpoint's request contract unchanged for existing clients).
    # Both-or-neither; validated below. max_length bounds the RAW STRING (base64
    # inflates size ~4/3x plus up to 2 padding chars) so Pydantic rejects an
    # oversized payload before it reaches base64.b64decode in the validator —
    # the decode call itself allocates the full buffer, so gating on the
    # encoded length first avoids doing that for something already too big.
    screenshot_base64: str | None = Field(
        default=None, max_length=(MAX_SCREENSHOT_BYTES * 4 // 3) + 4
    )
    screenshot_content_type: FeedbackScreenshotContentType | None = Field(default=None)
    # Sent by the feedback widget; older clients omit it.
    context: FeedbackContext | None = None
    # The unticked box in the form. A client that does not know it means no.
    ai_consent: bool = False

    @field_validator("message", "page")
    @classmethod
    def _strip(cls, v: str | None) -> str | None:
        return v.strip() if v is not None else v

    @model_validator(mode="after")
    def _validate_screenshot(self) -> FeedbackCreate:
        has_data = self.screenshot_base64 is not None
        has_type = self.screenshot_content_type is not None
        if has_data != has_type:
            raise ValueError(
                "screenshot_base64 and screenshot_content_type must be set together"
            )
        if not has_data:
            return self
        assert self.screenshot_base64 is not None  # narrowed by has_data above
        try:
            decoded = base64.b64decode(self.screenshot_base64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("screenshot_base64 is not valid base64") from exc
        if not decoded:
            raise ValueError("screenshot_base64 decoded to empty data")
        if len(decoded) > MAX_SCREENSHOT_BYTES:
            raise ValueError(
                f"screenshot exceeds the {MAX_SCREENSHOT_BYTES // (1024 * 1024)}MB limit"
            )
        assert self.screenshot_content_type is not None  # narrowed by has_type above
        _reject_oversized_dimensions(self.screenshot_content_type, decoded)
        return self


class FeedbackSubmitResponse(BaseModel):
    """Ack for a stored report. ``status`` lets the UI show "received" (and, once
    triage lands, reflects the pipeline state on a later fetch)."""

    id: int
    status: str


# --- LLM triage (advisory structured output) --------------------------------------


class FeedbackTriage(BaseModel):
    """The strict shape the advisory triage forces the model to return.

    ADVISORY ONLY — see the module docstring and services.feedback_triage. Every
    field is bounded so an injected/oversized value can't bloat the row or the admin
    UI. ``type``/``severity`` are closed vocabularies; a model that returns anything
    else fails validation and instructor retries, so the stored value is always one
    of these.
    """

    is_actionable: bool = Field(
        description="Whether this looks like a concrete, actionable bug/request "
        "(vs. spam, a vague comment, praise, or a support question)."
    )
    type: Literal["bug", "feature", "question", "praise", "spam", "other"]
    severity: Literal["low", "medium", "high"]
    title: str = Field(max_length=120, description="A short synthesized title.")
    summary: str = Field(
        max_length=600, description="A 1-2 sentence neutral summary of the report."
    )
    repro: str | None = Field(
        default=None,
        max_length=1000,
        description="Reproduction steps for a bug, if any are stated. Null otherwise.",
    )
    dedupe_hint: str | None = Field(
        default=None,
        max_length=120,
        description="A few keywords capturing the core issue, to help spot duplicates.",
    )


# --- Admin moderation queue -------------------------------------------------------


class AdminFeedbackListItem(BaseModel):
    """One row in the admin feedback queue. Carries the reporter's email + the
    advisory triage summary fields (never the full body — that's on the detail
    view) so the queue is scannable without a fetch-per-row."""

    id: int
    user_id: int
    user_email: str | None
    kind: str
    status: str
    created_at: datetime
    preview: str  # first N chars of the message, for the row
    triage_status: str | None
    triage_is_actionable: bool | None
    triage_type: str | None
    triage_severity: str | None
    triage_title: str | None


class AdminFeedbackListResponse(BaseModel):
    total: int  # count matching the current filters (not the page size)
    limit: int
    offset: int
    items: list[AdminFeedbackListItem]


class AdminFeedbackDetail(BaseModel):
    """Full report for the admin detail view: the verbatim message + the parsed
    advisory triage. ``triage`` is the re-validated ``triage_json`` (None when triage
    never ran or the stored blob is unreadable — a defensive read, never a 500)."""

    id: int
    user_id: int
    user_email: str | None
    kind: str
    message: str
    page: str | None
    screenshot_base64: str | None
    screenshot_content_type: str | None
    context: FeedbackContext | None
    ai_consent: bool  # False: never filed as a ticket, the admin reads it here
    status: str
    created_at: datetime
    triage_status: str | None
    triage: FeedbackTriage | None
    reviewed_by_admin_id: int | None
    reviewed_at: datetime | None
    admin_comment: str | None
    # --- 6b: credit + ticket outcomes (set on Accept) ---
    credit_cents: int | None
    credit_granted_at: datetime | None
    ticket_url: str | None


class AdminFeedbackUpdate(BaseModel):
    """Body for ``PATCH /admin/feedback/{id}`` — a moderation status transition.
    Only the 6a-settable states (see ``AdminSettableStatus``); "accepted" is the
    money-moving 6b action and is intentionally not accepted here."""

    status: AdminSettableStatus


class AdminFeedbackAccept(BaseModel):
    """Optional body for ``POST /admin/feedback/{id}/accept``."""

    model_config = ConfigDict(str_strip_whitespace=True)

    # The admin's own words for whoever works on the ticket; blank means none.
    comment: str | None = Field(default=None, max_length=2000)
