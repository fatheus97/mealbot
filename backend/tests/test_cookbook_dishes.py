"""Dishes of the cookbook put into a new plan (app/services/cookbook_dishes.py)."""

import re
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta

import pytest
from httpx import AsyncClient
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.meal_types import MealType
from app.llm.client import llm_client
from app.models.db_models import MachineCorrection, MealEntry, MealPlan, PlanHealth, User
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    LlmWeekOutline,
    MealPlanRequest,
    OutlineMeal,
    PlannedMeal,
)
from app.services.cookbook_dishes import (
    Favourite,
    favourites,
    place_favourites,
)
from app.services.kitchen import Kitchen

MONDAY = date(2027, 1, 4)
DAY = ["breakfast", "lunch", "dinner"]


def _dish(
    name: str = "Svíčková", kind: str = "dinner", minutes: int | None = 120,
    foods: Sequence[tuple[str, str]] = (("hovězí maso", "beef"), ("mrkev", "carrot")),
    steps: Sequence[str] = ("Maso opečte a duste s 200 g mrkve.",), as_generated: bool = True,
) -> PlannedMeal:
    return PlannedMeal(
        name=name, meal_type=MealType(kind), meal_type_label="Hlavní jídlo", steps=list(steps),
        total_time_minutes=minutes, as_generated=as_generated,
        ingredients=[IngredientAmount(name=cs, quantity_grams=400, name_en=en) for cs, en in foods],
    )


def _place(
    *dishes: PlannedMeal | Favourite, layouts: Sequence[list[str]] = (DAY,) * 3,
    portions: Sequence[Sequence[int]] | None = None, taken: Sequence[tuple[int, int]] = (), **request: object,
) -> dict[tuple[int, int], PlannedMeal]:
    return place_favourites(
        [d if isinstance(d, Favourite) else Favourite(d, 1, None) for d in dishes],
        MealPlanRequest.model_validate({"language": "Czech", **request}),
        layouts, portions or [[1] * len(day) for day in layouts], taken, MONDAY,
    )


class TestWhereADishGoes:
    @pytest.mark.parametrize(("minutes", "days"), [(30, {0, 1, 2}), (31, {1, 2}), (None, {1, 2})])
    def test_a_quick_dinner_is_no_roast(self, minutes: int | None, days: set[int]) -> None:
        """Monday's dinner is to be done in 30 minutes."""
        got = {
            cell for _ in range(60)
            for cell in _place(_dish(minutes=minutes), first_day=MONDAY, tastes={"quick": {"lunches": [1], "dinners": [1]}})
        }
        assert {d for d, _ in got} == days

    @pytest.mark.parametrize(("kind", "slots"), [
        ("dinner", {"lunch", "dinner"}),
        ("lunch", {"lunch", "dinner"}),
        ("main_course", {"lunch", "dinner", "main_course", "hot_dinner"}),
        ("sweet_breakfast", {"breakfast", "sweet_breakfast"}),
        ("savory_breakfast", {"breakfast", "savory_breakfast"}),
        ("breakfast", {"breakfast"}),
        ("cold_dinner", {"dinner", "cold_dinner"}),
        ("soup", {"soup"}),
        ("dessert", {"dessert"}),
    ])
    def test_the_kind_of_meal_holds(self, kind: str, slots: set[str]) -> None:
        """No sirloin for breakfast; lunch and dinner swap."""
        fits = {
            slot.value for slot in MealType
            if _place(_dish(kind=kind), layouts=[[slot.value]] * 3)
        }
        assert fits == slots

    def test_it_is_that_meal_of_the_plan_then(self) -> None:
        [(cell, meal)] = _place(_dish(kind="dinner"), layouts=[["lunch"]] * 3).items()
        assert (meal.meal_type, meal.meal_type_label, meal.from_cookbook) == ("lunch", "", True)
        assert cell in {(0, 0), (1, 0), (2, 0)}

    def test_one_a_day_and_a_third_of_the_meals(self) -> None:
        many = [_dish(f"Jídlo {n}", kind="dinner" if n % 2 else "breakfast") for n in range(20)]
        placed = _place(*many)
        assert len(placed) == 3 and {d for d, _ in placed} == {0, 1, 2}
        assert len(_place(*many, layouts=[["dinner"]] * 7)) == 2
        assert not _place(*many, layouts=[["breakfast", "dinner"]])

    def test_a_slot_that_is_spoken_for_is_left_alone(self) -> None:
        taken = [(d, i) for d in range(3) for i in range(3) if (d, i) != (1, 2)]
        assert list(_place(_dish(), taken=taken)) == [(1, 2)]

    def test_only_where_as_much_is_cooked(self) -> None:
        """Its steps say the amounts, so it is never multiplied."""
        portions = [[1, 1, 2], [1, 1, 1], [1, 1, 1]]
        for _ in range(20):
            assert (0, 2) not in _place(_dish(), portions=portions)
        assert list(_place(Favourite(_dish(), 2, None), portions=portions)) == [(0, 2)]


class TestHowLongItRests:
    @pytest.mark.parametrize(("minutes", "days"), [(20, 14), (30, 14), (31, 28), (180, 28), (None, 28)])
    def test_a_quick_dish_comes_back_sooner(self, minutes: int | None, days: int) -> None:
        def due(rested: int) -> bool:
            last = MONDAY - timedelta(days=rested)
            return bool(_place(Favourite(_dish(minutes=minutes), 1, last), layouts=[["dinner"], ["soup"], ["soup"]]))

        assert not due(days - 1)
        assert due(days)

    def test_the_day_of_the_plan_counts(self) -> None:
        last = MONDAY - timedelta(days=26)
        assert list(_place(Favourite(_dish(), 1, last), layouts=[["dinner"]] * 3)) == [(2, 0)]

    def test_not_while_it_is_planned_ahead(self) -> None:
        assert not _place(Favourite(_dish(), 1, MONDAY + timedelta(days=9)))


def _asked(**request: object) -> MealPlanRequest:
    return MealPlanRequest.model_validate({"language": "Czech", **request})


def _served(dish: PlannedMeal, now: MealPlanRequest, then: MealPlanRequest | None = None) -> bool:
    return bool(place_favourites([Favourite(dish, 1, None, then)], now, [DAY] * 3, [[1] * 3] * 3, (), MONDAY))


class TestWhoEatsNow:
    """The recipe was written for whoever ate then."""

    @pytest.mark.parametrize("wishes", [
        {"diet_types": ["vegetarian"]}, {"diet_types": ["low_fodmap"]}, {"diet_types": ["vegan", "diabetic"]},
        {"diet_types": ["baby_food"]}, {"avoid_ingredients": ["ryby"]}, {"allergens": ["sulphites"]},
        {"taste_preferences": ["Večeře do 20 minut"]}, {"child_age": "1_year"}, {"child_age": "3_4_years"},
        {"child_age": "6_11_months"},
    ])
    def test_it_was_written_for_what_they_ask_now(self, wishes: dict[str, object]) -> None:
        """No list of words knows that a trout is a fish; the model that wrote it did."""
        dish, now = _dish("Pečené brambory", foods=(("brambory", "potatoes"), ("cuketa", "courgette"))), _asked(**wishes)
        assert not _served(dish, now)  # cooked right away: saved without what was asked
        assert not _served(dish, now, _asked())
        assert _served(dish, now, _asked(**wishes))
        assert _served(dish, _asked(), _asked(**wishes))  # they ask for less now

    @pytest.mark.parametrize("wishes", [
        {"diet_types": ["balanced"]}, {"diet_types": ["dairy_free", "gluten_free"]}, {"taste_preferences": ["italske", "Asijské"]},
        {"taste_preferences": ["česká  klasika", "středomořská kuchyně", "Italian", "Thai food"]},
    ])
    def test_a_cuisine_and_what_the_allergen_screen_settles_do_not_matter(self, wishes: dict[str, object]) -> None:
        dish, now = _dish(foods=(("hovězí maso", "beef"),)), _asked(**wishes)
        assert _served(dish, now) and _served(dish, now, _asked())

    def test_a_family_with_a_child_gets_what_was_written_for_one(self) -> None:
        dish = _dish("Cuketa", foods=(("cuketa", "courgette"),))
        assert _served(dish, _asked(child_age="3_4_years"), _asked(child_age="1_year"))
        assert not _served(dish, _asked(child_age="2_years"), _asked(child_age="3_4_years"))  # may hold ham
        assert _served(dish, _asked(child_age="5_15_years"), _asked())  # its rules are all read by name

    @pytest.mark.parametrize(("diet", "food"), [("dairy_free", ("smetana", "cream")), ("gluten_free", ("chléb", "bread"))])
    def test_the_screen_does_settle_them(self, diet: str, food: tuple[str, str]) -> None:
        assert not _served(_dish(foods=(food,)), _asked(diet_types=[diet]))

    @pytest.mark.parametrize("wish", [
        "lehké", "light", "bez masa", "italské bez masa", "jen italské", "vegetariánská italská kuchyně", "Italian without cheese",
        "pizza", "indické jídlo bez lepku",
    ])
    def test_any_other_wish_does(self, wish: str) -> None:
        now = _asked(taste_preferences=[wish])
        assert not _served(_dish(), now) and _served(_dish(), now, now)

    def test_the_words_may_be_typed_another_way(self) -> None:
        assert _served(_dish(), _asked(avoid_ingredients=[" houby"]), _asked(avoid_ingredients=["Houby", "ryby"]))

    @pytest.mark.parametrize(("wishes", "added"), [
        ({"diet_types": ["vegetarian"]}, ("slanina", "bacon")),
        ({"diet_types": ["vegetarian"]}, ("vývar", "beef stock")),
        ({"diet_types": ["halal"]}, ("mleté maso", "mixed ground pork and beef")),
        ({"diet_types": ["keto"]}, ("rýže", "rice")),
        ({"diet_types": ["baby_food"]}, ("med", "honey")),
        ({"diet_types": ["baby_food"]}, ("sladká zálivka", "honey")),
        ({"child_age": "3_4_years"}, ("vlašské ořechy", "walnuts")),
        ({"child_age": "3_4_years"}, ("sypání", "chopped walnuts")),
        ({"child_age": "5_15_years"}, ("ryba", "swordfish")),
        ({"diet_types": ["dairy_free"]}, ("smetana", "cream")),
        ({"avoid_ingredients": ["houby"]}, ("sušené houby", "dried mushrooms")),
    ])
    def test_the_names_are_read_as_well(self, wishes: dict[str, object], added: tuple[str, str]) -> None:
        foods, now = (("cuketa", "courgette"),), _asked(**wishes)
        assert _served(_dish("Cuketa", foods=foods), now, now)
        assert not _served(_dish("Cuketa", foods=(*foods, added)), now, now)

    @pytest.mark.parametrize("wishes", [
        {"diet_types": ["halal"]}, {"avoid_ingredients": ["ryby"]}, {"allergens": ["sulphites"]}, {"taste_preferences": ["lehké"]},
    ])
    def test_a_changed_recipe_is_not_what_was_asked_for(self, wishes: dict[str, object]) -> None:
        """An edit can put wine into the steps, or a trout into a plan without fish."""
        now = _asked(**wishes)
        assert _served(_dish(), now, now)
        assert not _served(_dish(as_generated=False), now, now)
        assert _served(_dish(as_generated=False), _asked(taste_preferences=["italské"]), now)

    @pytest.mark.parametrize(("allergen", "foods"), [
        ("milk", ("smetana", "cream")), ("celery", ("celer", "celery")), ("cereals_with_gluten", ("chléb", "bread")),
        ("milk", ("cosi", None)),  # nobody can tell what it is
    ])
    def test_an_allergy_reads_the_recipe_itself(self, allergen: str, foods: tuple[str, str]) -> None:
        now = _asked(allergens=[allergen])
        assert _served(_dish(), now)
        assert not _served(_dish(foods=(foods,)), now)
        assert not _served(_dish(foods=(foods,)), now, now)

    def test_a_step_is_read_too(self) -> None:
        assert not _served(_dish(steps=["Do omáčky přidejte máslo."]), _asked(allergens=["milk"]))

    def test_it_is_in_the_language_of_the_plan(self) -> None:
        english = _dish("Roast", foods=(("beef", "beef"),), steps=["Roast it."])
        assert _served(english, _asked(language="English"), _asked(language="English"))
        assert not _served(english, _asked(), _asked(language="English"))
        # Without its request the letters tell.
        assert _served(english, _asked(language="English")) and not _served(english, _asked())
        assert _served(_dish(), _asked()) and not _served(_dish(), _asked(language="English"))
        slovak = _dish("Rezeň", foods=(("strúhanka", "breadcrumbs"),), steps=["Obal ho."])
        assert not _served(slovak, _asked(language="English"))

    def test_a_product_says_which_kind_to_buy(self) -> None:
        dish = _dish(foods=(("hovězí maso", "beef"), ("vývar", "stock")))
        [plain] = _place(dish).values()
        [meal] = _place(dish, allergens=["celery"]).values()
        assert plain.ingredients[1].name == "vývar"
        assert "bez celeru" in meal.ingredients[1].name
        # A diet that is one allergen buys the same way.
        [meal] = _place(dish, diet_types=["gluten_free"]).values()
        assert meal.ingredients[1].name == "vývar (bez lepku)"
        assert dish.ingredients[1].name == "vývar"  # the cookbook keeps its own


async def _save(
    session: AsyncSession, user: User, meal: PlannedMeal, *, star: bool = True, people: int = 2,
    kind: str = "planned", start: date | None = date(2026, 10, 5), day: int = 1, cooked: datetime | None = None, feeds: int = 0,
    request: str = '{"language": "Czech"}', health: PlanHealth | None = None,
) -> None:
    kitchen = Kitchen.of(user)
    plan = MealPlan(
        household_id=kitchen.household_id, created_by_user_id=kitchen.user_id, days=7, meals_per_day=1,
        people_count=people, kind=kind, start_date=start, request_json=request, response_json="{}",
        confirmed_at=datetime.now(UTC),
    )
    session.add(plan)
    await session.flush()
    assert plan.id is not None
    if health:
        health.meal_plan_id = plan.id
        session.add(health)
    for n in range(1 + feeds):
        session.add(MealEntry(
            household_id=kitchen.household_id, meal_plan_id=plan.id, day_index=day + n, meal_index=1,
            name=f"Zbytek: {meal.name}" if n else meal.name, meal_type=meal.meal_type,
            meal_json=meal.model_dump_json(), is_favorite=star, cooked_at=cooked,
            leftover_of_day_index=day if n else None, leftover_of_meal_index=1 if n else None,
        ))
    await session.flush()


class TestTheCookbook:
    async def test_when_they_had_it_last(self, db_session: AsyncSession, test_user: User) -> None:
        """Cooked, or planned: nobody marks every meal. Not merely saved."""
        household = Kitchen.of(test_user).household_id
        await _save(db_session, test_user, _dish("Uvařené"), start=MONDAY, cooked=datetime(2026, 12, 1, tzinfo=UTC))
        await _save(db_session, test_user, _dish("Plánované"), start=date(2026, 11, 2), day=3)
        await _save(db_session, test_user, _dish("Plánované"), star=False, start=date(2026, 11, 23))
        await _save(db_session, test_user, _dish("Uložené"), kind="cook_now")
        await _save(db_session, test_user, _dish("Bez hvězdičky"), star=False)
        assert {f.meal.name: f.last for f in await favourites(db_session, household, 2)} == {
            "Uložené": None, "Plánované": date(2026, 11, 23), "Uvařené": date(2026, 12, 1),
        }

    async def test_a_plan_without_dates_counts_from_when_it_was_made(
        self, db_session: AsyncSession, test_user: User,
    ) -> None:
        await _save(db_session, test_user, _dish(), start=None)
        [dish] = await favourites(db_session, Kitchen.of(test_user).household_id, 2)
        assert dish.last == datetime.now(UTC).date()

    async def test_nobody_gets_the_dishes_of_another_household(
        self, db_session: AsyncSession, test_user: User,
    ) -> None:
        stranger = User(
            email="stranger@example.com", normalized_email="stranger@example.com", hashed_password="x",
        )
        db_session.add(stranger)
        await db_session.flush()
        await _save(db_session, stranger, _dish(), start=MONDAY)
        household = Kitchen.of(test_user).household_id
        assert await favourites(db_session, household, 2) == []
        # Nor does their cooking of the same dish count here.
        await _save(db_session, test_user, _dish(), start=date(2026, 11, 2))
        assert [f.last for f in await favourites(db_session, household, 2)] == [date(2026, 11, 2)]

    async def test_what_it_was_written_for(self, db_session: AsyncSession, test_user: User) -> None:
        """Diets and allergies are kept beside the plan (services/health_consent)."""
        household, me = Kitchen.of(test_user).household_id, Kitchen.of(test_user).user_id
        asked = '{"language": "Czech", "taste_preferences": ["bez smažení"], "diet_types": [], "allergens": [], "avoid_ingredients": []}'
        await _save(db_session, test_user, _dish("Plán"), request=asked, health=PlanHealth(
            meal_plan_id=0, entered_by_user_id=me, diet_types=["vegan"], avoid_ingredients=["houby"], allergens=[],
        ))
        await _save(db_session, test_user, _dish("Hned"), kind="cook_now", request='{"recipe": {}}')
        await _save(db_session, test_user, _dish("Rozbité"), request="[]")
        found = {f.meal.name: f.made_for for f in await favourites(db_session, household, 2)}
        assert set(found) == {"Plán", "Hned"} and found["Hned"] is None
        then = found["Plán"]
        assert then and (then.diet_types, then.avoid_ingredients, then.taste_preferences) == (["vegan"], ["houby"], ["bez smažení"])

    async def test_for_how_many_it_was_cooked(self, db_session: AsyncSession, test_user: User) -> None:
        household = Kitchen.of(test_user).household_id
        await _save(db_session, test_user, _dish("Pro deset"), people=10)
        await _save(db_session, test_user, _dish("I na zítra"), feeds=1)
        assert [(f.meal.name, f.portions) for f in await favourites(db_session, household, 2)] == [("I na zítra", 2)]


class _Model:
    """Answers with one dish per meal it is asked for."""

    def __init__(self) -> None:
        self.days: list[tuple[list[str], str]] = []
        self.outlines: list[str] = []

    async def __call__(
        self, system_prompt: str, user_prompt: str, response_model: type[BaseModel],
        mock_context: dict[str, list[str]] | None = None, mock: bool = False,
    ) -> BaseModel:
        if response_model is LlmWeekOutline:
            self.outlines.append(user_prompt)
            # A title for every meal it is asked for, or the days are written one by one.
            return LlmWeekOutline(meals=[
                OutlineMeal(slot=int(n), taste="savory", main_en=f"main{n}", protein_en=f"protein{n}", dish=f"Titul{n}", uses=[])
                for n in re.findall(r"^(\d+)\. day \d", user_prompt, re.MULTILINE)
            ])
        assert mock_context is not None
        slots = mock_context["slots"]
        self.days.append((slots, user_prompt))
        return LlmDayResponse(meals=[
            GeneratedMeal(
                name=f"Nové {slot} {len(self.days)}", meal_type=MealType(slot), steps=["Uvařte."],
                ingredients=[IngredientAmount(name="cizrna", quantity_grams=100, name_en="chickpeas")],
            )
            for slot in slots
        ])


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch, test_user: User) -> _Model:
    test_user.language = "Czech"
    fake = _Model()
    monkeypatch.setattr(llm_client, "chat_json", fake)
    monkeypatch.setattr(settings, "llm_mock", False)
    return fake


async def _plan(client: AsyncClient, days: Sequence[list[str]], **request: object) -> list[list[dict[str, object]]]:
    body = {"people_count": 2, "stock_only": False, "day_layouts": list(days), **request}
    resp = await client.post(f"/api/plan?days={len(days)}&start_date={MONDAY}", json=body)
    assert resp.status_code == 200, resp.text
    _plan.list = [i["name"] for i in resp.json()["shopping_list"]]  # type: ignore[attr-defined]
    return [day["meals"] for day in resp.json()["days"]]


class TestAPlan:
    async def test_nobody_is_asked_for_that_meal(
        self, client: AsyncClient, model: _Model, db_session: AsyncSession, test_user: User,
    ) -> None:
        await _save(db_session, test_user, _dish("Lívance", "breakfast", 20, foods=(("mouka", "flour"),)))
        await _save(db_session, test_user, _dish("Svíčková"), feeds=1)
        days = await _plan(client, [DAY] * 3)
        assert [[m["meal_type"] for m in day] for day in days] == [DAY] * 3
        ours = {(d, i): str(m["name"]) for d, day in enumerate(days) for i, m in enumerate(day) if m["from_cookbook"]}
        assert sorted(ours.values()) == ["Lívance", "Svíčková"]
        asked = {len(slots) for slots, _ in model.days}
        assert sum(len(slots) for slots, _ in model.days) == 7 and asked <= {2, 3}
        # The model stays away from them and does not plan their meals.
        assert all("Svíčková" in prompt and "Lívance" in prompt for _, prompt in model.days)
        assert "Svíčková" in model.outlines[0]
        assert len(re.findall(r"^\d+\. day \d", model.outlines[0], re.MULTILINE)) == 5
        # Each of the others keeps the title that was meant for it.
        kinds = dict(re.findall(r"^(\d+)\. day \d, (\w+)", model.outlines[0], re.MULTILINE))
        told = [pair for _, prompt in model.days for pair in re.findall(r"^ +\d+\. (\w+): .*?Titul(\d+)", prompt, re.MULTILINE)]
        assert len(told) == 5 and all(kinds[number] == kind for kind, number in told)
        # The next lunch reheats it, and what it takes is bought.
        [(cell, _)] = [(c, n) for c, n in ours.items() if n == "Svíčková"]
        reheated = [m["leftover_of"] for day in days for m in day if m["leftover_of"]]
        assert {"day_index": cell[0], "meal_index": cell[1], "storage": "fridge"} in reheated
        assert "hovězí maso" in _plan.list  # type: ignore[attr-defined]

    async def test_a_day_that_is_all_from_the_cookbook_costs_no_call(
        self, client: AsyncClient, model: _Model, db_session: AsyncSession, test_user: User,
    ) -> None:
        await _save(db_session, test_user, _dish())
        days = await _plan(client, [["dinner"]] * 3)
        assert [len(day) for day in days] == [1, 1, 1]
        assert [slots for slots, _ in model.days] == [["dinner"]] * 2

    async def test_its_food_is_not_offered_to_another_dish(
        self, client: AsyncClient, model: _Model, db_session: AsyncSession, test_user: User,
    ) -> None:
        put = await client.put("/api/fridge", json=[{"name": "hovězí maso", "quantity_grams": 400}])
        assert put.status_code == 200
        await _save(db_session, test_user, _dish())
        await _plan(client, [["dinner"]] * 3)
        assert not any("hovězí maso: 400" in prompt for _, prompt in model.days)
        assert "hovězí maso" not in _plan.list  # type: ignore[attr-defined]

    async def test_what_it_used_up_is_not_asked_for_again(
        self, client: AsyncClient, model: _Model, db_session: AsyncSession, test_user: User,
    ) -> None:
        fridge = [{"name": "hovězí maso", "quantity_grams": 410}, {"name": "mrkev", "quantity_grams": 900}]
        assert (await client.put("/api/fridge", json=fridge)).status_code == 200
        await _save(db_session, test_user, _dish())
        await _plan(client, [["dinner"]] * 3, ingredients_to_use=["Hovězí maso", "pórek"])
        assert len(model.days) == 2
        wanted = [line for line in model.outlines[0].splitlines() if "pórek" in line]
        assert wanted and not any("ovězí maso" in line for line in wanted)

    async def test_stock_they_have_keeps_its_name(
        self, client: AsyncClient, model: _Model, db_session: AsyncSession, test_user: User,
    ) -> None:
        assert (await client.put("/api/fridge", json=[{"name": "vývar", "quantity_grams": 500}])).status_code == 200
        await _save(db_session, test_user, _dish(foods=(("hovězí maso", "beef"), ("vývar", "stock"))))
        days = await _plan(client, [["dinner"]] * 3, allergens=["celery"])
        [ours] = [m for day in days for m in day if m["from_cookbook"]]
        assert [i["name"] for i in ours["ingredients"]] == ["hovězí maso", "vývar"]  # type: ignore[attr-defined]
        assert not any("vývar" in name for name in _plan.list)  # type: ignore[attr-defined]

    async def test_no_food_is_kept_for_a_day_that_needs_none(
        self, client: AsyncClient, model: _Model, db_session: AsyncSession, test_user: User,
    ) -> None:
        """Its lunch is reheated and its soup comes from the cookbook."""
        foods = ["cuketa", "pórek", "batáty", "kapusta"]
        put = await client.put("/api/fridge", json=[{"name": food, "quantity_grams": 900, "need_to_use": True} for food in foods])
        assert put.status_code == 200
        await _save(db_session, test_user, _dish("Vývar s nudlemi", "soup"))
        days = await _plan(client, [["dinner"], ["lunch", "soup"], ["dinner"], ["dinner"]])
        assert days[1][0]["leftover_of"] and days[1][1]["from_cookbook"]
        # All of it went to dinners that somebody will cook.
        dealt = [slots for slots, prompt in model.days for food in foods if f"{food}: 900" in prompt]
        assert dealt == [["dinner"]] * 4

    async def test_nor_for_one_with_a_meal_only_from_home(
        self, client: AsyncClient, model: _Model, db_session: AsyncSession, test_user: User,
    ) -> None:
        foods = ["cuketa", "pórek", "batáty", "kapusta", "losos", "kuřecí prsa"]
        put = await client.put("/api/fridge", json=[{"name": food, "quantity_grams": 900, "need_to_use": True} for food in foods])
        assert put.status_code == 200
        await _save(db_session, test_user, _dish("Vývar s nudlemi", "soup"))
        days = await _plan(
            client, [["soup", "dinner"], ["dinner"], ["dinner"], ["dinner"]], stock_only=True, home_meals=[[1], [], [], []],
        )
        assert days[0][0]["from_cookbook"] and days[0][1]["home_asked"]
        # What the dinner from home was not given is all there for the other three.
        others = [prompt for _, prompt in model.days if "FROM HOME" not in prompt]
        assert len(others) == 3
        assert all(sum(f"— {food}: " in prompt for prompt in others) == 1 for food in foods)

    async def test_a_meal_only_from_home_is_never_one_of_them(
        self, client: AsyncClient, model: _Model, db_session: AsyncSession, test_user: User,
    ) -> None:
        await _save(db_session, test_user, _dish())
        days = await _plan(client, [["dinner"]] * 3, stock_only=True)
        assert not any(m["from_cookbook"] for day in days for m in day)
        days = await _plan(client, [["dinner"]] * 3, stock_only=True, home_meals=[[0], [0], []])
        assert [day[0]["from_cookbook"] for day in days] == [False, False, True]

    async def test_an_edit_makes_it_their_own(
        self, client: AsyncClient, model: _Model, db_session: AsyncSession, test_user: User,
    ) -> None:
        await _save(db_session, test_user, _dish())
        body = {"people_count": 2, "stock_only": False, "day_layouts": [["dinner"]] * 3}
        plan = (await client.post("/api/plan?days=3", json=body)).json()
        [day] = [d for d in range(3) if plan["days"][d]["meals"][0]["from_cookbook"]]
        meal = plan["days"][day]["meals"][0]
        same = {key: meal[key] for key in ("name", "ingredients", "steps", "total_time_minutes")}
        resp = await client.patch(f"/api/plan/{plan['plan_id']}/days/{day}/meals/0", json=same)
        assert (resp.json()["from_cookbook"], resp.json()["as_generated"]) == (True, True)
        assert (await db_session.execute(select(func.count()).select_from(MachineCorrection))).scalar_one() == 0
        edit = same | {"name": "Svíčková po našem"}
        resp = await client.patch(f"/api/plan/{plan['plan_id']}/days/{day}/meals/0", json=edit)
        assert resp.status_code == 200, resp.text
        assert resp.json()["from_cookbook"] is False
        assert (meal["as_generated"], resp.json()["as_generated"]) == (True, False)

    @pytest.mark.parametrize(("more", "still"), [({}, True), ({"diet_types": ["low_fodmap"]}, False), ({"diet_types": ["vegan"]}, True)])
    async def test_a_repeated_plan_for_more_diets_was_not_written_for_them(
        self, client: AsyncClient, model: _Model, more: dict[str, object], still: bool,
    ) -> None:
        plan = (await client.post("/api/plan?days=1", json={"people_count": 2, "diet_types": ["vegan"], "day_layouts": [["dinner"]]})).json()
        assert plan["days"][0]["meals"][0]["as_generated"] is True
        resp = await client.post(f"/api/plan/{plan['plan_id']}/repeat", json={"start_date": str(MONDAY), **more})
        assert resp.status_code == 200, resp.text
        assert resp.json()["days"][0]["meals"][0]["as_generated"] is still
