"""Per-household monthly LLM-cost budget: tier resolution, spend window, and status.

Pairs with app.services.llm_cost (the EUR cost of usage) and the
require_generation_budget dependency (enforcement). One subscription covers a
household, so its members share one cap, that of the member whose access they use
(stripe_service.household_access). It bounds LLM spend per month so a power user,
a trial farmer, or a runaway-generation bug can't burn the box's provider budget — without scary token metering for the user.

All datetimes here are NAIVE UTC, a convention of this module: User.created_at
and User.current_period_end come back aware and are made naive via _as_naive,
so mixing an aware datetime.now(UTC) into a comparison/subtraction would raise
TypeError. llm_cost.compute_window_cost makes the window aware before it
reaches SQL.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.error_copy import ERROR_COPY, ErrorKey
from app.core.i18n import Locale, format_date, format_eur, render
from app.models.db_models import User
from app.models.usage_schemas import BudgetStatus
from app.services import apple_service, google_play_service, llm_cost, stripe_service

TIER_UNLIMITED = "unlimited"
TIER_TRIAL = "trial"
TIER_PAID = "paid"


@dataclass(frozen=True)
class Budget:
    """Resolved cap parameters for a user (internal; not the API shape).

    ``cap_eur`` is meaningless for the unlimited tier (never read — callers branch
    on tier first). ``window_start`` / ``reset_at`` are naive UTC.
    """

    tier: str
    cap_eur: float
    window_start: datetime
    reset_at: datetime


def _now_naive_utc() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _as_naive(dt: datetime) -> datetime:
    """Coerce a possibly-aware datetime to naive UTC, this module's frame."""
    if dt.tzinfo is not None:
        return dt.astimezone(UTC).replace(tzinfo=None)
    return dt


def _month_start(now: datetime) -> datetime:
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def _next_month_start(now: datetime) -> datetime:
    if now.month == 12:
        return now.replace(
            year=now.year + 1, month=1, day=1, hour=0, minute=0, second=0, microsecond=0
        )
    return now.replace(
        month=now.month + 1, day=1, hour=0, minute=0, second=0, microsecond=0
    )


def resolve_budget(user: User) -> Budget:
    """Pick the tier, cap, spend window, and reset time for ``user``.

    TOTAL by construction — every user maps to exactly one arm, including the
    current prod population (status "none", billing off): they fall through to the
    paid calendar-month cap. LLM cost is incurred regardless of paywall state, so
    the cap always applies except for the explicit admin/demo bypass.
    """
    now = _now_naive_utc()

    # Bypass: admins and demo accounts are never capped.
    if user.is_admin or user.is_demo:
        return Budget(TIER_UNLIMITED, 0.0, now, _next_month_start(now))

    # Trial: cap the trial as one budget (does NOT reset across a month boundary).
    # window_start = max(created_at, trial_end − trial_period_days):
    #   - A FRESH trial grant — including an existing billing-off user who converts
    #     to trialing — has trial_end = checkout + trial_period_days, so
    #     trial_end − trial_period_days ≈ the real trial start. Their months of
    #     pre-trial (billing-off) usage is correctly EXCLUDED — anchoring to
    #     created_at instead would drag that whole history in and 429 them on their
    #     first trial request.
    #   - The clamp to created_at keeps the window from ever preceding the account
    #     (a corrupt/short current_period_end).
    # KNOWN, accepted tradeoff (not worth a mirrored trial_start column for a fuzzy
    # valve): a user who was MID-TRIAL at the instant the trial length was shortened
    # (#267's 14→10) has a Stripe-fixed trial_end from the OLD length, so
    # trial_end − the *new* setting lands a few days late and under-counts their
    # first days. Bounded to one trial cap (~€0.75), self-heals when that trial
    # expires, and hits only users trialing at the exact deploy moment.
    # Not for somebody who pays in an app store already.
    pays_in_a_store = apple_service.has_access(user) or google_play_service.has_access(user)
    if (
        user.subscription_status == "trialing"
        and user.current_period_end is not None
        and not pays_in_a_store
    ):
        trial_end = _as_naive(user.current_period_end)
        window_start = max(
            _as_naive(user.created_at),
            trial_end - timedelta(days=settings.trial_period_days),
        )
        return Budget(TIER_TRIAL, settings.usage_cap_trial_eur, window_start, trial_end)

    # Everyone else (active / past_due / none / canceled / billing-off) → rolling
    # calendar-month paid cap. An annual subscriber still gets a fresh cap monthly.
    return Budget(
        TIER_PAID, settings.usage_cap_paid_eur, _month_start(now), _next_month_start(now)
    )


async def get_budget_status(session: AsyncSession, user: User) -> BudgetStatus:
    """Compute what the user's household has spent of its budget for this window.

    Used by both the enforcement dependency and GET /usage/me. Unlimited tiers
    skip the query and report null caps.
    """
    access = await stripe_service.household_access(session, user)
    payer = access.by or user  # nobody has access: GET /usage/me still answers
    budget = resolve_budget(payer)
    if budget.tier == TIER_UNLIMITED:
        return BudgetStatus(
            tier=budget.tier,
            cap_eur=None,
            used_eur=0.0,
            remaining_eur=None,
            reset_at=budget.reset_at,
            soft_warn=False,
            shared=False,
        )
    assert payer.id is not None and payer.household_id is not None  # a persisted user has both
    used = await llm_cost.compute_window_cost(
        session,
        payer_id=payer.id,
        household_id=payer.household_id,
        window_start=budget.window_start,
    )
    remaining = max(0.0, budget.cap_eur - used)
    soft_warn = used >= settings.usage_soft_warn_ratio * budget.cap_eur
    return BudgetStatus(
        tier=budget.tier,
        cap_eur=budget.cap_eur,
        used_eur=used,
        remaining_eur=remaining,
        reset_at=budget.reset_at,
        soft_warn=soft_warn,
        shared=access.shared,
    )


def is_over_budget(status: BudgetStatus) -> bool:
    """True once spend has reached the cap (unlimited tiers are never over)."""
    return status.cap_eur is not None and status.used_eur >= status.cap_eur


def _sentence(locale: Locale, key: ErrorKey, **values: str) -> str:
    # Typed as ErrorKey so mypy rejects a misspelled key here, which indexing
    # ERROR_COPY's plain dict[str, str] directly would not.
    return render(ERROR_COPY[locale][key], **values)


def cap_reached_message(status: BudgetStatus, locale: Locale) -> str:
    """The sentences a capped user actually reads, in ``locale``.

    Lives here, not in the API layer, because the honest wording depends on tier
    semantics only this module knows: for TIER_PAID ``reset_at`` is the start of
    next month and the allowance genuinely resets, but for TIER_TRIAL it is
    ``trial_end`` and nothing resets — the window simply stops being the trial
    window. Telling a trial user their allowance "resets" on that date would be a
    small lie, and they are exactly the users deciding whether to pay.

    Deliberately promises nothing about what the post-trial allowance will be.
    Both caps are configurable, so "you'll get more room" is only true under the
    current settings, and a message that stops being true after an env change is
    worse than one that never claimed it.

    The copy lives in ``error_copy`` (one key per sentence) and is rendered here
    rather than by the ``LocalizedHTTPException`` handler, because this 429's
    detail is an object with machine-readable fields and a ``Retry-After``
    header; see the note at the end of ``app/core/errors.py``.
    """
    # Callers reach this only via is_over_budget, which is False for a null cap.
    cap = status.cap_eur if status.cap_eur is not None else status.used_eur
    amount = format_eur(locale, cap)
    when = format_date(locale, status.reset_at)
    if status.tier == TIER_TRIAL:
        sentences = [_sentence(locale, "usage_cap_trial_used", amount=amount, date=when)]
    else:
        sentences = [
            _sentence(locale, "usage_cap_paid_used", amount=amount),
            _sentence(locale, "usage_cap_paid_resets", date=when),
        ]
    if status.shared:
        sentences.insert(1, _sentence(locale, "usage_cap_shared"))
    sentences.append(_sentence(locale, "usage_cap_paused"))
    return " ".join(sentences)
