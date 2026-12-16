"""GET /api/feed/ads: requests and signups per ad tag for the marketing repo.

A public prod route behind one bearer token, so the gate is tested from every
side (unset, missing, wrong, right) and the body is checked for what must never
leave: emails, people's ids, anything typed into a link that is not a tag.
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


@pytest.fixture
def token_set(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ad_results_token", TOKEN)


def _request(email: str, ad: str | None, days_ago: int = 0) -> AccessRequest:
    return AccessRequest(
        email=email,
        normalized_email=normalize_email(email),
        utm_content=ad,
        created_at=NOW - timedelta(days=days_ago),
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


class TestGate:
    async def test_unset_token_is_a_404_like_no_route_at_all(
        self, unauthed_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "ad_results_token", None)
        resp = await unauthed_client.get("/api/feed/ads", headers=AUTH)
        missing = await unauthed_client.get("/api/feed/no-such-route", headers=AUTH)
        assert resp.status_code == 404
        assert resp.json() == missing.json()

    def test_a_blank_env_value_counts_as_unset(self) -> None:
        blank = Settings(
            secret_key="x" * 40,
            database_url="postgresql+psycopg://u:p@db:5432/mealbot",
            ad_results_token="  ",
        )
        assert blank.ad_results_token is None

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
        resp = await unauthed_client.get("/api/feed/ads", headers=headers)
        assert resp.status_code == 401
        assert resp.headers["www-authenticate"] == "Bearer"
        assert TOKEN not in resp.text

    @pytest.mark.usefixtures("token_set")
    async def test_a_non_ascii_token_is_a_401_not_a_crash(
        self, unauthed_client: AsyncClient
    ) -> None:
        # compare_digest refuses non-ASCII str; the gate compares bytes.
        headers = {b"Authorization": "Bearer čžř".encode()}
        resp = await unauthed_client.get("/api/feed/ads", headers=headers)
        assert resp.status_code == 401

    @pytest.mark.usefixtures("token_set")
    async def test_the_right_token_opens_it(self, unauthed_client: AsyncClient) -> None:
        resp = await unauthed_client.get("/api/feed/ads", headers=AUTH)
        assert resp.status_code == 200
        lower = await unauthed_client.get(
            "/api/feed/ads", headers={"Authorization": f"bearer {TOKEN}"}
        )
        assert lower.status_code == 200

    @pytest.mark.usefixtures("token_set")
    async def test_an_admin_cookie_is_not_a_key(self, client: AsyncClient) -> None:
        # `client` is signed in; the feed asks for the token regardless.
        resp = await client.get("/api/feed/ads")
        assert resp.status_code == 401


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
        resp = await limited.get("/api/feed/ads", headers={"Authorization": "Bearer guess"})
        assert resp.status_code == 401
    # The limit runs before the token check, so even the right token now waits.
    assert (await limited.get("/api/feed/ads", headers=AUTH)).status_code == 429


@pytest.mark.usefixtures("token_set")
class TestCounts:
    async def test_counts_per_tag_inside_the_range(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        db_session.add_all(
            [
                _request("r1@x.com", "120001"),
                _request("r2@x.com", "120001", days_ago=2),
                _request("r3@x.com", "120002"),
                _request("r4@x.com", None),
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
            f"/api/feed/ads?since={since}&until={TODAY.isoformat()}", headers=AUTH
        )
        assert resp.status_code == 200
        assert resp.json() == {
            "since": since,
            "until": TODAY.isoformat(),
            "ads": [
                {"ad": "120001", "access_requests": 2, "signups": 1},
                {"ad": "120002", "access_requests": 1, "signups": 0},
                {"ad": "120003", "access_requests": 0, "signups": 1},
            ],
        }

    async def test_until_is_a_whole_utc_day(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        day = TODAY - timedelta(days=5)
        edge = datetime.combine(day, datetime.max.time(), UTC)
        db_session.add_all(
            [
                AccessRequest(
                    email="late@x.com", normalized_email="late@x.com",
                    utm_content="9", created_at=edge,
                ),
                AccessRequest(
                    email="next@x.com", normalized_email="next@x.com",
                    utm_content="9", created_at=edge + timedelta(microseconds=1),
                ),
            ]
        )
        await db_session.flush()
        resp = await unauthed_client.get(
            f"/api/feed/ads?since={day.isoformat()}&until={day.isoformat()}", headers=AUTH
        )
        assert resp.json()["ads"] == [{"ad": "9", "access_requests": 1, "signups": 0}]

    async def test_nothing_personal_leaves(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        people = [_request("jana.novakova@example.com", "120001")]
        # Whatever someone types into utm_content: an email, a name, a script.
        for i, typed in enumerate(
            ["petr@example.com", "Petr Svoboda", "<script>", "x" * 65, "120001\n"]
        ):
            people.append(_request(f"t{i}@x.com", typed))
        user = _user("karel.dvorak@example.com", "120001")
        db_session.add_all([*people, user])
        await db_session.flush()

        resp = await unauthed_client.get("/api/feed/ads", headers=AUTH)
        body = resp.json()
        assert set(body) == {"since", "until", "ads"}
        assert all(set(row) == {"ad", "access_requests", "signups"} for row in body["ads"])
        assert body["ads"] == [
            {"ad": "other", "access_requests": 5, "signups": 0},
            {"ad": "120001", "access_requests": 1, "signups": 1},
        ]
        for secret in ("@", "novakova", "dvorak", "Petr", "script", "hello from"):
            assert secret not in resp.text

    async def test_a_flood_of_tags_stays_bounded(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        db_session.add_all(
            [_request(f"f{i}@x.com", f"tag{i:03}") for i in range(MAX_ADS + 20)]
            + [_request("big1@x.com", "120001"), _request("big2@x.com", "120001")]
        )
        await db_session.flush()
        ads = (await unauthed_client.get("/api/feed/ads", headers=AUTH)).json()["ads"]
        assert len(ads) == MAX_ADS
        assert ads[0] == {"ad": "120001", "access_requests": 2, "signups": 0}
        assert ads[-1]["ad"] == "other"
        assert sum(a["access_requests"] for a in ads) == MAX_ADS + 22

    async def test_the_range_is_bounded(self, unauthed_client: AsyncClient) -> None:
        too_long = (TODAY - timedelta(days=400)).isoformat()
        resp = await unauthed_client.get(f"/api/feed/ads?since={too_long}", headers=AUTH)
        assert resp.status_code == 422
