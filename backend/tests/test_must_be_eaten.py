"""What a plan tells the AI of the fridge (fridge_service.must_be_eaten): unless it is to be
cooked from home, only what has to be eaten. Told of everything, it built nearly every dish on
the same few foods (the owner, 2027-01-01)."""

from datetime import date, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.meal_types import MealType
from app.models.db_models import MealPlan, User
from app.models.plan_models import (
    IngredientAmount,
    MealPlanRequest,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
)
from app.services.another_dish import speaks_of_home
from app.services.fridge_service import must_be_eaten
from tests.test_add_meal import _offer, _plan
from tests.test_days_at_once import BODY, LAYOUT, SlowModel


def _in(days: int) -> date:
    return date.today() + timedelta(days=days)


def test_what_has_to_be_eaten() -> None:
    def item(name: str, days: int | None = None, soon: bool = False, opened: bool = False) -> StockItemDTO:
        return StockItemDTO(
            name=name, quantity_grams=100, need_to_use=soon, opened_on=_in(-1) if opened else None,
            expiration_date=None if days is None else _in(days),
        )

    fridge = [
        item("rice"), item("open flour", opened=True), item("marked", soon=True), item("last day", 2), item("after it", 3),
        item("open olives", 20, opened=True), item("minced beef"),
    ]
    # Mince nobody dated keeps no longer than mince bought today.
    told = ["marked", "last day", "open olives", "minced beef"]
    plan = MealPlanRequest()
    assert [i.name for i in must_be_eaten(plan, fridge, _in(2))] == told
    # Picked in the form as food to use up.
    assert [i.name for i in must_be_eaten(MealPlanRequest(ingredients_to_use=["Rice"]), fridge, _in(2))] == ["rice", *told]
    # Only some meals from home: the others are like those of any plan.
    assert must_be_eaten(MealPlanRequest(stock_only=True), fridge, _in(2)) == fridge
    some = MealPlanRequest(stock_only=True, home_meals=[[0]])
    assert [i.name for i in must_be_eaten(some, fridge, _in(2))] == told


@pytest.mark.parametrize(("said", "home"), [
    ("něco z toho, co máme doma", True), ("co máš v lednici", True), ("nechci nakupovat", True), ("z mražáku", True),
    ("potřebuju spotřebovat to otevřené maso", True), ("something from the fridge", True), ("use what we have", True),
    ("něco asijského", False), ("nemám chuť na rýži", False), ("rychlejší", False), ("something lighter", False),
    ("something we have never tried", False), ("the food I already have", True), (None, False),
    ("whatever we have", True), ("anything I have", True), ("the ingredients I have", True), ("the chicken I have to use", True), ("I have to use my leftover rice", True), ("we have to use a leftover chicken", True),
    ("anything I have not had this week", False), ("things we have never cooked", False), ("I have to use less oil", False), ("I have to use a pressure cooker", False),
])
def test_who_asks_for_food_from_home(said: str | None, home: bool) -> None:
    assert speaks_of_home(said) is home


FRIDGE: list[dict[str, object]] = [
    {"name": "jasmínová rýže", "quantity_grams": 1000},
    {"name": "brambory", "quantity_grams": 600},
    {"name": "mozzarella", "quantity_grams": 125, "expiration_date": _in(30).isoformat()},
    {"name": "špenát", "quantity_grams": 200, "expiration_date": _in(1).isoformat()},
    {"name": "mrkev", "quantity_grams": 300, "need_to_use": True},
]
EATEN = {"špenát", "mrkev"}
ALL = EATEN | {"jasmínová rýže", "brambory", "mozzarella"}


@pytest.mark.parametrize(("body", "told"), [({}, EATEN), ({"stock_only": True}, ALL)])
@pytest.mark.parametrize("at_once", [1, 4])
async def test_no_prompt_names_the_rest(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, body: dict[str, object], told: set[str], at_once: int,
) -> None:
    """Nor the list of what the other days cook with."""
    await client.put("/api/fridge", json=[row | {"name": f"{row['name']} X"} for row in FRIDGE])
    prompts: list[str] = []

    class Model(SlowModel):
        async def __call__(
            self, system_prompt: str, user_prompt: str, response_model: type[BaseModel],
            mock_context: object = None, mock: bool = False,
        ) -> BaseModel:
            prompts.append(user_prompt)
            return await super().__call__(system_prompt, user_prompt, response_model, mock_context, mock)

    Model().install(monkeypatch, at_once)
    plan = await client.post("/api/plan?days=2", json=BODY | {"day_layouts": [LAYOUT] * 2} | body)
    assert plan.status_code == 200, plan.text
    assert len(prompts) >= 3  # the week, then its days
    assert {name for name in ALL for prompt in prompts if f"{name} X" in prompt} == told


async def test_a_plan(client: AsyncClient, test_user: User) -> None:
    await client.put("/api/fridge", json=FRIDGE)
    meal = PlannedMeal(name="Risotto", meal_type=MealType.DINNER, steps=["Uvařte."], ingredients=[
        IngredientAmount(name="jasmínová rýže", quantity_grams=160), IngredientAmount(name="losos", quantity_grams=300),
    ])
    days = AsyncMock(return_value=SingleDayResponse(meals=[meal]))
    with patch("app.services.plan_service.generate_single_day", days):
        plan = await client.post("/api/plan?days=2", json={"people_count": 2, "day_layouts": [["dinner"]] * 2})
    assert plan.status_code == 200, plan.text
    seen = [call.args[0] for call in days.await_args_list]
    assert {i.name for req in seen for i in req.stock_items} == EATEN
    # The rules after the AI know all of it, and what is at home is not bought.
    assert all({*req.owned} == ALL for req in seen)
    assert [i["name"] for i in plan.json()["shopping_list"]] == ["losos"]


@pytest.mark.parametrize(("stock_only", "wish", "told"), [
    (False, None, EATEN), (False, "něco asijského", EATEN), (False, "z toho, co je v lednici", ALL), (True, "něco asijského", ALL),
])
async def test_another_dish_in_a_running_plan(
    client: AsyncClient, db_session: AsyncSession, test_user: User, stock_only: bool, wish: str | None, told: set[str],
) -> None:
    plan_id, _ = await _plan(db_session, test_user)
    plan = await db_session.get(MealPlan, plan_id)
    assert plan is not None
    plan.request_json = MealPlanRequest(people_count=2, stock_only=stock_only, language="Czech").model_dump_json()
    await db_session.commit()
    await client.put("/api/fridge", json=FRIDGE)
    resp, model = await _offer(client, plan_id, 1, MealType.DINNER, instead_of=0, wish=wish)
    assert resp.status_code == 200, resp.text
    assert model.await_args is not None
    asked = model.await_args.args[0]
    assert {i.name for i in asked.stock_items} == told and {*asked.owned} == ALL
