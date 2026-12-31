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
from app.core.meal_types import MealType
from app.core.names_table import kinds
from app.models.plan_models import IngredientAmount, MealPlanRequest, PlannedMeal
from app.services.allergen_screen import screen_meals_for_allergens
from app.services.amount_case import genitives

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


#: Who has coeliac disease eats none, whatever stands first in the lists.
_GLUTEN: Final = _Food(r"lepku|gluten\w*|psenice", "lepek|lepok|psenici|lepkem", hidden=(_A.CEREALS_WITH_GLUTEN,), kind=True)

_CZECH: Final = (
    # First, or it would be milk.
    _Food("kokosov[ey]ho ml[ei]ka", "kokosov[ey] ml[ei]ko", ("kokosové mléko",)),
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
    _Food("hub|zampionu|hub", "houby|zampiony|huby|sampinony", ("houby", "žampiony", "hlíva", "hřiby", "huby", "šampiňóny")),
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
    _Food("cibule", "cibuli|cibulu", ("cibule", "cibuľa")),
    _Food("ryze", "ryzi|ryzu", ("rýže", "ryža")),
    _Food("kachny|kachniho(?: masa)?", "kachnu|kachni(?: maso)?", ("kachní", "kachna")),
    _Food("paprik", "papriky", ("paprika",)),
    _Food("okurek", "okurky", ("okurka",)),
    _Food("mrkvi", "mrkve", ("mrkev",)),
    _Food("cesnaku", "cesnak", ("cesnak",)),
    _Food("zemiakov", "zemiaky", ("zemiaky",)),
    _Food("koriandru", "koriandr", ("koriandr",)),
    _Food("oliv", "olivy", ("olivy",)),
    _Food("kapar", "kapary", ("kapary",)),
    _Food("lilku", "lilek", ("lilek",)),
    _Food("rozinek", "rozinky", ("rozinky",)),
    _Food("cokolady", "cokoladu", ("čokoláda",)),
    _Food("cervene repy|repy", "cervenou repu|repu", ("řepa",)),
    _Food("majky|mayo", "majku|mayo", ("majonéza",)),
    _Food("(?:chilli|cili|feferonek)(?: papricek)?|palivych papricek", "(?:chilli|cili)(?: papricky)?|(?:palive )?papricky|feferonky", ("chilli", "čili")),
    _Food("uzenin", "uzeniny", ("uzeniny",)),
    _Food("vnitrnosti", names=("vnitřnosti",)),
    _Food("citrusu", "citrusy", ("citrusy",)),
    _Food("zveriny", "zverinu|zverina", ("zvěřina",)),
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
    _Food("dried fruits?", names=("dried fruit",)),
    _Food("(?:minced|ground) beef|beef mince", names=("minced beef",)),
    _Food("(?:minced|ground) meat|mince", names=("minced meat",)),
    _Food("sweet potato(?:es)?", names=("sweet potato", "sweet potatoes")),
    _Food(r"gluten|wheat", hidden=(_A.CEREALS_WITH_GLUTEN,), kind=True),
    _Food(r"dairy(?: products?)?|milk products?", names=("milk",), hidden=(_A.MILK,), kind=True),
    _Food(r"(?:cow'?s )?milk", names=("milk",), hidden=(_A.MILK,)),
    _Food("eggs?", names=("egg", "eggs"), hidden=(_A.EGGS,)),
    _Food("(?:tree )?nuts?(?: of any kind)?", names=("nuts",), hidden=(_A.TREE_NUTS, _A.PEANUTS), kind=True),
    _Food("peanuts?", names=("peanut", "peanuts"), hidden=(_A.PEANUTS,)),
    _Food("fish", hidden=(_A.FISH,), kind=True),
    _Food("seafood", hidden=(_A.FISH, _A.CRUSTACEANS, _A.MOLLUSCS), kind=True),
    _Food("shellfish", hidden=(_A.CRUSTACEANS, _A.MOLLUSCS), kind=True),
    _Food("soya?(?: products?)?|soybeans?", names=("soy",), hidden=(_A.SOYBEANS,)),
    _Food("sesame(?: seeds?)?", names=("sesame",), hidden=(_A.SESAME,)),
    _Food("cheese", names=("cheese", "cheddar", "parmesan", "mozzarella", "feta", "gouda", "ricotta")),
    _Food("mushrooms?", names=("mushroom", "mushrooms")),
    _Food("pasta|noodles|spaghetti", names=("pasta", "spaghetti", "noodles", "macaroni", "penne")),
    _Food("legumes?|pulses?", names=("legumes", "beans", "chickpeas", "lentils")),
    _Food("tomato(?:es)?", names=("tomato", "tomatoes")),
    _Food("potato(?:es)?", names=("potato", "potatoes")),
    _Food("mayo(?:nnaise)?", names=("mayonnaise", "mayo")),
    _Food("(?:hot )?chill?i(?:e?s)?(?: peppers?)?|hot peppers", names=("chili", "chilli")),
    _Food("bell peppers?|peppers", names=("bell pepper", "peppers")),
    _Food("yogh?urts?", names=("yogurt", "yoghurt")),
    _Food("berries", names=("berries",)), _Food("citrus(?: fruits?)?", names=("citrus",)), _Food("offal", names=("offal",)),
    *(_Food(_plural(name), names=(name,)) for name in (
        "onion", "garlic", "rice", "bread", "couscous", "quinoa", "bulgur", "tofu", "butter", "cream", "carrot", "celery",
        "cucumber", "zucchini", "courgette", "eggplant", "aubergine", "broccoli", "cauliflower", "cabbage", "spinach", "kale",
        "leek", "asparagus", "corn", "pumpkin", "avocado", "olive", "caper", "pea", "bean", "lentil", "chickpea", "cilantro",
        "coriander", "parsley", "dill", "basil", "mint", "ginger", "cumin", "mustard", "ketchup", "honey", "sugar",
        "chocolate", "cinnamon", "coconut", "raisin", "banana", "apple", "strawberry", "pineapple", "lemon", "tuna", "salmon",
        "shrimp", "anchovy", "chicken", "turkey", "duck", "pork", "beef", "lamb", "bacon", "ham", "sausage", "liver", "beet",
        "beetroot", "prawn", "squid", "sweetcorn", "fennel", "brussels sprout", "butternut squash", "soy sauce",
    )),
)

#: What may stand between the refusal and the food, and between two foods.
_FILL: Final = {
    _CZECH: r"(?:(?:jakehokoli\w*|jakychkoli\w*|zadn\w+|vubec|uz|zase|znovu|jist|jest|vsech|v tom|tam)\s+)*",
    _ENGLISH: r"(?:(?:any|all|the|to eat|eat|eating|have|having)\s+)*",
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
    r"|please|pls|thanks|thank you|because|due|for|as|since|but|rather|today|tonight|again|this time|at all|in it|and|or|no|if|i (?:have|am|hate|want|like|can|don'?t)|i'm|we|except|other than|instead|za|on anything)\b))"
)
#: The words of a refusal, and whether it is about more than the taste for that food by its own
#: name: who eats nothing "bez mléka" means butter too, who has no milk at home does not.
_REFUSALS: Final = {
    _CZECH: (
        (
            r"bez|nejim\w*|neji|nejedi|nejem|nesmi\w*(?: v tom byt| tam byt)?|nemuz\w*|nemohu|nemoz\w*|(?:alergi\w+|alergick\w+) na|alergie:?|intoleranc\w+(?: na)?"
            r"|nesnasi\w*|vadi (?:mi|nam)|(?:(?:nechc\w+|nechtel\w*(?: bych)?|nemuz\w*|nesmi\w*|nedelej\w*|nedavej\w*) )?nic se?|neobsahuj\w+", True,
        ),
        (
            r"nechc\w+|nechtel\w*(?: bych)?|(?:nemam\w*|nema|nemaji)(?: moc)? rad\w*|nemam\w* (?:chut|naladu) na|nemam\w*(?: doma| po ruce)?|do(?:sla|sel|sly|slo) (?:mi|nam)"
            r"|vynech\w*|nedavej\w*|nedej\w*|nepouzivej\w*|odeber\w*|nemusim\w*|nechutna\w* (?:mi|nam)|zadn\w+|ziadn\w+|ne|nie|neznas\w*|jin\w+ nez|nahrad\w*|vymen\w*|vyhod\w*(?: z toho)?|od(?= hub dal)", False,
        ),
    ),
    _ENGLISH: (
        (
            r"no|avoid|(?:can'?t|cannot) (?:eat|have)|(?:don'?t|do not|doesn'?t|does not|won'?t|never) eat|allergic to|allergy to|allerg(?:y|ies):?|intolerant to"
            r"|nothing with|(?:don'?t|do not|can'?t|cannot) (?:want|have|eat) anything with|can'?t do", True,
        ),
        (
            r"(?:don'?t|do not|doesn'?t|does not) (?:want|like|feel like)|(?:don'?t|do not) (?:have|use|add|put|include)|can'?t stand|swap(?= (?:the )?\w+ for)|ditch|haven'?t got|not (?:a fan of|feeling)|exclude|minus|omit|remove|hold|(?:i|we)(?: have|'ve)?(?: got)? no|(?:i'?m|we'?re|ran|am|are) out of"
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
_GROUP: Final = "gluten|wheat|dairy|milk|egg|nut|tree nut|peanut|soy|fish|shellfish|sesame|sugar"
_FREE: Final = {
    _CZECH: re.compile(r"\b(?P<foods>bez ?lepkov\w+|bez ?mlecn\w+)(?:(?: a |, | i )(?P<more>bez ?lepkov\w+|bez ?mlecn\w+))?(?! ne\b)"),
    _ENGLISH: re.compile(
        rf"\b(?P<foods>(?:(?:{_GROUP})-?(?: ?, ?| and | or | ?[/&] ?))*(?:{_GROUP}))[- ]free\b(?! of\b| choice)|\b(?P<more>(?:{_GROUP})(?= (?:allerg|intoleran)))"
    ),
}
_CELIAC: Final = re.compile(r"\bc(?:eliak\w*|eliac\w*|oeliac\w*)")
_ALLERGY: Final = re.compile(r"\balerg|\ballerg|\bc(?:eliak|eliac|oeliac)|\bintoler|\bnesmi|\bepipen")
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
            rf"(?:^|[.,;!?] ?|\b(?:a|ale|ano) )(?P<foods>{one}(?:{_AND[foods].replace('AGAIN', '')}{one})*) (?:radsi |uz |prosim |vubec |moc |tam )*"
            rf"(?:ne+|nie|fuj|nejim\w*|nesmim\w*|nesnas\w*|nemuzu|mi vadi|mi leze krkem|mi nedela\w* dobre|nemusim\w*|vynech\w*|nedavej\w*|(?:mi|nam) (?:nechutna\w*|nesed\w*)){_END.replace('S_A', 'bez toho')}"
        ), foods, True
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


def leave_out(req: MealPlanRequest, words: Sequence[str]) -> MealPlanRequest:
    """``req`` for one dish made from ``words``, without what they turn down. What later
    words ask for is back in, unless they spoke of an allergy."""
    names: dict[_Food, None] = {}
    groups: dict[Allergen, bool] = {}  # and whether it is an allergy
    for said in words:
        text = " ".join(said.split())
        plain = _plain(text)
        gone, rest = _refused(plain)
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
    avoid = [name for food in names for name in food.names if (food in _ENGLISH) == (req.language == "English")]
    if req.language not in ("Czech", "Slovak", "English"):
        avoid = []
    if not avoid and not groups:
        return req
    return req.model_copy(update={
        "avoid_ingredients": list(dict.fromkeys([*req.avoid_ingredients, *avoid])),
        "allergens": list(dict.fromkeys([*req.allergens, *groups])),
    })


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
