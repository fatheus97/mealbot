"""The admin's "How it works" tab: the list of workflows, its numbers and what was
measured about its steps. Everything counted here is made up."""

import ast
import json
from datetime import UTC, date, datetime, timedelta
from functools import cache
from pathlib import Path

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.workflow_evals import EVALS, SAME_RULE
from app.core.workflows import FLOWS, State, steps
from app.models.db_models import (
    FeedbackReport,
    LlmUsage,
    MachineCorrection,
    MachineGeneration,
    MealEntry,
    MealPlan,
    PageStepCount,
    RuleCount,
    User,
)
from app.models.workflow_schemas import WorkflowsResponse
from app.services.workflow_numbers import AI_STEPS, _Saved, _scan_changes, workflow_numbers

BACKEND = Path(__file__).resolve().parents[1]
STEPS = {step.id: step for step in steps()}


@cache
def _defined_in(path: Path) -> frozenset[str]:
    return frozenset(
        node.name for node in ast.parse(path.read_text(encoding="utf-8")).body
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef)
    )


def test_every_function_named_in_the_list_exists() -> None:
    """A renamed or deleted function would leave the drawing telling an old story."""
    ours = [step.code for step in STEPS.values() if step.code and step.code.startswith("app/")]
    assert len(ours) > 50
    for code in ours:
        path, _, function = code.partition(":")
        assert (BACKEND / path).is_file(), code
        assert function in _defined_in(BACKEND / path), code


def test_every_step_has_an_id_of_its_own_under_its_flow() -> None:
    assert len(STEPS) == len(steps())
    for flow in FLOWS:
        for stage in flow.stages:
            assert stage and all(step.id.startswith(f"{flow.id}.") for step in stage)


def test_what_is_only_planned_names_no_code_and_has_no_results() -> None:
    planned = {step.id for step in STEPS.values() if step.state is State.PLANNED}
    assert planned
    assert all(STEPS[step].code is None for step in planned)
    assert not planned & {result.step for result in EVALS}


def test_every_measurement_belongs_to_a_step() -> None:
    assert {result.step for result in EVALS} <= STEPS.keys()
    assert all(result.day >= date(2026, 10, 1) and result.after and result.how for result in EVALS)
    assert SAME_RULE.keys() <= STEPS.keys()
    measured = {result.step for result in EVALS}
    assert set(SAME_RULE.values()) <= measured and not SAME_RULE.keys() & measured


async def test_only_an_admin_sees_it(client: AsyncClient) -> None:
    assert (await client.get("/api/admin/stats/workflows")).status_code == 403


async def test_an_empty_database_gives_zeros_for_steps_that_exist(client: AsyncClient, db_session: AsyncSession, test_user: User) -> None:
    test_user.is_admin = True
    await db_session.flush()
    numbers = await workflow_numbers(db_session, date(2026, 12, 1))
    assert numbers.keys() <= STEPS.keys()
    assert set(AI_STEPS.values()) <= numbers.keys()
    resp = await client.get("/api/admin/stats/workflows")
    assert resp.status_code == 200, resp.text
    drawn = WorkflowsResponse.model_validate(resp.json())
    assert drawn.since == datetime.now(UTC).date() - timedelta(days=29)
    assert [flow.id for flow in drawn.flows] == [flow.id for flow in FLOWS]
    by_id = {step.id: step for flow in drawn.flows for stage in flow.stages for step in stage}
    assert by_id.keys() == STEPS.keys()
    assert sum(len(step.measured) for step in by_id.values() if step.id not in SAME_RULE) == len(EVALS)
    # Its rule is another step's, so are the results.
    assert by_id["now.wish"].measured == by_id["meal.wish"].measured != []
    assert (by_id["plan.menu"].path, by_id["plan.menu"].function) == ("backend/app/services/week_outline.py", "draft_week")
    assert (by_id["release.tests"].path, by_id["release.tests"].function) == (".github/workflows/ci.yml", None)
    newest = [result.day for result in by_id["plan.day"].measured]
    assert newest == sorted(newest, reverse=True)
    assert (await client.get("/api/admin/stats/workflows?days=0")).status_code == 422


def _food(name: str, grams: float, until: str | None = None) -> dict[str, object]:
    return {"name": name, "quantity_grams": grams, "expiration_date": until}


@pytest.fixture
async def busy_day(db_session: AsyncSession, test_user: User) -> None:
    """One plan, two scans, one of them corrected, and a day long ago."""
    user_id = test_user.id
    assert user_id is not None and test_user.household_id is not None
    first, *_ = settings.model_chain
    now, long_ago = datetime.now(UTC), datetime.now(UTC) - timedelta(days=40)

    def used(surface: str, model: str, at: datetime) -> LlmUsage:
        return LlmUsage(
            user_id=user_id, household_id=test_user.household_id, surface=surface, provider=first.provider.value,
            model=model, prompt_tokens=1000, completion_tokens=500, total_tokens=1500, created_at=at,
        )

    def made(surface: str, at: datetime = now, of: MealPlan | None = None, foods: list[dict[str, object]] | None = None) -> MachineGeneration:
        return MachineGeneration(
            user_id=user_id, surface=surface, output_json=json.dumps(foods or {}), created_at=at, meal_plan_id=of.id if of else None,
        )

    def food(name: str, grams: float, name_en: str | None = None) -> dict[str, object]:
        return {"name": name, "quantity_grams": grams, "name_en": name_en}

    rice = food("ryža", 160, "rice")

    meals = [
        {"name": "Rice", "meal_type": "lunch", "steps": ["Boil."], "ingredients": [rice], "grams_basis": 1},
        {"name": "Written before amounts were in grams", "meal_type": "lunch", "steps": ["Boil."], "ingredients": [rice]},
        # Two foods without a figure, each for another reason, are one meal that lacks some.
        {"name": "Zblunk", "meal_type": "dinner", "steps": ["Boil."], "ingredients": [rice, food("zblunk", 9, "zblunk"), food("čosi", 9)], "grams_basis": 1},
        {"name": "Leftovers", "meal_type": "lunch", "steps": ["Warm."], "ingredients": [], "leftover_of": {"day_index": 0, "meal_index": 0}},
    ]
    plan = MealPlan(
        household_id=test_user.household_id, created_by_user_id=user_id, days=1, meals_per_day=3, people_count=2,
        request_json=json.dumps({"language": "Slovak", "health_data_removed": True}), response_json=json.dumps({"days": [{"meals": meals}]}),
        confirmed_at=now, start_date=(now - timedelta(days=1)).date(),
    )
    dish = MealPlan(
        household_id=test_user.household_id, created_by_user_id=user_id, days=1, meals_per_day=1, people_count=2, kind="cook_now",
        request_json="{}", response_json="{}", confirmed_at=now, start_date=(now - timedelta(days=1)).date(),
    )
    # A repeated plan was never generated, whatever became of it.
    broken = MealPlan(
        household_id=test_user.household_id, days=1, meals_per_day=1, people_count=2, request_json="{}", response_json="{\"days\": 3}",
        confirmed_at=now,
    )
    db_session.add_all([plan, dish, broken])
    await db_session.flush()
    db_session.add_all([
        # The first two were yesterday, the third is for today and nobody can say yet.
        MealEntry(
            household_id=test_user.household_id, meal_plan_id=of.id or 0, day_index=day, meal_index=meal, name="x", meal_type="lunch", meal_json="{}", cooked_at=at,
        ) for of, day, meal, at in ((plan, 1, 1, now), (plan, 1, 2, None), (plan, 2, 1, None), (dish, 1, 1, now))
    ])
    scans = [made("receipt_scan", foods=foods) for foods in (
        [_food("milk", 1000), _food("flakes", 500, "2027-03-01")], [_food("bread", 400), _food("butter", 250)], [_food("eggs", 500)],
    )]
    db_session.add_all([
        # Of the two plans of today one was a draft, gone when the next one was made.
        *scans, made("meal_plan", of=plan), made("meal_plan"), made("regenerate"), made("meal_plan", long_ago),
        made("single_recipe"), made("single_recipe"), made("add_meal"),
        *(used("meal_plan", first.model, now) for _ in range(2)), used("meal_plan", "another-model", now),
        used("meal_plan", first.model, long_ago), used("food_lookup", "another-model", now),
        *(PageStepCount(day=now.date(), step="landing", locale="cs", utm_source=source, utm_campaign=campaign, utm_content=page, count=n)
          for source, campaign, page, n in (
              ("", "", "", 1), ("newsletter", "", "", 1), ("seznam", "cs-search-1", "lednice", 2), ("instagram", "", "", 1),
              ("chatgpt.com", "", "", 2), ("", "", "bezlepkovy-jidelnicek", 3),
          )),
        PageStepCount(day=now.date(), step="register_open", locale="cs", utm_source="", utm_campaign="", utm_content="", count=2),
        FeedbackReport(user_id=user_id, kind="bug", message="A made-up report", status="accepted"),
        FeedbackReport(user_id=user_id, kind="bug", message="Another one", status="spam"),
        *(RuleCount(day=now.date() - timedelta(days=ago), rule=rule, count=n) for ago, rule, n in (
            (0, "answers_read", 7), (1, "answers_read", 3), (1, "answers_allergen", 2), (40, "answers_allergen", 5), (0, "gave_up", 1),
            (0, "dishes_offered", 4), (0, "cap_reached", 3), (0, "names_asked", 4), (0, "names_answered", 3), (0, "meals_moved", 2), (0, "spoiling_grams", 900), (0, "spoiling_cooked", 600),
            (0, "answered.meal_plan", 4), (0, "seconds.meal_plan", 50), (0, "slow.meal_plan", 1), (0, "failed.meal_plan", 1), (0, "failed.receipt_scan", 2),
        )),
    ])
    await db_session.flush()
    # Two scans saved together, a first try that was saved again, and a whole fridge with a scan in it.
    first_try, together = json.dumps([_food("milk", 1)]), json.dumps([
        _food("milk", 1000), _food("oat flakes", 500, "2027-03-01"), _food("butter", 200),
    ])
    db_session.add_all([
        MachineCorrection(
            user_id=user_id, surface="receipt_merge", generation_id=scan.id, before_json=scan.output_json, after_json=after, context_json={"via": via},
        ) for scan, after, via in (
            (scans[0], first_try, "merge"), (scans[0], together, "merge"), (scans[1], together, "merge"), (scans[2], together, "replace"),
        )
    ])
    await db_session.flush()


@pytest.mark.usefixtures("busy_day")
async def test_the_numbers_are_those_of_the_days_asked_for(db_session: AsyncSession) -> None:
    async def of(days: int) -> dict[tuple[str, str], tuple[float, int | None]]:
        numbers = await workflow_numbers(db_session, datetime.now(UTC).date() - timedelta(days=days))
        return {(step, n.label): (n.value, n.of) for step, live in numbers.items() for n in live}

    week, year = await of(7), await of(365)
    assert week["plan.day", "Plans made"] == (2, None)
    assert week["plan.day", "Answered by today's first model"] == (2, 3)
    assert year["plan.day", "Plans made"] == (3, None)
    assert year["plan.day", "Answered by today's first model"] == (3, 4)
    # Three calls went into the two plans of the week, one into the older one.
    assert week["plan.day", "AI for one, on average"][0] > year["plan.day", "AI for one, on average"][0] > 0
    assert ("scan.receipt", "AI for one, on average") in week
    assert ("now.missing", "AI for one, on average") not in week  # none was made
    assert week["now.write", "Recipes cooked or kept"] == (1, 2)
    assert week["cook.done", "Meals cooked"] == (2, None)
    assert next(n for (_, label), n in week.items() if label.startswith("Grams of food that would spoil")) == (600, 900)
    assert week["cook.done", "Cooked, of the meals planned for days that are over"] == (1, 2)
    assert next(n for (step, label), n in week.items() if step == "meal.offered" and label.startswith("Said yes to")) == (1, 4)
    assert week["plan.budget", "Requests refused, the allowance was used up"] == (3, None)
    assert week["plan.another", "Times dishes were made again"] == (1, None)
    # The nightly job asks two models on purpose.
    assert week["nutrition.choose", "Calls to the AI"] == (1, None)
    assert ("nutrition.choose", "Answered by today's first model") not in week
    # milk stayed, flakes became oat flakes, bread was left out, butter got its weight; the eggs of the third scan are only read.
    assert {label.removeprefix("Foods ").removesuffix(", of all read"): n for (step, label), n in week.items() if step == "scan.check"} == {
        "renamed": (1, 5), "left out": (1, 5), "given another amount": (1, 5), "given another date": (0, 5),
    }
    assert week["plan.confirmed", "Plans confirmed"] == (1, 2)
    assert week["customer.page", "Visits"] == (10, None)
    assert week["customer.signup", "Opened the form"] == (2, 10)
    assert week["customer.page", "Of them nobody knows from where"] == (2, 10)
    assert week["customer.ads", "Visits through an ad"] == (2, 10)
    assert week["customer.posts", "Visits through a link on our Facebook or Instagram"] == (1, 10)
    assert week["customer.search", "Visits from ChatGPT"] == (2, 10)
    assert week["customer.search", "Visits that began on a page made for searching"] == (3, 10)
    assert {step: n for (step, label), n in week.items() if label.startswith(("Answered, counted", "Meals moved"))} == {
        "scan.question": (3, 4), "cook.moved": (2, None),
    }
    waits = {(step, label.split(",")[0]): n for (step, label), n in week.items() if label.startswith(("Until", "Waited", "Ended in"))}
    assert waits["plan.day", "Until the answer"] == (12.5, None)
    assert waits["plan.day", "Waited over 30 seconds"] == (1, 4)
    assert waits["plan.day", "Ended in an error"] == (1, 5)
    assert waits["scan.receipt", "Ended in an error"] == (2, 2)
    assert ("scan.receipt", "Until the answer") not in waits  # none came
    assert not any(step == "nutrition.choose" for step, _ in waits)  # at night nobody waits
    assert week["feedback.owner", "Taken"] == (1, 2)
    assert week["feedback.rules", "Turned down or spam"] == (1, 2)
    caught = {step: (value, of) for (step, label), (value, of) in week.items() if label.startswith("Answers sent back")}
    assert caught == {"plan.allergens": (2, 10), "plan.infants": (0, 10), "plan.diets": (0, 10)}


def test_what_was_changed_on_scans() -> None:
    def of(*saved: _Saved) -> list[float]:
        return [n.value for n in _scan_changes([], saved)]

    milk, bread = json.dumps([_food("milk", 1000)]), json.dumps([_food("bread", 400)])
    both, two = json.dumps([_food("milk", 1000), _food("bread", 400)]), json.dumps([_food("milk", 1000), _food("milk", 1000)])
    # Two people who each left out their milk are two milks, and so are two rows of one name.
    assert of(_Saved(1, 1, milk, "[]"), _Saved(2, 2, milk, "[]")) == of(_Saved(1, 1, two, "[]")) == [0, 2, 0, 0]
    # Saved together, then one of them again alone: its bread is no new name of the milk.
    assert of(_Saved(1, 1, milk, bread), _Saved(1, 2, bread, bread), _Saved(1, 2, bread, "[]")) == [0, 1, 0, 0]
    # One that cannot be read costs only itself.
    assert of(_Saved(1, 1, "{", "[]"), _Saved(1, 2, both, milk)) == [0, 1, 0, 0]


@pytest.mark.usefixtures("busy_day")
async def test_meals_with_every_figure(db_session: AsyncSession) -> None:
    """A leftover has its source's figures, and a plan that cannot be read costs only itself."""
    live = (await workflow_numbers(db_session, datetime.now(UTC).date()))["plan.nutrition"]
    assert [(n.label.split(":")[0].split(",")[0], n.value, n.of) for n in live] == [
        ("Meals with every figure", 1, 3), ("Meals with no figure at all", 1, 3), ("Missing", 1, 3), ("Missing", 0, 3), ("Missing", 0, 3),
    ]
