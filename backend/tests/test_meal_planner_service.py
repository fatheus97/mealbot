"""Tests for meal_planner service: prompt generation, partial day, slot validation."""

import logging
import re
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.core.meal_types import MealType
from app.models.db_models import User
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
    TriedDish,
)
from app.services import meal_planner
from app.services.kitchen import Kitchen
from app.services.meal_planner import (
    HomeDay,
    _refused_note,
    generate_partial_day,
    generate_single_day,
    generate_single_day_with_rag,
)
from app.services.recipe_retriever import MealHit
from app.services.rule_counts import capture_rules

# The RAG tests mock retrieval and the session, so an in-memory account is
# enough; its household id differs from its user id, as in the test schema.
_HOUSEHOLD_ID = Kitchen.of(
    User(
        id=1, household_id=1000001,
        email="rag@example.com", normalized_email="rag@example.com", hashed_password="x",
    )
).household_id


def _make_request(**overrides: Any) -> MealPlanRequest:
    defaults: dict[str, Any] = {
        "stock_items": [StockItemDTO(name="chicken", quantity_grams=500)],
        "taste_preferences": ["spicy"],
        "avoid_ingredients": [],
        "meals_per_day": 3,
        "people_count": 2,
        "past_meals": [],
        "country": "Germany",
        "measurement_system": "metric",
        "variability": "traditional",
        "include_spices": True,
    }
    defaults.update(overrides)
    return MealPlanRequest(**defaults)


def _make_llm_day_response(
    meal_name: str = "Test Meal",
    meal_type: MealType = MealType.LIGHT_LUNCH,
) -> LlmDayResponse:
    """What llm_client.chat_json actually returns for a day generation.

    LlmDayResponse/GeneratedMeal, not SingleDayResponse/PlannedMeal: leftover_of
    is server-assigned and deliberately absent from the LLM-facing schema, and
    the service widens the raw response via to_planned_day(). Mocking the
    stored type here would let a mismatch pass unnoticed.
    """
    return LlmDayResponse(
        meals=[
            GeneratedMeal(
                name=meal_name,
                meal_type=meal_type,
                ingredients=[IngredientAmount(name="chicken", quantity_grams=200)],
                steps=["Cook it"],
            )
        ]
    )


def _llm_day_with_ingredient(ingredient_name: str) -> LlmDayResponse:
    """A one-meal day whose sole ingredient is `ingredient_name` — used to feed
    the allergen screen a hit (dirty) or a miss (clean)."""
    return LlmDayResponse(
        meals=[
            GeneratedMeal(
                name="Test Meal",
                meal_type=MealType.MAIN_COURSE,
                ingredients=[IngredientAmount(name=ingredient_name, quantity_grams=200)],
                steps=["Cook it"],
            )
        ]
    )


class TestGenerateSingleDay:
    @patch("app.services.meal_planner.llm_client")
    async def test_calls_llm_with_correct_response_model(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        req = _make_request()
        result = await generate_single_day(req)

        # The service widens the raw LLM response into the stored type.
        assert isinstance(result, SingleDayResponse)
        assert len(result.meals) == 1
        assert result.meals[0].leftover_of is None
        mock_llm.chat_json.assert_awaited_once()

        # The LLM is asked for LlmDayResponse, NOT SingleDayResponse — that is
        # what keeps leftover_of out of the structured-output schema.
        call_kwargs = mock_llm.chat_json.call_args
        assert call_kwargs.kwargs["response_model"] == LlmDayResponse

    @patch("app.services.meal_planner.llm_client")
    async def test_passes_system_prompt(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        await generate_single_day(_make_request())

        call_kwargs = mock_llm.chat_json.call_args
        assert "meal planner" in call_kwargs.kwargs["system_prompt"].lower()

    @patch("app.services.meal_planner.llm_client")
    async def test_user_prompt_rendered_from_template(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        req = _make_request(taste_preferences=["asian", "spicy"])
        await generate_single_day(req)

        call_kwargs = mock_llm.chat_json.call_args
        user_prompt = call_kwargs.kwargs["user_prompt"]
        # Template should render something non-empty
        assert len(user_prompt) > 0

    @patch("app.services.meal_planner.llm_client")
    async def test_dietary_context_wired_into_prompt(self, mock_llm: MagicMock) -> None:
        # End-to-end wiring guard: the service must compute resolve_dietary_context(
        # req.diet_types, req.allergens).prompt_lines() and thread it into the
        # template. A dropped/renamed kwarg at this call site would silently ship a
        # plan with NO dietary constraints — the template tests can't catch that.
        from app.core.dietary import Allergen, DietType

        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        req = _make_request(diet_types=[DietType.VEGAN], allergens=[Allergen.MILK])
        await generate_single_day(req)

        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "DIETARY REQUIREMENTS" in prompt
        assert "Vegan" in prompt
        assert "ALLERGEN to EXCLUDE" in prompt
        assert "Milk" in prompt
        assert "whey" in prompt  # a milk derivative threaded through from slice 2


class TestGeneratePartialDay:
    @patch("app.services.meal_planner.llm_client")
    async def test_partial_day_returns_response(self, mock_llm: MagicMock) -> None:
        new_meal = _make_llm_day_response("New Dinner", MealType.HOT_DINNER)
        mock_llm.chat_json = AsyncMock(return_value=new_meal)

        frozen_meals = [
            PlannedMeal(
                name="Frozen Lunch",
                meal_type=MealType.LIGHT_LUNCH,
                ingredients=[IngredientAmount(name="rice", quantity_grams=200)],
                steps=["Cook rice"],
            )
        ]

        result = await generate_partial_day(
            _make_request(),
            frozen_meals=frozen_meals,
            slots_to_generate=[MealType.HOT_DINNER.value],
        )

        assert isinstance(result, SingleDayResponse)
        assert len(result.meals) == 1
        mock_llm.chat_json.assert_awaited_once()

    @patch("app.services.meal_planner.llm_client")
    async def test_dietary_context_wired_into_partial_prompt(self, mock_llm: MagicMock) -> None:
        # Same wiring guard for the regenerate/partial path.
        from app.core.dietary import Allergen, DietType

        mock_llm.chat_json = AsyncMock(
            return_value=_make_llm_day_response("New Dinner", MealType.HOT_DINNER),
        )
        req = _make_request(diet_types=[DietType.VEGAN], allergens=[Allergen.MILK])
        await generate_partial_day(
            req, frozen_meals=[], slots_to_generate=[MealType.HOT_DINNER.value],
        )

        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "ALLERGEN to EXCLUDE" in prompt
        assert "Milk" in prompt
        assert "Vegan" in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_both_prompts_keep_the_taste_out_of_the_names(self, mock_llm: MagicMock) -> None:
        """Every meal of a plan was called "Mediterranean ..." or "Italian ...",
        because the prompt asked for the taste "in both name and method"."""
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response("New Dinner", MealType.HOT_DINNER))
        req = _make_request(taste_preferences=["Mediterranean"])
        await generate_single_day(req)
        await generate_partial_day(
            req, frozen_meals=[], slots_to_generate=[MealType.HOT_DINNER.value], replaced_meals=[TriedDish(name="Old Dinner")]
        )

        prompts = [c.kwargs["user_prompt"] for c in mock_llm.chat_json.call_args_list]
        assert len(prompts) == 2
        for prompt in prompts:
            assert "these words do not go into meal names" in prompt
            assert "leave cuisine and taste words out" in prompt
            assert "No taste preference and no cuisine in it" in prompt
            assert "both name and method" not in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_warns_on_mismatched_meal_types(
        self, mock_llm: MagicMock, caplog: pytest.LogCaptureFixture
    ) -> None:
        """When LLM returns wrong meal_types, should log warning but still return."""
        wrong_type = LlmDayResponse(
            meals=[
                GeneratedMeal(
                    name="Wrong Breakfast",
                    meal_type=MealType.SAVORY_BREAKFAST,  # Expected hot_dinner
                    ingredients=[IngredientAmount(name="eggs", quantity_grams=100)],
                    steps=["Scramble"],
                )
            ]
        )
        mock_llm.chat_json = AsyncMock(return_value=wrong_type)

        with caplog.at_level(logging.WARNING, logger="app.services.meal_planner"):
            result = await generate_partial_day(
                _make_request(),
                frozen_meals=[],
                slots_to_generate=[MealType.HOT_DINNER.value],
            )

        assert result.meals[0].meal_type == MealType.SAVORY_BREAKFAST
        assert "expected" in caplog.text.lower() or len(caplog.records) > 0

    @patch("app.services.meal_planner.llm_client")
    async def test_single_day_slot_layout_rendered_in_prompt(
        self, mock_llm: MagicMock,
    ) -> None:
        """When a slot_layout is supplied, the prompt must list the exact
        meal_types in order so the LLM can't freelance the day structure."""
        mock_llm.chat_json = AsyncMock(
            return_value=_make_llm_day_response("Soup", MealType.SOUP),
        )

        layout = [MealType.SWEET_BREAKFAST.value, MealType.SNACK.value, MealType.SOUP.value]
        await generate_single_day(
            _make_request(), day_index=1, slot_layout=layout,
        )

        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "EXACTLY 3 meals" in prompt
        assert "1. sweet_breakfast" in prompt
        assert "2. snack" in prompt
        assert "3. soup" in prompt
        assert "MUST emit the meal_type values below verbatim" in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_single_day_no_slot_layout_keeps_legacy_prompt(
        self, mock_llm: MagicMock,
    ) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(_make_request(meals_per_day=4), day_index=1)
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "exactly one day with 4 meals" in prompt
        assert "MUST emit the meal_type values below verbatim" not in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_single_day_logs_warning_on_layout_mismatch(
        self, mock_llm: MagicMock, caplog: pytest.LogCaptureFixture,
    ) -> None:
        # LLM returns snack where the layout asked for soup → warn, don't raise.
        mock_llm.chat_json = AsyncMock(
            return_value=_make_llm_day_response("Oops", MealType.SNACK),
        )

        with caplog.at_level(logging.WARNING, logger="app.services.meal_planner"):
            result = await generate_single_day(
                _make_request(),
                day_index=2,
                slot_layout=[MealType.SOUP.value],
            )

        assert result.meals[0].meal_type == MealType.SNACK
        assert any("layout requested" in r.getMessage() for r in caplog.records)


class TestPromptContent:
    @patch("app.services.meal_planner.llm_client")
    async def test_ingredients_to_use_section_rendered(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(_make_request(ingredients_to_use=["rajčata", "tofu"]))
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "Priority ingredients to use this run" in prompt
        assert "rajčata" in prompt
        assert "tofu" in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_ingredients_to_use_none_specified_when_empty(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(_make_request(ingredients_to_use=[]))
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        # User-origin list fields are now wrapped in <user_content> tags for
        # prompt-injection hardening; the "none specified" fallback lands
        # inside that tag.
        assert (
            'Priority ingredients to use this run: '
            '<user_content type="priority_ingredients">none specified'
            in prompt
        )

    @patch("app.services.meal_planner.llm_client")
    async def test_total_time_minutes_in_schema_and_rules(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(_make_request())
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        # Schema block contains the field
        assert '"total_time_minutes": <number>' in prompt
        # Rules block explains it
        assert "total_time_minutes" in prompt
        assert "prep" in prompt and "cooking" in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_total_time_minutes_in_partial_prompt(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response("Dinner", MealType.HOT_DINNER))
        await generate_partial_day(
            _make_request(), frozen_meals=[], slots_to_generate=["dinner"],
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert '"total_time_minutes": <number>' in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_replaced_meals_block_rendered_when_provided(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response("Dinner", MealType.HOT_DINNER))
        await generate_partial_day(
            _make_request(),
            frozen_meals=[],
            slots_to_generate=["dinner"],
            replaced_meals=[
                TriedDish(name="Chicken salad", foods=["chicken breast", "lettuce"]), TriedDish(name="Pasta primavera"),
            ],
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "REJECTED" in prompt
        assert '\n  — "Chicken salad", made of chicken breast, lettuce\n' in prompt
        assert '\n  — "Pasta primavera"\n' in prompt
        # Priority-list bullet is present.
        assert "DIFFER FROM THE REJECTED MEALS" in prompt

    @pytest.mark.parametrize(
        ("slots", "more", "left", "avoided"),
        [
            # Urgent, and minced meat again was what somebody pressed the button against.
            (["dinner"], {}, {"eggs", "rice"}, "minced beef, feta"),
            # A whole day still has to use it up.
            (["lunch", "dinner"], {}, {"minced beef", "eggs", "rice"}, "feta"),
            # So does a draft with one meal a day, each written by itself.
            (["dinner"], {"one_of_many": True}, {"minced beef", "eggs", "rice"}, "feta"),
            (["dinner"], {"ingredients_to_use": ["Minced beef"]}, {"minced beef", "eggs", "rice"}, "feta"),
            # Asked for in other words than the fridge has it.
            (["dinner"], {"ingredients_to_use": ["beef"]}, {"minced beef", "eggs", "rice"}, "feta"),
            (["dinner"], {"taste_preferences": ["feta salad"]}, {"feta", "eggs", "rice"}, "minced beef"),
            # Dealt its food, which is all it may use.
            (["dinner"], {"stock_only": True}, {"minced beef", "feta", "eggs", "rice"}, None),
        ],
    )
    @patch("app.services.meal_planner.llm_client")
    async def test_what_the_turned_down_were_built_on_is_not_offered_again(
        self, mock_llm: MagicMock, monkeypatch: pytest.MonkeyPatch, slots: list[str], more: dict[str, object],
        left: set[str], avoided: str | None,
    ) -> None:
        """Told only not to repeat the dish, the model repeated the food: 3 of 5 tries, now 0."""
        spy = AsyncMock(side_effect=meal_planner._generate_and_screen)
        monkeypatch.setattr(meal_planner, "_generate_and_screen", spy)
        day = LlmDayResponse(meals=[
            GeneratedMeal(name="Omelette", meal_type=MealType(slot), steps=["Fry."],
                          ingredients=[IngredientAmount(name="eggs", quantity_grams=200, name_en="eggs")])
            for slot in slots
        ])
        mock_llm.chat_json = AsyncMock(return_value=day)
        stock = [
            StockItemDTO(name="minced beef", quantity_grams=500, need_to_use=True), StockItemDTO(name="feta", quantity_grams=200),
            StockItemDTO(name="eggs", quantity_grams=600), StockItemDTO(name="rice", quantity_grams=900),
        ]
        await generate_partial_day(
            _make_request().model_copy(update={"stock_items": stock, **more}), frozen_meals=[], slots_to_generate=slots,
            replaced_meals=[TriedDish(name="Meatballs", foods=["minced beef", "rice"]), TriedDish(name="Bake", foods=["feta", "eggs"])],
            one_of_many="one_of_many" in more,
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        # What is at home stays at home for the check of what the dish needs.
        assert spy.await_args is not None and spy.await_args.kwargs["owned"] == [i.name for i in stock]
        assert {i.name for i in stock if f"— {i.name}: " in prompt} == left
        assert (f'<user_content type="turned_down_foods">{avoided}</user_content>' in prompt) is (avoided is not None)
        assert ("turned_down_foods" in prompt) is (avoided is not None)

    @pytest.mark.parametrize(
        ("stock", "tried", "bought"),
        [
            (["carrots", "rice", "lentils"], ["lentils"], ["lunch", "dinner"]),
            (["carrots", "rice", "lentils", "eggs"], ["lentils"], ["dinner"]),
            (["carrots", "rice", "lentils", "eggs", "chicken breast"], ["lentils"], []),
            # Nothing was turned down: as before.
            (["carrots", "rice", "lentils"], [], []),
        ],
    )
    @patch("app.services.meal_planner.llm_client")
    async def test_a_meal_is_bought_for_when_only_sides_are_left(
        self, mock_llm: MagicMock, stock: list[str], tried: list[str], bought: list[str],
    ) -> None:
        """The third try of a day was rice with carrots."""
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response("Dinner", MealType.DINNER))
        await generate_partial_day(
            _make_request().model_copy(update={"stock_items": [StockItemDTO(name=n, quantity_grams=5000) for n in stock]}),
            frozen_meals=[], slots_to_generate=["lunch", "dinner"], replaced_meals=[TriedDish(name="x", foods=[f]) for f in tried],
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert [s for s in ("lunch", "dinner") if f"The {s} has a main ingredient that is not in the fridge list" in prompt] == bought

    @patch("app.services.meal_planner.llm_client")
    async def test_replaced_meals_block_none_when_empty(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response("Dinner", MealType.HOT_DINNER))
        await generate_partial_day(
            _make_request(),
            frozen_meals=[],
            slots_to_generate=["dinner"],
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        # Block still renders with "none" placeholder so the LLM isn't confused
        # by a dangling header.
        assert "REJECTED" in prompt
        assert "— none" in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_baby_food_block_rendered_only_when_selected(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(_make_request(diet_type="baby_food"))
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "INFANT FOOD MODE" in prompt
        assert "NO honey" in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_baby_food_block_absent_when_other_diet(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(_make_request(diet_type="vegetarian"))
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        # Unique block-only phrase — "INFANT FOOD MODE" also appears in the
        # (gated) reference within the priority list.
        assert "NO honey" not in prompt
        assert "6–12 month old baby" not in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_taste_preferences_elevated_to_priority(self, mock_llm: MagicMock) -> None:
        """Regression: taste preferences must appear as a numbered priority,
        not just passive context, so the LLM honors them."""
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(_make_request(taste_preferences=["sladké", "pečené"]))
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "HONOR TASTE PREFERENCES STRONGLY" in prompt
        # Diacritics survive into the final prompt
        assert "sladké" in prompt
        assert "pečené" in prompt


class TestRagPromptContent:
    """RAG and non-RAG now share meal_plan.jinja, gated on `retrieved_meals`.
    Regression guard: features added to the non-RAG path (priority ingredients,
    baby_food mode, taste preferences priority) silently disappeared from the
    RAG path when the templates were separate files."""

    def _rag_hit(self) -> MealHit:
        return MealHit(
            meal_entry_id=1,
            household_id=_HOUSEHOLD_ID,
            name="Retrieved Meal",
            meal_type="dinner",
            meal_json=(
                '{"name":"Retrieved Meal","meal_type":"dinner","meal_type_label":"Dinner",'
                '"ingredients":[{"name":"rice","quantity_grams":200,"is_spice":false}],'
                '"steps":["Cook rice"]}'
            ),
            cosine_distance=0.1,
            adjusted_distance=0.1,
        )

    @patch("app.services.meal_planner.retrieve_rated_meals", new_callable=AsyncMock)
    @patch("app.services.meal_planner.settings")
    @patch("app.services.meal_planner.llm_client")
    async def test_rag_prompt_includes_dietary_context(
        self,
        mock_llm: MagicMock,
        mock_settings: MagicMock,
        mock_retrieve: AsyncMock,
    ) -> None:
        # Same wiring guard for the RAG generation path.
        from app.core.dietary import Allergen, DietType

        mock_settings.rag_max_distance = 0.5
        mock_settings.rag_min_results = 1
        mock_settings.rag_max_context_meals = 3
        mock_retrieve.return_value = [self._rag_hit()]
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        req = _make_request(diet_types=[DietType.VEGAN], allergens=[Allergen.MILK])
        result = await generate_single_day_with_rag(
            req, session=MagicMock(), household_id=_HOUSEHOLD_ID
        )

        assert result is not None
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "ALLERGEN to EXCLUDE" in prompt
        assert "Milk" in prompt
        assert "Vegan" in prompt
        assert "Retrieved Meal" in prompt  # still the RAG prompt

    @patch("app.services.meal_planner.retrieve_rated_meals", new_callable=AsyncMock)
    @patch("app.services.meal_planner.settings")
    @patch("app.services.meal_planner.llm_client")
    async def test_rag_prompt_includes_ingredients_to_use(
        self,
        mock_llm: MagicMock,
        mock_settings: MagicMock,
        mock_retrieve: AsyncMock,
    ) -> None:
        mock_settings.rag_max_distance = 0.5
        mock_settings.rag_min_results = 1
        mock_settings.rag_max_context_meals = 3
        mock_retrieve.return_value = [self._rag_hit()]
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        req = _make_request(ingredients_to_use=["rajčata", "tofu"])
        result = await generate_single_day_with_rag(
            req, session=MagicMock(), household_id=_HOUSEHOLD_ID
        )

        assert result is not None, "RAG should have fired with a relevant hit"
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "Priority ingredients to use this run" in prompt
        assert "rajčata" in prompt
        assert "tofu" in prompt
        assert "USE PRIORITY INGREDIENTS" in prompt
        # Retrieved meals actually rendered
        assert "Retrieved Meal" in prompt
        assert "This household's favourite meals" in prompt

    @patch("app.services.meal_planner.retrieve_rated_meals", new_callable=AsyncMock)
    @patch("app.services.meal_planner.settings")
    @patch("app.services.meal_planner.llm_client")
    async def test_rag_prompt_includes_baby_food_block(
        self,
        mock_llm: MagicMock,
        mock_settings: MagicMock,
        mock_retrieve: AsyncMock,
    ) -> None:
        mock_settings.rag_max_distance = 0.5
        mock_settings.rag_min_results = 1
        mock_settings.rag_max_context_meals = 3
        mock_retrieve.return_value = [self._rag_hit()]
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        await generate_single_day_with_rag(
            _make_request(diet_type="baby_food"),
            session=MagicMock(),
            household_id=_HOUSEHOLD_ID,
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "INFANT FOOD MODE" in prompt
        assert "NO honey" in prompt

    @patch("app.services.meal_planner.retrieve_rated_meals", new_callable=AsyncMock)
    @patch("app.services.meal_planner.settings")
    @patch("app.services.meal_planner.llm_client")
    async def test_rag_prompt_elevates_taste_preferences(
        self,
        mock_llm: MagicMock,
        mock_settings: MagicMock,
        mock_retrieve: AsyncMock,
    ) -> None:
        mock_settings.rag_max_distance = 0.5
        mock_settings.rag_min_results = 1
        mock_settings.rag_max_context_meals = 3
        mock_retrieve.return_value = [self._rag_hit()]
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        await generate_single_day_with_rag(
            _make_request(taste_preferences=["sladké", "pečené"]),
            session=MagicMock(),
            household_id=_HOUSEHOLD_ID,
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "HONOR TASTE PREFERENCES STRONGLY" in prompt
        assert "sladké" in prompt
        assert "pečené" in prompt

    @patch("app.services.meal_planner.retrieve_rated_meals", new_callable=AsyncMock)
    @patch("app.services.meal_planner.settings")
    @patch("app.services.meal_planner.llm_client")
    async def test_rag_prompt_includes_total_time_minutes(
        self,
        mock_llm: MagicMock,
        mock_settings: MagicMock,
        mock_retrieve: AsyncMock,
    ) -> None:
        mock_settings.rag_max_distance = 0.5
        mock_settings.rag_min_results = 1
        mock_settings.rag_max_context_meals = 3
        mock_retrieve.return_value = [self._rag_hit()]
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        await generate_single_day_with_rag(
            _make_request(), session=MagicMock(), household_id=_HOUSEHOLD_ID
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert '"total_time_minutes": <number>' in prompt


class TestNonRagPromptSuppressesRetrievedMeals:
    """The non-RAG path must not render the retrieved-meals preamble or section,
    even though it uses the same template."""

    @patch("app.services.meal_planner.llm_client")
    async def test_non_rag_prompt_has_no_retrieved_meals_block(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(_make_request())
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "This household's favourite meals" not in prompt
        assert "curated set of highly-rated meals" not in prompt
        assert "adapt a retrieved meal" not in prompt


class TestStockOnlyPrompt:
    @patch("app.services.meal_planner.llm_client")
    async def test_a_day_made_only_from_home_is_not_told_that_it_can_buy(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        rice = StockItemDTO(name="rice", quantity_grams=140)

        await generate_single_day(
            _make_request(meals_per_day=1, stock_only=True), home=HomeDay([[rice]], ["butter"]),
        )

        user_prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert 'FROM HOME, foods to choose from: <user_content type="home_foods">rice 140 g</user_content>' in user_prompt
        assert '<user_content type="beside_home">butter</user_content>' in user_prompt
        assert "NOT limited to stock" not in user_prompt
        assert "nice-to-use" not in user_prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_stock_only_false_no_constraint(self, mock_llm: MagicMock) -> None:
        """When stock_only=False (default), prompt encourages non-stock ingredients."""
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        await generate_single_day(_make_request(stock_only=False))

        call_kwargs = mock_llm.chat_json.call_args
        user_prompt = call_kwargs.kwargs["user_prompt"]
        assert "FROM HOME" not in user_prompt
        assert "NOT limited to stock" in user_prompt
        assert "nice-to-use, not a constraint" in user_prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_partial_day_stock_only_constraint(self, mock_llm: MagicMock) -> None:
        """Partial regeneration prompt also contains stock-only constraint."""
        mock_llm.chat_json = AsyncMock(
            return_value=_make_llm_day_response("Dinner", MealType.HOT_DINNER)
        )

        await generate_partial_day(
            _make_request(stock_only=True),
            frozen_meals=[],
            slots_to_generate=["dinner"],
        )

        call_kwargs = mock_llm.chat_json.call_args
        user_prompt = call_kwargs.kwargs["user_prompt"]
        assert "STOCK-ONLY MODE" in user_prompt


class TestBatchCookingPrompt:
    """The batch-cooking instruction must render on ALL THREE generation paths.

    TestRagPromptContent exists because features added to the non-RAG path once
    silently vanished from the RAG path. Leftovers are especially exposed to
    that: if the batch instruction is missing, generation still succeeds and the
    plan still gets a leftover link — but the source meal was cooked at single
    size, so the user is told to eat food that was never cooked. Silent and
    only visible at the stove.
    """

    def _rag_hit(self) -> MealHit:
        return MealHit(
            meal_entry_id=1,
            household_id=_HOUSEHOLD_ID,
            name="Retrieved Meal",
            meal_type="dinner",
            meal_json=(
                '{"name":"Retrieved Meal","meal_type":"dinner","meal_type_label":"Dinner",'
                '"ingredients":[{"name":"rice","quantity_grams":200,"is_spice":false}],'
                '"steps":["Cook rice"]}'
            ),
            cosine_distance=0.1,
            adjusted_distance=0.1,
        )

    @patch("app.services.meal_planner.llm_client")
    async def test_single_day_renders_the_batch_block(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(
            _make_request(people_count=2),
            day_index=1,
            slot_layout=["hot_dinner", "snack"],
            slot_portions=[2, 1],
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        # States the multiplier as a NUMBER rather than a word. The old
        # "DOUBLE if 2 else TRIPLE" wording silently mislabelled anything ≥ 4,
        # which the baby-food policy brings within reach.
        assert "COOK A LARGER BATCH" in prompt
        assert "2× the usual" in prompt
        # people_count * portions — the model scales, we never post-multiply.
        assert "for 4 people" in prompt
        assert "2 servings-worth" in prompt
        # The variety rule must carve out this slot, or the model resolves the
        # contradiction itself by varying the batch away.
        assert "EXCEPTION" in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_triple_batch_wording(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(
            _make_request(people_count=3),
            slot_layout=["hot_dinner"],
            slot_portions=[3],
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "COOK A LARGER BATCH" in prompt
        assert "3× the usual" in prompt
        assert "for 9 people" in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_no_batch_block_when_all_portions_are_one(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(
            _make_request(), slot_layout=["hot_dinner", "snack"], slot_portions=[1, 1],
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "COOK A" not in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_no_batch_block_without_portions(self, mock_llm: MagicMock) -> None:
        """The default path (leftover_policy="none") must be byte-identical to
        before this feature — no stray instructions in every prompt."""
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_single_day(_make_request(), slot_layout=["hot_dinner"])
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        assert "COOK A" not in prompt
        assert "EXCEPTION" not in prompt

    @patch("app.services.meal_planner.llm_client")
    async def test_two_dinners_with_a_small_child_are_five_portions(self, mock_llm: MagicMock) -> None:
        """Two grown-ups and a one-year-old eat 2.33 portions of a dinner, 4.66 of two."""
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        request = _make_request(people_count=2, portions=2.33)
        await generate_single_day(request, slot_layout=["hot_dinner"], slot_portions=[2])
        await generate_partial_day(request, frozen_meals=[], slots_to_generate=["hot_dinner"], slot_portions=[2])
        for call in mock_llm.chat_json.call_args_list:
            assert "ingredient amounts for 5 people" in call.kwargs["user_prompt"]

    @patch("app.services.meal_planner.llm_client")
    async def test_partial_day_renders_the_batch_block(self, mock_llm: MagicMock) -> None:
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())
        await generate_partial_day(
            _make_request(people_count=2),
            frozen_meals=[],
            slots_to_generate=["hot_dinner"],
            slot_portions=[2],
        )
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        # States the multiplier as a NUMBER rather than a word. The old
        # "DOUBLE if 2 else TRIPLE" wording silently mislabelled anything ≥ 4,
        # which the baby-food policy brings within reach.
        assert "COOK A LARGER BATCH" in prompt
        assert "2× the usual" in prompt
        assert "for 4 people" in prompt
        assert "do NOT vary it away" in prompt

    @patch("app.services.meal_planner.retrieve_rated_meals", new_callable=AsyncMock)
    @patch("app.services.meal_planner.settings")
    @patch("app.services.meal_planner.llm_client")
    async def test_rag_path_renders_the_batch_block(
        self,
        mock_llm: MagicMock,
        mock_settings: MagicMock,
        mock_retrieve: AsyncMock,
    ) -> None:
        """The path most likely to silently lose the feature."""
        mock_settings.rag_max_distance = 0.5
        mock_settings.rag_min_results = 1
        mock_settings.rag_max_context_meals = 3
        mock_retrieve.return_value = [self._rag_hit()]
        mock_llm.chat_json = AsyncMock(return_value=_make_llm_day_response())

        result = await generate_single_day_with_rag(
            _make_request(people_count=2),
            session=MagicMock(),
            household_id=_HOUSEHOLD_ID,
            slot_layout=["hot_dinner"],
            slot_portions=[2],
        )
        assert result is not None, "RAG should have fired with a relevant hit"
        prompt = mock_llm.chat_json.call_args.kwargs["user_prompt"]
        # States the multiplier as a NUMBER rather than a word. The old
        # "DOUBLE if 2 else TRIPLE" wording silently mislabelled anything ≥ 4,
        # which the baby-food policy brings within reach.
        assert "COOK A LARGER BATCH" in prompt
        assert "2× the usual" in prompt
        assert "for 4 people" in prompt
        assert "Retrieved Meal" in prompt  # still the RAG prompt


class TestAllergenScreenWiring:
    """Slice 4: generation deterministically screens the LLM output against
    declared allergens and regenerates on a hit, failing CLOSED. With no
    allergens declared, generation is a single unscreened call (the pre-slice-5
    default)."""

    @patch("app.services.meal_planner.llm_client")
    async def test_no_allergens_single_unscreened_call(self, mock_llm: MagicMock) -> None:
        # cheddar cheese would trip a milk screen, but no allergen is declared,
        # so it is served as-is in exactly one call.
        mock_llm.chat_json = AsyncMock(
            return_value=_llm_day_with_ingredient("cheddar cheese"),
        )
        result = await generate_single_day(_make_request())
        assert mock_llm.chat_json.await_count == 1
        assert result.meals[0].ingredients[0].name == "cheddar cheese"

    @patch("app.services.meal_planner.llm_client")
    async def test_regenerates_until_clean(self, mock_llm: MagicMock, caplog: pytest.LogCaptureFixture) -> None:
        from app.core.dietary import Allergen

        mock_llm.chat_json = AsyncMock(side_effect=[
            _llm_day_with_ingredient("cheddar cheese"),  # rejected (milk)
            _llm_day_with_ingredient("chicken breast"),  # clean
        ])
        # From INFO up, as in production: the log counts hits and names no food or allergy.
        with caplog.at_level("INFO"):
            result = await generate_single_day(_make_request(allergens=[Allergen.MILK]))
        assert "allergens 1 hit(s), 0 unreadable; infant 0 hit(s)" in caplog.text
        assert not re.search("cheddar|cheese|milk", caplog.text, re.IGNORECASE)

        assert mock_llm.chat_json.await_count == 2  # one reject + one clean
        assert result.meals[0].ingredients[0].name == "chicken breast"
        first, second = (call.kwargs["user_prompt"] for call in mock_llm.chat_json.await_args_list)
        assert "refused" not in first
        assert second == first + _refused_note(["cheddar cheese"])

    @pytest.mark.parametrize(("food", "step", "baby", "told"), [
        ("rice", "Stir in a large knob of butter and serve.", False, "butter"),
        ("wild\nhoney", "Cook it", True, "wild honey"),
    ])
    @patch("app.services.meal_planner.llm_client")
    async def test_a_step_is_told_by_its_word_and_baby_food_by_its_ingredient(
        self, mock_llm: MagicMock, food: str, step: str, baby: bool, told: str,
    ) -> None:
        from app.core.dietary import Allergen, DietType

        refused = _llm_day_with_ingredient(food)
        refused.meals[0].steps = [step]
        mock_llm.chat_json = AsyncMock(side_effect=[refused, _llm_day_with_ingredient("carrot")])
        await generate_single_day(_make_request(**(
            {"diet_types": [DietType.BABY_FOOD]} if baby else {"allergens": [Allergen.MILK]}
        )))
        second = mock_llm.chat_json.await_args_list[1].kwargs["user_prompt"]
        assert f'<user_content type="refused">{told}</user_content>' in second

    @patch("app.services.meal_planner.llm_client")
    async def test_every_refusal_is_told_also_after_the_planned_dishes_are_dropped(
        self, mock_llm: MagicMock,
    ) -> None:
        from app.core.dietary import Allergen

        mock_llm.chat_json = AsyncMock(side_effect=[
            _llm_day_with_ingredient(name) for name in ("cheddar <b>cheese", "feta", "chicken breast")
        ])
        await generate_single_day(_make_request(allergens=[Allergen.MILK]), planned_dishes=["Pie"])
        prompts = [call.kwargs["user_prompt"] for call in mock_llm.chat_json.await_args_list]
        assert "Pie" in prompts[0]
        assert "Pie" not in prompts[1]
        assert '<user_content type="refused">cheddar bcheese</user_content>' in prompts[1]
        assert '<user_content type="refused">cheddar bcheese, feta</user_content>' in prompts[2]

    @pytest.mark.parametrize(("owned", "name"), [
        ([], "beef stock (celery-free)"), (["Beef stock"], "beef stock"),
    ])
    @pytest.mark.parametrize("whole_day", [True, False])
    @patch("app.services.meal_planner.llm_client")
    async def test_stock_says_which_kind_to_buy(
        self, mock_llm: MagicMock, whole_day: bool, owned: list[str], name: str,
    ) -> None:
        from app.core.dietary import Allergen

        mock_llm.chat_json = AsyncMock(return_value=_llm_day_with_ingredient("beef stock"))
        req = _make_request(
            allergens=[Allergen.CELERY],
            stock_items=[StockItemDTO(name=n, quantity_grams=500) for n in owned],
        )
        result = await (
            generate_single_day(req) if whole_day
            else generate_partial_day(req, [], [MealType.MAIN_COURSE.value])
        )
        assert result.meals[0].ingredients[0].name == name

    @patch("app.services.meal_planner.llm_client")
    async def test_fails_closed_when_never_clean(self, mock_llm: MagicMock) -> None:
        from app.core.dietary import Allergen
        from app.services.allergen_screen import AllergenScreenError

        mock_llm.chat_json = AsyncMock(
            return_value=_llm_day_with_ingredient("cheddar cheese"),
        )
        with capture_rules() as counts, pytest.raises(AllergenScreenError):
            await generate_single_day(_make_request(allergens=[Allergen.MILK]))
        # bounded: _MAX_ALLERGEN_SCREEN_RETRIES (2) + 1 = 3 attempts, then closed.
        assert mock_llm.chat_json.await_count == 3
        assert counts == {"answers_read": 3, "answers_allergen": 3, "gave_up": 1}

    @pytest.mark.parametrize(("diet", "off", "fits", "labelled"), [
        ("gluten_free", "wheat pasta", "beef stock", "beef stock (gluten-free)"),
        ("dairy_free", "cheddar cheese", "dark chocolate", "dark chocolate (dairy-free)"),
    ])
    @patch("app.services.meal_planner.llm_client")
    async def test_a_diet_that_is_one_allergen_is_checked_like_the_allergy(
        self, mock_llm: MagicMock, diet: str, off: str, fits: str, labelled: str,
    ) -> None:
        mock_llm.chat_json = AsyncMock(
            side_effect=[_llm_day_with_ingredient(off), _llm_day_with_ingredient(fits)]
        )
        result = await generate_single_day(_make_request(diet_types=[diet]))
        assert result.meals[0].ingredients[0].name == labelled

    @patch("app.services.meal_planner.llm_client")
    async def test_partial_day_also_screened(self, mock_llm: MagicMock) -> None:
        from app.core.dietary import Allergen
        from app.services.allergen_screen import AllergenScreenError

        mock_llm.chat_json = AsyncMock(
            return_value=_llm_day_with_ingredient("salmon fillet"),
        )
        with pytest.raises(AllergenScreenError):
            await generate_partial_day(
                _make_request(allergens=[Allergen.FISH]),
                frozen_meals=[],
                slots_to_generate=[MealType.MAIN_COURSE.value],
            )
        assert mock_llm.chat_json.await_count == 3


class TestRagAllergenRetryBudget:
    """The RAG path takes ONE shot at the allergen screen (max_retries=0) before
    raising, so generate_plan_days can fall back to the full-budget standard
    pipeline. This caps worst-case sequential LLM calls per allergic day at
    1 (RAG) + 3 (standard) = 4 rather than 3 + 3 = 6 — the fail-closed guarantee
    is unchanged (the standard fallback keeps its full retry budget)."""

    def _rag_hit(self) -> MealHit:
        # "rice" is clean of milk, so the retrieved example survives the RAG
        # allergen pre-filter and RAG actually proceeds to generate.
        return MealHit(
            meal_entry_id=1,
            household_id=_HOUSEHOLD_ID,
            name="Retrieved Meal",
            meal_type="dinner",
            meal_json=(
                '{"name":"Retrieved Meal","meal_type":"dinner","meal_type_label":"Dinner",'
                '"ingredients":[{"name":"rice","quantity_grams":200,"is_spice":false}],'
                '"steps":["Cook rice"]}'
            ),
            cosine_distance=0.1,
            adjusted_distance=0.1,
        )

    @patch("app.services.meal_planner.retrieve_rated_meals", new_callable=AsyncMock)
    @patch("app.services.meal_planner.settings")
    @patch("app.services.meal_planner.llm_client")
    async def test_rag_path_makes_one_attempt_then_fails_closed(
        self,
        mock_llm: MagicMock,
        mock_settings: MagicMock,
        mock_retrieve: AsyncMock,
    ) -> None:
        from app.core.dietary import Allergen
        from app.services.allergen_screen import AllergenScreenError

        mock_settings.rag_max_distance = 0.5
        mock_settings.rag_min_results = 1
        mock_settings.rag_max_context_meals = 3
        mock_retrieve.return_value = [self._rag_hit()]
        # Every generation trips the MILK screen (cheddar cheese).
        mock_llm.chat_json = AsyncMock(
            return_value=_llm_day_with_ingredient("cheddar cheese"),
        )

        with pytest.raises(AllergenScreenError):
            await generate_single_day_with_rag(
                _make_request(allergens=[Allergen.MILK]),
                session=MagicMock(),
                household_id=_HOUSEHOLD_ID,
            )
        # ONE shot, not the standard 3 — the standard pipeline behind it (in
        # generate_plan_days) is what retries with the full budget.
        assert mock_llm.chat_json.await_count == 1

    @patch("app.services.meal_planner.retrieve_rated_meals", new_callable=AsyncMock)
    @patch("app.services.meal_planner.settings")
    @patch("app.services.meal_planner.llm_client")
    async def test_rag_path_no_allergens_still_one_call(
        self,
        mock_llm: MagicMock,
        mock_settings: MagicMock,
        mock_retrieve: AsyncMock,
    ) -> None:
        # Regression guard: with no declared allergen the RAG path is a single
        # unscreened call, exactly as before — max_retries=0 changes nothing here.
        mock_settings.rag_max_distance = 0.5
        mock_settings.rag_min_results = 1
        mock_settings.rag_max_context_meals = 3
        mock_retrieve.return_value = [self._rag_hit()]
        mock_llm.chat_json = AsyncMock(
            return_value=_llm_day_with_ingredient("cheddar cheese"),
        )

        result = await generate_single_day_with_rag(
            _make_request(), session=MagicMock(), household_id=_HOUSEHOLD_ID,
        )
        assert result is not None
        assert mock_llm.chat_json.await_count == 1
