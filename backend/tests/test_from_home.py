"""Meals made only from the food at home ("only from what I have"): which ones
the food is enough for, what each of them gets, and what happens when the model
takes food that is not there.

The model is faked. How good such plans are is measured on the real API.
"""

import re
from collections import Counter
from datetime import date

import pytest
from httpx import AsyncClient
from pydantic import BaseModel

from app.api.recipe import _stamp_from_generation
from app.core.config import settings
from app.core.dietary import Allergen
from app.core.food_words import said_at
from app.core.meal_types import MealType
from app.llm.client import llm_client
from app.models.db_models import User
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
)
from app.services import week_outline
from app.services.meal_planner import HomeDay, _kept_to_home, render_day_prompt, settle_from_home
from app.services.week_outline import (
    OutlineDay,
    briefs_at_once,
    deal_home,
    draft_from_home,
    home_slots,
    in_one,
    may_be_eaten,
    split_fridge,
)


def _stock(**grams: float) -> list[StockItemDTO]:
    return [StockItemDTO(name=name.replace("_", " "), quantity_grams=g) for name, g in grams.items()]


#: Three meals for two people.
SMALL = _stock(brambory=1000, cibule=300, vejce=330, eidam=150, chléb=300, rajčata=300, máslo=100, mléko=500)


def _day(**dishes: list[str]) -> OutlineDay:
    """A day of titled dishes, each with the foods it is built on; "_" in place
    of a title = the day's call chooses."""
    titles = [title.replace("_", " ").strip() or None for title in dishes]
    return OutlineDay(
        dishes=titles, foods={f for uses in dishes.values() for f in uses},
        uses={i: set(uses) for i, uses in enumerate(dishes.values()) if titles[i]},
    )


def _grams(rows: list[StockItemDTO]) -> dict[str, float]:
    return {row.name: row.quantity_grams for row in rows}


# ── Which meals the food is enough for ──────────────────────────────────────

class TestHomeSlots:
    ASKED = [(d, i) for d in range(2) for i in range(3)]

    def test_the_soonest_ones(self) -> None:
        assert home_slots(self.ASKED, [[1] * 3] * 2, SMALL, 2, "Czech") == {(0, 0): 2, (0, 1): 2, (0, 2): 2}

    def test_a_dish_cooked_for_two_meals_counts_twice(self) -> None:
        # The dinner would need the food of two, so a later single one gets it.
        assert home_slots(self.ASKED, [[1, 1, 2], [1] * 3], SMALL, 2, "Czech") == {(0, 0): 2, (0, 1): 2, (1, 0): 2}

    def test_none_from_an_empty_fridge(self) -> None:
        assert home_slots(self.ASKED, [[1] * 3] * 2, [], 2, "Czech") == {}


# ── What each dish gets ─────────────────────────────────────────────────────

class TestDealHome:
    def test_a_dish_gets_a_portion_of_what_it_is_built_on(self) -> None:
        week = [_day(brambory_s_vejci=["brambory", "vejce"], chléb_se_sýrem=["chléb", "eidam"])]
        dealt, rest = deal_home(SMALL, week, {(0, 0): 2, (0, 1): 2}, "Czech")
        first, second = _grams(dealt[0, 0]), _grams(dealt[0, 1])
        assert first.keys() == {"brambory", "vejce"} and second.keys() == {"chléb", "eidam"}
        assert 400 <= first["brambory"] <= 700
        assert sum(_grams(rest).values()) == sum(_grams(SMALL).values()) - sum(first.values()) - sum(second.values())
        assert week[0].dishes == ["brambory s vejci", "chléb se sýrem"]

    def test_dishes_that_need_the_same_food_share_it(self) -> None:
        week = [_day(rýže_s_vejci=["rýže", "vejce"], rýže_se_sýrem=["rýže", "eidam"])]
        dealt, _ = deal_home(_stock(rýže=200, vejce=330, eidam=300), week, {(0, 0): 2, (0, 1): 2}, "Czech")
        assert [_grams(dealt[0, i])["rýže"] for i in range(2)] == [100, 100]

    def test_a_title_whose_food_has_run_out_is_dropped(self) -> None:
        week = [_day(vejce_s_chlebem=["vejce", "chléb"]), _day(omeleta_z_vajec=["vejce", "rýže"])]
        stock = _stock(vejce=80, chléb=300, rýže=600, brambory=1000, eidam=300)
        dealt, _ = deal_home(stock, week, {(0, 0): 2, (1, 0): 2}, "Czech")
        assert week[1].dishes == [None] and "rýže" in _grams(dealt[1, 0])
        eaten = Counter[str]()
        for rows in dealt.values():
            eaten.update(_grams(rows))
        assert all(grams <= _grams(stock)[name] for name, grams in eaten.items())

    @pytest.mark.parametrize(("title", "food"), [
        ("Omeleta s chlebem", "vejce"), ("Zapečené brambory", "eidam"), ("Večerní talíř", "kuřecí prsa"),
    ])
    def test_a_title_that_does_not_name_its_main_food_needs_it_too(self, title: str, food: str) -> None:
        week = [OutlineDay(dishes=[title], uses={0: {food}})]
        stock = [StockItemDTO(name=food, quantity_grams=20), *_stock(brambory=1000, bílé_fazole=600)]
        dealt, _ = deal_home(stock, week, {(0, 0): 2}, "Czech")
        assert week[0].dishes == [None] and food not in _grams(dealt[0, 0])

    def test_a_name_with_odd_spaces_is_the_same_food(self) -> None:
        week = [OutlineDay(dishes=["Rýže s vejci"], uses={0: {"rýže", "vejce", "sójová omáčka"}})]
        stock = [StockItemDTO(name="sójová \u00a0omáčka", quantity_grams=150), *_stock(rýže=500, vejce=330)]
        dealt, _ = deal_home(stock, week, {(0, 0): 2}, "Czech")
        assert _grams(dealt[0, 0]).keys() == {"rýže", "vejce"}

    def test_a_dish_without_a_title_gets_foods_to_choose_from(self) -> None:
        dealt, _ = deal_home(SMALL, [OutlineDay(dishes=[None])], {(0, 0): 2}, "Czech")
        offered = _grams(dealt[0, 0])
        assert 2 <= len(offered) <= 5
        assert "máslo" not in offered  # goes with any dish, is in nobody's part

    @pytest.mark.parametrize("mark", [{"need_to_use": True}, {"opened_on": date.today()}])
    def test_what_has_to_go_is_among_them(self, mark: dict[str, object]) -> None:
        foods = dict.fromkeys(("vejce", "tofu", "kuřecí_prsa", "eidam", "losos", "krůtí_prsa", "tuňák"), 300.0)
        for name in foods:
            stock = [row.model_copy(update=mark if row.name == name.replace("_", " ") else {}) for row in _stock(**foods)]
            dealt, _ = deal_home(stock, [OutlineDay(dishes=[None])], {(0, 0): 2}, "Czech")
            assert name.replace("_", " ") in _grams(dealt[0, 0])

    def test_a_slot_the_food_is_not_enough_for_is_left_to_the_shopping(self) -> None:
        stock = _stock(rýže=150, vejce=220)
        dealt, rest = deal_home(stock, [OutlineDay(dishes=[None, None])], {(0, 0): 2, (0, 1): 2}, "Czech")
        assert dealt.keys() == {(0, 0)}
        assert sum(_grams(rest).values()) < 60

    def test_a_lunch_is_not_made_of_sides_alone(self) -> None:
        stock = _stock(rýže=1000, kuskus=1000, bulgur=1000, brambory=2000, vejce=220)
        week = [OutlineDay(dishes=[None, None, None])]
        slots = {(0, i): 2 for i in range(3)}
        dealt, _ = deal_home(stock, week, slots, "Czech", mains=[(0, 1), (0, 2)])
        # Nor is a breakfast: the eggs are enough for one dish, the lunch.
        assert dealt.keys() == {(0, 1)}
        assert "vejce" in _grams(dealt[0, 1]) and len(dealt[0, 1]) == 2

    def test_a_titled_lunch_of_sides_is_shopped_and_a_breakfast_is_not(self) -> None:
        stock = _stock(rýže=1000, chléb=1000, mléko=1000)
        week = [OutlineDay(dishes=["Chléb s mlékem", "Rýže s chlebem"], uses={0: {"chléb", "mléko"}, 1: {"rýže", "chléb"}})]
        dealt, _ = deal_home(stock, week, {(0, 0): 2, (0, 1): 2}, "Czech", mains=[(0, 1)])
        assert dealt.keys() == {(0, 0)}

    def test_milk_is_dealt_and_makes_no_meal(self) -> None:
        stock = _stock(ovesné_vločky=500, mléko=1000)
        week = [OutlineDay(dishes=["Ovesné vločky s mlékem", "Mléčná kaše"], uses={0: {"ovesné vločky", "mléko"}, 1: {"mléko"}})]
        dealt, _ = deal_home(stock, week, {(0, 0): 2, (0, 1): 2}, "Czech")
        assert dealt.keys() == {(0, 0)}
        assert _grams(dealt[0, 0])["mléko"] == 500

    def test_food_is_not_dealt_to_a_day_after_its_date(self) -> None:
        stock = [
            StockItemDTO(name="kuřecí prsa", quantity_grams=600, expiration_date=date.today()),
            *_stock(rýže=500, vejce=330, brambory=1000),
        ]
        dealt, _ = deal_home(stock, [OutlineDay(dishes=[None]) for _ in range(3)], {(2, 0): 2}, "Czech")
        assert "kuřecí prsa" not in _grams(dealt[2, 0])

    def test_counted_food_is_dealt_in_whole_pieces(self) -> None:
        eggs = StockItemDTO(name="vejce", quantity_grams=330, unit="ks", piece_grams=55)
        dealt, _ = deal_home([eggs, *_stock(chléb=300)], [_day(vejce_s_chlebem=["vejce", "chléb"])], {(0, 0): 1}, "Czech")
        assert _grams(dealt[0, 0])["vejce"] % 55 == 0

    def test_the_parts_of_two_dishes_are_one_line(self) -> None:
        assert _grams(in_one([*_stock(rýže=100, vejce=110), *_stock(rýže=140)])) == {"rýže": 240, "vejce": 110}


@pytest.mark.parametrize(("food", "title", "said"), [
    ("rýže", "Mleté maso s rýží", True),
    ("mrkev", "Dušená mrkev", True), ("mrkev", "Rýže s mrkví", True),
    ("bílé fazole v nálevu", "Polévka s fazolemi", True),
    ("mleté maso (směs hovězího a vepřového)", "Kuskus s mletým masem", True),
    ("mleté maso", "Fazole s mletou paprikou", False),
    ("rice", "Beans with rice", True), ("canned white beans", "Bean soup", True),
    # The last word alone is another food.
    ("tomato paste", "Pasta with cheese", False), ("coconut milk", "Porridge with milk", False),
    ("máslo", "Mleté maso", False), ("hrách", "Hrachová kaše", True),
    # Another word for the food, or a word that only looks like it.
    ("vejce", "Omeleta z vajec", False), ("chicken breast", "Chickpea curry", False),
])
def test_a_title_names_a_food_in_any_form(food: str, title: str, said: bool) -> None:
    assert (said_at(food, title) is not None) is said


@pytest.mark.parametrize(("food", "title", "said"), [
    ("vejce", "Omeleta z vajec", True), ("kuřecí prsa", "Kuře na paprice", True), ("párky", "Párek v rohlíku", True),
    ("kuřecí maso", "Kuře s rýží", True), ("hovězí maso", "Hovězí guláš s bramborem", True),
    ("těstoviny", "Špagety s rajčaty", True), ("chicken breast", "Chicken with rice", True),
    ("chicken breast", "Chickpea curry", False), ("chickpeas", "Chicken with rice", False),
    ("těstoviny", "Kuřecí nudličky s rýží", False), ("kuřecí nudličky", "Špagety s rajčaty", False),
    ("mleté maso (směs hovězího a vepřového)", "Hovězí guláš", False), ("kuřecí prsa", "Kuskus se zeleninou", False),
])
def test_a_food_the_outline_lists_is_found_by_another_word_too(food: str, title: str, said: bool) -> None:
    assert (said_at(food, title, listed=True) is not None) is said


@pytest.mark.parametrize(("food", "ok"), [
    ("mléko", False), ("eidam", False), ("máslo", False), ("losos", False), ("sýr", False), ("rýže", True),
])
def test_food_the_household_must_not_eat_is_not_dealt(food: str, ok: bool) -> None:
    # A dash somebody typed for "nothing" is no food, so it leaves out none.
    req = MealPlanRequest(language="Czech", allergens=[Allergen.MILK], avoid_ingredients=["losos", "sýr", "-", "."])
    assert may_be_eaten(food, req) is ok


def test_a_day_that_has_its_food_leaves_the_rest_to_the_others() -> None:
    week = [OutlineDay(dishes=["A"], foods={"rice"}), OutlineDay(dishes=["B"], foods={"rice"})]
    parts = split_fridge(_stock(rice=400, honey=100), week, [2, 2], supplied=[0])
    assert [_grams(part) for part in parts] == [{}, {"rice": 400, "honey": 100}]


def _made_of(**grams: float) -> PlannedMeal:
    return PlannedMeal(name="x", meal_type=MealType.LUNCH, steps=[], ingredients=[
        IngredientAmount(name=name.replace("_", " "), quantity_grams=g) for name, g in grams.items()
    ])


class TestMissing:
    def test_only_what_is_neither_there_nor_a_seasoning(self) -> None:
        # With "spices on the shopping list" on, no line says that it is a spice.
        meal = _made_of(
            Rýže=100, sůl=5, mletý_černý_pepř=1, teplá_voda=500, kmín=2, majoránka=1, bobkový_list=1, sea_salt=5,
            máslo=20, parmezán=30, bell_pepper=50, salt_cod=100, vodka=10,
        )
        meal.ingredients.append(IngredientAmount(name="ocet", quantity_grams=1, is_spice=True))
        home = HomeDay([_stock(rýže=100)], ["máslo"])
        assert home.missing(SingleDayResponse(meals=[meal])) == [["parmezán", "bell pepper", "salt cod", "vodka"]]

    def test_more_of_a_food_than_the_meal_was_given(self) -> None:
        home = HomeDay([_stock(brambory=500), _stock(brambory=500), None], [], [1, 2, 1])
        day = SingleDayResponse(meals=[_made_of(brambory=700), _made_of(brambory=1000), _made_of(kuře=600)])
        assert home.missing(day) == [["brambory"], [], []]
        day.meals[0] = _made_of(brambory=520)  # the rounding of pieces and scales
        assert home.missing(day) == [[], [], []]

    def test_meals_that_share_the_fridge_eat_it_once(self) -> None:
        home = HomeDay([_stock(vejce=220)] * 2, [], shared=True)
        assert home.missing(SingleDayResponse(meals=[_made_of(vejce=165), _made_of(vejce=165)])) == [[], ["vejce"]]


    def test_a_paprika_of_300_grams_is_the_vegetable(self) -> None:
        meal = PlannedMeal(name="x", meal_type=MealType.LUNCH, steps=[], ingredients=[
            IngredientAmount(name="paprika", quantity_grams=300), IngredientAmount(name="paprika mletá", quantity_grams=3),
            IngredientAmount(name="zelená paprika", quantity_grams=20, name_en="pepper"),
            IngredientAmount(name="paprika", quantity_grams=20, name_en="bell pepper"),
        ])
        assert HomeDay([[]], []).missing(SingleDayResponse(meals=[meal])) == [["paprika", "zelená paprika"]]


class TestSettled:
    def _settle(self, *meals: PlannedMeal, kept: list[tuple[int, int]] | None = None, **fridge: float) -> list[bool]:
        for meal in meals:
            meal.from_home = True
        settle_from_home([SingleDayResponse(meals=list(meals))], _stock(**fridge), ["olej"], kept or [])
        return [meal.from_home for meal in meals]

    def test_the_butter_is_spread_once(self) -> None:
        meals = [_made_of(rýže=100, máslo=40, olej=20), _made_of(rýže=100, máslo=40), _made_of(rýže=100, máslo=20)]
        assert self._settle(*meals, rýže=300, máslo=60) == [True, False, True]

    def test_a_few_grams_too_many_are_not_bought(self) -> None:
        meal = _made_of(kuřecí_prsa=430, olej=20)
        assert self._settle(meal, kuřecí_prsa=400, olej=5) == [True]
        assert [i.quantity_grams for i in meal.ingredients] == [400, 20]

    def test_a_meal_that_took_more_than_its_share_is_from_home_when_there_is_enough(self) -> None:
        dealt, more, bought, never_asked = (_made_of(rýže=grams) for grams in (140, 200, 200, 10))
        dealt.from_home = dealt.home_asked = more.home_asked = bought.home_asked = True
        # The dealt one comes first, though it is cooked last.
        settle_from_home([SingleDayResponse(meals=[more, bought, never_asked, dealt])], _stock(rýže=350), [])
        assert [meal.from_home for meal in (more, bought, never_asked, dealt)] == [True, False, False, True]

    def test_a_kept_meal_that_needed_shopping_still_does(self) -> None:
        kept = _made_of(rýže=100)
        kept.home_asked = True
        settle_from_home([SingleDayResponse(meals=[kept])], _stock(rýže=350), [], kept=[(0, 0)])
        assert not kept.from_home

    def test_a_meal_nobody_rewrote_stays_as_it_is(self) -> None:
        kept, new = _made_of(vejce=230), _made_of(vejce=110)
        assert self._settle(kept, new, kept=[(0, 0)], vejce=220) == [True, False]
        assert kept.ingredients[0].quantity_grams == 230


async def test_a_second_answer_with_fewer_meals_is_not_taken() -> None:
    async def again(note: str) -> SingleDayResponse:
        assert "Write all 2 meal(s) again" in note
        return SingleDayResponse(meals=[_made_of(rýže=100)])

    first = SingleDayResponse(meals=[_made_of(rýže=100), _made_of(rýže=100, parmezán=30)])
    day = await _kept_to_home(HomeDay([_stock(rýže=100)] * 2, []), first, again)
    assert [meal.from_home for meal in day.meals] == [True, False]


def test_only_the_stored_recipe_says_that_it_is_from_home() -> None:
    sent = _made_of(rýže=100).model_copy(update={"from_home": True})
    _stamp_from_generation(sent, None)
    assert not sent.from_home


def test_dried_pulses_dealt_to_a_meal_from_home_come_with_their_warning() -> None:
    req = MealPlanRequest(language="Czech", meals_per_day=1, people_count=2)
    for food, warned in (("suchá_čočka", True), ("rýže", False)):
        prompt = render_day_prompt(req, slot_layout=None, slot_portions=None, home=HomeDay([_stock(**{food: 300})], []))
        assert ("DRIED in the fridge, hard and raw" in prompt) is warned


def test_a_day_is_not_told_to_leave_its_own_food_alone() -> None:
    week = [OutlineDay(dishes=["A"]), OutlineDay(dishes=["B"])]
    home = [HomeDay([_stock(rýže=100)], []), HomeDay([_stock(vejce=100)], [])]
    briefs = briefs_at_once(
        MealPlanRequest(meals_per_day=1), week, batches=[1, 1], home=home, all_stock=_stock(rýže=100, vejce=100, sýr=10),
    )
    assert [brief.kept for brief in briefs] == [["vejce", "sýr"], ["rýže", "sýr"]]


class TestDraftFromHome:
    REQ = MealPlanRequest(
        language="Czech", people_count=2, ingredients_to_use=["vejce", "losos", "mléko"], allergens=[Allergen.MILK],
    )

    async def _draft(self, monkeypatch: pytest.MonkeyPatch, *outlines: list[OutlineDay] | None) -> tuple[
        week_outline.HomePlan, list[list[str]],
    ]:
        left, asked = list(outlines), []

        async def draft_week(req: MealPlanRequest, *_: object, **__: object) -> list[OutlineDay] | None:
            asked.append(req.ingredients_to_use)
            return left.pop(0)

        monkeypatch.setattr(week_outline, "draft_week", draft_week)
        layouts: list[list[str] | None] = [["breakfast", "dinner"]]
        stock = _stock(vejce=20, rýže=600, brambory=1000, eidam=300)
        return await draft_from_home(self.REQ, stock, layouts, {}, {(0, 0): 2}, ask=True, until=date.today()), asked

    async def test_a_wanted_food_whose_dish_was_dropped_is_still_wanted(self, monkeypatch: pytest.MonkeyPatch) -> None:
        plan, asked = await self._draft(
            monkeypatch, [_day(vaječná_omeleta=["vejce"], _=[])], [_day(_=[], losos=["losos"])],
        )
        assert plan.week[0].dishes == [None, "losos"]
        assert asked == [["vejce"], ["vejce", "losos", "mléko"]]
        # The other meals hear only of what has to be eaten or is wanted.
        assert [s.name for s in plan.rest] == ["vejce"]

    async def test_without_the_second_outline_the_wanted_foods_name_the_dishes(
        self, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        plan, _ = await self._draft(monkeypatch, [_day(sýr_s_rýží=["eidam", "rýže"], _=[])], None)
        assert plan.week[0].dishes == ["sýr s rýží", "vejce, losos"]
        assert {"vejce", "losos"} <= plan.week[0].foods


# ── A whole plan ────────────────────────────────────────────────────────────

LAYOUT = ["breakfast", "lunch", "dinner"]
BODY: dict[str, object] = {"people_count": 2, "day_layouts": [LAYOUT] * 2, "stock_only": True, "language": "Czech"}
HOME = [("Chléb se sýrem", ["chléb", "eidam"]), ("Brambory s vejci", ["brambory", "vejce"]), ("", [])]


class FakeModel:
    """Cooks a meal from home of the foods on its line, any other of ``bought``.
    ``extra`` are the foods it adds to the meals from home, call by call."""

    def __init__(self, *extra: str) -> None:
        self.extra = list(extra)
        self.bought = "kuřecí prsa"
        self.outlines: list[str] = []
        self.days: list[str] = []

    async def __call__(
        self, system_prompt: str, user_prompt: str, response_model: type[BaseModel],
        mock_context: object = None, mock: bool = False,
    ) -> BaseModel:
        if response_model is not LlmDayResponse:
            self.outlines.append(user_prompt)
            asked = re.findall(r"^(\d+)\. day (\d), (\w+)", user_prompt, re.MULTILINE)
            dishes = HOME if "Nothing is bought" in user_prompt else [(f"Kuře {d}{kind}", []) for _, d, kind in asked]
            return response_model.model_validate({"meals": [
                {"slot": int(n), "taste": "savory", "main_en": "food", "protein_en": "", "dish": dish, "uses": uses}
                for (n, _, _), (dish, uses) in zip(asked, dishes, strict=False) if dish
            ]})
        self.days.append(user_prompt)
        slots = re.findall(r"^    \d\. (\w+)(.*(?:\n +FROM HOME.*)?)", user_prompt, re.MULTILINE)
        meals = []
        extra = self.extra.pop(0) if self.extra else ""
        for kind, line in slots:
            home = re.search(r'type="home_foods">(.*?)</user_content>', line)
            foods = re.findall(r"(?:^|, )([^,]+?) (\d+) g", home.group(1)) if home else [(self.bought, "300")]
            meals.append(self._meal(kind, [*foods, *([(extra, "50")] if extra and home else [])]))
        if not slots:  # one meal again, or Cook now
            stock = re.findall(r"^ +— ([^:\n]{1,40}): (\d+)[\d.]* g", user_prompt, re.MULTILINE)
            kind = user_prompt.split("meal slots: ")[1].split("\n")[0]
            meals.append(self._meal(kind, [*(stock[:2] or [(self.bought, "300")]), *([(extra, "50")] if extra else [])]))
        return LlmDayResponse(meals=meals)

    @staticmethod
    def _meal(kind: str, foods: list[tuple[str, str]]) -> GeneratedMeal:
        return GeneratedMeal(
            name=f"{kind} z: {', '.join(name for name, _ in foods)}"[:100], meal_type=MealType(kind), steps=["Uvařte."],
            ingredients=[
                IngredientAmount(name=name, quantity_grams=float(grams), name_en=name) for name, grams in foods
            ],
        )

    def install(self, monkeypatch: pytest.MonkeyPatch) -> FakeModel:
        monkeypatch.setattr(llm_client, "chat_json", self)
        monkeypatch.setattr(settings, "llm_mock", False)
        monkeypatch.setattr(settings, "leftovers_enabled", False)  # each meal is its own dish
        return self


@pytest.fixture
async def fridge(client: AsyncClient, test_user: User) -> None:
    test_user.language = "Czech"
    resp = await client.put("/api/fridge", json=[{"name": s.name, "quantity_grams": s.quantity_grams} for s in SMALL])
    assert resp.status_code == 200


@pytest.mark.usefixtures("fridge")
class TestPlan:
    async def test_the_first_meals_are_from_home_and_the_rest_is_bought(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        model = FakeModel().install(monkeypatch)
        resp = await client.post("/api/plan?days=2", json=BODY)
        assert resp.status_code == 200, resp.text
        meals = [meal for day in resp.json()["days"] for meal in day["meals"]]
        assert [meal["from_home"] for meal in meals] == [True] * 3 + [False] * 3
        assert len(model.outlines) == 2 and len(model.days) == 2
        # The second outline neither plans the first three again nor sees their food.
        assert "day 1" not in "\n".join(re.findall(r"^\d+\. .*", model.outlines[1], re.MULTILINE))
        assert "eidam" not in model.outlines[1].split('type="stock"')[1].split("</user_content>")[0]
        assert "FROM HOME" in model.days[0] and "FROM HOME" not in model.days[1]
        assert '<user_content type="beside_home">máslo</user_content>' in model.days[0]
        # No meal from home takes more than there is, so only the others are bought.
        assert [item["name"] for item in resp.json()["shopping_list"]] == ["kuřecí prsa"]

    async def test_a_slow_dish_of_food_at_home_stays_on_a_quick_day(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """Dropped, its food would go to nobody and another dish would have to be bought."""
        model = FakeModel().install(monkeypatch)
        monkeypatch.setitem(globals(), "HOME", [HOME[0], ("Bramborový guláš", HOME[1][1]), HOME[2]])
        every_day = [1, 2, 3, 4, 5, 6, 7]
        await client.patch("/api/users", json={"tastes": {"quick": {"lunches": every_day, "dinners": every_day}}})
        resp = await client.post(f"/api/plan?days=1&start_date={date.today()}", json=BODY | {"day_layouts": [LAYOUT]})
        assert resp.status_code == 200, resp.text
        assert "Bramborový guláš" in model.days[0]
        assert "ready in 30 minutes" in model.outlines[0]

    async def test_food_that_is_not_there_is_asked_about_once(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        model = FakeModel("parmezán").install(monkeypatch)
        resp = await client.post("/api/plan?days=1", json=BODY | {"day_layouts": [LAYOUT]})
        assert resp.status_code == 200, resp.text
        assert len(model.days) == 2
        assert '<user_content type="not_at_home">parmezán</user_content>' in model.days[1]
        assert resp.json()["shopping_list"] == []
        assert all(meal["from_home"] for meal in resp.json()["days"][0]["meals"])

    async def test_and_is_bought_when_the_model_insists(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        model = FakeModel("parmezán", "parmezán", "parmezán").install(monkeypatch)
        resp = await client.post("/api/plan?days=1", json=BODY | {"day_layouts": [LAYOUT]})
        assert resp.status_code == 200, resp.text
        assert len(model.days) == 2
        assert [item["name"] for item in resp.json()["shopping_list"]] == ["parmezán"]
        assert not any(meal["from_home"] for meal in resp.json()["days"][0]["meals"])

    async def test_without_an_outline_the_meals_choose_from_what_they_are_dealt(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        model = FakeModel().install(monkeypatch)
        monkeypatch.setattr(settings, "week_outline_enabled", False)
        resp = await client.post("/api/plan?days=2", json=BODY)
        assert resp.status_code == 200, resp.text
        assert model.outlines == []
        assert "foods to choose from" in "".join(model.days)
        assert resp.json()["days"][0]["meals"][0]["from_home"]

    async def test_only_the_meals_somebody_chose_are_from_home(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        model = FakeModel().install(monkeypatch)
        # A slot and a day the plan does not have are ignored.
        resp = await client.post("/api/plan?days=2", json=BODY | {"home_meals": [[2, 7], [0], [0]]})
        assert resp.status_code == 200, resp.text
        meals = [meal for day in resp.json()["days"] for meal in day["meals"]]
        assert [meal["from_home"] for meal in meals] == [False, False, True, True, False, False]
        assert [meal["home_asked"] for meal in meals] == [False, False, True, True, False, False]
        # The outline of the meals from home was asked about those two only.
        assert len(re.findall(r"^\d+\. day", model.outlines[0], re.MULTILINE)) == 2

    async def test_a_chosen_meal_the_food_is_not_enough_for_says_so(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        await client.put("/api/fridge", json=[])
        FakeModel().install(monkeypatch)
        plan = (await client.post("/api/plan?days=2", json=BODY | {"home_meals": [[0], []]})).json()
        first, second = plan["days"][0]["meals"][:2]
        assert (first["from_home"], first["home_asked"]) == (False, True)
        assert (second["from_home"], second["home_asked"]) == (False, False)

        # Food came: another meal in its place is made from it, one in place of the others is not.
        await client.put("/api/fridge", json=[{"name": s.name, "quantity_grams": s.quantity_grams} for s in SMALL])
        resp = await client.post(
            f"/api/plan/{plan['plan_id']}/regenerate",
            json={"frozen_meals": [{"day_index": d, "meal_index": i} for d in (0, 1) for i in range(3) if d or i > 1]},
        )
        assert resp.status_code == 200, resp.text
        first, second = resp.json()["days"][0]["meals"][:2]
        assert (first["from_home"], first["home_asked"]) == (True, True)
        assert (second["from_home"], second["home_asked"]) == (False, False)

    @pytest.mark.parametrize("home_meals", [[[-1]], [[8]], [[0]] * 8, [[0] * 9], "all"])
    async def test_a_choice_that_is_no_list_of_slots_is_refused(self, client: AsyncClient, home_meals: object) -> None:
        assert (await client.post("/api/plan?days=2", json=BODY | {"home_meals": home_meals})).status_code == 422

    async def test_an_empty_fridge_makes_an_ordinary_plan(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        await client.put("/api/fridge", json=[])
        model = FakeModel().install(monkeypatch)
        resp = await client.post("/api/plan?days=2", json=BODY)
        assert resp.status_code == 200, resp.text
        assert "FROM HOME" not in "".join(model.days)
        assert [item["name"] for item in resp.json()["shopping_list"]] == ["kuřecí prsa"]

    async def test_another_meal_in_place_of_one_from_home_is_from_home_too(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        model = FakeModel().install(monkeypatch)
        plan = (await client.post("/api/plan?days=1", json=BODY | {"day_layouts": [LAYOUT]})).json()
        model.days.clear()
        resp = await client.post(
            f"/api/plan/{plan['plan_id']}/regenerate",
            json={"frozen_meals": [{"day_index": 0, "meal_index": i} for i in (0, 1)]},
        )
        assert resp.status_code == 200, resp.text
        [prompt] = model.days
        assert "STOCK-ONLY MODE" in prompt
        # The kept meals have their food: none of the cheese is left for this one.
        assert "eidam:" not in prompt and "máslo" in prompt
        assert resp.json()["days"][0]["meals"][2]["from_home"]
        assert resp.json()["shopping_list"] == []

    async def test_a_meal_somebody_adds_food_to_is_no_longer_from_home(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        FakeModel().install(monkeypatch)
        plan = (await client.post("/api/plan?days=1", json=BODY | {"day_layouts": [LAYOUT]})).json()
        meal = plan["days"][0]["meals"][0]
        url = f"/api/plan/{plan['plan_id']}/days/0/meals/0"
        sent = {"name": "Topinky", "ingredients": meal["ingredients"], "steps": meal["steps"]}
        resp = await client.patch(url, json=sent)
        assert resp.status_code == 200, resp.text
        assert resp.json()["from_home"]
        sent["ingredients"] = [*meal["ingredients"], {"name": "šunka", "quantity_grams": 50}]
        assert not (await client.patch(url, json=sent)).json()["from_home"]

    async def test_nor_is_one_that_somebody_makes_bigger(self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
        FakeModel().install(monkeypatch)
        plan = (await client.post("/api/plan?days=1", json=BODY | {"day_layouts": [LAYOUT]})).json()
        meal = plan["days"][0]["meals"][0]
        first, *others = meal["ingredients"]
        resp = await client.patch(f"/api/plan/{plan['plan_id']}/days/0/meals/0", json={
            "name": meal["name"], "steps": meal["steps"],
            "ingredients": [first | {"quantity_grams": first["quantity_grams"] * 2}, *others],
        })
        assert resp.status_code == 200, resp.text
        assert not resp.json()["from_home"]

    async def test_a_vegetarian_gets_no_ham_from_the_fridge(
        self, client: AsyncClient, test_user: User, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        await client.put("/api/fridge", json=[
            {"name": s.name, "quantity_grams": s.quantity_grams} for s in [*SMALL, *_stock(šunka=900, slanina=300)]
        ])
        model = FakeModel().install(monkeypatch)
        model.bought = "tofu"
        monkeypatch.setattr(settings, "week_outline_enabled", False)
        resp = await client.post("/api/plan?days=2", json=BODY | {"diet_types": ["vegetarian"]})
        assert resp.status_code == 200, resp.text
        lines = re.findall(r'type="(?:home_foods|beside_home)">(.*?)</user_content>', "".join(model.days))
        assert lines and not any("šunka" in line or "slanina" in line for line in lines)

    async def test_its_dried_spices_are_not_bought(self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
        FakeModel("kmín").install(monkeypatch)
        resp = await client.post("/api/plan?days=1", json=BODY | {"day_layouts": [LAYOUT], "include_spices": True})
        assert resp.status_code == 200, resp.text
        assert all(meal["from_home"] for meal in resp.json()["days"][0]["meals"])
        assert resp.json()["shopping_list"] == []

    async def test_a_plan_cooked_again_says_nothing_of_the_fridge(
        self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        FakeModel().install(monkeypatch)
        plan = (await client.post("/api/plan?days=1", json=BODY | {"day_layouts": [LAYOUT]})).json()
        await client.post(f"/api/plan/{plan['plan_id']}/confirm")
        resp = await client.post(f"/api/plan/{plan['plan_id']}/repeat", json={})
        assert resp.status_code == 200, resp.text
        assert not any(meal["from_home"] or meal["home_asked"] for meal in resp.json()["days"][0]["meals"])

    async def test_cook_now_asks_once_more_too(self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
        model = FakeModel("parmezán").install(monkeypatch)
        resp = await client.post(
            "/api/recipe/generate", json={"meal_type": "dinner", "people_count": 2, "stock_only": True, "language": "Czech"},
        )
        assert resp.status_code == 200, resp.text
        assert len(model.days) == 2 and "not_at_home" in model.days[1]
        assert "parmezán" not in [i["name"] for i in resp.json()["recipe"]["ingredients"]]
