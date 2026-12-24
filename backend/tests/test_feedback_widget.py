"""The feedback widget's backend: who may send feedback, and where on the screen
a report was made.

* ``is_paying`` / ``may_send_feedback``: the FEEDBACK_AUDIENCE switch. "paying"
  lets in active subscriptions, comped testers and admins, never a free trial.
* ``context``: bounded on the way in, stored, re-validated on every read (admin
  detail, export, ticket), and fenced in the ticket so no value renders as
  markdown or pings anyone.
"""

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.config import settings
from app.models.db_models import FeedbackReport, User
from app.models.feedback_schemas import FeedbackContext, parse_context
from app.services import feedback_ticket
from app.services.feedback_intake import may_send_feedback
from app.services.stripe_service import access_in, is_paying

_GOOD = {"kind": "bug", "message": "The lock button does nothing on the second day."}
_CONTEXT: dict[str, Any] = {
    "heading": "Your meal plan",
    "element": {"tag": "button", "description": 'button "Lock"',
                "selector": "article[data-meal] > div > button"},
    "area": {"x": 12.5, "y": 300, "width": 80, "height": 44},
    "viewport_width": 390,
    "viewport_height": 844,
    "language": "cs",
    "app_version": "8e66049",
    "errors": ["TypeError: x is undefined"],
}


@pytest.fixture(autouse=True)
def _triage_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "feedback_llm_triage_enabled", False)


def _user(**kw: Any) -> User:
    base: dict[str, Any] = {"email": "x@example.com", "hashed_password": "x"}
    return User(**(base | kw))


def _may(user: User, *members: User) -> bool:
    return may_send_feedback(user, access_in(user, [user, *members]))


class TestIsPaying:
    @pytest.mark.parametrize(
        ("fields", "paying"),
        [
            ({"subscription_status": "active"}, True),
            ({"subscription_status": "trialing"}, False),  # entitled, but paid nothing
            ({"subscription_status": "past_due"}, False),  # a charge that failed
            ({"subscription_status": "canceled"}, False),
            ({"subscription_status": "none"}, False),
            ({"subscription_status": "none", "is_comped": True}, True),
            ({"subscription_status": "none", "is_admin": True}, True),
            ({"subscription_status": "trialing", "is_demo": True}, False),
        ],
    )
    def test_with_billing_on(
        self, monkeypatch: pytest.MonkeyPatch, fields: dict[str, Any], paying: bool
    ) -> None:
        monkeypatch.setattr(settings, "billing_enabled", True)
        assert is_paying(_user(**fields)) is paying

    def test_billing_off_counts_everyone(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(settings, "billing_enabled", False)
        assert is_paying(_user(subscription_status="none"))


class TestMaySendFeedback:
    def test_registered_lets_in_a_trial(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(settings, "billing_enabled", True)
        monkeypatch.setattr(settings, "feedback_audience", "registered")
        assert _may(_user(subscription_status="trialing"))
        assert _may(_user(subscription_status="none"))

    def test_paying_shuts_out_a_trial_only(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(settings, "billing_enabled", True)
        monkeypatch.setattr(settings, "feedback_audience", "paying")
        assert not _may(_user(subscription_status="trialing"))
        assert _may(_user(subscription_status="active"))
        assert _may(_user(subscription_status="none", is_comped=True))

    def test_demo_never(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(settings, "feedback_audience", "registered")
        assert not _may(_user(is_demo=True))


async def _set(db_session: AsyncSession, user: User, **fields: Any) -> None:
    for name, value in fields.items():
        setattr(user, name, value)
    db_session.add(user)
    await db_session.flush()


class TestEndpointAudience:
    async def test_paying_only_refuses_a_trial_with_its_own_message(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(settings, "billing_enabled", True)
        monkeypatch.setattr(settings, "feedback_audience", "paying")
        await _set(db_session, test_user, subscription_status="trialing")
        resp = await client.post("/api/feedback", json=_GOOD)
        assert resp.status_code == 403
        assert "subscribers" in resp.json()["detail"]
        assert (await db_session.execute(select(FeedbackReport))).first() is None

    async def test_paying_only_accepts_an_active_subscription(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(settings, "billing_enabled", True)
        monkeypatch.setattr(settings, "feedback_audience", "paying")
        await _set(db_session, test_user, subscription_status="active")
        assert (await client.post("/api/feedback", json=_GOOD)).status_code == 201

    async def test_profile_says_whether_the_widget_shows(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(settings, "billing_enabled", True)
        await _set(db_session, test_user, subscription_status="trialing")
        monkeypatch.setattr(settings, "feedback_audience", "registered")
        assert (await client.get("/api/users")).json()["can_send_feedback"] is True
        monkeypatch.setattr(settings, "feedback_audience", "paying")
        assert (await client.get("/api/users")).json()["can_send_feedback"] is False
        monkeypatch.setattr(settings, "feedback_audience", "registered")
        monkeypatch.setattr(settings, "feedback_enabled", False)
        assert (await client.get("/api/users")).json()["can_send_feedback"] is False


class TestContext:
    async def test_stored_and_read_back_as_sent(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        body = _GOOD | {"page": "/app/plan", "context": _CONTEXT}
        assert (await client.post("/api/feedback", json=body)).status_code == 201
        row = (await db_session.execute(select(FeedbackReport))).scalar_one()
        assert row.page == "/app/plan"
        assert parse_context(row.context_json) == FeedbackContext.model_validate(_CONTEXT)

    async def test_without_context_stores_none(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        assert (await client.post("/api/feedback", json=_GOOD)).status_code == 201
        row = (await db_session.execute(select(FeedbackReport))).scalar_one()
        assert row.context_json is None

    @pytest.mark.parametrize(
        "bad",
        [
            _CONTEXT | {"form_values": {"email": "a@b.c"}},  # extra keys refused
            _CONTEXT | {"errors": ["e"] * 6},
            _CONTEXT | {"errors": ["e" * 281]},
            _CONTEXT | {"heading": "h" * 201},
            _CONTEXT | {"element": _CONTEXT["element"] | {"tag": "<script>"}},
            _CONTEXT | {"element": _CONTEXT["element"] | {"selector": "s" * 401}},
            _CONTEXT | {"area": {"x": -1, "y": 0, "width": 1, "height": 1}},
            _CONTEXT | {"language": "de"},
            _CONTEXT | {"app_version": "1.0; rm -rf"},
        ],
    )
    async def test_out_of_bounds_context_is_refused(
        self, client: AsyncClient, db_session: AsyncSession, bad: dict[str, Any]
    ) -> None:
        resp = await client.post("/api/feedback", json=_GOOD | {"context": bad})
        assert resp.status_code == 422
        assert (await db_session.execute(select(FeedbackReport))).first() is None

    async def test_email_addresses_read_off_the_screen_are_masked(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        context = _CONTEXT | {
            "heading": "Logged in as jana.novak+test@example.co.uk",
            "element": _CONTEXT["element"] | {"description": 'text "a@b.cz"',
                                             "selector": 'li[data-member="x.y@mail.com"]'},
            "errors": ["fetch failed for user z@z.io"],
        }
        assert (await client.post("/api/feedback", json=_GOOD | {"context": context})).status_code == 201
        row = (await db_session.execute(select(FeedbackReport))).scalar_one()
        assert row.context_json is not None
        assert "@" not in row.context_json
        stored = parse_context(row.context_json)
        assert stored is not None
        assert stored.heading == "Logged in as •••"
        assert stored.errors == ["fetch failed for user •••"]

    def test_an_unreadable_stored_blob_reads_as_none(self) -> None:
        assert parse_context('{"viewport_width": "wide"}') is None
        assert parse_context("not json") is None
        assert parse_context(None) is None

    async def test_export_carries_it(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        await client.post("/api/feedback", json=_GOOD | {"context": _CONTEXT})
        exported = (await client.get("/api/users/export")).json()["feedback_reports"]
        assert exported[0]["context"]["element"]["description"] == 'button "Lock"'


class TestTicket:
    @staticmethod
    def _report(context: dict[str, Any] | None, page: str | None = "/app/plan") -> FeedbackReport:
        report = FeedbackReport(
            user_id=7, kind="bug", message="Lock does nothing", page=page,
            context_json=FeedbackContext.model_validate(context).model_dump_json()
            if context else None,
        )
        report.id = 42
        return report

    def test_where_block_names_screen_element_and_errors(self) -> None:
        body = feedback_ticket._build_body(self._report(_CONTEXT), None)
        assert "### Where" in body
        assert "screen: /app/plan" in body
        assert 'element: button "Lock"' in body
        assert "selector: button article[data-meal] > div > button" in body
        assert "viewport: 390x844, language cs, version 8e66049" in body
        assert "console: TypeError: x is undefined" in body

    def test_no_value_can_leave_the_fence(self) -> None:
        hostile = _CONTEXT | {
            "heading": "```\n@maintainer **bold**",
            "errors": ["line one\nline two ``` @someone"],
        }
        body = feedback_ticket._build_body(self._report(hostile), None)
        fenced = body.split("```text\n", 1)[1].split("\n```", 1)[0]
        assert "`" not in fenced
        # Line breaks inside a value are folded, so one value is one line.
        assert "section: ''' @maintainer **bold**" in fenced.splitlines()
        assert "console: line one line two ''' @someone" in fenced.splitlines()
        assert body.count("```") == 2

    def test_no_where_block_without_page_or_context(self) -> None:
        assert "### Where" not in feedback_ticket._build_body(self._report(None, page=None), None)
