"""GET /api/admin/stats/ads: per-ad money, judged on money (owner, Q62).

Builds real rows (access requests, users, sales, refunds, LLM usage) and
asserts the aggregation, including what must stay OUT: money after the
window, a cohort too young to judge, demo users and untagged users.
"""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.email_normalize import normalize_email
from app.core.security import get_password_hash
from app.models.db_models import AccessRequest, LlmUsage, SaleRecord, SaleRefund, User
from app.services.llm_cost import cost_of
from tests.conftest import TEST_PASSWORD

NOW = datetime.now(UTC)


async def _admin(db_session: AsyncSession, test_user: User) -> None:
    test_user.is_admin = True
    db_session.add(test_user)
    await db_session.flush()


async def _user(
    db_session: AsyncSession,
    email: str,
    *,
    ad: str | None,
    days_ago: int,
    trial: bool = False,
    is_demo: bool = False,
) -> int:
    u = User(
        email=email,
        normalized_email=normalize_email(email),
        hashed_password=get_password_hash(TEST_PASSWORD),
        signup_utm_content=ad,
        is_demo=is_demo,
        created_at=NOW - timedelta(days=days_ago),
        stripe_subscription_id=f"sub_{email}" if trial else None,
    )
    db_session.add(u)
    await db_session.flush()
    assert u.id is not None
    return u.id


def _request(email: str, ad: str | None) -> AccessRequest:
    return AccessRequest(email=email, normalized_email=normalize_email(email), utm_content=ad)


def _sale(uid: int, invoice: str, cents: int, at: datetime) -> SaleRecord:
    return SaleRecord(
        stripe_invoice_id=invoice, user_id=uid, amount_cents=cents, currency="eur", occurred_at=at
    )


def _usage(uid: int, at: datetime) -> LlmUsage:
    return LlmUsage(
        user_id=uid,
        surface="meal_plan",
        provider="gemini",
        model="gemini-2.5-flash",
        prompt_tokens=10_000,
        completion_tokens=2_000,
        total_tokens=14_000,
        created_at=at,
    )


class TestAdsGate:
    async def test_non_admin_gets_403(
        self, client: AsyncClient, auth_headers: dict[str, str]
    ) -> None:
        resp = await client.get("/api/admin/stats/ads", headers=auth_headers)
        assert resp.status_code == 403

    async def test_window_is_bounded(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        await _admin(db_session, test_user)
        resp = await client.get("/api/admin/stats/ads?window_days=0", headers=auth_headers)
        assert resp.status_code == 422


class TestAdsMoney:
    async def test_counts_and_money_inside_the_window_only(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        await _admin(db_session, test_user)
        old = await _user(db_session, "old@x.com", ad="a1", days_ago=70, trial=True)
        signed = NOW - timedelta(days=70)
        young = await _user(db_session, "young@x.com", ad="a1", days_ago=5, trial=True)
        await _user(db_session, "demo@x.com", ad="a1", days_ago=70, is_demo=True)
        untagged = await _user(db_session, "plain@x.com", ad=None, days_ago=70)
        db_session.add_all(
            [
                _request("r1@x.com", "a1"),
                _request("r2@x.com", "a1"),
                _request("r3@x.com", "a2"),
                _request("r4@x.com", None),
                # Inside old's first 60 days: counted.
                _sale(old, "inv_in", 1000, signed + timedelta(days=10)),
                _usage(old, signed + timedelta(days=5)),
                # After the window: not counted.
                _sale(old, "inv_late", 500, signed + timedelta(days=65)),
                _usage(old, signed + timedelta(days=61)),
                # Too young to judge, and untagged: never in the money.
                _sale(young, "inv_young", 700, NOW - timedelta(days=1)),
                _sale(untagged, "inv_plain", 900, NOW - timedelta(days=60)),
            ]
        )
        await db_session.flush()
        db_session.add(
            SaleRefund(
                stripe_refund_id="re_in",
                stripe_invoice_id="inv_in",
                amount_cents=200,
                currency="eur",
                status="succeeded",
                occurred_at=signed + timedelta(days=20),
            )
        )
        await db_session.flush()

        resp = await client.get("/api/admin/stats/ads", headers=auth_headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["window_days"] == 60
        assert [a["ad"] for a in body["ads"]] == ["a1", "a2"]
        a1, a2 = body["ads"]
        ai = cost_of(10_000, 14_000, "gemini", "gemini-2.5-flash")
        assert ai > 0
        assert a1 == {
            "ad": "a1",
            "access_requests": 2,
            "signups": 2,
            "trials": 2,
            "judged": 1,
            "paid_eur": 10.0,
            "refunded_eur": 2.0,
            "ai_cost_eur": round(ai, 4),
            "net_eur": round(8.0 - ai, 4),
        }
        assert a2["access_requests"] == 1
        assert a2["signups"] == 0
        assert a2["net_eur"] == 0.0

    async def test_refunds_follow_their_sale_and_only_count_money_that_went_back(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        await _admin(db_session, test_user)
        uid = await _user(db_session, "u@x.com", ad="a1", days_ago=100)
        signed = NOW - timedelta(days=100)
        db_session.add_all(
            [
                _sale(uid, "inv_early", 1000, signed + timedelta(days=10)),
                _sale(uid, "inv_failed", 1000, signed + timedelta(days=20)),
                _sale(uid, "inv_late", 1000, signed + timedelta(days=70)),
            ]
        )
        await db_session.flush()

        def refund(rid: str, invoice: str, cents: int, day: int, status: str) -> SaleRefund:
            return SaleRefund(
                stripe_refund_id=rid,
                stripe_invoice_id=invoice,
                amount_cents=cents,
                currency="eur",
                status=status,
                occurred_at=signed + timedelta(days=day),
            )

        db_session.add_all(
            [
                # An in-window payment refunded after the window: nets out.
                refund("re_after", "inv_early", 300, 80, "succeeded"),
                # No money went back: never nets out.
                refund("re_failed", "inv_failed", 1000, 25, "failed"),
                refund("re_canceled", "inv_failed", 1000, 26, "canceled"),
                # Refund of a payment that never counted: stays out too.
                refund("re_late", "inv_late", 1000, 75, "succeeded"),
            ]
        )
        await db_session.flush()

        resp = await client.get("/api/admin/stats/ads", headers=auth_headers)
        (a1,) = resp.json()["ads"]
        assert (a1["paid_eur"], a1["refunded_eur"], a1["net_eur"]) == (20.0, 3.0, 17.0)

    async def test_a_longer_window_waits_for_older_signups(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        await _admin(db_session, test_user)
        uid = await _user(db_session, "u@x.com", ad="a1", days_ago=70)
        db_session.add(_sale(uid, "inv", 1000, NOW - timedelta(days=60)))
        await db_session.flush()

        resp = await client.get("/api/admin/stats/ads?window_days=90", headers=auth_headers)
        (a1,) = resp.json()["ads"]
        assert (a1["signups"], a1["judged"], a1["paid_eur"]) == (1, 0, 0.0)

    async def test_many_tags_fold_into_other(
        self,
        client: AsyncClient,
        auth_headers: dict[str, str],
        db_session: AsyncSession,
        test_user: User,
    ) -> None:
        await _admin(db_session, test_user)
        db_session.add_all([_request(f"r{i}@x.com", f"ad{i}") for i in range(5)])
        await db_session.flush()

        with patch("app.services.ad_money.MAX_ADS", 3):
            resp = await client.get("/api/admin/stats/ads", headers=auth_headers)
        ads = resp.json()["ads"]
        assert [a["ad"] for a in ads] == ["ad0", "ad1", "other"]
        assert ads[-1]["access_requests"] == 3
