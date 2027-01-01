"""Which ingredient names are one thing to buy.

Every day of a plan is its own model call with its own spelling, so one plan
says "rajče" and "rajčata", "sýr gouda" and "gouda sýr", "skořice" and "mletá
skořice". food_key() gives those one key. The shopping list adds up under it
and leaves staples off by it, and a meal takes its food out of the fridge by
it, so a line bought under one name is used up by a recipe that writes another.

Two lines for one food are a nuisance, one line for two foods is a wrong
purchase. So a name is only read more loosely where that cannot change what is
bought:

* word order, punctuation and inflection never count, and a Czech word is only
  folded when the nutrition table's Czech names hold it;
* a word such as "fresh" or "ground" goes only when the table knows the food
  without it in the state the word describes: fresh mushrooms are mushrooms,
  but ground ginger is not ginger, nor fresh basil the dried "bazalka";
* foods the table gives several names for are one only when listed in
  _ONE_PURCHASE. Most are not: all wheat flours are one food there;
* names our own table of food names (data/names/shelf.csv) calls the same in the
  fridge are one food, in both languages. So a case the rules above miss is a
  row there, not a rule here.

Anything else, unknown names included, keeps a key of its own.

Only the names, food ids and states of the nutrition table are read here,
never a figure (tests/test_nutrition.py TestImporters).
"""

import re
from functools import lru_cache
from typing import Final, NamedTuple

from app.core.names_table import shelf_rows
from app.core.nutrition_reference import normalize_key, nutrition_reference, singular, words

# Foods of the nutrition table whose every name is the same purchase.
_ONE_PURCHASE: Final = frozenset({
    "22000",  # egg
    "11015",  # black pepper
    "11042",  # cumin
    "11048",  # nutmeg
    "11053",  # bay leaf
    "11014",  # parsley, leaf
    "11033",  # basil, fresh
    "11093",  # dill, fresh
    "11094",  # coriander, leaf
    "11000",  # garlic
    "11074",  # ginger, fresh
    "20034",  # onion, yellow
    "20055",  # celeriac
    "20023",  # celery stalk
    "20019",  # cucumber
    "20057",  # broccoli
    "20016",  # cauliflower
    "20059",  # spinach, fresh
    "20116",  # white cabbage
    "20014",  # red cabbage
    "20308",  # sauerkraut
    "20172",  # cherry tomato
    "20068",  # tomato paste
    "usda:170460",  # passata
    "20532",  # chickpeas, canned
    "4101",  # sweet potato
    "2007",  # lemon juice
    "2031",  # lime juice
    "13067",  # lime
    "13046",  # raisins
    "17001",  # vegetable oil
    "19417",  # whipping cream
    "19431",  # sour cream
    "19600",  # plain yoghurt
    "19860",  # Greek-style yoghurt
    "usda:171304",  # Greek yoghurt
    "26036",  # salmon, fresh
    "20009",  # carrot
    "20020",  # courgette
    "20053",  # aubergine
    "20039",  # leek
    "20065",  # kohlrabi
    "20167",  # Chinese cabbage
    "19033",  # semi-skimmed milk, which plain "milk" is
    "19664",  # half-fat tvaroh, which plain "tvaroh" is
    "19590",  # mozzarella
    "12120",  # parmesan
    "12123",  # Grana Padano and the like, "tvrdý sýr italského typu"
    "17270",  # olive oil
    "11008",  # ketchup
})

# Names with the figures of one of those foods that nobody buys in its place. A
# name that gets its figures from a food above and is another thing to buy goes here.
_APART: Final = (
    "kořenová zelenina", "polévková zelenina", "root vegetables",  # carrot
    "špičaté zelí", "sweetheart cabbage", "pointed cabbage",
    "tenderstem broccoli",
    "muškátový květ", "mace",
    "ostrý kečup", "hot ketchup",
    "chilli olej", "česnekový olej", "lanýžový olej", "dýňový olej",
    "chili oil", "garlic oil", "truffle oil", "pumpkin seed oil",
    # Somebody bought these for a reason.
    "bílý jogurt bez laktózy", "lactose-free plain yogurt",
    "zakysaná smetana bez laktózy", "lactose-free sour cream",
    "mozzarella bez laktózy", "lactose-free mozzarella",
    "tvaroh bez laktózy",
)

# Shapes that do for plain "těstoviny" and are always dried when a name says no more.
# Not tagliatelle or fettuccine: they are often made with egg, and the name does
# not say so.
_PASTA: Final = (
    "penne", "fusilli", "farfalle", "rigatoni", "kolínka", "vřetena", "vrtule", "makarony", "špagety", "linguine",
    "macaroni", "spaghetti",
)

# One purchase under two names the rules below do not join.
_SAME: Final = {
    "kukuřičná polenta": "polenta",
    "čerstvá petržel": "petrželová nať",  # the root is never sold as "fresh"
    "čerstvá rajčata": "rajčata",
    "nakrájená rajčata": "rajčata",
    "zralá rajčata": "rajčata",
    "fresh tomatoes": "tomato",
    "ripe tomatoes": "tomato",
    "mletá uzená paprika": "uzená paprika",
    "sweet paprika powder": "sweet paprika",
    "minced garlic": "garlic",
    "mletá sušená cibule": "cibulový prášek",  # not the dried pieces
    **{f"{dry} {shape}": shape for shape in _PASTA for dry in ("suché", "sušené", "dried", "dry")},
}

# Words that say how a food comes or is prepared, each with the states (of the
# table's bare name) in which it adds nothing. "same" instead asks the table to
# hold the name with the word too, on the same food.
_WORDS: Final = {
    "čerstvý fresh": "raw",
    "nakrájený krájený strouhaný nastrouhaný nasekaný sekaný oloupaný loupaný prolisovaný": "raw dried",
    "zralý syrový ripe chopped diced sliced grated peeled crushed": "raw dried",
    "sušený dried": "dried",
    "suchý dry": "dried same",
    "mletý drcený drhnutý ground powder": "dried powder",
    "celý slepičí velký large kuchyňský jedlý včelí tekutý rozpuštěný změklý": "same",
    "nevařený uncooked rostlinný pšeničný krystal krystalový krupice krupicový": "same",
    "granulated sýr cheese": "same",
}

# Foods no word is dropped from: "fresh pasta" is not "pasta" although the
# table has pasta raw, "chopped tomatoes" may be a tin, and "sladká paprika"
# the vegetable or the spice.
_EVERY_WORD_COUNTS: Final = ("těstoviny", "nudle", "gnocchi", "pasta", "noodle", "rajče", "tomato", "paprika",
                             *_PASTA, "fettuccine", "lasagne")

_CANNED: Final = ("plechovka", "plechovce", "plechovky", "konzervovaná", "konzervované", "konzervovaný",
                  "sterilovaná", "sterilované", "sterilovaný", "nálev", "nálevu")
_IRREGULAR: Final = {
    "rajčata": "rajče", "vajíčko": "vejce", "vajíčka": "vejce", "vajec": "vejce", "prso": "prsa",
    "masa": "maso", "majeránka": "majoránka", "majránka": "majoránka",
    # Their Czech stem is the English word "pork".
    **dict.fromkeys(("porek", "porky", "porku", "porkem"), "leek"),
    **dict.fromkeys(_CANNED, "konzerva"),
}
# "cizrna v konzervě" and "cizrna z konzervy".
_IN: Final = frozenset({"v", "ve", "z", "ze", "a", "and"})
# What this recipe does with it: "vejce (na potření)", "flour (for dumplings)".
_PURPOSE: Final = re.compile(r"\((?:na|pro|for)\s[^)]*\)")

# Water, optionally with what it is for ("water for the rice", "voda na
# rýži", "water (for the dough)"): a fullmatch, so "water chestnuts" and
# "coconut water" stay ingredients, and a bracket offering another liquid
# ("water (or milk)") is not water.
_WATER = re.compile(
    r"(?:(?:cold|hot|warm|boiling|lukewarm|tap|ice|filtered)\s+)?water"
    r"(?:\s+for(?:\s+\w+){1,3}|\s*\((?!\s*or\b)[^)]*\))?"
    r"|(?:(?:studená|teplá|horká|vroucí|vlažná)\s+)?voda"
    r"(?:\s+na(?:\s+\w+){1,3}|\s*\((?!\s*nebo\b)[^)]*\))?"
)


class _Row(NamedTuple):
    food: str
    state: str


def _tokens(name: str) -> list[str]:
    # "citrón" is "citron" and "sójový" "sojový". The plural "peppers" is the
    # vegetable, "pepper" the spice.
    text = _PURPOSE.sub(" ", normalize_key(name)).replace("ó", "o").replace("peppers", "bell pepper").replace(" %", "%")
    return [w for w in words(text) if w not in _IN]


def _stem(word: str) -> str:
    """The Czech word without its last vowel and the e that comes and goes
    (lilek, lilky). Not the long í: "koření" is not "kořen", "vaření" not
    "vařená"."""
    word = _IRREGULAR.get(word, word)
    if word.endswith(("ého", "ího")):  # "směs hovězího a vepřového", "300 g mletého masa"
        word = word[:-2]
    if len(word) > 4 and word[-1] in "aeiouyáéěúůý":
        word = word[:-1]
    if len(word) > 4 and word.endswith(("ek", "ev")):
        word = word[:-2] + word[-1]
    return word


class _Names:
    """The nutrition table's names, read as food_key reads a name."""

    def __init__(self) -> None:
        aliases = nutrition_reference().aliases
        self._czech = {w for lang, key in aliases if lang == "cs" for w in _tokens(key)} | _IRREGULAR.keys()
        self._stems = {_stem(w) for w in self._czech}
        self._english = {
            singular(w) for lang, key in aliases if lang == "en" for w in _tokens(key)
        } - self._czech
        self._rows: dict[frozenset[str], _Row] = {}
        split: set[frozenset[str]] = set()
        for (_, key), alias in aliases.items():
            form, row = self.form(key), _Row(alias.food, alias.state)
            if self._rows.setdefault(form, row) != row:
                split.add(form)
        # Two foods under one form ("paprika" the spice, "paprika" the
        # vegetable): the table cannot vouch for either.
        for form in split:
            del self._rows[form]
        self._droppable = {
            self._word(w): frozenset(states.split()) for group, states in _WORDS.items() for w in group.split()
        }
        self._same = {self.form(name): self.form(other) for name, other in _SAME.items()}
        self._strict = {self._word(w) for w in _EVERY_WORD_COUNTS}
        self._apart = {self.form(name) for name in _APART}

    def _word(self, word: str) -> str:
        if word not in self._czech and word not in self._stems:
            word = singular(word)
            if word in self._english:
                return word
        stem = _stem(word)
        return stem if stem in self._stems else word

    def form(self, name: str) -> frozenset[str]:
        return frozenset(self._word(w) for w in _tokens(name))

    def _adds_nothing(self, word: str, form: frozenset[str]) -> bool:
        bare, full = self._rows.get(form - {word}), self._rows.get(form)
        if bare is None:
            return False
        states = self._droppable[word]
        if full is None:
            return bare.state in states
        return full.food == bare.food and (bare.state in states or "same" in states)

    def key(self, name: str) -> str:
        form = self.form(name)
        form = self._same.get(form, form)
        if not form & self._strict:
            while word := next((w for w in sorted(form & self._droppable.keys()) if self._adds_nothing(w, form)), None):
                form -= {word}
        row = self._rows.get(form)
        if row is not None and row.food in _ONE_PURCHASE and form not in self._apart:
            return row.food
        return " ".join(sorted(form)) or normalize_key(name)


@lru_cache(maxsize=1)
def _names() -> _Names:
    return _Names()


def known_names(lang: str) -> tuple[str, ...]:
    """Every name of the nutrition table in that language, "cs" or "en"."""
    return tuple(key for other, key in nutrition_reference().aliases if other == lang)


@lru_cache(maxsize=16384)  # the table of food names alone fills half of it
def own_key(name: str) -> str:
    """The key of the words alone, before the table of food names is asked."""
    return _names().key(name)


@lru_cache(maxsize=1)
def _joined() -> dict[str, str]:
    """An own_key to the one of the food that data/names/shelf.csv says it is.
    Followed to the end, because the languages meet: "eidam" is "edam"."""
    to: dict[str, str] = {}

    def end(key: str) -> str:
        while key in to:
            key = to[key]
        return key

    for _, *row in shelf_rows():
        # "sweet paprika" is "paprika" in English, which in Czech is the vegetable.
        if "paprika" not in row:
            name, shelf = (end(own_key(text)) for text in row)
            if name != shelf:
                to[name] = shelf
    return {key: end(key) for key in to}


@lru_cache(maxsize=8192)
def food_key(name: str) -> str:
    """The key two names share when they are one thing to buy. Never shown or
    stored: it changes with the rules and the tables."""
    key = own_key(name)
    return _joined().get(key, key)


# Foods that do as well as one another, and foods that do for a looser name. Not
# one purchase: two of them in one plan stay two lines on the list. But with one
# at home nobody has to buy the other.
_EDAM: Final = ("eidam", "eidam 20%", "eidam 30%", "eidam 40%", "eidam 45%", "strouhaný eidam", "grated edam")
_GOUDA: Final = ("gouda", "gouda 48%", "strouhaná gouda")
_EMMENTAL: Final = ("ementál", "strouhaný ementál")
_CHEDDAR: Final = ("čedar", "strouhaný čedar", "grated cheddar")
# The last one is what a scan calls Grana Padano, Gran Moravia and their kind
# (data/names/shelf.csv).
_ITALIAN_HARD: Final = ("parmazán", "tvrdý sýr italského typu", "pecorino")
# Edam is no hard cheese, whatever recipes call it, and Parmesan is one.
_HARD_CHEESE: Final = (*_ITALIAN_HARD, *_EMMENTAL, *_CHEDDAR)
_SEMI_HARD_CHEESE: Final = (*_EDAM, *_GOUDA)
_BLACK_OLIVES: Final = ("černé olivy", "kalamata olivy", "black olives", "kalamata olives")
_GREEN_OLIVES: Final = ("zelené olivy", "green olives")
_SHORT_PASTA: Final = ("penne", "fusilli", "farfalle", "rigatoni", "kolínka", "vřetena", "vrtule", "makarony", "macaroni", "macaroni pasta")
_LONG_PASTA: Final = ("špagety", "linguine", "spaghetti", "linguine pasta")
_MILK: Final = ("mléko", "plnotučné mléko", "vlažné mléko", "milk", "whole milk")
_CREAM: Final = ("smetana ke šlehání", "heavy cream", "double cream", "whipping cream")
_LETTUCE: Final = ("listový salát", "hlávkový salát", "salát", "ledový salát", "římský salát", "lettuce", "lettuce leaf", "romaine lettuce", "iceberg lettuce")
_LEAVES: Final = ("mixed salad leaves", "mixed salad greens", "mixed greens", "salad leaves")
_BREAD: Final = (
    "bread", "white bread", "bread loaf", "sandwich bread", "toast bread", "bread slice", "white bread slice", "wheat bread",
    "whole wheat bread", "whole wheat bread slice", "whole grain bread", "brown bread",
)
_SUGAR: Final = ("cukr", "třtinový cukr", "sugar", "brown sugar", "light brown sugar", "cane sugar")
_VEGETABLE_STOCK: Final = ("zeleninový vývar", "vegetable broth", "vegetable stock")
_BEEF: Final = ("hovězí maso", "hovězí zadní", "beef", "beef chuck", "diced beef chuck")
_MUSTARD: Final = ("hořčice", "mustard")
# What two cooks said they use in place of each other without going to the shop
# (evals/recordings/stand_ins.tsv). Nothing that could bring an allergen or meat the name
# asked for does not have: no other plant milk, no meat stock for "stock".
_ANY_OF: Final[tuple[tuple[str, ...], ...]] = (
    (*_EDAM, *_GOUDA, "sýr gouda", "edam cheese"), _EMMENTAL, (*_CHEDDAR, "cheddar cheese", "irish cheddar cheese"), _ITALIAN_HARD,
    _BLACK_OLIVES, _GREEN_OLIVES, _LETTUCE, _LEAVES, _BREAD, _MILK, _CREAM, _SUGAR, _BEEF, _VEGETABLE_STOCK,
    ("toustový chléb", "celozrnný toustový chléb"),
    ("bageta", "bagueta", "baguette"), ("citron", "lemon"),
    ("rohlíky", "houska"),
    ("tortilly", "tortillas", "flour tortilla", "tortilla wrap"),
    ("rýže", "jasmínová rýže", "basmati rýže", "dlouhozrnná rýže", "rice", "jasmine rice", "basmati rice", "long grain rice", "long grain white rice", "white rice"),
    ("kulatozrnná rýže", "rýže arborio", "arborio rice"),
    ("mouka", "pšeničná mouka", "hladká mouka", "polohrubá mouka", "flour", "plain flour", "all-purpose flour", "wheat flour"),
    ("olej", "rostlinný olej", "slunečnicový olej", "řepkový olej", "vegetable oil", "sunflower oil", "rapeseed oil"),
    ("sádlo", "vepřové sádlo", "lard"),
    ("moučkový cukr", "cukr moučka", "powdered sugar"),
    ("ocet", "octa", "jablečný ocet", "vinný ocet", "vinegar", "white vinegar", "apple cider vinegar", "white wine vinegar", "red wine vinegar"),
    ("tvaroh", "měkký tvaroh", "jemný tvaroh", "tučný tvaroh", "polotučný tvaroh"),
    ("zakysaná smetana", "kysaná smetana", "sour cream"),
    ("hermelín", "sýr hermelín"),
    ("tofu", "neochucené tofu"),
    ("mandlové mléko", "mandlový nápoj", "almond milk"), ("sójové mléko", "sójový nápoj", "soy milk"),
    ("cibule", "červená cibule", "šalotka", "onions", "red onion", "shallots"),
    ("jarní cibulka", "čerstvá jarní cibulka", "green onions", "spring onion", "scallion"),
    ("rajčata", "cherry rajčata", "tomatoes", "cherry tomatoes", "roma tomato"),
    ("loupaná rajčata v plechovce", "drcená rajčata v plechovce", "rajčatové pyré", "drť z rajčat"),
    ("hrášek", "mražený hrášek", "green peas", "frozen peas", "frozen green peas", "frozen garden peas"),
    ("canned corn", "frozen corn", "sweet corn"),
    ("bílé zelí", "hlávkové zelí", "cabbage"),
    ("tuňák v konzervě", "konzervovaný tuňák v oleji", "tuňák v oleji", "tuňák ve vlastní šťávě"),
    ("cod", "cod fillet", "white fish fillets"),
    ("frozen berries", "mixed berries", "frozen mixed berries"),
    ("rolled oats", "oat flakes"), ("breadcrumbs", "bread crumbs"),
)
# What a recipe asks for, and what else does. One way: "olives" are any olives,
# but black ones are not green.
_ALSO: Final[tuple[tuple[tuple[str, ...], tuple[str, ...]], ...]] = (
    (("tvrdý sýr", "strouhaný tvrdý sýr", "tvrdý strouhaný sýr", "hard cheese"), ("tvrdý sýr", *_HARD_CHEESE)),
    (("polotvrdý sýr", "semi-hard cheese"), _SEMI_HARD_CHEESE),
    # The one a kitchen grates by the handful first, Parmesan after it.
    (("strouhaný sýr", "grated cheese", "sýr", "cheese"), ("polotvrdý sýr", *_SEMI_HARD_CHEESE, "tvrdý sýr", *_HARD_CHEESE)),
    (("olivy", "olives"), ("olivy", "olives", *_BLACK_OLIVES, *_GREEN_OLIVES)),
    (("těstoviny", "suché těstoviny", "sušené těstoviny", "pasta", "dried pasta"), ("těstoviny", "pasta", *_PASTA, "celozrnné těstoviny", "whole wheat pasta")),
    ((*_SHORT_PASTA, "celozrnné těstoviny", "whole wheat pasta"), ("těstoviny", "pasta", *_SHORT_PASTA)),
    (_LONG_PASTA, (*_LONG_PASTA, "těstoviny", "pasta")),
    # Not poultry: a recipe that means it says so.
    (("mleté maso", "ground meat", "minced meat"), ("mleté vepřové a hovězí maso", "mleté hovězí maso", "mleté vepřové maso",
                                                    "ground pork and beef", "ground beef", "ground pork")),
    (("chléb", "celozrnný chléb"), ("chléb", "žitný chléb", "kváskový chléb", "kmínový chléb", "celozrnný chléb")),
    (("crusty bread", "crusty bread loaf", "sourdough bread", "sourdough bread slice"), ("bread", "baguette")),
    (("bread",), ("baguette",)),
    (("celozrnná bageta",), ("bageta",)),
    (_LEAVES, _LETTUCE),
    (("lettuce",), _LEAVES),
    # Skimmed milk does for plain milk, but whole milk may be meant for a small child.
    (("skimmed milk",), _MILK),
    (("mléko", "milk"), ("skimmed milk",)),
    (("smetana na vaření",), _CREAM),
    # Strained yoghurt thins with a spoon of water, the other way it does not work.
    (("bílý jogurt", "plain yogurt", "natural irish yogurt"), ("řecký jogurt", "greek yogurt")),
    (("caster sugar",), ("sugar",)),
    (("vývar", "kuřecí vývar", "drůbeží vývar", "hovězí vývar", "stock", "broth", "chicken broth"), _VEGETABLE_STOCK),
    (("drůbeží vývar",), ("kuřecí vývar",)),
    (("houby", "čerstvé houby"), ("žampiony",)),
    (("citronová šťáva", "citronová kůra", "lemon juice"), ("citron", "lemon")),
    (("limetková šťáva", "lime juice"), ("limetka", "lime")),
    (("pažitka",), ("jarní cibulka",)),
    (("mražený špenát", "frozen spinach", "baby spinach"), ("špenát", "spinach")),
    (("red bell pepper",), ("bell pepper",)),
    (("baby potato",), ("potatoes",)),
    (("savoy cabbage",), ("cabbage",)),
    (("crisp apple", "honeycrisp apple"), ("apples",)),
    (("frozen banana",), ("bananas",)),
    (("sliced almonds",), ("almonds",)),
    (("roasted peanut",), ("peanuts",)),
    (("hrubozrnná hořčice", "dijon mustard", "yellow mustard", "english mustard"), _MUSTARD),
    (("marmeláda", "ovocná marmeláda", "jam"), ("jahodový džem", "strawberry jam")),
    (("mixed berries", "frozen berries", "frozen mixed berries", "frozen mixed berry", "mražené ovoce"), ("strawberries", "blueberries", "jahody", "borůvky")),
    (("smoked ham", "honey glazed ham", "cooked gammon ham"), ("ham",)),
    (("bacon slice", "smoked bacon lardons", "back bacon", "irish bacon"), ("bacon",)),
    (("gruyere cheese",), ("swiss cheese",)),
    (("red leicester cheese",), _CHEDDAR),
    (("canned butterbeans",), ("canned white beans",)),
)


@lru_cache(maxsize=1)
def _does_as_well() -> dict[str, tuple[str, ...]]:
    found: dict[str, dict[str, None]] = {}
    for asked, others in (*((group, group) for group in _ANY_OF), *_ALSO):
        keys = dict.fromkeys(map(food_key, others))
        for key in map(food_key, asked):
            found.setdefault(key, {}).update(keys)
    return {key: tuple(k for k in keys if k != key) for key, keys in found.items()}


def does_as_well(key: str) -> tuple[str, ...]:
    """The food_keys of what can be cooked with when a recipe asks for the food
    ``key`` and there is none: Parmesan for "tvrdý sýr", one tin of
    tomatoes for another. The best match is always the food itself, so callers
    look for that first."""
    return _does_as_well().get(key, ())


# What goes into the basket once although two dishes of the week call it differently, by the two
# cooks above (evals/recordings/one_line.tsv). The line bears the name that stands first here, the
# one that does for all the others: a lemon for its juice, whole milk for any, Edam for a grated
# one. Not one food: each stays apart in the fridge, so "there is no rapeseed oil" leaves the
# sunflower oil alone.
_ONE_LINE: Final[tuple[tuple[str, ...], ...]] = (
    ("hladká mouka", "pšeničná mouka", "plain flour", "flour"),
    ("slunečnicový olej", "sunflower oil", "řepkový olej", "rapeseed oil", "rostlinný olej"),
    ("plnotučné mléko", "whole milk", "mléko", "vlažné mléko"),
    ("heavy cream", "double cream"),
    ("tvaroh", "měkký tvaroh", "polotučný tvaroh"),
    ("eidam", "strouhaný eidam", "grated edam"), ("gouda", "strouhaná gouda"), ("ementál", "strouhaný ementál"),
    ("čedar", "irish cheddar cheese", "strouhaný čedar", "grated cheddar"),
    ("hlávkový salát", "listový salát", "salát", "lettuce", "lettuce leaf"),
    ("mixed salad leaves", "mixed salad greens", "mixed greens", "salad leaves"),
    ("mražený hrášek", "frozen peas", "frozen green peas", "frozen garden peas", "hrášek", "green peas"),
    ("rýže", "rice", "white rice", "dlouhozrnná rýže", "long grain rice"),
    ("loupaná rajčata v plechovce", "drť z rajčat"),
    ("tuňák v oleji", "konzervovaný tuňák v oleji", "tuňák v konzervě"),
    ("citron", "lemon", "citronová šťáva"), ("limetka", "lime", "limetková šťáva"),
    ("tomatoes", "roma tomato"),
    ("green onions", "spring onion", "scallion"),
    ("white bread", "bread", "bread loaf", "bread slice", "white bread slice"),
    ("whole wheat bread", "whole grain bread", "wheat bread", "brown bread", "whole wheat bread slice"),
    ("flour tortilla", "tortillas"), ("bageta", "bagueta"),
    ("brown sugar", "light brown sugar"),
    ("frozen mixed berries", "mixed berries"),
    ("ocet", "octa", "white vinegar", "vinegar"),
    ("tofu", "neochucené tofu"), ("bacon", "bacon slice"), ("rolled oats", "oat flakes"), ("breadcrumbs", "bread crumbs"),
)


@lru_cache(maxsize=1)
def _lines() -> dict[str, tuple[str, int]]:
    """A food_key to the first of its group in _ONE_LINE and its own place there."""
    found: dict[str, tuple[str, int]] = {}
    for group in _ONE_LINE:
        keys = dict.fromkeys(map(food_key, group))
        found.update({key: (next(iter(keys)), place) for place, key in enumerate(keys)})
    return found


def line_key(name: str) -> str:
    """The food_key of the shopping list: two names share it when one purchase does for both."""
    key = food_key(name)
    return _lines().get(key, (key, 0))[0]


def place_on_line(name: str) -> int:
    """Which name a line bears: the one with the lowest number."""
    return _lines().get(food_key(name), ("", 0))[1]


def is_water(name: str, name_en: str | None = None) -> bool:
    """Plain water, which counts for nothing and nobody buys. ``name_en``
    decides only for a name the table does not know (an old plan in another
    language), so a "mléko" the model translated as "water" is still milk."""
    if _WATER.fullmatch(normalize_key(name)):
        return True
    if name_en is None or not _WATER.fullmatch(normalize_key(name_en)):
        return False
    table = nutrition_reference()
    return table.lookup("cs", name) is None and table.lookup("en", name) is None


# Salt and pepper in the words recipes add to them; the table lists the plain names.
_SALT_AND_PEPPER: Final = re.compile(
    r"(?:(?:sea|table|ground|black|white|freshly|coarse|fine|mořská|kuchyňská|hrubá|jemná|mletý|celý|černý|bílý|čerstvě|"
    r"morská|kuchynská|mleté|čierne|biele) )*(?:sůl|soľ|salt|pepř|korenie|pepper)(?: (?:a|and) (?:pepř|korenie|pepper))?"
    r"(?:,? (?:to taste|podle chuti|dle chuti|podľa chuti|na \w+|\(.*\)))?",
    re.IGNORECASE,
)


# Spices the table does not flag as seasoning, since a spoon of them counts.
_SPICES: Final = frozenset({"11042", "11048", "11053"})  # cumin, nutmeg, bay leaf


# Above it a "paprika" is the vegetable, which has the name of the spice in Czech.
_PINCH_GRAMS: Final = 30


def is_always_at_home(name: str, name_en: str | None, grams: float) -> bool:
    """Water, and a pinch of salt, pepper or a dried spice of the nutrition
    table: a dish made from what is at home may have them though no list says so."""
    if is_water(name, name_en):
        return True
    said = [" ".join(text.split()) for text in (name, name_en or "")]
    table = nutrition_reference()
    found = (table.lookup("cs", said[0]), *(table.lookup("en", text) for text in said))
    known = [hit[0].seasoning or hit[0].food in _SPICES for hit in found if hit]
    # "zelená paprika" is no pepper, whatever its English name says.
    return grams <= _PINCH_GRAMS and all(known) and (
        bool(known) or any(_SALT_AND_PEPPER.fullmatch(text) for text in said)
    )
