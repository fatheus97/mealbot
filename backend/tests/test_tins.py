"""Tinned food (app.core.tins): one weight everywhere, the drained one, counted in tins."""

from datetime import date

import pytest

from app.api.fridge import _scanned_item
from app.core.meal_types import MealType
from app.core.nutrition_reference import nutrition_reference
from app.core.storage_reference import storage_reference
from app.core.tins import bought_tins, tin_of
from app.models.plan_models import (
    FridgeItemDTO,
    IngredientAmount,
    PlannedMeal,
    ScannedReceiptItem,
    ShoppingListItem,
    SingleDayResponse,
    StockItemDTO,
)
from app.services.fridge_dates import FridgeDates
from app.services.meal_planner import _counted
from app.utils import compute_shopping_list_from_plan


@pytest.mark.parametrize(
    ("name", "grams", "drained"),
    [
        ("bílé fazole v nálevu", 240, True),
        ("konzervovaná cizrna", 240, True),
        ("canned chickpeas", 240, True),
        ("Sterilovaný hrášek", 265, True),
        ("kukuřice v konzervě", 285, True),
        ("tuňák ve vlastní šťávě", 140, True),
        ("tuna in olive oil", 140, True),
        ("krájená rajčata v konzervě", 400, False),
        ("loupaná rajčata", 400, False),
        ("kokosové mléko", 400, False),
        ("fazole v tomatové omáčce", 400, False),
        ("baked beans", 400, False),
        ("tuňák v olivovém oleji", 140, True),
        ("canned corn", 285, True),
    ],
)
def test_the_usual_tin(name: str, grams: float, drained: bool) -> None:
    tin = tin_of(name)
    assert tin is not None
    assert (tin.grams, tin.drained) == (grams, drained)


@pytest.mark.parametrize(
    "name",
    [
        "fazole", "suchá cizrna", "čočka", "mražený hrášek", "rajčata", "tuňák", "tuňákový steak",
        "sušená rajčata v oleji", "rajčatový protlak v plechovce", "passata", "kokosový olej",
        "kokosové mléko v prášku", "coconut milk powder", "jogurt z kokosového mléka", "oloupaná rajčata",
        "canned tomato purée", "fazole s klobásou konzerva", "čočka s párkem v konzervě", "canned refried beans",
        "chilli con carne s fazolemi konzerva", "sardinky v rajčatové omáčce (konzerva)",
        "cizrnová mouka v plechovce", "corn tortillas tin", "cizrnový hummus konzerva", "nálev z konzervované cizrny",
        "aquafaba (liquid from canned chickpeas)", "canned coffee beans", "canned chili with beans",
        "canned mackerel in tomato sauce", "canned tuna in tomato sauce", "olivy plněné rajčaty v nálevu",
        "pečené papriky v nálevu", "ananas v konzervě", "canned tomato soup", "pecan nuts", "mozzarella v nálevu",
    ],
)
def test_no_tin_or_no_usual_size(name: str) -> None:
    assert tin_of(name) is None


def test_the_english_name_serves_the_other_languages() -> None:
    assert tin_of("Kichererbsen (Dose)") is None
    assert tin_of("Kichererbsen (Dose)", "canned chickpeas") == tin_of("canned chickpeas")
    # Not against a name that says it is something else.
    assert tin_of("sušené kokosové mléko", "coconut milk") is None


@pytest.mark.parametrize(
    ("name", "grams", "count", "expected"),
    [
        # Shops print either weight of the same tin.
        ("cizrna v nálevu", 240, 1, (1, 240)),
        ("cizrna v nálevu", 400, 1, (1, 240)),
        ("bílé fazole v nálevu", 840, 2, (2, 240)),
        ("cizrna v nálevu", 310, 1, (1, 240)),
        ("tuňák v konzervě", 195, 1, (1, 140)),
        ("kukuřice v konzervě", 285, 1, (1, 285)),
        # No count on the receipt.
        ("cizrna v nálevu", 800, None, (2, 240)),
        ("cizrna v nálevu", 240, None, (1, 240)),
        ("rajčata v konzervě", 800, None, (2, 400)),
        ("rajčata v konzervě", 250, None, None),
        ("fazole v konzervě", 480, None, (2, 240)),
        ("fazole v konzervě", 720, None, (3, 240)),
        ("hrášek v konzervě", 530, None, (2, 265)),
        ("tuňák v konzervě", 420, None, (3, 140)),
        ("fazole v konzervě", 1200, None, (3, 240)),
        # Sizes of their own.
        ("fazole v konzervě", 2500, 1, (1, 1500)),
        ("tuňák v konzervě", 80, 1, (1, 80)),
        ("rajčata v konzervě", 2550, 1, (1, 2550)),
        # Not tins, and amounts that are none.
        ("rajčata", 800, 2, None),
        ("cizrna v nálevu", 0, 1, None),
        ("cizrna v nálevu", float("nan"), 1, None),
        ("cizrna v nálevu", float("inf"), None, None),
    ],
)
def test_bought_tins(name: str, grams: float, count: int | None, expected: tuple[int, float] | None) -> None:
    assert bought_tins(name, None, grams, count) == expected


def test_an_ordinary_tin_is_the_same_by_either_weight() -> None:
    for name in ("fazole v konzervě", "hrášek v konzervě", "kukuřice v konzervě", "tuňák v konzervě"):
        tin = tin_of(name)
        assert tin is not None
        assert bought_tins(name, None, tin.total_grams, 1) == bought_tins(name, None, tin.grams, 1) == (1, tin.grams)


def test_a_scanned_tin_lands_in_tins_and_drained() -> None:
    item = ScannedReceiptItem(
        name="bílé fazole v nálevu", quantity_grams=800, item_type="ingredient", shelf_life_days=700, unit="ks", count=2,
    )
    row = _scanned_item(item, date(2026, 12, 27), "Czech", FridgeDates(nutrition_reference(), storage_reference()))
    assert (row.quantity_grams, row.unit, row.piece_grams) == (480, "ks", 240)
    assert row.tin == tin_of("bílé fazole v nálevu")


def _ing(name: str, name_en: str | None, grams: float = 285) -> IngredientAmount:
    return IngredientAmount(name=name, name_en=name_en, quantity_grams=grams)


@pytest.mark.parametrize(
    ("ingredients", "tins"),
    [
        ([_ing("kukuřice", "canned sweetcorn")], 285),
        ([_ing("kukuřice", "canned sweetcorn"), _ing("kukuřice", "canned corn")], 285),
        # One recipe means the cob, so the line cannot count tins.
        ([_ing("kukuřice", "canned sweetcorn"), _ing("kukuřice", "corn on the cob")], None),
        ([_ing("mrkev", "carrot")], None),
    ],
)
def test_the_list_counts_the_tins_the_recipe_counts(ingredients: list[IngredientAmount], tins: float | None) -> None:
    meal = PlannedMeal(name="Salát", meal_type=MealType.LUNCH, ingredients=ingredients, steps=["Smíchejte."])
    line, = compute_shopping_list_from_plan([SingleDayResponse(meals=[meal])], [])
    # As a stored plan is read back.
    again = ShoppingListItem.model_validate_json(line.model_dump_json())
    assert (again.tin.grams if again.tin else None) == tins
    assert ("name_en" in line.model_dump()) == (tins is not None)


def test_a_scan_of_a_name_that_does_not_say_canned() -> None:
    item = ScannedReceiptItem(
        name="červené fazole", name_en="canned red kidney beans", quantity_grams=400, item_type="ingredient",
        shelf_life_days=700, unit="ks", count=1,
    )
    row = _scanned_item(item, date(2026, 12, 27), "Czech", FridgeDates(nutrition_reference(), storage_reference()))
    assert (row.quantity_grams, row.tin) == (240, tin_of("canned beans"))
    assert "name_en" not in row.model_dump()


@pytest.mark.parametrize("model", [IngredientAmount, ShoppingListItem, FridgeItemDTO])
def test_only_a_tinned_food_carries_a_tin(
    model: type[IngredientAmount] | type[ShoppingListItem] | type[FridgeItemDTO],
) -> None:
    assert model(name="canned beans", quantity_grams=240).model_dump()["tin"] == {"grams": 240, "total_grams": 400}
    # Stored plans of every other food stay as they are, and a tin sent back is ignored.
    carrot = model.model_validate({"name": "carrot", "quantity_grams": 240, "tin": {"grams": 1, "total_grams": 1}})
    assert "tin" not in carrot.model_dump()
    # Not for the model that writes the recipes to fill in.
    assert "tin" not in model.model_json_schema()["properties"]


@pytest.mark.parametrize(
    ("row", "czech", "english"),
    [
        (StockItemDTO(name="fazole v nálevu", quantity_grams=480, unit="ks", piece_grams=240),
         " (2 plechovky, 480 g po slití)", " (2 cans, 480 g drained)"),
        (StockItemDTO(name="canned tomatoes", quantity_grams=400, unit="ks", piece_grams=400),
         " (1 plechovka, 400 g)", " (1 can, 400 g)"),
        (StockItemDTO(name="fazole v nálevu", quantity_grams=1200, unit="ks", piece_grams=240),
         " (5 plechovek, 1200 g po slití)", " (5 cans, 1200 g drained)"),
        # Typed with the weight of the whole tin: not called drained.
        (StockItemDTO(name="fazole v nálevu", quantity_grams=800, unit="ks", piece_grams=400),
         " (2 plechovky, 800 g)", " (2 cans, 800 g)"),
        # Part of a tin, and grams nobody said which weight they are.
        (StockItemDTO(name="fazole v nálevu", quantity_grams=100, unit="ks", piece_grams=240), "", ""),
        (StockItemDTO(name="fazole v nálevu", quantity_grams=480), "", ""),
        (StockItemDTO(name="vejce", quantity_grams=150, unit="ks", piece_grams=60), " (2.5 ks)", " (2.5 ks)"),
    ],
)
def test_the_fridge_line_of_a_prompt_counts_tins(row: StockItemDTO, czech: str, english: str) -> None:
    assert _counted(row.model_dump(), czech=True) == czech
    assert _counted(row.model_dump()) == english
