"""One fridge key for every writer: a name typed on a keyboard that sends
decomposed accents (NFD) is the same food as the composed form (NFC)."""

import unicodedata

from app.models.plan_models import IngredientAmount, StockItemDTO
from app.services.fridge_service import allocate_fifo, group_and_sort_fridge, stock_key

NFC = "Mléko"
NFD = unicodedata.normalize("NFD", NFC)


def test_the_two_forms_differ_as_strings() -> None:
    assert NFD != NFC


def test_a_decomposed_name_is_the_same_key() -> None:
    assert stock_key(NFD) == stock_key(NFC) == "mléko"


def test_a_composed_recipe_takes_a_decomposed_fridge_batch() -> None:
    fridge = group_and_sort_fridge([StockItemDTO(name=NFD, quantity_grams=500)])
    taken = allocate_fifo(fridge, [IngredientAmount(name=NFC, quantity_grams=200)])
    assert sum(b.quantity_grams for b in taken) == 200
