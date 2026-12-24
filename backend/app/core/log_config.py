"""Structured logging: one JSON object per line, each tagged with its request.

Every record gets a ``request_id`` attribute, taken from ``request_id_var`` at
the moment the record is created. ``app.core.request_context`` sets that var
once per HTTP request, so every line a request causes (its handlers, the
services they call, background tasks after the response, the parse executor's
threads) can be found with one grep, including lines from concurrent requests
that would otherwise interleave beyond untangling. Outside a request (startup,
the lifespan, scripts) it is ``None``.

The id is stamped by a record factory rather than a handler filter, so every
handler sees it, pytest's ``caplog`` included. A consequence: passing
``extra={"request_id": ...}`` to a log call raises ``KeyError``, because the
record already has the attribute.

Fields passed through ``extra=`` become top-level JSON keys.

No line may hold what a person eats, avoids or typed: a line leads to an IP
address through its request id, and the privacy policy says the logs hold none
of it. Log calls pass ids and counts, and exceptions go through ``error_text``.
"""

import json
import logging
import sys
import traceback
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any

import psycopg
from pydantic import ValidationError
from starlette.exceptions import HTTPException

request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)

# Attributes every LogRecord carries; anything else on a record came from
# `extra=` and is emitted as its own JSON key.
_RECORD_ATTRS = frozenset(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {
    "message",
    "asctime",
    "request_id",
    # uvicorn's extra: its message again, wrapped in terminal colour codes.
    "color_message",
}

_installed = False


# Whose messages say what went wrong and not what a person sent: the AI, mail and
# payment clients, Python itself and our own classes. So an exception of ours keeps
# food, allergies and addresses in its attributes, never in its message.
_SPEAKING = frozenset({"anthropic", "app", "builtins", "google", "httpcore", "httpx", "openai", "stripe"})


def error_text(exc: BaseException) -> str:
    """An exception without the data it may quote.

    pydantic prints the value it refused (a recipe the model wrote), instructor
    the model's whole answer, SQLAlchemy the row it was writing, an HTTP error of
    ours may tell its reader which food is missing, and a KeyError or ValueError
    is often nothing but the value. Those keep their type.
    """
    name = type(exc).__name__
    if isinstance(exc, ValidationError):
        fields = [f"{'.'.join(map(str, e['loc']))} {e['type']}" for e in exc.errors(include_input=False)[:5]]
        return f"{name}: {exc.error_count()} in {exc.title}: {', '.join(fields)}"
    if isinstance(exc, psycopg.Error) and exc.sqlstate:
        # Not str(): its DETAIL line names the value, "Key (email)=(...)". Class 22
        # (bad data) names it in the main message too.
        said = "" if exc.sqlstate.startswith("22") else exc.diag.message_primary or ""
        return f"{name}: {exc.sqlstate} {said}".rstrip()
    if isinstance(exc, psycopg.OperationalError):
        return f"{name}: {exc}"  # no answer from the server at all: a lost or refused connection
    if type(exc).__module__.partition(".")[0] in _SPEAKING and not isinstance(
        exc, (ValueError, LookupError, HTTPException)
    ):
        return f"{name}: {exc}" if str(exc) else name
    return name


def _causes(exc: BaseException | None) -> list[BaseException]:
    """The exception and what led to it, as Python's own traceback shows them."""
    chain: list[BaseException] = []
    while exc is not None and exc not in chain:
        chain.append(exc)
        exc = exc.__cause__ or (None if exc.__suppress_context__ else exc.__context__)
    return chain


class _ErrorArg:
    """Stands in for an exception passed to a log call, for %s and %r alike."""

    def __init__(self, exc: BaseException) -> None:
        self._text = " from ".join(map(error_text, _causes(exc)))

    def __repr__(self) -> str:
        return self._text


def _traceback_text(exc: BaseException) -> str:
    """Python's traceback, oldest error first, with ``error_text`` for the messages."""
    parts = []
    for link in reversed(_causes(exc)):
        parts.append("".join(traceback.format_tb(link.__traceback__)) + error_text(link))
        if isinstance(link, BaseExceptionGroup):
            parts += [_traceback_text(e) for e in link.exceptions]
    return "\nthen\n".join(parts)


class JsonFormatter(logging.Formatter):
    """Render a record as one line of JSON."""

    def format(self, record: logging.LogRecord) -> str:
        message = str(record.msg)
        if isinstance(record.args, tuple) and record.args:
            message %= tuple(_ErrorArg(a) if isinstance(a, BaseException) else a for a in record.args)
        elif record.args:
            message = record.getMessage()
        entry: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "msg": message,
        }
        request_id = record.__dict__.get("request_id")
        if request_id is not None:
            entry["request_id"] = request_id
        for key, value in record.__dict__.items():
            if key not in _RECORD_ATTRS and not key.startswith("_"):
                entry[key] = value
        if record.exc_info and record.exc_info[1] is not None:
            entry["exc"] = _traceback_text(record.exc_info[1])
        if record.stack_info:
            entry["stack"] = record.stack_info
        # default=str: a stray non-serialisable `extra` must never turn a log
        # call into an exception.
        return json.dumps(entry, ensure_ascii=False, default=str)


def configure_logging() -> None:
    """Send every log line, uvicorn's included, to stdout as JSON. Idempotent."""
    global _installed
    if not _installed:
        base_factory = logging.getLogRecordFactory()

        def factory(*args: Any, **kwargs: Any) -> logging.LogRecord:
            record = base_factory(*args, **kwargs)
            record.__dict__["request_id"] = request_id_var.get()
            return record

        logging.setLogRecordFactory(factory)
        _installed = True

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    for old in [h for h in root.handlers if isinstance(h.formatter, JsonFormatter)]:
        root.removeHandler(old)
    root.addHandler(handler)
    root.setLevel(logging.INFO)

    # uvicorn configures its loggers with their own text handlers before it
    # imports the app. Route them through the root handler instead.
    for name in ("uvicorn", "uvicorn.error"):
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True
    # Its access log is replaced by the one request line request_context
    # writes: that one carries the request id, and no query string (an admin
    # user search puts e-mail addresses there, and the privacy policy promises
    # the logs never hold sign-in or reset links).
    logging.getLogger("uvicorn.access").disabled = True
