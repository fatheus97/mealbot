"""How many meals the food at home is enough for (GET /api/fridge/meals)."""

from datetime import date, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient

from app.core.meal_types import MealType
from app.core.nutrition_reference import nutrition_reference
from app.models.db_models import User
from app.models.plan_models import (
    IngredientAmount,
    MealPlanRequest,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
)
from app.services.meal_planner import generate_partial_day
from app.services.stock_meals import (
    _UNKNOWN_GRAMS,
    helping_grams,
    is_milk,
    is_starch,
    meals_at_home,
    not_enough_for,
)


def _stock(**grams: float) -> list[StockItemDTO]:
    return [StockItemDTO(name=name.replace("_", " "), quantity_grams=g) for name, g in grams.items()]


SMALL = _stock(brambory=1000, cibule=300, vejce=330, tvrdý_sýr=150, chléb=300, rajčata=300, máslo=100, mléko=500)


@pytest.mark.parametrize(("stock", "people", "meals"), [
    ([], 1, 0),
    # Made three plans of seven dishes each, a third of them without their food.
    (SMALL, 1, 6), (SMALL, 2, 3), (SMALL, 4, 1),
    # One food is no meal, however much of it there is.
    (_stock(hladká_mouka=10_000), 1, 0),
    # Nor are two sides, and eggs for two people go once.
    (_stock(hladká_mouka=10_000, rýže=1000), 2, 0), (_stock(hladká_mouka=10_000, rýže=1000, vejce=400), 2, 1),
    # Sauces, drinks, fats and sweet things go with a dish.
    (_stock(kečup=500, hořčice=300, sójová_omáčka=300, olivový_olej=900, máslo=250, med=500, cukr=1000, káva=250, pivo=2000), 1, 0),
])
def test_how_far_the_food_goes(stock: list[StockItemDTO], people: int, meals: int) -> None:
    assert meals_at_home(stock, people, "Czech") == meals


@pytest.mark.parametrize("name", [
    "sůl", "Mořská sůl", "sójová omáčka", "soy sauce", "olivový olej", "kečup jemný", "voda", "černý čaj", "bílé víno", "pivo",
    "česnek", "citronová šťáva",
])
def test_what_only_goes_with_a_dish(name: str) -> None:
    assert helping_grams(name, "Czech") is None


@pytest.mark.parametrize("name", [
    "Kuřecí maso s česnekem", "Chicken with garlic", "sole", "solanka", "sójové maso", "sójové boby", "teacakes",
    "sardinky v oleji", "koláč", "vodní meloun",
])
def test_a_name_that_only_looks_like_a_sauce_is_food(name: str) -> None:
    assert helping_grams(name, "Czech")


@pytest.mark.parametrize(("name", "side"), [
    *((n, True) for n in ("rýže", "chléb", "brambory", "těstoviny", "ovesné vločky", "kuskus")),
    *((n, False) for n in ("červená čočka", "bílé fazole v nálevu", "hrášek", "banány", "mrkev", "passata", "vejce", "mléko", "neznámá věc")),
])
def test_what_is_only_a_side(name: str, side: bool) -> None:
    assert is_starch(name, "Czech") is side


@pytest.mark.parametrize(("name", "milk"), [
    *((n, True) for n in ("mléko", "Mlieko polotučné", "ovesný nápoj", "kokosové mléko", "milk", "oat drink")),
    *((n, False) for n in ("mléčná čokoláda", "melon", "mletá paprika", "tvaroh", "mlk")),
])
def test_what_is_milk(name: str, milk: bool) -> None:
    assert is_milk(name) is milk


def test_there_is_no_meal_of_milk() -> None:
    assert meals_at_home(_stock(mléko=10_000, vejce=2000), 1, "Czech") == 0


def test_two_packs_of_one_food_are_one_food() -> None:
    assert meals_at_home(_stock(rajče=5000, rajčata=5000), 1, "Czech") == 0


def test_a_big_fridge_stops_at_a_week_of_meals() -> None:
    assert meals_at_home(_stock(rýže=1e9, vejce=1e9), 1, "Czech") == 56


def test_an_open_food_facts_figure_is_not_read() -> None:
    """Those values are for display only (docs/nutrition-design.md)."""
    ref = nutrition_reference()
    names = [key for (lang, key), alias in ref.aliases.items() if lang == "cs" and ref.foods[alias.food].source == "off"]
    assert names
    assert {helping_grams(name, "Czech") for name in names} == {_UNKNOWN_GRAMS}


class TestEndpoint:
    async def _put(self, client: AsyncClient, rows: list[dict[str, object]]) -> None:
        assert (await client.put("/api/fridge", json=rows)).status_code == 200

    async def test_it_counts_the_fridge_without_food_past_its_date(self, client: AsyncClient, test_user: User) -> None:
        test_user.language = "Czech"
        rows: list[dict[str, object]] = [{"name": s.name, "quantity_grams": s.quantity_grams} for s in SMALL]
        await self._put(client, rows)
        assert (await client.get("/api/fridge/meals?people=2")).json() == {"meals": 3}
        yesterday = (date.today() - timedelta(days=2)).isoformat()
        await self._put(client, [{**row, "expiration_date": yesterday, "date_kind": "use_by"} for row in rows])
        assert (await client.get("/api/fridge/meals?people=2")).json() == {"meals": 0}

    @pytest.mark.parametrize("people", ["0", "21", "x"])
    async def test_a_number_of_people_out_of_bounds_is_refused(self, client: AsyncClient, people: str) -> None:
        assert (await client.get(f"/api/fridge/meals?people={people}")).status_code == 422

    async def test_needs_a_session(self, unauthed_client: AsyncClient) -> None:
        assert (await unauthed_client.get("/api/fridge/meals?people=2")).status_code == 401


_BOUGHT = "has a main ingredient that is not in the fridge list"
_FEW = {"brambory": 500, "cibule": 60, "rajčata": 60, "máslo": 100}


@pytest.mark.parametrize(("fridge", "slots", "more", "marked"), [
    (_FEW, ["dinner"], {}, ["dinner"]),
    (_FEW, ["breakfast", "soup", "lunch", "hot_dinner"], {}, ["lunch", "hot_dinner"]),
    # Enough for one meal, not for two.
    ({"kuřecí prsa": 400, "brambory": 600, "mrkev": 300}, ["lunch"], {}, []),
    ({"kuřecí prsa": 400, "brambory": 600, "mrkev": 300}, ["lunch", "dinner"], {}, ["dinner"]),
    # An empty fridge needs no telling, an infant eats other helpings, a wish decides the dish itself.
    ({}, ["dinner"], {}, []),
    (_FEW, ["dinner"], {"diet_types": ["baby_food"]}, []),
    (_FEW, ["dinner"], {"taste_preferences": ["pizza"]}, []),
    (_FEW, ["dinner"], {"tastes": {"dinners": ["pizza"]}}, []),
    (_FEW, ["dinner"], {"stock_only": True}, []),
])
async def test_a_single_dinner_is_built_on_bought_food_where_there_is_too_little_at_home(
    fridge: dict[str, float], slots: list[str], more: dict[str, object], marked: list[str],
) -> None:
    answer = SingleDayResponse(meals=[
        PlannedMeal(name="Jídlo", meal_type=MealType(slot), steps=["Uvařte."], ingredients=[IngredientAmount(name="sůl", quantity_grams=1)])
        for slot in slots
    ])
    req = MealPlanRequest.model_validate(
        {"language": "Czech", "people_count": 2, "stock_only": False, "stock_items": _stock(**fridge), **more},
    )
    with (
        patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock, return_value=answer) as ask,
        patch("app.services.tastes.random.random", return_value=0.0),
    ):
        await generate_partial_day(req, [], slots)
    prompt = ask.await_args_list[0].kwargs["user_prompt"]
    assert [slot for slot in slots if f"The {slot} {_BOUGHT}" in prompt] == marked


def test_a_meal_cooked_for_two_days_takes_the_food_of_two() -> None:
    stock = _stock(kuřecí_prsa=400, brambory=600, mrkev=300)
    req = MealPlanRequest(language="Czech", people_count=2)
    assert not_enough_for(req, stock, [1]) == []
    assert not_enough_for(req, stock, [2]) == [0]
    assert not_enough_for(req, [], [1]) == []
