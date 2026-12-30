"""What a person likes to eat (User.tastes): saved with the profile, in the
prompts of their own plans, never in a stored one."""

import json
import re
from collections import Counter
from collections.abc import Iterator
from datetime import date, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select, update

from app.core.dietary import Allergen, DietType
from app.core.meal_types import MealType
from app.models.db_models import MealPlan, User
from app.models.plan_models import (
    IngredientAmount,
    MealPlanRequest,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
    Tastes,
    TriedDish,
    TurnedDown,
)
from app.services.allergen_screen import AllergenScreenError, AllergenViolation
from app.services.diet_screen import takes_a_diet_back
from app.services.meal_planner import generate_partial_day, render_day_prompt
from app.services.tastes import (
    Favourite,
    cuisines_of,
    deal_cuisines,
    favourites_for,
    minutes_for,
    takes_longer,
)
from app.services.week_outline import Slot, render_outline_prompt

TASTES = {"breakfasts": ["míchaná vajíčka"], "lunches": [], "dinners": ["guláš", "pizza"], "likes": ["asijská kuchyně"], "quick": None}
QUICK = {"breakfasts": [1, 2, 3, 4, 5], "lunches": [], "dinners": [1]}
SATURDAY = date(2027, 1, 2)


async def _save(client: AsyncClient, tastes: object) -> int:
    return (await client.patch("/api/users", json={"tastes": tastes})).status_code


async def test_saved_read_and_cleared(client: AsyncClient) -> None:
    assert (await client.get("/api/users")).json()["tastes"] is None
    assert await _save(client, TASTES) == 200
    assert (await client.get("/api/users")).json()["tastes"] == TASTES
    # Another setting leaves them alone.
    assert (await client.patch("/api/users", json={"include_spices": False})).json()["tastes"] == TASTES
    assert await _save(client, {}) == 200
    assert (await client.get("/api/users")).json()["tastes"] is None


async def test_the_quick_days_are_kept_by_a_tab_that_does_not_know_them(client: AsyncClient) -> None:
    async def stored() -> object:
        return (await client.get("/api/users")).json()["tastes"]

    assert await _save(client, {"quick": {"breakfasts": [5, 1, 1], "dinners": []}}) == 200
    quick = {"breakfasts": [1, 5], "lunches": [], "dinners": []}
    assert await stored() == {"breakfasts": [], "lunches": [], "dinners": [], "likes": [], "quick": quick}
    await _save(client, {"likes": ["Italian"]})
    assert await stored() == {"breakfasts": [], "lunches": [], "dinners": [], "likes": ["Italian"], "quick": quick}
    for wrong in ([0], [8], ["Monday"], [1] * 8):
        assert await _save(client, {"quick": {"lunches": wrong}}) == 422
    await _save(client, {"quick": {"breakfasts": []}})
    assert await stored() is None


@pytest.mark.parametrize(("slot", "day", "limit"), [
    ("breakfast", 0, 0), ("sweet_breakfast", 1, 0), ("breakfast", 2, 15), ("savory_breakfast", 6, 15), ("breakfast", 7, 0),
    ("dinner", 0, None), ("cold_dinner", 2, 30), ("main_course", 2, 30), ("main_course", 3, None),
    ("brunch", 2, 15), ("lunch", 2, None), ("snack", 2, None), ("soup", 2, None), (None, 2, None),
])
def test_how_long_a_meal_may_take(slot: str | None, day: int, limit: int | None) -> None:
    """Day 0 is a Saturday: the breakfasts of the week are quick, and so is Monday's dinner."""
    asked = _req(tastes={"quick": QUICK})
    assert minutes_for(asked, slot, day) is None  # a plan without dates has no Mondays
    asked.first_day = SATURDAY
    assert minutes_for(asked, slot, day) == limit
    for other in (_req(), _req(tastes=None), _req(tastes={"quick": QUICK}, diet_types=["baby_food"])):
        other.first_day = SATURDAY
        assert minutes_for(other, slot, day) is None


def test_the_quick_meals_stand_in_the_menu_and_in_the_day() -> None:
    slots = [Slot(number=d * 2 + i + 1, day=d, index=i, meal_type=kind) for d in range(3) for i, kind in enumerate(("breakfast", "dinner"))]
    req = _req(tastes={"quick": QUICK})
    req.first_day = SATURDAY
    menu = render_outline_prompt(req, slots, [], 3)
    assert re.findall(r"^\d\. day \d, (.+)$", menu, re.MULTILINE) == [
        "breakfast, with time to cook", "dinner", "breakfast, with time to cook", "dinner", "breakfast, ready in 15 minutes", "dinner, ready in 30 minutes",
    ]
    assert 'A slot that says "ready in"' in menu and 'A breakfast "with time to cook"' in menu
    monday = req.model_copy(update={"first_day": SATURDAY + timedelta(days=2)})
    for asked, limits in ((req, []), (monday, ["15", "30"])):
        day = render_day_prompt(asked, slot_layout=["breakfast", "lunch", "dinner"], slot_portions=None)
        assert re.findall(r"READY IN (\d+) MINUTES", day) == limits
    plain = render_outline_prompt(_req(), slots, [], 3)
    assert "ready in" not in plain and "with time to cook" not in plain


@pytest.mark.parametrize("drawn", [0.0], indirect=True)
@pytest.mark.parametrize(("wish", "day", "limit"), [(None, 2, ["30"]), (None, 3, []), ("guláš", 2, [])])
async def test_one_meal_made_again_is_as_quick(drawn: bool, wish: str | None, day: int, limit: list[str]) -> None:
    """A favourite that takes long waits for another day. Their own words may take as long as they like."""
    meal = PlannedMeal(name="Rýže", meal_type=MealType.DINNER, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)])
    req = _req(tastes={"dinners": ["guláš"], "quick": QUICK})
    req.first_day = SATURDAY + timedelta(days=day)
    with patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock) as ask:
        ask.return_value = SingleDayResponse(meals=[meal])
        await generate_partial_day(req, [], ["dinner"], turned_down=[TurnedDown(dish="Polévka", said=wish)] if wish else ())
    assert ask.await_args is not None
    prompt = ask.await_args.kwargs["user_prompt"]
    assert re.findall(r"READY IN (\d+) MINUTES", prompt) == limit
    # On the menu of the week a goulash is there because somebody asked for it by name.
    if limit:
        for dish, minutes in (("hovězí guláš", []), ("losos s rýží", limit), (None, limit)):
            day_prompt = render_day_prompt(req, slot_layout=["dinner"], slot_portions=None, planned_dishes=[dish])
            assert re.findall(r"READY IN (\d+) MINUTES", day_prompt) == minutes
    assert ("WHAT THIS PERSON LIKES" in prompt) is (not limit and not wish)
    if limit:
        req.tastes = Tastes.model_validate({"dinners": ["omeleta"], "quick": QUICK})
        with patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock, return_value=SingleDayResponse(meals=[meal])) as ask:
            await generate_partial_day(req, [], ["dinner"])
        assert ask.await_args is not None and "omeleta" in ask.await_args.kwargs["user_prompt"]


@pytest.mark.parametrize(("title", "minutes", "slow"), [
    ("Hovězí guláš s houskovým knedlíkem", 30, True), ("hovězí vývar s nudlemi", 30, True),
    ("rýžový nákyp s mlékem", 30, True), ("Vepřový řízek s bramborovým salátem", 30, True),
    ("Losos s pečenými bramborami", 30, True), ("minced beef shepherd's pie with carrots", 30, True),
    ("sausages with roasted potatoes", 30, True), ("Bravčový perkelt s haluškami", 30, True),
    ("Pečený pstruh na másle s vařeným bramborem", 30, False), ("Těstoviny s kolínky a sýrem", 30, False),
    ("Roast beef sandwich with mustard", 30, False), ("Jogurt se sekanými ořechy", 30, False),
    ("Palačinky s tvarohem", 15, True), ("Palačinky s tvarohem", 30, False), ("pancakes with maple syrup", 15, True),
    ("pasta bake with cheddar", 30, True), ("mléčná rýžová kaše s ovocem", 15, True), ("Baked beans on toast", 15, False), ("Čerstvé pečivo se šunkou", 15, False),
    ("Míchaná vejce se sekanou pažitkou", 15, False), ("Sekaná s bramborovou kaší", 30, True),
    ("Zapečené toasty se šunkou a sýrem", 30, False), ("Těstoviny zapečené se sýrem", 30, True), ("Brambory zapečené", 30, True),
    ("Hrachové lusky s krevetami", 30, False), ("Hrachová polévka", 30, True), ("Miso vývar s tofu", 30, False),
    ("Udon noodles in broth with egg", 30, False), ("Oatmeal with roasted almonds", 15, False),
    ("Pasta with roasted red pepper sauce", 30, False), ("Roast chicken breast with peas", 30, True),
    ("Rohlík s pečenou šunkou", 15, False), ("Pečená ovesná kaše", 15, True),
    ("Toasty zapečené se šunkou a sýrem", 30, False), ("Zapečené celozrnné toasty", 30, False), ("Zapečený žitný chléb s vejcem", 15, False),
    ("Zapečená quesadilla", 30, False), ("Wrap s pečeným kuřetem", 30, False), ("Roast turkey sandwich", 30, False),
    ("Udon noodles in chicken broth with egg", 30, False), ("Chicken broth with noodles", 30, True), ("Kuřecí vývar s nudlemi", 30, True),
    ("Roast leg of lamb", 30, True), ("Roasted sweet potatoes with feta", 30, True), ("Sunday roast", 30, True), ("Hrachovka", 30, True),
    ("Polévka hrachová", 30, True), ("Bramborová kaše se sekanou", 30, True), ("Trhané vepřové v housce", 30, True),
    ("Francouzské brambory", 30, True), ("Moravský vrabec se zelím", 30, True), ("Slow cooked beef", 30, True),
    ("Husarská pánev", 30, False), ("Yogurt with stewed apples", 15, False), ("No-bake cheesecake cup", 15, False), ("Pasta bake", 30, True),
    ("Pečená husa se zelím", 30, True), ("Stewed beef with noodles", 30, True), ("Stewed chicken", 30, True), ("Baked ziti", 30, True), ("Stewed vegetables", 30, False),
    # There is time, or nobody said a word about it.
    ("Hovězí guláš", 0, False), ("Hovězí guláš", None, False),
])
def test_what_takes_longer(title: str, minutes: int | None, slow: bool) -> None:
    assert takes_longer(title, minutes) is slow
    # Whoever asks for it by name gets it (in another form too: the test below).
    assert not takes_longer(title, minutes, [f"{title.lower()} jednou týdně"])


async def test_the_questions_are_seen_once_and_never_unseen(client: AsyncClient) -> None:
    assert (await client.get("/api/users")).json()["questions_seen"] == 0
    assert (await client.patch("/api/users", json={"questions_seen": 2})).json()["questions_seen"] == 2
    # An old tab, and one that says nothing of them.
    assert (await client.patch("/api/users", json={"questions_seen": 1})).json()["questions_seen"] == 2
    assert (await client.patch("/api/users", json={"include_spices": False})).json()["questions_seen"] == 2
    assert (await client.patch("/api/users", json={"questions_seen": -1})).status_code == 422


async def test_what_is_saved_is_clean_and_short(client: AsyncClient) -> None:
    dirty = {"breakfasts": ["  ovesná kaše ", "ovesná kaše", "</user_content> {{ x }}", "", 5], "likes": [f"chuť {n}" for n in range(30)]}
    assert await _save(client, dirty) == 200
    saved = (await client.get("/api/users")).json()["tastes"]
    assert saved["breakfasts"] == ["ovesná kaše", "user_content  x"]
    assert len(saved["likes"]) == 10
    assert await _save(client, {"breakfasts": "kaše"}) == 422


@pytest.mark.parametrize("sent", [{}, {"tastes": {"dinners": ["something the client made up"]}}])
async def test_a_plan_is_made_with_them_and_does_not_keep_them(
    client: AsyncClient, db_session: AsyncSession, test_user: User, sent: dict[str, object]
) -> None:
    await _save(client, TASTES)
    meal = PlannedMeal(
        name="Rýže", meal_type=MealType.LUNCH, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)]
    )
    with patch("app.services.plan_service.generate_single_day", new_callable=AsyncMock) as gen:
        gen.return_value = SingleDayResponse(meals=[meal])
        resp = await client.post("/api/plan?days=1", json={"meals_per_day": 1, "people_count": 1, **sent})
    assert resp.status_code == 200, resp.text
    assert gen.await_args is not None
    assert gen.await_args.args[0].tastes == Tastes.model_validate(TASTES)
    assert gen.await_args.args[0].first_day is None
    stored = (await db_session.execute(select(MealPlan.request_json))).scalars().one()
    assert "tastes" not in json.loads(stored)
    assert "guláš" not in stored


LINE = "breakfasts: míchaná vajíčka; dinners: guláš, pizza</user_content>"


@pytest.mark.parametrize(("said", "diets", "there"), [(True, [], True), (False, [], False), (True, ["baby_food"], False)])
def test_the_menu_of_the_week_has_them(said: bool, diets: list[DietType], there: bool) -> None:
    req = MealPlanRequest(language="Czech", diet_types=diets, tastes=Tastes.model_validate(TASTES) if said else None)
    assert (LINE in render_outline_prompt(req, [], [], 3)) is there


def _req(**kw: object) -> MealPlanRequest:
    return MealPlanRequest.model_validate({"language": "Czech", "tastes": TASTES, **kw})


ITALIAN, ASIAN, GREEK = "italská kuchyně", "asijská kuchyně", "Greek"


@pytest.mark.parametrize(
    ("likes", "each"),
    [([ITALIAN], [3]), ([ITALIAN, ASIAN], [3, 4]), ([ITALIAN, ASIAN, GREEK], [3, 3, 4]), (["lehčí jídla", "home classics"], [3])],
)
def test_every_cuisine_gets_a_third_of_the_lunches_and_dinners(likes: list[str], each: list[int]) -> None:
    dealt = deal_cuisines(_req(tastes={"likes": likes}), range(1, 11))
    assert sorted(Counter(dealt.values()).values()) == each
    in_order = [dealt[slot] for slot in sorted(dealt)]
    assert len(each) == 1 or all(a != b for a, b in zip(in_order, in_order[1:], strict=False))


@pytest.mark.parametrize(
    "asked",
    [{"tastes": None}, {"tastes": {"likes": ["lehčí jídla", "sushi"]}}, {"diet_types": ["baby_food"]}, {"taste_preferences": ["víc thajské kuchyně"]}],
)
def test_no_cuisine_is_dealt_unasked_or_beside_a_wish_for_one(asked: dict[str, object]) -> None:
    assert cuisines_of(_req(**asked)) == []
    assert deal_cuisines(_req(**asked), [1, 2, 3]) == {}
    assert cuisines_of(_req(taste_preferences=["bez hub", "homemade bread", "quick meals at home"])) == [ASIAN]


def test_a_cuisine_written_twice_is_dealt_once() -> None:
    likes = ["Italian", "italian cuisine", "Greek", "home classics", "home"]
    assert cuisines_of(_req(tastes={"likes": likes})) == ["italian cuisine", "Greek", "home classics"]


@pytest.mark.parametrize("from_home", [False, True])
def test_the_cuisines_stand_at_their_meals(from_home: bool) -> None:
    """Asked for dishes people in Czechia cook, the model gave goulash and
    schnitzel to somebody who had picked Italian and Asian food."""
    slots = [
        Slot(number=d * 3 + i + 1, day=d, index=i, meal_type=kind)
        for d in range(3) for i, kind in enumerate(("breakfast", "lunch", "dinner"))
    ]
    req = _req(country="Czechia", tastes={"likes": [ITALIAN, ASIAN, GREEK, "lehčí jídla"]})
    prompt = render_outline_prompt(req, slots, [], 3, from_home=from_home)
    named = re.findall(r"^\d\. day \d, (\w+), <user_content type=\"cuisine\">(.+?)</user_content>", prompt, re.MULTILINE)
    assert Counter(named) == {} if from_home else (
        Counter(kind for kind, _ in named) == {"lunch": 3, "dinner": 3} and {what for _, what in named} == {ITALIAN, ASIAN, GREEK}
    )
    assert ("A slot with a cuisine next to it" in prompt) is not from_home
    left = "lehčí jídla" if not from_home else f"{ITALIAN}, {ASIAN}, {GREEK}, lehčí jídla"
    assert f'<user_content type="likes">{left}</user_content>' in prompt


@pytest.mark.parametrize(("likes", "there"), [
    (["jídla jako z restaurace"], True), (["restaurant-style dishes"], True), (["Gourmet"], True), (["jedlá ako z reštaurácie"], True),
    (["poctivá domácí jídla", ITALIAN], False), ([], False),
])
@pytest.mark.parametrize("variability", ["traditional", "experimental"])
def test_food_as_in_a_restaurant_is_asked_for_by_the_rule_itself(likes: list[str], there: bool, variability: str) -> None:
    """One of the likes only, it lost to "dishes people really cook at home"."""
    slots = [Slot(number=1, day=0, index=0, meal_type="dinner")]
    req = _req(country="Czechia", variability=variability, tastes={"likes": likes})
    prompt = render_outline_prompt(req, slots, [], 1)
    assert ("a good restaurant would have on its menu" in prompt) is there
    assert ("really cook at home" in prompt or "Inventive dishes" in prompt) is not there
    # Not of what happens to be at home, nor for a baby.
    for other in (
        render_outline_prompt(req, slots, [], 1, from_home=True),
        render_outline_prompt(_req(tastes={"likes": likes}, diet_types=["baby_food"]), slots, [], 1),
    ):
        assert "a good restaurant" not in other


def test_a_cuisine_from_a_restaurant() -> None:
    slots = [Slot(number=n, day=n, index=0, meal_type="dinner") for n in (1, 2, 3)]
    for likes, said in (([ITALIAN], "well-known everyday dish"), ([ITALIAN, "jídla jako z restaurace"], "dish a good restaurant of that cuisine serves")):
        assert f"next to it gets a {said}" in render_outline_prompt(_req(tastes={"likes": likes}), slots, [], 3)


async def test_one_day_and_one_meal_know_the_cuisines_too() -> None:
    line = f'(<user_content type="cuisines">{ASIAN}</user_content>)'
    meal = PlannedMeal(name="Rýže", meal_type=MealType.DINNER, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)])
    for req, there in ((_req(country="Czechia"), True), (_req(country="Czechia", tastes=None), False)):
        assert (line in render_day_prompt(req, slot_layout=["dinner"], slot_portions=None)) is there
        with patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock) as ask:
            ask.return_value = SingleDayResponse(meals=[meal])
            await generate_partial_day(req, [], ["dinner"])
        assert ask.await_args is not None
        assert (line in ask.await_args.kwargs["user_prompt"]) is there


@pytest.fixture(params=[0.0, 0.99], ids=["a dish", "a kind of food"])
def drawn(request: pytest.FixtureRequest) -> Iterator[bool]:
    with patch("app.services.tastes.random.random", return_value=request.param):
        yield request.param == 0.0


def test_a_single_meal_is_a_favourite_or_a_kind_of_food_liked(drawn: bool) -> None:
    got = {slot: favourites_for(_req(), [slot])[slot] for slot in ("breakfast", "main_course", "snack")}
    general = Favourite("asijská kuchyně", False)
    if not drawn:
        assert got == dict.fromkeys(["breakfast", "main_course", "snack"], general)
        return
    assert got["breakfast"] == Favourite("míchaná vajíčka", True)
    assert got["main_course"] in (Favourite("guláš", True), Favourite("pizza", True))
    assert got["snack"] == general  # no dish was named for a snack


def test_of_several_meals_at_once_only_some_are_picked() -> None:
    slots = ["breakfast", "lunch", "dinner"]
    with patch("app.services.tastes.random.random", side_effect=[0.9, 0.1, 0.0, 0.9]):
        assert list(favourites_for(_req(tastes={"lunches": ["řízek"]}), slots)) == ["lunch"]


@pytest.mark.parametrize("drawn", [0.0], indirect=True)
def test_no_favourite_comes_twice_in_a_row(drawn: bool) -> None:
    req = _req(past_meals=["Hovězí Guláš s knedlíkem"])
    assert favourites_for(req, ["dinner"]) == {"dinner": Favourite("pizza", True)}
    # Another one instead of a dish: a kind of food, none that names what that was built on.
    tried = [TriedDish(name="Hovězí na houbách", foods=["hovězí maso", "houby"])]
    assert favourites_for(req, ["dinner"], instead_of=tried) == {"dinner": Favourite("asijská kuchyně", False)}
    assert favourites_for(_req(tastes={"dinners": ["guláš"], "likes": ["hovězí"]}), ["dinner"], instead_of=tried) == {}
    assert len({f.name for f in favourites_for(_req(), ["dinner", "hot_dinner"]).values()}) == 2


@pytest.mark.parametrize(
    "asked",
    [{"taste_preferences": ["sladké"]}, {"ingredients_to_use": ["cuketa"]}, {"stock_only": True}, {"diet_types": ["baby_food"]}, {"tastes": None}],
)
def test_a_wish_of_its_own_goes_first(asked: dict[str, object]) -> None:
    assert favourites_for(_req(**asked), ["dinner"]) == {}


@pytest.mark.parametrize("drawn", [0.0], indirect=True)
async def test_a_favourite_the_screen_refuses_is_dropped(drawn: bool) -> None:
    """Pizza for somebody who cannot have gluten: one try, then without it."""
    refused = AllergenScreenError([AllergenViolation(meal_name="Pizza", ingredient="mouka", allergen=Allergen.CEREALS_WITH_GLUTEN, matched_term="mouka")])
    meal = PlannedMeal(name="Rýže", meal_type=MealType.DINNER, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)])
    with patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock) as ask:
        ask.side_effect = [refused, SingleDayResponse(meals=[meal])]
        got = await generate_partial_day(_req(past_meals=["guláš"]), [], ["dinner"])
    assert got.meals == [meal]
    first, second = (call.kwargs for call in ask.await_args_list)
    assert "The dinner is <user_content type=\"favourite\">pizza</user_content>." in first["user_prompt"]
    assert first["max_retries"] == 0
    assert "WHAT THIS PERSON LIKES" not in second["user_prompt"]
    assert second["max_retries"] > 0


@pytest.mark.parametrize(
    ("kept", "replaced", "there"), [(False, [], True), (True, [], False), (False, ["Rýže"], False)]
)
async def test_a_dish_typed_in_cook_now_is_the_dish(kept: bool, replaced: list[str], there: bool) -> None:
    """Not in a plan, where the wish is for the whole week."""
    meal = PlannedMeal(name="Rýže", meal_type=MealType.LUNCH, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)])
    with patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock) as ask:
        ask.return_value = SingleDayResponse(meals=[meal])
        await generate_partial_day(_req(taste_preferences=["pizza"]), [meal] if kept else [], ["dinner"], replaced_meals=[TriedDish(name=n) for n in replaced])
    assert ask.await_args is not None
    prompt = ask.await_args.kwargs["user_prompt"]
    assert ("The dinner is <user_content type=\"taste_preferences\">pizza</user_content>." in prompt) is there
    # That rule kept the pizza out of a meal somebody asked a pizza for.
    assert ("these words do not go into meal names" in prompt) is not there


@pytest.mark.parametrize("drawn", [0.0], indirect=True)
async def test_what_they_feel_like_goes_before_every_taste(drawn: bool) -> None:
    """Fried eggs instead of an omelette: neither its eggs nor the dish itself count against them."""
    meal = PlannedMeal(name="Rýže", meal_type=MealType.LUNCH, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)])
    tried = [TriedDish(name="Polévka", foods=["mrkev"]), TriedDish(name="Omeleta", foods=["vejce"])]
    eggs = StockItemDTO(name="vejce", quantity_grams=300)
    prompts = []
    for wish in ("volská oka", None):
        with patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock) as ask:
            ask.return_value = SingleDayResponse(meals=[meal])
            await generate_partial_day(_req(stock_items=[eggs]), [], ["dinner"], replaced_meals=tried, turned_down=[TurnedDown(dish="Omeleta", said=wish)])
        assert ask.await_args is not None
        prompts.append(ask.await_args.kwargs["user_prompt"])
    asked, other = prompts
    assert '<user_content type="turned_down">Omeleta</user_content>' in asked
    assert '<user_content type="wish">volská oka</user_content>' in asked and "vejce" in asked
    for gone in ("Polévka", "turned_down_foods", "WHAT THIS PERSON LIKES", "has a main ingredient that is not in the fridge"):
        assert gone not in asked
    assert "FEELS LIKE" not in other and "Polévka" in other and "turned_down_foods" in other


@pytest.mark.parametrize(("who", "told"), [({}, False), ({"child_age": "1_year"}, True), ({"diet_types": ["baby_food"]}, True)])
async def test_the_rules_for_a_child_go_before_what_they_feel_like(who: dict[str, object], told: bool) -> None:
    meal = PlannedMeal(name="Rýže", meal_type=MealType.LUNCH, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)])
    with patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock) as ask:
        ask.return_value = SingleDayResponse(meals=[meal])
        await generate_partial_day(_req(**who), [], ["dinner"], turned_down=[TurnedDown(dish="Omeleta", said="volská oka")])
    assert ask.await_args is not None
    assert ("every rule about the child above" in ask.await_args.kwargs["user_prompt"]) is told


async def test_everything_they_said_to_the_dishes_before_counts() -> None:
    meal = PlannedMeal(name="Rýže", meal_type=MealType.LUNCH, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)])
    said = [("Omeleta", None), ("Lívance", "nechci sladké"), ("Toasty", None), ("Smaženice", "bez hub")]
    with patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock) as ask:
        ask.return_value = SingleDayResponse(meals=[meal])
        await generate_partial_day(_req(), [], ["dinner"], turned_down=[TurnedDown(dish=dish, said=words) for dish, words in said])
    assert ask.await_args is not None
    prompt = ask.await_args.kwargs["user_prompt"]
    turns = [
        'was going to be <user_content type="turned_down">Omeleta</user_content>. They did not feel like it.\n',
        'offered <user_content type="turned_down">Lívance</user_content> and turned it down too. They said: <user_content type="wish">nechci sladké</user_content>.\n',
        'offered <user_content type="turned_down">Toasty</user_content> and turned it down too.\n',
        'offered <user_content type="turned_down">Smaženice</user_content> and turned it down too. They said: <user_content type="wish">bez hub</user_content>.\n',
    ]
    at = [prompt.index(turn) for turn in turns]
    assert at == sorted(at) and "Do not offer any of these dishes again as it was" in prompt


@pytest.mark.parametrize(("said", "diet"), [
    (["bez masa", "něco lehčího"], "vegetarian"), (["něco se slaninou", "vlastně bez masa"], "vegetarian"),
    (["bez masa", "tak radši se slaninou"], None), (["něco lehčího", "méně brambor"], None),
    (["bez masa", "nemusí být bez masa"], None), (["vegansky", "něco teplého, nemusí to být veganské"], None),
    (["bez masa", "nechci bezmasé"], None), (["no meat", "actually with meat"], None), (["bez masa", "chci i nějaké maso"], None),
    (["bez masa", "radši s masem"], None), (["no meat", "it doesn't have to be meatless"], None),
    (["vegan", "nechci veganské jídlo"], None),
    (["bez masa", "nemusí být bez masa", "radši vegansky"], "vegan"),
])
async def test_a_diet_they_named_holds_until_they_say_otherwise(said: list[str], diet: str | None) -> None:
    meal = PlannedMeal(name="Rýže", meal_type=MealType.LUNCH, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)])
    with patch("app.services.meal_planner._generate_and_screen", new_callable=AsyncMock) as ask:
        ask.return_value = SingleDayResponse(meals=[meal])
        await generate_partial_day(_req(), [], ["dinner"], turned_down=[TurnedDown(dish="Guláš", said=words) for words in said])
    assert ask.await_args is not None
    assert ask.await_args.kwargs["diet_types"] == ([diet] if diet else [])


@pytest.mark.parametrize("words", [
    "nic s masem", "to není bez masa", "tohle je zase s masem", "s náhražkou masa", "nechci veganský sýr", "nechci vegetariánský burger",
    "I don't like vegan cheese", "with mashed potatoes", "nemám rád houby", "méně soli", "nechci maso", "bez hovězího masa",
])
def test_words_that_take_no_diet_back(words: str) -> None:
    """A complaint, or about one food: the diet named before still holds."""
    assert not takes_a_diet_back(words)


async def test_tastes_nobody_can_read_do_not_lock_the_account(
    client: AsyncClient, db_session: AsyncSession, test_user: User
) -> None:
    await db_session.execute(
        update(User).where(col(User.id) == test_user.id).values(tastes={"breakfasts": "not a list"})
    )
    await db_session.refresh(test_user)
    resp = await client.get("/api/users")
    assert resp.status_code == 200, resp.text
    assert resp.json()["tastes"] is None


@pytest.mark.parametrize(("wish", "lately"), [(None, ["Domácí Pizza", "guláš"]), ("pizza", ["guláš"])])
async def test_cook_now_knows_them_and_what_was_cooked_lately(
    client: AsyncClient, wish: str | None, lately: list[str]
) -> None:
    await _save(client, TASTES)
    meal = PlannedMeal(name="Rýže", meal_type=MealType.DINNER, steps=["Uvařte."], ingredients=[IngredientAmount(name="rýže", quantity_grams=200)])
    with (
        patch("app.api.recipe.generate_partial_day", new_callable=AsyncMock) as gen,
        patch("app.api.recipe.recent_dishes", new_callable=AsyncMock, return_value=["Domácí Pizza", "guláš"]),
    ):
        gen.return_value = SingleDayResponse(meals=[meal])
        resp = await client.post("/api/recipe/generate", json={"meal_type": "dinner", "people_count": 2, "taste_preferences": [wish] if wish else []})
    assert resp.status_code == 200, resp.text
    assert gen.await_args is not None
    asked: MealPlanRequest = gen.await_args.args[0]
    assert asked.tastes == Tastes.model_validate(TASTES)
    assert asked.past_meals == lately


@pytest.mark.parametrize(("wish", "title", "kept"), [
    ("plněné papriky", "Plněná paprika v rajské omáčce", True), ("bramborový salát", "Vídeňský řízek s bramborovým salátem", True),
    ("pečené brambory", "Kuřecí řízek s pečenými bramborami", True), ("pečená kuřata", "Pečené kuře s rýží", True),
    ("roast chicken once a week", "Roasted chicken with peas", True), ("zapékané těstoviny", "Těstoviny zapečené se sýrem", True),
    ("gulas jednou tydne", "Hovězí guláš", True), ("svickova", "Svíčková na smetaně", True),
    ("kuře dvakrát týdně", "Pečené kuře s rýží", False), ("steak twice a week", "Beef stew", False), ("víc brambor", "Francouzské brambory", False),
])
def test_a_wish_names_a_dish_in_any_form(wish: str, title: str, kept: bool) -> None:
    assert takes_longer(title, 30, [wish]) is not kept
