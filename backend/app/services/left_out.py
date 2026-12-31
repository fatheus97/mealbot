"""What somebody typed they do not want in a dish: "bez cibule", "gluten-free", "nechci rýži".

The model reads the wish and mostly keeps to it. What is read here is checked in the finished
dish as well, as a food to avoid or, for a group that names do not show (gluten, milk, eggs,
nuts, fish), by the allergen screen. A wish read wrongly costs more than one not read: the dish
people asked for would be refused. So only this shape counts: a word of refusal, then nothing
but foods of the lists below, then the end of the thought. "Bez kosti", "ne tolik cibule",
"no egg noodles", "místo toho těstoviny" are left to the model. Meat is the business of
``diet_screen.diet_of_a_wish``.
"""

import re
import unicodedata
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from functools import lru_cache
from typing import Final

from app.core.dietary import Allergen
from app.core.food_key import known_names
from app.core.food_words import foods_named
from app.core.meal_types import MealType
from app.core.names_table import kinds, shelf_rows
from app.models.plan_models import IngredientAmount, MealPlanRequest, PlannedMeal
from app.services.allergen_screen import screen_meals_for_allergens
from app.services.amount_case import genitives
from app.services.diet_screen import diet_of_a_wish, is_without_meat, takes_a_diet_back

_A = Allergen


@dataclass(frozen=True)
class _Food:
    #: What people write after "bez" or "without", and after "nechci" where that differs.
    #: No accents, a regular expression.
    said: str
    also: str = ""
    names: tuple[str, ...] = ()
    hidden: tuple[Allergen, ...] = ()
    #: A word for many foods, whose names do not say it: also for who only dislikes it.
    kind: bool = False
    #: Not of the lists below: a food of our tables, as somebody typed it.
    typed: bool = False


#: Who has coeliac disease eats none, whatever stands first in the lists.
_GLUTEN: Final = _Food(r"lepku|gluten\w*|psenice", "lepek|lepok|psenici|lepkem", hidden=(_A.CEREALS_WITH_GLUTEN,), kind=True)

_HOT: Final = ("chilli", "čili", "feferonky", "jalapeño", "jalapeňo", "kajenský pepř", "sriracha")
#: "Pečeně" is a roast, and "pečené" anything baked.
_LIVER_SK: Final = ("kuracia pečeň", "bravčová pečeň", "hovädzia pečeň", "pečienka")
_HOT_EN: Final = ("jalapeño", "jalapeno", "jalapeños", "cayenne", "sriracha", "habanero")

_CZECH: Final = (
    # First, or it would be milk.
    _Food("kokosov[ey]ho ml(?:i?e|i)ka", "kokosov[ey] ml(?:i?e|i)ko", ("kokosové mléko", "kokosové mlieko")),
    _Food("kozich syru|koziho syra|kozieho syra", "koz[iy] syr|kozi syry", ("kozí sýr", "kozí syr")),
    _Food("ruzickove kapusty", "ruzickovou kapustu|ruzickova kapusta", ("růžičková kapusta",)),
    _Food("kysaneho zeli|kyslej kapusty", "kysane zeli|kyslu kapustu", ("kysané zelí", "kyslá kapusta")),
    _GLUTEN,
    _Food(
        r"(?:kravskeho )?ml[ei]ka|(?:kravskeho )?mlieka", r"(?:kravske )?ml[ei]ko|mlecneho|mlieko|mlekem", ("mléko", "mlieko"), (_A.MILK,),
    ),
    _Food(
        "mlecnych (?:vyrobku|produktu|veci)|mliecnych vyrobkov", "mlecn[ey] (?:vyrobky|produkty|veci)|mliecne vyrobky", hidden=(_A.MILK,), kind=True,
    ),
    _Food("vajec|vajicek|vajicok", "vejce|vajicka|vajcia|vejci|vajickem|vajicky", ("vejce", "vajíčka", "vajcia"), (_A.EGGS,)),
    _Food("orechu|orisku|orechov", "orechy|orisky", ("ořechy", "orechy"), (_A.TREE_NUTS, _A.PEANUTS), True),
    _Food("arasidu|buraku|arasidov", "arasidy|buraky", ("arašídy",), (_A.PEANUTS,)),
    _Food("ryb|rybicek|rybiho masa", "ryby|rybu|ryba|rybi maso|rybiho|rybou|rybami", hidden=(_A.FISH,), kind=True),
    _Food("morskych plodu|morskych plodov", "morsk[ey] plody", hidden=(_A.CRUSTACEANS, _A.MOLLUSCS), kind=True),
    _Food("korysu", "koryse", hidden=(_A.CRUSTACEANS,), kind=True),
    *(_Food(f"{gone} (?:orechu|orisku)", f"{wanted} (?:orechy|orisky)", (name,)) for gone, wanted, name in (
        ("vlasskych", "vlasske", "vlašské ořechy"), ("liskovych", "liskove", "lískové ořechy"), ("kesu", "kesu", "kešu"),
    )),
    _Food("mandli", "mandle", ("mandle",)),
    _Food("soji|soje", "soju|soja", ("sója", "sójová"), (_A.SOYBEANS,)),
    _Food("sezamu|sezamovych seminek", "sezam|sezamova seminka", ("sezam",), (_A.SESAME,)),
    _Food("plisnoveho syra|plisnovych syru|syra s plisni", "plisnovy syr|plisnove syry|syr s plisni", ("plísňový sýr",)),
    _Food("syra|syru|syrov", "syr|syry", (
        "sýr", "eidam", "gouda", "čedar", "parmazán", "parmezán", "mozzarella", "feta", "hermelín", "niva", "ricotta", "syr",
    )),
    _Food("hub|zampionu", "houb[yi]|houbami|zampiony|huby|sampinony", ("houby", "žampiony", "hlíva", "hřiby", "hříbky", "huby", "šampiňóny", "hliva")),
    _Food("testovin|spaget|nudli|cestovin", "testoviny|spagety|nudle|cestoviny", (
        "těstoviny", "špagety", "nudle", "penne", "fusilli", "makaróny", "cestoviny",
    )),
    _Food("lustenin|strukovin", "lusteniny|strukoviny", ("luštěniny", "fazole", "cizrna", "čočka", "hrách", "fazuľa", "šošovica")),
    _Food("rajcat|rajcete|paradajok", "rajcata|rajce|paradajky", ("rajče", "rajčata", "paradajky")),
    _Food("kurete|kureciho(?: masa)?|kurata", "kure|kureci(?: maso)?|kurca|kura|kuracie(?: maso)?", ("kuře", "kuřecí", "kuracie")),
    _Food("veproveho(?: masa)?", "veprov[ey](?: maso)?", ("vepřové", "vepřová")),
    _Food("hoveziho(?: masa)?", "hovezi(?: maso)?", ("hovězí",)),
    _Food("krut[yi]|krutiho(?: masa)?", "krutu|kruti(?: maso)?", ("krůtí", "krůta")),
    _Food("mleteho(?: masa)?", "mlete(?: maso)?", ("mleté maso",)),
    _Food("cibull?e", "cibuli|cibulu", ("cibule", "cibuľa")),
    _Food("ryze", "ryzi|ryzu", ("rýže", "ryža")),
    _Food("kachny|kachniho(?: masa)?", "kachnu|kachni(?: maso)?", ("kachní", "kachna")),
    _Food("paprik", "papriky", ("paprika",)),
    _Food("okurek", "okurky", ("okurka",)),
    _Food("mrkvi", "mrkve", ("mrkev",)),
    _Food("cesnaku", "cesnak", ("cesnak",)),
    _Food("zemiakov", "zemiaky", ("zemiaky",)),
    _Food("koriandru|koriandra", "koriand(?:r|er)", ("koriandr", "koriander")),
    _Food("oliv", "olivy", ("olivy",)),
    _Food("kapar", "kapary", ("kapary",)),
    _Food("lilku", "lilek", ("lilek",)),
    _Food("rozinek", "rozinky", ("rozinky",)),
    _Food("cokolady", "cokoladu", ("čokoláda",)),
    _Food("cervene repy|repy", "cervenou repu|repu", ("řepa",)),
    _Food("majky|mayo", "majku|mayo", ("majonéza",)),
    _Food("(?:chilli|cili|feferonek)(?: papricek)?|palivych papricek", "(?:chilli|cili)(?: papricky)?|(?:palive )?papricky|feferonky", ("chilli", "čili")),
    _Food("palivych (?:jidel|jedal|veci)|paliveho(?: jidla)?|stiplaveho", "paliv[ae] (?:jidla|jedla|veci)|palive(?: jidlo)?", _HOT),
    _Food("uzenin|udenin", "uzeniny|udeniny", ("uzeniny", "údeniny", "salám", "saláma", "klobása", "párky", "slanina", "šunka")),
    _Food("vnitrnosti|vnutornosti", names=("vnitřnosti", "vnútornosti", "játra", *_LIVER_SK, "ledvinky", "obličky", "dršťky")),
    _Food("jater|pecene", "jatra|pecen", ("játra", *_LIVER_SK)),
    _Food("cerveneho masa", "cervene (?:maso|masa)", ("hovězí", "vepřové", "vepřová", "jehněčí", "telecí", "zvěřina", "hovädzie", "bravčové")),
    _Food("drubeze|hydiny", "drubez|hydinu", ("kuře", "kuřecí", "krůtí", "krůta", "kachní", "kachna", "husa", "husí", "kuracie", "morčacie")),
    _Food("jehneciho(?: masa)?|jahnacieho(?: masa)?|skopoveho", "jehneci(?: maso)?|jahnacie(?: maso)?|skopove", ("jehněčí", "jahňacie", "skopové")),
    _Food("teleciho(?: masa)?|telacieho(?: masa)?", "teleci(?: maso)?|telacie(?: maso)?", ("telecí", "teľacie")),
    _Food("husy|husiho(?: masa)?", "husu|husi(?: maso)?", ("husa", "husí")),
    _Food("kralika|kraliciho(?: masa)?", "kralika|kralik|kralici(?: maso)?", ("králík", "králičí")),
    _Food("hovadzieho(?: masa)?", "hovadzie(?: maso)?", ("hovädzie",)),
    _Food("bravcoveho(?: masa)?", "bravcove(?: maso)?", ("bravčové", "bravčová")),
    _Food("alkoholu", "alkohol", ("víno", "pivo", "rum", "vodka", "brandy", "koňak", "likér", "sherry", "portské")),
    _Food("ancovicek", "ancovicky", ("ančovičky", "sardel")),
    _Food("jahod", "jahody", ("jahody",)),
    _Food("ananasu", "ananas", ("ananas",)),
    _Food("kiwi", names=("kiwi",)),
    _Food("kokosu", "kokos", ("kokos", "kokosový", "kokosové")),
    _Food("rybizu", "rybiz", ("rybíz",)),
    _Food("majonezy", "majonezu", ("majonéza",)),
    _Food("tatarky|tatarske omacky", "tatarku|tatarskou omacku", ("tatarská omáčka", "tatarka")),
    _Food("seminek|semienok", "seminka|semienka", ("semínka", "semienka")),
    _Food("kopru", "kopor", ("kôpor", "kopr")),
    _Food("artycoku", "artycoky", ("artyčoky",)),
    _Food("libecku", "libecek", ("libeček",)),
    _Food("maku", "mak", ("mák", "mak")),
    _Food("sliviek", "slivky", ("slivky",)),
    _Food("karfiolu", "karfiol", ("karfiol",)),
    _Food("salamu|salamov", "salam|salamy", ("salám", "saláma")),
    _Food("parku|parkov", "parky", ("párky", "párek")),
    _Food("baklazanu", "baklazan", ("baklažán",)),
    _Food("zeleru", "zeler", ("zeler",)),
    _Food("cvikly", "cviklu|cvikla", ("cvikla",)),
    _Food("brokolice|brokolici", "brokolici|brokolicu", ("brokolice", "brokolica")),
    _Food("batatu", "bataty", ("batáty", "sladké brambory")),
    _Food("citrusu", "citrusy", ("citrusy",)),
    _Food("zveriny|diviny", "zverinu|zverina|divinu|divina", ("zvěřina", "divina", "srnčí", "jelení", "kančí", "srnčie", "jelenie")),
    _Food("suseneho ovoce", "susene ovoce", ("sušené ovoce",)),
    *(_Food(gone, wanted, (name,)) for name, gone, wanted in genitives()),
)


def _plural(food: str) -> str:
    return rf"{food[:-1]}(?:y|ies)" if food.endswith("y") and food[-2] not in "aeiou" else rf"{food}(?:e?s)?"


_ENGLISH: Final = (
    # First, or "fish sauce" would be fish.
    _Food("fish sauce", names=("fish sauce",)),
    _Food("egg noodles", names=("egg noodles",)),
    _Food("coconut milk", names=("coconut milk",)),
    _Food("peanut butter", names=("peanut butter",)),
    *(_Food(name, names=(name,)) for name in ("ice cream", "blue cheese", "cottage cheese", "cream cheese", "sour cream")),
    _Food("goat'?s?'? cheese", names=("goat cheese", "goats cheese", "goat's cheese")),
    _Food("brussels? sprouts?|sprouts", names=("brussels sprouts", "brussels sprout")),
    _Food("red meat", names=("beef", "pork", "lamb", "veal", "venison")),
    _Food("game(?: meat)?", names=("game", "venison", "wild boar", "pheasant")),
    _Food("poultry", names=("chicken", "turkey", "duck", "goose")),
    _Food("(?:any |other )?organ meats?|innards", names=("offal", "liver", "kidneys", "heart", "tripe")),
    _Food("alcohol|booze", names=("wine", "beer", "rum", "vodka", "brandy", "sherry", "liqueur", "bourbon", "whisky", "whiskey")),
    _Food("spicy (?:food|stuff|things|dishes)|anything spicy|hot spices", names=("chili", "chilli", *_HOT_EN)),
    _Food("dried fruits?", names=("dried fruit",)),
    _Food("(?:minced|ground) beef|beef mince", names=("minced beef",)),
    _Food("(?:minced|ground) meat|mince", names=("minced meat",)),
    _Food("sweet potato(?:es)?", names=("sweet potato", "sweet potatoes")),
    _Food(r"glutt?en|wheat", hidden=(_A.CEREALS_WITH_GLUTEN,), kind=True),
    _Food(r"dairy(?: products?)?|milk products?", names=("milk",), hidden=(_A.MILK,), kind=True),
    _Food(r"(?:cow'?s )?milk", names=("milk",), hidden=(_A.MILK,)),
    _Food("eggs?", names=("egg", "eggs"), hidden=(_A.EGGS,)),
    _Food("(?:tree )?nuts?(?: of any kind)?", names=("nuts",), hidden=(_A.TREE_NUTS, _A.PEANUTS), kind=True),
    _Food("pea?nuts?", names=("peanut", "peanuts"), hidden=(_A.PEANUTS,)),
    _Food("fish", hidden=(_A.FISH,), kind=True),
    _Food("seafood", hidden=(_A.FISH, _A.CRUSTACEANS, _A.MOLLUSCS), kind=True),
    _Food("shellfish", hidden=(_A.CRUSTACEANS, _A.MOLLUSCS), kind=True),
    _Food("soya?(?: products?)?|soybeans?", names=("soy",), hidden=(_A.SOYBEANS,)),
    _Food("sesame(?: seeds?)?", names=("sesame",), hidden=(_A.SESAME,)),
    _Food("cheese", names=("cheese", "cheddar", "parmesan", "mozzarella", "feta", "gouda", "ricotta")),
    _Food("mushroo?ms?", names=("mushroom", "mushrooms")),
    _Food("pasta|noodles|spaghetti", names=("pasta", "spaghetti", "noodles", "macaroni", "penne")),
    _Food("legumes?|pulses?", names=("legumes", "beans", "chickpeas", "lentils")),
    _Food("broc+oll?i", names=("broccoli",)),
    _Food("tomato(?:e?s)?", names=("tomato", "tomatoes")),
    _Food("potato(?:e?s)?", names=("potato", "potatoes")),
    _Food("mayo(?:nnaise)?", names=("mayonnaise", "mayo")),
    _Food("(?:hot )?chill?i(?:e?s)?(?: peppers?)?|hot peppers", names=("chili", "chilli")),
    _Food("bell peppers?|peppers", names=("bell pepper", "peppers")),
    _Food("yogh?urts?", names=("yogurt", "yoghurt")),
    _Food("berries", names=("berries",)), _Food("citrus(?: fruits?)?", names=("citrus",)),
    _Food("offal", names=("offal", "liver", "kidneys", "tripe")), _Food("kiwis?", names=("kiwi",)),
    *(_Food(_plural(name), names=(name,)) for name in (
        "onion", "garlic", "rice", "bread", "couscous", "quinoa", "bulgur", "tofu", "butter", "cream", "carrot", "celery",
        "cucumber", "zucchini", "courgette", "eggplant", "aubergine", "broccoli", "cauliflower", "cabbage", "spinach", "kale",
        "leek", "asparagus", "corn", "pumpkin", "avocado", "olive", "caper", "pea", "bean", "lentil", "chickpea", "cilantro",
        "coriander", "parsley", "dill", "basil", "mint", "ginger", "cumin", "mustard", "ketchup", "honey", "sugar",
        "chocolate", "cinnamon", "coconut", "raisin", "banana", "apple", "mango", "peach", "pear", "cherry", "rabbit", "veal", "venison", "seaweed", "tempeh", "okra", "artichoke", "radish", "turnip", "pesto", "strawberry", "pineapple", "lemon", "tuna", "salmon",
        "shrimp", "anchovy", "chicken", "turkey", "duck", "pork", "beef", "lamb", "bacon", "ham", "sausage", "liver", "beet",
        "beetroot", "prawn", "crab", "lobster", "sardine", "squid", "sweetcorn", "fennel", "brussels sprout", "butternut squash", "soy sauce",
    )),
)

#: What may stand between the refusal and the food, and between two foods.
_FILL: Final = {
    _CZECH: r"(?:(?:prosim|jakehokoli\w*|jakychkoli\w*|zadn\w+|vubec|uz|zase|znovu|jist|jest|vsech|v tom|tam)\s+)*",
    _ENGLISH: r"(?:(?:please|any|all|the|to eat|eat|eating|have|having)\s+)*",
}
_AND: Final = {
    _CZECH: r"(?:\s*(?:[,/+&](?:\s*(?:ani|a|i|nebo|ci)\b)?|\b(?:ani|a|i|nebo|ci|alebo)\b)\s*(?:bez\s+)?AGAIN)",
    _ENGLISH: r"(?:\s*(?:[,/+&](?:\s*(?:and|or|nor)\b)?|\b(?:and|or|nor)\b)\s*(?:no\s+|without\s+)?AGAIN)",
}
#: "Kuře bez cibule s rýží" is without onions, "nechci kuře s rýží" may be about the two together.
_BESIDE: Final = "s|se|so|bez|with|without|jen|zase|moc|i"
#: The thought ends here: nothing more is said about the food.
_END: Final = (
    r"(?=\s*(?:$|[.,;:!?()/+&]|- |(?:prosim|diky|dekuju|dekuji|kvuli|protoze|jelikoz|pro|mam|mame|jsem|ale|radsi|radeji|radsej|dnes\w*"
    r"|tentokrat|znovu|uz|vubec|v tom|v nem|tam|a|at|prosim|ani|nebo|(?:moc|jen|zase|i)(?=\s*(?:$|[.,;:!?]|diky|dekuj))|na (?:veceri|obed|snidani)|krome|okrem|S_A"
    r"|please|pls|thanks|thank you|because|due|for|as|since|but|rather|today|tonight|again|this time|at all|in it|and|or|no|if|i (?:have|am|hate|want|like|can|don'?t)|i'm|we|except|other than|instead|za|on anything|in (?:any|every)thing|in (?:the|my|our) (?:food|cooking|meals|plan)|out of everything|i ve vareni)\b))"
)
#: The words of a refusal, and whether it is about more than the taste for that food by its own
#: name: who eats nothing "bez mléka" means butter too, who has no milk at home does not.
_REFUSALS: Final = {
    _CZECH: (
        (
            r"bez|(?:nikdo (?:z nas |u nas |doma )?)?(?:nejim\w*|neji|nejedi)|nejem\w*|(?:nikto (?:z nas |u nas |doma )?)?neje|nesmi\w*(?: v tom byt| tam byt)?|nemuz\w*|nemohu|nemoz\w*|(?:alergi\w+|alergick\w+) na|alergie:?|intoleran\w+(?: na)?|vyh(?:nout|nete|ybat|ybejte|nut) se|vyhybam\w* se"
            r"|nesnasi\w*|vadi (?:mi|nam)|(?:(?:nechc\w+|nechtel\w*(?: bych)?|nemuz\w*|nesmi\w*|nedelej\w*|nedavej\w*) )?nic(?: se?|(?= (?:paliv|stiplav)))|neobsahuj\w+", True,
        ),
        (
            r"nechc\w+|nechtel\w*(?: bych)?|(?:nemam\w*|nema|nemaji)(?: moc)? rad\w*|nemam\w* (?:chut|naladu) na|nemam\w*(?: doma| po ruce)?|do(?:sla|sel|sly|slo) (?:mi|nam)"
            r"|vynech\w*|nedavej\w*|nedej\w*|nepouzivej\w*|odeber\w*|nemusim\w*|nechut(?:na\w*|i|ia) (?:mi|nam)|zadn\w+|ziadn\w+|ne|nie|neznas\w*|jin\w+ nez|nahrad\w*|vymen\w*|vyhod\w*(?: z toho)?|od(?= hub dal)|vyrad\w*|fuj|nejs\w+ fanous\w*", False,
        ),
    ),
    _ENGLISH: (
        (
            r"no|avoid|(?:no ?one|nobody|none of us)(?: here| in (?:the|my|our) (?:family|house))? (?:eats?|can (?:eat|have))|(?:can'?t|cannot) (?:eat|have)|(?:don'?t|do not|doesn'?t|does not|won'?t|never) eat|all?ergic to|allergy to|allerg(?:y|ies):?|intoll?erant to"
            r"|nothing with|(?:don'?t|do not|can'?t|cannot) (?:want|have|eat) anything with|can'?t do", True,
        ),
        (
            r"(?:don'?t|do not|doesn'?t|does not) (?:want|like|feel like)|(?:don'?t|do not) (?:have|use|add|put|include)|can'?t stand|swap(?= (?:the )?\w+ for)|ditch|haven'?t got|(?:no ?one|nobody|none of us)(?: here)? (?:likes?|wants?)|really can'?t stand|not (?:a fan of|fans of|big on|keen on|feeling)|keep|eww*|yuck|exclude|minus|omit|remove|hold|(?:i|we)(?: have|'ve)?(?: got)? no|(?:i'?m|we'?re|ran|am|are) out of"
            r"|instead of|(?:something|anything) (?:other than|but)|not|hates?|dislikes?|skip|leave out|sick of|tired of", False,
        ),
    ),
}
#: Turned around by the word before it: "nemusí být bez lepku", "don't skip the garlic", "nejsem
#: alergický na", "proč je to bez sýra".
_NOT_SO: Final = re.compile(
    r"(?:\b(?:nemusi\w*|neni\w*|ne|nejde|nemuz\w*|nemohu|nechc\w+|nejsem|nejsme|nema\w*|nikdo|proc|nevadi|nechutna\w*|nic|zadn\w+|klidne i?"
    r"|not|don'?t|do not|doesn'?t|can'?t|cannot|isn'?t|nobody|no|nothing|why|never|no longer|needn'?t|hate|hates)\s+(?:(?!(?:a|i|ale|and|but)\b)\w+\s+){0,3})$"
)
#: Before "bez", "no": a complaint that it is missing ("je to bez sýra", "it has no garlic", "suché,
#: bez smetany"), or two things together ("nejím těstoviny bez sýra"). Never where an allergy is
#: spoken of: "she has no nuts, she's allergic".
_MISSING: Final = re.compile(
    r"\b(?:nejim\w*|neji|nejedi|nesnasi\w*)\s+(?:(?!(?:a|i|ale|and|but)\b)\w+\s+){0,3}$"
    r"|(?:^|[.,;!?] ?)(?:(?:ale|protoze|vzdyt|uz|zase|ze|but|because) )*(?:je|bylo|byla|byl|jsou|byly) (?:(?:to|tam) )?(?:\w+ )?$"
    r"|(?:^|[.,;!?] ?)(?:minule|naposledy|last time) (?:\w+ ){0,3}$"
    r"|(?:\b(?:is|was|has|had|have|are|were|got)|'s) (?:\w+ )?$"
    r"|\b(?:such\w*|nudn\w*|mdl\w*|fadn\w*|hnusn\w*|boring|dry|bland|dull|sad),? $"
)
#: "Nemám rýži, ale koupím", "no garlic? add some".
_TAKEN_BACK: Final = re.compile(r"(?:[,.]? |[,.] ?)(?:[\w']+ ){0,4}(?:koup\w*|dokoup\w*|buy)\b")
_ASTONISHED: Final = re.compile(r"(?:^|[.,;!] ?)(?:no|zadn\w+) [\w ]+\?$")
_GROUP: Final = "glutt?en|wheat|dairy|milk|egg|nut|tree nut|peanut|soy|fish|shellfish|sesame|sugar"
_FREE: Final = {
    _CZECH: re.compile(r"\b(?P<foods>bez ?lepkov\w+|bez ?mlecn\w+)(?:(?: a |, | i )(?P<more>bez ?lepkov\w+|bez ?mlecn\w+))?(?! ne\b)"),
    _ENGLISH: re.compile(
        rf"\b(?P<foods>(?:(?:{_GROUP})-?(?: ?, ?| and | or | ?[/&] ?))*(?:{_GROUP}))[- ]free\b(?! of\b| choice)|\b(?P<more>(?:{_GROUP})(?= (?:allerg|intoleran)))"
    ),
}
_CELIAC: Final = re.compile(r"\bc(?:elia[kct]\w*|oeliac\w*)")
_ALLERGY: Final = re.compile(r"\balerg|\ballerg|\bc(?:elia[kct]|oeliac)|\bintoll?er|\bnesnasenliv|\bnesmi|\bepipen|\balergic")
_BY_ITS_NAME: Final = re.compile(r"lepk|psenic|gluten|wheat|vajec|vejc|vajic|\beggs?\b")
#: Only words like these ask for a food again: "zase je tam cibule" does not.
_WANTED: Final = re.compile(
    r"\b(?:chci|chtel\w*|chteli|dej\w*|pridej\w*|pouzij\w*|vlastne|klidne|ano|muze\w*|muzes|jen|jenom|krome|s|se|so|tak|radsi|prosim|koupil\w*"
    r"|want|add|use|actually|fine|ok|okay|like|only|except|other|but|with|yes|please|instead|rather)\b"
)


def _plain(text: str) -> str:
    """Letter for letter, without capitals and accents."""
    return "".join((unicodedata.normalize("NFKD", c)[:1] or c).lower()[:1] for c in re.sub('["„“”]', " ", text.replace("’", "'")))


def _compiled() -> Iterator[tuple[re.Pattern[str], tuple[_Food, ...], bool]]:
    for foods, refusals in _REFUSALS.items():
        gone, wanted = "|".join(f.said for f in foods), "|".join(f.also or f.said for f in foods)
        for before, said, strict in (("bez|without", gone, True), *((f"(?!bez\\b)(?:{words})", f"{wanted}|{gone}", strict) for words, strict in refusals)):
            one = rf"(?:{said})\b"
            # "Bez lepku bez mléka", but "nejím těstoviny bez sýra" is about the two together.
            again = r"|\s+bez\s+" if before == "bez|without" else r"|\s+no\s+" if strict and foods is _ENGLISH else ""
            more = _AND[foods].replace("AGAIN", again)
            yield re.compile(
                rf"\b(?:{before})\s+(?!toho\b|that\b|this\b|it\b){_FILL[foods]}(?P<foods>{one}(?:{more}{one})*)"
                + _END.replace("S_A", _BESIDE if before == "bez|without" else "bez toho")
            ), foods, strict
        one = rf"(?:{wanted})\b"
        yield re.compile(
            rf"(?:^|[.,;!?] ?|\b(?:a|ale|ano) )(?:(?:u nas|doma) (?:se )?)?(?P<foods>{one}(?:{_AND[foods].replace('AGAIN', '')}{one})*) (?:radsi |uz |prosim |vubec |moc |tam |se |doma |u nas )*"
            rf"(?:ne+|nie|fuj|nejim\w*|nejem\w*|nejedi|nesmim\w*|nesnas\w*|neznas\w*|nemuzu|nemuzeme|mi vadi|mi leze krkem|mi nedela\w* dobre|nemusim\w*|vynech\w*|nedavej\w*|(?:mi|nam) (?:nechutna\w*|nesed\w*)){_END.replace('S_A', 'bez toho')}"
        ), foods, True
    # "Raisins are disgusting", "goat cheese makes me gag".
    one = rf"(?:{'|'.join(f.said for f in _ENGLISH)})\b"
    yield re.compile(
        rf"^(?P<foods>{one}(?:{_AND[_ENGLISH].replace('AGAIN', '')}{one})*) (?:(?:is|are|tastes?|smells?) (?:disgusting|gross|nasty|awful|horrible|yuck\w*)|makes? me (?:gag|sick|ill)|(?:is|are) a (?:no|no[- ]go)|no thanks?)(?=\s*(?:$|[.,;!?]))"
    ), _ENGLISH, False
    yield re.compile(rf"\b(?P<foods>{one}) (?:allerg(?:y|ies)|intolerance)\b"), _ENGLISH, True
    # "Místo rýže brambory": the other food follows at once.
    yield re.compile(rf"\b(?:misto|miesto|namiesto) (?!toho)(?P<foods>(?:{'|'.join(f.said for f in _CZECH)})\b)"), _CZECH, False


_READ: Final = tuple(_compiled())
_EACH: Final = {
    foods: tuple((re.compile(rf"\b(?:{'|'.join(filter(None, (f.said, f.also)))})\b"), f) for f in foods) for foods in (_CZECH, _ENGLISH)
}


def _known(avoided: str) -> list[_Food]:
    """In either language: "chilli" is both. "Ryby a mořské plody" are two foods, where both are known."""
    def known(said: str) -> list[_Food]:
        return [food for foods in _EACH.values() for words, food in foods if words.fullmatch(said)]

    plain = _plain(avoided).strip()
    parts = [known(part.strip()) for part in re.split(r"\b(?:a|i|and|or|nebo)\b|[,/+&]", plain)]
    return known(plain) or ([food for part in parts for food in part] if all(parts) else [])


@lru_cache(maxsize=1024)
def names_of(avoided: str) -> tuple[str, ...]:
    """Other names of a food on somebody's list to avoid: "houby" are "žampiony" too."""
    names = [name for food in _known(avoided) for name in food.names]
    return tuple(dict.fromkeys([*names, *(also for name in (*names, avoided.strip().casefold()) for also in kinds().get(name, ()))]))


@lru_cache(maxsize=1024)
def groups_of(avoided: str) -> tuple[Allergen, ...]:
    """And the group, where no list of names would do: "ryby"."""
    return tuple(group for food in _known(avoided) if food.kind for group in food.hidden)


def _list(said: str, foods: tuple[_Food, ...], strict: bool) -> str:
    """As much of it as is one list. After a comma it goes on only up to a later "and", or to
    the last group: "nechci rýži ani brambory, těstoviny" asks for pasta, "bez lepku, mléka" for no milk."""
    parts = said.split(",")
    last = max((n for n, part in enumerate(parts) if n and re.search(r"\b(?:a|ani|i|nebo|ci|alebo|and|or|nor|no|bez|without)\b|[/&+]", part)), default=0)
    if strict:
        last = max(last, *(n for n, part in enumerate(parts) if n == 0 or any(food.hidden and words.search(part) for words, food in _EACH[foods])))
    return ",".join(parts[:last + 1])


@dataclass(frozen=True)
class _Phrases:
    """Words that say no to a food, whatever their place: "kečup do jídla nedávat"."""
    #: Say that it is to be left out. With another "no" they turn around: "don't skip the garlic".
    omit: str
    #: Say that they do not want it.
    dislike: str
    #: Say nothing about the food.
    by_the_way: str
    #: Nor these, where an allergy is spoken of.
    who_is_ill: str


_SAID_ANYWHERE: Final = {
    _CZECH: _Phrases(
        omit=r"bez|vynech\w*|vyrad\w*|vyhn\w+ se|vyhyb\w* se",
        dislike=(
            r"(?:ne|nie)(?! *[,.:;-] *\w)|nic (?:se?|so|z|ze)\b|nic kde je|zadn\w+|ziadn\w+|nikdy|ani nahodou|(?:(?:radsi|radeji) )?vubec|nechc\w+|nechtel\w*|nejim\w*|nejem\w*|nejed\w*|neji|neje|nesni|nesnas\w*|neznas\w*|nesnes\w*|neznes\w*"
            r"|nema\w* rad\w*|nepouziv\w*|nedav\w*|nemus\w+|nechut\w*|nevoni|nevonia|je (?:nam|mi) (?:zle|spatne)|smrd\w+|fuj|hnus|des|tabu|neprojde|nelez\w*(?: pres pusu)?|nerob\w+ dobre|nesmi(?: (?:tam|v tom))? byt|(?:tam|v tom) nesmi byt"
            r"|nemuz\w*(?: ani)? (?:videt|citit)|nemoz\w*(?: ani)? (?:vidiet|citit)|(?:alergi\w+|alergick\w+)(?: na)?|nesnasenlivost\w*|intoleran\w+(?: na)?"
        ),
        by_the_way=(
            r"prosim\w*|vas|po|dekuj\w*|diky|nam|mi|nas|me|my|ja|se|u nas|z nas|doma|nikdo|nikto|tu|tady|tam|fakt|vazne|opravdu|naozaj|uz|zase|hlavne|ani videt|do jidla|do niceho|nikam|nikde|cokoli\w* s[eo]?|to|je|jsou|su|jist|jest"
            r"|v (?:zadne|ziadnej) podobe|z principu|z (?:nabozenskych|zdravotnich|etickych) duvodu"
        ),
        who_is_ill=r"ma|mam|mame|jsem|som|jsme|sme|syn\w*|dcer\w*|manzel\w*|pritel\w*|mal[aye]|mal[ey]ho|u|(?:nej|naj)?(?:mlad|star)s\w+|deti|dite|dieta|tak|ze",
    ),
    _ENGLISH: _Phrases(
        omit=r"without|avoid\w*|skip|omit|exclude|hold|steer clear of|gave up|leave(?=.* (?:off|out)\b)",
        dislike=(
            r"no(?! *[,.:;-] *\w)(?: thanks?)?|no thanks?|not|nope|never(?: (?:eat|use|add|cook with))?|zero|nothing with|nobody|no ?one|none of us"
            r"|(?:don'?t|do not|doesn'?t|cannot|can'?t|won'?t)(?: (?:eat|like|do|touch|want|use|add|put|stand|stomach|have|cook with|include|buy))|hates?|dislikes?|all?erg\w*(?: to)?|intoll?eran\w*(?: to)?"
            r"|(?:is|are) (?:vile|disgusting|gross|nasty|awful|horrible|out|off the table|a (?:hard |big )?no(?:[- ]go)?(?: (?:from|for) us)?)|(?:isn'?t|aren'?t|is not|are not) for (?:us|me)|makes? (?:me|us) (?:sick|gag|ill)|eww*|yuck"
        ),
        by_the_way=(
            r"the|any|please|pls|we|i|i'm|our|in (?:any|every)thing|really|at all|all|eats?|likes?|can|you|could|of any kind|here|ever|(?:off|out)(?: of (?:every|any)thing)?(?: the (?:menu|plan))?(?= *$)"
        ),
        who_is_ill=r"my|is|am|are|has|have|got|a|an|son|daughter|husband|wife|kids?|toddler|partner|so",
    ),
}
_NOTHING_ELSE: Final = {
    (foods, ill): re.compile(rf"\b(?:(?P<omit>{said.omit})|(?P<dislike>{said.dislike})|{said.by_the_way}{'|' + said.who_is_ill if ill else ''})(?!\w)")
    for foods, said in _SAID_ANYWHERE.items() for ill in (False, True)
}
_NOBODY: Final = re.compile(r"\b(?:nikdo|nikto|nobody|no ?one|none)\b")
#: As a food to avoid it would take half of the kitchen along: "nechci omáčku" is about the dish.
_TOO_WIDE: Final = re.compile(
    r"(?:mas|omac|polev|poliev|salat|zelenin|ovoc|koren|smes|vod|olej|jid|jed|napoj|test|pecen|pecis|priloh|sauce|soup|salad|meat|vegetable|veg|fruit|spice|water|oil|food|meal|dish|dough|mix|drink|snack|side)\w*"
)


@lru_cache(maxsize=2)
def _known_by_start(lang: str) -> dict[str, tuple[str, ...]]:
    """The names of food we know, by the first letters of each of their words."""
    starts: dict[str, dict[str, None]] = {}
    on_the_shelf = [name for other, *names in shelf_rows() if other == lang for name in names]
    for name in dict.fromkeys([*on_the_shelf, *known_names(lang)]):
        for word in _plain(name).split():
            starts.setdefault(word[:3], {})[name] = None
    return {start: tuple(names) for start, names in starts.items()}


@lru_cache(maxsize=1024)
def _the_food(typed: str, foods: tuple[_Food, ...]) -> tuple[_Food, ...]:
    """What somebody typed, as a food of the lists above or of our tables, in any form.
    Nothing for "suché kuře", nor for "suché": a food has that name on its own."""
    plain = _plain(typed)
    if listed := tuple(food for words, food in _EACH[foods] if words.fullmatch(plain)):
        return listed
    if len(plain) < 3 or _TOO_WIDE.fullmatch(plain):
        return ()
    known = _known_by_start("cs" if foods is _CZECH else "en").get(plain[:3], ())
    base = next((name for name in known if len(name.split()) == len(plain.split()) and (foods_named((name,), typed) or _plain(name) == plain)), None)
    # The table's own word says more forms than one that is declined already.
    return (_Food(re.escape(plain), names=tuple(dict.fromkeys((typed, base))), typed=True),) if base else ()


def _only_foods(text: str) -> tuple[list[_Food], bool]:
    """The foods of a wish made of nothing but a refusal and foods, whatever its order: "kečup
    do jídla nedávat", "rhubarb is a no from us". And whether an allergy is spoken of. One word
    more, and it may be about something else: "nechci suché kuře", "kuře ano, ale stehna ne"."""
    plain = _plain(text)
    allergy = _ALLERGY.search(plain) is not None
    if "?" in text or allergy and _NOBODY.search(plain) or (at := re.search(r"\b(?:bez|without)\b", plain)) and _MISSING.search(plain[:at.start()]):
        return [], False
    for foods in (_CZECH, _ENGLISH):
        said = {"omit": 0, "dislike": 0}
        rest, before = [*text], ""
        for match in _NOTHING_ELSE[foods, allergy].finditer(plain):
            rest[match.start():match.end()] = "," * (match.end() - match.start())
            for kind in said:
                said[kind] += match[kind] is not None
            if match[0] in ("bez", "without"):
                before = "".join(rest[:match.start()]).strip(" ,")
        # "Kuře bez kosti" is chicken.
        if before or bool(said["omit"]) == bool(said["dislike"]):
            continue
        parts = [part.strip() for part in re.split(r"[,.;:!()/&+]|\s-\s|\b(?:a|i|ani|nebo|alebo|ci|and|or|nor)\b", "".join(rest))]
        read = [_the_food(part, foods) for part in parts if part]
        if read and all(read):
            return [food for each in read for food in each], allergy
    return [], False


def _refused(text: str) -> tuple[list[tuple[_Food, bool]], str]:
    """The foods ``text`` turns down, each with whether that is about more than its name, and
    the text without them."""
    found: list[tuple[_Food, bool]] = []
    rest = [*text]

    def take(said: str, foods: tuple[_Food, ...], strict: bool) -> None:
        for words, food in _EACH[foods]:
            if words.search(said):
                found.append((food, strict))
                said = words.sub(" ", said)

    for pattern, foods, strict in _READ:
        for match in pattern.finditer(text):
            before = text[:match.start()]
            if _NOT_SO.search(before) or not _ALLERGY.search(text) and (
                re.match(r"(?:bez|without|no|zadn\w+)\b", match[0]) and _MISSING.search(before)
                or not strict and _TAKEN_BACK.match(text, match.end())
                or _ASTONISHED.search(text[:match.end() + 1])
            ):
                continue
            said = _list(match["foods"], foods, strict)
            take(said, foods, strict)
            end = match.start("foods") + len(said) if said != match["foods"] else match.end()
            rest[match.start():end] = " " * (end - match.start())
    for foods, pattern in _FREE.items():
        for match in pattern.finditer(text):
            # "With a gluten-free tortilla" is about the tortilla.
            if not _NOT_SO.search(text[:match.start()]) and not re.search(r"(?<!')\b(?:se?|with(?: an?)?) $", text[:match.start()]):
                for said in filter(None, match.groupdict().values()):
                    take(said.replace("lepkov", " lepku ").replace("mlecn", " mleka "), foods, True)
                # "Dairy-free ice cream": what stands beside it is that food without it.
                rest[match.start():] = " " * (len(text) - match.start())
    if (celiac := _CELIAC.search(text)) and not _NOT_SO.search(text[:celiac.start()]):
        found.append((_GLUTEN, True))
    return found, "".join(rest)


def _refused_at_all(text: str) -> tuple[list[tuple[_Food, bool]], str]:
    """``_refused`` of the plain ``text``, or where it reads nothing, the foods of our tables."""
    found, rest = _refused(_plain(text))
    if found:
        return found, rest
    foods, allergy = _only_foods(text)
    return [(food, allergy) for food in foods], " " * len(text) if foods else rest


def leave_out(req: MealPlanRequest, words: Sequence[str]) -> MealPlanRequest:
    """``req`` for one dish made from ``words``, without what they turn down. What later
    words ask for is back in, unless they spoke of an allergy."""
    names: dict[_Food, None] = {}
    groups: dict[Allergen, bool] = {}  # and whether it is an allergy
    for said in words:
        text = " ".join(said.split())
        plain = _plain(text)
        gone, rest = _refused_at_all(text)
        wanted = [(at.start(), at.end()) for at in re.finditer(r"[^.,;!?]+", rest) if _WANTED.search(at[0])]
        asked = " ".join(rest[a:b] for a, b in wanted)
        left = "".join(c if r != " " else " " for c, r in zip(text, rest, strict=True))
        allergy = _ALLERGY.search(plain) is not None
        now = {g: allergy or groups.get(g, False) for food, strict in gone if strict or food.kind for g in food.hidden}
        # What they ask for in the same breath: "nejím ryby, jen tuňáka". A pancake without
        # eggs is no wish for eggs, though most pancakes have them.
        named = _read(" ".join(left[a:b] for a, b in wanted), [*groups, *now], req.language)
        if not _BY_ITS_NAME.search(asked):
            named -= {_A.CEREALS_WITH_GLUTEN, _A.EGGS}
        groups = {g: allergic for g, allergic in (groups | now).items() if allergic or g not in named}
        names = {
            food: None for food in [*names, *(food for food, _ in gone if food.names)]
            if not _asks_for(food, asked) and not named.intersection(food.hidden)
        }
    avoid = [name for food in names for name in food.names if food.typed or (food in _ENGLISH) == (req.language == "English")]
    if req.language not in ("Czech", "Slovak", "English"):
        avoid = []
    if not avoid and not groups:
        return req
    return req.model_copy(update={
        "avoid_ingredients": list(dict.fromkeys([*req.avoid_ingredients, *avoid])),
        "allergens": list(dict.fromkeys([*req.allergens, *groups])),
    })


#: A meal, a day, a person or a measure: such a wish is about a part of the plan.
_A_PART: Final = re.compile(
    r"\b(?:snida\w*|snidan\w*|ranaj\w*|obed\w*|vecer\w*|svacin\w*|desiat\w*|olovrant\w*|polev\w*|dezert\w*|priloh\w*|breakfasts?|lunch\w*|dinners?|suppers?|snacks?|desserts?|soups?|sides?"
    r"|pondel\w*|uter\w*|stred\w*|ctvrt\w*|stvrt\w*|pat(?:ek|ku|ky|cich|ok)|piat\w*|sobot\w*|nedel\w*|vikend\w*|vsedn\w*|pracovn\w*|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|week(?:day|end|night)s?"
    r"|dnes\w*|zitra|zajtra|today|tonight|tomorrow|den|dny|dni|days?|tyden\w*|tyzd\w*|week(?:ly)?|dopoledne|odpoledne|rano|morning|evenings?|noon"
    r"|nekdy|obcas|niekedy|casto|jednou|jeden\w*|dvakrat|trikrat|\d+ ?x|krat|sometimes|often|once|twice|every|kazd\w+|pokud|kdyz|ak|jestli|if|when|unless"
    r"|syn\w*|dcer\w*|manzel\w*|pritel\w*|det(?:i|em|mi|sk\w*)|dite|diet(?:a|at\w*)|babic\w*|deda|mam(?:a|ink\w*|ka)|tat(?:a|ovi|ink\w*|inek)|kluk\w*|holk\w*|muz|muj|moje|zena|zene|partner\w*|kids?|child\w*|son|daughter|husband|wife|girlfriend|boyfriend|toddler"
    r"|moc|tolik|mene|menej|min|malo|prilis|vela|less|fewer|much|many|too|mostly|vetsinou|vacsinou|spis\w*|krabic\w*|lunch ?box\w*|box\w*"
    # Somebody else than who writes: "tchyně nejí česnek", "one of us doesn't eat pork".
    r"|(?<!nikdo )(?<!z nas )(?<!u nas )(?<!nikdo doma )neji|(?<!nikto )(?<!z nas )neje|nema rad\w*|nemaji rad\w*|nesnasi|nesmi(?! v tom| tam| byt)|nemuze|doesn'?t|does not|hates|dislikes"
    # "Bez masa se neobejdeme".
    r"|ked|prid\w*|prijd\w*|svag\w*|neobejd\w*|nevydrz\w*|neprezij\w*|(?:live|survive|imagine\w*) (?:life )?without)\b"
)
#: "Pizza bez hub" is about pizza, "vařte bez hub" about every dish.
_ONE_DISH: Final = re.compile(
    r"^(?!(?:(?:-|halal|kosher|prosim|radsi|radeji|hlavne|vzdy|uplne|vse|vsechno|vsechna|jidl\w*|jedl\w*|recept\w*|var\w*|jime|jeme|chc\w+|neco|nieco|nic|nejlepe|idealne|a|ale|aj|i|co|to|ono|at|nech|je"
    r"|please|always|completely|everything|something|anything|meals?|food|recipes?|dish\w*|cook\w*|all|we|i|want|eat|just|make|keep|it|but|and) +)*(?:bez|without)\b).*\b(?:bez|without)\b"
)
_SOMEBODY_ILL: Final = re.compile(r"\balerg|\ballerg|\bc(?:elia[kct]|oeliac)|\bintoll?er|\bnesnasenliv|\bepipen")
#: "Vegetariánské" may be one wish of several, "jsme vegetariáni" is about everybody.
_WE_ARE: Final = re.compile(r"\b(?:jsme|jsem|sme|som|(?:we|i)(?:'?re| are|'?m| am)) (?:\w+ )?veg(?:etari|an)")


def for_every_dish(req: MealPlanRequest) -> list[str]:
    """The wishes of a plan that are about all of it: not "večeře bez masa", "pizza bez hub"
    nor "syn nejí ryby". An allergy always is, whoever has it."""
    return [
        wish for wish in req.taste_preferences
        if _SOMEBODY_ILL.search(plain := _plain(wish)) or not (_A_PART.search(plain) or _ONE_DISH.search(plain))
    ]


def leave_out_of_the_plan(req: MealPlanRequest, words: Sequence[str] = ()) -> MealPlanRequest:
    """``req`` for every dish of a plan, without what its wishes turn down. ``words`` were
    said later, to one dish, and may ask for a food again."""
    wishes = for_every_dish(req)
    if (
        any(is_without_meat(wish) or _WE_ARE.search(_plain(wish)) for wish in wishes) and not any(map(takes_a_diet_back, words))
        and (diet := diet_of_a_wish(". ".join(wishes), language=req.language))
    ):
        req = req.model_copy(update={"diet_types": list(dict.fromkeys([*req.diet_types, diet]))})
    return leave_out(req, [*wishes, *words])


def _asks_for(food: _Food, asked: str) -> bool:
    """In any form: "s česnekem"."""
    stems = tuple(_plain(name)[:-1] if len(name) > 4 else _plain(name) for name in food.names)
    return any(word.startswith(stems) for word in asked.split())


def _read(food: str, allergens: Sequence[Allergen], language: str | None) -> set[Allergen]:
    """Which of ``allergens`` the words name as food they want."""
    if not allergens or not food.strip():
        return set()
    dish = PlannedMeal.model_construct(name="", meal_type=MealType.DINNER, steps=[], ingredients=[
        IngredientAmount.model_construct(name=food, name_en=food, quantity_grams=1),
    ])
    return {hit.allergen for hit in screen_meals_for_allergens([dish], allergens, language=language, dish_name=True)}
