import asyncio
import base64
import functools
import logging
import random
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import (  # Any: instructor kwargs are inherently untyped
    Any,
    Literal,
    TypeVar,
)

import httpx2
import instructor
from anthropic import APIStatusError as AnthropicAPIStatusError
from anthropic import APITimeoutError as AnthropicAPITimeoutError
from anthropic import AsyncAnthropic
from anthropic import RateLimitError as AnthropicRateLimitError
from fastapi import HTTPException
from google import genai
from google.genai import types as genai_types
from google.genai.errors import APIError as GeminiAPIError
from google.genai.types import HttpOptionsDict
from openai import APIStatusError as OpenAIAPIStatusError
from openai import APITimeoutError as OpenAIAPITimeoutError
from openai import AsyncOpenAI
from openai import RateLimitError as OpenAIRateLimitError
from openai.types.chat import ChatCompletionSystemMessageParam
from pydantic import BaseModel

from app.core.config import LLMProvider, ModelEntry, settings
from app.core.error_copy import ErrorKey
from app.core.errors import LocalizedHTTPException
from app.llm.demo_cs import meal_in_czech
from app.llm.usage import LlmCallUsage, append_response_usage, record_call_usage, sum_usage
from app.services.owner_alert import alert_owner

logger = logging.getLogger(__name__)

# Define a generic type variable bound to Pydantic models
T = TypeVar('T', bound=BaseModel)

MAX_LLM_RETRIES = 3

# Anthropic requires an output cap on every request. A day of meals is ~2k
# output tokens (backend/evals runs) and adaptive thinking adds to that; 16k is
# room to spare, never the binding limit (the 60 s deadline is).
_ANTHROPIC_MAX_TOKENS = 16_000

# Per-request HTTP deadline for every provider. google-genai ALSO sends it to
# Google as `X-Server-Timeout`, so it is Google's deadline too: lowering it would
# cut healthy calls server-side, and raising it does not rescue a model that is
# hanging (gemini-flash-latest 504'd at 179 s with a 180 s deadline, 2026-10-29).
_HTTP_TIMEOUT_SECONDS = 60.0

# Every adjustable Gemini harm category, off. Why: _provider_kwargs.
_GEMINI_SAFETY_OFF = tuple(
    genai_types.SafetySetting(category=category, threshold=genai_types.HarmBlockThreshold.OFF)
    for category in (
        genai_types.HarmCategory.HARM_CATEGORY_HARASSMENT,
        genai_types.HarmCategory.HARM_CATEGORY_HATE_SPEECH,
        genai_types.HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
        genai_types.HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
        genai_types.HarmCategory.HARM_CATEGORY_CIVIC_INTEGRITY,
    )
)

# What a chain call sends: text only (chat_json) or a user-supplied image
# (chat_vision_json). Model demotions are tracked per kind.
CallKind = Literal["text", "vision"]

# What the user is told when the whole chain gives up, per kind. Text calls back
# plans, recipes, name normalization and triage alike, so the message names the
# AI service rather than one feature.
_UNAVAILABLE_KEY: dict[CallKind, ErrorKey] = {
    "text": "llm_unavailable",
    "vision": "llm_scan_unavailable",
}

# A model to try before the configured chain, for calls inside first_choice()
# (an experiment arm, see app/llm/experiment.py). None = the chain as configured.
_first_choice: ContextVar[ModelEntry | None] = ContextVar("llm_first_choice", default=None)
# The model that answered the latest chat_json in this task; None after a mock
# answer. Read it right after the await, in the same task (see answered_by).
_answered_by: ContextVar[ModelEntry | None] = ContextVar("llm_answered_by", default=None)


@contextmanager
def first_choice(entry: ModelEntry | None) -> Iterator[None]:
    """Try `entry` first for LLM calls inside the block, the configured chain
    behind it as fallback, so a failing first choice costs the user nothing but
    time. None leaves the chain as it is."""
    token = _first_choice.set(entry)
    try:
        yield
    finally:
        _first_choice.reset(token)


def answered_by() -> ModelEntry | None:
    """The model that wrote the answer of this task's latest chat_json, or None
    for a mock answer. A ContextVar rather than a return value, so the many
    chat_json callers and test fakes keep their signature."""
    return _answered_by.get()

class LLMClient:
    """Thin wrapper utilising Instructor for strict JSON schema enforcement."""

    def __init__(self) -> None:
        self.openai_client: instructor.AsyncInstructor | None = None
        self.gemini_client: instructor.AsyncInstructor | None = None
        self.deepseek_client: instructor.AsyncInstructor | None = None
        self.anthropic_client: instructor.AsyncInstructor | None = None
        # (kind, provider, model) -> loop.time() until which that model is tried
        # last for that kind of call, after it timed out. In-process: one uvicorn
        # process serves every user and the background triage, so they all share
        # it. Keyed by kind so one slow photo (user-supplied bytes) can't reorder
        # text calls for everyone; a model hung for both pays one timeout per kind.
        self._demoted_until: dict[tuple[CallKind, LLMProvider, str], float] = {}

        if settings.openai_api_key:
            self.openai_client = openai_instructor(
                AsyncOpenAI(api_key=settings.openai_api_key, timeout=_HTTP_TIMEOUT_SECONDS)
            )
        if settings.deepseek_api_key:
            self.deepseek_client = instructor.from_openai(
                AsyncOpenAI(
                    api_key=settings.deepseek_api_key,
                    base_url="https://api.deepseek.com",
                    timeout=_HTTP_TIMEOUT_SECONDS,
                )
            )
        if settings.anthropic_api_key:
            self.anthropic_client = instructor.from_anthropic(
                AsyncAnthropic(api_key=settings.anthropic_api_key, timeout=_HTTP_TIMEOUT_SECONDS)
            )
        if settings.gemini_api_key:
            self.gemini_client = gemini_instructor(settings.gemini_api_key)

    def _get_client(self, provider: LLMProvider) -> instructor.AsyncInstructor:
        if provider == LLMProvider.GEMINI:
            if not self.gemini_client:
                raise HTTPException(500, "Gemini API key not configured")
            return self.gemini_client
        if provider == LLMProvider.OPENAI:
            if not self.openai_client:
                raise HTTPException(500, "OpenAI API key not configured")
            return self.openai_client
        if provider == LLMProvider.DEEPSEEK:
            if not self.deepseek_client:
                raise HTTPException(500, "DeepSeek API key not configured")
            return self.deepseek_client
        if provider == LLMProvider.ANTHROPIC:
            if not self.anthropic_client:
                raise HTTPException(500, "Anthropic API key not configured")
            return self.anthropic_client
        raise HTTPException(500, "Unsupported provider")

    # Errors that trigger chain fallback, split by what they say about the model:
    #   - TIMEOUT: the model did not answer within our deadline. A 504
    #     DEADLINE_EXCEEDED is that deadline enforced by Google (genai sends our
    #     timeout as X-Server-Timeout); a bare TimeoutError is the same event when
    #     our own timer fires first. Either way the model is too slow right now:
    #     on 2026-10-29 gemini-flash-latest 504'd at 60 s on 5 of 8 receipt-scan
    #     calls in a first run and on every vision call in later runs, and at
    #     179 s with a 180 s deadline, while gemini-flash-lite-latest answered the
    #     same images in 1.5-3 s. Backoff + next model, AND the model
    #     is demoted (tried last) for _DEMOTE_SECONDS so the next requests don't
    #     each pay the full deadline to learn the same thing.
    #   - RETRYABLE: transient load (429 quota, 503 overloaded, Anthropic's 529
    #     overloaded_error). Worth a short
    #     backoff before the next provider to absorb a thundering herd — if every
    #     concurrent request tries the fallback instantly, the next provider's
    #     quota dies the same way. Not demoted: these fail in about a second, so
    #     retrying the model first costs little, and demoting would move every
    #     user to a weaker model for minutes over one blip.
    #   - TERMINAL: permanent for this model (401/403 key expired or refused, 402
    #     billing, 404 model-not-found). No point sleeping — the config is wrong,
    #     move on immediately. Google says 400 to a bad key, see _classify_error.
    # 500 stays out on purpose: Google documents it as possibly caused by the
    # request itself (e.g. oversized input), so the next model is likely to fail
    # the same way (test_gemini_500_is_not_fallback).
    _TIMEOUT_STATUS_CODES = {504}
    _RETRYABLE_STATUS_CODES = {429, 503, 529}
    _TERMINAL_FALLBACK_STATUS_CODES = {401, 402, 403, 404}
    _FALLBACK_STATUS_CODES = (
        _TIMEOUT_STATUS_CODES | _RETRYABLE_STATUS_CODES | _TERMINAL_FALLBACK_STATUS_CODES
    )
    # Client-side timeouts. genai (over aiohttp) and an asyncio cut raise the
    # builtin TimeoutError; httpx2 and the OpenAI and Anthropic SDKs raise their own classes,
    # which do NOT subclass it. genai 3 falls back to httpx2 (its own dependency)
    # only if aiohttp is absent, i.e. if instructor ever drops it — cheap insurance.
    _TIMEOUT_ERRORS: tuple[type[BaseException], ...] = (
        TimeoutError,
        httpx2.TimeoutException,
        OpenAIAPITimeoutError,
        AnthropicAPITimeoutError,
    )

    # Backoff cap: one bad request shouldn't stall the whole chain for long.
    _BACKOFF_CAP_SECONDS = 10.0

    # Time limits on one _call_with_fallback, all on the event loop's clock:
    # - _ATTEMPT_CAP_SECONDS bounds one model attempt, which can be several HTTP
    #   requests (instructor makes up to MAX_LLM_RETRIES + 1 = 4 calls on invalid
    #   output, genai retries once on a dropped connection, the OpenAI SDK retries
    #   twice). It sits above _HTTP_TIMEOUT_SECONDS so a single hung request still
    #   ends through the SDK / Google's 504, not through our cancellation. An
    #   attempt cut here counts as a timeout and demotes the model: the user waited
    #   75 s either way, and only re-asks over invalid output get an answering
    #   model this far.
    # - _CHAIN_BUDGET_SECONDS bounds the whole chain. It fits one model cut at the
    #   cap, a second failing at the HTTP deadline, both backoffs, and a minimal
    #   attempt for a third (75 + 60 + 1.5 + 2.5 + 10 = 149;
    #   test_time_limits_fit_together). Two models that both hang to the cap do
    #   not fit: the second one's attempt is clamped to the budget, so it is cut
    #   by the budget (and not demoted) instead.
    # - _MIN_ATTEMPT_SECONDS: don't start an attempt the budget would cut almost
    #   at once; 10 s is the slowest healthy fallback seen (gemini-2.5-flash,
    #   2.5-10 s, #482).
    # - _DEMOTE_SECONDS: how long a model that timed out is tried last.
    _ATTEMPT_CAP_SECONDS = _HTTP_TIMEOUT_SECONDS + 15.0
    _CHAIN_BUDGET_SECONDS = 150.0
    _MIN_ATTEMPT_SECONDS = 10.0
    _DEMOTE_SECONDS = 600.0

    @staticmethod
    def _classify_error(exc: Exception) -> str | None:
        """Return 'timeout', 'retryable', 'terminal', or None (non-fallback) for an exception."""
        current: BaseException | None = exc
        while current is not None:
            if isinstance(current, LLMClient._TIMEOUT_ERRORS):
                return "timeout"
            code: int | None = None
            if isinstance(current, GeminiAPIError):
                code = getattr(current, "code", None)
                # A bad or expired key. Any other 400 is about the request.
                if code == 400 and "API_KEY_INVALID" in str(current):
                    return "terminal"
            elif isinstance(current, OpenAIRateLimitError):
                return "retryable"
            elif isinstance(current, OpenAIAPIStatusError):
                code = current.status_code
            elif isinstance(current, AnthropicRateLimitError):
                return "retryable"
            elif isinstance(current, AnthropicAPIStatusError):
                code = current.status_code

            if code in LLMClient._TIMEOUT_STATUS_CODES:
                return "timeout"
            if code in LLMClient._RETRYABLE_STATUS_CODES:
                return "retryable"
            if code in LLMClient._TERMINAL_FALLBACK_STATUS_CODES:
                return "terminal"
            current = current.__cause__
        return None

    @staticmethod
    def _is_fallback_error(exc: Exception) -> bool:
        """Check if an exception (or its cause chain) should trigger chain fallback."""
        return LLMClient._classify_error(exc) is not None

    async def _call_with_fallback(
        self,
        build_kwargs: Callable[[ModelEntry], dict[str, Any]],
        response_model: type[T],
        kind: CallKind,
    ) -> T:
        """Try each model in settings.model_chain within _CHAIN_BUDGET_SECONDS.

        Falls back on timeout/retryable/terminal errors. A model that timed out
        is demoted (tried last for this kind of call) for _DEMOTE_SECONDS; it is
        never dropped, so a chain whose other models are failing still reaches it.
        """
        loop = asyncio.get_running_loop()
        start = loop.time()
        deadline = start + self._CHAIN_BUDGET_SECONDS
        chain = self._attempt_order(start, kind)
        last_exc: Exception | None = None
        missing_client: HTTPException | None = None
        retryable_attempts = 0
        # One entry per attempt, for the give-up log line.
        outcomes: list[str] = []
        for i, entry in enumerate(chain):
            if deadline - loop.time() < self._MIN_ATTEMPT_SECONDS:
                outcomes.append(f"{entry.model}:no-budget")
                break
            key = (kind, entry.provider, entry.model)
            try:
                client = self._get_client(entry.provider)
            except HTTPException as e:
                # No API key for this provider: skip it like a config error. Since
                # demotion can reorder the chain, aborting here would let a keyless
                # fallback stand in front of a demoted primary and 500 every call.
                missing_client = missing_client or e
                outcomes.append(f"{entry.model}:no-client")
                continue
            kwargs = build_kwargs(entry)
            t0 = loop.time()
            attempt_deadline = min(t0 + self._ATTEMPT_CAP_SECONDS, deadline)
            cut = asyncio.timeout_at(attempt_deadline)
            try:
                logger.info(
                    "LLM call: provider=%s model=%s response_model=%s",
                    entry.provider.value,
                    entry.model,
                    response_model.__name__,
                )
                # Usage is read off every response instructor gets, re-asks
                # included, in its completion:response hook. The completion it
                # returns is no source: instructor sums re-ask usage onto it for
                # OpenAI and Anthropic but not for google-genai, whose re-asked
                # calls it would under-count. Recorded however the attempt ends:
                # a model that answered and then failed (output it could not
                # repair, the attempt cap) was billed for those answers.
                attempts: list[LlmCallUsage] = []
                hooks = instructor.hooks.Hooks()
                hooks.on(
                    "completion:response",
                    functools.partial(
                        append_response_usage, entry.provider.value, entry.model, attempts
                    ),
                )
                if entry.provider == LLMProvider.OPENAI:
                    hooks.on(
                        "completion:response",
                        functools.partial(_warn_if_no_tool_call, entry.model),
                    )
                # Declared, not inferred: instructor 1.18 types the parsed half
                # of create_with_completion as Any (1.17 gave T), and returning
                # an Any from this T-typed function fails mypy strict
                # (no-any-return). An annotation holds on both versions where a
                # cast(T, ...) would be a redundant cast on 1.17.
                result: T
                try:
                    async with cut:
                        result, _ = await client.chat.completions.create_with_completion(
                            model=entry.model,
                            response_model=response_model,
                            max_retries=MAX_LLM_RETRIES,
                            hooks=hooks,
                            **kwargs,
                        )
                finally:
                    usage = sum_usage(attempts)
                    if usage is not None:
                        record_call_usage(usage)
                # A success lifts the demotion only if this attempt started after the
                # demotion was recorded: a slow call that began earlier says nothing
                # about the model since.
                until = self._demoted_until.get(key)
                if until is not None and t0 >= until - self._DEMOTE_SECONDS:
                    del self._demoted_until[key]
                now = loop.time()
                logger.info(
                    "LLM call completed: provider=%s model=%s elapsed=%.1fs chain=%.1fs "
                    "requests=%d tokens(prompt/completion/total)=%s/%s/%s",
                    entry.provider.value,
                    entry.model,
                    now - t0,
                    now - start,
                    len(attempts),
                    usage.prompt_tokens if usage else "?",
                    usage.completion_tokens if usage else "?",
                    usage.total_tokens if usage else "?",
                )
                _answered_by.set(entry)
                return result
            # CancelledError (shutdown, an outer cancel) is a BaseException and
            # passes through untouched; only the cut above turns into TimeoutError.
            except Exception as e:
                last_exc = e
                now = loop.time()
                elapsed = now - t0
                if cut.expired() and attempt_deadline == deadline:
                    # Cut by the CHAIN budget, not by this model's own cap: it may
                    # be healthy and merely started late, so it is not demoted.
                    outcomes.append(f"{entry.model}:budget:{elapsed:.1f}s")
                    break
                classification = self._classify_error(e)
                outcomes.append(f"{entry.model}:{classification or 'error'}:{elapsed:.1f}s")
                if classification is None and entry == _first_choice.get():
                    # A first choice is a model on trial (an experiment arm). Any
                    # failure of it, a 400 on our schema or output instructor
                    # cannot repair included, hands the request to the configured
                    # chain as first_choice promises, and the model sits out for
                    # _DEMOTE_SECONDS so the next requests do not pay for it too.
                    self._demoted_until[key] = now + self._DEMOTE_SECONDS
                    logger.warning(
                        "First-choice %s/%s failed after %.1fs; using the chain and "
                        "trying it last for %.0fs: %r",
                        entry.provider.value,
                        entry.model,
                        elapsed,
                        self._DEMOTE_SECONDS,
                        e,
                    )
                    continue
                if classification is None:
                    logger.exception(
                        "LLM call failed on %s/%s after %.1fs with non-fallback error; aborting chain",
                        entry.provider.value,
                        entry.model,
                        elapsed,
                    )
                    break
                if classification == "terminal":
                    logger.warning(
                        "Terminal error on %s/%s after %.1fs (config issue), trying next immediately: %r",
                        entry.provider.value,
                        entry.model,
                        elapsed,
                        e,
                    )
                    # The user gets an answer from the next model, so nothing else
                    # would say that this one is gone (2026-12-20: the Gemini
                    # credit ran out and only a test noticed).
                    alert_owner(
                        "llm-model-off",
                        f"{entry.provider.value}/{entry.model} refuses every call: the "
                        "key expired or was revoked (400, 401, 403), no credit is left "
                        "(402) or the model was retired (404). The other models in "
                        "LLM_MODELS take over.",
                    )
                    continue
                # %r, not %s: str() of a bare TimeoutError is empty. (Wrapped by
                # instructor it still prints little; "timed out" + elapsed say it.)
                if classification == "timeout":
                    self._demoted_until[key] = now + self._DEMOTE_SECONDS
                    logger.warning(
                        "LLM %s/%s timed out after %.1fs; trying it last for %.0fs: %r",
                        entry.provider.value,
                        entry.model,
                        elapsed,
                        self._DEMOTE_SECONDS,
                        e,
                    )
                else:
                    logger.warning(
                        "Retryable error on %s/%s after %.1fs: %r",
                        entry.provider.value,
                        entry.model,
                        elapsed,
                        e,
                    )
                retryable_attempts += 1
                # Skip the sleep if there's no next provider to hand off to —
                # we're about to raise 502 anyway, don't tack on ~10s of dead wait.
                if i == len(chain) - 1:
                    continue
                delay = min(2 ** (retryable_attempts - 1), self._BACKOFF_CAP_SECONDS) + random.uniform(0, 0.5)
                if now + delay + self._MIN_ATTEMPT_SECONDS > deadline:
                    outcomes.append("stop:no-budget-for-next")
                    break
                await asyncio.sleep(delay)
        logger.warning(
            "LLM chain gave up after %.1fs (budget %.0fs): %s",
            loop.time() - start,
            self._CHAIN_BUDGET_SECONDS,
            ", ".join(outcomes),
        )
        # Both raises below hand the user an error, so the owner hears of it.
        failure = last_exc or missing_client
        alert_owner(
            "llm-chain-failed",
            f"A {kind} call gave up after {len(outcomes)} chain step(s) and the user "
            f"got an error. Last error: "
            f"{type(failure).__name__ if failure else 'none, the chain is empty'}. "
            "The steps are in the backend log ('LLM chain gave up').",
        )
        if last_exc is None and missing_client is not None:
            # Nothing was even attempted: every entry lacked a key. Keep the 500.
            raise missing_client
        raise LocalizedHTTPException(502, _UNAVAILABLE_KEY[kind]) from last_exc

    def _attempt_order(self, now: float, kind: CallKind) -> list[ModelEntry]:
        """settings.model_chain, led by any first_choice() model, with models
        currently demoted for `kind` moved to the end.

        Demote, never drop: the stable sort keeps that order within each group,
        so a demoted first choice goes last like any other model.
        """
        chain = settings.model_chain
        first = _first_choice.get()
        if first is not None:
            chain = [first, *(e for e in chain if e != first)]
        # ponytail: after a demotion expires, every request that STARTS before the
        # first re-probe finishes (up to the 60 s deadline) tries the model first;
        # add a single-flight probe (one caller re-probes, the rest keep it last)
        # if traffic ever makes that hurt.
        return sorted(
            chain,
            key=lambda e: self._demoted_until.get((kind, e.provider, e.model), 0.0) > now,
        )

    async def chat_json(
        self,
        system_prompt: str,
        user_prompt: str,
        response_model: type[T],
        mock_context: dict[str, Any] | None = None,
        mock: bool = False,
    ) -> T:
        """
        Forces the LLM to return data that perfectly validates against the injected Pydantic model.
        """
        _answered_by.set(None)  # a mock answer must not inherit the last real model
        if mock or settings.llm_mock:
            from app.models.plan_models import ReceiptScanResponse
            if response_model is ReceiptScanResponse:
                return self._mock_vision_response(response_model)
            return self._mock_response(response_model, mock_context)

        messages: list[object] = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]

        def build_kwargs(entry: ModelEntry) -> dict[str, Any]:
            return {"messages": messages, **_provider_kwargs(entry)}

        return await self._call_with_fallback(build_kwargs, response_model, "text")

    async def chat_vision_json(
        self,
        system_prompt: str,
        user_prompt: str,
        image_base64: str,
        image_media_type: str,
        response_model: type[T],
        mock: bool = False,
    ) -> T:
        """
        Sends an image + text prompt to the LLM and forces the response into a Pydantic model.
        Both GPT-4o-mini and Gemini 2.5 Flash support vision natively.
        """
        if mock or settings.llm_mock:
            return self._mock_vision_response(response_model)

        image_bytes = base64.b64decode(image_base64)

        def build_kwargs(entry: ModelEntry) -> dict[str, Any]:
            if entry.provider == LLMProvider.ANTHROPIC:
                return {
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {
                            "role": "user",
                            "content": [
                                {
                                    "type": "image",
                                    "source": {
                                        "type": "base64",
                                        "media_type": image_media_type,
                                        "data": image_base64,
                                    },
                                },
                                {"type": "text", "text": user_prompt},
                            ],
                        },
                    ],
                    **_provider_kwargs(entry),
                }
            if entry.provider == LLMProvider.OPENAI:
                # Responses API input parts (see openai_instructor), not the
                # chat-completions "text" / "image_url" shapes below.
                return {
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {
                            "role": "user",
                            "content": [
                                {"type": "input_text", "text": user_prompt},
                                {
                                    "type": "input_image",
                                    "image_url": f"data:{image_media_type};base64,{image_base64}",
                                    "detail": "auto",
                                },
                            ],
                        },
                    ],
                    **_provider_kwargs(entry),
                }
            if entry.provider == LLMProvider.DEEPSEEK:
                return {
                    "messages": [
                        ChatCompletionSystemMessageParam(role="system", content=system_prompt),
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": user_prompt},
                                {
                                    "type": "image_url",
                                    "image_url": {
                                        "url": f"data:{image_media_type};base64,{image_base64}",
                                    },
                                },
                            ],
                        },
                    ],
                }
            # Gemini: native genai Content/Part objects for multimodal input
            return {
                "messages": [
                    ChatCompletionSystemMessageParam(role="system", content=system_prompt),
                    genai_types.Content(
                        role="user",
                        parts=[
                            genai_types.Part(text=user_prompt),
                            genai_types.Part(
                                inline_data=genai_types.Blob(
                                    mime_type=image_media_type,
                                    data=image_bytes,
                                )
                            ),
                        ],
                    ),
                ],
                **_provider_kwargs(entry),
            }

        return await self._call_with_fallback(build_kwargs, response_model, "vision")

    # Six rotating days of dishes from the seeded demo fridge. A day starts at
    # its day_index (6 is the first below) and goes on to the next days' dishes
    # when it has to avoid its own.
    _MOCK_MEAL_TEMPLATES: list[list[dict[str, Any]]] = [
        [  # day 6
            {
                "name": "Omelette with Greek Yogurt",
                "meal_type": "breakfast",
                "meal_type_label": "Breakfast",
                "ingredients": [
                    {"name": "eggs", "quantity_grams": 120, "canonical_name": "egg"},
                    {"name": "greek yogurt", "quantity_grams": 150},
                    {"name": "lemons", "quantity_grams": 30, "canonical_name": "lemon"},
                ],
                "steps": [
                    "Whisk eggs and season with salt and pepper.",
                    "Cook in a non-stick pan over medium heat until set.",
                    "Serve with Greek yogurt and a squeeze of lemon.",
                ],
                "total_time_minutes": 10,
            },
            {
                "name": "Garlic Chicken with Spinach Rice",
                "meal_type": "lunch",
                "meal_type_label": "Lunch",
                "ingredients": [
                    {"name": "chicken breast", "quantity_grams": 200},
                    {"name": "rice", "quantity_grams": 150},
                    {"name": "baby spinach", "quantity_grams": 80},
                    {"name": "garlic", "quantity_grams": 10},
                    {"name": "olive oil", "quantity_grams": 20},
                ],
                "steps": [
                    "Cook rice according to package instructions.",
                    "Season chicken with garlic and a pinch of salt.",
                    "Sear chicken in olive oil for 6 minutes per side until golden.",
                    "Wilt spinach in the same pan for 2 minutes.",
                    "Serve chicken over spinach rice.",
                ],
                "total_time_minutes": 30,
            },
            {
                "name": "Cherry Tomato Pasta",
                "meal_type": "dinner",
                "meal_type_label": "Dinner",
                "ingredients": [
                    {"name": "pasta", "quantity_grams": 200},
                    {"name": "cherry tomatoes", "quantity_grams": 200},
                    {"name": "garlic", "quantity_grams": 10},
                    {"name": "olive oil", "quantity_grams": 30},
                    {"name": "cheddar cheese", "quantity_grams": 40},
                ],
                "steps": [
                    "Boil pasta in salted water until al dente.",
                    "Halve cherry tomatoes and sauté with garlic in olive oil for 5 minutes.",
                    "Toss pasta with the tomato sauce.",
                    "Finish with grated cheddar cheese.",
                ],
                "total_time_minutes": 20,
            },
            {
                "name": "Greek Yogurt with Lemon",
                "meal_type": "snack",
                "meal_type_label": "Snack",
                "ingredients": [
                    {"name": "greek yogurt", "quantity_grams": 150},
                    {"name": "lemons", "quantity_grams": 20, "canonical_name": "lemon"},
                ],
                "steps": ["Drizzle lemon juice over Greek yogurt and enjoy."],
                "total_time_minutes": 3,
            },
        ],
        [  # day 1
            {
                "name": "Scrambled Eggs with Cheddar",
                "meal_type": "breakfast",
                "meal_type_label": "Breakfast",
                "ingredients": [
                    {"name": "eggs", "quantity_grams": 180, "canonical_name": "egg"},
                    {"name": "cheddar cheese", "quantity_grams": 50},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Beat eggs with salt and pepper.",
                    "Cook in olive oil over low heat, stirring gently.",
                    "Fold in cheddar cheese just before serving.",
                ],
                "total_time_minutes": 10,
            },
            {
                "name": "Spinach and Tomato Chicken Salad",
                "meal_type": "lunch",
                "meal_type_label": "Lunch",
                "ingredients": [
                    {"name": "baby spinach", "quantity_grams": 120},
                    {"name": "cherry tomatoes", "quantity_grams": 150},
                    {"name": "chicken breast", "quantity_grams": 150},
                    {"name": "olive oil", "quantity_grams": 20},
                    {"name": "lemons", "quantity_grams": 30, "canonical_name": "lemon"},
                ],
                "steps": [
                    "Grill or pan-fry chicken breast until cooked through, then slice.",
                    "Combine spinach, halved cherry tomatoes, and sliced chicken.",
                    "Dress with olive oil and lemon juice.",
                ],
                "total_time_minutes": 20,
            },
            {
                "name": "Baked Chicken with Onion and Rice",
                "meal_type": "dinner",
                "meal_type_label": "Dinner",
                "ingredients": [
                    {"name": "chicken breast", "quantity_grams": 250},
                    {"name": "rice", "quantity_grams": 180},
                    {"name": "onions", "quantity_grams": 120, "canonical_name": "onion"},
                    {"name": "olive oil", "quantity_grams": 20},
                    {"name": "garlic", "quantity_grams": 10},
                ],
                "steps": [
                    "Preheat oven to 200°C.",
                    "Slice onions and spread in a baking dish with olive oil and garlic.",
                    "Place chicken on top, season, and bake for 25 minutes.",
                    "Serve with steamed rice.",
                ],
                "total_time_minutes": 45,
            },
            {
                "name": "Cheddar Slices",
                "meal_type": "snack",
                "meal_type_label": "Snack",
                "ingredients": [
                    {"name": "cheddar cheese", "quantity_grams": 60},
                ],
                "steps": ["Slice cheddar and serve as a snack."],
                "total_time_minutes": 2,
            },
        ],
        [  # day 2
            {
                "name": "Eggs with Greek Yogurt",
                "meal_type": "breakfast",
                "meal_type_label": "Breakfast",
                "ingredients": [
                    {"name": "eggs", "quantity_grams": 180, "canonical_name": "egg"},
                    {"name": "greek yogurt", "quantity_grams": 100},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Fry eggs in olive oil over medium heat.",
                    "Serve with a side of Greek yogurt.",
                ],
                "total_time_minutes": 8,
            },
            {
                "name": "Cheesy Pasta with Spinach",
                "meal_type": "lunch",
                "meal_type_label": "Lunch",
                "ingredients": [
                    {"name": "pasta", "quantity_grams": 180},
                    {"name": "cheddar cheese", "quantity_grams": 80},
                    {"name": "baby spinach", "quantity_grams": 100},
                    {"name": "olive oil", "quantity_grams": 20},
                    {"name": "garlic", "quantity_grams": 10},
                ],
                "steps": [
                    "Boil pasta in salted water.",
                    "Sauté garlic in olive oil, add spinach and wilt for 2 minutes.",
                    "Toss pasta with spinach and stir in cheddar until melted.",
                ],
                "total_time_minutes": 20,
            },
            {
                "name": "Lemon Chicken with Cherry Tomatoes",
                "meal_type": "dinner",
                "meal_type_label": "Dinner",
                "ingredients": [
                    {"name": "chicken breast", "quantity_grams": 280},
                    {"name": "cherry tomatoes", "quantity_grams": 180},
                    {"name": "lemons", "quantity_grams": 50, "canonical_name": "lemon"},
                    {"name": "olive oil", "quantity_grams": 30},
                    {"name": "garlic", "quantity_grams": 10},
                ],
                "steps": [
                    "Marinate chicken in lemon juice, olive oil, and garlic for 10 minutes.",
                    "Sear in a hot pan for 6 minutes per side.",
                    "Add halved cherry tomatoes and cook 3 more minutes.",
                    "Serve with remaining lemon wedges.",
                ],
                "total_time_minutes": 30,
            },
            {
                "name": "Chilled Greek Yogurt",
                "meal_type": "snack",
                "meal_type_label": "Snack",
                "ingredients": [
                    {"name": "greek yogurt", "quantity_grams": 150},
                ],
                "steps": ["Serve Greek yogurt chilled as an afternoon snack."],
                "total_time_minutes": 2,
            },
        ],
        [  # day 3
            {
                "name": "Baked Eggs with Spinach",
                "meal_type": "breakfast",
                "meal_type_label": "Breakfast",
                "ingredients": [
                    {"name": "eggs", "quantity_grams": 180, "canonical_name": "egg"},
                    {"name": "baby spinach", "quantity_grams": 60},
                    {"name": "cheddar cheese", "quantity_grams": 30},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Preheat oven to 200°C.",
                    "Wilt spinach in olive oil for 2 minutes and spread it in a small baking dish.",
                    "Crack the eggs on top, sprinkle with grated cheddar and bake for 12 minutes, until the yolks are firm.",
                ],
                "total_time_minutes": 20,
            },
            {
                "name": "Tomato Soup with Rice",
                "meal_type": "lunch",
                "meal_type_label": "Lunch",
                "ingredients": [
                    {"name": "cherry tomatoes", "quantity_grams": 350},
                    {"name": "onions", "quantity_grams": 120, "canonical_name": "onion"},
                    {"name": "rice", "quantity_grams": 80},
                    {"name": "garlic", "quantity_grams": 10},
                    {"name": "olive oil", "quantity_grams": 20},
                ],
                "steps": [
                    "Cook rice according to package instructions.",
                    "Soften chopped onion and garlic in olive oil for 5 minutes.",
                    "Add tomatoes and 600 ml of water, simmer for 15 minutes and blend.",
                    "Stir in the rice and season with salt and pepper.",
                ],
                "total_time_minutes": 30,
            },
            {
                "name": "Creamy Chicken Pasta with Spinach",
                "meal_type": "dinner",
                "meal_type_label": "Dinner",
                "ingredients": [
                    {"name": "chicken breast", "quantity_grams": 250},
                    {"name": "pasta", "quantity_grams": 180},
                    {"name": "baby spinach", "quantity_grams": 100},
                    {"name": "greek yogurt", "quantity_grams": 100},
                    {"name": "garlic", "quantity_grams": 10},
                    {"name": "olive oil", "quantity_grams": 20},
                ],
                "steps": [
                    "Boil pasta in salted water until al dente.",
                    "Dice the chicken and fry it in olive oil for 8 minutes, until cooked through.",
                    "Add garlic and spinach and cook for 2 more minutes.",
                    "Take the pan off the heat, stir in the yogurt and toss with the pasta.",
                ],
                "total_time_minutes": 25,
            },
            {
                "name": "Cherry Tomatoes with Cheddar",
                "meal_type": "snack",
                "meal_type_label": "Snack",
                "ingredients": [
                    {"name": "cherry tomatoes", "quantity_grams": 100},
                    {"name": "cheddar cheese", "quantity_grams": 40},
                ],
                "steps": [
                    "Halve the tomatoes and serve them with cubes of cheddar.",
                ],
                "total_time_minutes": 3,
            },
        ],
        [  # day 4
            {
                "name": "Cheddar and Tomato Omelette",
                "meal_type": "breakfast",
                "meal_type_label": "Breakfast",
                "ingredients": [
                    {"name": "eggs", "quantity_grams": 180, "canonical_name": "egg"},
                    {"name": "cheddar cheese", "quantity_grams": 40},
                    {"name": "cherry tomatoes", "quantity_grams": 80},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Beat eggs with salt and pepper.",
                    "Cook in a non-stick pan over medium heat until set.",
                    "Top with halved tomatoes and grated cheddar and fold in half.",
                ],
                "total_time_minutes": 12,
            },
            {
                "name": "Fried Rice with Egg and Spinach",
                "meal_type": "lunch",
                "meal_type_label": "Lunch",
                "ingredients": [
                    {"name": "rice", "quantity_grams": 150},
                    {"name": "eggs", "quantity_grams": 120, "canonical_name": "egg"},
                    {"name": "baby spinach", "quantity_grams": 80},
                    {"name": "onions", "quantity_grams": 60, "canonical_name": "onion"},
                    {"name": "olive oil", "quantity_grams": 20},
                ],
                "steps": [
                    "Cook rice according to package instructions.",
                    "Fry chopped onion in olive oil for 3 minutes, then add spinach and let it wilt.",
                    "Pour in the beaten eggs and stir until they set.",
                    "Mix in the rice and season with salt and pepper.",
                ],
                "total_time_minutes": 25,
            },
            {
                "name": "Yogurt Marinated Chicken with Rice",
                "meal_type": "dinner",
                "meal_type_label": "Dinner",
                "ingredients": [
                    {"name": "chicken breast", "quantity_grams": 280},
                    {"name": "greek yogurt", "quantity_grams": 100},
                    {"name": "lemons", "quantity_grams": 30, "canonical_name": "lemon"},
                    {"name": "garlic", "quantity_grams": 10},
                    {"name": "rice", "quantity_grams": 160},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Mix yogurt, lemon juice, crushed garlic and a pinch of salt, coat the chicken in it and leave it in the fridge for 30 minutes.",
                    "Preheat oven to 200°C.",
                    "Place the chicken in an oiled baking dish and bake for 25 minutes, until cooked through.",
                    "Serve with steamed rice.",
                ],
                "total_time_minutes": 65,
            },
            {
                "name": "Hard-Boiled Egg with Tomatoes",
                "meal_type": "snack",
                "meal_type_label": "Snack",
                "ingredients": [
                    {"name": "eggs", "quantity_grams": 60, "canonical_name": "egg"},
                    {"name": "cherry tomatoes", "quantity_grams": 80},
                ],
                "steps": [
                    "Boil the egg for 10 minutes, peel it and serve it with halved tomatoes.",
                ],
                "total_time_minutes": 12,
            },
        ],
        [  # day 5
            {
                "name": "Fried Eggs on Garlic Spinach",
                "meal_type": "breakfast",
                "meal_type_label": "Breakfast",
                "ingredients": [
                    {"name": "eggs", "quantity_grams": 180, "canonical_name": "egg"},
                    {"name": "baby spinach", "quantity_grams": 120},
                    {"name": "garlic", "quantity_grams": 5},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Wilt spinach with garlic in olive oil for 3 minutes and move it to a plate.",
                    "Fry eggs in olive oil over medium heat.",
                    "Serve them on the spinach.",
                ],
                "total_time_minutes": 10,
            },
            {
                "name": "Pasta Salad with Chicken and Tomatoes",
                "meal_type": "lunch",
                "meal_type_label": "Lunch",
                "ingredients": [
                    {"name": "pasta", "quantity_grams": 160},
                    {"name": "chicken breast", "quantity_grams": 150},
                    {"name": "cherry tomatoes", "quantity_grams": 150},
                    {"name": "greek yogurt", "quantity_grams": 60},
                    {"name": "lemons", "quantity_grams": 20, "canonical_name": "lemon"},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Boil pasta in salted water until al dente.",
                    "Dice the chicken and fry it in olive oil for 8 minutes, until cooked through.",
                    "Mix the yogurt with lemon juice, salt and pepper.",
                    "Combine the pasta, chicken and halved tomatoes with the dressing.",
                ],
                "total_time_minutes": 25,
            },
            {
                "name": "Baked Rice with Tomatoes and Cheddar",
                "meal_type": "dinner",
                "meal_type_label": "Dinner",
                "ingredients": [
                    {"name": "rice", "quantity_grams": 200},
                    {"name": "cherry tomatoes", "quantity_grams": 200},
                    {"name": "onions", "quantity_grams": 100, "canonical_name": "onion"},
                    {"name": "cheddar cheese", "quantity_grams": 80},
                    {"name": "olive oil", "quantity_grams": 20},
                ],
                "steps": [
                    "Cook rice according to package instructions.",
                    "Soften chopped onion in olive oil for 5 minutes, add halved tomatoes and cook for 5 more minutes.",
                    "Mix with the rice in a baking dish, top with grated cheddar and bake at 200°C for 15 minutes.",
                ],
                "total_time_minutes": 45,
            },
            {
                "name": "Yogurt Dip with Tomatoes",
                "meal_type": "snack",
                "meal_type_label": "Snack",
                "ingredients": [
                    {"name": "greek yogurt", "quantity_grams": 100},
                    {"name": "garlic", "quantity_grams": 5},
                    {"name": "lemons", "quantity_grams": 10, "canonical_name": "lemon"},
                    {"name": "cherry tomatoes", "quantity_grams": 100},
                ],
                "steps": [
                    "Mix the yogurt with crushed garlic, lemon juice and salt and serve it with the tomatoes.",
                ],
                "total_time_minutes": 5,
            },
        ],
    ]

    # For whoever the dishes above do not suit, and for when they run out: no
    # meat and none of the 14 allergens, so everybody can be offered these. They
    # need food the demo's fridge does not have, hence not in the rotation.
    _MOCK_MEALS_FOR_EVERYBODY: list[list[dict[str, Any]]] = [
        [
            {
                "name": "Rice Porridge with Apples",
                "meal_type": "breakfast",
                "meal_type_label": "Breakfast",
                "ingredients": [
                    {"name": "rice", "quantity_grams": 80},
                    {"name": "apples", "quantity_grams": 150, "canonical_name": "apple"},
                    {"name": "cinnamon", "quantity_grams": 2},
                ],
                "steps": [
                    "Cook the rice in 400 ml of water with a pinch of salt over low heat for 25 minutes until creamy.",
                    "Grate the apples, stir them in and sprinkle with cinnamon.",
                ],
                "total_time_minutes": 30,
            },
            {
                "name": "Lentil Soup with Tomatoes",
                "meal_type": "lunch",
                "meal_type_label": "Lunch",
                "ingredients": [
                    {"name": "red lentils", "quantity_grams": 100, "canonical_name": "red lentil"},
                    {"name": "cherry tomatoes", "quantity_grams": 150, "canonical_name": "cherry tomato"},
                    {"name": "onions", "quantity_grams": 60, "canonical_name": "onion"},
                    {"name": "garlic", "quantity_grams": 5},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Fry the chopped onion and garlic in olive oil for 4 minutes.",
                    "Add the lentils, halved tomatoes and 500 ml of water and simmer for 20 minutes.",
                    "Season with salt and pepper and blend half of the soup.",
                ],
                "total_time_minutes": 30,
            },
            {
                "name": "Chickpeas with Spinach and Rice",
                "meal_type": "dinner",
                "meal_type_label": "Dinner",
                "ingredients": [
                    {"name": "chickpeas", "quantity_grams": 240, "canonical_name": "chickpea"},
                    {"name": "baby spinach", "quantity_grams": 100},
                    {"name": "rice", "quantity_grams": 150},
                    {"name": "onions", "quantity_grams": 60, "canonical_name": "onion"},
                    {"name": "garlic", "quantity_grams": 10},
                    {"name": "olive oil", "quantity_grams": 15},
                ],
                "steps": [
                    "Cook the rice until tender.",
                    "Fry the chopped onion and garlic in olive oil, then add the drained chickpeas for 5 minutes.",
                    "Stir in the spinach until it wilts, season with salt and serve with the rice.",
                ],
                "total_time_minutes": 25,
            },
            {
                "name": "Baked Apple with Cinnamon",
                "meal_type": "snack",
                "meal_type_label": "Snack",
                "ingredients": [
                    {"name": "apples", "quantity_grams": 180, "canonical_name": "apple"},
                    {"name": "cinnamon", "quantity_grams": 2},
                ],
                "steps": [
                    "Core the apple, fill it with cinnamon and bake at 180 °C for 20 minutes.",
                ],
                "total_time_minutes": 25,
            },
        ],
        [
            {
                "name": "Fried Potatoes with Spinach and Tomatoes",
                "meal_type": "breakfast",
                "meal_type_label": "Breakfast",
                "ingredients": [
                    {"name": "potatoes", "quantity_grams": 300, "canonical_name": "potato"},
                    {"name": "baby spinach", "quantity_grams": 60},
                    {"name": "cherry tomatoes", "quantity_grams": 100, "canonical_name": "cherry tomato"},
                    {"name": "olive oil", "quantity_grams": 15},
                ],
                "steps": [
                    "Fry the diced potatoes in olive oil over medium heat for 15 minutes until golden.",
                    "Add the tomatoes and spinach for 3 minutes and season with salt.",
                ],
                "total_time_minutes": 25,
            },
            {
                "name": "Rice Salad with Chickpeas and Lemon",
                "meal_type": "lunch",
                "meal_type_label": "Lunch",
                "ingredients": [
                    {"name": "rice", "quantity_grams": 120},
                    {"name": "chickpeas", "quantity_grams": 120, "canonical_name": "chickpea"},
                    {"name": "cherry tomatoes", "quantity_grams": 120, "canonical_name": "cherry tomato"},
                    {"name": "lemons", "quantity_grams": 30, "canonical_name": "lemon"},
                    {"name": "olive oil", "quantity_grams": 15},
                ],
                "steps": [
                    "Cook the rice and let it cool.",
                    "Mix it with the drained chickpeas and halved tomatoes.",
                    "Dress with lemon juice, olive oil and salt.",
                ],
                "total_time_minutes": 25,
            },
            {
                "name": "Baked Potatoes with White Beans",
                "meal_type": "dinner",
                "meal_type_label": "Dinner",
                "ingredients": [
                    {"name": "potatoes", "quantity_grams": 400, "canonical_name": "potato"},
                    {"name": "white beans", "quantity_grams": 240, "canonical_name": "white bean"},
                    {"name": "cherry tomatoes", "quantity_grams": 150, "canonical_name": "cherry tomato"},
                    {"name": "garlic", "quantity_grams": 10},
                    {"name": "olive oil", "quantity_grams": 20},
                ],
                "steps": [
                    "Toss the potato wedges in half of the olive oil and salt and bake at 200 °C for 25 minutes.",
                    "Add the drained beans, tomatoes, garlic and the rest of the oil and bake for 12 more minutes.",
                ],
                "total_time_minutes": 45,
            },
            {
                "name": "Tomatoes with White Bean Dip",
                "meal_type": "snack",
                "meal_type_label": "Snack",
                "ingredients": [
                    {"name": "white beans", "quantity_grams": 120, "canonical_name": "white bean"},
                    {"name": "garlic", "quantity_grams": 3},
                    {"name": "lemons", "quantity_grams": 15, "canonical_name": "lemon"},
                    {"name": "olive oil", "quantity_grams": 10},
                    {"name": "cherry tomatoes", "quantity_grams": 100, "canonical_name": "cherry tomato"},
                ],
                "steps": [
                    "Blend the drained beans with garlic, lemon juice, olive oil and salt and serve with the tomatoes.",
                ],
                "total_time_minutes": 10,
            },
        ],
        [
            {
                "name": "Warm Rice with Pears and Cinnamon",
                "meal_type": "breakfast",
                "meal_type_label": "Breakfast",
                "ingredients": [
                    {"name": "rice", "quantity_grams": 80},
                    {"name": "pears", "quantity_grams": 150, "canonical_name": "pear"},
                    {"name": "cinnamon", "quantity_grams": 2},
                ],
                "steps": [
                    "Cook the rice until soft.",
                    "Simmer the sliced pears with 50 ml of water and cinnamon for 5 minutes and spoon them over the rice.",
                ],
                "total_time_minutes": 20,
            },
            {
                "name": "Potato Soup with Spinach",
                "meal_type": "lunch",
                "meal_type_label": "Lunch",
                "ingredients": [
                    {"name": "potatoes", "quantity_grams": 300, "canonical_name": "potato"},
                    {"name": "onions", "quantity_grams": 60, "canonical_name": "onion"},
                    {"name": "baby spinach", "quantity_grams": 60},
                    {"name": "garlic", "quantity_grams": 5},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Fry the chopped onion in olive oil for 4 minutes.",
                    "Add the diced potatoes, garlic and 600 ml of water and cook for 18 minutes.",
                    "Stir in the spinach, season with salt and mash a few of the potatoes to thicken it.",
                ],
                "total_time_minutes": 30,
            },
            {
                "name": "Tomato and Lentil Stew with Rice",
                "meal_type": "dinner",
                "meal_type_label": "Dinner",
                "ingredients": [
                    {"name": "red lentils", "quantity_grams": 120, "canonical_name": "red lentil"},
                    {"name": "cherry tomatoes", "quantity_grams": 200, "canonical_name": "cherry tomato"},
                    {"name": "rice", "quantity_grams": 150},
                    {"name": "onions", "quantity_grams": 60, "canonical_name": "onion"},
                    {"name": "garlic", "quantity_grams": 10},
                    {"name": "olive oil", "quantity_grams": 15},
                ],
                "steps": [
                    "Cook the rice.",
                    "Fry the chopped onion and garlic in olive oil, add the lentils, tomatoes and 300 ml of water.",
                    "Simmer for 18 minutes, season with salt and pepper and serve with the rice.",
                ],
                "total_time_minutes": 30,
            },
            {
                "name": "Roasted Chickpeas",
                "meal_type": "snack",
                "meal_type_label": "Snack",
                "ingredients": [
                    {"name": "chickpeas", "quantity_grams": 120, "canonical_name": "chickpea"},
                    {"name": "olive oil", "quantity_grams": 10},
                ],
                "steps": [
                    "Pat the drained chickpeas dry, toss them in olive oil and salt and roast at 200 °C for 30 minutes.",
                ],
                "total_time_minutes": 35,
            },
        ],
    ]

    # Meal types to assign for 1–5 meals per day
    _MOCK_MEAL_SLOTS = [
        [],                                             # 0 (unused)
        ["lunch"],                                      # 1
        ["breakfast", "dinner"],                        # 2
        ["breakfast", "lunch", "dinner"],               # 3
        ["breakfast", "lunch", "dinner", "snack"],      # 4
        ["breakfast", "lunch", "dinner", "snack", "snack"],  # 5
    ]

    # Which of the four kinds of canned dish stands in for a slot. The rest,
    # main courses and sides among them, get a dinner.
    _MOCK_DISH_KIND = {
        "breakfast": "breakfast", "sweet_breakfast": "breakfast",
        "savory_breakfast": "breakfast", "brunch": "breakfast",
        "lunch": "lunch", "light_lunch": "lunch", "soup": "lunch",
        "snack": "snack", "dessert": "snack",
    }

    @staticmethod
    def _mock_response(response_model: type[T], mock_context: dict[str, Any] | None = None) -> T:
        """Deterministic fake response used in demo/dev mode: a dish for each slot,
        none of ``past_meals`` as long as there is another, and never one of
        ``unfit`` (their English names). ``avoided`` has a set of them for each
        food somebody would rather not have, left out while a dish remains."""
        context = mock_context or {}
        if "canned" in context:
            return response_model.model_validate(context["canned"])
        meals_per_day = max(1, min(int(context.get("meals_per_day", 3)), 5))
        slots: list[str] = context.get("slots") or LLMClient._MOCK_MEAL_SLOTS[meals_per_day]

        turn = int(context.get("day_index", 1))
        unfit = frozenset(context.get("unfit", ()))
        avoided: list[frozenset[str]] = [dishes for dishes in context.get("avoided", ()) if dishes]
        usual, spare = LLMClient._MOCK_MEAL_TEMPLATES, LLMClient._MOCK_MEALS_FOR_EVERYBODY
        # Whoever the usual dishes partly do not suit goes round all of them, or
        # the one breakfast without milk would be the answer every time.
        pools = [[*usual, *spare]] if unfit or avoided else [usual, spare]
        in_language = meal_in_czech if context.get("language") == "Czech" else dict

        taken = set(context.get("past_meals", ()))
        meals: list[dict[str, Any]] = []
        for slot in slots:
            kind = LLMClient._MOCK_DISH_KIND.get(slot, "dinner")
            names = {dish["name"] for day in [*usual, *spare] for dish in day if dish["meal_type"] == kind}
            left_out = unfit
            for dishes_with_it in avoided:
                if names - left_out - dishes_with_it:
                    left_out |= dishes_with_it
            fitting: list[dict[str, Any]] = []
            for pool in pools:
                dishes = [
                    in_language(dish) for day in pool for dish in day
                    if dish["meal_type"] == kind and dish["name"] not in left_out
                ]
                start = turn % max(1, len(dishes))
                fitting += dishes[start:] + dishes[:start]
            dish = next((d for d in fitting if d["name"] not in taken), fitting[0])
            taken.add(dish["name"])
            meals.append({**dish, "meal_type": slot})

        return response_model.model_validate({"meals": meals})

    @staticmethod
    def _mock_vision_response(response_model: type[T]) -> T:
        """Deterministic fake response for vision/receipt scanning in development."""
        return response_model.model_validate({
            "purchase_date": "2026-03-10",
            "items": [
                {"name": "chicken breast", "quantity_grams": 500, "item_type": "ingredient", "shelf_life_days": 3,
                 "unit": "g"},
                {"name": "rice", "quantity_grams": 1000, "item_type": "ingredient", "shelf_life_days": 365,
                 "unit": "g"},
                {"name": "olive oil", "quantity_grams": 500, "item_type": "ingredient", "shelf_life_days": 540,
                 "unit": "ml"},
                {"name": "chocolate bar", "quantity_grams": 100, "item_type": "ready_to_eat", "shelf_life_days": 180,
                 "unit": "ks", "count": 1},
            ]
        })


def _provider_kwargs(entry: ModelEntry) -> dict[str, Any]:
    """Request arguments one provider needs and the others must not get.

    Anthropic: an output cap is mandatory, and tool_choice stays "auto".
    instructor would otherwise FORCE its tool, which the current Claude models
    reject alongside their default thinking (Opus 5.5 and Sonnet 5.5 400 on a
    forced tool_choice at all). With one tool on offer Claude calls it; an answer
    that does not (the prompts ask for "JSON", not for a tool) is a validation
    failure, which instructor re-asks like any other, and the evals count.

    OpenAI: store=False. The Responses API keeps every response for later
    retrieval unless told not to (chat completions did not), and nothing here
    reads one back, so the user's request would sit at OpenAI for nothing.

    Gemini: the adjustable safety filters are off, text and vision alike
    (owner's decision, 2026-11-01). Google's own default for 2.5 and later
    models is off as well, and instructor sends OFF for any call that names no
    settings; stating it here keeps either from changing it unseen. A false
    block on cooking language (raw fish, knives, alcohol) would fail a user's
    plan, and the output reaches only the user who asked. Google's
    non-adjustable protections, such as child safety, apply regardless.
    """
    if entry.provider == LLMProvider.ANTHROPIC:
        return {"max_tokens": _ANTHROPIC_MAX_TOKENS, "tool_choice": {"type": "auto"}}
    if entry.provider == LLMProvider.OPENAI:
        return {"store": False}
    if entry.provider == LLMProvider.GEMINI:
        return {"safety_settings": list(_GEMINI_SAFETY_OFF)}
    return {}


def gemini_instructor(
    api_key: str,
    timeout_ms: int = int(_HTTP_TIMEOUT_SECONDS * 1000),
    base_url: str | None = None,
) -> instructor.AsyncInstructor:
    """Gemini through google-genai (instructor GENAI_STRUCTURED_OUTPUTS), with
    store=false on every request, as for OpenAI.

    While a project's logging is on, AI Studio stores each GenerateContent
    request for its logs page (55 days by default), and the per-request flag
    wins over that setting. It rides in the client's extra_body because
    instructor builds the request config itself and keeps only a few fields of
    the caller's config; store is not one of them, so passing it there would
    vanish without a word.

    The API version is pinned to v1beta, the 2.x default. google-genai 3
    switched the default to v1, which has no -latest aliases
    (gemini-flash-lite-latest is in the prod chain): every call to one would
    404. ``base_url`` is for tests."""
    options = HttpOptionsDict(
        api_version="v1beta", timeout=timeout_ms, extra_body={"store": False}
    )
    if base_url is not None:
        options["base_url"] = base_url
    return instructor.from_genai(
        genai.Client(api_key=api_key, http_options=options),
        use_async=True,
        mode=instructor.Mode.GENAI_STRUCTURED_OUTPUTS,
    )


def openai_instructor(sdk: AsyncOpenAI) -> instructor.AsyncInstructor:
    """OpenAI through the Responses API (instructor RESPONSES_TOOLS).

    Chat completions refuses function tools on the current reasoning models
    (gpt-5.6 and gpt-6) unless reasoning is off, and gpt-6.1 takes tools only
    here. Reasoning off is not an option: gpt-6-luna without it put cheddar and
    milk in a milk-allergy plan in the evals (2026-10-31), and with it was
    clean. So reasoning stays at the model's default, which is what passed."""
    return instructor.from_openai(sdk, mode=instructor.Mode.RESPONSES_TOOLS)


def _warn_if_no_tool_call(model: str, response: object) -> None:
    """instructor ``completion:response`` hook for OpenAI: log why a Responses
    reply carries no usable tool call.

    On such a reply (cut by the content filter or the output limit, a refusal,
    plain text) instructor falls through to its chat-completions parser, which
    fails on the missing `choices`: an AttributeError in 1.15.4, a re-asked
    "No choices in OpenAI response" in 1.17 (what CI installs). Either is
    all the chain's log would otherwise show; the status, the incomplete reason
    and any refusal exist only on the reply."""
    status = getattr(response, "status", None)
    output = getattr(response, "output", None) or []
    if status == "completed" and any(
        getattr(item, "type", None) == "function_call" and getattr(item, "arguments", None)
        for item in output
    ):
        return
    # Whether, not the words: the model may repeat the request in them.
    refused = any(
        getattr(part, "type", None) == "refusal"
        for item in output
        if getattr(item, "type", None) == "message"
        for part in getattr(item, "content", None) or []
    )
    logger.warning(
        "OpenAI %s answered without a usable tool call: status=%s reason=%s refused=%s",
        model,
        status,
        getattr(getattr(response, "incomplete_details", None), "reason", None),
        refused,
    )


# Maps each provider to the Settings attribute holding its (already
# placeholder-normalized) API key. Kept next to the check that consumes it.
_PROVIDER_KEY_ATTR: dict[LLMProvider, str] = {
    LLMProvider.GEMINI: "gemini_api_key",
    LLMProvider.OPENAI: "openai_api_key",
    LLMProvider.DEEPSEEK: "deepseek_api_key",
    LLMProvider.ANTHROPIC: "anthropic_api_key",
}


def check_model_chain_keys() -> None:
    """Log — at startup — whether every provider in the configured fallback chain
    actually has an API key. Deliberately never raises: a misconfigured *fallback*
    shouldn't block boot, but a keyless entry should be loud in the logs instead
    of silent until it's hit mid-incident (the worst time to discover it).

    - Keyless PRIMARY (head of chain) → ERROR: no LLM call can succeed.
    - Keyless FALLBACK entry → WARNING: works until that provider is reached,
      then the "fallback" is a no-op.
    - Fully-keyed but single-provider chain → INFO nudge: a provider-wide outage
      (this session's jsonref bug, a quota wall, a Google outage) has no escape
      hatch. Add a funded non-primary entry to LLM_MODELS for real resilience.
    """
    chain = settings.model_chain
    if not chain:
        logger.error("LLM model chain is empty — no LLM calls can be served.")
        return

    for position, entry in enumerate(chain):
        key_attr = _PROVIDER_KEY_ATTR.get(entry.provider)
        has_key = bool(getattr(settings, key_attr, None)) if key_attr else False
        if has_key:
            continue
        env_var = key_attr.upper() if key_attr else "the provider key"
        if position == 0:
            logger.error(
                "LLM primary provider '%s' (model=%s) has no API key — every LLM "
                "call will fail until %s is set.",
                entry.provider.value, entry.model, env_var,
            )
        else:
            logger.warning(
                "LLM fallback provider '%s' (model=%s, chain position %d) has no "
                "API key — fallback to it is a no-op. Set %s for cross-provider "
                "resilience.",
                entry.provider.value, entry.model, position, env_var,
            )

    if len({entry.provider for entry in chain}) == 1:
        only = chain[0].provider.value
        # Prod runs a single-provider Gemini chain, so this fires on EVERY boot.
        # Without the second sentence it would stand there recommending exactly
        # the change the disclosure tripwire below flags as a violation — two log
        # lines from one function arguing past each other. The advice is still
        # right; it is the ordering that matters.
        logger.info(
            "LLM model chain is single-provider (%s) — a provider-wide outage has "
            "no fallback. Adding a funded non-%s entry to LLM_MODELS improves "
            "resilience, but every entry receives user dietary data: disclose the "
            "provider in frontend/privacy.html and add it to DISCLOSED_PROVIDERS "
            "first, then change the chain.",
            only, only,
        )

    _warn_if_chain_contradicts_privacy_policy(chain)


#: Providers the published privacy policy names as recipients of user content.
#: frontend/privacy.html tells users their dietary restrictions and allergies —
#: health data, and for halal/kosher religious belief — go to Google and, some of
#: the time, to OpenAI, and to nobody else. That page is a public promise; this
#: set is the code's copy of it. OpenAI joined it with the policy of 2026-11-01.
DISCLOSED_PROVIDERS = frozenset({LLMProvider.GEMINI, LLMProvider.OPENAI})


def _warn_if_chain_contradicts_privacy_policy(chain: list[ModelEntry]) -> None:
    """Shout if LLM_MODELS routes user content to a provider we never disclosed.

    **This is a compliance tripwire, not a resilience one.** Every entry in the
    chain receives the full generation prompt — declared allergens, diet types
    (including halal/kosher/diabetic/baby-food), the free-text avoid-list and the
    user's whole fridge. Adding a provider to LLM_MODELS therefore silently makes
    the published privacy policy false, and nothing else in the system would
    notice.

    The trap is concrete rather than hypothetical: `.env.example` once shipped
    `openai/gpt-4o-mini` as a fallback entry, so the single most natural ops move
    — copy the example into prod — would have started sending health data to an
    undisclosed processor. Flagged in review of the privacy-policy PR.

    Deliberately a log line, not a raise: refusing to boot over a *disclosure*
    mismatch would turn a paperwork problem into an outage, and the operator may
    genuinely intend the change and be about to update the policy. It is an
    ERROR (not a warning) because a silently-false privacy policy is a
    regulatory problem, not a tidiness one.
    """
    undisclosed = sorted(
        {e.provider.value for e in chain if e.provider not in DISCLOSED_PROVIDERS}
    )
    if not undisclosed:
        return
    logger.error(
        "LLM_MODELS routes user content to UNDISCLOSED provider(s): %s. "
        "frontend/privacy.html names every company that receives users' dietary "
        "restrictions and allergies, and this one is not among them. Every chain "
        "entry receives that data, so the published policy is now inaccurate — "
        "update it (and this module's DISCLOSED_PROVIDERS) or remove the "
        "provider from LLM_MODELS.",
        ", ".join(undisclosed),
    )


llm_client = LLMClient()
