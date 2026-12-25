"""EUR cost estimation for LLM calls — the money side of the usage budget cap.

Turns LlmUsage token counts into an EUR figure so app.services.usage_budget can
enforce a per-user monthly budget by *spend* rather than by a raw request count
(a €0.009 single recipe and a €0.06 seven-day plan must not weigh the same).

Rates are provider list prices (USD) converted to EUR and rounded conceptually
UP via a conservative FX, so the estimate errs toward blocking a hair early rather
than overspending. They live in code, not env: provider/model are server-controlled
(from LLM_MODELS), change rarely, and co-locating them with the cost formula keeps
the thinking-token nuance in one place. This is a fuzzy safety valve, not an
invoice — exact FX and list-price drift are immaterial for a ~€2 cap, and
over-estimation fails safe.
"""

import logging
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.config import settings
from app.llm.experiment import parse_arms
from app.models.db_models import LlmUsage

logger = logging.getLogger(__name__)

# USD → EUR. A fuzzy cap doesn't need precision; over-estimation fails safe.
_USD_EUR = 0.92


@dataclass(frozen=True)
class ModelRate:
    """EUR cost per single token, input and output side."""

    input_eur_per_token: float
    output_eur_per_token: float


# Keyed on (provider, model). Derived from published USD per-1M-token pricing
# × _USD_EUR, expressed per single token. Gemini 2.5 Flash: $0.30/1M in, $2.50/1M
# out; Flash-Lite: $0.10/1M in, $0.40/1M out (ai.google.dev/gemini-api/docs/pricing).
# A model missing here is charged _FALLBACK_RATE (below), so every model in a
# chain needs its own row; check_chain_rates logs any that has none. The OpenAI
# and Claude rows price backend/evals runs (list prices checked 2026-10-31);
# gpt-6-luna is also the planned fallback for prod.
MODEL_COST_RATES: dict[tuple[str, str], ModelRate] = {
    ("gemini", "gemini-2.5-flash"): ModelRate(
        0.30 * _USD_EUR / 1_000_000, 2.50 * _USD_EUR / 1_000_000
    ),
    ("gemini", "gemini-2.5-flash-lite"): ModelRate(
        0.10 * _USD_EUR / 1_000_000, 0.40 * _USD_EUR / 1_000_000
    ),
    # In the prod chain since 2026-10-30. An ALIAS, which Google hot-swaps on new
    # releases; on 2026-10-31 it served gemini-3.5-flash-lite (the response's
    # model_version), priced $0.30/1M in, $2.50/1M out: the same as 2.5 Flash,
    # despite the "lite". Re-check both when Google announces a Flash-Lite release.
    ("gemini", "gemini-flash-lite-latest"): ModelRate(
        0.30 * _USD_EUR / 1_000_000, 2.50 * _USD_EUR / 1_000_000
    ),
    # What that alias served on 2026-10-31, pinned (prod primary since then).
    ("gemini", "gemini-3.5-flash-lite"): ModelRate(
        0.30 * _USD_EUR / 1_000_000, 2.50 * _USD_EUR / 1_000_000
    ),
    # developers.openai.com/api/docs/pricing (Standard tier). The gpt-6 rows were
    # checked 2026-11-01 at the "short" context price (input up to 272K tokens;
    # a day of meals is ~2.5K). Output includes reasoning tokens. Input is
    # priced at the 30-minute cache WRITE price, 1.25x the plain input price:
    # prompt caching is on by default, a cold prompt is billed as a write, and
    # usage records input tokens without that split. A cached read (0.1x) or an
    # uncached token is then over-estimated, never under-estimated.
    ("openai", "gpt-6-luna"): ModelRate(0.125 * _USD_EUR / 1_000_000, 0.50 * _USD_EUR / 1_000_000),
    ("openai", "gpt-6.1-terra"): ModelRate(1.25 * _USD_EUR / 1_000_000, 5.00 * _USD_EUR / 1_000_000),
    ("openai", "gpt-6.1-sol"): ModelRate(2.50 * _USD_EUR / 1_000_000, 10.00 * _USD_EUR / 1_000_000),
    ("openai", "gpt-5.6-luna"): ModelRate(0.20 * _USD_EUR / 1_000_000, 1.20 * _USD_EUR / 1_000_000),
    ("openai", "gpt-5.4-nano"): ModelRate(0.20 * _USD_EUR / 1_000_000, 1.25 * _USD_EUR / 1_000_000),
    ("openai", "gpt-5-mini"): ModelRate(0.25 * _USD_EUR / 1_000_000, 2.00 * _USD_EUR / 1_000_000),
    ("openai", "gpt-4.1-mini"): ModelRate(0.40 * _USD_EUR / 1_000_000, 1.60 * _USD_EUR / 1_000_000),
    # platform.claude.com/docs/en/about-claude/pricing, prompts under 100k tokens.
    ("anthropic", "claude-haiku-5-5"): ModelRate(0.10 * _USD_EUR / 1_000_000, 0.50 * _USD_EUR / 1_000_000),
    ("anthropic", "claude-sonnet-5-5"): ModelRate(2.00 * _USD_EUR / 1_000_000, 10.00 * _USD_EUR / 1_000_000),
    ("anthropic", "claude-opus-5-5"): ModelRate(4.00 * _USD_EUR / 1_000_000, 20.00 * _USD_EUR / 1_000_000),
}

# A (provider, model) with no row: priced as 2.5 Flash, which was the table's
# maximum until 2026-10-31, so rows already stored keep the price they had. A
# FIXED rate, not the table's maximum: spend is recomputed
# from stored rows on every check (compute_window_cost), and most unmapped rows
# are retired models (gemini-flash-latest served users until 2026-10-30). Under
# a table maximum, adding an eval-only Opus row would have re-priced those rows
# at Opus rates, 8x, and capped users for usage they had already paid for. An
# unmapped model now in a chain is check_chain_rates' job instead.
_FALLBACK_RATE = MODEL_COST_RATES[("gemini", "gemini-2.5-flash")]


def check_chain_rates() -> None:
    """Log at startup every model that can serve users without its own rate:
    the chain and the LLM_EXPERIMENT arms. It is charged _FALLBACK_RATE, a
    Gemini Flash price, which under-bills a dearer model against the usage cap
    and over-bills a cheaper one. Never raises."""
    arms, _ = parse_arms(settings.llm_experiment)
    for entry in [*settings.model_chain, *(arm.entry for arm in arms)]:
        if (entry.provider.value, entry.model) not in MODEL_COST_RATES:
            logger.warning(
                "LLM model %s has no rate in app/services/llm_cost.py; its calls "
                "are charged the 2.5 Flash rate against the usage cap.",
                entry.label,
            )


def rate_for(provider: str, model: str) -> ModelRate:
    return MODEL_COST_RATES.get((provider, model), _FALLBACK_RATE)


def cost_of(prompt_tokens: int, total_tokens: int, provider: str, model: str) -> float:
    """EUR cost of one call.

    The output side is ``total − prompt``, NOT ``completion_tokens``: Gemini 2.5
    bills reasoning/"thinking" tokens at the output rate and excludes them from
    the completion count while including them in total (see the LlmUsage docstring:
    "total ≫ prompt+candidates"). Charging completion alone undercounts and lets
    the cap leak. A malformed row where total < prompt clamps the output side to 0.
    """
    rate = rate_for(provider, model)
    output_tokens = max(0, total_tokens - prompt_tokens)
    return (
        prompt_tokens * rate.input_eur_per_token
        + output_tokens * rate.output_eur_per_token
    )


async def compute_window_cost(
    session: AsyncSession, *, payer_id: int, household_id: int, window_start: datetime
) -> float:
    """Sum the EUR cost of the LLM calls a subscription answers for, those with
    ``created_at >= window_start``: the household's, whoever made them, and the
    payer's own from before they shared it.

    ponytail: a payer who moves to another household gets its allowance for what
    the others in the last one spent, and their own back too once its last member
    deletes the account. Store the payer on the row if anyone does it.

    One grouped query over (provider, model) folded through the rate map — exact
    (no counter drift) and index-served by ix_llmusage_user_created and
    ix_llmusage_household_created. Cheap at this
    scale; revisit with a materialized counter only at ~10^4–10^5 active users.
    ``window_start`` is naive UTC (the usage_budget convention). created_at is
    TIMESTAMPTZ, so it is bound as aware UTC: Postgres would read a naive value
    in the session's TimeZone.
    """
    if window_start.tzinfo is None:
        window_start = window_start.replace(tzinfo=UTC)
    result = await session.execute(
        select(
            col(LlmUsage.provider),
            col(LlmUsage.model),
            func.coalesce(func.sum(col(LlmUsage.prompt_tokens)), 0),
            func.coalesce(func.sum(col(LlmUsage.total_tokens)), 0),
        )
        .where(
            or_(col(LlmUsage.user_id) == payer_id, col(LlmUsage.household_id) == household_id)
        )
        .where(col(LlmUsage.created_at) >= window_start)
        .group_by(col(LlmUsage.provider), col(LlmUsage.model))
    )
    total = 0.0
    for row in result.all():
        total += cost_of(int(row[2]), int(row[3]), str(row[0]), str(row[1]))
    return total
