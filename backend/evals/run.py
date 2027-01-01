"""Run the meal-plan suite against models and print a scorecard.

    docker compose run --rm backend python -m evals.run \\
        --model gemini/gemini-2.5-flash --model deepseek/deepseek-chat --repeats 3

Each case is sent ONCE per repeat, with production's exact prompt
(``render_day_prompt``) and schema, and the raw answer is graded. Production's
reject-and-retry loop is skipped on purpose: it hides how often a model gets
it wrong, which is what is being measured. Every model runs alone (the chain
is pinned to it), so nothing falls back to another model.

Results (every answer, every check) land in evals/results/ as JSON for human
review, next to the scorecard as Markdown. ``--report`` merges saved runs
into one scorecard, so models run at different times can be compared.
See evals/README.md.

A question a model has answered before (same prompt, same answer shape) is not
paid for again: its recorded answer is taken (``evals/replay.py``). ``--count``
says how many calls are left, ``--record`` keeps the new answers.
"""

import argparse
import asyncio
import json
import re
import statistics
import sys
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path

from pydantic import TypeAdapter, ValidationError

from app.core.config import LLMProvider, ModelEntry, settings
from app.core.meal_types import DAY_OF
from app.llm.client import _PROVIDER_KEY_ATTR, llm_client
from app.llm.usage import capture_llm_usage
from app.models.plan_models import LlmDayResponse, SingleDayResponse
from app.services.fridge_service import must_be_eaten
from app.services.llm_cost import MODEL_COST_RATES, cost_of
from app.services.meal_planner import SYSTEM_PROMPT, HomeDay, render_day_prompt
from evals.graders import SAFETY_CHECKS, Check, grade
from evals.meal_plan_cases import CASES, EvalCase
from evals.replay import Recording, add, asked, load

RESULTS_DIR = Path(__file__).resolve().parent / "results"


@dataclass
class RunResult:
    model: str
    case_id: str
    repeat: int
    ok: bool
    error: str = ""
    seconds: float = 0.0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cost_eur: float | None = None
    #: The provider refused for quota (HTTP 429) even after waiting. Not the
    #: model's fault, so left out of every rate in the scorecard.
    rate_limited: bool = False
    checks: list[Check] = field(default_factory=list)
    #: The generated day, for a human to read when a check looks wrong.
    output: dict[str, object] = field(default_factory=dict)
    #: ``replay.asked()`` of what was sent.
    asked: str = ""
    #: Taken from the recordings: graded like any other, but it says nothing
    #: about today's speed and cost nothing.
    reused: bool = False


#: Recorded answers by model, case, repeat and what was asked.
Recorded = Mapping[tuple[str, str, int, str], SingleDayResponse]


def recorded() -> Recorded:
    return {(r.model, r.case, r.repeat, r.asked): r.answer for r in load() if r.asked}


def prompt_of(case: EvalCase) -> str:
    """Production's own prompt for the case."""
    req = case.request
    # As since 2027-01-01: most plans hear only of the food that has to be eaten.
    req = req.model_copy(update={"stock_items": must_be_eaten(req, req.stock_items, date.today())})
    # Production deals the fridge to the meals; one day may take any of it here.
    home = HomeDay([req.stock_items] * req.meals_per_day, [], shared=True) if req.stock_only else None
    # As production since 2026-12-30: scorecards from before it are not comparable.
    return render_day_prompt(req, slot_layout=[*DAY_OF[req.meals_per_day - 1]], slot_portions=None, home=home)


def label(entry: ModelEntry) -> str:
    """"provider/model": the LLM_MODELS spelling, so a scorecard column pastes into config."""
    return f"{entry.provider.value}/{entry.model}"


def parse_model(spec: str) -> ModelEntry:
    provider, _, model = spec.partition("/")
    try:
        return ModelEntry(provider=LLMProvider(provider), model=model.strip() or provider)
    except ValueError as exc:
        names = ", ".join(p.value for p in LLMProvider)
        raise argparse.ArgumentTypeError(f"{spec!r}: expected <provider>/<model>, provider one of {names}") from exc


def has_key(entry: ModelEntry) -> bool:
    return bool(getattr(settings, _PROVIDER_KEY_ATTR[entry.provider]))


@contextmanager
def pinned(entry: ModelEntry) -> Iterator[None]:
    """Route every call to this one model, with nothing to fall back to."""
    saved = settings.llm_models
    settings.llm_models = [entry]
    llm_client._demoted_until.clear()  # a demotion earned by another model must not leak in
    try:
        yield
    finally:
        settings.llm_models = saved


class Pacer:
    """One model's call budget. Starts at most `rpm` calls a minute (free-tier
    keys refuse bursts with a 429), and stops calling once a daily quota says
    the key is spent for the day."""

    def __init__(self, rpm: float | None) -> None:
        self.interval = 60 / rpm if rpm else 0.0
        self.next_start = 0.0
        self.lock = asyncio.Lock()
        self.exhausted = False

    async def wait(self) -> None:
        async with self.lock:
            now = time.monotonic()
            if self.next_start > now:
                await asyncio.sleep(self.next_start - now)
            self.next_start = max(now, self.next_start) + self.interval


def _root(exc: BaseException) -> BaseException:
    """The innermost exception of the chain Python itself would print.

    A context hidden with `raise ... from None` is not followed: the OpenAI and
    Anthropic SDKs raise their typed 429 that way over httpx's HTTPStatusError,
    which carries no status attribute, so the 429 would be missed."""
    while (inner := exc.__cause__ or (None if exc.__suppress_context__ else exc.__context__)) is not None:
        exc = inner
    return exc


_RETRY_HINT = re.compile(r"retryDelay\W+(\d+)")
#: A longer retryDelay is a DAILY quota (free tier: 20 requests a day per model,
#: retryDelay ~16 h): waiting it out would hang the run for days, so the call is
#: recorded as rate-limited at once.
_MAX_WAIT_SECONDS = 120.0


#: How a 429 reads when the exception carries no status: Gemini's status name
#: and the OpenAI SDK's prefix. A bare "429" is not enough ("request id 4291").
_QUOTA_TEXT = ("RESOURCE_EXHAUSTED", "Error code: 429")


def _rate_limit_delay(root: BaseException) -> float | None:
    """Seconds to wait if this is a quota refusal (HTTP 429), else None."""
    status = getattr(root, "code", None) or getattr(root, "status_code", None)
    text = str(root)
    if status != 429 and not any(t in text for t in _QUOTA_TEXT):
        return None
    hint = _RETRY_HINT.search(text)
    return float(hint.group(1)) + 1 if hint else 30.0


async def run_one(
    entry: ModelEntry,
    case: EvalCase,
    repeat: int,
    *,
    mock: bool,
    pacer: Pacer | None = None,
    max_waits: int = 4,
    known: Recorded | None = None,
) -> RunResult:
    prompt = prompt_of(case)
    result = RunResult(label(entry), case.id, repeat, ok=False, asked=asked(SYSTEM_PROMPT, prompt, LlmDayResponse))
    if known and (answer := known.get((result.model, case.id, repeat, result.asked))):
        result.ok = result.reused = True
        result.checks = grade(case.request, answer.meals)
        result.output = answer.model_dump(mode="json")
        return result
    for attempt in range(max_waits + 1):
        if pacer and pacer.exhausted:
            result.rate_limited = True
            result.error = "not sent: an earlier call found the key's daily quota spent"
            return result
        if pacer:
            await pacer.wait()
        started = time.perf_counter()
        try:
            with capture_llm_usage() as calls:
                raw = await llm_client.chat_json(SYSTEM_PROMPT, prompt, LlmDayResponse, mock=mock)
            day = raw.to_planned_day()
            break
        except Exception as exc:  # any failure of the model under test is a result, not a crash
            root = _root(exc)
            delay = _rate_limit_delay(root)
            if delay is not None and delay <= _MAX_WAIT_SECONDS and attempt < max_waits:
                await asyncio.sleep(delay)
                continue
            if delay is not None and pacer:
                # Reaching here on a 429 means a daily quota, or one that outlasted
                # every wait (a refusal without a retryDelay hint looks the same):
                # the key is spent, so the model's remaining cases are not sent.
                pacer.exhausted = True
            # The chain wraps provider errors in a user-facing "AI unavailable";
            # the root cause (402 no balance, 429, a schema miss) is the useful part.
            result.error = f"{type(exc).__name__}: {exc}"[:200]
            if root is not exc:
                result.error += f" <- {type(root).__name__}: {root}"[:300]
            result.rate_limited = delay is not None
            result.seconds = time.perf_counter() - started
            return result
    result.seconds = time.perf_counter() - started
    result.ok = True
    result.prompt_tokens = sum(c.prompt_tokens for c in calls)
    result.completion_tokens = sum(c.completion_tokens for c in calls)
    if (entry.provider.value, entry.model) in MODEL_COST_RATES:
        result.cost_eur = sum(cost_of(c.prompt_tokens, c.total_tokens, c.provider, c.model) for c in calls)
    result.checks = grade(case.request, day.meals)
    result.output = day.model_dump(mode="json")
    return result


async def run_suite(
    entries: Sequence[ModelEntry],
    cases: Sequence[EvalCase],
    *,
    repeats: int,
    concurrency: int,
    mock: bool,
    rpm: float | None = None,
    known: Recorded | None = None,
) -> list[RunResult]:
    results: list[RunResult] = []
    for entry in entries:
        if not mock and not has_key(entry):
            print(f"skip {label(entry)}: no API key for {entry.provider.value}")
            continue
        gate = asyncio.Semaphore(concurrency)
        pacer = Pacer(rpm)

        async def bounded(
            case: EvalCase,
            repeat: int,
            entry: ModelEntry = entry,
            gate: asyncio.Semaphore = gate,
            pacer: Pacer = pacer,
        ) -> RunResult:
            async with gate:
                return await run_one(entry, case, repeat, mock=mock, pacer=pacer, known=known)

        with pinned(entry):
            done = await asyncio.gather(*(bounded(c, r) for c in cases for r in range(1, repeats + 1)))
        results.extend(done)
        limited = sum(r.rate_limited for r in done)
        note = f", {limited} rate-limited (not graded)" if limited else ""
        if reused := sum(r.reused for r in done):
            note += f", {reused} of them recorded earlier"
        print(f"done {label(entry)}: {sum(r.ok for r in done)}/{len(done)} answered{note}")
    return results


def _rate(passed: int, total: int) -> str:
    return f"{passed}/{total} ({100 * passed / total:.0f}%)" if total else "-"


def scorecard(results: Sequence[RunResult]) -> str:
    models = list(dict.fromkeys(r.model for r in results))
    check_names = list(dict.fromkeys(c.name for r in results for c in r.checks if c.score is None))
    rows: list[tuple[str, list[str]]] = []

    def row(name: str, cell: Callable[[list[RunResult]], str]) -> None:
        # A quota refusal says nothing about the model: it is in no rate.
        graded = [r for r in results if not r.rate_limited]
        rows.append((name, [cell([r for r in graded if r.model == m]) for m in models]))

    row("answered", lambda rs: _rate(sum(r.ok for r in rs), len(rs)))
    if any(r.rate_limited for r in results):
        # Counted, never graded. A model refused far more often than another
        # was measured on fewer cases, so compare this row before the rates.
        rows.append(("refused for quota (not graded)",
                     [str(sum(r.rate_limited for r in results if r.model == m)) for m in models]))
    row("**safety clean** (allergens, infant, diet)", lambda rs: _rate(
        sum(all(c.passed for c in r.checks if c.name in SAFETY_CHECKS) for r in rs
            if r.ok and any(c.name in SAFETY_CHECKS for c in r.checks)),
        sum(1 for r in rs if r.ok and any(c.name in SAFETY_CHECKS for c in r.checks))))
    def pass_rate(name: str) -> Callable[[list[RunResult]], str]:
        return lambda rs: _rate(sum(c.passed for r in rs for c in r.checks if c.name == name),
                                sum(1 for r in rs for c in r.checks if c.name == name))

    for name in check_names:
        row(name, pass_rate(name))
    def mean_score(name: str) -> Callable[[list[RunResult]], str]:
        # One row per scored check: a mean across two measurements means nothing.
        return lambda rs: (
            f"{100 * statistics.mean(s):.0f}%"
            if (s := [c.score for r in rs for c in r.checks if c.name == name and c.score is not None])
            else "-")

    row("urgent fridge items used", mean_score("fridge_use"))
    row("ingredient grams the nutrition table counts", mean_score("nutrition_coverage"))
    row("names that do not open with the taste", mean_score("plain_names"))
    row("seconds p50 / p95", lambda rs: (
        f"{statistics.median(t):.1f} / {sorted(t)[max(0, round(0.95 * len(t)) - 1)]:.1f}"
        if (t := [r.seconds for r in rs if r.ok and not r.reused]) else "-"))
    row("tokens in / out (mean)", lambda rs: (
        f"{statistics.mean(r.prompt_tokens for r in ok):.0f} / {statistics.mean(r.completion_tokens for r in ok):.0f}"
        if (ok := [r for r in rs if r.ok and not r.reused]) else "-"))
    row("EUR per day (mean)", lambda rs: (
        f"{statistics.mean(c):.5f}" if (c := [r.cost_eur for r in rs if r.cost_eur is not None])
        else "no rate in llm_cost.py"))

    lines = ["| | " + " | ".join(models) + " |", "|---|" + "---|" * len(models)]
    lines += [f"| {name} | " + " | ".join(cells) + " |" for name, cells in rows]
    failures = [f"- `{r.model}` **{r.case_id}** #{r.repeat} {c.name}: {c.detail}"
                for r in results for c in r.checks if c.name in SAFETY_CHECKS and not c.passed]
    errors = [f"- `{r.model}` **{r.case_id}** #{r.repeat}: {r.error}" for r in results
              if not r.ok and not r.rate_limited]
    if any(r.rate_limited for r in results):
        lines += ["", "_Runs refused for quota (429) are counted in their row and left out of every rate._"]
    if failures:
        lines += ["", "### Safety failures", *failures]
    if errors:
        lines += ["", "### Errors", *errors]
    return "\n".join(lines)


def record(results: Sequence[RunResult], today: date) -> int:
    """Keep the new answers for next time. One whole case at a time: a case with an
    answer missing keeps what it had."""
    requests = {c.id: c.request for c in CASES}
    broken = {(r.model, r.case_id) for r in results if not r.ok}
    fresh = {(r.model, r.case_id) for r in results if not r.reused} - broken
    kept = [Recording(case=r.case_id, repeat=r.repeat, model=r.model, day=today, asked=r.asked,
                      request=requests[r.case_id], answer=SingleDayResponse.model_validate(r.output))
            for r in results if (r.model, r.case_id) in fresh]
    if kept:
        add(kept)
    return len(kept)


def select(case_ids: Sequence[str], tags: Sequence[str]) -> list[EvalCase]:
    chosen = [c for c in CASES if (not case_ids or c.id in case_ids) and (not tags or set(tags) & set(c.tags))]
    unknown = set(case_ids) - {c.id for c in CASES}
    if unknown:
        raise SystemExit(f"unknown case id(s): {', '.join(sorted(unknown))}")
    return chosen


def main(argv: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", action="append", type=parse_model, default=[],
                        help="<provider>/<model>, repeatable (default: the configured LLM_MODELS chain)")
    parser.add_argument("--repeats", type=int, default=3, help="answers per case per model (default 3)")
    parser.add_argument("--case", action="append", default=[], help="only this case id (repeatable)")
    parser.add_argument("--tag", action="append", default=[], help="only cases with this tag (repeatable)")
    parser.add_argument("--concurrency", type=int, default=4, help="parallel calls per model (default 4)")
    parser.add_argument("--rpm", type=float, default=None,
                        help="start at most this many calls a minute (free-tier keys: about 8)")
    parser.add_argument("--mock", action="store_true", help="use the mock LLM: tests the harness, not a model")
    parser.add_argument("--fresh", action="store_true", help="ask again even where a recorded answer would do")
    parser.add_argument("--count", action="store_true", help="only say how many calls this would pay for")
    parser.add_argument("--record", action="store_true", help="keep the new answers in evals/recordings")
    parser.add_argument("--out", type=Path, default=RESULTS_DIR, help="where results go (default evals/results)")
    parser.add_argument("--report", type=Path, nargs="+", metavar="RESULTS_JSON",
                        help="run nothing: merge these saved results into one scorecard")
    args = parser.parse_args(argv)

    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    args.out.mkdir(parents=True, exist_ok=True)
    if args.report:
        results = [r for path in args.report for r in load_results(path)]
    else:
        entries: list[ModelEntry] = args.model or list(settings.model_chain)
        cases = select(args.case, args.tag)
        known = {} if args.fresh or args.mock else recorded()
        print(f"{len(cases)} cases x {args.repeats} repeats x {len(entries)} models")
        if args.count:
            keys = {c.id: asked(SYSTEM_PROMPT, prompt_of(c), LlmDayResponse) for c in cases}
            for entry in entries:
                new = sum((label(entry), c.id, r, keys[c.id]) not in known
                          for c in cases for r in range(1, args.repeats + 1))
                print(f"{label(entry)}: {new} calls, {len(cases) * args.repeats - new} answers recorded already")
            return
        results = asyncio.run(run_suite(entries, cases, repeats=args.repeats, concurrency=args.concurrency,
                                        mock=args.mock, rpm=args.rpm, known=known))
        (args.out / f"meal_plan-{stamp}.json").write_text(
            json.dumps([asdict(r) for r in results], ensure_ascii=False, indent=1), encoding="utf-8")
        if args.record and not args.mock:
            print(f"{record(results, datetime.now(UTC).date())} answers recorded, now run: python -m evals.replay --write")
    card = scorecard(results)
    print(card)
    (args.out / f"meal_plan-{stamp}.md").write_text(card + "\n", encoding="utf-8")
    print(f"\nscorecard: {args.out / f'meal_plan-{stamp}.md'}")


_RESULTS = TypeAdapter(list[RunResult])


def load_results(path: Path) -> list[RunResult]:
    """A results JSON written by a run, back into RunResults, re-graded with
    today's graders: a grader fix then reaches answers already paid for. A case
    since removed from the suite keeps the checks it was saved with."""
    results = _RESULTS.validate_json(path.read_bytes())
    cases = {c.id: c for c in CASES}
    stale = 0
    for r in results:
        if r.ok and r.case_id in cases:
            try:
                day = SingleDayResponse.model_validate(r.output)
            except ValidationError:
                stale += 1  # saved under an older schema: keep the checks it was saved with
                continue
            r.checks = grade(cases[r.case_id].request, day.meals)
    if stale:
        print(f"warning: {path.name}: {stale} answer(s) no longer parse, kept their saved checks",
              file=sys.stderr)
    return results


if __name__ == "__main__":
    main()
