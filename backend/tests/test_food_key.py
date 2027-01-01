"""One shopping-list line per food: app/core/food_key.py and what adds up,
leaves off and takes from the fridge by it.

Most cases here say what must NOT be one line. Two lines for one food are a
nuisance; one line for two foods buys the wrong thing.
"""
import itertools
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta

import pytest

from app.core.dietary import Allergen
from app.core.food_key import _ALSO, _ANY_OF, _ONE_LINE, does_as_well, food_key, is_water, own_key
from app.core.meal_types import MealType
from app.core.nutrition_reference import Alias, load_reference
from app.models.plan_models import IngredientAmount, PlannedMeal, SingleDayResponse, StockItemDTO
from app.services.allergen_screen import edit_warnings
from app.services.fridge_service import (
    allocate_fifo,
    group_and_sort_fridge,
    merge_into_fridge_buckets,
)
from app.utils import compute_shopping_list_from_plan, subtract_used_from_fridge

TODAY = datetime.now(UTC).date()
STAPLES = frozenset({
    "sůl", "černý pepř", "řepkový olej", "olivový olej", "mletá sladká paprika", "kmín", "cukr", "ocet",
})
# Every ingredient name of five real week plans (synthetic requests, Dec 2026).
# Three had duplicate lines, every list had staples on it, four had water.
PLANS = [
    "batáty; brambory; cibule; cizrna; cuketa; drcený kmín; dušená šunka; hovězí zadní; hrášek; jablko; "
    "jarní cibulka; jáhly; kuřecí prsa; kuřecí stehno; kuřecí stehno bez kosti; majeránka; med; mletá skořice; "
    "mletá sladká paprika; mletý kmín; mletý černý pepř; mléko; mrkev; máslo; olivový olej; petržel; pohanka; "
    "rajčata; rajče; rýže; salátová okurka; slanina; slunečnicový olej; sušená majoránka; sušený rozmarýn; "
    "sýr lučina; sůl; tvaroh; tvrdý sýr; vejce; vepřová pečeně; voda; vývar; zeleninový vývar; čerstvé žampiony; "
    "čerstvý špenát; červená paprika; červená čočka; česnek; řepkový olej; žampiony; žervé",
    "bezlepkové těstoviny; cibule; cizrna; cizrna konzervovaná; drcený kmín; filé z tresky; jablko; kmín; "
    "kukuřičná krupice na polentu; kukuřičná polenta; kysané zelí; med; mletá skořice; mletá sladká paprika; "
    "mletý kadeřávek; mletý kmín; mletý černý pepř; mléko; mrkev; máslo; octový nálev; olej řepkový; pepř mletý; "
    "petržel; pohanka; polenta; skořice; slanina; slunečnicový olej; sušená majoránka; sůl; tvrdý sýr; vejce; "
    "vepřová šunka; voda; včelí med; česnek; čočka; řapíkatý celer; řepkový olej",
    "bramborové gnocchi bez lepku; brambory; celer; cibule; cizrna; cizrna v konzervě; cizrna v plechovce; cuketa; "
    "drcená rajčata v plechovce; eidam; filet z lososa; filet z tresky; gouda sýr; jablko; jarní cibulka; "
    "jemný tvaroh; jáhly; kukuřičná krupice; med; mletá skořice; mletá sladká paprika; mletý kmín; "
    "mletý černý pepř; mléko; mrkev; máslo; měkký tvaroh ve vaničce; olivový olej; petržel; petrželová nať; "
    "rajčata; rýže; salátová okurka; skořice; smetana ke šlehání; sušené bílé fazole; sušený česnek; sýr gouda; "
    "sůl; tvaroh; tvrdý sýr; vejce; vlašské ořechy; voda; vývar zeleninový; zakysaná smetana; zeleninový vývar; "
    "černý pepř; čerstvá pažitka; čerstvá petržel; čerstvé žampiony; čerstvý špenát; červená čočka; "
    "červená řepa; česnek; řepkový olej; římský kmín; žampiony",
    "bezlepková mouka; bezlepkové těstoviny; brambory; citronová šťáva; cizrna sterilovaná; cukr; jablko; "
    "jarní cibulka; kořenová zelenina; kuřecí prsa; majonéza; majoránka; mletá skořice; mletý černý pepř; mléko; "
    "mrkev; máslo; petržel; plnotučná hořčice; rajče; rýže; sušené houby; sůl; vejce; vývar; česnek; řepkový olej",
    "banán; brambory; cibule; drcený kmín; jahody; kuřecí prsa; kvalitní šunka; kysané zelí; med; mletý černý pepř; "
    "mléko; máslo; rýžová mouka; slanina; sušená majoránka; sádlo; sůl; tvaroh; vejce; vepřová plec; voda; česnek; "
    "řepkový olej",
]
# The line each of those plans merges, and nothing else.
MERGED: list[list[set[str]]] = [
    [{"rajčata", "rajče"}, {"žampiony", "čerstvé žampiony"}, {"majeránka", "sušená majoránka"}, {"sýr lučina", "žervé"}],
    [{"med", "včelí med"}, {"skořice", "mletá skořice"}, {"polenta", "kukuřičná polenta"}],
    [{"cizrna v konzervě", "cizrna v plechovce"}, {"gouda sýr", "sýr gouda"}, {"skořice", "mletá skořice"},
     {"petrželová nať", "čerstvá petržel"}, {"vývar zeleninový", "zeleninový vývar"},
     {"žampiony", "čerstvé žampiony"}],
    [],
    [],
]


def _meal(*ingredients: tuple[str, float] | tuple[str, float, str]) -> PlannedMeal:
    return PlannedMeal(
        name="Meal", meal_type=MealType.LIGHT_LUNCH, steps=["Cook"],
        ingredients=[
            IngredientAmount(name=i[0], quantity_grams=i[1], name_en=i[2] if len(i) == 3 else None)
            for i in ingredients
        ],
    )


def _list(meals: list[PlannedMeal], fridge: list[StockItemDTO] | None = None,
          staples: frozenset[str] | None = None) -> dict[str, float]:
    items = compute_shopping_list_from_plan([SingleDayResponse(meals=[m]) for m in meals], fridge or [], staples)
    return {i.name: i.quantity_grams for i in items}


class TestRealPlans:
    @pytest.mark.parametrize(("names", "merged"), list(zip(PLANS, MERGED, strict=True)))
    def test_one_line_per_food_and_no_staple_or_water(self, names: str, merged: list[set[str]]) -> None:
        groups: dict[str, set[str]] = defaultdict(set)
        for name in names.split("; "):
            groups[food_key(name)].add(name)
        staples = {food_key(s) for s in STAPLES}
        bought = {k: v for k, v in groups.items() if staples.isdisjoint((k, *does_as_well(k))) and v != {"voda"}}
        assert sorted(map(sorted, (v for v in bought.values() if len(v) > 1))) == sorted(map(sorted, merged))

        on_list = _list([_meal((n, 10)) for n in names.split("; ")], staples=STAPLES)
        assert len(on_list) == len(bought)
        assert not {n for n in on_list if "pepř" in n or n in {"voda", "drcený kmín", "mletý kmín", "olej řepkový"}}
        assert sum(on_list.values()) == 10 * sum(map(len, bought.values()))


class TestOneFood:
    @pytest.mark.parametrize("names", [
        ("rajče", "rajčata", "Rajčata", "čerstvá rajčata"),
        ("černý pepř", "mletý černý pepř", "pepř mletý", "pepř černý mletý", "black pepper", "ground black pepper"),
        ("kmín", "drcený kmín", "mletý kmín", "kmín mletý"),
        ("řepkový olej", "olej řepkový"),
        ("vejce", "vajíčka", "eggs", "egg", "vejce (na potření)"),
        ("cizrna v konzervě", "cizrna v plechovce", "konzervovaná cizrna", "cizrna sterilovaná", "cizrna z konzervy"),
        ("smetana ke šlehání", "smetana 33%"),
        ("fresh mushrooms", "mushrooms", "mushroom"),
        ("tomato", "tomatoes", "fresh tomatoes"),
        ("red bell pepper", "red bell peppers", "red peppers"),
        ("česnek", "česneku", "garlic", "minced garlic"),
        ("majoránka", "majeránka", "sušená majoránka"),
        ("celý černý pepř", "mletý černý pepř"),
        ("cabbage", "green cabbage", "shredded cabbage", "bílé zelí", "hlávkové zelí"),
        ("cheddar", "cheddar cheese"),
        ("hrách", "sušený hrách"),
        ("tortilla", "pšeničná tortilla"),
        ("mléko", "polotučné mléko", "kravské mléko", "milk", "semi-skimmed milk"),
        ("tvaroh", "polotučný tvaroh"),
        ("olivový olej", "extra panenský olivový olej", "olive oil", "extra virgin olive oil"),
        ("mozzarella", "mini mozzarella"),
        ("parmazán", "strouhaný parmazán", "parmigiano reggiano"),
        ("kečup", "jemný kečup", "ketchup"),
        ("lilek", "baklažán"),
        ("pór", "pórek", "pórku", "leek", "leeks"),
        ("mrkev", "karotka", "baby karotka"),
        ("spaghetti", "dried spaghetti"),
        ("penne", "suché penne", "dry penne"),
        ("mleté vepřové a hovězí maso", "mleté maso (směs hovězího a vepřového)", "mletá směs", "směs mletého masa",
         "mleté maso mix", "míchané mleté maso", "mletá směs hovězího a vepřového masa"),
        ("ground pork and beef", "minced beef and pork", "minced meat (beef and pork mix)", "mixed ground meat"),
        ("mleté hovězí maso", "mletého hovězího masa"),
        # Rows of data/names/shelf.csv.
        ("hořčice", "plnotučná hořčice"),
        ("rajčata v konzervě", "drcená rajčata", "loupaná rajčata", "krájená rajčata ve vlastní šťávě",
         "canned tomatoes", "tinned plum tomatoes"),
        ("šunka", "dušená šunka", "vepřová šunka", "cooked ham"),
        ("sušená šunka", "prosciutto", "jamón serrano"),
        ("čerstvý sýr", "sýr lučina", "žervé", "philadelphia"),
    ])
    def test_spellings_share_a_key(self, names: tuple[str, ...]) -> None:
        assert len({food_key(n) for n in names}) == 1, {n: food_key(n) for n in names}

    @pytest.mark.parametrize("names", [
        ("hladká mouka", "polohrubá mouka", "hrubá mouka", "mouka", "rýžová mouka", "celozrnná mouka"),
        ("celer", "řapíkatý celer"),
        ("bulvový celer", "řapíkatý celer"),
        ("hořčice", "dijonská hořčice", "hrubozrnná hořčice"),
        ("cibule", "červená cibule", "jarní cibulka"),
        ("houby", "sušené houby", "čerstvé houby"),
        ("smetana ke šlehání", "zakysaná smetana", "smetana", "smetana na vaření"),
        ("mléko", "kokosové mléko", "plnotučné mléko", "mandlové mléko"),
        ("rajčata", "drcená rajčata v konzervě", "cherry rajčata", "sušená rajčata", "rajčatový protlak"),
        ("tomatoes", "chopped tomatoes", "canned tomatoes", "sun-dried tomatoes", "tomato paste"),
        ("cizrna", "cizrna v konzervě"),
        ("zázvor", "mletý zázvor"),
        ("ginger", "ground ginger"),
        ("česnek", "sušený česnek"),
        ("garlic", "garlic powder"),
        ("čerstvá bazalka", "sušená bazalka"),
        ("pepper", "peppers"),
        ("paprika", "mletá paprika"),
        ("petržel", "petrželová nať"),
        ("kmín", "římský kmín"),
        ("těstoviny", "čerstvé těstoviny", "bezlepkové těstoviny"),
        ("pasta", "fresh pasta", "paste"),
        ("spaghetti", "fresh spaghetti"),
        ("špagety", "čerstvé špagety"),
        ("fettuccine", "fresh fettuccine"),
        ("pláty na lasagne", "čerstvé pláty na lasagne"),
        ("pork", "leek"),  # "pórek" without its ending
        ("celery", "celer"),
        ("noodles", "wheat noodles"),
        ("sladká paprika", "mletá sladká paprika"),
        ("brambory", "sladké brambory", "vařené brambory", "brambory na vaření"),
        ("hovězí maso", "mleté hovězí maso"),
        ("droždí", "sušené droždí"),
        ("fazole", "bílé fazole", "fazolky"),
        ("kukuřice", "kukuřičná krupice", "kukuřičná mouka"),
        ("kořen", "koření"),
        ("eidam", "strouhaný eidam", "uzený eidam"),
        ("bread", "sliced bread"),
        ("šunka", "sušená šunka", "krůtí šunka"),
        ("chléb", "toustový chléb", "celozrnný toustový chléb", "kváskový chléb", "pita chléb"),
        ("losos", "uzený losos"),
        ("jogurt", "řecký jogurt"),
        ("tvaroh", "tučný tvaroh", "měkký tvaroh", "tvaroh na strouhání"),
        ("cukr", "třtinový cukr", "moučkový cukr"),
        ("turkey breast", "sliced turkey breast"),  # raw, and sold cooked
        ("mleté maso", "mleté hovězí maso", "mleté vepřové maso", "mletá směs", "mleté kuřecí maso"),
        ("směs koření", "mleté maso", "koření na mleté maso"),
        # the figures of one food, and something else to buy (_APART)
        ("mrkev", "kořenová zelenina"),
        ("carrot", "root vegetables"),
        ("bílé zelí", "špičaté zelí"),
        ("broccoli", "tenderstem broccoli"),
        ("nutmeg", "mace"),
        ("kečup", "ostrý kečup"),
        ("olej", "chilli olej", "česnekový olej", "dýňový olej"),
        ("vegetable oil", "chili oil", "truffle oil"),
        ("bílý jogurt", "bílý jogurt bez laktózy"),
        ("sour cream", "lactose-free sour cream"),
        ("mozzarella", "mozzarella bez laktózy"),
        ("sušená cibule", "cibulový prášek"),
        ("sójová omáčka", "bezlepková sójová omáčka"),
    ])
    def test_different_purchases_never_share_one(self, names: tuple[str, ...]) -> None:
        for a, b in itertools.combinations(names, 2):
            assert food_key(a) != food_key(b), (a, b)

    def test_merged_names_are_one_food_of_the_table(self) -> None:
        """Over every name the nutrition table holds, Czech and English, before
        the table of food names joins more (test_shelf_names.py). Five groups
        cross two of its foods: a raw beef roast and cooked roast beef, the
        same words; tinned diced tomatoes, filed under two; "halibut", in Czech
        shops the fatter Greenland one; and "paprika", one
        string for the Czech vegetable and the English spice."""
        groups: dict[str, list[Alias]] = defaultdict(list)
        for alias in load_reference().aliases.values():
            groups[own_key(alias.key)].append(alias)
        crossing = [sorted({a.key for a in group}) for group in groups.values() if len({a.food for a in group}) > 1]
        assert sorted(crossing) == [
            ["beef roast", "roast beef"],
            ["canned diced tomatoes", "diced tomatoes canned"],
            ["halibut"],
            ["konzervovaná krájená rajčata", "krájená rajčata v konzervě", "krájená rajčata v plechovce",
             "krájená rajčata z konzervy", "krájená rajčata z plechovky"],
            ["paprika", "papriky"],
        ]
        assert sum(len(g) > 1 for g in groups.values()) > 250  # not a blind pass

    def test_an_unknown_or_empty_name_keeps_its_own_key(self) -> None:
        assert len({food_key(n) for n in ("Zmrzlina Xyz", "zmrzlina", "%", "(na x)", "")}) == 5


class TestShoppingList:
    def test_the_line_is_named_by_the_spelling_most_of_it_is_needed_under(self) -> None:
        assert _list([_meal(("Rajče", 100)), _meal(("rajčata", 150)), _meal(("rajče", 20))]) == {"rajčata": 270}
        assert _list([_meal(("rajče", 100)), _meal(("rajčata", 100))]) == {"rajče": 200}

    def test_the_fridges_spelling_comes_first_and_its_food_counts(self) -> None:
        fridge = [StockItemDTO(name="Rajčata sušená", quantity_grams=500), StockItemDTO(name="Rajčata", quantity_grams=60)]
        assert _list([_meal(("rajče", 100))], fridge) == {"Rajčata": 40}

    def test_staples_are_known_in_any_spelling(self) -> None:
        meal = _meal(("mletý černý pepř", 5), ("olej řepkový", 50), ("červená cibule", 80), ("pórek", 80))
        assert _list([meal], staples=frozenset({"černý pepř", "řepkový olej", "cibule"})) == {"pórek": 80}

    def test_pieces_survive_a_merge_only_when_the_meals_agree_what_it_is(self) -> None:
        def canonical(*pairs: tuple[str, str | None]) -> str | None:
            meals = [
                PlannedMeal(name="m", meal_type=MealType.LIGHT_LUNCH, steps=["Cook"], ingredients=[
                    IngredientAmount(name=name, quantity_grams=60, canonical_name=canon)])
                for name, canon in pairs
            ]
            [item] = compute_shopping_list_from_plan([SingleDayResponse(meals=meals)], [])
            return item.canonical_name

        assert canonical(("vejce", "egg"), ("vajíčka", "egg")) == "egg"
        # One meal without the key does not turn the line into grams; of a food we do not know, it does.
        assert canonical(("vejce", "egg"), ("vajíčka", None)) == "egg"
        assert canonical(("kiwano", "kiwano"), ("kiwano", None)) is None

    @pytest.mark.parametrize("name", [
        "voda", "Voda", "studená voda", "voda na rýži", "vroucí voda", "water", "cold water", "water for the rice",
    ])
    def test_nobody_buys_water(self, name: str) -> None:
        assert _list([_meal((name, 1400), ("rýže", 200))]) == {"rýže": 200}

    def test_the_english_name_tells_water_only_where_the_table_has_no_answer(self) -> None:
        assert is_water("Wasser", "water")
        assert not is_water("mléko", "water")  # a wrong translation must not lose the milk
        assert not is_water("kokosová voda", "coconut water")
        assert not is_water("perlivá voda", "sparkling water")


class TestFridge:
    def test_a_recipe_takes_food_kept_under_another_spelling(self) -> None:
        fridge = group_and_sort_fridge([
            StockItemDTO(name="Rajčata", quantity_grams=150), StockItemDTO(name="sušená rajčata", quantity_grams=500),
        ])
        taken = allocate_fifo(fridge, [IngredientAmount(name="rajče", quantity_grams=200)])
        assert [(b.name, b.quantity_grams) for b in taken] == [("Rajčata", 150)]

    def test_two_rows_of_one_food_share_what_is_used(self) -> None:
        fridge = [StockItemDTO(name="rajče", quantity_grams=100), StockItemDTO(name="rajčata", quantity_grams=100)]
        left = subtract_used_from_fridge(fridge, [_meal(("rajčata", 150))])
        assert [(i.name, i.quantity_grams) for i in left] == [("rajčata", 50)]

    def test_the_fridge_itself_keeps_the_rows_the_user_typed(self) -> None:
        # The frontend foretells a merge by the exact name.
        rows = merge_into_fridge_buckets(
            [StockItemDTO(name="rajče", quantity_grams=100)], [StockItemDTO(name="rajčata", quantity_grams=100)]
        )
        assert [r.name for r in rows] == ["rajče", "rajčata"]


def _stock(**grams: float) -> list[StockItemDTO]:
    return [StockItemDTO(name=name.replace("_", " "), quantity_grams=g) for name, g in grams.items()]


class TestWhatDoesAsWell:
    @pytest.mark.parametrize(("asked", "at_home"), [
        ("tvrdý sýr", "parmazán"), ("polotvrdý sýr", "eidam"), ("polotvrdý sýr", "gouda"),
        ("strouhaný sýr", "eidam"), ("strouhaný sýr", "parmazán"), ("strouhaný eidam", "eidam"),
        ("loupaná rajčata v plechovce", "krájená rajčata v konzervě"), ("drcená rajčata", "konzervovaná rajčata"),
        ("canned diced tomatoes", "tinned whole tomatoes"), ("dušená šunka", "šunka"), ("šunka", "šunka od kosti"),
        ("olivy", "černé olivy"), ("olivy", "zelené olivy bez pecky"), ("těstoviny", "penne"), ("penne", "těstoviny penne"),
        ("eidam", "eidam 30 %"), ("polotvrdý sýr", "Eidam 30%"), ("parmazán", "gran moravia"), ("gran moravia", "parmazán"), ("strouhaný čedar", "čedar"),
        ("rajčata v konzervě", "krájená rajčata ve vlastní šťávě"), ("sýr", "gouda"), ("chléb", "kváskový chléb"), ("listový salát", "ledový salát"),
        ("mleté maso", "mleté vepřové a hovězí maso"), ("mleté maso", "mleté hovězí maso"), ("minced meat", "ground beef"),
        ("eidam", "gouda"), ("těstoviny", "celozrnné těstoviny"), ("jasmínová rýže", "rýže"), ("pšeničná mouka", "hladká mouka"),
        ("rostlinný olej", "slunečnicový olej"), ("plnotučné mléko", "mléko"), ("kuřecí vývar", "zeleninový vývar"), ("citronová šťáva", "citron"),
        ("smetana na vaření", "smetana ke šlehání"), ("all-purpose flour", "flour"), ("bread slice", "white bread"), ("sunflower oil", "vegetable oil"),
        ("mixed salad greens", "lettuce"), ("mixed berries", "strawberries"),
    ])
    def test_nobody_buys_it_and_the_cook_takes_it(self, asked: str, at_home: str) -> None:
        fridge = [StockItemDTO(name=at_home, quantity_grams=200)]
        assert _list([_meal((asked, 150))], fridge) == {}
        assert [(b.name, b.quantity_grams) for b in allocate_fifo(
            group_and_sort_fridge(fridge), [IngredientAmount(name=asked, quantity_grams=150)]
        )] == [(at_home, 150)]
        assert [(i.name, i.quantity_grams) for i in subtract_used_from_fridge(fridge, [_meal((asked, 150))])] == [(at_home, 50)]

    @pytest.mark.parametrize(("asked", "at_home"), [
        ("tvrdý sýr", "eidam"), ("tvrdý sýr", "gouda"), ("polotvrdý sýr", "parmazán"),
        ("eidam", "polotvrdý sýr"), ("černé olivy", "zelené olivy"), ("penne", "špagety"),
        ("rajčata", "rajčata v konzervě"), ("rajčata v konzervě", "rajčata"), ("krájená rajčata", "rajčata"),
        ("šunka", "sušená šunka"), ("šunka", "krůtí šunka"), ("chléb", "toustový chléb"), ("rýže", "kulatozrnná rýže"),
        ("bezlepkové těstoviny", "penne"), ("těstoviny", "tagliatelle"), ("parmazán", "ementál"), ("tvrdý sýr", "veganský sýr"), ("tvrdý sýr", "uzený sýr"),
        ("smetana", "zakysaná smetana"),
        ("mleté hovězí maso", "mleté vepřové a hovězí maso"), ("mleté hovězí maso", "mleté maso"), ("mleté maso", "mleté kuřecí maso"),
        ("hrubá mouka", "hladká mouka"), ("bezlepková mouka", "hladká mouka"), ("self-raising flour", "flour"), ("mandlové mléko", "mléko"),
        ("almond milk", "soy milk"), ("vývar", "kuřecí vývar"), ("zeleninový vývar", "hovězí vývar"), ("smetana ke šlehání", "smetana na vaření"),
        ("greek yogurt", "plain yogurt"), ("whole milk", "skimmed milk"), ("walnuts", "pecans"), ("krůtí prsa", "kuřecí prsa"), ("máslo", "margarín"),
    ])
    def test_what_does_not(self, asked: str, at_home: str) -> None:
        assert _list([_meal((asked, 150))], [StockItemDTO(name=at_home, quantity_grams=200)]) == {asked: 150}

    def test_an_open_pack_goes_first_then_the_food_itself(self) -> None:
        def took(asked: str, *fridge: StockItemDTO) -> list[tuple[str, float]]:
            by_name = group_and_sort_fridge(list(fridge), past_last=TODAY)
            taken = allocate_fifo(by_name, [IngredientAmount(name=asked, quantity_grams=150)], day=TODAY)
            return [(b.name, b.quantity_grams) for b in taken]

        def row(name: str, grams: float, days: int = 30, opened: date | None = None) -> StockItemDTO:
            return StockItemDTO(
                name=name, quantity_grams=grams, expiration_date=TODAY + timedelta(days=days), opened_on=opened
            )

        assert took("olivy", row("olivy", 200, 5), row("černé olivy", 100, opened=TODAY)) == [("černé olivy", 100), ("olivy", 50)]
        assert took("polotvrdý sýr", row("eidam", 200, 5), row("gouda", 200, opened=TODAY)) == [("gouda", 150)]
        # Good Parmesan before the hard cheese past its date, which goes last.
        assert took("tvrdý sýr", row("tvrdý sýr", 200, -9), row("parmazán", 100)) == [("parmazán", 100), ("tvrdý sýr", 50)]
        # Nobody counts on another food past its date.
        assert took("polotvrdý sýr", row("eidam", 200, -9)) == []
        # Edam is what a pizza gets grated, whichever goes off first.
        assert took("strouhaný sýr", row("parmazán", 200, 5), row("eidam", 200)) == [("eidam", 150)]

    def test_what_another_recipe_asks_for_by_name_stays(self) -> None:
        fridge = [StockItemDTO(name="parmazán", quantity_grams=120)]
        asked = [IngredientAmount(name="tvrdý sýr", quantity_grams=100)]
        parmesan = food_key("parmazán")
        for spoken_for, taken in ((0.0, 100), (50.0, 70), (100.0, 20), (500.0, 0)):
            used = allocate_fifo(group_and_sort_fridge(fridge), asked, spoken_for={parmesan: spoken_for})
            assert sum(b.quantity_grams for b in used) == pytest.approx(taken)
        # This recipe too, whichever line comes first.
        used = allocate_fifo(
            group_and_sort_fridge(fridge), [*asked, IngredientAmount(name="strouhaný parmazán", quantity_grams=100)]
        )
        assert [b.quantity_grams for b in used] == pytest.approx([20, 100])
        # But not twice: what this recipe took by name is no longer spoken for.
        used = allocate_fifo(
            group_and_sort_fridge([StockItemDTO(name="parmazán", quantity_grams=200)]),
            [IngredientAmount(name="parmazán", quantity_grams=100), *asked],
        )
        assert [b.quantity_grams for b in used] == pytest.approx([100, 100])
        # Over all its rows together.
        two = [StockItemDTO(name="parmazán", quantity_grams=60), StockItemDTO(name="parmazán", quantity_grams=60)]
        used = allocate_fifo(group_and_sort_fridge(two), asked, spoken_for={parmesan: 50.0})
        assert sum(b.quantity_grams for b in used) == pytest.approx(70)

    def test_the_food_itself_goes_first_and_the_rest_fills_up(self) -> None:
        fridge = _stock(gouda=200, polotvrdý_sýr=50, eidam=60)
        taken = allocate_fifo(group_and_sort_fridge(fridge), [IngredientAmount(name="polotvrdý sýr", quantity_grams=150)])
        assert [(b.name, b.quantity_grams) for b in taken] == [("polotvrdý sýr", 50), ("eidam", 60), ("gouda", 40)]

    def test_only_what_no_recipe_asks_for_by_name_stands_in(self) -> None:
        meals = [_meal(("polotvrdý sýr", 100)), _meal(("eidam", 150))]
        assert _list(meals, _stock(eidam=200)) == {"polotvrdý sýr": 50}
        assert _list(meals, _stock(eidam=100)) == {"polotvrdý sýr": 100, "eidam": 50}
        # Nor is more of it taken than the recipe needs.
        left = subtract_used_from_fridge(_stock(eidam=100, gouda=100), meals[:1] + [_meal(("polotvrdý sýr", 50))])
        assert sum(i.quantity_grams for i in left) == 50
        # One spare piece is not counted for two foods.
        assert _list([_meal(("polotvrdý sýr", 100), ("strouhaný eidam", 100))], _stock(eidam=150)) == {"strouhaný eidam": 50}

    def test_it_never_brings_an_allergen_the_recipe_did_not_have(self) -> None:
        pairs = [(a, b) for asked, others in (*((g, g) for g in _ANY_OF), *_ALSO) for a in asked for b in others]
        assert len(pairs) > 300
        # As a typed name is read: in Czech and in English.
        read = {name: {w.allergen for w in edit_warnings(_meal((name, 100)), list(Allergen))} for pair in pairs for name in pair}
        assert [(a, b) for a, b in pairs if not read[b] <= read[a]] == []
        assert read["eidam"] == {Allergen.MILK}

    def test_one_purchase_is_one_line(self) -> None:
        meals = [_meal(("rostlinný olej", 30), ("citronová šťáva", 40)), _meal(("slunečnicový olej", 20), ("řepkový olej", 50)), _meal(("citron", 60))]
        assert _list(meals) == {"slunečnicový olej": 100, "citron": 100}
        # What is at home under either name is taken off, and a whole lemon is no bottle of juice.
        assert _list(meals, _stock(řepkový_olej=60, citronová_šťáva=40)) == {"slunečnicový olej": 40, "citron": 60}
        # Bought as the list says, nothing is missing for any of the three.
        assert _list(meals, _stock(slunečnicový_olej=100, citron=100)) == {}
        assert _list([_meal(("cibule", 100), ("rajčata", 200)), _meal(("červená cibule", 50), ("cherry rajčata", 100))]) == {
            "cibule": 100, "rajčata": 200, "červená cibule": 50, "cherry rajčata": 100,
        }

    def test_the_name_on_a_line_does_for_the_names_it_stands_for(self) -> None:
        groups = [list(dict.fromkeys(map(food_key, group))) for group in _ONE_LINE]
        assert sorted(key for group in groups for key in group) == sorted({key for group in groups for key in group})
        assert [(first, later) for g in groups for n, first in enumerate(g) for later in g[n + 1:] if first not in does_as_well(later)] == []

    def test_the_table_is_of_different_foods(self) -> None:
        assert food_key("eidam") in does_as_well(food_key("polotvrdý sýr"))
        assert food_key("eidam") not in does_as_well(food_key("eidam"))
        assert does_as_well(food_key("kuřecí prsa")) == ()
