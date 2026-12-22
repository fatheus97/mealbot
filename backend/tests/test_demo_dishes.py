"""The demo's ready-made dishes follow the visitor's allergies and diet."""
import pytest

from app.core.dietary import Allergen, DietType
from app.models.plan_models import MealPlanRequest, PlannedMeal
from app.services.allergen_screen import screen_meals_for_allergens
from app.services.meal_planner import generate_partial_day, generate_single_day

_SLOTS = ["sweet_breakfast", "light_lunch", "hot_dinner", "snack"]


async def _days(language: str, days: int = 3, **who: object) -> list[PlannedMeal]:
    """A demo plan the way plan_service makes one: each day knows the ones before."""
    req = MealPlanRequest.model_validate({"language": language, "meals_per_day": 4, **who})
    meals: list[PlannedMeal] = []
    for day in range(1, days + 1):
        req.past_meals = [m.name for m in meals]
        meals += (await generate_single_day(req, day_index=day, mock=True, slot_layout=_SLOTS)).meals
    return meals


@pytest.mark.parametrize("language", ["English", "Czech"])
@pytest.mark.parametrize("allergens", [*([a] for a in Allergen), list(Allergen)], ids=lambda a: "+".join(a))
async def test_no_dish_has_what_the_visitor_is_allergic_to(allergens: list[Allergen], language: str) -> None:
    meals = await _days(language, allergens=allergens)
    assert screen_meals_for_allergens(meals, allergens, language=language) == []
    assert len({m.name for m in meals}) == 12  # and still three days without a repeat


@pytest.mark.parametrize("diet", [DietType.VEGAN, DietType.VEGETARIAN, DietType.PESCATARIAN, DietType.KOSHER])
async def test_no_chicken_for_who_does_not_eat_it(diet: DietType) -> None:
    eaten = {i.name for m in await _days("English", diet_types=[diet]) for i in m.ingredients}
    assert "chicken breast" not in eaten
    if diet is DietType.VEGAN:
        assert not eaten & {"eggs", "greek yogurt", "cheddar cheese"}


async def test_the_diets_named_after_an_allergen_rule_it_out() -> None:
    meals = await _days("Czech", diet_types=[DietType.GLUTEN_FREE, DietType.DAIRY_FREE])
    ruled_out = [Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK]
    assert screen_meals_for_allergens(meals, ruled_out, language="Czech") == []


async def test_a_replaced_meal_follows_the_allergy_too() -> None:
    req = MealPlanRequest(language="Czech", allergens=[Allergen.EGGS, Allergen.MILK])
    meals = (await generate_partial_day(req, [], _SLOTS, mock=True)).meals
    assert screen_meals_for_allergens(meals, req.allergens, language="Czech") == []


async def test_who_declares_nothing_gets_the_same_demo_as_before() -> None:
    assert (await _days("English", days=1))[0].name == "Scrambled Eggs with Cheddar"
