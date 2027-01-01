"""A food the model copies from the list in the singular (app/services/english_phrases.py).
The sentences are cut from recorded recipes: the model wrote every one."""
import pytest

from app.core.meal_types import MealType
from app.models.plan_models import PlannedMeal
from app.services.recipe_wording import tidy_wording


def _tidied(step: str) -> str:
    meal = PlannedMeal(name="-", meal_type=MealType.HOT_DINNER, ingredients=[], steps=["Serve with the bread.", step])
    tidy_wording([meal])
    return meal.steps[1]


@pytest.mark.parametrize(("written", "read"), [
    ("Rinse and drain 400 g canned chickpea.", "Rinse and drain 400 g canned chickpeas."),
    ("Drain and rinse 1 can (240 g drained) of canned chickpeas.", "Drain and rinse 1 can (240 g drained) of chickpeas."),
    ("Open 2 cans of tinned tuna and 100 g canned corn.", "Open 2 cans of tuna and 100 g canned corn."),
    ("Toast 120 g bread slice until crisp.", "Toast 120 g bread slices until crisp."),
    ("Fold in 120 g blueberry gently.", "Fold in 120 g blueberries gently."),
    ("Halve 200 g cherry tomato and slice 60 g kalamata olive.", "Halve 200 g cherry tomatoes and slice 60 g kalamata olives."),
    ("Peel 500 g potato, then boil.", "Peel 500 g potatoes, then boil."),
    ("Top with 1 tablespoon of chia seed.", "Top with 1 tablespoon of chia seeds."),
    ("Mince 2 garlic clove.", "Mince 2 garlic cloves."),
    ("Add the minced garlic clove and sliced zucchini.", "Add the minced garlic and sliced zucchini."),
    # The rest of the sentence follows.
    ("Peel 300 g potato and cut it into cubes.", "Peel 300 g potatoes and cut them into cubes."),
    ("Core 300 g apple, grate it and fold it into the batter.", "Core 300 g apples, grate them and fold them into the batter."),
    ("Chop 300 g tomato and cook for 5 minutes until it breaks down.", "Chop 300 g tomatoes and cook for 5 minutes until they break down."),
    ("Add 400 g potato and simmer until the potato is tender.", "Add 400 g potatoes and simmer until the potatoes are tender."),
    # A unit with a letter missing, or none.
    ("Whisk in 120 m milk.", "Whisk in 120 ml milk."),
    ("Cook the rice with 280 g water and 2 salt.", "Cook the rice with 280 g water and a quarter teaspoon of salt."),
])
def test_many_are_said_as_many(written: str, read: str) -> None:
    assert _tidied(written) == read


@pytest.mark.parametrize(("written", "read"), [
    ("Add 200 g chickpea to the pan and cover it.", "Add 200 g chickpeas to the pan and cover it."),
    ("Pour 300 g potato into the pot and stir it.", "Pour 300 g potatoes into the pot and stir it."),
    ("Put 150 g olive in the dish and bake it.", "Put 150 g olives in the dish and bake it."),
    ("Mash 240 g banana with a fork and stir it into the porridge.", "Mash 240 g bananas with a fork and stir them into the porridge."),
    ("Add 200 g mushroom to the sauce and cook until it thickens.", "Add 200 g mushrooms to the sauce and cook until it thickens."),
])
def test_it_is_the_food_only_when_nothing_else_is_named(written: str, read: str) -> None:
    assert _tidied(written) == read


@pytest.mark.parametrize("written", [
    "Spread 100 g raspberry jam on the bread.",
    "Chop 120 g onion and 100 g carrot.",  # one of each
    "Pour in 200 ml almond milk and 100 g oat flour.",
    "Add 1 g bay leaf and 300 g chicken breast.",
    "Put a slice of cheese on each bread slice.",
    "Rinse 200 g rice and cook it for 15 minutes.",
    "Mince 1 garlic clove.",
    "Put a 200 g potato in the oven and cut a 2 cm slice.",
    "Fill each 120 g bagel.",
    "Rinse 400 g chickpeas and add them to the pan.",
])
def test_the_rest_stays_as_written(written: str) -> None:
    assert _tidied(written) == written
