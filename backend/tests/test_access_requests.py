"""Access requests: public intake + admin triage.

The public endpoint is the app's only open write of free text, so the emphasis
here is on the two properties that make it safe to expose: it never discloses
whether an address has an account, and one address can't flood the queue.
"""
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.models.db_models import AccessRequest, AdminAuditLog, User
from app.services.access_request import (
    CLOSED_RETENTION_DAYS,
    alert_html,
    submit_access_request,
    sweep_closed_access_requests,
)

ENDPOINT = "/api/access-requests"
NEUTRAL = "Thanks — we've got your request and will be in touch by email."

# pg_locks is CLUSTER-wide, not per-database. The `database = ...` filter is
# load-bearing under `pytest -n auto`: each xdist worker gets its own database
# but they share one Postgres cluster, so without it a sibling worker holding
# the SAME advisory key makes this count non-deterministic. Observed flaking
# roughly one run in three before the filter was added.
_ADVISORY_LOCK_COUNT_SQL = (
    "SELECT count(*) FROM pg_locks "
    "WHERE locktype = 'advisory' AND objid = :key "
    "AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"
)


async def _make_admin(db_session: AsyncSession, test_user: User) -> None:
    test_user.is_admin = True
    db_session.add(test_user)
    await db_session.flush()


async def _rows(db_session: AsyncSession) -> list[AccessRequest]:
    return list((await db_session.execute(select(AccessRequest))).scalars().all())


class TestPublicSubmit:
    async def test_stores_the_first_touch_tags_cleaned_like_a_signup(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # While registration is closed this is the only conversion an ad
        # campaign has, so it records what a signup records, cleaned the same.
        resp = await unauthed_client.post(
            ENDPOINT,
            json={
                "email": "ad@example.com",
                "utm_source": " Meta ",
                "utm_medium": ["not", "a", "string"],
                "utm_campaign": "MB-W49",
                "utm_content": "c" * 300,
                "referrer": "https://Example.com/Post?fbclid=IwAR0abc",
            },
        )
        assert resp.status_code == 201
        row = (await _rows(db_session))[0]
        assert row.utm_source == "meta"
        assert row.utm_medium is None
        assert row.utm_campaign == "mb-w49"
        assert row.utm_content == "c" * 200
        assert row.referrer == "https://example.com"  # origin only, no click id

    async def test_a_tag_that_lengthens_when_lowercased_still_fits_its_column(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # "İ" lower-cases to two code points; truncating before lower-casing
        # overflowed VARCHAR(200) and 500ed this unauthenticated endpoint.
        resp = await unauthed_client.post(
            ENDPOINT, json={"email": "i@example.com", "utm_source": "İ" * 300}
        )
        assert resp.status_code == 201
        assert len((await _rows(db_session))[0].utm_source or "") == 200

    async def test_a_referrer_with_a_bad_port_is_dropped_not_a_422(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # urllib's .port raises on these; it must not reject the request.
        for n, ref in enumerate(("http://a.com:99999/x", "http://a.com:abc")):
            resp = await unauthed_client.post(
                ENDPOINT, json={"email": f"port{n}@example.com", "referrer": ref}
            )
            assert resp.status_code == 201, ref
        assert [r.referrer for r in await _rows(db_session)] == [None, None]

    async def test_tags_are_optional(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        resp = await unauthed_client.post(ENDPOINT, json={"email": "plain@example.com"})
        assert resp.status_code == 201
        row = (await _rows(db_session))[0]
        assert (row.utm_source, row.utm_campaign, row.utm_content, row.referrer) == (
            None, None, None, None,
        )

    async def test_a_repeat_request_does_not_rewrite_the_stored_tags(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # Same rule as the message: an unauthenticated caller must not be able
        # to re-credit a queued request to another campaign.
        await unauthed_client.post(ENDPOINT, json={"email": "t@example.com", "utm_campaign": "first"})
        await unauthed_client.post(ENDPOINT, json={"email": "t@example.com", "utm_campaign": "second"})
        rows = await _rows(db_session)
        assert [r.utm_campaign for r in rows] == ["first"]

    async def test_stores_the_request_and_acknowledges(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        resp = await unauthed_client.post(
            ENDPOINT, json={"email": "Alice@Example.com", "message": "please let me in"}
        )
        assert resp.status_code == 201
        assert resp.json()["message"] == NEUTRAL

        rows = await _rows(db_session)
        assert len(rows) == 1
        # Stored close to as-typed for contact (EmailStr lowercases the DOMAIN
        # but preserves local-part case), and fully normalized for dedup.
        assert rows[0].email == "Alice@example.com"
        assert rows[0].normalized_email == "alice@example.com"
        assert rows[0].status == "pending"

    async def test_message_is_optional(self, unauthed_client: AsyncClient, db_session: AsyncSession) -> None:
        resp = await unauthed_client.post(ENDPOINT, json={"email": "b@example.com"})
        assert resp.status_code == 201
        assert (await _rows(db_session))[0].message == ""

    async def test_whitespace_only_message_stores_empty(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        resp = await unauthed_client.post(
            ENDPOINT, json={"email": "c@example.com", "message": "   \n  "}
        )
        assert resp.status_code == 201
        assert (await _rows(db_session))[0].message == ""

    async def test_a_second_request_from_the_same_address_does_not_queue_twice(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # Otherwise one mailbox can flood the admin queue; the rate limit alone
        # only slows that down.
        await unauthed_client.post(ENDPOINT, json={"email": "dup@example.com", "message": "one"})
        resp = await unauthed_client.post(
            ENDPOINT, json={"email": "dup@example.com", "message": "two"}
        )
        assert resp.status_code == 201
        assert resp.json()["message"] == NEUTRAL  # identical answer

        rows = await _rows(db_session)
        assert len(rows) == 1
        # The queued row keeps what was said FIRST — an unauthenticated caller
        # must not be able to rewrite a row already sitting in the admin queue.
        assert rows[0].message == "one"

    async def test_plus_tagged_and_dotted_gmail_dedupe_to_one_request(
        self, unauthed_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        await unauthed_client.post(ENDPOINT, json={"email": "far.mer+a@gmail.com"})
        await unauthed_client.post(ENDPOINT, json={"email": "farmer+b@gmail.com"})
        assert len(await _rows(db_session)) == 1

    async def test_an_address_that_already_has_an_account_gets_the_SAME_answer(
        self, unauthed_client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The endpoint must not become an account-existence oracle.
        resp = await unauthed_client.post(ENDPOINT, json={"email": test_user.email})
        assert resp.status_code == 201
        assert resp.json()["message"] == NEUTRAL

    async def test_rejects_a_malformed_email(self, unauthed_client: AsyncClient) -> None:
        resp = await unauthed_client.post(ENDPOINT, json={"email": "not-an-email"})
        assert resp.status_code == 422

    async def test_rejects_an_over_long_message(self, unauthed_client: AsyncClient) -> None:
        resp = await unauthed_client.post(
            ENDPOINT, json={"email": "d@example.com", "message": "x" * 2001}
        )
        assert resp.status_code == 422

    async def test_rejects_a_malformed_json_body_with_422_not_500(
        self, unauthed_client: AsyncClient
    ) -> None:
        # An unauthenticated endpoint must not turn a bad body into a 500 with
        # a traceback in the logs.
        resp = await unauthed_client.post(
            ENDPOINT, content=b"{not json", headers={"Content-Type": "application/json"}
        )
        assert resp.status_code == 422

    async def test_one_pending_per_address_is_enforced_by_the_DATABASE(
        self, db_session: AsyncSession
    ) -> None:
        # The service pre-check is only the fast path; a partial unique index
        # (WHERE status='pending') is what makes this race-free on an endpoint
        # anyone can call. Insert straight past the service to prove the
        # constraint exists rather than trusting the check.
        from sqlalchemy.exc import IntegrityError

        db_session.add(
            AccessRequest(email="race@example.com", normalized_email="race@example.com")
        )
        await db_session.flush()
        db_session.add(
            AccessRequest(email="race@example.com", normalized_email="race@example.com")
        )
        with pytest.raises(IntegrityError):
            await db_session.flush()
        await db_session.rollback()

    async def test_is_csrf_exempt(self) -> None:
        from app.core.csrf import _CSRF_EXEMPT_PATHS

        # An anonymous visitor has never had a session, so there is no CSRF
        # cookie to double-submit.
        assert ENDPOINT in _CSRF_EXEMPT_PATHS


class TestOperatorAlert:
    """The alert is throttled to the empty→non-empty queue transition.

    Per-request alerts would be an outbound-mail lever for anyone: addresses
    are free and unverified, and the Resend key is SHARED with password-reset
    mail, so draining its quota silently breaks account recovery. Bounding
    alerts to queue-clearings ties the volume to the OPERATOR's actions.
    """

    @pytest.fixture
    def sent(self, monkeypatch: pytest.MonkeyPatch) -> list[str]:
        captured: list[str] = []

        async def _fake_send(subject: str, html: str) -> bool:
            captured.append(subject)
            return True

        monkeypatch.setattr("app.services.access_request.send_email", _fake_send)
        return captured

    async def test_alerts_on_the_first_request(
        self, unauthed_client: AsyncClient, sent: list[str]
    ) -> None:
        await unauthed_client.post(ENDPOINT, json={"email": "alert@example.com"})
        assert len(sent) == 1

    async def test_a_duplicate_submit_does_not_re_ping_the_operator(
        self, unauthed_client: AsyncClient, sent: list[str]
    ) -> None:
        await unauthed_client.post(ENDPOINT, json={"email": "alert@example.com"})
        await unauthed_client.post(ENDPOINT, json={"email": "alert@example.com"})
        assert len(sent) == 1

    async def test_MANY_DISTINCT_addresses_send_only_ONE_alert(
        self, unauthed_client: AsyncClient, sent: list[str]
    ) -> None:
        # The flood case: distinct addresses are free, so without this throttle
        # each one would be an outbound send on the key password reset shares.
        for i in range(12):
            await unauthed_client.post(ENDPOINT, json={"email": f"flood{i}@example.com"})
        assert len(sent) == 1

    async def test_submit_takes_an_advisory_lock_serializing_the_empty_check(
        self, db_session: AsyncSession
    ) -> None:
        """The sequential flood test can't catch the concurrent case.

        There, each request fully commits before the next one reads. Two
        DIFFERENT new addresses arriving at the same instant on an empty queue
        would both read "empty" and both alert — unless the read+insert is
        serialized. True concurrency can't be exercised here (the harness pins
        every test to ONE connection inside a rolled-back transaction, so a
        second real session would see none of this data), so assert the
        mechanism instead: the advisory lock is actually held by this
        transaction after a submit. That is what makes the check-then-insert
        safe, and it's the part that would silently regress if removed.
        """
        from sqlalchemy import text as sql_text

        from app.services.access_request import _SUBMIT_LOCK_KEY

        async def locks_held() -> int:
            return int(
                (
                    await db_session.execute(sql_text(_ADVISORY_LOCK_COUNT_SQL),
                                             {"key": _SUBMIT_LOCK_KEY})
                ).scalar_one()
            )

        assert await locks_held() == 0
        await submit_access_request(db_session, email="lock@example.com", message="")
        assert await locks_held() == 1

    async def test_alerts_again_once_the_operator_has_cleared_the_queue(
        self,
        client: AsyncClient,
        unauthed_client: AsyncClient,
        test_user: User,
        db_session: AsyncSession,
        sent: list[str],
    ) -> None:
        # Bounded by the operator's actions, not the caller's: emptying the
        # queue re-arms exactly one alert.
        await _make_admin(db_session, test_user)
        await unauthed_client.post(ENDPOINT, json={"email": "first@example.com"})
        assert len(sent) == 1

        first = (await _rows(db_session))[0]
        await client.patch(
            f"/api/admin/access-requests/{first.id}", json={"status": "handled"}
        )

        await unauthed_client.post(ENDPOINT, json={"email": "second@example.com"})
        assert len(sent) == 2

    def test_alert_html_escapes_both_attacker_controlled_values(self) -> None:
        html = alert_html('a"<script>@x.com', "<img src=x onerror=alert(1)>")
        assert "<script>" not in html
        assert "<img" not in html
        assert "&lt;script&gt;" in html

    def test_alert_html_handles_an_empty_message(self) -> None:
        assert "(no message)" in alert_html("a@b.com", "")


class TestAdminQueue:
    async def test_requires_admin(self, client: AsyncClient, test_user: User) -> None:
        assert (await client.get("/api/admin/access-requests")).status_code == 403

    async def test_lists_newest_first_with_pending_count(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _make_admin(db_session, test_user)
        for i, email in enumerate(["one@example.com", "two@example.com"]):
            await submit_access_request(
                db_session,
                email=email,
                message=f"m{i}",
                now=datetime(2026, 7, 1 + i, tzinfo=UTC),
            )
        await db_session.flush()

        body = (await client.get("/api/admin/access-requests")).json()
        assert [r["email"] for r in body["requests"]] == ["two@example.com", "one@example.com"]
        assert body["pending_count"] == 2

    async def test_flags_requests_whose_address_already_has_an_account(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _make_admin(db_session, test_user)
        await submit_access_request(db_session, email=test_user.email, message="")
        await submit_access_request(db_session, email="stranger@example.com", message="")
        await db_session.flush()

        by_email = {
            r["email"]: r for r in (await client.get("/api/admin/access-requests")).json()["requests"]
        }
        assert by_email[test_user.email]["has_account"] is True
        assert by_email["stranger@example.com"]["has_account"] is False

    async def test_filters_by_status(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _make_admin(db_session, test_user)
        req = (await submit_access_request(db_session, email="f@example.com", message="")).stored
        await db_session.flush()
        assert req is not None
        await client.patch(f"/api/admin/access-requests/{req.id}", json={"status": "handled"})

        pending = (await client.get("/api/admin/access-requests?status=pending")).json()
        handled = (await client.get("/api/admin/access-requests?status=handled")).json()
        assert pending["requests"] == []
        assert len(handled["requests"]) == 1
        assert pending["pending_count"] == 0

    async def test_handling_stamps_and_audits(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _make_admin(db_session, test_user)
        req = (await submit_access_request(db_session, email="h@example.com", message="")).stored
        await db_session.flush()
        assert req is not None

        resp = await client.patch(
            f"/api/admin/access-requests/{req.id}", json={"status": "handled"}
        )
        assert resp.status_code == 200
        assert resp.json()["status"] == "handled"
        assert resp.json()["handled_at"] is not None

        actions = [
            a.action
            for a in (await db_session.execute(select(AdminAuditLog))).scalars().all()
        ]
        assert "access_request.handled" in actions

    async def test_re_applying_the_same_status_does_not_re_stamp_who_handled_it(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # Overwriting handled_at/handled_by would erase the record of who
        # actually closed it out.
        await _make_admin(db_session, test_user)
        req = (await submit_access_request(db_session, email="stamp@example.com", message="")).stored
        await db_session.flush()
        assert req is not None
        url = f"/api/admin/access-requests/{req.id}"

        first = (await client.patch(url, json={"status": "handled"})).json()
        second = (await client.patch(url, json={"status": "handled"})).json()
        assert first["handled_at"] == second["handled_at"]

    async def test_re_applying_the_same_status_is_idempotent(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _make_admin(db_session, test_user)
        req = (await submit_access_request(db_session, email="i@example.com", message="")).stored
        await db_session.flush()
        assert req is not None
        url = f"/api/admin/access-requests/{req.id}"
        assert (await client.patch(url, json={"status": "dismissed"})).status_code == 200
        assert (await client.patch(url, json={"status": "dismissed"})).status_code == 200

    async def test_cannot_dismiss_something_already_handled(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # "handled" records that an invite actually went out — a later dismiss
        # must not silently overwrite that.
        await _make_admin(db_session, test_user)
        req = (await submit_access_request(db_session, email="j@example.com", message="")).stored
        await db_session.flush()
        assert req is not None
        url = f"/api/admin/access-requests/{req.id}"
        await client.patch(url, json={"status": "handled"})
        assert (await client.patch(url, json={"status": "dismissed"})).status_code == 409

    async def test_rejects_an_unknown_status(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _make_admin(db_session, test_user)
        req = (await submit_access_request(db_session, email="k@example.com", message="")).stored
        await db_session.flush()
        assert req is not None
        resp = await client.patch(
            f"/api/admin/access-requests/{req.id}", json={"status": "pending"}
        )
        assert resp.status_code == 422

    async def test_404_on_a_missing_request(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _make_admin(db_session, test_user)
        assert (
            await client.patch("/api/admin/access-requests/9999", json={"status": "handled"})
        ).status_code == 404

    async def test_closing_one_out_frees_the_address_to_ask_again(
        self, client: AsyncClient, unauthed_client: AsyncClient, test_user: User,
        db_session: AsyncSession,
    ) -> None:
        # The dedup is one-PENDING-per-address, not one-ever: a dismissal must
        # not permanently bar someone from requesting access.
        await _make_admin(db_session, test_user)
        await unauthed_client.post(ENDPOINT, json={"email": "again@example.com"})
        first = (await _rows(db_session))[0]
        await client.patch(
            f"/api/admin/access-requests/{first.id}", json={"status": "dismissed"}
        )

        await unauthed_client.post(ENDPOINT, json={"email": "again@example.com"})
        assert len(await _rows(db_session)) == 2


class TestAdminDelete:
    async def test_requires_admin(self, client: AsyncClient, test_user: User) -> None:
        assert (await client.delete("/api/admin/access-requests/1")).status_code == 403

    async def test_erases_the_row_and_audits_without_the_address(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # GDPR erasure has to actually remove the third party's data, not just
        # flip a status — and the audit trail must not re-store the address.
        await _make_admin(db_session, test_user)
        req = (await submit_access_request(db_session, email="erase@example.com", message="secret")).stored
        await db_session.flush()
        assert req is not None

        resp = await client.delete(f"/api/admin/access-requests/{req.id}")
        assert resp.status_code == 204
        assert await _rows(db_session) == []

        logs = (await db_session.execute(select(AdminAuditLog))).scalars().all()
        deletion = [a for a in logs if a.action == "access_request.delete"]
        assert len(deletion) == 1
        assert "erase@example.com" not in str(deletion[0].detail)

    async def test_404_on_a_missing_request(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _make_admin(db_session, test_user)
        assert (await client.delete("/api/admin/access-requests/9999")).status_code == 404


class TestRetentionSweep:
    """The privacy policy promises closed requests go 30 days after we deal
    with them (Q51); this is the job that keeps the promise."""

    NOW = datetime(2026, 12, 31, 6, 0, tzinfo=UTC)

    async def _add(
        self,
        db_session: AsyncSession,
        email: str,
        status: str,
        handled_days_ago: float | None,
        created_days_ago: float = 90,
    ) -> None:
        db_session.add(AccessRequest(
            email=email,
            normalized_email=email,
            status=status,
            created_at=self.NOW - timedelta(days=created_days_ago),
            handled_at=(
                None if handled_days_ago is None
                else self.NOW - timedelta(days=handled_days_ago)
            ),
        ))
        await db_session.flush()

    async def test_deletes_only_requests_closed_longer_than_the_window(
        self, db_session: AsyncSession
    ) -> None:
        assert CLOSED_RETENTION_DAYS == 30  # the number both privacy pages print
        await self._add(db_session, "old-handled@x.com", "handled", 31)
        await self._add(db_session, "old-dismissed@x.com", "dismissed", 30)
        await self._add(db_session, "recent@x.com", "handled", 29)
        await self._add(db_session, "waiting@x.com", "pending", None, created_days_ago=400)

        assert await sweep_closed_access_requests(db_session, self.NOW) == 2
        left = sorted(r.email for r in await _rows(db_session))
        # A pending request is never swept, however old: it still waits for us.
        assert left == ["recent@x.com", "waiting@x.com"]

    async def test_a_closed_row_without_handled_at_falls_back_to_created_at(
        self, db_session: AsyncSession
    ) -> None:
        # handled_at is stamped on every move out of pending; a row without it
        # is an anomaly that must not be kept forever.
        await self._add(db_session, "anomaly@x.com", "dismissed", None, created_days_ago=31)
        await self._add(db_session, "anomaly-new@x.com", "dismissed", None, created_days_ago=5)
        assert await sweep_closed_access_requests(db_session, self.NOW) == 1
        assert [r.email for r in await _rows(db_session)] == ["anomaly-new@x.com"]

    async def test_is_idempotent(self, db_session: AsyncSession) -> None:
        await self._add(db_session, "old@x.com", "handled", 60)
        assert await sweep_closed_access_requests(db_session, self.NOW) == 1
        assert await sweep_closed_access_requests(db_session, self.NOW) == 0
