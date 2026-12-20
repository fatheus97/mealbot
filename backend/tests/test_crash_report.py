"""POST /api/crash-report: the app's crash screen pings the owner.

What has to hold: it works signed out, it takes nothing but the kind of the
error, a place in our script and a screen, and a flood is one ping.
"""

from unittest.mock import MagicMock

import pytest
from httpx import AsyncClient

from app.api import crash_report
from app.core.rate_limit import limiter

ENDPOINT = "/api/crash-report"
CRASH = {"error": "TypeError", "at": "app-C1x9_2.js:12:34567", "screen": "/app/fridge"}


@pytest.fixture
def ping(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    mock = MagicMock()
    monkeypatch.setattr(crash_report, "alert_owner", mock)
    return mock


async def test_a_crash_pings_the_owner_without_a_sign_in(
    unauthed_client: AsyncClient, ping: MagicMock
) -> None:
    resp = await unauthed_client.post(ENDPOINT, json=CRASH)
    assert (resp.status_code, resp.content) == (204, b"")
    ping.assert_called_once_with(
        "app-crashed",
        "Somebody saw the crash screen: TypeError at app-C1x9_2.js:12:34567 on /app/fridge",
    )


async def test_a_browser_without_a_stack_still_counts(
    unauthed_client: AsyncClient, ping: MagicMock
) -> None:
    resp = await unauthed_client.post(ENDPOINT, json={**CRASH, "at": ""})
    assert resp.status_code == 204
    assert "at an unknown place" in ping.call_args.args[1]


@pytest.mark.parametrize(
    "change",
    [
        {"error": "Jan Novak"},
        {"error": ""},
        {"error": "E" * 41},
        {"at": "https://evil.example/x.js:1:2"},
        {"at": "call +420 777 123 456"},
        {"at": "a.js:1:2\nsecond line"},
        {"screen": "/app/reset?token=abc"},
        {"screen": "evil.example"},
        {"screen": "/app/plan/123"},
    ],
)
async def test_refuses_free_text(
    unauthed_client: AsyncClient, ping: MagicMock, change: dict[str, str]
) -> None:
    assert (await unauthed_client.post(ENDPOINT, json={**CRASH, **change})).status_code == 422
    ping.assert_not_called()


async def test_is_rate_limited(
    unauthed_client: AsyncClient, ping: MagicMock
) -> None:
    limiter.reset()
    limiter.enabled = True  # conftest switches it off for every test
    try:
        codes = [(await unauthed_client.post(ENDPOINT, json=CRASH)).status_code for _ in range(6)]
    finally:
        limiter.enabled = False
        limiter.reset()
    assert codes == [204] * 5 + [429]
