"""The recorded answers (evals/replay.py): what our rules make of them, and that a
question answered before is not paid for again."""

from datetime import date
from pathlib import Path

import pytest

from app.core.config import LLMProvider, ModelEntry
from app.core.meal_types import MealType
from app.llm.client import llm_client
from app.models.plan_models import (
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
    SingleDayResponse,
)
from app.services.meal_planner import SYSTEM_PROMPT
from evals import replay, run
from evals.meal_plan_cases import CASES
from evals.replay import NUMBERS, Number, Recording, add, asked, load, numbers, save, table
from evals.run import RunResult, prompt_of, record, run_one, run_suite, scorecard

ENTRY = ModelEntry(provider=LLMProvider.GEMINI, model="mock")


def recording(case: str = "a", *, model: str = "m", repeat: int = 1, key: str = "k", name: str = "Dish") -> Recording:
    meal = PlannedMeal(name=name, meal_type=MealType.MAIN_COURSE, steps=["Cook it."],
                       ingredients=[IngredientAmount(name="rice", quantity_grams=100)])
    return Recording(case=case, repeat=repeat, model=model, day=date(2026, 12, 30), asked=key,
                     request=MealPlanRequest(), answer=SingleDayResponse(meals=[meal]))


def test_our_rules_still_make_the_same_of_the_recorded_answers() -> None:
    assert table(numbers()) == NUMBERS.read_text(encoding="utf-8"), (
        "A rule or a table changed what it makes of the recorded answers. Look at it with "
        "`python -m evals.replay --examples 10`. If it is better, keep it with `--write`.")


def test_the_numbers_stand_on_enough_answers() -> None:
    # A recordings file that lost its lines would make every number a proud 0 of 0.
    by_step = {(n.step, n.what): n.of for n in numbers()}
    assert min(by_step.values()) > 5, by_step
    assert sum(len(r.answer.meals) for r in load()) > 1000


def test_what_was_saved_reads_back_and_makes_the_same_file(tmp_path: Path) -> None:
    file = tmp_path / "days.jsonl.gz"
    rows = [recording("b"), recording("a", name="Rýže s hráškem")]
    save(rows, file)
    first = file.read_bytes()
    assert load(file) == [rows[1], rows[0]]
    save(reversed(rows), file)
    assert file.read_bytes() == first


def test_new_answers_replace_only_the_same_models_answers_to_the_same_case(tmp_path: Path) -> None:
    file = tmp_path / "days.jsonl.gz"
    save([recording(repeat=1), recording(repeat=2), recording(model="other"), recording("b")], file)
    add([recording(repeat=1, key="new")], file)
    assert [(r.case, r.model, r.repeat, r.asked) for r in load(file)] == [
        ("a", "m", 1, "new"), ("a", "other", 1, "k"), ("b", "m", 1, "k")]


def test_a_run_with_fewer_repeats_keeps_the_other_answers_to_the_same_question(tmp_path: Path) -> None:
    file = tmp_path / "days.jsonl.gz"
    save([recording(repeat=1), recording(repeat=2), recording(repeat=3)], file)
    add([recording(repeat=1, name="Newer")], file)
    assert [(r.repeat, r.answer.meals[0].name) for r in load(file)] == [(1, "Newer"), (2, "Dish"), (3, "Dish")]


def test_another_prompt_or_another_shape_of_answer_is_another_question() -> None:
    base = asked("system", "prompt", LlmDayResponse)
    assert base == asked("system", "prompt", LlmDayResponse)
    assert len({base, asked("system", "prompt.", LlmDayResponse), asked("system.", "prompt", LlmDayResponse),
                asked("system", "prompt", SingleDayResponse)}) == 4


async def test_a_question_answered_before_is_not_asked_again(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_call(*args: object, **kwargs: object) -> LlmDayResponse:
        raise AssertionError("the model was asked")

    monkeypatch.setattr(llm_client, "chat_json", no_call)
    case = CASES[0]
    key = asked(SYSTEM_PROMPT, prompt_of(case), LlmDayResponse)
    known = {("gemini/mock", case.id, 1, key): recording().answer}

    first, second = await run_suite([ENTRY], [case], repeats=2, concurrency=1, mock=True, known=known)

    assert first.ok and first.reused and first.checks
    assert first.output == recording().answer.model_dump(mode="json")
    assert not second.reused and "the model was asked" in second.error
    changed = await run_one(ENTRY, case, 1, mock=True, known={("gemini/mock", case.id, 1, "older"): recording().answer})
    assert not changed.reused


def test_a_reused_answer_says_nothing_about_speed_or_cost() -> None:
    card = scorecard([RunResult("m", "c", 1, ok=True, seconds=8.0, prompt_tokens=10, completion_tokens=4),
                      RunResult("m", "c", 2, ok=True, reused=True)])
    assert "| seconds p50 / p95 | 8.0 / 8.0 |" in card
    assert "| tokens in / out (mean) | 10 / 4 |" in card
    assert "| answered | 2/2 (100%) |" in card


def test_only_whole_new_cases_are_recorded(monkeypatch: pytest.MonkeyPatch) -> None:
    kept: list[Recording] = []
    monkeypatch.setattr(run, "add", kept.extend)
    output = recording().answer.model_dump(mode="json")

    def result(case: str, repeat: int, *, ok: bool = True, reused: bool = False) -> RunResult:
        return RunResult("m", case, repeat, ok=ok, reused=reused, asked="k", output=output if ok else {})

    a, b, c = (x.id for x in CASES[:3])
    done = [result(a, 1), result(a, 2, reused=True), result(b, 1), result(b, 2, ok=False),
            result(c, 1, reused=True), result(c, 2, reused=True)]
    assert record(done, date(2026, 12, 30)) == 2
    assert [(r.case, r.repeat) for r in kept] == [(a, 1), (a, 2)]  # b lacks an answer, c has nothing new


def test_the_command_shows_what_changed(monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
                                        capsys: pytest.CaptureFixture[str]) -> None:
    # Made-up numbers: counting the real ones again takes most of a minute.
    rows = tuple(Number("plan.day", f"made-up number {i}", i, 9, ["an example"]) for i in range(3))
    monkeypatch.setattr(replay, "numbers", lambda since=date.min: rows)
    kept = tmp_path / "numbers.txt"
    kept.write_text(table(rows[:1]), encoding="utf-8")
    monkeypatch.setattr(replay, "NUMBERS", kept)
    replay.main(["--examples", "1"])
    lines = [line for line in capsys.readouterr().out.splitlines() if not line.startswith("  ")]
    assert not lines[0].endswith("(changed)") and all(line.endswith("(changed)") for line in lines[1:])
    replay.main(["--write"])
    assert "(changed)" not in capsys.readouterr().out
