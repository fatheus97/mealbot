"""One shopping-list line per food: app/core/food_key.py and what adds up,
leaves off and takes from the fridge by it.

Most cases here say what must NOT be one line. Two lines for one food are a
nuisance; one line for two foods buys the wrong thing.
"""
import itertools
from collections import defaultdict

import pytest

from app.core.food_key import food_key, is_water
from app.core.meal_types import MealType
from app.core.nutrition_reference import Alias, load_reference
from app.models.plan_models import IngredientAmount, PlannedMeal, SingleDayResponse, StockItemDTO
from app.services.fridge_service import (
    allocate_fifo,
    group_and_sort_fridge,
    merge_into_fridge_buckets,
)
from app.utils import compute_shopping_list_from_plan, subtract_used_from_fridge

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
    [{"rajčata", "rajče"}, {"žampiony", "čerstvé žampiony"}, {"majeránka", "sušená majoránka"}],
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
        bought = {k: v for k, v in groups.items() if k not in staples and v != {"voda"}}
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
        ("pór", "pórek"),
        ("mrkev", "karotka", "baby karotka"),
    ])
    def test_spellings_share_a_key(self, names: tuple[str, ...]) -> None:
        assert len({food_key(n) for n in names}) == 1, {n: food_key(n) for n in names}

    @pytest.mark.parametrize("names", [
        ("hladká mouka", "polohrubá mouka", "hrubá mouka", "mouka", "rýžová mouka", "celozrnná mouka"),
        ("celer", "řapíkatý celer"),
        ("bulvový celer", "řapíkatý celer"),
        ("hořčice", "plnotučná hořčice", "dijonská hořčice"),
        ("cibule", "červená cibule", "jarní cibulka"),
        ("houby", "sušené houby", "čerstvé houby"),
        ("smetana ke šlehání", "zakysaná smetana", "smetana", "smetana na vaření"),
        ("mléko", "kokosové mléko", "plnotučné mléko", "mandlové mléko"),
        ("rajčata", "drcená rajčata", "drcená rajčata v konzervě", "cherry rajčata", "sušená rajčata",
         "loupaná rajčata", "krájená rajčata"),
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
        ("šunka", "dušená šunka", "vepřová šunka", "sušená šunka", "prosciutto", "jamón serrano"),
        ("chléb", "toustový chléb", "celozrnný toustový chléb", "kváskový chléb", "pita chléb"),
        ("losos", "uzený losos"),
        ("jogurt", "řecký jogurt"),
        ("tvaroh", "tučný tvaroh", "měkký tvaroh", "tvaroh na strouhání"),
        ("cukr", "třtinový cukr", "moučkový cukr"),
        ("turkey breast", "sliced turkey breast"),  # raw, and sold cooked
    ])
    def test_different_purchases_never_share_one(self, names: tuple[str, ...]) -> None:
        for a, b in itertools.combinations(names, 2):
            assert food_key(a) != food_key(b), (a, b)

    def test_merged_names_are_one_food_of_the_table(self) -> None:
        """Over every name the table holds, Czech and English. Four groups
        cross two of its foods: a raw beef roast and cooked roast beef, the
        same words; tinned diced tomatoes, filed under two; and "paprika", one
        string for the Czech vegetable and the English spice."""
        groups: dict[str, list[Alias]] = defaultdict(list)
        for alias in load_reference().aliases.values():
            groups[food_key(alias.key)].append(alias)
        crossing = [sorted({a.key for a in group}) for group in groups.values() if len({a.food for a in group}) > 1]
        assert sorted(crossing) == [
            ["beef roast", "roast beef"],
            ["canned diced tomatoes", "diced tomatoes canned"],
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
        fridge = [StockItemDTO(name="Rajčata cherry", quantity_grams=500), StockItemDTO(name="Rajčata", quantity_grams=60)]
        assert _list([_meal(("rajče", 100))], fridge) == {"Rajčata": 40}

    def test_staples_are_known_in_any_spelling(self) -> None:
        meal = _meal(("mletý černý pepř", 5), ("olej řepkový", 50), ("červená cibule", 80))
        assert _list([meal], staples=frozenset({"černý pepř", "řepkový olej", "cibule"})) == {"červená cibule": 80}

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
        assert canonical(("vejce", "egg"), ("vajíčka", None)) is None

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
            StockItemDTO(name="Rajčata", quantity_grams=150), StockItemDTO(name="cherry rajčata", quantity_grams=500),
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
