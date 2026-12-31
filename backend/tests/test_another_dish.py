"""„Asi si myslíš, že změna názvu je dostatečná změna, i když tam používá úplně stejné
suroviny?" (the owner): another dish is made of other food (app/services/another_dish.py)."""

import time
from datetime import UTC, date, datetime
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, update

from app.core.config import settings
from app.core.meal_types import MealType
from app.llm.client import llm_client
from app.models.db_models import MealEntry, User
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    SingleDayResponse,
    StockItemDTO,
    TriedDish,
    TurnedDown,
)
from app.services.allergen_screen import AllergenScreenError
from app.services.another_dish import (
    asks_for,
    same_dish,
    to_leave_out,
    wants_another,
    wants_it_used_up,
)
from app.services.meal_planner import generate_partial_day
from app.services.rule_counts import capture_rules
from tests.test_add_meal import _offer, _plan

MINCE, PASSATA, COUSCOUS, ONION = "mleté hovězí maso", "passata", "kuskus", "cibule"
#: As the app describes it: what it is built on, then from the heaviest.
DISH = TriedDish(name="Mleté maso s passatou a kuskusem", foods=[MINCE, PASSATA, COUSCOUS, ONION])
HAD_IT = "chci něco jiného, tohle jsme měli předevčírem"


def _dish(name: str, *foods: str) -> LlmDayResponse:
    return LlmDayResponse(meals=[GeneratedMeal(name=name, meal_type=MealType.LUNCH, steps=["Uvařte."], ingredients=[
        IngredientAmount(name=food, quantity_grams=grams, name_en="food") for food, grams in zip(foods, (200, 180, 140, 100), strict=False)
    ])])


SAME = _dish("Mleté maso s orestovanou cibulkou, pasatou a kuskusem", MINCE, PASSATA, COUSCOUS, ONION)
OTHER = _dish("Karbanátky s bramborem", MINCE, "brambory")
OTHER_DISH = TriedDish(name="Karbanátky s bramborem", foods=[MINCE, "brambory"])


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    model = AsyncMock()
    monkeypatch.setattr(llm_client, "chat_json", model)
    monkeypatch.setattr(settings, "llm_mock", False)
    return model


def _home() -> MealPlanRequest:
    return MealPlanRequest(language="Czech", stock_only=False, stock_items=[
        StockItemDTO(name=MINCE, quantity_grams=300, opened_on=date(2026, 12, 29)), StockItemDTO(name=PASSATA, quantity_grams=700),
        StockItemDTO(name=COUSCOUS, quantity_grams=400), StockItemDTO(name="brambory", quantity_grams=900),
    ])


async def _instead(said: str | None, *, eaten: tuple[TriedDish, ...] = (), first: TriedDish = DISH) -> str:
    day = await generate_partial_day(
        _home(), [], ["lunch"], replaced_meals=[first], turned_down=[TurnedDown(dish=first.name, said=said)], eaten=eaten,
    )
    return day.meals[0].name


def _seen(model: AsyncMock, call: int) -> list[str]:
    """What of the fridge the model was shown."""
    prompt = str(model.await_args_list[call].kwargs["user_prompt"])
    stock = prompt[:prompt.index("Taste preferences")]
    return [food for food in (MINCE, PASSATA, COUSCOUS, "brambory") if food in stock]


async def test_something_else_is_made_without_the_foods_of_the_dish_turned_down(model: AsyncMock) -> None:
    """The mince is open and has to go, so it stays."""
    model.side_effect = [OTHER]
    assert await _instead(HAD_IT) == "Karbanátky s bramborem"
    assert _seen(model, 0) == [MINCE, "brambory"]
    assert "leave these out of it" in str(model.await_args_list[0].kwargs["user_prompt"])


async def test_the_same_dish_under_another_name_is_asked_for_once_more(model: AsyncMock) -> None:
    pork = TriedDish(name="Vepřový guláš", foods=["vepřové maso", "knedlíky"])
    model.side_effect = [SAME, OTHER]
    with capture_rules() as rules:
        # Two days ago, and in their cookbook. They only said what has to go.
        assert await _instead("potřebuju spotřebovat otevřené mleté maso", eaten=(DISH,), first=pork) == "Karbanátky s bramborem"
    assert (_seen(model, 0), _seen(model, 1)) == ([MINCE, PASSATA, COUSCOUS, "brambory"], [MINCE, "brambory"])
    assert (rules["dishes_offered"], rules["dishes_again"]) == (1, 1)
    # A third time is not tried: what comes is offered, and they can say no.
    model.side_effect = [SAME, SAME]
    assert await _instead(None, eaten=(DISH,), first=pork) == SAME.meals[0].name
    # Nor is the first one lost when the second must not be served.
    for fault in (AllergenScreenError([]), HTTPException(502, "All models failed"), TimeoutError(), LlmDayResponse(meals=[])):
        model.side_effect = [SAME, fault]
        assert await _instead(None, eaten=(DISH,), first=pork) == SAME.meals[0].name


async def test_the_foods_that_were_out_of_sight_and_came_back_are_asked_about_too(model: AsyncMock) -> None:
    """The model writes them although the fridge it reads has none."""
    model.side_effect = [SAME, OTHER]
    assert await _instead(HAD_IT) == "Karbanátky s bramborem"
    note = str(model.await_args_list[1].kwargs["user_prompt"]).rsplit("An earlier answer was refused", 1)[1]
    assert SAME.meals[0].name in note and DISH.name in note


async def test_a_slow_answer_is_not_asked_for_twice(model: AsyncMock, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.services.meal_planner._TIME_FOR_ONE_DISH", 0)
    model.side_effect = [SAME]
    assert await _instead(HAD_IT) == SAME.meals[0].name


async def test_a_no_to_the_dish_they_asked_for_keeps_its_food(model: AsyncMock) -> None:
    model.side_effect = [OTHER]
    await generate_partial_day(_home(), [], ["lunch"], replaced_meals=[OTHER_DISH, DISH], turned_down=[
        TurnedDown(dish="Karbanátky", said="kuskus s masem"), TurnedDown(dish=DISH.name),
    ])
    assert _seen(model, 0) == [MINCE, PASSATA, COUSCOUS, "brambory"]


@pytest.mark.parametrize("said", ["bez cibule", "míň pálivé", "karbanátky", "udělej to jako předevčírem, jen bez cibule"])
async def test_a_dish_or_a_change_they_ask_for_may_be_of_the_same_food(model: AsyncMock, said: str) -> None:
    # "Bez cibule" is checked in the dish (services/left_out.py), so the same one has none.
    same = _dish("Mleté maso s passatou a kuskusem", MINCE, PASSATA, COUSCOUS)
    model.side_effect = [same]
    assert await _instead(said, eaten=(DISH,)) == same.meals[0].name
    assert _seen(model, 0) == [MINCE, PASSATA, COUSCOUS, "brambory"]


@pytest.mark.parametrize(("said", "out"), [
    (HAD_IT, [PASSATA, COUSCOUS]),
    ("něco jiného s passatou", [COUSCOUS]),
    ("zase kuskus? něco jiného", [PASSATA, COUSCOUS]),
    ("predevcirem jsme meli kuskus, dej jine jidlo z passaty", [COUSCOUS]),
    # The food they are tired of goes, also when it is open.
    ("mleté maso jsme měli včera, dej něco jiného", [MINCE, PASSATA, COUSCOUS]),
    ("něco jiného než kuskus", [PASSATA, COUSCOUS]), ("kuskus klidně, ale něco jiného", [PASSATA]),
])
def test_what_they_ask_for_stays(said: str, out: list[str]) -> None:
    assert to_leave_out([DISH], [said], lambda food: food == MINCE) == out


def test_food_to_use_up_is_let_go_after_three_dishes_of_it() -> None:
    more = [TriedDish(name=f"Mleté {n}", foods=[MINCE, side]) for n, side in enumerate(("rýže", "brambory"))]
    assert to_leave_out([DISH, more[0]], [""], lambda _: True) == [PASSATA, COUSCOUS, "rýže"]
    assert to_leave_out([DISH, *more], [""], lambda _: True) == [MINCE, PASSATA, COUSCOUS, "rýže", "brambory"]
    assert to_leave_out([DISH], [""], lambda _: False)[0] == MINCE
    # Said once, "use up the mince" holds for the next offers.
    assert to_leave_out([DISH], ["spotřebovat mleté maso", "něco jiného"], lambda _: False) == [PASSATA, COUSCOUS]


@pytest.mark.parametrize(("foods", "same"), [
    ([MINCE, PASSATA, COUSCOUS, "mrkev"], True),   # the carrot was all that was new
    ([MINCE, PASSATA, "bulgur", "mrkev"], False), ([MINCE, COUSCOUS, PASSATA], True),
    (["mleté vepřové a hovězí maso", PASSATA, COUSCOUS], True),
    ([MINCE, "brambory"], False),
    ([MINCE, PASSATA, "špagety"], False),
    ([], False),
])
def test_a_dish_is_known_by_its_foods(foods: list[str], same: bool) -> None:
    assert same_dish(TriedDish(name="Jinak pojmenované", foods=foods), DISH) is same


@pytest.mark.parametrize(("said", "another", "use_up"), [
    (None, True, False), ("  ", True, False), (HAD_IT, True, False), ("neco jineho", True, False), ("Zase kuskus?", True, False),
    ("I don’t want this", True, False), ("we had this on Tuesday", True, False), ("not couscous again", True, False),
    ("měl bych chuť na rizoto", False, False), ("dej tam zase cibuli", False, False), ("volská oka", False, False),
    ("make it like yesterday but without garlic", False, False), ("mleté maso jsme měli včera", True, False), ("to nejím", True, False),
    ("the kids won't eat that", True, False), ("něco lehčího", True, False), ("něco s kuřetem", True, False), ("jiný recept na palačinky", False, False),
    ("místo kuskusu něco jiného", False, False), ("I made pancakes yesterday and want them again", False, False),
    ("spěchám, udělej to rychlejší", False, False), ("načatá šunka", False, True), ("spotřebovat otevřenou smetanu", False, True), ("use up the ham", False, True),
])
def test_what_a_reply_asks_for(said: str | None, another: bool, use_up: bool) -> None:
    assert (wants_another(said, DISH), wants_it_used_up(said or "")) == (another, use_up)


def test_two_animals_are_two_dishes() -> None:
    def dish(*foods: str) -> TriedDish:
        return TriedDish(name="Jídlo", foods=[*foods])

    assert not same_dish(dish("lososový filet", "brambory"), dish("tresčí filet", "brambory"))
    assert not same_dish(dish("kuřecí prsa", "rýže", "mrkev"), dish("krůtí prsa", "rýže", "mrkev"))
    assert not same_dish(dish("krevety", "rýže"), dish("krevety", "rýžové nudle"))
    assert same_dish(dish("kuřecí prsa", "rýže", "mrkev", "paprika"), dish("kuřecí stehna", "jasmínová rýže", "mrkev", "cuketa"))


@pytest.mark.parametrize("said", [
    # Named by its food, or changed in one thing: the reader of 31 December had 36 of 50 changes and
    # 15 of 25 named dishes sent back, and "něco rychlejšího" is what our own box suggests.
    "kuře s rýží", "guláš", "ten guláš, co jsme měli minulý týden", "the chicken and rice we had on Tuesday", "svíčkovou jako dělala máma",
    # Named by a food the refused dish also has.
    "kuskus", "zkus mleté maso", "to samé s nudlema", "něco jiného, třeba špagety", "něco sladkého, palačinky", "bramboračka", "vyměň mrkev za něco jiného", "dej tam něco křupavého",
    "přidej něco zeleného", "swap the carrots for something else", "I don't have spinach, use something else",
])
def test_a_named_dish_and_a_change_are_no_plain_no(said: str) -> None:
    assert not wants_another(said, DISH)


@pytest.mark.parametrize("said", ["I don't want this again", "please don't make this again", "nemám chuť dej něco jiného", "zase kuskus", "kuskus nejím",
                                  "je mi blbě, dej něco jiného"])
def test_not_again_is_a_no(said: str) -> None:
    assert wants_another(said, DISH)


@pytest.mark.parametrize(("earlier", "said", "another"), [
    ("kuře", "něco rychlejšího", False), ("rizoto", None, False), ("něco s kuřetem", "něco rychlejšího", False),
    ("kuře", "něco úplně jiného", True), ("spotřebuj maso", None, True), ("tohle nechci", None, True), ("kuskus nám nechutná", None, True), (None, "něco rychlejšího", True),
])
def test_what_they_asked_for_holds_until_they_want_something_else(earlier: str | None, said: str | None, another: bool) -> None:
    assert wants_another(said, DISH, [TurnedDown(dish=DISH.name, said=earlier)]) is another


@pytest.mark.parametrize(("said", "named"), [("guláš z toho otevřeného masa", True), ("spotřebuj maso, třeba s knedlíkem", True), ("spotřebuj maso", False)])
def test_a_dish_named_with_the_food_to_use_up(said: str, named: bool) -> None:
    assert asks_for(TriedDish(name="Hovězí guláš s knedlíkem", foods=["hovězí maso", "knedlík"]), said) is named



async def test_a_favourite_cooked_this_week_counts_as_eaten(
    client: AsyncClient, auth_headers: dict[str, str], db_session: AsyncSession, test_user: User,
) -> None:
    plan_id, ids = await _plan(db_session, test_user)
    await db_session.execute(update(MealEntry).where(col(MealEntry.id) == ids["Curry"]).values(is_favorite=True, cooked_at=datetime.now(UTC)))
    await db_session.commit()
    model = AsyncMock(return_value=SingleDayResponse(meals=[]))
    await _offer(client, plan_id, 2, MealType.HOT_DINNER, model, instead_of=1)
    assert model.await_args is not None
    eaten = [dish.name for dish in model.await_args.kwargs["eaten"]]
    assert "Curry" in eaten and "Curry" in model.await_args.args[0].past_meals
    assert not any(name.startswith("Leftovers") for name in eaten)


@pytest.mark.parametrize("words", [
    "a ", "s a ", "i a nebo ", "to ", "the ", "neco ", "neco jineho ", "zase ", "use a ", "nechci ", "don't want ", "mlete ", "kuskus a ", "with and ", "something ", "same ",
    "a, ", "s ", "x ", "1 ", " ", "'", "ne", "mam moc ", "too much ",
])
def test_no_reply_can_keep_the_server_busy(words: str) -> None:
    """300 characters is the most one may type. One pattern took over two minutes on 125 of them."""
    begun = time.perf_counter()
    for start in ("", "s ", "chci ", "něco jiného s "):
        for end in ("", "x kuskus", "x mleté maso!", "b couscous again"):
            said = start + (words * 300)[:300 - len(start) - len(end)] + end
            wants_another(said, DISH, [TurnedDown(dish=DISH.name, said=said)])
            wants_it_used_up(said)
            to_leave_out([DISH], [said, said], lambda _: True)
            asks_for(DISH, said)
    assert time.perf_counter() - begun < 2
