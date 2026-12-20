"""Owner phone alerts (services/owner_alert): a failed LLM chain or user mail
pings the life-os notify service once per kind per hour, and nothing about the
ping can hurt the request that triggered it. HTTP is faked; no network."""

import asyncio
import logging
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi import HTTPException
from google.genai.errors import ClientError as GeminiClientError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import LLMProvider, ModelEntry, settings
from app.llm.client import LLMClient
from app.models.plan_models import SingleDayResponse
from app.services import email_service, owner_alert, password_reset

_TOKEN = "test-notify-token"
_VICTIM = "victim@example.com"


class _Resp:
    def __init__(self, status_code: int) -> None:
        self.status_code = status_code
        self.text = f"Invalid `to` field: {_VICTIM}"


class _FakeHttp:
    """Stands in for httpx.AsyncClient. Records notify POSTs; Resend answers
    `resend_status` or raises `resend_exc`; the notify service answers
    `notify_status` or raises `notify_exc`."""

    def __init__(self) -> None:
        self.notify_posts: list[dict[str, Any]] = []
        self.resend_status = 200
        self.resend_exc: Exception | None = None
        self.notify_status = 200
        self.notify_exc: Exception | None = None

    def __call__(self, *args: object, **kwargs: object) -> _FakeHttp:
        return self

    async def __aenter__(self) -> _FakeHttp:
        return self

    async def __aexit__(self, *args: object) -> bool:
        return False

    async def post(
        self, url: str, headers: dict[str, str] | None = None, json: Any = None
    ) -> _Resp:
        if url != owner_alert._URL:
            if self.resend_exc is not None:
                raise self.resend_exc
            return _Resp(self.resend_status)
        self.notify_posts.append({"headers": headers, "json": json})
        if self.notify_exc is not None:
            raise self.notify_exc
        return _Resp(self.notify_status)


@pytest.fixture(autouse=True)
def _fresh_state() -> Iterator[None]:
    owner_alert._last_hour.clear()
    owner_alert._warned_unconfigured = False
    yield
    owner_alert._last_hour.clear()
    owner_alert._warned_unconfigured = False


@pytest.fixture
def http(monkeypatch: pytest.MonkeyPatch) -> _FakeHttp:
    fake = _FakeHttp()
    monkeypatch.setattr(httpx, "AsyncClient", fake)
    monkeypatch.setattr(settings, "lifeos_notify_token", _TOKEN)
    return fake


async def _drain() -> None:
    """Let the fire-and-forget sends finish; re-raise if one escaped."""
    await asyncio.gather(*list(owner_alert._tasks))


async def _fail_chain(code: int = 429) -> None:
    with patch("app.llm.client.settings") as llm_settings:
        llm_settings.llm_mock = False
        llm_settings.model_chain = [
            ModelEntry(provider=LLMProvider.GEMINI, model="gemini-a")
        ]
        llm_settings.gemini_api_key = "fake-key"
        llm_settings.openai_api_key = None
        llm_settings.deepseek_api_key = None
        client = LLMClient()
        gemini = MagicMock()
        gemini.chat.completions.create_with_completion = AsyncMock(
            side_effect=GeminiClientError(code, {"error": {"message": "exhausted"}})
        )
        client.gemini_client = gemini
        with pytest.raises(HTTPException) as exc_info:
            await client.chat_json("sys", "usr", SingleDayResponse)
    assert exc_info.value.status_code == 502


async def test_a_failed_llm_chain_pings_once(http: _FakeHttp) -> None:
    await _fail_chain()
    await _fail_chain()  # same hour: an outage is one ping, not one per request
    await _drain()

    assert len(http.notify_posts) == 1
    post = http.notify_posts[0]
    assert post["headers"]["Authorization"] == f"Bearer {_TOKEN}"
    # Cloudflare 403s library default User-Agents.
    assert post["headers"]["User-Agent"] == "mealbot-backend"
    payload = post["json"]
    assert payload["dedupe_key"].startswith("llm-chain-failed-")
    assert len(payload["dedupe_key"]) == len("llm-chain-failed-") + len("yyyymmddhh")
    assert payload["priority"] == "high"
    assert "ClientError" in payload["body"]
    assert "text call" in payload["body"]


@pytest.mark.parametrize("code", [401, 402, 403, 404])
async def test_a_model_that_is_off_for_good_pings_even_though_another_answers(
    http: _FakeHttp, code: int
) -> None:
    await _fail_chain(code)
    await _fail_chain(code)
    await _drain()
    kinds = [p["json"]["dedupe_key"].rsplit("-", 1)[0] for p in http.notify_posts]
    # Its own kind: the chain's ping must not be the only one to mention it.
    assert kinds == ["llm-model-off", "llm-chain-failed"]
    assert "gemini/gemini-a" in http.notify_posts[0]["json"]["body"]


async def test_a_busy_model_is_not_reported_as_off(http: _FakeHttp) -> None:
    await _fail_chain(429)
    await _drain()
    assert all("llm-model-off" not in p["json"]["dedupe_key"] for p in http.notify_posts)


@pytest.mark.parametrize(
    ("status", "exc", "error"),
    [
        (401, None, "HTTP 401"),  # key revoked
        (403, None, "HTTP 403"),  # domain not verified
        (429, None, "HTTP 429"),  # rate limit or daily quota
        (500, None, "HTTP 500"),
        (200, httpx.ConnectError("down"), "ConnectError"),
        (200, httpx.ReadTimeout("slow"), "ReadTimeout"),
    ],
)
async def test_a_system_mail_failure_pings_once_without_the_address(
    http: _FakeHttp,
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    exc: Exception | None,
    error: str,
) -> None:
    monkeypatch.setattr(settings, "resend_api_key", "re_test")
    http.resend_status = status
    http.resend_exc = exc

    assert await email_service.send_transactional(_VICTIM, "Reset", "<p>x</p>") is False
    assert await email_service.send_transactional(_VICTIM, "Reset", "<p>x</p>") is False
    await _drain()

    assert len(http.notify_posts) == 1
    payload = http.notify_posts[0]["json"]
    assert payload["dedupe_key"].startswith("user-mail-failed-")
    assert f"Error: {error}." in payload["body"]
    assert _VICTIM not in str(payload)


async def test_an_unset_resend_key_pings(http: _FakeHttp, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "resend_api_key", None)

    assert await email_service.send_transactional(_VICTIM, "Reset", "<p>x</p>") is False
    await _drain()

    assert len(http.notify_posts) == 1
    assert "RESEND_API_KEY unset" in http.notify_posts[0]["json"]["body"]


@pytest.mark.parametrize("status", [400, 422])
async def test_a_per_recipient_rejection_only_logs_and_keeps_the_hour(
    http: _FakeHttp,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    status: int,
) -> None:
    """A malformed address typed at signup is that visitor's problem: paging on
    it would let anyone page the owner and spend the hour's slot, so a real
    outage right after it would go unheard."""
    monkeypatch.setattr(settings, "resend_api_key", "re_test")
    http.resend_status = status

    assert await email_service.send_transactional(_VICTIM, "Verify", "<p>x</p>") is False
    await _drain()

    assert http.notify_posts == []
    assert any(f"Resend returned {status}" in r.getMessage() for r in caplog.records)

    # The slot is still free: a real outage in the same hour still pages.
    http.resend_status = 429
    assert await email_service.send_transactional(_VICTIM, "Verify", "<p>x</p>") is False
    await _drain()

    assert len(http.notify_posts) == 1


async def test_a_sent_user_mail_pings_nothing(
    http: _FakeHttp, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "resend_api_key", "re_test")

    assert await email_service.send_transactional(_VICTIM, "Reset", "<p>x</p>") is True
    await _drain()

    assert http.notify_posts == []


async def test_a_crashed_reset_dispatch_pings(http: _FakeHttp, monkeypatch: pytest.MonkeyPatch) -> None:
    @asynccontextmanager
    async def _explodes() -> AsyncIterator[AsyncSession]:
        raise RuntimeError("database on fire")
        yield  # pragma: no cover  (makes this an async generator)

    monkeypatch.setattr(password_reset, "session_factory", _explodes)
    await password_reset.dispatch_reset_email(_VICTIM)
    await _drain()

    assert len(http.notify_posts) == 1
    assert "RuntimeError" in http.notify_posts[0]["json"]["body"]


async def test_the_two_kinds_dedupe_separately(http: _FakeHttp) -> None:
    owner_alert.alert_owner("llm-chain-failed", "a")
    owner_alert.alert_owner("user-mail-failed", "b")
    await _drain()

    assert len(http.notify_posts) == 2


async def test_an_unset_token_sends_nothing_and_logs_once(
    http: _FakeHttp,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(settings, "lifeos_notify_token", None)

    with caplog.at_level(logging.WARNING, logger="app.services.owner_alert"):
        owner_alert.alert_owner("llm-chain-failed", "a")
        owner_alert.alert_owner("user-mail-failed", "b")
    await _drain()

    assert http.notify_posts == []
    assert not owner_alert._tasks
    unset = [r for r in caplog.records if "owner_alert_unconfigured" in r.getMessage()]
    assert len(unset) == 1


@pytest.mark.parametrize(
    "exc", [httpx.ConnectError("down"), httpx.ReadTimeout("slow"), RuntimeError("odd")]
)
async def test_a_raising_notify_is_swallowed(
    http: _FakeHttp, exc: Exception, caplog: pytest.LogCaptureFixture
) -> None:
    http.notify_exc = exc

    owner_alert.alert_owner("llm-chain-failed", "a")  # must not raise
    await _drain()  # and the task must not have raised either

    assert len(http.notify_posts) == 1
    assert any("owner_alert_send_failed" in r.getMessage() for r in caplog.records)
    assert _TOKEN not in caplog.text


async def test_a_refused_notify_is_logged_not_raised(
    http: _FakeHttp, caplog: pytest.LogCaptureFixture
) -> None:
    http.notify_status = 429

    owner_alert.alert_owner("user-mail-failed", "b")
    await _drain()

    assert any("owner_alert_rejected" in r.getMessage() for r in caplog.records)


async def test_no_running_loop_is_swallowed_and_keeps_the_hour_open(
    http: _FakeHttp,
) -> None:
    """A sync caller has no loop to schedule on: logged, not raised, and the
    next failure in the same hour still gets its ping."""
    await asyncio.to_thread(owner_alert.alert_owner, "llm-chain-failed", "a")
    assert not owner_alert._tasks

    owner_alert.alert_owner("llm-chain-failed", "a")
    await _drain()

    assert len(http.notify_posts) == 1
