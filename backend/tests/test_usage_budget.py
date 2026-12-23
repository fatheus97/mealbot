"""Tests for the per-user monthly LLM-cost budget cap.

Covers the cost formula (thinking tokens billed at the output rate), tier/window
resolution, the require_generation_budget enforcement dependency, and the
/usage/me budget block. Enforcement is asserted at the dependency boundary — an
over-budget request is rejected before any generation runs. Ordering (402 before
429) is covered by the existing gating tests in test_billing.py, which now flow
through require_generation_budget.
"""

import logging
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException, Request
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_generation_budget
from app.core.config import LLMProvider, ModelEntry, settings
from app.core.email_normalize import normalize_email
from app.core.error_copy import ERROR_COPY
from app.core.i18n import Locale
from app.models.db_models import LlmUsage, User
from app.models.usage_schemas import BudgetStatus
from app.services import llm_cost, usage_budget
from tests.conftest import TEST_EMAIL, TEST_PASSWORD

#: Every field of the 429's object detail. The frontend reads `code` and
#: `user_detail`; the rest are machine-readable and must not move either.
CAP_DETAIL_KEYS = frozenset(
    {"user_detail", "code", "tier", "cap_eur", "used_eur", "remaining_eur", "reset_at"}
)


def _request(
    *, accept_language: str | None = None, user_locale: Locale | None = None
) -> Request:
    """A bare Request for calling the dependency directly.

    `user_locale` stands in for what get_current_user stamps from
    User.language; the dependency chain is not run when it is called by hand.
    """
    headers = (
        [] if accept_language is None else [(b"accept-language", accept_language.encode())]
    )
    request = Request({"type": "http", "headers": headers})
    if user_locale is not None:
        request.state.locale = user_locale
    return request


def _user(
    *,
    id: int | None = None,
    is_admin: bool = False,
    is_demo: bool = False,
    is_comped: bool = False,
    subscription_status: str = "none",
    current_period_end: datetime | None = None,
) -> User:
    email = "e@example.com"
    u = User(
        id=id,
        email=email,
        normalized_email=normalize_email(email),
        hashed_password="x",
        is_admin=is_admin,
        is_demo=is_demo,
        is_comped=is_comped,
        subscription_status=subscription_status,
        current_period_end=current_period_end,
    )
    if u.id is None:
        u.id = 1
    return u


async def _seed(
    session: AsyncSession,
    user_id: int,
    total_tokens: int,
    *,
    prompt: int = 0,
    created_at: datetime | None = None,
) -> None:
    row = LlmUsage(
        user_id=user_id,
        surface="meal_plan",
        provider="gemini",
        model="gemini-2.5-flash",
        prompt_tokens=prompt,
        completion_tokens=0,
        total_tokens=total_tokens,
    )
    if created_at is not None:
        row.created_at = created_at
    session.add(row)
    await session.flush()


# --------------------------------------------------------------------------- #
# Cost formula
# --------------------------------------------------------------------------- #
def test_cost_bills_thinking_tokens_at_output_rate() -> None:
    # prompt=4000, completion=1500, total=7500 → 2000 "thinking" tokens are hidden
    # in total. The output side must be (total − prompt)=3500, NOT completion.
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash")
    cost = llm_cost.cost_of(4000, 7500, "gemini", "gemini-2.5-flash")
    expected = 4000 * rate.input_eur_per_token + 3500 * rate.output_eur_per_token
    assert cost == pytest.approx(expected)
    # Charging completion (1500) alone would undercount — regression guard.
    undercount = 4000 * rate.input_eur_per_token + 1500 * rate.output_eur_per_token
    assert cost > undercount


def test_cost_unknown_model_falls_back_to_the_flash_rate() -> None:
    flash_out = llm_cost.MODEL_COST_RATES[("gemini", "gemini-2.5-flash")].output_eur_per_token
    cost = llm_cost.cost_of(0, 1_000_000, "acme", "mystery-model")
    assert cost == pytest.approx(1_000_000 * flash_out)
    assert cost > 0.0  # never free on config drift


def test_the_prod_chain_alias_has_its_own_rate() -> None:
    # gemini-flash-lite-latest has been in the prod chain since 2026-10-30.
    # Without its own entry it is billed at the fallback rate (2.5 Flash's),
    # which matches its price only by coincidence.
    rate = llm_cost.rate_for("gemini", "gemini-flash-lite-latest")
    assert rate is llm_cost.MODEL_COST_RATES[("gemini", "gemini-flash-lite-latest")]


def test_the_pinned_prod_primary_has_its_own_rate() -> None:
    # gemini-3.5-flash-lite leads the prod chain since 2026-10-31. Billed at the
    # fallback rate it would be overcharged the moment a dearer model is added.
    rate = llm_cost.rate_for("gemini", "gemini-3.5-flash-lite")
    assert rate is llm_cost.MODEL_COST_RATES[("gemini", "gemini-3.5-flash-lite")]


def test_a_retired_models_rows_keep_their_price() -> None:
    # gemini-flash-latest served users until 2026-10-30 and has no row. Its rows
    # still count toward this month's cap, so they must not be re-priced at the
    # dearest model in the table (Opus, eval-only) just because it is there.
    flash = llm_cost.cost_of(1000, 3000, "gemini", "gemini-2.5-flash")
    assert llm_cost.cost_of(1000, 3000, "gemini", "gemini-flash-latest") == flash
    assert llm_cost.cost_of(1000, 3000, "anthropic", "claude-opus-5-5") > 5 * flash


def test_every_eval_approved_model_has_a_rate() -> None:
    # An approved model can serve users as an experiment arm; without a row it
    # would be charged the fixed fallback rate, under-billing a dearer model.
    # The startup check only logs, so the approval PR is where CI must catch it.
    from app.llm.experiment import EVAL_APPROVED
    unpriced = {
        label for label in EVAL_APPROVED
        if tuple(label.split("/", 1)) not in llm_cost.MODEL_COST_RATES
    }
    assert unpriced == set()


def test_startup_names_a_chain_model_without_a_rate(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(settings, "llm_models", [
        ModelEntry(provider=LLMProvider.GEMINI, model="gemini-3.5-flash-lite"),
        ModelEntry(provider=LLMProvider.GEMINI, model="gemini-9-unpriced"),
    ])
    with caplog.at_level(logging.WARNING, logger="app.services.llm_cost"):
        llm_cost.check_chain_rates()
    [record] = caplog.records
    assert "gemini/gemini-9-unpriced" in record.getMessage()


def test_startup_names_an_experiment_arm_without_a_rate(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # An arm leads the chain for its share of real generations, so it bills too.
    monkeypatch.setattr(settings, "llm_models", [
        ModelEntry(provider=LLMProvider.GEMINI, model="gemini-3.5-flash-lite"),
    ])
    monkeypatch.setattr(settings, "llm_experiment", "gemini/gemini-9-unpriced=10")
    with caplog.at_level(logging.WARNING, logger="app.services.llm_cost"):
        llm_cost.check_chain_rates()
    [record] = caplog.records
    assert "gemini/gemini-9-unpriced" in record.getMessage()


def test_cost_negative_output_clamped_to_zero() -> None:
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash")
    cost = llm_cost.cost_of(1000, 500, "gemini", "gemini-2.5-flash")
    assert cost == pytest.approx(1000 * rate.input_eur_per_token)


# --------------------------------------------------------------------------- #
# Tier / window resolution
# --------------------------------------------------------------------------- #
def test_resolve_budget_admin_and_demo_unlimited() -> None:
    assert (
        usage_budget.resolve_budget(_user(is_admin=True)).tier
        == usage_budget.TIER_UNLIMITED
    )
    assert (
        usage_budget.resolve_budget(_user(is_demo=True)).tier
        == usage_budget.TIER_UNLIMITED
    )


def test_resolve_budget_comped_gets_paid_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    b = usage_budget.resolve_budget(_user(is_comped=True))
    assert b.tier == usage_budget.TIER_PAID
    assert b.cap_eur == 2.0


def test_resolve_budget_none_status_falls_through_to_paid() -> None:
    # Today's prod population: status "none", billing off. Must still be capped.
    assert (
        usage_budget.resolve_budget(_user(subscription_status="none")).tier
        == usage_budget.TIER_PAID
    )


def test_resolve_budget_trial_window_excludes_pre_trial_history(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # An existing (months-old) billing-off user who converts to trialing must NOT
    # have their whole history counted — the window starts at the trial grant
    # (trial_end − trial_period_days ≈ checkout), not created_at. Regression guard
    # for the overcount that would 429 a converting user on their first request.
    monkeypatch.setattr(settings, "trial_period_days", 10)
    monkeypatch.setattr(settings, "usage_cap_trial_eur", 0.75)
    created = datetime(2026, 1, 1, 12, 0, 0)  # account is months old
    trial_end = datetime(2026, 7, 20, 12, 0, 0)  # fresh 10-day trial grant
    u = _user(subscription_status="trialing", current_period_end=trial_end)
    u.created_at = created
    b = usage_budget.resolve_budget(u)
    assert b.tier == usage_budget.TIER_TRIAL
    assert b.cap_eur == 0.75
    # trial_end − 10d, NOT created_at (which would drag in months of history).
    assert b.window_start == datetime(2026, 7, 10, 12, 0, 0)
    assert b.reset_at == trial_end


def test_resolve_budget_trial_window_clamps_to_created_at(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A brand-new user whose (trial_end − trial_period_days) would predate their
    # account clamps to created_at so the window never precedes the account.
    monkeypatch.setattr(settings, "trial_period_days", 14)
    created = datetime(2026, 7, 18, 12, 0, 0)
    trial_end = datetime(2026, 7, 20, 12, 0, 0)  # − 14d predates created_at
    u = _user(subscription_status="trialing", current_period_end=trial_end)
    u.created_at = created
    b = usage_budget.resolve_budget(u)
    assert b.window_start == created


# --------------------------------------------------------------------------- #
# get_budget_status + enforcement dependency
# --------------------------------------------------------------------------- #
async def test_get_budget_status_sums_spend_and_soft_warns(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    monkeypatch.setattr(settings, "usage_soft_warn_ratio", 0.8)
    test_user.subscription_status = "none"
    assert test_user.id is not None
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash")
    tokens = int(1.7 / rate.output_eur_per_token)  # ~85% of €2
    await _seed(db_session, test_user.id, tokens)
    st = await usage_budget.get_budget_status(db_session, test_user)
    assert st.tier == "paid"
    assert st.cap_eur == 2.0
    assert st.used_eur == pytest.approx(1.7, rel=1e-3)
    assert st.remaining_eur == pytest.approx(0.3, abs=0.02)
    assert st.soft_warn is True
    assert usage_budget.is_over_budget(st) is False


async def test_trial_window_excludes_usage_before_window_start(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Proves the fix at the compute_window_cost seam (not just window resolution):
    # a converting user's pre-trial usage must NOT count toward the trial cap.
    monkeypatch.setattr(settings, "trial_period_days", 10)
    monkeypatch.setattr(settings, "usage_cap_trial_eur", 0.75)
    now = datetime.now(UTC)
    test_user.subscription_status = "trialing"
    test_user.current_period_end = now + timedelta(days=5)  # trial start ≈ now − 5d
    test_user.created_at = now - timedelta(days=90)  # account 90 days old
    assert test_user.id is not None
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash")
    await _seed(  # 60 days ago — OUTSIDE the trial window, must not count
        db_session,
        test_user.id,
        int(0.5 / rate.output_eur_per_token),
        created_at=now - timedelta(days=60),
    )
    await _seed(  # today — inside the window, counts
        db_session,
        test_user.id,
        int(0.2 / rate.output_eur_per_token),
        created_at=now,
    )
    st = await usage_budget.get_budget_status(db_session, test_user)
    assert st.tier == "trial"
    assert st.used_eur == pytest.approx(0.2, rel=2e-2)  # only the in-window row


async def test_window_start_means_utc_whatever_the_session_timezone(
    test_user: User, db_session: AsyncSession
) -> None:
    # LlmUsage.created_at is TIMESTAMPTZ while window_start is naive UTC. Bound
    # naive, Postgres reads it in the session's TimeZone: in New York the window
    # would open five hours late and this in-window row would not count.
    await db_session.execute(text("SET LOCAL TIME ZONE 'America/New_York'"))
    assert test_user.id is not None
    await _seed(
        db_session, test_user.id, 1000, created_at=datetime(2026, 11, 1, 13, 0, tzinfo=UTC)
    )
    used = await llm_cost.compute_window_cost(
        db_session,
        payer_id=test_user.id,
        household_id=0,
        window_start=datetime(2026, 11, 1, 12, 0),
    )
    assert used > 0


async def test_require_generation_budget_blocks_over_cap(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "usage_cap_enabled", True)
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    test_user.subscription_status = "none"
    assert test_user.id is not None
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash")
    await _seed(db_session, test_user.id, int(2.5 / rate.output_eur_per_token))
    with pytest.raises(HTTPException) as exc:
        await require_generation_budget(
            request=_request(), current_user=test_user, session=db_session
        )
    assert exc.value.status_code == 429
    assert isinstance(exc.value.detail, dict)
    assert frozenset(exc.value.detail) == CAP_DETAIL_KEYS
    assert exc.value.detail["code"] == "usage_cap_reached"
    assert exc.value.detail["tier"] == "paid"
    assert exc.value.detail["cap_eur"] == 2.0
    assert exc.value.headers is not None
    assert exc.value.headers["Retry-After"].isdigit()
    # The dict was ALL there was until #352, and the frontend only understood a
    # string detail — so the one error where retrying can never work was the one
    # rendered as "Plan generation failed. Please try again.", for up to a month.
    assert isinstance(exc.value.detail["user_detail"], str)
    # No language signal at all: English.
    assert "€2.00" in exc.value.detail["user_detail"]
    assert ERROR_COPY["en"]["usage_cap_paused"] in exc.value.detail["user_detail"]


async def _capped_detail(
    test_user: User, db_session: AsyncSession, request: Request
) -> dict[str, object]:
    assert test_user.id is not None
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash")
    await _seed(db_session, test_user.id, int(2.5 / rate.output_eur_per_token))
    with pytest.raises(HTTPException) as exc:
        await require_generation_budget(
            request=request, current_user=test_user, session=db_session
        )
    assert exc.value.status_code == 429
    assert exc.value.headers is not None and exc.value.headers["Retry-After"].isdigit()
    assert isinstance(exc.value.detail, dict)
    assert frozenset(exc.value.detail) == CAP_DETAIL_KEYS
    assert exc.value.detail["code"] == "usage_cap_reached"
    return exc.value.detail


async def test_cap_detail_follows_the_ui_language_over_the_users(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The error handler's precedence: the SPA's UI language (Accept-Language)
    beats User.language, which only follows it.

    Asserts the English is ABSENT, not only that the Czech is present, since
    an assertion both languages could satisfy proves nothing about which won.
    """
    monkeypatch.setattr(settings, "usage_cap_enabled", True)
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    detail = await _capped_detail(
        test_user, db_session, _request(accept_language="cs", user_locale="en")
    )
    text_ = detail["user_detail"]
    assert isinstance(text_, str)
    assert "2,00 €" in text_
    assert ERROR_COPY["cs"]["usage_cap_paused"] in text_
    assert ERROR_COPY["en"]["usage_cap_paused"] not in text_
    # Machine-readable fields stay locale-free: the frontend keys on these.
    assert detail["tier"] == "paid"
    assert detail["cap_eur"] == 2.0


async def test_cap_detail_falls_back_to_accept_language(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Nothing stamped (e.g. get_current_user overridden): the header decides.
    monkeypatch.setattr(settings, "usage_cap_enabled", True)
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    detail = await _capped_detail(
        test_user, db_session, _request(accept_language="cs-CZ,cs;q=0.9")
    )
    assert ERROR_COPY["cs"]["usage_cap_paused"] in str(detail["user_detail"])


async def test_cap_detail_falls_back_to_the_users_language(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # No header naming a UI language (a client that is not the SPA): the
    # account's language decides, not English.
    monkeypatch.setattr(settings, "usage_cap_enabled", True)
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    detail = await _capped_detail(
        test_user, db_session, _request(accept_language="ja", user_locale="cs")
    )
    assert ERROR_COPY["cs"]["usage_cap_paused"] in str(detail["user_detail"])


async def test_cap_detail_untranslated_language_is_english(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "usage_cap_enabled", True)
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    detail = await _capped_detail(
        test_user, db_session, _request(accept_language="ja,de;q=0.8")
    )
    assert ERROR_COPY["en"]["usage_cap_paused"] in str(detail["user_detail"])


async def test_require_generation_budget_allows_under_cap(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "usage_cap_enabled", True)
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    test_user.subscription_status = "none"
    result = await require_generation_budget(
        request=_request(), current_user=test_user, session=db_session
    )
    assert result is test_user


async def test_require_generation_budget_kill_switch_bypasses(
    test_user: User, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "usage_cap_enabled", False)
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    assert test_user.id is not None
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash")
    await _seed(db_session, test_user.id, int(10 / rate.output_eur_per_token))
    result = await require_generation_budget(
        request=_request(), current_user=test_user, session=db_session
    )
    assert result is test_user


async def test_require_generation_budget_admin_bypasses(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "usage_cap_enabled", True)
    admin = _user(is_admin=True, id=4242)
    result = await require_generation_budget(
        request=_request(), current_user=admin, session=db_session
    )
    assert result is admin


async def test_usage_me_exposes_budget_block(
    client: AsyncClient, auth_headers: dict[str, str], test_user: User
) -> None:
    resp = await client.get("/api/usage/me", headers=auth_headers)
    assert resp.status_code == 200
    budget = resp.json()["budget"]
    assert budget["tier"] in {"paid", "trial", "unlimited"}
    assert "reset_at" in budget
    assert "used_eur" in budget


class TestCapReachedMessage:
    """The sentence a capped user reads. Wording is load-bearing: this error is
    the only one where the app's usual advice — try again — is guaranteed wrong.
    """

    def _status(self, **kwargs: object) -> BudgetStatus:
        base: dict[str, object] = dict(
            tier="paid",
            cap_eur=2.0,
            used_eur=2.0,
            remaining_eur=0.0,
            reset_at=datetime(2026, 9, 1),
            soft_warn=True,
            shared=False,
        )
        base.update(kwargs)
        return BudgetStatus(**base)  # type: ignore[arg-type]

    def _trial(self) -> BudgetStatus:
        return self._status(tier="trial", cap_eur=0.75, used_eur=0.75)

    # ── Exact text, every variant ─────────────────────────────────────────
    # The English pins are the sentences this function produced before it
    # moved to error_copy, character for character: the move must not drop or
    # change a fact.

    def test_paid_english_exact(self) -> None:
        assert usage_budget.cap_reached_message(self._status(), "en") == (
            "You have used your €2.00 of AI generation for this month. "
            "Your allowance resets on 1 September 2026. "
            "New plans, recipes and receipt scanning are paused until then; "
            "everything you have already saved is unaffected."
        )

    def test_trial_english_exact(self) -> None:
        assert usage_budget.cap_reached_message(self._trial(), "en") == (
            "You have used the €0.75 of AI generation included in your free "
            "trial, which runs until 1 September 2026. "
            "New plans, recipes and receipt scanning are paused until then; "
            "everything you have already saved is unaffected."
        )

    def test_paid_czech_exact(self) -> None:
        assert usage_budget.cap_reached_message(self._status(), "cs") == (
            "Vyčerpali jste limit využití AI na tento měsíc ve výši 2,00 €. "
            "Limit se obnoví 1. září 2026. "
            "Do té doby nemůžete vytvářet nové jídelníčky a recepty ani skenovat "
            "účtenky; vše, co už máte uložené, zůstává beze změny."
        )

    def test_trial_czech_exact(self) -> None:
        assert usage_budget.cap_reached_message(self._trial(), "cs") == (
            "Vyčerpali jste limit využití AI ve výši 0,75 €, který je součástí "
            "vaší zkušební verze zdarma, a ta trvá do 1. září 2026. "
            "Do té doby nemůžete vytvářet nové jídelníčky a recepty ani skenovat "
            "účtenky; vše, co už máte uložené, zůstává beze změny."
        )

    # ── The facts, per language ───────────────────────────────────────────

    def test_trial_does_not_claim_a_reset(self) -> None:
        # For TIER_TRIAL, reset_at is trial_end — nothing resets on that date.
        # Trial users are precisely the ones deciding whether to pay, so a
        # convenient half-truth here is the most expensive place to put one.
        en = usage_budget.cap_reached_message(self._trial(), "en")
        assert "resets" not in en
        assert "free trial" in en
        cs = usage_budget.cap_reached_message(self._trial(), "cs")
        assert "obnoví" not in cs
        assert "zkušební verze" in cs

    @pytest.mark.parametrize("locale", ["en", "cs"])
    def test_promises_nothing_about_the_post_trial_allowance(self, locale: Locale) -> None:
        # Both caps are env-configurable, so "you'll get more room after the
        # trial" is only true under today's settings.
        msg = usage_budget.cap_reached_message(self._trial(), locale).lower()
        assert "more" not in msg and "víc" not in msg

    def test_says_retrying_will_not_help(self) -> None:
        # Without this the user retries for a month. "Paused until then" is the
        # whole point of the message.
        assert "paused until then" in usage_budget.cap_reached_message(self._status(), "en")
        assert "Do té doby nemůžete" in usage_budget.cap_reached_message(self._status(), "cs")

    def test_names_every_gated_surface(self) -> None:
        # require_generation_budget gates plan create, plan regenerate, single
        # recipe AND receipt scan. Naming only some of them sends the user off to
        # the one it did not mention, to find that dead too.
        msg = usage_budget.cap_reached_message(self._status(), "en")
        assert "plans" in msg and "recipes" in msg and "receipt scanning" in msg
        cs = usage_budget.cap_reached_message(self._status(), "cs")
        assert "jídelníčky" in cs and "recepty" in cs and "skenovat účtenky" in cs

    def test_says_saved_work_is_safe(self) -> None:
        # A hard stop on generation reads as a total outage otherwise.
        assert "unaffected" in usage_budget.cap_reached_message(self._status(), "en")
        assert "beze změny" in usage_budget.cap_reached_message(self._status(), "cs")

    @pytest.mark.parametrize("locale", ["en", "cs"])
    def test_reset_date_is_independent_of_the_time_of_day(self, locale: Locale) -> None:
        # A trial's reset_at is trial_end, an arbitrary instant, not midnight.
        late = self._status(tier="trial", reset_at=datetime(2026, 12, 31, 23, 59))
        msg = usage_budget.cap_reached_message(late, locale)
        assert ("31 December 2026" if locale == "en" else "31. prosince 2026") in msg

    @pytest.mark.parametrize("locale", ["en", "cs"])
    def test_survives_a_null_cap(self, locale: Locale) -> None:
        # Unreachable via is_over_budget (null cap is never over), but the
        # function must not raise if a caller ever gets that wrong.
        msg = usage_budget.cap_reached_message(
            self._status(tier="unlimited", cap_eur=None, remaining_eur=None), locale
        )
        assert "€" in msg
        assert "$" not in msg


async def test_capped_generation_returns_a_readable_detail(
    client: AsyncClient,
    auth_headers: dict[str, str],
    test_user: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """End to end over HTTP: the JSON the browser actually receives.

    The dependency-level test above asserts the dict; this asserts it survives
    FastAPI serialization, because that JSON is what extractErrorDetail reads.
    """
    monkeypatch.setattr(settings, "usage_cap_enabled", True)
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    assert test_user.id is not None
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash")
    await _seed(db_session, test_user.id, int(2.5 / rate.output_eur_per_token))
    await db_session.commit()

    resp = await client.post(
        "/api/plan?days=1",
        headers=auth_headers,
        json={"days": 1, "meals_per_day": 1},
    )
    assert resp.status_code == 429
    detail = resp.json()["detail"]
    assert detail["code"] == "usage_cap_reached"
    assert "€2.00" in detail["user_detail"]
    assert "paused until then" in detail["user_detail"]


async def test_capped_czech_user_reads_czech_over_http(
    unauthed_client: AsyncClient,
    test_user: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The production path: a REAL login, so get_current_user runs and stamps
    the locale that this dependency, further down the chain, must read.

    `unauthed_client`, not `client`: the latter stubs get_current_user, stamp
    included, so the real one would not be what is tested. No
    Accept-Language (a client that is not the SPA), so the account's Czech is
    all that can decide; the header-first order is pinned in test_error_i18n.
    """
    monkeypatch.setattr(settings, "usage_cap_enabled", True)
    monkeypatch.setattr(settings, "usage_cap_paid_eur", 2.0)
    test_user.language = "Czech"
    assert test_user.id is not None
    rate = llm_cost.rate_for("gemini", "gemini-2.5-flash")
    await _seed(db_session, test_user.id, int(2.5 / rate.output_eur_per_token))
    await db_session.commit()
    login = await unauthed_client.post(
        "/api/auth/login", json={"email": TEST_EMAIL, "password": TEST_PASSWORD}
    )
    assert login.status_code == 200, login.text

    resp = await unauthed_client.post(
        "/api/plan?days=1",
        json={"days": 1, "meals_per_day": 1},
    )
    assert resp.status_code == 429, resp.text
    assert resp.headers["Retry-After"].isdigit()
    detail = resp.json()["detail"]
    assert frozenset(detail) == CAP_DETAIL_KEYS
    assert detail["code"] == "usage_cap_reached"
    assert "2,00 €" in detail["user_detail"]
    assert ERROR_COPY["cs"]["usage_cap_paused"] in detail["user_detail"]
    assert ERROR_COPY["en"]["usage_cap_paused"] not in detail["user_detail"]
