"""A wrong Czech ingredient word is put right (app/services/czech_slips.py).

The recipes are cut from real synthetic plans: every line here is one the
model wrote.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.core.dietary import Allergen
from app.core.meal_types import MealType
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
)
from app.services.allergen_screen import AllergenScreenError
from app.services.czech_slips import correct_czech_slips
from app.services.meal_planner import generate_partial_day, generate_single_day


def _meal(ingredients: dict[str, str], *steps: str) -> PlannedMeal:
    return PlannedMeal(
        name="Polévka", meal_type=MealType.HOT_DINNER, steps=list(steps) or ["Uvařte."],
        ingredients=[IngredientAmount(name=n, quantity_grams=100, name_en=en) for n, en in ingredients.items()],
    )


def _corrected(meal: PlannedMeal) -> tuple[list[str], list[str]]:
    correct_czech_slips([meal])
    return [i.name for i in meal.ingredients], meal.steps


class TestCorrection:
    def test_the_ingredient_and_the_steps_say_the_right_food(self) -> None:
        names, steps = _corrected(_meal(
            {"čočka": "lentils", "cizrna": "parsnip", "mletý kadeřávek": "cumin"},
            "Oloupejte 100 g cizrna a nakrájejte ji.",
            "Přidejte česnek, 2 g mletý kadeřávek a cizrnu.",
            "Cizrnu s čočkou vařte 25 minut.",
        ))
        assert names == ["čočka", "pastinák", "mletý římský kmín"]
        assert steps == [
            "Oloupejte 100 g pastinák a nakrájejte ji.",
            "Přidejte česnek, 2 g mletý římský kmín a pastinák.",
            "Pastinák s čočkou vařte 25 minut.",
        ]

    @pytest.mark.parametrize(("name", "name_en", "right"), [
        ("cizrna", "celery root", "celer"), ("Cizrna", "Celery", "Celer"), ("cizrna", "onion", "cibule"),
        ("mungo", "mango", "mango"), ("hrách", "green peas", "hrášek"), ("Mražený hrách", "frozen peas", "Mražený hrášek"),
    ])
    def test_each_pair_seen(self, name: str, name_en: str, right: str) -> None:
        assert _corrected(_meal({name: name_en}))[0] == [right]

    def test_a_correction_is_logged(self, caplog: pytest.LogCaptureFixture) -> None:
        with caplog.at_level("INFO"):
            _corrected(_meal({"cizrna": "parsnip", "čočka": "lentils"}))
        assert [r.message for r in caplog.records] == ["Czech slip corrected: cizrna / pastinák"]

    def test_the_steps_stay_when_the_meal_has_real_chickpeas_too(self) -> None:
        steps = ["Nasekejte 100 g cibule.", "Přidejte 240 g cizrny v konzervě."]
        names, after = _corrected(_meal({"cizrna v konzervě": "canned chickpeas", "cizrna": "onion"}, *steps))
        assert names == ["cizrna v konzervě", "cibule"]
        assert after == steps

    @pytest.mark.parametrize(("name", "name_en"), [
        # Right, and different foods in the nutrition table all the same: what
        # a lookup of both names would have "corrected".
        ("chléb", "bread"), ("krupička", "semolina"), ("hovězí zadní", "beef chuck"), ("tvaroh", "quark"),
        ("tvaroh", "cottage cheese"), ("čerstvý rozmarýn", "rosemary"), ("červená paprika", "bell pepper"),
        ("mletá červená paprika", "paprika"), ("mletý kmín", "cumin"), ("kmín mletý", "ground cumin"),
        # Right, or not known to be wrong.
        ("cizrna", "chickpeas"), ("cizrna", "chickpea flour"), ("cizrna v konzervě", "canned chickpeas"),
        ("eidam", "gouda cheese"), ("petržel", "parsley"), ("cibule", "onion"), ("celer", "celery"),
    ])
    def test_anything_else_is_left_as_written(self, name: str, name_en: str) -> None:
        step = f"Přidejte 100 g {name}."
        assert _corrected(_meal({name: name_en}, step)) == ([name], [step])

    def test_a_name_without_english_is_left_as_written(self) -> None:
        meal = _meal({"cizrna": "onion"})
        meal.ingredients[0].name_en = None
        assert _corrected(meal)[0] == ["cizrna"]


def _day() -> LlmDayResponse:
    return LlmDayResponse(meals=[GeneratedMeal(
        name="Vývar", meal_type=MealType.HOT_DINNER, steps=["Vařte 50 g cizrna."],
        ingredients=[IngredientAmount(name="cizrna", quantity_grams=50, name_en="celery")],
    )])


def _request(*allergens: Allergen) -> MealPlanRequest:
    return MealPlanRequest(meals_per_day=1, people_count=1, language="Czech", allergens=list(allergens))


class TestEveryGeneratingPath:
    """A plan's days and Cook Now come from the first, a regenerated day from
    the second; the favourites path goes through the same _generate_and_screen."""

    @pytest.mark.parametrize("allergens", [(), (Allergen.MILK,)], ids=["unscreened", "screened"])
    @patch("app.services.meal_planner.llm_client")
    async def test_the_answer_is_corrected(self, llm: MagicMock, allergens: tuple[Allergen, ...]) -> None:
        llm.chat_json = AsyncMock(side_effect=lambda **_: _day())
        request = _request(*allergens)
        days = [
            await generate_single_day(request),
            await generate_partial_day(request, frozen_meals=[], slots_to_generate=[MealType.HOT_DINNER.value]),
        ]
        for day in days:
            assert [i.name for i in day.meals[0].ingredients] == ["celer"]
            assert day.meals[0].steps == ["Vařte 50 g celeru."]

    @patch("app.services.meal_planner.llm_client")
    async def test_the_allergen_screen_still_refuses_the_food_itself(self, llm: MagicMock) -> None:
        llm.chat_json = AsyncMock(side_effect=lambda **_: _day())
        with pytest.raises(AllergenScreenError):
            await generate_single_day(_request(Allergen.CELERY))
