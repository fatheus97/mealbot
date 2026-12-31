"""Which foods of the fridge a diet leaves out (app/core/diet_foods.py)."""

import csv
from pathlib import Path

import pytest

from app.core.diet_foods import is_off_the_diet
from app.core.dietary import DietType
from app.models.plan_models import MealPlanRequest
from app.services.week_outline import may_be_eaten

VEGETARIAN, VEGAN, FISH = DietType.VEGETARIAN, DietType.VEGAN, DietType.PESCATARIAN


@pytest.mark.parametrize(("diet", "off", "fine"), [
    (VEGETARIAN, ["kuřecí prsa", "vepřová kýta", "mleté maso", "šunka", "losos", "tuňák v konzervě", "beef", "bacon",
                  "krevety", "bravčové karé", "sekaná", "kuřecí v sójové omáčce", "flank steak", "slanina",
                  "kuřata", "slepičí vývar", "uzeniny", "vuřty", "jelita", "vepřové kotlety", "kuřecí stehna", "tatarák",
                  "masové kuličky", "baranina", "roastbeef", "cheeseburger", "ham (contains soya)", "salám (obsahuje sóju)",
                  "kuřecí směs s tofu", "nugety na rostlinném oleji", "rýže s kuřecím masem", "řízky",
                  "bramborové knedlíky plněné uzeným masem"],
     ["vejce", "tvrdý sýr", "tofu", "sójové maso", "vegetariánský párek", "bílé fazole", "ananas v plechovce", "hermelín",
      "strouhaný kokos", "medový meloun", "minced garlic", "plant-based burger", "rýže", "květákové karbanátky",
      "houbová paštika", "hamburgerové housky", "celery ribs", "maso sójové", "papriky plněné rýží", "červené ledvinové fazole", "kidney beans"]),
    (VEGAN, ["vejce", "mléko", "tvrdý sýr", "jogurt", "med", "máslo", "losos", "kuřecí prsa"],
     ["tofu", "bílé fazole", "sójové mléko", "rýže", "arašídové máslo"]),
    (FISH, ["kuřecí prsa", "šunka", "hovězí zadní"], ["losos", "tuňákový steak", "krevety", "vejce"]),
    (DietType.HALAL, ["vepřová plec", "šunka", "bílé víno", "pork loin", "šunka se sójovou bílkovinou"], ["kuřecí prsa", "hovězí zadní", "vinný ocet"]),
    (DietType.KOSHER, ["slanina", "krevety"], ["kuřecí prsa", "losos"]),
    (DietType.GLUTEN_FREE, ["chléb", "těstoviny"], ["rýže", "brambory"]),
    (DietType.DAIRY_FREE, ["mléko", "tvrdý sýr"], ["kokosové mléko", "vejce"]),
    (DietType.KETO, ["rýže", "brambory", "chléb"], ["vejce", "tvrdý sýr", "brokolice"]),
    (DietType.BABY_FOOD, ["uzená šunka", "med", "uzený losos", "salám", "celé ořechy", "slaná voda"], ["mrkev", "brambory"]),
])
def test_a_dish_from_home_is_not_dealt_food_off_the_diet(diet: DietType, off: list[str], fine: list[str]) -> None:
    req = MealPlanRequest(language="Czech", diet_types=[diet])
    assert [food for food in [*off, *fine] if not may_be_eaten(food, req)] == off


def _names(text: str) -> list[str]:
    return [name.strip() for name in text.replace("\n", " ").split("|")]


#: Names that borrow a word of what the diet leaves out, and names that hide it.
BORROWED: list[tuple[list[DietType], str]] = [
    ([VEGETARIAN, VEGAN], """fazole ledvinky | fazole červené ledvinové | kidney beans | gyros koření | koření na kuře | koření na gyros |
        chicken seasoning | steak sauce | steak fries | burgerové žemle | hamburgerové bulky | hot dog buns | burgerová omáčka |
        fazolový burger | black bean burger | lentil patties | květáková křidélka | cauliflower wings | zelný steak |
        lilkový řízek | celerový řízek | čočková paštika | vege klobása | veggie sausages | soy chorizo |
        rostlinné mleté maso | kokosové maso | coconut meat | hrachové maso | robi maso | masa harina | masová rajčata | masité rajče |
        beefsteak tomatoes | beef tomato | lamb's lettuce | lambs lettuce | kozí rohy | beraní rohy | baranie rohy |
        zelenina pod svíčkovou | petržel, sekaná | rajčata loupaná sekaná | pažitka sekaná | boloňská omáčka bez masa | bolognese (meat-free) | koření na boloňské špagety | směs na boloňskou omáčku | čočková boloňská omáčka | vegan carbonara | veganská carbonara omáčka |
        anglická hořčice | anglická zelenina | kuřátka (houby) | uzené tofu | mandle uzené | uzená paprika | veganská šunka | maso sójové"""),
    # Bound with eggs, as a shop sells them: fine without meat, not for a vegan.
    ([VEGETARIAN], "čočkové karbanátky | Quorn mince"),
    ([VEGETARIAN], """vejce slepičí M | slepičí vejce | křepelčí vejce | kachní vejce | duck eggs | chicken eggs | eggs, free range |
        slepačie vajcia | kuracie vajcia | sýry uzené | hermelínový burger | halloumi burger"""),
    ([VEGAN], "pampeliškový med | veganský med | vegan honey | medový meloun | meloun medový"),
    ([FISH], """lososový steak | halibut steak | steak z halibuta | kapří řízky | řízky z kapra | tresčí játra | cod liver |
        lososové kotlety | krevetový burger | shrimp burger | rybí karbanátky | lososový tatarák | trout cutlets | skate wing"""),
    ([DietType.HALAL], "koření na svařené víno | vanilkový cukr bourbon"),
    ([DietType.HALAL, DietType.KOSHER], """zeleninová paštika | tuňáková paštika | paštika z makrely | žampionová paštika | kuřecí holandský řízek | lososový kaviár | kaviár z lilku | trout caviar | hroznové víno | červené hroznové víno | hovězí svíčková | beef tenderloin | chicken tenderloins | krůtí šunka |
        turkey bacon | hovězí salám | beef sausage | kuřecí párky | halal klobása | kosher hot dogs | halal gelatine | husí sádlo |
        jehněčí koleno | telecí panenka | veggie sausages | vinný ocet | white wine vinegar | nealkoholické pivo |
        ginger beer | root beer"""),
]
HIDING: list[tuple[list[DietType], str]] = [
    ([VEGETARIAN, VEGAN, FISH], """lardons | guanciale | nduja | bresaola | coppa | kielbasa | black pudding | white pudding | oxtail | tripe | suet | tallow | foie gras |
        bone broth | schnitzel | pheasant | wild boar | čevapčiči | krvavnice | bekon | oškvarky | mleté | mletá směs | moravské uzené |
        anglická | anglická slanina | slanina anglická | šunkové vejce | kačacie prsia | zajačie stehno | diviačia panenka | kuřecí směs s tofu | rýže se šunkou | kabanos |
        králík | celý králík | klobása se sýrem | párky se sýrem | utopenci | boloňská omáčka | bolognese sauce | carbonara omáčka | carbonara sauce | sekaná s bramborem"""),
    ([VEGETARIAN, VEGAN], "skate wings | bottarga | lox | red mullet | tuniak | ančovičky"),
    ([VEGAN], "medová hořčice | jogurt s medem | müsli s medem | medové cereálie | medovník | mlieko | kyslá smotana | vajcia | cmar | vaječné rezance"),
    ([DietType.HALAL], "mirin | sake | marsala | port wine | champagne | cider | vermouth | gin | tequila | amaretto | lager | svařené víno | na víně"),
    ([DietType.KOSHER], "králík | pangasius | basa fillets | kaviár"),
    ([DietType.HALAL, DietType.KOSHER], "zeleninová pizza šunka | fazolová polévka klobása | houbová směs slanina | cizrnový salát chorizo | domácí sekaná | paštika | sekaná | pečená sekaná | holandský řízek | utopenci | carbonara omáčka | knedlíky plněné uzeným masem | šunka | klobása | lardons | wild boar | kielbasa | diviačie mäso | klobása s hovězím masem | chléb se šunkou"),
    ([DietType.GLUTEN_FREE], "chlieb | rožok | cestoviny | hladká múka | rezance"),
    ([DietType.BABY_FOOD], "arašídy | celé mandle | solené máslo | cukr"),
]


@pytest.mark.parametrize(("diets", "names"), BORROWED)
def test_a_name_that_only_borrows_a_word_is_no_hit(diets: list[DietType], names: str) -> None:
    assert [(d.value, n) for d in diets for n in _names(names) if not _may(n, d)] == []


@pytest.mark.parametrize(("diets", "names"), HIDING)
def test_less_usual_names_are_known(diets: list[DietType], names: str) -> None:
    assert [(d.value, n) for d in diets for n in _names(names) if _may(n, d)] == []


def test_smooth_and_ground_nuts_are_for_infants() -> None:
    names = """arašídové máslo | mandlové máslo | mleté mandle | mleté vlašské ořechy | mandlová mouka | cukrový hrášek | muškátový oříšek |
        jablečné pyré bez cukru | nesolené máslo | mandlová pasta | mandle mleté | máslo z kešu | mandlová moučka | kokosový oříšek |
        kukuřice cukrová | hrášek cukrový | jogurt bez přidaných cukrů | muškátový ořech"""
    assert [n for n in _names(names) if not _may(n, DietType.BABY_FOOD)] == []


def _may(name: str, diet: DietType) -> bool:
    return may_be_eaten(name, MealPlanRequest(language="Czech", diet_types=[diet]))


def test_every_meat_of_the_nutrition_table_is_known() -> None:
    # Its codes group the foods: these groups are meat, offal and sausages. Jam shares one of them.
    meat = ("6", "8", "14", "21", "28", "30", "36", "40")
    jams = ("30990", "30993", "30994", "30999")
    with Path("data/nutrition/aliases.csv").open(encoding="utf-8") as table:
        names = [row["key"] for row in csv.DictReader(table) if row["food"][:-3] in meat and row["food"] not in jams]
    assert len(names) > 400
    assert [name for name in names if not is_off_the_diet(name, [VEGETARIAN])] == []


def test_without_a_diet_nothing_is_off_it() -> None:
    assert not is_off_the_diet("kuřecí prsa", [])
    assert not is_off_the_diet("kuřecí prsa", [DietType.MEDITERRANEAN])
