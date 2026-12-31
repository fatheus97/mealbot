"""Foods bought ready whose name does not say the allergen (core/bought_ready.py). How often
the words are right over 2,330 names is in ``evals/recordings/products.tsv``."""

import pytest

from app.core.bought_ready import NOT_THE_FOOD_CS
from app.core.dietary import Allergen, DietType
from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, MealPlanRequest, PlannedMeal
from app.services import allergen_screen
from app.services.allergen_screen import (
    edit_warnings,
    label_free_from_products,
    promised_by_name,
    screen_meals_for_allergens,
)
from app.services.diet_screen import foods_off_the_diet
from app.services.week_outline import _names_excluded_food, is_avoided, may_be_eaten

GLUTEN, EGGS, MILK = Allergen.CEREALS_WITH_GLUTEN, Allergen.EGGS, Allergen.MILK
SOY, MUSTARD, CELERY, FISH, NUTS = Allergen.SOYBEANS, Allergen.MUSTARD, Allergen.CELERY, Allergen.FISH, Allergen.TREE_NUTS


def _names(text: str) -> list[str]:
    return [name.strip() for name in text.replace("\n", " ").split("|")]


def _dish(name: str, english: str | None = None, *, title: str = "Večeře", step: str = "Podávejte.") -> PlannedMeal:
    return PlannedMeal(
        name=title, meal_type=MealType.DINNER, steps=[step],
        ingredients=[IngredientAmount(name=name, name_en=english, quantity_grams=100)],
    )


HOLDS = [
    (EGGS, """muffin | čokoládové muffiny | palačinky | lívance | koblihy | mražená pizza kobliha | vlašský salát | větrník | Quorn mince | pancakes |
        yorkshire puddings | brownies | coleslaw | anglický muffin s majonézou | houskový knedlík | slaný koláč | bublanina | jahodová roláda | cheesecake | Snickers"""),
    (MILK, """muffin | palačinky | mražená pizza | pizza margherita | loupák | houbová omáčka | svíčková na smetaně | cappuccino 3v1 | kapučíno | lentilky |
        mražené lasagne | korma omáčka | scones | garlic bread | rice pudding | mushroom sauce | anglický muffin s máslem | veganské pesto se sýrem |
        smetanová pizza omáčka | čokoládová pěna | pizza šunka | pizza šunka a žampiony | pizza salám | pizza ham and pineapple | smažák | Twix |
        instantní pudinkový prášek | pudink v prášku bez vaření | ne-veganská mozzarella | ne-veganská carbonara | non-vegan cheddar"""),
    (GLUTEN, """pizza | perník | krokety | kvásek | karbanátky | sekaná | pečená sekaná | houbová polévka v prášku | pizza base | ale | brown sauce |
        boloňská omáčka na špagetách | sójová omáčka na těstoviny | bezlepková tortilla a houska | pizza šunka sýr | pizza ham & cheese | kari pasta a pizza |
        omáčka a pizza | omáčka na těstoviny carbonara | omáčka na těstoviny Knorr |
        domácí sekaná s bramborem | chicken sandwich | burrito"""),
    (MUSTARD, "tatarka | tatarská omáčka | french dressing"),
    (CELERY, "vegeta | podravka | svíčková omáčka"),
    (SOY, "gyoza"),
    (FISH, "sushi | sushi losos"),
    (NUTS, "medovník | marlenka | Ferrero Rocher"),
    (Allergen.PEANUTS, "Snickers | Studentská pečeť | studentska pecet | pad thai"),
]
FREE = [
    (EGGS, """mouka na palačinky a lívance | sirup na lívance | košíčky na muffiny | džem do koblih | anglický muffin | perníkové koření | dortové želé |
        pancake syrup | muffin cases | potato waffles | veganské muffiny | egg-free pancakes | coleslaw mix | donut peaches | masová roláda"""),
    (MILK, """koření na pizzu | mouka pro pizzu | rajčata na neapolskou pizzu | pizza koření | omáčka na pizzu | sugo pizza | pizza base | pizza passata |
        tikka masala koření | korma kari koření | tikka curry paste | vodový nanuk | pudinkový prášek | ztužovač šlehačky | kapucínka | čokoládové penízky |
        budapešťské koření | veganská pizza | veganská carbonara omáčka | English muffins | rice pudding rice | pizzová omáčka | pizzové těsto | pizza základ | fish pie mix | vanilkový pudink v prášku"""),
    (GLUTEN, """kuřecí korpus | sekaná petrželka | rýžový kvásek | kvásek z rýžové mouky | ginger ale | špagetová dýně | vločková sůl | dortové želé | bezlepková pizza |
        omáčka na těstoviny | rajčatová omáčka na těstoviny | Omáčka na těstoviny. | koření na karbanátky | hovězí hamburger | sendvičová šunka | rice porridge |
        petržel sekaná | rajčata sekaná | cibule jemně sekaná | red onion rings | sandwich ham | koření na burrito | bezlepková kukuřičná tortilla | chlebovník"""),
    (Allergen.PEANUTS, "nudle na pad thai | pad thai rice noodles"),
    (NUTS, "tygří ořech"),
    (FISH, "sushi rýže | rýže na sushi | řasy nori sushi | sushi zázvor | sushi wasabi"),
]


@pytest.mark.parametrize("allergen,names", HOLDS)
def test_a_bought_food_that_holds_it_is_hidden_and_refused(allergen: Allergen, names: str) -> None:
    req = MealPlanRequest(language="Czech", allergens=[allergen])
    assert [name for name in _names(names) if may_be_eaten(name, req)] == []
    assert [name for name in _names(names) if not screen_meals_for_allergens([_dish(name)], [allergen], language="Czech")] == []
    assert [name for name in _names(names) if not edit_warnings(_dish(name), [allergen])] == []


@pytest.mark.parametrize("allergen,names", FREE)
def test_what_only_borrows_the_word_stays(allergen: Allergen, names: str) -> None:
    req = MealPlanRequest(language="Czech", allergens=[allergen])
    assert [name for name in _names(names) if not may_be_eaten(name, req)] == []


@pytest.mark.parametrize("name,english,allergen", [
    ("smetanová omáčka na pizzu", "pizza sauce", MILK), ("jogurtové těsto na pizzu", "pizza dough", MILK), ("strouhaný sýr na pizzu", "topping for pizza", MILK),
    ("anglický muffin s máslem", "English muffin", MILK), ("piškotová směs", "sponge cake mix", EGGS), ("bešamelová omáčka na těstoviny", "pasta sauce", GLUTEN),
])
def test_the_english_name_clears_nothing_it_does_not_say(name: str, english: str, allergen: Allergen) -> None:
    assert screen_meals_for_allergens([_dish(name, english)], [allergen], language="Czech")


@pytest.mark.parametrize("name,english,allergen", [
    ("houbová omáčka (bez mléka)", "mushroom sauce", MILK), ("palačinky (bez vajec)", "pancakes", EGGS), ("bezvaječné palačinky", "eggless pancakes", EGGS),
])
def test_a_label_in_the_food_s_own_name_holds(name: str, english: str, allergen: Allergen) -> None:
    """We write it there ourselves, and the English name goes without."""
    assert not screen_meals_for_allergens([_dish(name, english)], [allergen], language="Czech")


@pytest.mark.parametrize("title,english,allergen", [
    ("Banánové palačinky", "banana pancakes", EGGS), ("Banánové palačinky", "banana pancakes", MILK), ("Kukuřičné vafle", "corn waffles", EGGS),
    ("Avokádové sushi", "avocado sushi", FISH), ("Pizza s rajčaty", "tomato pizza", MILK),
])
def test_a_dish_of_that_name_can_be_cooked_without(title: str, english: str, allergen: Allergen) -> None:
    req = MealPlanRequest(language="Czech", allergens=[allergen])
    assert not _names_excluded_food(title, english, "", req)
    assert may_be_eaten(title, req, dish_name=True) and not may_be_eaten(title, req)
    assert not promised_by_name(_dish("rýže", "rice", title=title), [allergen], language="Czech")


def test_a_corn_tortilla_is_hidden_and_in_a_recipe_labelled() -> None:
    """The soft ones are mostly wheat with some maize."""
    req = MealPlanRequest(language="Czech", allergens=[GLUTEN])
    at_home = "kukuřičná tortilla | kukuricna tortilla | tortilla kukuricna | kukuřičné tortilly | lněná tortilla | dýňová tortilla | rýžová tortilla"
    assert [name for name in _names(at_home) if may_be_eaten(name, req)] == []
    dish = _dish("kukuřičná tortilla", "corn tortilla")
    assert not screen_meals_for_allergens([dish], [GLUTEN], language="Czech")
    label_free_from_products([dish], [GLUTEN], language="Czech", owned=())
    assert dish.ingredients[0].name == "kukuřičná tortilla (bez lepku)"


def test_the_same_for_a_food_somebody_does_not_eat() -> None:
    req = MealPlanRequest(language="Czech", avoid_ingredients=["mléčné výrobky"])
    assert is_avoided("palačinky", req) and not is_avoided("Banánové palačinky", req, dish_name=True)
    for avoided, title in (("mléko", "Palačinky s kokosovým mlékem"), ("máslo", "Palačinky s arašídovým máslem")):
        assert not _names_excluded_food(title, title, "", MealPlanRequest(language="Czech", avoid_ingredients=[avoided]))


def test_a_sentence_speaks_of_the_dish() -> None:
    """The note under "something is missing" goes in as an ingredient."""
    note = "Místo másla použijte olej, ale méně. Palačinky budou křehčí."
    assert edit_warnings(_dish(note), [EGGS])
    assert not edit_warnings(_dish(note), [EGGS], prose=True)
    assert not edit_warnings(_dish("Místo mouky dejte rýži, ale méně."), [Allergen.SESAME])
    said = _dish("The pancakes will be a little thinner.")
    assert foods_off_the_diet([said], [DietType.VEGAN], language="English")
    assert not foods_off_the_diet([said], [DietType.VEGAN], language="English", prose=True)


def test_pasta_sauce_is_not_the_pasta_of_a_step() -> None:
    dish = _dish("pasta sauce", title="Aubergine bake", step="Cook the pasta for 10 minutes and toss it with the sauce.")
    assert screen_meals_for_allergens([dish], [GLUTEN], language="English")


def test_the_phrases_that_only_look_like_the_food_come_first() -> None:
    """``_ready_hit`` counts them off to know which of the others said "without"."""
    for _, others in allergen_screen._CZECH_READY.values():
        assert others[:len(NOT_THE_FOOD_CS)] == allergen_screen._NOT_THE_FOOD_CS
