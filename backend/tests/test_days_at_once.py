"""The days of a plan written at the same time, once the week outline has dealt
the week out to them (plan_service._write_at_once, PLAN_PARALLEL_DAYS).

The model is faked with a delay per day, so what is under test is what could go
wrong when the calls overlap: food given twice, a dish picked twice, leftovers
and order when a later day finishes first, the request's context, limits and
failures. "As one after another" means the same request with
PLAN_PARALLEL_DAYS=1, compared.
"""

import asyncio
import re
from datetime import date, timedelta
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from httpx import AsyncClient
from openai.types.completion_usage import CompletionUsage
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import SQLModel, col

from app.core.config import LLMProvider, ModelEntry, settings
from app.core.log_config import request_id_var
from app.core.meal_types import MealType
from app.core.request_context import user_date_var
from app.llm import client as llm_module
from app.llm.client import LLMClient, llm_client
from app.llm.usage import LlmCallUsage, record_call_usage
from app.models.db_models import LlmUsage, MachineGeneration, MealPlan, RuleCount
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    MealPlanResponse,
    StockItemDTO,
)
from app.services.allergen_screen import AllergenScreenError
from app.services.week_outline import OutlineDay, briefs_at_once, split_fridge

LAYOUT = ["savory_breakfast", "light_lunch", "hot_dinner"]
BODY: dict[str, object] = {"people_count": 2, "day_layouts": [LAYOUT] * 7}
#: A later day always answers before an earlier one that started with it.
LAST_FIRST = {day: 0.02 * (8 - day) for day in range(1, 8)}


def _fenced(kind: str, prompt: str) -> list[str]:
    """What the prompt lists in one of its fences."""
    found = re.search(rf'<user_content type="{kind}">(.*?)</user_content>', prompt, re.DOTALL)
    return [x for x in re.split(r" \| |, |\n\s*— ", found.group(1)) if x.strip()] if found else []


def _outline(prompt: str, untitled: set[str], uses: dict[str, list[str]]) -> dict[str, object]:
    """Titles every slot it is asked about "Dish <day>-<slot>"."""
    asked = [(n, f"{d}-{kind}") for n, d, kind in re.findall(r"^(\d+)\. day (\d), (\w+)", prompt, re.MULTILINE)]
    return {"meals": [
        {"slot": int(n), "taste": "savory", "main_en": f"food {name}", "protein_en": "", "dish": f"Dish {name}", "uses": uses.get(name, [])}
        for n, name in asked if name not in untitled
    ]}


def _day_of(prompt: str) -> int:
    """Which day a call writes, read off its planned titles."""
    found = re.search(r'"planned_dish">Dish (\d)-', prompt)
    assert found is not None
    return int(found.group(1))


def _answer(prompt: str) -> LlmDayResponse:
    """Cooks what the prompt says and picks "Choice" in an open slot, so it does
    not depend on when it is asked."""
    day = _day_of(prompt)
    slots = re.findall(r'^    \d\. (\w+): (?:<.*?>(.*?)<|a simple dish)', prompt, re.MULTILINE)
    return LlmDayResponse(meals=[
        GeneratedMeal(
            name=title or f"Choice {day}-{kind}", meal_type=MealType(kind), steps=["Cook it"],
            ingredients=[IngredientAmount(name="rice", quantity_grams=100 * day + n)],
        )
        for n, (kind, title) in enumerate(slots)
    ])


class SlowModel:
    """Stands in for llm_client.chat_json: day d takes ``delays[d]`` seconds."""

    def __init__(
        self, delays: dict[int, float] | None = None, untitled: set[str] | None = None,
        uses: dict[str, list[str]] | None = None, fails: dict[int, Exception] | None = None,
    ) -> None:
        self.delays, self.untitled = delays or {}, untitled or set()
        self.uses, self.fails = uses or {}, fails or {}
        self.prompts: dict[int, str] = {}
        self.finished: list[int] = []
        self.running: set[int] = set()
        self.most_at_once = 0
        self.day_of_task: dict[asyncio.Task[object] | None, int] = {}
        self.seen: list[tuple[ModelEntry | None, date | None, str | None]] = []

    async def __call__(
        self, system_prompt: str, user_prompt: str, response_model: type[BaseModel],
        mock_context: object = None, mock: bool = False,
    ) -> BaseModel:
        self.seen.append((llm_module._first_choice.get(), user_date_var.get(), request_id_var.get()))
        record_call_usage(LlmCallUsage(
            provider="gemini", model="m", prompt_tokens=10, completion_tokens=5, total_tokens=15,
        ))
        if response_model is not LlmDayResponse:
            return response_model.model_validate(_outline(user_prompt, self.untitled, self.uses))
        # Asked again after a screen rejection, a day has no titles left to tell it by.
        task = asyncio.current_task()
        if "planned_dish" in user_prompt:
            self.day_of_task[task] = _day_of(user_prompt)
        day = self.day_of_task[task]
        self.prompts[day] = user_prompt
        self.running.add(day)
        self.most_at_once = max(self.most_at_once, len(self.running))
        try:
            await asyncio.sleep(self.delays.get(day, 0.01))
        finally:
            self.running.discard(day)
        self.finished.append(day)
        if day in self.fails:
            raise self.fails[day]
        return _answer(user_prompt)

    def install(self, monkeypatch: pytest.MonkeyPatch, at_once: int = 4) -> SlowModel:
        monkeypatch.setattr(llm_client, "chat_json", self)
        monkeypatch.setattr(settings, "llm_mock", False)  # ci.env has it on
        monkeypatch.setattr(settings, "plan_parallel_days", at_once)
        return self


async def _rows(session: AsyncSession, table: type[SQLModel]) -> int:
    return len((await session.execute(select(table))).scalars().all())


# ── How many at once, and in which order it all ends up ─────────────────────

@pytest.mark.parametrize("at_once", [1, 4, 7])
async def test_no_more_calls_at_once_than_the_setting(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch, at_once: int,
) -> None:
    model = SlowModel().install(monkeypatch, at_once)
    resp = await client.post("/api/plan?days=7", headers=auth_headers, json=BODY)
    assert resp.status_code == 200, resp.text
    assert model.most_at_once == at_once
    assert len(model.finished) == 7


async def test_the_plan_is_the_same_as_one_after_another(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Days, leftovers, dates and shopping list, though the days finish in
    another order than they are eaten in."""
    monkeypatch.setattr(settings, "leftovers_enabled", True)
    await client.put("/api/fridge", headers=auth_headers, json=[{"name": "rice", "quantity_grams": 1000}])
    plans = {}
    for at_once in (1, 4):
        model = SlowModel(LAST_FIRST).install(monkeypatch, at_once)
        resp = await client.post(
            f"/api/plan?days=7&start_date={date.today()}", headers=auth_headers, json=BODY,
        )
        assert resp.status_code == 200, resp.text
        plans[at_once] = {k: resp.json()[k] for k in ("days", "shopping_list", "start_date")}
        assert (model.finished == sorted(model.finished)) is (at_once == 1)
    assert plans[4] == plans[1]

    days = plans[4]["days"]
    assert [day["meals"][0]["name"] for day in days] == [f"Dish {d}-savory_breakfast" for d in range(1, 8)]
    # Day 2's lunch reheats day 1's dinner, which was still being written when
    # day 2 was done, and that dinner was asked for as a double batch.
    link = days[1]["meals"][1]["leftover_of"]
    assert (link["day_index"], link["meal_index"]) == (0, 2)
    assert "Dish 1-hot_dinner" in days[1]["meals"][1]["name"]
    assert re.search(r"3\. hot_dinner: .*\n +COOK A LARGER BATCH", model.prompts[1])


@pytest.mark.parametrize("case", ["no outline", "cookbook examples"])
async def test_one_after_another_where_a_day_needs_the_one_before(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch, case: str,
) -> None:
    model = SlowModel().install(monkeypatch)
    rag = AsyncMock(return_value=None)
    if case == "no outline":
        monkeypatch.setattr(settings, "week_outline_enabled", False)
        at_once = 0
        most = 0

        async def untitled(**kwargs: object) -> BaseModel:
            nonlocal at_once, most
            at_once += 1
            most = max(most, at_once)
            await asyncio.sleep(0.005)
            at_once -= 1
            return LlmDayResponse(meals=[GeneratedMeal(
                name="Soup", meal_type=MealType.SOUP, steps=["Cook it"],
                ingredients=[IngredientAmount(name="rice", quantity_grams=100)],
            )])

        monkeypatch.setattr(llm_client, "chat_json", untitled)
    else:
        # It reads the cookbook on the request's one session.
        monkeypatch.setattr(settings, "use_rag", True)
        monkeypatch.setattr("app.services.plan_service.generate_single_day_with_rag", rag)
    resp = await client.post("/api/plan?days=7", headers=auth_headers, json=BODY)
    assert resp.status_code == 200, resp.text
    assert (most if case == "no outline" else model.most_at_once) == 1
    assert rag.await_count == (7 if case == "cookbook examples" else 0)


@pytest.mark.parametrize(("tastes", "left"), [
    (["no mushrooms", "spicy"], {"duck breast"}), (["no meat"], {"button mushrooms"}),
    (["dinners without meat", "mushrooms"], {"button mushrooms", "duck breast"}),
])
async def test_what_the_wishes_turn_down_is_in_no_day(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch, tastes: list[str], left: set[str],
) -> None:
    """Typed among the tastes, not into the list of foods to avoid: such food is not shown to the model."""
    model = SlowModel().install(monkeypatch)
    await client.put("/api/fridge", headers=auth_headers, json=[
        {"name": name, "quantity_grams": 1000, "need_to_use": True} for name in ("button mushrooms", "duck breast", "rice")
    ])
    resp = await client.post("/api/plan?days=7", headers=auth_headers, json={**BODY, "taste_preferences": tastes})
    assert resp.status_code == 200, resp.text
    told = " ".join(model.prompts.values())
    assert {food for food in ("button mushrooms", "duck breast") if food in told} == left


# ── What each day is told ───────────────────────────────────────────────────

def _item(name: str, grams: float, **more: object) -> StockItemDTO:
    return StockItemDTO.model_validate({"name": name, "quantity_grams": grams, **more})


class TestSplitFridge:
    WEEK = [
        OutlineDay(dishes=["A"], foods={"chicken", "eggs"}),
        OutlineDay(dishes=["B"], foods={"eggs"}),
        OutlineDay(dishes=["C"], foods={"chicken", "eggs"}),
    ]

    def _grams(self, item: StockItemDTO) -> list[float]:
        return [sum(i.quantity_grams for i in part) for part in split_fridge([item], self.WEEK, [1] * 3)]

    def test_days_with_the_same_portions_get_equal_parts(self) -> None:
        assert self._grams(_item("Chicken", 300)) == [150, 0, 150]
        assert self._grams(_item("Chicken", 1000)) == [500, 0, 500]

    def test_pieces_stay_whole(self) -> None:
        assert self._grams(_item("eggs", 960, unit="ks", piece_grams=60)) == [360, 360, 360]
        assert self._grams(_item("eggs", 60, unit="ks", piece_grams=60)) == [60, 60, 60]

    def test_a_part_is_a_portion_for_everybody(self) -> None:
        """Seen on the real model: 250 g of cheddar on five days, so a dinner for
        four had 50 g. The shopping list has what is missing."""
        parts = split_fridge([_item("Chicken", 1000)], self.WEEK, [4] * 3)
        assert [[i.quantity_grams for i in part] for part in parts] == [[600], [], [600]]
        parts = split_fridge([_item("Chicken", 250)], self.WEEK, [4] * 3)
        assert [[i.quantity_grams for i in part] for part in parts] == [[250], [], [250]]

    def test_a_day_that_also_cooks_tomorrows_lunch_gets_twice_the_portions(self) -> None:
        parts = split_fridge([_item("Chicken", 1500)], self.WEEK, [4, 2, 2])
        assert [[i.quantity_grams for i in part] for part in parts] == [[1000], [], [500]]
        parts = split_fridge([_item("Chicken", 700)], self.WEEK, [4, 2, 2])
        assert [[i.quantity_grams for i in part] for part in parts] == [[600], [], [300]]

    def test_two_packs_of_a_food_are_shown_as_one(self) -> None:
        packs = [_item("Chicken", 500), _item("chicken", 500)]
        for stock in (packs, [_item("Chicken", 1000)]):
            parts = split_fridge(stock, self.WEEK, [4] * 3)
            assert [sum(i.quantity_grams for i in part) for part in parts] == [600, 0, 600]

    def test_urgent_food_planned_after_its_date_is_urgent_on_the_day_that_gets_it(self) -> None:
        """Seen on the real model: mushrooms good until day 2, planned for day 4."""
        item = _item("mushrooms", 300, need_to_use=True, expiration_date=date.today() + timedelta(days=1))
        week = [OutlineDay(dishes=["A"]), OutlineDay(dishes=["B"]), OutlineDay(dishes=["C"], foods={"mushrooms"})]
        briefs = briefs_at_once(MealPlanRequest(stock_items=[item]), week, [1] * 3)
        assert [[i.need_to_use for i in b.req.stock_items] for b in briefs] == [[True], [], []]

    def test_food_no_dish_is_built_on_goes_whole_to_one_day(self) -> None:
        stock = [_item("milk", 500), _item("ham", 200), _item("leek", 150)]
        parts = split_fridge(stock, self.WEEK, [1] * 3)
        assert sorted((i.name, i.quantity_grams) for part in parts for i in part) == [
            ("ham", 200), ("leek", 150), ("milk", 500),
        ]
        assert [len(part) for part in parts] == [1, 1, 1]

    def test_food_is_not_kept_for_a_day_after_its_date(self) -> None:
        """Seen in a recorded outline: chicken good until day 2, planned for day
        1 and day 7. Day 7 buys its own."""
        item = _item("chicken", 600, expiration_date=date.today() + timedelta(days=1))
        assert self._grams(item) == [600, 0, 0]
        briefs = briefs_at_once(MealPlanRequest(stock_items=[item]), self.WEEK, [1] * 3)
        # Its dish is chicken, so it is not told to build no dish on it.
        assert [b.kept for b in briefs] == [[], ["chicken"], []]

    def test_food_with_a_date_goes_to_a_day_it_is_still_good_on(self) -> None:
        tomorrow = date.today() + timedelta(days=1)
        stock = [_item("milk", 1), _item("rice", 1), *(_item(n, 5, expiration_date=tomorrow) for n in "abcd")]
        parts = split_fridge(stock, self.WEEK, [1] * 3)
        assert {i.name for i in parts[0]} | {i.name for i in parts[1]} >= set("abcd")


async def test_the_days_share_one_fridge(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    until = (date.today() + timedelta(days=6)).isoformat()  # it has to be eaten in this plan
    await client.put("/api/fridge", headers=auth_headers, json=[
        {"name": "Cod fillet", "quantity_grams": 900, "expiration_date": until},
        {"name": "Butter", "quantity_grams": 250, "expiration_date": until},
    ])
    given: dict[int, dict[str, dict[int, float]]] = {}
    for at_once in (1, 4):
        model = SlowModel(uses={"2-hot_dinner": ["cod fillet"], "5-hot_dinner": ["Cod fillet"]})
        model.install(monkeypatch, at_once)
        resp = await client.post("/api/plan?days=7", headers=auth_headers, json=BODY)
        assert resp.status_code == 200, resp.text
        given[at_once] = {
            food: {
                day: float(found.group(1)) for day, prompt in model.prompts.items()
                if (found := re.search(rf"— {food}: ([\d.]+) g", prompt))
            }
            for food in ("Cod fillet", "Butter")
        }
    # Day 2's dinner also makes day 3's lunch, so it gets twice as much.
    assert given[4]["Cod fillet"] == {2: 600, 5: 300}
    assert list(given[4]["Butter"].values()) == [250]
    # One after another, each day is offered whatever is left (here: nothing was used).
    assert given[1] == {"Cod fillet": dict.fromkeys(range(1, 8), 900.0), "Butter": dict.fromkeys(range(1, 8), 250.0)}
    # The others know its name: the shopping list finds fridge food by name.
    assert {day for day, p in model.prompts.items() if "Cod fillet" in _fenced("kept_stock", p)} == {1, 3, 4, 6, 7}


async def test_a_plan_counts_the_food_it_cooks_before_it_spoils(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    await client.put("/api/fridge", headers=auth_headers, json=[
        {"name": name, "quantity_grams": grams, "expiration_date": str(date.today() + timedelta(days=days))}
        for name, grams, days in (("Spinach", 250, 2), ("Rice", 250, 0), ("Butter", 200, 40))
    ])
    SlowModel().install(monkeypatch, 4)
    resp = await client.post("/api/plan?days=7", headers=auth_headers, json=BODY)
    assert resp.status_code == 200, resp.text
    counts = dict((await db_session.execute(
        select(col(RuleCount.rule), col(RuleCount.count)).where(col(RuleCount.rule).startswith("spoiling"))
    )).tuples().all())
    # Every dish of the fake model is rice, and nothing else.
    assert counts == {"spoiling_grams": 500, "spoiling_cooked": 250}


async def test_a_dinner_that_makes_tomorrows_lunch_is_shown_enough_fish(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    await client.put("/api/fridge", headers=auth_headers, json=[{"name": "Cod fillet", "quantity_grams": 700, "need_to_use": True}])
    model = SlowModel(uses={"1-hot_dinner": ["Cod fillet"], "7-hot_dinner": ["Cod fillet"]}).install(monkeypatch)
    resp = await client.post("/api/plan?days=7", headers=auth_headers, json=BODY)
    assert resp.status_code == 200, resp.text
    assert "for 4 people" in model.prompts[1] and "for 4 people" not in model.prompts[7]
    assert "— Cod fillet: 600.0 g" in model.prompts[1]
    assert "— Cod fillet: 300.0 g" in model.prompts[7]


async def test_each_day_knows_the_dishes_of_the_others(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    model = SlowModel().install(monkeypatch)
    resp = await client.post("/api/plan?days=7", headers=auth_headers, json={**BODY, "past_meals": ["Old soup"]})
    assert resp.status_code == 200, resp.text
    titles = {d: set(re.findall(r'"planned_dish">(.*?)<', p)) for d, p in model.prompts.items()}
    for day, prompt in model.prompts.items():
        avoid = _fenced("past_meals", prompt)
        others = set().union(*(t for d, t in titles.items() if d != day))
        assert set(avoid) == {"Old soup"} | others
        assert len(avoid) == len(set(avoid))


def test_a_dish_planned_on_two_days_is_not_held_against_itself() -> None:
    week = [OutlineDay(dishes=["Cod", "Soup"]), OutlineDay(dishes=["Cod", None])]
    assert [b.req.past_meals for b in briefs_at_once(MealPlanRequest(), week, [1, 1])] == [[], ["Soup"]]


async def test_days_that_pick_a_dish_themselves_know_each_others_choice(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two days picking at the same time would pick the same. The days without
    an open slot do not wait for them."""
    model = SlowModel(untitled={"2-hot_dinner", "4-hot_dinner", "7-light_lunch"}).install(monkeypatch)
    resp = await client.post("/api/plan?days=7", headers=auth_headers, json=BODY)
    assert resp.status_code == 200, resp.text
    chosen = {d: [m for m in _fenced("past_meals", p) if m.startswith("Choice")] for d, p in model.prompts.items()}
    assert chosen == {
        1: [], 2: [], 3: [], 4: ["Choice 2-hot_dinner"], 5: [], 6: [],
        7: ["Choice 2-hot_dinner", "Choice 4-hot_dinner"],
    }
    assert model.most_at_once == 4


# ── What the calls share ────────────────────────────────────────────────────

async def test_every_call_is_counted_and_keeps_the_request_around_it(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch, db_session: AsyncSession,
) -> None:
    arm = ModelEntry(provider=LLMProvider.GEMINI, model="arm")
    monkeypatch.setattr("app.services.plan_service.pick_arm", lambda: arm)
    model = SlowModel(LAST_FIRST).install(monkeypatch)
    resp = await client.post("/api/plan?days=7", headers={**auth_headers, "X-User-Date": "2026-12-24"}, json=BODY)
    assert resp.status_code == 200, resp.text

    assert model.most_at_once == 4
    assert model.seen == [(arm, date(2026, 12, 24), resp.headers["X-Request-ID"])] * 8
    usages = (await db_session.execute(select(LlmUsage))).scalars().all()
    assert [(u.meal_plan_id, u.total_tokens) for u in usages] == [(resp.json()["plan_id"], 15)] * 8
    # The budget counts them too.
    assert (await client.get("/api/usage/me", headers=auth_headers)).json()["total"]["total_tokens"] == 8 * 15


class FakeProvider:
    """Stands in for the instructor clients below LLMClient, so the real chain
    runs. ``down`` maps a model to what every day call to it raises; the outline
    is answered, as it is when a model fails just after it."""

    def __init__(self, down: dict[str, Exception]) -> None:
        self.down = down
        self.calls: list[tuple[str, int]] = []
        self.chat = self.completions = self

    async def create_with_completion(
        self, *, model: str, response_model: type[BaseModel], messages: list[dict[str, str]],
        hooks: object, **_: object,
    ) -> tuple[BaseModel, None]:
        prompt = messages[1]["content"]
        if response_model is not LlmDayResponse:
            answer: BaseModel = response_model.model_validate(_outline(prompt, set(), {}))
        else:
            self.calls.append((model, _day_of(prompt)))
            await asyncio.sleep(0.01)
            if model in self.down:
                raise self.down[model]
            answer = _answer(prompt)
        completion = type("Completion", (), {"usage": CompletionUsage(
            prompt_tokens=10, completion_tokens=5, total_tokens=15,
        )})()
        hooks.emit_completion_response(completion)  # type: ignore[attr-defined]
        return answer, None

    def install(self, monkeypatch: pytest.MonkeyPatch, at_once: int) -> FakeProvider:
        monkeypatch.setattr(llm_client, "_get_client", lambda _provider: self)
        monkeypatch.setattr(settings, "llm_models", [
            ModelEntry(provider=LLMProvider.GEMINI, model=name) for name in ("first", "second")
        ])
        monkeypatch.setattr(LLMClient, "_BACKOFF_CAP_SECONDS", 0.0)
        monkeypatch.setattr("app.llm.client.random.uniform", lambda _a, _b: 0.0)
        monkeypatch.setattr(settings, "llm_mock", False)
        monkeypatch.setattr(settings, "plan_parallel_days", at_once)
        llm_client._demoted_until.clear()
        return self

    def tried(self, model: str) -> int:
        return sum(m == model for m, _ in self.calls)


def _too_many() -> Exception:
    import httpx2
    from openai import RateLimitError

    return RateLimitError("429", response=httpx2.Response(429, request=httpx2.Request("POST", "http://x")), body=None)


@pytest.mark.parametrize(("error", "one_after_another", "at_once"), [
    # A slow model is tried last once one day has timed out on it, so only the
    # days already running pay for it: 4 at once where one by one 1 did.
    (TimeoutError(), 1, 4),
    # A 429 is not remembered, so each day asks once and moves on, as before.
    (_too_many(), 7, 7),
])
async def test_a_model_that_fails_costs_each_day_one_try_at_most(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch, db_session: AsyncSession,
    error: Exception, one_after_another: int, at_once: int,
) -> None:
    for limit, tries in ((1, one_after_another), (4, at_once)):
        provider = FakeProvider({"first": error}).install(monkeypatch, limit)
        resp = await client.post("/api/plan?days=7", headers=auth_headers, json=BODY)
        assert resp.status_code == 200, resp.text
        assert provider.tried("first") == tries
        assert provider.tried("second") == 7
        # The label and the usage row name the model that really answered.
        [plan] = (await db_session.execute(select(MealPlan))).scalars().all()
        stored = MealPlanResponse.model_validate_json(plan.response_json)
        assert {m.generated_by for d in stored.days for m in d.meals if not m.is_leftover} == {"gemini/second"}
        rows = await db_session.execute(select(col(LlmUsage.model)).where(col(LlmUsage.meal_plan_id) == plan.id))
        assert sorted(rows.scalars()) == ["first", *["second"] * 7]  # "first" wrote the outline


async def test_when_every_model_is_down_no_more_than_the_limit_walk_the_chain(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    answers = []
    for limit in (1, 4):
        provider = FakeProvider({"first": _too_many(), "second": _too_many()}).install(monkeypatch, limit)
        resp = await client.post("/api/plan?days=7", headers=auth_headers, json=BODY)
        answers.append((resp.status_code, resp.json()))
        assert provider.tried("first") == limit
        assert provider.tried("second") <= limit
    assert answers[0] == answers[1]
    assert answers[0][0] == 502


# ── A day that fails for good ───────────────────────────────────────────────

@pytest.mark.parametrize(("error", "status"), [
    (HTTPException(502, "down"), 502),
    (ValueError("an answer nobody foresaw"), 502),
    (AllergenScreenError([]), 422),
])
async def test_one_failed_day_ends_the_plan_as_before(
    client: AsyncClient, auth_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch, db_session: AsyncSession,
    error: Exception, status: int,
) -> None:
    SlowModel().install(monkeypatch)
    draft = await client.post("/api/plan?days=2", headers=auth_headers, json={**BODY, "day_layouts": [LAYOUT] * 2})
    assert draft.status_code == 200, draft.text
    before = [await _rows(db_session, t) for t in (MealPlan, MachineGeneration)]
    paid = await _rows(db_session, LlmUsage)

    answers = []
    for at_once in (1, 4):
        # Day 2 fails while 1, 3 and 4 are still being written.
        slow = {1: 0.005 if at_once == 1 else 5.0, 2: 0.02, 3: 5.0, 4: 5.0}
        model = SlowModel(slow, fails={2: error}).install(monkeypatch, at_once)
        resp = await client.post("/api/plan?days=7", headers=auth_headers, json=BODY)
        answers.append((resp.status_code, resp.json()))
        paid += len(model.seen)
        assert model.running == set()  # cancelled, not left behind
        assert not {5, 6, 7} & model.prompts.keys()  # and these never asked
        assert set(model.finished) <= {1, 2}
    assert answers[0] == answers[1]
    assert answers[0][0] == status
    assert [await _rows(db_session, t) for t in (MealPlan, MachineGeneration)] == before
    assert await _rows(db_session, LlmUsage) == paid  # no plan, but the calls were paid for
