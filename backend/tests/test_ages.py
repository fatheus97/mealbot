"""What a child at the table must not get, by age (app/core/ages.py). Rules and
sources: docs/who-we-cook-for.md, "Age"."""

from collections.abc import Iterator
from unittest.mock import AsyncMock, patch

import pytest
from jinja2 import UndefinedError

from app.core.ages import SMALL_CHILD, AgeBand
from app.core.dietary import DietType
from app.core.meal_types import MealType
from app.models.plan_models import (
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
    StockItemDTO,
)
from app.services.health_consent import _cleared
from app.services.infant_screen import (
    InfantRule,
    InfantScreenError,
    _terms_for,
    screen_meals_for_infant,
)
from app.services.meal_planner import (
    _prompts_env,
    generate_partial_day,
    generate_single_day,
    render_day_prompt,
)
from app.services.missing_ingredient import render_prompt
from app.services.week_outline import (
    Slot,
    child_warnings,
    eatable,
    may_be_eaten,
    render_outline_prompt,
)

BABY, ONE, TWO, THREE, SCHOOL = AgeBand
EVERYBODY: tuple[AgeBand | None, ...] = (*AgeBand, None)

#: A food, and the ages it is refused for.
FOODS: list[tuple[str, tuple[AgeBand, ...]]] = [
    *((food, (BABY,)) for food in (
        "honey", "salt", "bacon", "sugar", "apple juice", "grapes", "cherry tomatoes", "cherries", "cheese cubes",
    )),
    *((food, (BABY, ONE, TWO, THREE)) for food in (
        "walnuts", "pine nuts", "popcorn", "lollipops", "frankfurters", "rice milk", "brie", "unpasteurised cheese",
        "runny egg", "king mackerel", "whole grapes", "whole cherry tomatoes", "sashimi", "steak tartare", "medium-rare steak",
    )),
    *((food, (BABY, ONE, TWO, THREE, SCHOOL)) for food in ("shark", "swordfish steak", "marlin")),
    *((food, ()) for food in ("ground almonds", "peanut butter", "tuna", "beetroot carpaccio", "raw chicken", "tartare sauce")),
]


def _meal(name: str, step: str = "Cook it.") -> PlannedMeal:
    return PlannedMeal(
        name="Dish", meal_type=MealType.DINNER, steps=[step],
        ingredients=[IngredientAmount(name=name, quantity_grams=100, name_en=name)],
    )


@pytest.mark.parametrize("youngest", EVERYBODY)
@pytest.mark.parametrize(("food", "refused"), FOODS)
def test_what_is_refused_at_which_age(food: str, refused: tuple[AgeBand, ...], youngest: AgeBand | None) -> None:
    hits = screen_meals_for_infant([_meal(food)], language="Czech", youngest=youngest)
    assert bool(hits) == (youngest in refused), [(h.rule.value, h.matched_term) for h in hits]
    step = screen_meals_for_infant([_meal("rice", "Serve it with whole walnuts.")], language="English", youngest=youngest)
    assert bool(step) == (youngest not in (SCHOOL, None))


def test_the_younger_the_stricter() -> None:
    """The youngest child decides for the table, so no older band may refuse more."""
    bands = [_terms_for(band) for band in AgeBand]
    for younger, older in zip(bands, bands[1:], strict=False):
        assert older.keys() <= younger.keys()
        assert all(terms <= younger[rule] for rule, terms in older.items())
    assert all(terms for band in bands for terms in band.values())
    assert set(bands[0]) == set(InfantRule) - {InfantRule.BY_ITS_CZECH_NAME}  # a list of its own, diet_foods


@pytest.mark.parametrize("youngest", EVERYBODY)
@pytest.mark.parametrize(("foods", "refused"), [
    ("med | sůl na solené ryby | šunka | klobása | uzený losos | cukr", (BABY,)),
    ("vlašské ořechy | mandle | kešu | arašídy | pistácie | burské oříšky | popcorn | tvrdé bonbony | lízátka | párky | špekáčky | vuřty | sýr s modrou plísní | "
     "sýr s ušlechtilou bílou plísní | utopenec | kabanos | křupavé arašídové máslo | křupavá arašídová pasta | mandle mleté nahrubo | "
     "hermelín | niva | plísňový sýr | nepasterizovaný sýr | rýžové mléko | rýžový nápoj | hovězí tatarák", (BABY, ONE, TWO, THREE)),
    ("žralok | steak z mečouna | mečoun", (BABY, ONE, TWO, THREE, SCHOOL)),
    ("mleté mandle | namleté mandle | drcené vlašské ořechy | arašídové máslo | mandlové mléko | muškátový oříšek | "
     "kokosové ořechy | nesolené máslo | rýže | mléko | eidam | tuňák | tatarák z červené řepy | hroznové víno | cherry rajčata", ()),
])
def test_what_a_model_sees_of_the_fridge(foods: str, refused: tuple[AgeBand, ...], youngest: AgeBand | None) -> None:
    if youngest == BABY and not refused:
        foods = foods.removesuffix(" | hroznové víno | cherry rajčata")  # cut into quarters, for those a year older
    req = MealPlanRequest(language="Czech", child_age=youngest)
    wrong = [food for food in foods.split(" | ") if may_be_eaten(food, req) == (youngest in refused)]
    assert wrong == []


@pytest.mark.parametrize("youngest", EVERYBODY)
@pytest.mark.parametrize(("language", "sweet", "salty"), [
    ("Czech", "med | třtinový cukr | javorový sirup | jahodový džem | hořká čokoláda", "šunka | salám | klobása | slanina | nakládané okurky"),
    ("English", "honey | brown sugar | maple syrup | jam | chocolate", "ham | salami | bacon | olives | soy sauce"),
])
def test_what_is_only_asked_for_is_not_offered_either(
    language: str, sweet: str, salty: str, youngest: AgeBand | None,
) -> None:
    req = MealPlanRequest(language=language, child_age=youngest)
    fine = ["rýže", "máslo", "cherry rajčata"] if language == "Czech" else ["rice", "unsalted butter", "sugar snap peas"]
    if youngest == BABY:
        fine.pop()
    stock = [StockItemDTO(name=n, quantity_grams=100) for n in (*fine, *sweet.split(" | "), *salty.split(" | "))]
    seen = [item.name for item in eatable(stock, req)]
    assert seen == [
        *fine, *(sweet.split(" | ") if youngest in (SCHOOL, None) else ()),
        *(salty.split(" | ") if youngest in (THREE, SCHOOL, None) else ()),
    ]


@pytest.mark.parametrize("youngest", [BABY, THREE, SCHOOL, None])
def test_a_model_that_must_not_cook_with_wine_is_not_shown_any(youngest: AgeBand | None) -> None:
    alcohol = ["červené víno", "pivo", "rum", "white wine", "medovina", "energetický nápoj"]
    caffeine = ["káva", "instantní káva", "zelený čaj", "čaj černý", "nescafé", "black tea"]
    fine = [
        "vinný ocet", "nealkoholické pivo", "hroznové víno", "víno hroznové bílé", "zázvorové pivo", "vanilkový cukr bourbon", "vanilkové lusky Bourbon", "obilná káva", "káva z cikorky",
        "smetana do kávy", "kávová smetana", "heřmánkový čaj", "decaf coffee", "chicory coffee", "coffee creamer",
    ]
    if youngest in (BABY, THREE):  # these are sweet
        fine = [food for food in fine if food not in ("vanilkový cukr bourbon", "nealkoholické pivo")]
    if youngest == BABY:
        fine = [food for food in fine if "hroznové" not in food]
    stock = [StockItemDTO(name=name, quantity_grams=100) for name in (*fine, *alcohol, *caffeine)]
    seen = [item.name for item in eatable(stock, MealPlanRequest(language="Czech", child_age=youngest))]
    assert seen == [*fine, *(alcohol if youngest is None else ()), *(caffeine if youngest in (SCHOOL, None) else ())]


def test_the_roll_is_not_the_sausage() -> None:
    req = MealPlanRequest(language="Czech", child_age=THREE)
    fine = ["hamburgerové bulky", "rohlíky na hot dog", "arašídová omáčka", "olej z vlašských ořechů", "cukrové lusky"]
    off = ["párky", "lékořice", "studentská směs", "zrající kozí sýr", "popping corn"]
    assert [item.name for item in eatable([StockItemDTO(name=name, quantity_grams=100) for name in (*fine, *off)], req)] == fine


def test_an_edited_meal_warns_of_what_is_not_for_the_child() -> None:
    meal = PlannedMeal(
        name="Kaše", meal_type=MealType.DINNER, steps=["Posypte ořechy.", "Serve with whole walnuts."],
        ingredients=[
            IngredientAmount(name=name, name_en=english, quantity_grams=100) for name, english in (
                ("rýže", "rice"), ("hrozny", None), ("vlašské ořechy", None), ("walnuts", None), ("med", None),
                ("mandle", "ground almonds"), ("párky", "frankfurters"), ("neznámá věc", None), ("žraločí steak", None),
            )
        ],
    )
    def found(youngest: AgeBand | None) -> list[tuple[str, str]]:
        warnings = child_warnings(meal, youngest)
        assert {w.allergen for w in warnings} <= {"child"}
        return [(w.ingredient, w.source) for w in warnings]

    assert found(None) == []
    assert found(SCHOOL) == [("žraločí steak", "ingredient")]
    small = [*((n, "ingredient") for n in ("vlašské ořechy", "walnuts", "mandle", "párky", "žraločí steak")),
             ("Serve with whole walnuts.", "step")]
    assert found(THREE) == small
    assert set(found(BABY)) == {*small, ("hrozny", "ingredient"), ("med", "ingredient")}


def _prompts(req: MealPlanRequest) -> Iterator[str]:
    yield render_day_prompt(req, slot_layout=["dinner"], slot_portions=None)
    yield _prompts_env.get_template("meal_plan_partial.jinja").render(
        **req.model_dump(), youngest=req.youngest, frozen_meals=[], slots_to_generate=["dinner"], replaced_meals=[],
    )
    yield render_prompt(req, _meal("rice"), ["rice"], [])
    yield render_outline_prompt(req, [Slot(day=0, index=0, number=1, meal_type="dinner")], [], 1)


@pytest.mark.parametrize("youngest", EVERYBODY)
def test_every_prompt_says_the_rules_of_that_age(youngest: AgeBand | None) -> None:
    for prompt in _prompts(MealPlanRequest(child_age=youngest)):
        assert ("INFANT FOOD MODE (for" in prompt) == (youngest == BABY)
        assert ("no baby food" in prompt) == ("into quarters" in prompt) == (youngest in SMALL_CHILD)
        assert ("Only mild spices" in prompt) == (youngest in (ONE, TWO))
        assert ("are full-fat" in prompt) == (youngest == ONE)
        assert ("no shark, swordfish or marlin" in prompt) == (youngest == SCHOOL)
        assert ("no specific dietary restrictions" in prompt) == (youngest is None)
        assert "Salt: about 1 g per person" not in prompt or youngest in (SCHOOL, None)


@pytest.mark.parametrize(("language", "people", "said"), [
    ("Czech", 1, "špetka"), ("Czech", 2, "2 špetky"), ("Czech", 3, "čtvrt lžičky"), ("English", 6, "half a teaspoon"), ("English", 10, "three quarters of"),
])
def test_the_salt_for_a_small_child_is_said_in_spoons(language: str, people: int, said: str) -> None:
    req = MealPlanRequest(language=language, people_count=people, child_age=TWO)
    assert f"at most {people * 0.5} g of salt, all its steps together: {said}" in next(_prompts(req))


@pytest.mark.parametrize("template", ["meal_plan", "meal_plan_partial", "missing_ingredient", "week_outline"])
def test_a_prompt_that_was_not_told_the_age_fails(template: str) -> None:
    """Undefined is falsy: the rules for a baby would be gone and nobody would know."""
    with pytest.raises(UndefinedError, match="youngest"):
        _prompts_env.get_template(f"{template}.jinja").render(**MealPlanRequest(diet_types=[DietType.BABY_FOOD]).model_dump())


def _day(food: str) -> LlmDayResponse:
    return LlmDayResponse.model_validate({"meals": [_meal(food).model_dump(mode="json")]})


@pytest.mark.parametrize("whole_day", [True, False])
@pytest.mark.parametrize(("youngest", "food", "about"), [
    (BABY, "walnuts", "baby"), (THREE, "walnuts", "child"), (SCHOOL, "swordfish", "child"),
])
async def test_a_dish_for_the_wrong_age_is_never_served(youngest: AgeBand, food: str, about: str, whole_day: bool) -> None:
    """With no allergy and no diet: an age alone has to switch the screen on."""
    req = MealPlanRequest(language="English", child_age=youngest)

    async def make() -> list[PlannedMeal]:
        day = generate_single_day(req) if whole_day else generate_partial_day(req, [], ["dinner"])
        return (await day).meals

    with patch("app.services.meal_planner.llm_client") as llm:
        llm.chat_json = AsyncMock(side_effect=[_day(food), _day("rice")])
        assert [i.name for m in await make() for i in m.ingredients] == ["rice"]
        assert f'<user_content type="refused">{food}</user_content>' in llm.chat_json.await_args.kwargs["user_prompt"]
        llm.chat_json = AsyncMock(return_value=_day(food))
        with pytest.raises(InfantScreenError) as refusal:
            await make()
    assert about in refusal.value.user_detail("en")
    assert ("miminko" in refusal.value.user_detail("cs")) == (youngest == BABY)


def test_the_baby_food_diet_is_the_strictest_age() -> None:
    assert MealPlanRequest(diet_types=[DietType.VEGAN, DietType.BABY_FOOD], child_age=SCHOOL).youngest == BABY
    assert MealPlanRequest(diet_types=[DietType.VEGAN], child_age=SCHOOL).youngest == SCHOOL
    assert MealPlanRequest(diet_types=[DietType.VEGAN]).youngest is None


def test_an_age_stays_when_the_health_data_go() -> None:
    req = MealPlanRequest(child_age=TWO, diet_types=[DietType.VEGAN], stock_items=[StockItemDTO(name="rice", quantity_grams=1)])
    left = _cleared(req.model_dump_json())
    assert left is not None
    assert "vegan" not in left
    assert MealPlanRequest.model_validate_json(left).youngest == TWO
