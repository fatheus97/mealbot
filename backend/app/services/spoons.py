"""Spoonfuls, cloves of garlic and centimetres of ginger, for the small weights a recipe step still gives in grams.

The prompt asks for spoons up to 45 g (prompts/_steps.jinja) and the model keeps
to it for most days of a plan and forgets it for a whole day now and then: "2 g
soli", "30 g másla". Nobody gets the scale out for that. The weights of a spoon
are the prompt's, and the ingredient list shows the same ones with the grams
beside them (frontend/src/utils/pieces.ts).

In Czech a gram hides the case and a spoon does not ("potřete 30 g másla",
"potřete 2 lžícemi másla"), so the case is read from the preposition or the verb
before. Where that is not clear the weight stays. A spoon the model wrote itself
gets its case the same way ("přidejte 1 lžíce medu").
"""

import re
from typing import Final, NamedTuple

_MOST_GRAMS: Final = 45


class _Kind(NamedTuple):
    """Foods that weigh the same by the spoon: grams of a level teaspoon and
    tablespoon, the most grams to write in spoons, and up to how many it is a pinch."""
    teaspoon: float
    tablespoon: float
    most: float = _MOST_GRAMS
    pinch: float = 0.0


_WET: Final = _Kind(5, 15)
#: Honey and syrup are heavier than water: USDA has 21 g and 20 g to a tablespoon.
_HONEY: Final = _Kind(7, 21, most=63)
_SUGAR: Final = _Kind(4.2, 12.6)
#: A level teaspoon of salt is 6 g (https://www.nhs.uk/live-well/eat-well/food-types/salt-in-your-diet/).
#: Less than a quarter of it goes by pinches of half a gram, and the smaller one of two spoons as near: more salt is added easily, none is taken out.
_SALT: Final = _Kind(6, 18, pinch=0.75)
_TWO_PINCHES: Final = 1.3
_SPICE: Final = _Kind(2, 6, most=18, pinch=0.7)
_DRIED: Final = _Kind(1, 3, most=6, pinch=0.3)
_POWDER: Final = _Kind(2.7, 8, most=24)
_BAKING: Final = _Kind(4, 12, most=24)
_SEEDS: Final = _Kind(3.3, 10, most=30)
_SAFFRON: Final = _Kind(0.7, 2, most=1, pinch=1)
#: Fresh leaves, chopped: 14 g fills three tablespoons, of thyme and rosemary two to two and a half
#: (https://www.americastestkitchen.com/how-tos/5537-sizing-up-herbs).
_HERB: Final = _Kind(1.6, 4.7, most=20)
_WOODY: Final = _Kind(2.1, 6.3, most=20)
#: And from here up to ``most`` a handful, our own measure: a bunch from the shop has about 30 g with
#: its stems (https://nigella.com/ask/how-big-is-a-bunch-of-herbs).
_HANDFUL: Final = 8
_CLOVE_GRAMS: Final = 5
_MOST_CLOVES: Final = 6
_GINGER_GRAMS: Final = 5  # one centimetre of the root
_MOST_GINGER: Final = 6

# What the noun and its adjectives have to look like. The first that fits counts.
# A red pepper goes by the piece. Thyme and rosemary without a word more are the dried ones.
# "Petržel" is the root as well and bare "bazalka" may be a dried one, so those have to be called fresh or chopped.
# Dried yeast stays in grams: 7 g is what a sachet says.
_CZECH_FOODS: Final = (
    (re.compile(r"(?!.*čerstv)(?:.*sušen\w+ )(?:majoránky|oregana|tymiánu|bazalky|rozmarýnu|petržele|petrželky|kopru|máty|libečku)|majoránky|oregana|tymiánu|rozmarýnu"), _DRIED),
    (re.compile(r".*(?:mlet|uzen|drcen|pálivé|sušen)\w* (?:\w+ )*(?:papriky|koriandru|zázvoru|česneku|chilli|hřebíčku|anýzu)|(?:.* )?(?:pepře|kmínu|cuminu|skořice|kurkumy|kari|koření|muškátového oříšku)|(?:.* )?(?:citronové|citrónové|limetkové|pomerančové) kůry|(?:rozpustné|instantní) kávy|(?:strouhaného|nastrouhaného) (?:\w+ )?zázvoru"), _SPICE),
    (re.compile(r"(?!.*sušen)(?:(?:.* )?(?:pažitky|petrželky|máty|kopru|petrželové natě)|(?=.*(?:čerstv|sekan|trhan)).* (?:petržele|bazalky|koriandru))"), _HERB),
    (re.compile(r"(?!.*sušen)(?=.*čerstv).* (?:tymiánu|rozmarýnu)"), _WOODY),
    (re.compile(r"šafránu"), _SAFFRON),
    (re.compile(r"(?:.* )?(?:chia|sezamových|sezamového|lněných|slunečnicových|dýňových|makových) (?:semínek|semínka|semen)|(?:.* )?sezamu"), _SEEDS),
    (re.compile(r"(?:.* )?soli"), _SALT),
    (re.compile(r"(?:.* )?cukru"), _SUGAR),
    (re.compile(r"(?:kypřicího )?prášku do pečiva|jedlé sody"), _BAKING),
    (re.compile(r"(?:.* )?(?:kakaa|škrobu|mouky)"), _POWDER),
    (re.compile(r"(?:.* )?(?:medu|sirupu)"), _HONEY),
    (re.compile(r"(?:.* )?(?:oleje|másla|sádla|hořčice|octa|octu|šťávy|protlaku|omáčky|majonézy|kečupu|pesta|vody|mléka|smetany|vývaru|vína|jogurtu)"), _WET),
)
_ENGLISH_FOODS: Final = (
    (re.compile(r".*dried (?:\w+ )?(?:marjoram|oregano|thyme|basil|rosemary|parsley|dill|mint|sage|herbs)|oregano|(?:(?:finely )?chopped )?(?:thyme|rosemary)(?: leaves)?"), _DRIED),
    (re.compile(r".*(?:ground|smoked|dried|cayenne|white|black|hot) (?:\w+ )*(?:pepper|coriander|ginger|allspice|cloves|paprika)|(?:.* )?(?:cumin|cinnamon|turmeric|paprika|nutmeg|curry powder|garlic powder|onion powder|chilli powder|chili powder|chilli flakes|chili flakes|pepper flakes|garam masala|(?:five spice|pepper|turmeric|cumin|coriander|ginger|paprika|cinnamon) powder|(?:cajun|italian|taco) (?:seasoning|spice)|(?:lemon|lime|orange) zest|(?:grated|minced) (?:fresh )?ginger|caraway seeds?|cumin seeds?|(?:black|green|loose) tea(?: leaves)?)"), _SPICE),
    (re.compile(r"(?!.*dried)(?:(?:.* )?(?:parsley|cilantro|chives|mint)|(?=.*(?:fresh|chopped|torn)).* (?:basil|coriander|dill))(?: leaves)?"), _HERB),
    (re.compile(r"(?!.*dried)(?=.*fresh).* (?:thyme|rosemary)(?: leaves)?"), _WOODY),
    (re.compile(r"saffron(?: threads?)?"), _SAFFRON),
    (re.compile(r"(?:.* )?(?:sesame|chia|poppy|flax|sunflower|pumpkin) seeds?"), _SEEDS),
    (re.compile(r"(?:.* )?salt"), _SALT),
    (re.compile(r"(?:.* )?sugar"), _SUGAR),
    (re.compile(r"baking powder|baking soda|bicarbonate of soda"), _BAKING),
    (re.compile(r"(?:.* )?(?:cocoa|cocoa powder|cornflour|cornstarch|starch|flour)"), _POWDER),
    (re.compile(r"(?:.* )?(?:honey|syrup|molasses|treacle)"), _HONEY),
    (re.compile(r"(?:.* )?(?:oil|butter|lard|ghee|mustard|vinegar|juice|puree|purée|paste|sauce|mayonnaise|ketchup|pesto|water|milk|cream|stock|broth|yogurt|yoghurt|extract|essence|sriracha)"), _WET),
)

# "5–10 g", "5 g až 10 g", "1/2 g": the number is only the end of the amount, and
# a spoon for it alone would tell a wrong one.
RANGE_BEFORE: Final = re.compile(r"\d\s*(?:g|ml|ks)?\s*(?:[-–—/]|to|or|až|nebo|či)\s*$", re.IGNORECASE)
_GRAMS: Final = r"(?<![\w.,-])(?P<grams>\d+(?:[.,]\d+)?) ?(?:g|ml) "
# The adjectives are what the genitive endings say: "15 g extra panenského oleje".
# "Koření" ends like one of them, so the noun after it must not be an "a" or a "na".
_CZECH: Final = re.compile(
    _GRAMS + r"(?P<food>(?:(?:extra|bio|\w+(?:ého|ího|é|í|ých|ích)) ){0,4}(?:prášku do pečiva|chia semín\w+|(?!(?:a|i|do|na|o|po|pro|s|se|u|v|ve|z|ze)\b)\w+))"
    r"(?P<aside> \([^()]*(?:lž[ií][cč]|strouž)[^()]*\))?"
)
_ENGLISH: Final = re.compile(
    _GRAMS + r"(?:of )?(?P<food>[A-Za-zé]+(?: [A-Za-zé]+){0,4}?)(?P<aside> \([^()]*(?:spoon|clove)[^()]*\))?"
    r"(?=[.,;:)]|$| (?:and|or|in|into|to|on|onto|over|with|for|until|then|from|at|per|evenly|together|across|around|while|as|before|lightly|right|a|the)\b)"
)

# n spoons: accusative, genitive, dative, locative, instrumental.
_LZICKA: Final = {
    0.25: ("čtvrt lžičky", "čtvrt lžičky", "čtvrt lžičce", "čtvrt lžičce", "čtvrt lžičkou"),  # only salt
    0.5: ("půl lžičky", "půl lžičky", "půl lžičce", "půl lžičce", "půl lžičkou"),
    1.0: ("1 lžičku", "1 lžičky", "1 lžičce", "1 lžičce", "1 lžičkou"),
    1.5: ("1,5 lžičky",) * 5,
    2.0: ("2 lžičky", "2 lžiček", "2 lžičkám", "2 lžičkách", "2 lžičkami"),
    2.5: ("2,5 lžičky",) * 5,
}
_LZICE: Final = {
    1.0: ("1 lžíci", "1 lžíce", "1 lžíci", "1 lžíci", "1 lžící"),
    1.5: ("1,5 lžíce",) * 5,
    2.0: ("2 lžíce", "2 lžic", "2 lžícím", "2 lžících", "2 lžícemi"),
    2.5: ("2,5 lžíce",) * 5,
    3.0: ("3 lžíce", "3 lžic", "3 lžícím", "3 lžících", "3 lžícemi"),
}
_STROUZEK: Final = {
    1: ("1 stroužek", "1 stroužku", "1 stroužku", "1 stroužku", "1 stroužkem"),
    **{n: (f"{n} stroužky", f"{n} stroužků", f"{n} stroužkům", f"{n} stroužcích", f"{n} stroužky") for n in (2, 3, 4)},
    **{n: (f"{n} stroužků", f"{n} stroužků", f"{n} stroužkům", f"{n} stroužcích", f"{n} stroužky") for n in (5, 6)},
}
_CZECH_GINGER: Final = re.compile(r"(?:(?:čerstvého|oloupaného|kořene|kořenu) ){0,2}zázvoru")
_ENGLISH_GINGER: Final = re.compile(r"(?:(?:fresh|peeled) ){0,2}ginger(?: root)?")
_CZECH_GARLIC: Final = re.compile(r"(?!.*(?:sušen|mlet))(?:.* )?česneku")
_ENGLISH_GARLIC: Final = re.compile(r"((?:(?:finely|roughly|minced|crushed|chopped|sliced|grated|peeled|fresh) )*)garlic(?: cloves?)?")
_HRST: Final = ("hrst", "hrsti", "hrsti", "hrsti", "hrstí")
_SPETKA: Final = ("špetku", "špetky", "špetce", "špetce", "špetkou")
_TWO_SPETKY: Final = ("2 špetky", "2 špetek", "2 špetkám", "2 špetkách", "2 špetkami")
# What the model writes where it forgets the case.
_AS_SAID: Final = {
    "1 lžíce": _LZICE[1.0], "1 lžička": _LZICKA[1.0], "špetka": _SPETKA, "2 špetky": _TWO_SPETKY, "1 špetka": tuple(f"1 {form}" for form in _SPETKA),
    "půl lžičky": _LZICKA[0.5], "čtvrt lžičky": _LZICKA[0.25],
}
_ACCUSATIVE, _GENITIVE, _DATIVE, _LOCATIVE, _INSTRUMENTAL = range(5)
_CASE_AFTER: Final = {
    **dict.fromkeys(("z", "ze", "do", "od", "bez", "u", "polovinu", "zbytek", "pomocí", "použitím", "přidáním"), _GENITIVE),
    **dict.fromkeys(("k", "ke"), _DATIVE), **dict.fromkeys(("na", "v", "ve", "po"), _LOCATIVE),
    **dict.fromkeys(("s", "se"), _INSTRUMENTAL),
}
# "Zbývajících 15 g oleje", "dalších 15 g": the word before the amount goes by the number too.
_REST: Final = re.compile(r"\b(?:([Zz])b(?:ýva|yl|ýv)\w+|([Dd]alší)(?:ch|mi)) $")
_ADJECTIVE_BEFORE: Final = re.compile(r"(?:ých|ích|ým|ím|ými|ími|ém) $")
_VERB: Final = re.compile(r"\b(?!(?:rajčete|kuřete|jehněte|telete|selete|jste)\b)\w{2,}(?:te|me)\b")
# "Potřete čím", where a "přidejte" asks "co".
_VERB_WITH: Final = re.compile(
    r"(?:potř|pomaž|vymaž|vymaz|přeli|poli|zali|podli|posyp|zasyp|vysyp|popra|zapra|vytř|vymast|pokrop|postřík|poklaď|ozdob|přizdob|oblož|prolož"
    r"|dochu|ochu|osol|opepř|oslaď|okořeň|okysel|zakáp|zakap|pokap|zahus|zjemn|zastřík|naplň|doplň|spoj|obal)",
    re.IGNORECASE,
)
_AMOUNT: Final = re.compile(
    r"\d+(?:[.,]\d+)? ?(?:g|ml|ks)\b|(?:(?<![\w.,/-])(?:\d+(?:[.,]\d+)?|půl|čtvrt) )?\b(?:lž[ií][cč]|špetk)\w*|\bstrouž\w*|\bplechov\w*"
)
# Between two verbs, not inside "na chléb a pečivo".
_CLAUSE: Final = re.compile(r", | a (?=(?:pak |poté |potom )?\w+te\b)")


def _spoons(food: str, foods: tuple[tuple[re.Pattern[str], _Kind], ...], grams: float) -> tuple[str, float] | None:
    """("tea" | "table" | "pinch" | "hand", how many) for ``grams`` of the food, or None
    when it does not go by the spoon or no spoon comes within a fifth of it, a third for salt."""
    kind = next((kind for name, kind in foods if name.fullmatch(food)), None)
    if kind is None or not 0 < grams <= kind.most:
        return None
    if grams <= kind.pinch:
        return "pinch", 1
    if kind is _SALT and grams < _TWO_PINCHES:
        return "pinch", 2
    if kind is _HERB and grams >= _HANDFUL:
        return "hand", 1
    sizes = [("tea", n, n * kind.teaspoon) for n in _LZICKA if n >= 0.5 or kind is _SALT] + [("table", n, n * kind.tablespoon) for n in _LZICE]
    # The nearest for its own size: 10 g is as far from 8 as from 12, and only the 12 is within a fifth.
    spoon, count, weight = min(sizes, key=lambda size: abs(size[2] - grams) / size[2])
    return (spoon, count) if abs(weight - grams) <= weight / (3 if kind is _SALT else 5) + 0.01 else None


def fat_spoon() -> tuple[float, float]:
    """Grams of a teaspoon and a tablespoon of oil or butter."""
    return _WET.teaspoon, _WET.tablespoon


def seasoning_spoon(food: str) -> tuple[float, float] | None:
    """Grams of a teaspoon and of a tablespoon of salt, a ground spice or a dried herb, as a step names it."""
    kind = next((kind for name, kind in (*_CZECH_FOODS, *_ENGLISH_FOODS) if name.fullmatch(food.lower())), None)
    return (kind.teaspoon, kind.tablespoon) if kind in (_SALT, _SPICE, _DRIED) else None


def _cloves(grams: float) -> int:
    count = round(grams / _CLOVE_GRAMS)
    return count if grams >= 3 and count <= _MOST_CLOVES else 0


def _ginger(grams: float) -> int:
    length = round(grams / _GINGER_GRAMS)
    return length if grams >= 3 and length <= _MOST_GINGER else 0


def _case(sentence: str, start: int, last: tuple[int, int | None]) -> int | None:
    """The case of an amount at ``start``. ``last`` is where the amount before it
    ends in this sentence and that one's case."""
    before = sentence[:start]
    if rest := _REST.search(before):
        if rest[0].endswith(("m ", "mi ")):
            return _INSTRUMENTAL
        before = before[: rest.start()]
    word = re.search(r"(\w+) $", before)
    if word and (case := _CASE_AFTER.get(word[1].lower())) is not None:
        return case
    verb = max((m for m in _VERB.finditer(before)), key=lambda m: m.start(), default=None)
    if last[0] and (verb is None or verb.start() < last[0]):
        # A list goes on in its case. After "na 2 lžících oleje, 2 g soli" it is
        # not clear whether it is still that list, after "na 2 lžících oleje a 2 g soli" it is.
        joined = re.fullmatch(r"[^,;.()]* a ", before[last[0] :])
        return last[1] if joined or last[1] in (_ACCUSATIVE, _INSTRUMENTAL) else None
    if verb is None:
        return _ACCUSATIVE
    if verb[0].lower() == "namažte":
        # "Nakrájejte chléb na plátky a namažte je": that "na" is the other verb's.
        return _ACCUSATIVE if re.search(r"\bna\b", _CLAUSE.split(before)[-1], re.IGNORECASE) else _INSTRUMENTAL
    return _INSTRUMENTAL if _VERB_WITH.match(verb[0]) else _ACCUSATIVE


def _czech_sentence(sentence: str) -> str:
    out, done = "", 0
    last: tuple[int, int | None] = (0, None)
    found = {m.start(): m for m in _CZECH.finditer(sentence)}
    for amount in _AMOUNT.finditer(sentence):
        case = _case(sentence, amount.start(), last)
        last = (amount.end(), case)
        said = _AS_SAID.get(amount[0])
        if said and case is not None and _VERB.search(sentence, 0, amount.start()) and sentence[amount.start() - 1] != "(":
            out += sentence[done : amount.start()] + said[case]
            done = amount.end()
            continue
        match = found.get(amount.start())
        if match is None or case is None or RANGE_BEFORE.search(sentence[: amount.start()]):
            continue
        food, grams = match["food"].lower(), float(match["grams"].replace(",", "."))
        if _CZECH_GARLIC.fullmatch(food):
            if not (cloves := _cloves(grams)):
                continue
            count, text = float(cloves), _STROUZEK[cloves][case]
        elif _CZECH_GINGER.fullmatch(food):
            if not (length := _ginger(grams)):
                continue
            count, text = float(length), f"{length} cm"
        elif spoons := _spoons(food, _CZECH_FOODS, grams):
            spoon, count = spoons
            text = (_TWO_SPETKY if spoon == "pinch" and count == 2 else _SPETKA if spoon == "pinch" else _HRST if spoon == "hand" else _LZICKA[count] if spoon == "tea" else _LZICE[count])[case]
        else:
            continue
        lead = sentence[done : amount.start()]
        if rest := _REST.search(lead):
            ending = "" if case == _ACCUSATIVE or count < 2 else "mi" if case == _INSTRUMENTAL else "ch"
            lead = f"{lead[: rest.start()]}{rest[2] or f'{rest[1]}bývající'}{ending} "
        elif _ADJECTIVE_BEFORE.search(lead):  # "v rozpuštěných 15 g másla"
            continue
        elif count >= 2 or text.startswith("š"):
            lead = re.sub(r"\b([SsZzVvKk]) $", r"\1e ", lead)  # "s 30 g", "se 2 lžícemi"
        else:
            lead = re.sub(r"\b([SsZzVvKk])e $", r"\1 ", lead)
        if not (out + lead).strip():
            text = text[0].upper() + text[1:]
        out += f"{lead}{text} {match['food']}"
        done = match.end()
    return out + sentence[done:]


def _english(match: re.Match[str]) -> str:
    if RANGE_BEFORE.search(match.string[: match.start()]):
        return match[0]
    grams = float(match["grams"].replace(",", "."))
    if garlic := _ENGLISH_GARLIC.fullmatch(match["food"]):
        cloves = _cloves(grams)
        return f"{cloves} {garlic[1]}garlic clove{'' if cloves == 1 else 's'}" if cloves else match[0]
    before = match.string[: match.start()]
    article = "" if re.search(r"\b(?:the|remaining|other) $", before) else "a "
    if _ENGLISH_GINGER.fullmatch(match["food"]):
        return f"{article}{length} cm piece of {match['food']}" if (length := _ginger(grams)) else match[0]
    spoons = _spoons(match["food"].lower(), _ENGLISH_FOODS, grams)
    if spoons is None:
        return match[0]
    spoon, count = spoons
    if spoon == "pinch":
        text = f"{article}pinch" if count == 1 else "2 pinches"
    elif spoon == "hand":
        text = f"{article}handful"
    elif count == 0.5:
        text = f"half {article}teaspoon"
    elif count == 0.25:
        text = f"{article}quarter teaspoon"
    else:
        text = f"{count:g} {spoon}spoon{'' if count == 1 else 's'}"
    if not before.strip():
        text = text[0].upper() + text[1:]
    return f"{text} of {match['food']}"


def czech_spoons(step: str) -> str:
    step = re.sub(r"\b([Ll])ži(?=c(?:e|i|í|emi|ím|ích)\b)", r"\1ží", step)
    step = re.sub(r"\b([Ll])žički\b", r"\1žičky", step)
    return " ".join(_czech_sentence(sentence) for sentence in re.split(r"(?<=[.;!]) ", step))


def english_spoons(step: str) -> str:
    return _ENGLISH.sub(_english, step)
