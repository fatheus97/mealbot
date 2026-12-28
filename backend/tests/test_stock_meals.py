"""How many meals the food at home is enough for (GET /api/fridge/meals)."""

from datetime import date, timedelta

import pytest
from httpx import AsyncClient

from app.core.nutrition_reference import nutrition_reference
from app.models.db_models import User
from app.models.plan_models import StockItemDTO
from app.services.stock_meals import _UNKNOWN_GRAMS, helping_grams, meals_at_home


def _stock(**grams: float) -> list[StockItemDTO]:
    return [StockItemDTO(name=name.replace("_", " "), quantity_grams=g) for name, g in grams.items()]


SMALL = _stock(brambory=1000, cibule=300, vejce=330, tvrdý_sýr=150, chléb=300, rajčata=300, máslo=100, mléko=500)


@pytest.mark.parametrize(("stock", "people", "meals"), [
    ([], 1, 0),
    # Made three plans of seven dishes each, a third of them without their food.
    (SMALL, 1, 7), (SMALL, 2, 3), (SMALL, 4, 1),
    # One food is no meal, however much of it there is.
    (_stock(hladká_mouka=10_000), 1, 0),
    (_stock(hladká_mouka=10_000, rýže=1000), 2, 7),
    # Sauces, drinks, fats and sweet things go with a dish.
    (_stock(kečup=500, hořčice=300, sójová_omáčka=300, olivový_olej=900, máslo=250, med=500, cukr=1000, káva=250, pivo=2000), 1, 0),
])
def test_how_far_the_food_goes(stock: list[StockItemDTO], people: int, meals: int) -> None:
    assert meals_at_home(stock, people, "Czech") == meals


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
