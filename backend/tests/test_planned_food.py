"""What the confirmed plans will use of the fridge (app.services.planned_food):
whose meals count, in what order they take the food, and who sees it."""
from datetime import date, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.food_key import food_key
from app.core.request_context import user_date_var
from app.models.db_models import StockItem, User
from app.models.plan_models import PlannedMeal, StockItemDTO
from app.services.kitchen import Kitchen
from app.services.plan_service import without_missing
from app.services.planned_food import (
    AtHome,
    cooked_before_it_spoils,
    left_after,
    meals_ahead,
    spoils_by_waiting,
    stock_for_generation,
)
from tests.test_household_kitchen import _user
from tests.test_shared_shopping import TODAY, _fridge, _leftover, _meal, _plan

OLD = TODAY - timedelta(days=1)
SOON = TODAY + timedelta(days=2)
LATE = TODAY + timedelta(days=9)

type Row = tuple[str, date | None, float, float]


async def _shown(client: AsyncClient) -> set[Row]:
    """The fridge screen's rows: name, date, what is at home, what is planned."""
    resp = await client.get("/api/fridge")
    assert resp.status_code == 200, resp.text
    return _rows(resp.json())


def _rows(items: list[dict[str, str | float | None]]) -> set[Row]:
    return {
        (
            str(i["name"]),
            date.fromisoformat(str(i["expiration_date"])) if i["expiration_date"] else None,
            float(i["quantity_grams"] or 0),
            float(i["planned_grams"] or 0),
        )
        for i in items
    }


class TestWhatIsPlanned:
    async def test_the_first_meal_takes_the_food_that_goes_off_first(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("carrots", 150))], [_meal(("Carrots", 250))]])
        await _fridge(db_session, test_user, "carrots", 100, SOON)
        await _fridge(db_session, test_user, "carrots", 500, LATE)
        await _fridge(db_session, test_user, "carrots", 70, OLD)  # nothing counts on it
        await _fridge(db_session, test_user, "rice", 300)
        assert await _shown(client) == {
            ("carrots", SOON, 100, 100), ("carrots", LATE, 500, 300), ("carrots", OLD, 70, 0), ("rice", None, 300, 0),
        }

    async def test_never_more_than_there_is(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        # The owner's carrots (2026-12-27): 250 g at home for a 400 g recipe.
        await _plan(db_session, test_user, [[_meal(("carrots", 400))]])
        await _fridge(db_session, test_user, "carrots", 250)
        assert await _shown(client) == {("carrots", None, 250, 250)}

    async def test_only_meals_still_to_cook_of_plans_that_run(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        def eggs(grams: float) -> list[list[PlannedMeal]]:
            return [[_meal(("eggs", grams))]]

        await _plan(db_session, test_user, eggs(1), confirmed=False)
        await _plan(db_session, test_user, eggs(2), finished=True)
        await _plan(db_session, test_user, eggs(4), kind="cook_now")
        await _plan(db_session, test_user, eggs(8), cooked=frozenset({(1, 1)}))
        await _plan(db_session, test_user, eggs(16), start=OLD)  # its day is over
        await _plan(db_session, test_user, eggs(32))
        await _plan(db_session, test_user, eggs(64), start=None)  # no day: always ahead
        await _plan(db_session, test_user, [[_meal(("eggs", 128))], [_leftover(0, 0)]], start=SOON)
        await _plan(db_session, test_user, [[_meal(spices=(("eggs", 256),))]])
        await _fridge(db_session, test_user, "eggs", 1000)
        assert await _shown(client) == {("eggs", None, 1000, 32 + 64 + 128)}

    async def test_an_unreadable_meal_plans_nothing_and_the_rest_do(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        broken, _ = await _plan(db_session, test_user, [[_meal(("eggs", 100)), _meal(("eggs", 50))]])
        broken.meal_json = "{not json"
        await db_session.flush()
        await _fridge(db_session, test_user, "eggs", 1000)
        assert await _shown(client) == {("eggs", None, 1000, 50)}

    async def test_every_answer_with_the_fridge_says_it(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("carrots", 400))]])
        saved = await client.put("/api/fridge", json=[{"name": "carrots", "quantity_grams": 250}])
        assert _rows(saved.json()) == {("carrots", None, 250, 250)}
        merged = await client.post("/api/fridge/merge", json=[{"name": "carrots", "quantity_grams": 300}])
        assert _rows(merged.json()) == {("carrots", None, 550, 400)}

    @pytest.mark.parametrize("grams", [0, -5, "x"])
    async def test_a_client_cannot_set_it(self, client: AsyncClient, grams: float | str) -> None:
        carrots = {"name": "carrots", "quantity_grams": 250, "planned_grams": grams}
        assert (await client.put("/api/fridge", json=[carrots])).status_code == 200
        assert await _shown(client) == {("carrots", None, 250, 0)}


class TestWhatIsLeft:
    async def test_a_new_plan_sees_only_what_nothing_counts_on(
        self, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("carrots", 150), ("rice", 300))]])
        await _fridge(db_session, test_user, "carrots", 100, SOON)
        await _fridge(db_session, test_user, "carrots", 500, LATE)
        await _fridge(db_session, test_user, "rice", 300)
        await _fridge(db_session, test_user, "milk", 200, OLD)
        stock, left_out = await stock_for_generation(db_session, Kitchen.of(test_user).household_id, True)
        assert [(i.name, i.quantity_grams, i.expiration_date) for i in stock] == [("carrots", 450, LATE)]
        assert left_out == 1

    @pytest.mark.parametrize(("use_soon", "seen"), [
        (True, [("feta", True), ("olives", True), ("carrots", False), ("ketchup", False)]),
        (False, [("carrots", False), ("olives", False), ("ketchup", False), ("feta", False)]),
    ])
    async def test_open_packs_come_first(
        self, test_user: User, db_session: AsyncSession, use_soon: bool, seen: list[tuple[str, bool]]
    ) -> None:
        today = date.today()
        for name, opened, days in [("carrots", None, 9), ("olives", 1, 13), ("ketchup", 9, 170), ("feta", 3, 4)]:
            db_session.add(StockItem(
                household_id=Kitchen.of(test_user).household_id, name=name, quantity_grams=100,
                expiration_date=today + timedelta(days=days),
                opened_on=today - timedelta(days=opened) if opened else None,
            ))
        await db_session.commit()
        stock, _ = await stock_for_generation(db_session, Kitchen.of(test_user).household_id, use_soon)
        assert [(i.name, i.opened_on is not None) for i in stock] == seen

    async def test_one_day_for_the_dates_and_the_meals(
        self, test_user: User, db_session: AsyncSession
    ) -> None:
        # It is still yesterday where the user is: tonight's dinner takes the
        # milk dated today, and the pack behind it is free.
        await _plan(db_session, test_user, [[_meal(("milk", 500))]], start=OLD)
        await _fridge(db_session, test_user, "milk", 500, OLD)
        await _fridge(db_session, test_user, "milk", 500, LATE)
        token = user_date_var.set(OLD)
        try:
            stock, left_out = await stock_for_generation(db_session, Kitchen.of(test_user).household_id, True)
        finally:
            user_date_var.reset(token)
        assert [(i.quantity_grams, i.expiration_date) for i in stock] == [(500, LATE)]
        assert left_out == 0

    async def test_meals_come_in_the_order_they_are_cooked(
        self, test_user: User, db_session: AsyncSession
    ) -> None:
        # Another plan's day two is before this one's, and no date is last.
        undated = await _plan(db_session, test_user, [[_meal(("a", 1))]], start=None)
        later = await _plan(db_session, test_user, [[_meal(("b", 1)), _meal(("c", 1))]], start=SOON)
        first = await _plan(db_session, test_user, [[_meal(("d", 1))], [_meal(("e", 1))]])
        ahead = await meals_ahead(db_session, Kitchen.of(test_user).household_id, TODAY)
        assert [m.entry_id for m in ahead] == [e.id for e in [*first, *later, *undated]]

    def test_rows_keep_their_order_and_the_stock_is_not_touched(self) -> None:
        stock = [
            StockItemDTO(id=1, name="milk", quantity_grams=100, expiration_date=LATE),
            StockItemDTO(id=2, name="rice", quantity_grams=100),
            StockItemDTO(id=3, name="milk", quantity_grams=100, expiration_date=SOON),
        ]
        left = left_after(stock, [_meal(("milk", 150))], TODAY)
        assert [(i.id, i.quantity_grams) for i in left] == [(1, 50), (2, 100), (3, 0)]
        assert [i.quantity_grams for i in stock] == [100, 100, 100]

    def test_what_a_plan_cooks_before_it_spoils(self) -> None:
        stock = [
            StockItemDTO(id=1, name="spinach", quantity_grams=200, expiration_date=TODAY),
            StockItemDTO(id=2, name="milk", quantity_grams=500, expiration_date=SOON),
            StockItemDTO(id=3, name="ham", quantity_grams=100, expiration_date=TODAY + timedelta(days=1)),
            StockItemDTO(id=4, name="rice", quantity_grams=1000),
            StockItemDTO(id=5, name="carrots", quantity_grams=300, expiration_date=LATE),
        ]
        days = [
            [_meal(("spinach", 150), ("rice", 200))], [_meal(("milk", 200), ("carrots", 300))],
            # The ham comes a day late.
            [_leftover(1, 0), _meal(("milk", 200), ("ham", 100))],
        ]
        assert cooked_before_it_spoils(stock, days, TODAY) == (150 + 400, 200 + 500 + 100)
        # Of a plan that starts later only what still spoils during it counts.
        assert cooked_before_it_spoils(stock, days, SOON) == (0, 500)
        assert cooked_before_it_spoils([], days, TODAY) == (0, 0)


class TestMealsNobodyMarked:
    """The fridge asks about the meals of past days: until they are marked as
    cooked it still lists their food."""

    async def _ask(self, client: AsyncClient) -> list[dict[str, str | int]]:
        resp = await client.get("/api/plan/past-meals")
        assert resp.status_code == 200, resp.text
        body: list[dict[str, str | int]] = resp.json()
        return body

    async def test_the_last_two_weeks_of_running_plans(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        def meals(name: str) -> list[list[PlannedMeal]]:
            return [[_meal(("eggs", 1), name=name)]]

        ago = [TODAY - timedelta(days=n) for n in range(16)]
        await _plan(db_session, test_user, meals("today"), start=ago[0])
        await _plan(db_session, test_user, meals("yesterday"), start=ago[1])
        await _plan(db_session, test_user, meals("two weeks ago"), start=ago[14])
        await _plan(db_session, test_user, meals("before that"), start=ago[15])
        await _plan(db_session, test_user, meals("no day"), start=None)
        await _plan(db_session, test_user, meals("draft"), start=ago[2], confirmed=False)
        await _plan(db_session, test_user, meals("finished"), start=ago[2], finished=True)
        await _plan(db_session, test_user, meals("cooked"), start=ago[2], cooked=frozenset({(1, 1)}))
        await _plan(db_session, test_user, [[_meal(("eggs", 1), name="source")], [_leftover(0, 0)]], start=ago[3])

        assert [(m["name"], m["day"]) for m in await self._ask(client)] == [
            ("two weeks ago", ago[14].isoformat()), ("source", ago[3].isoformat()), ("yesterday", ago[1].isoformat()),
        ]

    async def test_marking_them_takes_their_food_out(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(
            db_session, test_user,
            [[_meal(("carrots", 100), name="soup")], [_meal(("carrots", 200), name="stew")], [_meal(("carrots", 50))]],
            start=TODAY - timedelta(days=2),
        )
        await _fridge(db_session, test_user, "carrots", 500)
        soup, stew = await self._ask(client)

        resp = await client.post(
            "/api/plan/past-meals/cook", json={"meal_entry_ids": [soup["meal_entry_id"], 999_999]}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json() == [stew]
        assert await _shown(client) == {("carrots", None, 400, 50)}

        # Twice takes nothing twice.
        again = await client.post("/api/plan/past-meals/cook", json={"meal_entry_ids": [soup["meal_entry_id"]]})
        assert again.json() == [stew]
        assert await _shown(client) == {("carrots", None, 400, 50)}

    async def test_somebody_elses_meal_is_not_there(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        stranger = _user("stranger@example.com")
        db_session.add(stranger)
        await db_session.flush()
        await db_session.refresh(stranger)  # its household is made by a trigger
        await _plan(db_session, stranger, [[_meal(("eggs", 1))]], start=OLD)
        assert await self._ask(client) == []


class TestAFoodThatDoesForAnother:
    """food_key.does_as_well: Parmesan for "tvrdý sýr", as long as no other meal
    asks for the Parmesan."""

    @staticmethod
    async def _bought(client: AsyncClient) -> dict[str, float]:
        return {i["name"]: i["quantity_grams"] for i in (await client.get("/api/shopping")).json()["items"]}

    @staticmethod
    async def _at_home(client: AsyncClient) -> list[tuple[str, float, float]]:
        """Without the date, which is a new one for a pack a cook has opened."""
        return sorted((name, grams, planned) for name, _, grams, planned in await _shown(client))

    async def test_the_cook_leaves_what_a_later_meal_asks_for(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        monday, _ = await _plan(db_session, test_user, [[_meal(("tvrdý sýr", 100))], [_meal(("parmazán", 100))]])
        await _fridge(db_session, test_user, "parmazán", 130)
        assert await self._bought(client) == {"tvrdý sýr": 70}
        assert await self._at_home(client) == [("parmazán", 130, 130)]

        cooked = await client.post(f"/api/plan/{monday.meal_plan_id}/meals/{monday.id}/cook")
        assert cooked.status_code == 200, cooked.text
        assert await self._at_home(client) == [("parmazán", 100, 100)]
        assert await self._bought(client) == {}

        back = await client.post(f"/api/plan/{monday.meal_plan_id}/meals/{monday.id}/uncook")
        assert back.status_code == 200, back.text
        assert await self._at_home(client) == [("parmazán", 130, 130)]

    async def test_cook_now_leaves_it_too(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        await _plan(db_session, test_user, [[_meal(("parmazán", 100))]])
        await _fridge(db_session, test_user, "parmazán", 130)
        recipe = _meal(("tvrdý sýr", 100)).model_dump(mode="json")
        resp = await client.post(
            "/api/recipe/cook", json={"meal_type": recipe["meal_type"], "people_count": 2, "recipe": recipe}
        )
        assert resp.status_code == 200, resp.text
        assert await self._at_home(client) == [("parmazán", 100, 100)]

    async def test_there_is_none_of_it_says_nothing_about_the_other(
        self, client: AsyncClient, test_user: User, db_session: AsyncSession
    ) -> None:
        recipe = _meal(("tvrdý sýr", 100))
        [entry] = await _plan(db_session, test_user, [[recipe]])
        await _fridge(db_session, test_user, "parmazán", 300)
        await _fridge(db_session, test_user, "tvrdý sýr", 20)
        assert entry.id is not None
        _, kept = await without_missing(
            db_session, Kitchen.of(test_user).household_id, entry.id, recipe, {food_key("tvrdý sýr"): AtHome()}
        )
        assert {i.name: i.quantity_grams for i in kept} == {"parmazán": 300, "tvrdý sýr": 0}

    def test_the_forecast_leaves_it_to_the_meal_that_asks_for_it(self) -> None:
        stock = [
            StockItemDTO(id=1, name="parmazán", quantity_grams=100), StockItemDTO(id=2, name="čedar", quantity_grams=100),
        ]
        hard, parmesan = _meal(("tvrdý sýr", 100)), _meal(("parmazán", 100))
        assert [i.quantity_grams for i in left_after(stock, [hard, parmesan], TODAY)] == [0, 0]
        assert [i.quantity_grams for i in left_after(stock, [hard], TODAY, [parmesan])] == [100, 0]
        assert [i.quantity_grams for i in left_after(stock, [hard], TODAY)] == [0, 100]
        # The one that has eaten its own asks for nothing any more.
        assert [i.quantity_grams for i in left_after(stock[:1], [_meal(("parmazán", 50)), _meal(("tvrdý sýr", 50))], TODAY)] == [0]

    def test_moving_a_meal_past_the_date_of_what_it_would_take(self) -> None:
        stock = [
            StockItemDTO(name="parmazán", quantity_grams=100, expiration_date=SOON),
            StockItemDTO(name="čedar", quantity_grams=60, expiration_date=LATE),
        ]
        meal = _meal(("tvrdý sýr", 100))
        assert spoils_by_waiting(meal, stock, TODAY, LATE) == ["tvrdý sýr"]
        assert spoils_by_waiting(meal, stock, TODAY, SOON) == []
