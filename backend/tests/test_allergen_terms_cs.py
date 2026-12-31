"""The Czech words in the check of a user's own edit (app/core/allergen_terms_cs.py).

Measured against data/nutrition/aliases.csv: each Czech name there belongs to a food
with an English name, so the English screen says what the Czech one should find. A new
alias is checked the day it is added.
"""

import re
import time
import unicodedata
from collections import defaultdict

import pytest

from app.core.allergen_terms_cs import CZECH_TERMS
from app.core.dietary import Allergen
from app.core.meal_types import MealType
from app.core.nutrition_reference import load_reference
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.allergen_screen import edit_warnings, screen_meals_for_allergens

SCREENED = [a for a in Allergen if a != Allergen.SULPHITES]


def _meal(name: str = "rice", steps: list[str] | None = None) -> PlannedMeal:
    return PlannedMeal(
        name="Test",
        meal_type=MealType.MAIN_COURSE,
        ingredients=[IngredientAmount(name=name[:100], quantity_grams=100)],
        steps=steps or [],
    )


def _warned(name: str) -> set[str]:
    return {w.allergen for w in edit_warnings(_meal(name), SCREENED)}


def _english(name: str) -> set[str]:
    """What the English screen alone finds."""
    found = screen_meals_for_allergens([_meal(name)], SCREENED, language=None)
    return {v.allergen.value for v in found}


#: (allergen, Czech names, why the Czech check rightly says nothing)
QUIET = [
    ("eggs", r"^(?!va).*nudle|pappardelle", "this food is an egg noodle, the word does not say so"),
    ("eggs", r"pudink", "Czech pudding is set with starch, the English custard with eggs"),
    ("eggs", r"^(?!brio).*(burger|hot dog)", "one English alias is brioche buns"),
    ("cereals_with_gluten", r"cizrn", "chickpeas; the English food name has 'pea flour'"),
    ("cereals_with_gluten", r"polenta|kukuřičná krupice", "maize, named 'corn semolina'"),
    ("cereals_with_gluten", r"rýžové", "rice, named 'rice vermicelli noodles'"),
    ("cereals_with_gluten", r"bez ?lep", "says it is gluten-free; its food is plain oats"),
    ("cereals_with_gluten", r"\b(ocet|oct)\b", "vinegar; one English alias is malt vinegar"),
    ("cereals_with_gluten", r"chlebíč", "puffed rice or maize, named 'bread'"),
    ("cereals_with_gluten", r"skleněné", "bean starch, named 'vermicelli'"),
    ("cereals_with_gluten", r"sýrová omáčka", "cheese sauce, named 'for risotto or pasta'"),
    ("cereals_with_gluten", r"marinara|omáčka na těstoviny", "tomato sauce; one English alias is 'pasta sauce'"),
    ("cereals_with_gluten", r"nachos", "maize, named 'tortilla chips'"),
    ("cereals_with_gluten", r"špagetová dýně", "a squash, named 'spaghetti'"),
    ("cereals_with_gluten", r"tamari", "brewed without wheat; the English word is quiet too"),
    ("milk", r"^(?!.*kysan).*(rostlinn|s[oó]jov|vegansk)", "a plant drink or soy cream, no milk"),
    ("milk", r"krekry", "one English alias is cream crackers"),
    ("milk", r"tlačenka", "head cheese is meat"),
    ("milk", r"horká čokoláda|kakaový nápoj", "some brands only; one English alias is 'instant hot chocolate'"),
    ("milk", r"čokoládové sušenky", "some brands only; one English alias is 'chocolate chip cookies'"),
    ("milk", r"^(?!brio).*(burger|hot dog)", "brioche buns, as with eggs"),
    ("milk", r"povidla|švestkový džem", "one English alias is plum butter"),
    ("fish", r"olivy plněné (papri|česne)", "one filling of three; the food is named after the anchovy"),
    ("sesame", r"bagel|burger|hot dog", "one English alias has the seeds on it"),
    ("sesame", r"grissini", "the food is named 'without sesame'"),
    ("soybeans", r"rostlinn|vegansk|vegetarián", "does not say which plant; one English alias says 'e.g. soy'"),
    ("soybeans", r"skleněné", "mostly mung bean starch; its food is named 'soy vermicelli'"),
    ("tree_nuts", r"granola|müsli", "the food has nuts, the word does not say so"),
    ("milk", r"^ovesná smetana", "made with plant fat; its food is named 'cream substitute'"),
]

#: (allergen, Czech names, why the Czech check rightly says more)
LOUD = [
    ("cereals_with_gluten", r"knedlík", "dumplings, or what the food is bought for"),
    ("eggs", r"^linecké těsto$", "made with yolks here, the English shortbread is not"),
    ("eggs", r"obalované.*řízky|perník", "baked and breaded with eggs here"),
    ("cereals_with_gluten", r"^(houbová|pepřová) omáčka$", "thickened with flour here"),
    ("cereals_with_gluten", r"^masové kuličky$", "bound with breadcrumbs, as the frozen ones are"),
    ("celery", r"^vegeta$", "celery is on its pack, the powder it is counted as does not say so"),
    ("celery", r"zelenina", "mostly carrot, with parsley root and celeriac"),
    ("cereals_with_gluten", r"^(((světl|tmav)á )?miso|tahini) pasta$", "a paste, but an English dish too"),
    ("milk", r"^rostlinný sýr$", "a cheese made with plant fat can still hold milk protein"),
]


def test_the_czech_names_warn_like_their_english_ones() -> None:
    reference = load_reference()
    english: dict[str, set[str]] = defaultdict(set)
    for alias in reference.aliases.values():
        if alias.lang == "en":
            english[alias.food] |= _english(alias.key)

    unexplained: list[str] = []
    used: set[str] = set()
    checked = 0
    for alias in reference.aliases.values():
        if alias.lang != "cs":
            continue
        checked += 1
        expected = english[alias.food] | _english(reference.foods[alias.food].name)
        found = _warned(alias.key)
        for side, allergens, exceptions in (
            ("misses", expected - found, QUIET),
            ("adds", found - expected, LOUD),
        ):
            for allergen in allergens:
                reasons = [
                    why for which, names, why in exceptions
                    if which == allergen and re.search(names, alias.key)
                ]
                used.update(reasons)
                if not reasons:
                    unexplained.append(f"{alias.key!r} {side} {allergen}")

    assert checked >= 1246
    assert unexplained == []
    # An exception nothing needs any more would hide the next real miss.
    assert used == {why for _, _, why in QUIET + LOUD}


def test_dropping_the_accents_loses_no_warning() -> None:
    for alias in load_reference().aliases.values():
        if alias.lang == "cs":
            bare = "".join(
                c for c in unicodedata.normalize("NFD", alias.key)
                if not unicodedata.combining(c)
            )
            assert _warned(alias.key) <= _warned(bare), alias.key


def test_the_czech_words_do_not_collide_with_english_names() -> None:
    reference = load_reference()
    names = [food.name for food in reference.foods.values()]
    names += [alias.key for alias in reference.aliases.values() if alias.lang == "en"]
    for name in names:
        assert _warned(name.lower()) <= _english(name), name


def test_every_screened_allergen_has_czech_words() -> None:
    # edit_warnings looks each one up, so a missing one would be a 500.
    assert set(CZECH_TERMS) == set(SCREENED)


@pytest.mark.parametrize(
    ("typed", "allergens"),
    [
        # inflected and typed without accents
        ("smetana", "milk"),
        ("trocha smetany", "milk"),
        ("maslo", "milk"),
        ("sýrová omáčka", "milk"),
        ("syrova omacka", "milk"),
        ("strouhaný sýr", "milk"),
        ("parmazánem", "milk"),
        ("kefir", "milk"),
        # still milk for an allergy
        ("bezlaktózová smetana", "milk"),
        ("mléko bez laktózy", "milk"),
        ("neveganský sýr", "milk"),
        ("kokosový jogurt", "milk"),
        ("rostlinná šlehačka", "milk"),
        # what clears one word does not clear the next
        ("kokosové mléko nebo smetana", "milk"),
        ("kokosové nebo kravské mléko", "milk"),
        ("mandlové mléko", "tree_nuts"),
        ("ovesné mléko", "cereals_with_gluten"),
        ("arašídové máslo", "peanuts"),
        ("burské oříšky", "peanuts"),
        ("hladká mouka", "cereals_with_gluten"),
        ("strouhanka", "cereals_with_gluten"),
        ("krupice", "cereals_with_gluten"),
        ("2 rohlíky", "cereals_with_gluten"),
        ("bramborové noky", "cereals_with_gluten"),
        ("žitný chléb", "cereals_with_gluten"),
        ("sójová omáčka", "cereals_with_gluten soybeans"),
        ("vaječné nudle", "cereals_with_gluten eggs"),
        ("vajíčka", "eggs"),
        ("sníh z bílků", "eggs"),
        ("tatarka", "eggs mustard"),
        ("filé z tresky", "fish"),
        ("uzený úhoř", "fish"),
        ("sled", "fish"),
        ("uzenáče", "fish"),
        ("treska tmavá", "fish"),
        ("mazanec", "cereals_with_gluten eggs milk"),
        ("světlý ležák", "cereals_with_gluten"),
        ("obalované filé", "cereals_with_gluten fish"),
        ("kukuřičné vločky", "cereals_with_gluten"),
        ("kukuřičné lupínky", "cereals_with_gluten"),
        ("tzatziki", "milk"),
        ("čokoládová pomazánka", "milk tree_nuts soybeans"),
        ("cizrnová pomazánka", "sesame"),
        ("krabí tyčinky", "cereals_with_gluten crustaceans eggs fish"),
        ("mořské plody", "crustaceans molluscs"),
        ("slávky", "molluscs"),
        ("mušle", "molluscs"),
        ("hrst vlašských ořechů", "tree_nuts"),
        ("kešu", "tree_nuts"),
        ("lískový olej", "tree_nuts"),
        ("bulva celeru", "celery"),
        ("kořenová zelenina", "celery"),
        ("lžička hořčice", "mustard"),
        ("sezamová semínka", "sesame"),
        ("mouka z vlčího bobu", "lupin"),
        ("směs ořechů", "peanuts tree_nuts"),
        ("míchané ořechy", "peanuts tree_nuts"),
        ("solené oříšky", "peanuts tree_nuts"),
        ("bazalkové pesto", "milk tree_nuts"),
        ("nutella", "milk tree_nuts soybeans"),
        ("chléb naan", "cereals_with_gluten milk"),
        ("bílá čokoláda", "milk"),
        ("dresink Caesar", "eggs fish milk"),
        ("čerstvé těstoviny", "cereals_with_gluten eggs"),
        ("ravioly se špenátem", "cereals_with_gluten eggs"),
        ("masové tortellini", "cereals_with_gluten eggs"),
        ("rybí prsty", "cereals_with_gluten fish"),
        ("lékořice", "cereals_with_gluten"),
        ("žlutá kari pasta", "crustaceans"),
        ("kimči", "crustaceans fish"),
        ("XO omáčka", "crustaceans molluscs"),
        ("kecap manis", "cereals_with_gluten soybeans"),
        # the words of the names table: "arašídové oplatky", "sójová omáčka"
        ("Horalky", "cereals_with_gluten peanuts"),
        ("digestive", "cereals_with_gluten"),
        ("pumpernickel", "cereals_with_gluten"),
        ("crabsticks", "cereals_with_gluten crustaceans eggs fish"),
        ("infant formula", "milk"),
        ("kikkoman", "cereals_with_gluten soybeans"),
        ("domácí bábovka", "cereals_with_gluten eggs milk"),
        ("tvarohové koláče", "cereals_with_gluten eggs milk"),
        ("kuřecí nugety", "cereals_with_gluten"),
        ("obalený kuřecí řízek", "cereals_with_gluten eggs"),
        ("smažený vepřový řízek", "cereals_with_gluten eggs"),
        ("cordon bleu", "cereals_with_gluten milk"),
        ("jarní závitky", "cereals_with_gluten"),
        ("tarhoňa", "cereals_with_gluten"),
        ("bramboráky", "cereals_with_gluten"),
        ("pirohy", "cereals_with_gluten"),
        ("maso z krabích klepet", "crustaceans"),
        ("filety z pstruží farmy", "fish"),
        ("mořčák", "fish"),
        ("dorada", "fish"),
        ("uzené šproty", "fish"),
        ("šmakoun", "eggs"),
        ("ajran", "milk"),
        ("emmentaler", "milk"),
        ("zelenina pod svíčkovou", "celery"),
        ("studentská směs", "peanuts tree_nuts"),
        ("veganské mleté", "soybeans"),
        ("hoisin omáčka", "cereals_with_gluten sesame soybeans"),
        ("worcesterová omáčka", "cereals_with_gluten fish"),
        ("ranch dresink", "eggs milk"),
        ("dresink tisíc ostrovů", "eggs"),
        ("medovohořčičný dresink", "mustard"),
        ("omáčka carbonara", "eggs milk"),
        ("hamburgerová omáčka", "eggs mustard"),
        ("zmrzlinový kornout", "cereals_with_gluten milk"),
        ("rybí kořeněné filé", "fish"),
        ("mušle, těstoviny", "cereals_with_gluten molluscs"),
        # an accent sent as a character of its own, as some keyboards do
        (unicodedata.normalize("NFD", "máslo"), "milk"),
    ],
)
def test_a_czech_ingredient_warns(typed: str, allergens: str) -> None:
    assert _warned(typed) == set(allergens.split())


@pytest.mark.parametrize(
    ("step", "allergens"),
    [
        ("Cibuli osmahněte na másle a zalijte smetanou.", "milk"),
        ("Vmichejte zloutky a trochu hladke mouky.", "cereals_with_gluten eggs"),
        ("Potřete máslem veganský chléb.", "cereals_with_gluten milk"),
        ("Potřete veganský chléb máslem.", "cereals_with_gluten milk"),
        ("Maso obalte v trojobalu a podávejte s tatarskou omáčkou.", "cereals_with_gluten eggs"),
        ("Zahustěte mandlovou moukou smetanu.", "milk tree_nuts"),
        ("Do kokosového mléka dejte krevety a arašídové máslo.", "crustaceans peanuts"),
        ("Posypte nasekanými ořechy a strouhaným eidamem.", "milk tree_nuts"),
        ("Nakonec zakápněte sezamovým olejem a sójovou omáčkou.",
         "cereals_with_gluten sesame soybeans"),
        ("Do polévky zavařte nudličky do polévky.", "cereals_with_gluten"),
        # every allergen of one step, not just the first, in English too
        ("Brush with butter and serve with bread.", "cereals_with_gluten milk"),
    ],
)
def test_a_step_warns(step: str, allergens: str) -> None:
    found = edit_warnings(_meal(steps=[step]), SCREENED)
    assert sorted(w.allergen for w in found) == allergens.split()
    assert {(w.source, w.ingredient) for w in found} == {("step", step[:80])}


@pytest.mark.parametrize(
    "typed",
    [
        "kokosové mléko",
        "plnotučné kokosové mléko (400 ml)",
        "rýžové mléko",
        "kakaové máslo",
        "máslová dýně",
        "máslové fazole",
        "rostlinná smetana",
        "veganský strouhaný sýr",
        "veganská mozzarella",
        "syrové maso",
        "cukrový sirup",
        "rýžová mouka",
        "kukuřičná tortilla",
        "nudle skleněné",
        "pohankové krupky",
        "čili vločky",
        "lepkavá rýže",
        "bezlepková hladká mouka",
        "bezlepkové ovesné vločky",
        "chléb (bezlepkový)",
        "těstoviny bez lepku",
        "moučkový cukr",
        "moučné brambory",
        "prášek do pečiva",
        "perníkové koření",
        "rajčatová pasta",
        "kuřecí nudličky",
        "sladká paprika",
        "muškátový oříšek",
        "strouhaného muškátového oříšku",
        "kokos",
        "kokosový ořech",
        "hlíva ústřičná",
        "vinný kámen",
        "rybíz",
        "kapary",
        "rakytník",
        "krabička kypřicího prášku",
        "bramborové lupínky",
        "tamarindová pasta",
        "krabice rajčat",
        "brambory (na bramboráky)",
        "bramboračka",
        "hovězí závitky",
        "přírodní kuřecí řízek",
        "kyselé zelí",
        "veganská majonéza bez vajec",
        "vejčitá rajčata",
        "hrachový protein bez sóji",
        "koření na ryby",
        "koření na těstoviny",
        "bezlepkové pláty na lasagne",
        # steps
        "Vařte do změknutí, ovšem sledujte teplotu a míchejte.",
        "Opečte dokřupava a podávejte křupavé, s křoupavou zeleninou.",
        "Přilijte šálek vody a snižte plamen, vařte bez smetany.",
    ],
)
def test_a_lookalike_does_not_warn(typed: str) -> None:
    assert _warned(typed) == set()


def test_an_english_step_with_lookalikes_does_not_warn() -> None:
    step = "Toast the cumin, then strain through muslin."
    assert edit_warnings(_meal(steps=[step]), SCREENED) == []


def test_one_warning_when_both_lists_find_it() -> None:
    assert len(edit_warnings(_meal("cottage sýr, feta, cream"), [Allergen.MILK])) == 1


@pytest.mark.parametrize("word", ["sýr", "mléko", "vejce", "ořech", "mouka", "veganský", "bez"])
def test_a_word_repeated_does_not_hold_the_server_up(word: str) -> None:
    """A name typed as "sýr sýr sýr" to its limit of 100 characters took minutes."""
    started = time.process_time()
    _warned((f"{word} " * 50)[:100])
    assert time.process_time() - started < 2


def test_up_to_four_foods_without_milk_are_clear() -> None:
    assert "milk" not in _warned("sýr máslo bez mléka")
    assert "milk" not in _warned("sýr máslo smetana jogurt bez mléka")
    assert "milk" in _warned("tvaroh sýr máslo smetana jogurt bez mléka")
    assert "milk" in _warned("sýr máslo")
