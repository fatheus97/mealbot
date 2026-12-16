"""GET /api/feed/ads: requests and signups per Meta ad id for the marketing repo.

A public prod route behind one bearer token, so the gate is tested from every
side (unset, missing, wrong, right) and the body is checked for what must never
leave: emails, people's ids, any tag the caller did not name.
"""

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, settings
from app.core.email_normalize import normalize_email
from app.core.rate_limit import limiter
from app.core.security import get_password_hash
from app.models.db_models import AccessRequest, User
from app.services.ad_money import MAX_ADS
from tests.conftest import TEST_PASSWORD

# Low entropy on purpose: a random-looking literal trips the secret scan.
TOKEN = "feed-" + "a" * 40
AUTH = {"Authorization": f"Bearer {TOKEN}"}
NOW = datetime.now(UTC)
TODAY = NOW.date()
WEEK = f"since={(TODAY - timedelta(days=7)).isoformat()}&until={TODAY.isoformat()}"
URL = f"/api/feed/ads?ad=120001&{WEEK}"


@pytest.fixture
def token_set(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ad_results_token", TOKEN)


def _request(
    email: str, ad: str | None, days_ago: int = 0, at: datetime | None = None
) -> AccessRequest:
    return AccessRequest(
        email=email,
        normalized_email=normalize_email(email),
        utm_content=ad,
        created_at=at or NOW - timedelta(days=days_ago),
        message=f"hello from {email}",
    )


def _user(email: str, ad: str | None, days_ago: int = 0, *, is_demo: bool = False) -> User:
    return User(
        email=email,
        normalized_email=normalize_email(email),
        hashed_password=get_password_hash(TEST_PASSWORD),
        signup_utm_content=ad,
        is_demo=is_demo,
        created_at=NOW - timedelta(days=days_ago),
    )


def _settings(token: str) -> Settings:
    return Settings(
        secret_key="x" * 40,
        database_url="postgresql+psycopg://u:p@db:5432/mealbot",
        ad_results_token=token,
    )


class TestGate:
    async def test_unset_token_is_a_404_like_no_route_at_all(
        self, unauthed_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "ad_results_token", None)
        resp = await unauthed_client.get(URL, headers=AUTH)
        missing = await unauthed_client.get("/api/feed/no-such-route", headers=AUTH)
        assert resp.status_code == 404
        assert resp.json() == missing.json()

    def test_a_blank_or_short_env_value_counts_as_unset(self) -> None:
        assert _settings("  ").ad_results_token is None
        assert _settings("y" * 31).ad_results_token is None
        assert _settings("y" * 32).ad_results_token == "y" * 32

    @pytest.mark.usefixtures("token_set")
    @pytest.mark.parametrize(
        "headers",
        [
            {},
            {"Authorization": "Bearer "},
            {"Authorization": "Bearer wrong"},
            {"Authorization": f"Bearer {TOKEN}x"},
            {"Authorization": f"Bearer {TOKEN[:-1]}"},
            {"Authorization": f"Basic {TOKEN}"},
            {"Authorization": TOKEN},
        ],
    )
    async def test_no_or_wrong_token_is_a_401(
        self, unauthed_client: AsyncClient, headers: dict[str, str]
    ) -> None:
        resp = await unauthed_client.get(URL, headers=headers)
        assert resp.status_code == 401
        assert resp.headers["www-authenticate"] == "Bearer"
        assert TOKEN not in resp.text

    @pytest.mark.usefixtures("token_set")
    async def test_a_non_ascii_token_is_a_401_not_a_crash(
        self, unauthed_client: AsyncClient
    ) -> None:
        # compare_digest refuses non-ASCII str; the gate compares bytes.
        headers = {b"Authorization": "Bearer čžř".encode()}
        resp = await unauthed_client.get(URL, headers=headers)
        assert resp.status_code == 401

    @pytest.mark.usefixtures("token_set")
    async def test_the_right_token_opens_it(self, unauthed_client: AsyncClient) -> None:
        assert (await unauthed_client.get(URL, headers=AUTH)).status_code == 200
        lower = await unauthed_client.get(URL, headers={"Authorization": f"bearer {TOKEN}"})
        assert lower.status_code == 200


@pytest.fixture
async def limited(unauthed_client: AsyncClient) -> AsyncGenerator[AsyncClient]:
    limiter.reset()
    limiter.enabled = True
    yield unauthed_client
    limiter.enabled = False
    limiter.reset()


@pytest.mark.usefixtures("token_set")
async def test_wrong_guesses_use_up_the_rate_limit(limited: AsyncClient) -> None:
    for _ in range(10):
        resp = await limited.get(URL, headers={"Authorization": "Bearer guess"})
        assert resp.status_code == 401
    # The limit counts before the token check, so even the right token now waits.
    assert (await limited.get(URL, headers=AUTH)).status_code == 429


@pytest.mark.usefixtures("token_set")
class TestCounts:
    async def test_counts_for_each_asked_ad_inside_the_range(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        db_session.add_all(
            [
                _request("r1@x.com", "120001"),
                _request("r2@x.com", "120001", days_ago=2),
                _request("r3@x.com", "120002"),
                _request("r4@x.com", None),
                _request("other@x.com", "999999"),  # an ad nobody asked about
                _request("old@x.com", "120001", days_ago=10),  # before since
                _user("u1@x.com", "120001"),
                _user("u2@x.com", "120003", days_ago=1),
                _user("demo@x.com", "120001", is_demo=True),  # not a real signup
                _user("plain@x.com", None),
                _user("olduser@x.com", "120001", days_ago=10),
            ]
        )
        await db_session.flush()

        since = (TODAY - timedelta(days=3)).isoformat()
        resp = await unauthed_client.get(
            f"/api/feed/ads?ad=120003&ad=120001&ad=120002&ad=120004&ad=120001"
            f"&since={since}&until={TODAY.isoformat()}",
            headers=AUTH,
        )
        assert resp.status_code == 200
        # In the order asked, each once, zeros included; 999999 never shows.
        assert resp.json() == {
            "since": since,
            "until": TODAY.isoformat(),
            "ads": [
                {"ad": "120003", "access_requests": 0, "signups": 1},
                {"ad": "120001", "access_requests": 2, "signups": 1},
                {"ad": "120002", "access_requests": 1, "signups": 0},
                {"ad": "120004", "access_requests": 0, "signups": 0},
            ],
        }

    async def test_both_ends_are_whole_utc_days(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        first, last = TODAY - timedelta(days=6), TODAY - timedelta(days=5)
        start = datetime.combine(first, datetime.min.time(), UTC)
        end = datetime.combine(last, datetime.max.time(), UTC)
        tick = timedelta(microseconds=1)
        db_session.add_all(
            [
                _request("early@x.com", "9", at=start - tick),
                _request("first@x.com", "9", at=start),
                _request("last@x.com", "9", at=end),
                _request("late@x.com", "9", at=end + tick),
            ]
        )
        await db_session.flush()
        resp = await unauthed_client.get(
            f"/api/feed/ads?ad=9&since={first.isoformat()}&until={last.isoformat()}",
            headers=AUTH,
        )
        assert resp.json()["ads"] == [{"ad": "9", "access_requests": 2, "signups": 0}]

    async def test_nothing_personal_leaves(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        db_session.add_all(
            [
                _request("jana.novakova@example.com", "120001"),
                # Whatever someone typed into a link stays in, asked or not.
                _request("t1@x.com", "petr@example.com"),
                _request("t2@x.com", "Petr Svoboda"),
                _request("t3@x.com", "420777123456"),
                _user("karel.dvorak@example.com", "120001"),
            ]
        )
        await db_session.flush()

        resp = await unauthed_client.get(URL, headers=AUTH)
        body = resp.json()
        assert set(body) == {"since", "until", "ads"}
        assert body["ads"] == [{"ad": "120001", "access_requests": 1, "signups": 1}]
        for secret in ("@", "novakova", "dvorak", "Petr", "420777", "hello from"):
            assert secret not in resp.text

    @pytest.mark.parametrize(
        "query",
        [
            WEEK,  # no ad
            f"ad=petr%40example.com&{WEEK}",  # not an ad id
            f"ad=12%2034&{WEEK}",
            "&".join(f"ad={i}" for i in range(MAX_ADS + 1)) + f"&{WEEK}",
            "ad=1",  # no range
            f"ad=1&since={(TODAY - timedelta(days=400)).isoformat()}&until={TODAY.isoformat()}",
            f"ad=1&since={TODAY.isoformat()}&until={(TODAY - timedelta(days=1)).isoformat()}",
        ],
    )
    async def test_a_bad_question_is_a_422(
        self, unauthed_client: AsyncClient, query: str
    ) -> None:
        resp = await unauthed_client.get(f"/api/feed/ads?{query}", headers=AUTH)
        assert resp.status_code == 422

    async def test_the_edges_of_the_calendar_never_500(
        self, unauthed_client: AsyncClient
    ) -> None:
        resp = await unauthed_client.get(
            "/api/feed/ads?ad=1&since=0001-01-01&until=0001-01-01", headers=AUTH
        )
        assert resp.status_code == 200
        resp = await unauthed_client.get(
            f"/api/feed/ads?ad=1&since={TODAY.isoformat()}&until=9999-12-31", headers=AUTH
        )
        assert resp.status_code == 200
        assert resp.json()["until"] == TODAY.isoformat()  # clamped to today
