"""A food on somebody's list to avoid, and which foods of the fridge and of a dish it means."""

import time

import pytest

from app.core.food_words import foods_named, is_food
from app.core.names_table import kinds
from app.models.plan_models import IngredientAmount, MealPlanRequest, StockItemDTO
from app.services.left_out import names_of
from app.services.week_outline import _max_days, _names_excluded_food, eatable, holds_avoided


def _seen(avoid: str, *fridge: str) -> list[str]:
    req = MealPlanRequest(language="Czech", avoid_ingredients=[avoid])
    return [item.name for item in eatable([StockItemDTO(name=name, quantity_grams=100) for name in fridge], req)]


@pytest.mark.parametrize(("avoid", "food"), [
    # Four letters the same: all of these were hidden until 31 December.
    ("chickpeas", "chicken breast"), ("chicken", "chickpeas"), ("bread", "turkey breast"), ("pasta", "tomato paste"), ("coconut", "cocoa powder"),
    ("pineapple", "pine nuts"), ("sweetcorn", "sweet potatoes"), ("egg noodles", "rice noodles"), ("ice cream", "sour cream"), ("soy sauce", "apple sauce"),
    ("salám", "hlávkový salát"), ("těstoviny", "listové těsto"), ("nudle", "kuřecí nudličky"), ("mandle", "mandarinky"), ("majonéza", "majoránka"),
    ("slanina", "slané tyčinky"), ("strouhanka", "strouhaný eidam"), ("makaróny", "makadamové ořechy"), ("protlak", "proteinový jogurt"),
    ("květák", "muškátový květ"), ("polenta", "čokoládová poleva"),
    # Another food by the word beside it.
    ("olivy", "olivový olej"), ("olives", "olive oil"), ("butter", "butternut squash"), ("cukr", "cukrový hrášek"), ("cherries", "cherry tomatoes"),
    ("mango", "mangold"), ("jablko", "granátové jablko"), ("houby", "koření na houby"), ("beans", "coffee beans"), ("offal", "kidney beans"), ("peppers", "cayenne pepper"),
    ("raisins", "self-raising flour"), ("pickles", "pickled beetroot"), ("salsa", "salsiccia"), ("minced meat", "vegan mince"), ("vepřové", "krůtí šunka"), ("pork", "beef sausages"),
    # What a reader found who tried to break it.
    ("dairy", "oat milk"), ("dairy products", "coconut milk"), ("mleté maso", "sekaná petrželka"), ("mleté maso", "burgerové bulky"), ("minced meat", "minced garlic"),
    ("minced meat", "burger sauce"), ("těstoviny", "uzené kolínko"), ("vnitřnosti", "artyčoková srdíčka"), ("vejce", "bílkovinový chléb"), ("sushi", "ocet na sushi"),
    ("sušené ovoce", "datlová rajčata"), ("mushrooms", "chocolate truffles"), ("mushrooms", "morello cherry jam"), ("legumes", "whole bean coffee"), ("sýr", "veganská mozzarella"),
    ("houby", "lískové ořechy"), ("sýr", "granola"), ("kopr", "kopřivy"), ("kuracie", "kurkuma"), ("chilli", "chilled soup"), ("grapes", "grapefruit"), ("potatoes", "sweet potatoes"),
    ("lamb", "lamb's lettuce"), ("corn", "corned beef"), ("cukr", "džem bez přidaného cukru"), ("ořechy", "muškátový ořech"), ("salát", "salátová okurka"),
    ("pepper", "pepperoni"), ("pork", "dried porcini mushrooms"), ("mleté maso", "mletá paprika"), ("máslo", "arašídové máslo"),
    # And the second time: a short start without its accents, a word beside it.
    ("třešně", "filet z tresky"), ("krůta", "krutony"), ("krůtí maso", "krutony"), ("pórek", "kuřecí porce"), ("pórek", "pulled pork"), ("mušle", "müsli"), ("mušle", "musli"),
    ("čočka", "cocktailová rajčata"), ("vnitřnosti", "fazole ledvina"), ("ledvinky", "červené ledvinové fazole"), ("mince", "meat-free mince"), ("kari", "uzené karé"),
    ("platýs", "plátky lososa"), ("lamb", "lamb’s lettuce"), ("káva", "smetana do kávy"), ("chléb", "rýžové chlebíčky"), ("cocoa", "coconut milk"),
])
def test_another_food_stays_in_the_fridge(avoid: str, food: str) -> None:
    assert _seen(avoid, food) == [food]
    assert not holds_avoided(IngredientAmount(name=food, quantity_grams=1), MealPlanRequest(language="Czech", avoid_ingredients=[avoid]))


@pytest.mark.parametrize(("avoid", "food"), [
    ("houby", "žampiony"), ("houby", "houbová polévka v prášku"), ("okurek", "okurky"), ("párky", "párek"), ("koprovec", "koprovce"), ("rajče", "cherry rajčata"),
    ("rajčata", "rajče"), ("mrkev", "mrkve"), ("mrkev", "mrkvová šťáva"), ("jablko", "jablečný džus"), ("vejce", "vajíčka"), ("sýr", "eidam"), ("sýr", "sýry"),
    ("kuřecí", "celé kuře"), ("těstoviny", "špagety"), ("ryby", "filet z tresky"), ("mořské plody", "krevety"), ("ořechy", "mandle"), ("luštěniny", "cizrna"),
    ("sýr", "brie"), ("sýr", "klobása se sýrem"), ("těstoviny", "tagliatelle"), ("uzeniny", "drůbeží šunka"), ("vepřové", "šunka"), ("vepřové maso", "salám"), ("pork", "bacon"),
    ("vnitřnosti", "kuřecí játra"), ("citrusy", "limetky"), ("chilli", "feferonky"), ("chilli", "cayenne pepper"), ("houby", "lišky"), ("Sýr ", "brie"), ("syr", "brie"),
    ("berries", "blueberries"), ("cheese", "brie"), ("pasta", "tagliatelle"), ("olive oil", "olive oil"), ("butternut squash", "butternut squash"), ("pepperoni", "pepperoni"),
    ("eggs", "6 eggs free range"), ("chicken", "chicken free range"), ("citron", "citrónová šťáva"), ("žampiony", "žampióny"), ("rozmarýn", "rozmaryn"), ("rýže", "vařená rýže"),
    ("dýně", "dýňová polévka"), ("řepa", "vařené řepy"), ("hrozny", "hroznové víno"), ("víno", "červené víno"), ("králík", "králičí stehna"), ("chléb", "chleba"), ("játra", "kuřecí jatýrka"),
    ("ryby a mořské plody", "losos"), ("houby a kapary", "žampiony"), ("eggs and dairy", "butter"), ("sója", "tofu"), ("syr", "bryndza"),
    ("mléčné výrobky", "eidam"), ("sója", "sójová omáčka"), ("oil", "olive oil"), ("olej", "olivový olej"),
    ("mushrooms", "mushroom soup"), ("nuts", "walnuts"), ("fish", "cod fillet"), ("tomatoes", "tomato"), ("anchovy", "anchovies"), ("strawberry", "strawberries"),
    ("chickpeas", "canned chickpeas"), ("beans", "butter beans"), ("blue cheese", "blue cheese"), ("dairy", "cheddar"),
])
def test_the_food_itself_and_what_is_made_of_it_does_not(avoid: str, food: str) -> None:
    assert _seen(avoid, food) == []


@pytest.mark.parametrize(("avoid", "title", "main", "dropped"), [
    ("chickpeas", "Chicken curry with rice", "chicken", False), ("salám", "Hlávkový salát s vejcem", "lettuce", False), ("nudle", "Kuřecí nudličky na smetaně", "chicken", False),
    ("houby", "Kuře s houbami", "chicken", True), ("houby", "Rizoto se žampiony", "mushrooms", True), ("mrkev", "Polévka z mrkve", "carrots", True), ("ryby", "Pečený losos", "salmon", True),
])
def test_a_dish_of_the_week_is_dropped_only_for_the_food_itself(avoid: str, title: str, main: str, dropped: bool) -> None:
    assert _names_excluded_food(title, main, "", MealPlanRequest(language="Czech", avoid_ingredients=[avoid])) is dropped


@pytest.mark.parametrize(("avoid", "food", "english"), [("vepřové", "šunka", "ham"), ("králík", "králičí stehna", "rabbit legs"), ("ryby", "treska", "cod"), ("eggs", "egg", "egg")])
def test_a_dish_with_it_is_refused(avoid: str, food: str, english: str) -> None:
    req = MealPlanRequest(language="Czech", avoid_ingredients=[avoid])
    assert holds_avoided(IngredientAmount(name=food, name_en=english, quantity_grams=1), req)


@pytest.mark.parametrize("food", ["plátková želatina", "gelatine leaves", "marshmallows", "kančí kýta"])
def test_a_dessert_is_not_refused_to_who_only_dislikes_pork(food: str) -> None:
    req = MealPlanRequest(language="Czech", avoid_ingredients=["vepřové"])
    assert not holds_avoided(IngredientAmount(name=food, name_en=food, quantity_grams=1), req)


def test_minced_meat_is_still_a_meat_loaf() -> None:
    assert _seen("mleté maso", "sekaná pečená", "domácí sekaná") == []


def test_two_foods_with_a_slash_between_them_are_two() -> None:
    assert _seen("cibule/česnek", "cibule", "česnek", "mrkev") == ["mrkev"]
    # Neither is in our tables: each is still read on its own.
    assert _seen("fenykl / jackfruit", "fenykl", "jackfruit", "mrkev") == ["mrkev"]
    req = MealPlanRequest(avoid_ingredients=["M&Ms", "salt & vinegar", "x" * 51], taste_preferences=["salt & pepper"])
    assert (req.avoid_ingredients, req.taste_preferences) == (["MMs", "salt", "vinegar"], ["salt  pepper"])


@pytest.mark.parametrize(("food", "wish", "days"), [
    ("kuřecí maso", "méně masa", 2), ("bílý jogurt", "bílé pečivo ne", 2), ("kuřecí prsa", "hodně kuřecího", None), ("mrkev", "mrkvový dort", None),
])
def test_only_a_wish_for_that_food_lifts_its_limit(food: str, wish: str, days: int | None) -> None:
    assert _max_days(food, MealPlanRequest(language="Czech", taste_preferences=[wish]), []) == days


def test_a_dish_is_not_refused_for_a_missing_english_name() -> None:
    req = MealPlanRequest(language="Czech", avoid_ingredients=["jablko", "ryby"])
    assert not holds_avoided(IngredientAmount(name="jablečný ocet", quantity_grams=1), req)


def test_the_table_of_kinds_is_reached() -> None:
    """A kind is looked up by the first name its food has in left_out.py, or as it is written."""
    for kind, names in kinds().items():
        assert {*names} <= {*names_of(kind)}, kind
        assert kind not in names and len({*names}) == len(names), kind
    # The nominative people write in Settings.
    for written in ("Houby", "sýry", "TĚSTOVINY", "vejce", "rajčata", "citrusy", "mleté maso", "luštěniny", "cheese", "Mushrooms", "eggs", "legumes"):
        assert names_of(written), written


def test_what_is_made_of_it_is_no_reason_to_refuse_a_finished_dish() -> None:
    """There a wrong hit costs the dish people asked for, in the fridge only one food."""
    for food, other in (("jablko", "jablečný ocet"), ("česnek", "česneková sůl"), ("kukuřice", "kukuřičný škrob"), ("bread", "breaded chicken")):
        assert foods_named((food,), other) and not is_food(food, other)


def test_no_name_is_read_for_long() -> None:
    begun = time.perf_counter()
    for word in ("a" * 300, "ek" * 150, "s" * 300, "e" * 300, "kk" * 150):
        assert foods_named((word,), word) and is_food(word, word)
    assert not foods_named(("",), "sýr") and not foods_named(("sýr",), "") and not foods_named((), "sýr")
    assert time.perf_counter() - begun < 1
