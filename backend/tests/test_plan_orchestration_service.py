"""plan_service's own functions, driven against a session: what a cook takes
from the fridge, its undo, the finish, the food someone says is missing, and
turning a slot into leftovers. The endpoint suites cover them through the
router; app.services.planned_food (what the meals ahead will use) has its own
file.
"""
import json
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.core.food_key import food_key
from app.core.meal_types import MealType
from app.models.db_models import MealEntry, MealPlan, StockItem, User
from app.models.plan_models import (
    IngredientAmount,
    LeftoverRef,
    MealPlanResponse,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
)
from app.services.fridge_service import lock_kitchen
from app.services.kitchen import HouseholdId, Kitchen
from app.services.leftovers import LeftoverAssignment
from app.services.plan_service import (
    _materialise_leftover,
    finish_plan_fridge,
    persist_meal_entries,
    put_food_back,
    take_out_missing,
    use_food,
)
from app.services.planned_food import AtHome, as_said

TODAY = datetime.now(UTC).date()
OLD = TODAY - timedelta(days=2)
SOON = TODAY + timedelta(days=2)

type Row = tuple[str, float, date | None]


def _meal(name: str, *foods: tuple[str, float], spice: str | None = None) -> PlannedMeal:
    ingredients = [IngredientAmount(name=n, quantity_grams=g) for n, g in foods]
    if spice:
        ingredients.append(IngredientAmount(name=spice, quantity_grams=2, is_spice=True))
    return PlannedMeal(name=name, meal_type=MealType.MAIN_COURSE, ingredients=ingredients, steps=["cook"])


async def _confirmed(
    session: AsyncSession, kitchen: Kitchen, stock: list[Row], *meals: PlannedMeal,
    start: date | None = TODAY,
) -> tuple[MealPlan, list[MealEntry]]:
    """``stock`` in the fridge and a confirmed plan of one day a meal."""
    for name, grams, on in stock:
        session.add(StockItem(
            household_id=kitchen.household_id, name=name, quantity_grams=grams, expiration_date=on
        ))
    plan_obj = MealPlanResponse(
        plan_id=None, days=[SingleDayResponse(meals=[m]) for m in meals], shopping_list=[]
    )
    plan = MealPlan(
        household_id=kitchen.household_id,
        created_by_user_id=kitchen.user_id,
        days=len(meals),
        meals_per_day=1,
        people_count=1,
        start_date=start,
        request_json="{}",
        response_json=plan_obj.model_dump_json(),
        kind="planned",
        confirmed_at=datetime.now(UTC),
    )
    session.add(plan)
    await session.flush()
    assert plan.id is not None
    entries = persist_meal_entries(session, kitchen.household_id, plan.id, plan_obj)
    await session.flush()
    await lock_kitchen(session, kitchen)
    return plan, entries


async def _fridge(session: AsyncSession, household_id: HouseholdId) -> set[Row]:
    rows = (
        await session.execute(select(StockItem).where(col(StockItem.household_id) == household_id))
    ).scalars().all()
    return {(r.name, r.quantity_grams, r.expiration_date) for r in rows}


class TestCookAndItsUndo:
    async def test_takes_the_recipes_food_as_far_as_there_is_and_no_spice(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        kitchen = Kitchen.of(test_user)
        stock: list[Row] = [("rice", 500, None), ("pasta", 100, SOON), ("salt", 50, None)]
        _, (entry,) = await _confirmed(
            db_session, kitchen, stock, _meal("Both", ("rice", 200), ("pasta", 150), spice="salt")
        )

        await use_food(db_session, kitchen.household_id, entry)
        assert await _fridge(db_session, kitchen.household_id) == {("rice", 300, None), ("salt", 50, None)}
        used = json.loads(entry.consumed_snapshot_json or "")
        assert [(b["name"], b["quantity_grams"]) for b in used] == [("rice", 200), ("pasta", 100)]

        await put_food_back(db_session, kitchen.household_id, entry)
        assert await _fridge(db_session, kitchen.household_id) == set(stock)
        assert entry.consumed_snapshot_json == "[]"

    async def test_food_past_its_date_is_used_only_after_the_rest(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        kitchen = Kitchen.of(test_user)
        _, (entry,) = await _confirmed(
            db_session, kitchen, [("milk", 100, OLD), ("milk", 100, SOON), ("milk", 100, None)],
            _meal("Milk", ("milk", 250)),
        )
        await use_food(db_session, kitchen.household_id, entry)
        assert await _fridge(db_session, kitchen.household_id) == {("milk", 50, OLD)}

    async def test_an_unreadable_recipe_moves_no_food(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        # The second is a leftover that lists food, which PlannedMeal refuses:
        # read as food, it would be taken twice, here and by its source.
        kitchen = Kitchen.of(test_user)
        _, (entry,) = await _confirmed(db_session, kitchen, [("rice", 500, None)], _meal("Rice", ("rice", 200)))
        leftover = {**json.loads(entry.meal_json), "leftover_of": {"day_index": 0, "meal_index": 0}}
        for blob in ("{not json", json.dumps(leftover)):
            entry.meal_json = blob
            await use_food(db_session, kitchen.household_id, entry)
            assert await _fridge(db_session, kitchen.household_id) == {("rice", 500, None)}
            assert entry.consumed_snapshot_json == "[]"

    async def test_leftovers_use_nothing_of_their_own(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        kitchen = Kitchen.of(test_user)
        again = PlannedMeal(
            name="Roast again", meal_type=MealType.LIGHT_LUNCH, ingredients=[], steps=["reheat"],
            leftover_of=LeftoverRef(day_index=0, meal_index=0),
        )
        plan, (roast, leftover) = await _confirmed(
            db_session, kitchen, [("rice", 500, None)], _meal("Sunday Roast", ("rice", 200)), again
        )
        # What the meal lists show it as (1-based here).
        assert (leftover.leftover_of_day_index, leftover.leftover_of_meal_index) == (1, 1)
        assert leftover.leftover_source_name == "Sunday Roast"

        for entry in (roast, leftover):
            entry.cooked_at = datetime.now(UTC)
            await use_food(db_session, kitchen.household_id, entry)
        assert await _fridge(db_session, kitchen.household_id) == {("rice", 300, None)}
        await put_food_back(db_session, kitchen.household_id, leftover)
        assert await _fridge(db_session, kitchen.household_id) == {("rice", 300, None)}

        # Nor is an uncooked one a meal whose food stays: only its source is.
        leftover.cooked_at = None
        await db_session.flush()
        returned, _ = await finish_plan_fridge(db_session, kitchen.household_id, plan)
        assert returned == 0


class TestFinishPlanFridge:
    async def test_counts_the_meals_not_cooked_and_moves_nothing(
        self, db_session: AsyncSession, test_user: User
    ) -> None:
        kitchen = Kitchen.of(test_user)
        plan, (rice, _) = await _confirmed(
            db_session, kitchen, [("rice", 500, None), ("pasta", 400, None)],
            _meal("Rice", ("rice", 200)), _meal("Pasta", ("pasta", 150)),
        )
        rice.cooked_at = datetime.now(UTC)
        await use_food(db_session, kitchen.household_id, rice)

        returned, waste = await finish_plan_fridge(db_session, kitchen.household_id, plan)

        assert (returned, waste) == (1, [])  # only the pasta
        assert plan.finished_at is not None
        assert await _fridge(db_session, kitchen.household_id) == {("rice", 300, None), ("pasta", 400, None)}


class TestTakeOutMissing:
    """Someone about to cook says a food is not at home: the fridge list was
    wrong about it, or the meal was short of it all along."""

    async def _said(
        self, session: AsyncSession, user: User, stock: list[Row], *meals: PlannedMeal,
        which: int = 0, gone: str = "lime", have: AtHome = AtHome(), start: date | None = TODAY,
    ) -> set[Row]:
        kitchen = Kitchen.of(user)
        _, entries = await _confirmed(session, kitchen, stock, *meals, start=start)
        await take_out_missing(
            session, kitchen.household_id, entries[which], meals[which], {food_key(gone): have}
        )
        await session.flush()
        return await _fridge(session, kitchen.household_id)

    async def test_what_the_list_had_wrong_goes(self, db_session: AsyncSession, test_user: User) -> None:
        # More of it than the meal needs, and still there is none: all of it.
        # The pack past its date was not what the meal counted on, so it stays.
        left = await self._said(
            db_session, test_user, [("lime", 60, SOON), ("lime", 90, None), ("lime", 10, OLD), ("rice", 100, None)],
            _meal("Soup", ("lime", 60), ("rice", 50)),
        )
        assert left == {("lime", 10, OLD), ("rice", 100, None)}

    async def test_what_the_meal_was_short_of_stays(self, db_session: AsyncSession, test_user: User) -> None:
        # 20 g of the 60 g: the rest was on the shopping list, not bought yet.
        left = await self._said(db_session, test_user, [("lime", 20, None)], _meal("Soup", ("lime", 60)))
        assert left == {("lime", 20, None)}

    async def test_what_an_earlier_meal_counts_on_stays(self, db_session: AsyncSession, test_user: User) -> None:
        soup, salad = _meal("Soup", ("lime", 60)), _meal("Salad", ("lime", 40))
        left = await self._said(db_session, test_user, [("lime", 150, None)], soup, salad, which=1)
        assert left == {("lime", 60, None)}

    async def test_a_past_days_meal_is_being_cooked_now(self, db_session: AsyncSession, test_user: User) -> None:
        soup, salad = _meal("Soup", ("lime", 60)), _meal("Salad", ("lime", 40))
        left = await self._said(
            db_session, test_user, [("lime", 100, None)], soup, salad, start=TODAY - timedelta(days=1)
        )
        assert left == set()

    async def test_a_food_the_meal_does_not_use_stays(self, db_session: AsyncSession, test_user: User) -> None:
        left = await self._said(
            db_session, test_user, [("lime", 60, None), ("rice", 9, None)], _meal("Soup", ("lime", 60)), gone="rice"
        )
        assert left == {("lime", 60, None), ("rice", 9, None)}

    async def test_some_of_it_is_all_there_is(self, db_session: AsyncSession, test_user: User) -> None:
        # 30 g, whatever the list says and the other meals count on. The oldest
        # was eaten first; what is past its date was not counted in.
        soup, salad = _meal("Soup", ("lime", 60)), _meal("Salad", ("lime", 40))
        left = await self._said(
            db_session, test_user, [("lime", 50, SOON), ("lime", 90, None), ("lime", 10, OLD), ("rice", 9, None)],
            soup, salad, which=1, have=AtHome(30),
        )
        assert left == {("lime", 30, None), ("lime", 10, OLD), ("rice", 9, None)}

    async def test_the_list_gets_what_it_did_not_know_of(self, db_session: AsyncSession, test_user: User) -> None:
        # Or the shopping list would ask for what the person just said is there.
        soup = _meal("Soup", ("lime", 60))
        left = await self._said(db_session, test_user, [("lime", 20, SOON), ("rice", 9, None)], soup, have=AtHome(30))
        assert left == {("lime", 30, SOON), ("rice", 9, None)}

    async def test_a_food_not_on_the_list_joins_it(self, db_session: AsyncSession, test_user: User) -> None:
        left = await self._said(
            db_session, test_user, [("rice", 9, None)], _meal("Soup", ("lime", 60)), have=AtHome(30)
        )
        assert left == {("lime", 30, None), ("rice", 9, None)}

    async def test_a_pack_past_its_date_may_be_what_they_have(self, db_session: AsyncSession, test_user: User) -> None:
        left = await self._said(
            db_session, test_user, [("lime", 50, OLD)], _meal("Soup", ("lime", 60)), have=AtHome(30)
        )
        assert left == {("lime", 50, OLD)}

    async def test_more_on_the_list_than_a_recipe_may_hold(self, db_session: AsyncSession, test_user: User) -> None:
        stock: list[Row] = [("lime", 29_000, SOON), ("lime", 29_000, None)]
        left = await self._said(db_session, test_user, stock, _meal("Soup", ("lime", 60)), have=AtHome(30))
        assert left == {("lime", 30, None)}


class TestAsSaid:
    @staticmethod
    def _carrots(grams: float, piece: float | None = 60) -> StockItemDTO:
        return StockItemDTO(name="Carrots", quantity_grams=grams, unit="ks" if piece else "g", piece_grams=piece)

    @pytest.mark.parametrize("listed", [7, 4, 3])
    def test_counted_pieces_stay_that_many(self, listed: int) -> None:
        # The recipe's 7 make 400 g, the fridge counts 60 g each: "4" is 4 in both.
        rows, too_much = as_said([self._carrots(listed * 60)], "carrot", AtHome(229, 4), TODAY)
        assert rows[0].quantity_grams == pytest.approx(229)
        assert rows[0].piece_grams is not None
        assert rows[0].quantity_grams / rows[0].piece_grams == pytest.approx(4)
        assert too_much == pytest.approx((listed - 4) * 229 / 4)

    def test_weighed_food_keeps_the_fridges_own_piece(self) -> None:
        rows, _ = as_said([self._carrots(420)], "carrot", AtHome(250), TODAY)
        assert (rows[0].quantity_grams, rows[0].piece_grams) == (250, 60)

    def test_counted_food_the_list_weighs_stays_weighed(self) -> None:
        rows, _ = as_said([self._carrots(420, None)], "carrot", AtHome(229, 4), TODAY)
        assert (rows[0].quantity_grams, rows[0].unit) == (229, "g")

    def test_counted_food_the_list_does_not_have_is_counted_there(self) -> None:
        rows, too_much = as_said([], "carrot", AtHome(229, 4), TODAY)
        assert [(r.name, r.quantity_grams, r.unit, r.piece_grams) for r in rows] == [("carrot", 229, "ks", 57.25)]
        assert too_much == -229


class TestMaterialiseLeftover:
    """_materialise_leftover DESTROYS the dish the model generated for that slot.

    That makes its guards and its return value load-bearing: it returns the
    replaced meal so generate_plan_days can put it back if the link is later
    repaired away. Without that, a repaired link leaves a content-free
    "Leftovers: X" ghost — no ingredients, no link, and a step telling the user
    to reheat a dish it no longer points at.
    """

    def _day(self, *meals: PlannedMeal) -> SingleDayResponse:
        return SingleDayResponse(meals=list(meals))

    def _dish(self, name: str = "Roast") -> PlannedMeal:
        return PlannedMeal(
            name=name,
            meal_type=MealType.HOT_DINNER,
            ingredients=[IngredientAmount(name="rice", quantity_grams=200)],
            steps=["cook"],
        )

    def test_replaces_the_slot_and_returns_the_original(self) -> None:
        source_day = self._day(self._dish("Sunday Roast"))
        today = self._day(self._dish("Some Lunch"))
        replaced = _materialise_leftover(
            today, 0, LeftoverAssignment(1, 0, LeftoverRef(day_index=0, meal_index=0), "hot_dinner", "hot_dinner"),
            [source_day], language="English",
        )
        assert replaced is not None
        assert replaced.name == "Some Lunch"  # the caller can restore this
        assert today.meals[0].name == "Leftovers: Sunday Roast"
        assert today.meals[0].ingredients == []
        assert today.meals[0].leftover_of == LeftoverRef(day_index=0, meal_index=0)
        # The slot's identity is preserved — meal_type is not overwritten.
        assert today.meals[0].meal_type == MealType.HOT_DINNER

    def test_writes_the_leftover_in_the_plan_language(self) -> None:
        """The replacement is server text among the model's: on a Czech plan it
        must be Czech, not "Leftovers: Těstoviny …" (seen 2026-12-16)."""
        source_day = self._day(self._dish("Těstoviny se smetanovou omáčkou"))
        today = self._day(self._dish("Polévka"))
        _materialise_leftover(
            today, 0, LeftoverAssignment(1, 0, LeftoverRef(day_index=0, meal_index=0), "hot_dinner", "hot_dinner"),
            [source_day], language="Czech",
        )
        assert today.meals[0].name == "Zbytky: Těstoviny se smetanovou omáčkou"
        assert today.meals[0].steps == [
            "Ohřejte dříve uvařené jídlo „Těstoviny se smetanovou omáčkou“ a podávejte."
        ]

    def test_refuses_to_chain_off_another_leftover(self) -> None:
        """model_construct is required here, not incidental: a VALID leftover
        always has empty ingredients, so the empty-source guard below would mask
        this one and the test would pass with the chain check deleted (verified
        by mutation). Giving the source both a link and ingredients isolates the
        chain guard so it is actually pinned."""
        chained_source = PlannedMeal.model_construct(
            name="Leftovers: X",
            meal_type=MealType.MAIN_COURSE,
            meal_type_label="",
            ingredients=[IngredientAmount(name="rice", quantity_grams=200)],
            steps=["reheat"],
            total_time_minutes=None,
            leftover_of=LeftoverRef(day_index=0, meal_index=0),
        )
        source_day = SingleDayResponse.model_construct(meals=[chained_source])
        today = self._day(self._dish("Real Dish"))
        replaced = _materialise_leftover(
            today, 0, LeftoverAssignment(1, 0, LeftoverRef(day_index=0, meal_index=0), "hot_dinner", "hot_dinner"),
            [source_day], language="English",
        )
        assert replaced is None
        assert today.meals[0].name == "Real Dish"  # untouched

    def test_refuses_a_valid_leftover_source_too(self) -> None:
        """The realistic shape — a proper leftover (no ingredients) — must also
        be refused, whichever guard catches it."""
        source_day = self._day(
            PlannedMeal(
                name="Leftovers: X",
                meal_type=MealType.MAIN_COURSE,
                ingredients=[],
                steps=["reheat"],
                leftover_of=LeftoverRef(day_index=0, meal_index=0),
            )
        )
        today = self._day(self._dish("Real Dish"))
        assert _materialise_leftover(
            today, 0, LeftoverAssignment(1, 0, LeftoverRef(day_index=0, meal_index=0), "hot_dinner", "hot_dinner"),
            [source_day], language="English",
        ) is None
        assert today.meals[0].name == "Real Dish"

    def test_refuses_a_source_with_no_ingredients(self) -> None:
        empty = PlannedMeal(
            name="Empty", meal_type=MealType.SOUP, ingredients=[], steps=["x"],
        )
        today = self._day(self._dish("Real Dish"))
        replaced = _materialise_leftover(
            today, 0, LeftoverAssignment(1, 0, LeftoverRef(day_index=0, meal_index=0), "hot_dinner", "hot_dinner"),
            [self._day(empty)], language="English",
        )
        assert replaced is None
        assert today.meals[0].name == "Real Dish"

    def test_no_op_when_the_slot_is_missing_from_a_short_response(self) -> None:
        today = self._day(self._dish())
        replaced = _materialise_leftover(
            today, 5, LeftoverAssignment(1, 5, LeftoverRef(day_index=0, meal_index=0), "hot_dinner", "hot_dinner"),
            [self._day(self._dish())], language="English",
        )
        assert replaced is None
        assert len(today.meals) == 1

    def test_no_op_when_the_source_is_out_of_range(self) -> None:
        today = self._day(self._dish("Real Dish"))
        replaced = _materialise_leftover(
            today, 0, LeftoverAssignment(1, 0, LeftoverRef(day_index=9, meal_index=0), "hot_dinner", "hot_dinner"),
            [self._day(self._dish())], language="English",
        )
        assert replaced is None
        assert today.meals[0].name == "Real Dish"

    def test_refuses_a_source_slot_the_llm_reordered(self) -> None:
        """THE production failure this guard exists for.

        The link is decided from the LAYOUT before generation but applied to
        GENERATED meals after it, and meal_planner explicitly tolerates the LLM
        returning a day's meals in a different order ("accepting response
        as-is"). So positions are not a reliable handle on slots.

        Layout said the source slot was hot_dinner; the model actually put a
        snack there. Linking anyway would make tomorrow's lunch "Leftovers:
        <snack>" with NO food behind it — the leftover is excluded from the
        shopping list, so nothing is bought for that meal. Every L1-L11
        invariant still passes: they check indices and ingredients, never slots.
        """
        snack_at_the_dinner_slot = PlannedMeal(
            name="Toasted almonds",
            meal_type=MealType.SNACK,
            ingredients=[IngredientAmount(name="almonds", quantity_grams=50)],
            steps=["toast"],
        )
        today = self._day(self._dish("Real Lunch"))
        replaced = _materialise_leftover(
            today, 0,
            LeftoverAssignment(
                1, 0, LeftoverRef(day_index=0, meal_index=0),
                "hot_dinner",  # what the layout asked for
                "hot_dinner",
            ),
            [self._day(snack_at_the_dinner_slot)], language="English",
        )
        assert replaced is None
        assert today.meals[0].name == "Real Lunch"  # the real dish survives

    def test_refuses_a_target_slot_the_llm_reordered(self) -> None:
        """The mirror. If the TARGET day is reordered, the leftover would
        overwrite whichever dish happened to land at that position."""
        soup_where_the_lunch_should_be = PlannedMeal(
            name="Tomato soup",
            meal_type=MealType.SOUP,
            ingredients=[IngredientAmount(name="tomato", quantity_grams=300)],
            steps=["simmer"],
        )
        today = self._day(soup_where_the_lunch_should_be)
        replaced = _materialise_leftover(
            today, 0,
            LeftoverAssignment(
                1, 0, LeftoverRef(day_index=0, meal_index=0),
                "hot_dinner",
                "light_lunch",  # layout said lunch; the model put soup here
            ),
            [self._day(self._dish("Sunday Roast"))], language="English",
        )
        assert replaced is None
        assert today.meals[0].name == "Tomato soup"

    def test_planner_records_the_slots_it_decided_about(self) -> None:
        """The guard is only possible because the assignment carries the slots
        from the layout — pin that they're populated and correct."""
        from app.services.leftovers import plan_leftover_links

        layouts: list[list[str] | None] = [
            ["hot_dinner", "snack"],
            ["light_lunch", "snack"],
        ]
        (a,) = plan_leftover_links(layouts)
        assert a.source_meal_type == "hot_dinner"
        assert a.target_meal_type == "light_lunch"

    def test_long_source_name_is_truncated_not_raised(self) -> None:
        """PlannedMeal.name caps at 200. "Leftovers: " + a 200-char source name
        would exceed it and raise OUTSIDE the guarded generation block, 500ing
        the whole request."""
        long_name = "A" * 200
        source_day = self._day(self._dish(long_name))
        today = self._day(self._dish("Lunch"))
        replaced = _materialise_leftover(
            today, 0, LeftoverAssignment(1, 0, LeftoverRef(day_index=0, meal_index=0), "hot_dinner", "hot_dinner"),
            [source_day], language="English",
        )
        assert replaced is not None
        assert len(today.meals[0].name) <= 200
        assert today.meals[0].name.startswith("Leftovers: AAA")
