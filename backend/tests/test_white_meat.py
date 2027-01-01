"""Pieces of chicken or turkey breast are fried for minutes (app/services/white_meat.py)."""
import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.white_meat import fry_pieces_briefly


def _fried(food: str, *steps: str) -> list[str]:
    meal = PlannedMeal(name="x", meal_type=MealType.DINNER, steps=list(steps), ingredients=[IngredientAmount(name=food, quantity_grams=300)])
    fry_pieces_briefly([meal])
    fry_pieces_briefly([meal])
    return meal.steps


@pytest.mark.parametrize(("food", "cut", "step", "read"), [
    ("kuřecí prsa", "Nakrájejte 300 g kuřecích prsou na menší kousky.", "Kuřecí prsa opékejte 15 minut dozlatova.",
     "Kuřecí prsa opékejte 8 minut dozlatova. Maso už uvnitř nesmí být růžové."),
    ("krůtí prsa", "Krůtí prsa nakrájejte na plátky.", "Opékejte krůtí prsa 6 minut z každé strany, dokud nejsou propečená.",
     "Opékejte krůtí prsa 4 minut z každé strany, dokud nejsou propečená."),
    ("kuřecí prsa", "Kuřecí prsa nakrájejte na plátky.", "Smažte kuřecí prsa 6 minut na každé straně, nesmí být růžová.", "Smažte kuřecí prsa 4 minut na každé straně, nesmí být růžová."),
    ("kuracie prsia", "Kuracie prsia nakrájajte na tenké plátky.", "Opekajte mäso 10 až 12 minút.", "Opekajte mäso 8 minút. Mäso už vnútri nesmie byť ružové."),
    ("kuřecí prsa", "Kuřecí prsa nakrájejte na nudličky.", "Osmahněte kuřecí prsa 10 minut, už nesmí být růžová.", "Osmahněte kuřecí prsa 8 minut, už nesmí být růžová."),
    ("chicken breast", "Slice 300 g chicken breast.", "Heat the oil and fry the chicken for 12 minutes.", "Heat the oil and fry the chicken for 8 minutes. No pink may be left inside."),
    ("turkey breast", "Cut the turkey breast into thin strips.", "Sear the turkey for 7 minutes per side until cooked through. Set aside.",
     "Sear the turkey for 4 minutes per side until cooked through. Set aside."),
])
def test_pieces_are_fried_briefly(food: str, cut: str, step: str, read: str) -> None:
    assert _fried(food, cut, step) == [cut, read]
    assert _fried(food, f"{cut} {step}") == [f"{cut} {read}"]


@pytest.mark.parametrize(("food", "steps"), [
    ("kuřecí prsa", ("Osušte 300 g kuřecích prsou.", "Opékejte kuřecí prsa z každé strany 8 minut, poté je nakrájejte na plátky.")),  # whole
    ("chicken breast", ("Fry the chicken breast for 7 minutes per side, then cut the chicken into slices.",)),
    ("kuřecí prsa", ("Kuřecí prsa nakrájejte na kousky.", "Opékejte brambory 20 minut.")),
    ("kuřecí prsa", ("Kuřecí prsa nakrájejte na kousky.", "Opékejte kuřecí prsa s mrkví 15 minut.")),  # the carrot needs it
    ("kuřecí prsa", ("Kuřecí prsa nakrájejte na kousky.", "Maso duste 20 minut doměkka.")),
    ("kuřecí prsa", ("Kuřecí prsa nakrájejte na kousky.", "Maso opékejte v troubě 20 minut.")),
    ("kuřecí prsa", ("Kuřecí prsa nakrájejte na kousky.", "Opékejte maso 6 minut.")),
    ("chicken breast and thighs", ("Cut the chicken into pieces.", "Brown the chicken for 12 minutes.")),
    ("kuřecí stehna", ("Maso z kuřecích stehen nakrájejte na kousky.", "Opékejte maso 12 minut.")),
    ("vepřová kýta", ("Nakrájejte maso na kousky.", "Opékejte maso 12 minut.")),
])
def test_the_rest_keeps_its_time(food: str, steps: tuple[str, ...]) -> None:
    assert _fried(food, *steps) == list(steps)
