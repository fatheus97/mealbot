"""Small repairs to how the planning model words a recipe, done in code because
the model does them right only most of the time.

Eggs go by the piece. The model works in grams, so a step said "crack 120 g eggs
into a bowl" in 429 of the 500 stored Czech recipes with eggs. The step gets the
count, and the ingredient the grams of that many whole eggs, so the list, the
step and what leaves the fridge agree.

Czech spelling. "Panvici" and its forms, Slovak or none at all, stood for "pánvi"
in about one Czech recipe in ten. Only forms that are no Czech word are listed.
Counted in 2,116 generated recipes, 2026-12-27.

Raw meat is patted dry, not washed: water splashes its bacteria around the sink
(Food Safety Authority of Ireland, "Wash Your Hands Not Raw Chicken"). One stored
recipe in eighteen washed it, all of them Czech.

The case after an amount: "300 g vepřová kýta" (amount_case.py).

Broken letters. The model now and then gets the first of a letter's two bytes
wrong and writes "asijsk©" for "asijské": 7 of 418 single recipes, 2026-12-28,
in their names and ingredients alone.

A food in a Czech title that the dish does not have (dish_title.py).

Tins. "Přidejte 200 g bílých fazolí v nálevu" leaves open whether the liquid goes
in too (the owner, cooking, 2026-12-29). The weight is what is left without it, so
a recipe that never says to drain them gets the sentence where they are first
used, and "v nálevu" goes from the steps.

Beans and chickpeas with no word of how they come. A recipe that says just "black beans" means a tin, unless it
soaks them: 15 of 58 recorded recipes with beans or chickpeas (2026-12-30), all of
them warming 240 g or so for minutes. Bought dry they would stay hard, and beans
that are not soaked and boiled hard make people ill: five hours in water at least,
fresh water, ten minutes at a hard boil; tins need nothing (Health Canada, "Lectins in
Dry Legumes"; the same soaking for chickpeas from the German BfR, read 2026-12-30). So
the name says it is a tin, and dry ones from home get the step that was missing.
"""

import re
from collections.abc import Collection, Iterable
from typing import Final

from app.core.food_words import said_at
from app.core.pulses import dried_pulses
from app.core.tins import tin_of
from app.models.plan_models import PlannedMeal
from app.services.amount_case import decline_amounts
from app.services.czech_phrases import phrases, sayings, verbs
from app.services.dish_title import honest_title, title_as_cooked
from app.services.english_phrases import plurals, units
from app.services.spoons import RANGE_BEFORE, czech_spoons, english_spoons

# One medium egg without its shell. The model takes 50 g and 60 g for an egg about
# equally often, and 55 reads both as the count it meant (120, 100 and 110 g are 2).
# frontend/src/utils/pieces.ts shows and enters eggs with the same weight, and a
# scanned pack of eggs is stored with it (api/fridge.py).
EGG_GRAMS: Final = 55
_EGG_NAME: Final = re.compile(r"(?:(?:whole|fresh|raw|large|medium|chicken|hen|free[- ]range|organic) )*eggs?")
# Less than this is a part of an egg, as in a baby's portion, and stays a weight.
_LEAST_EGG: Final = 35
_SAID_EGGS: Final = re.compile(
    r"(?<![\w.,/–-])(\d{1,2}|dvě|tři|čtyři|pět|šest|two|three|four|five|six) (?:ks |large |medium |whole |fresh |velk\w+ |čerstv\w+ |celá |celé )?(?:vejce|vajec|vajíč\w+|vajcia|eggs)\b", re.IGNORECASE,
)
_EGGS_SAID: Final = {"dvě": 2, "tři": 3, "čtyři": 4, "pět": 5, "šest": 6, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6}

_NUMBER: Final = r"(?P<grams>\d+(?:[.,]\d+)?)\s?g"
# A count the model put beside the grams itself: "(2 kusy)", "(cca 5 až 6 vajec)".
_ASIDE: Final = r"(?:\s*\((?:\w+\.? )?\d[^()]*\))?"
_CZECH_EGGS: Final = re.compile(
    rf"(?P<before>\w+)?(?P<gap>\W*)\b{_NUMBER} (?:(?P<adjective>(?!vaječn)\w+(?:ých|ého|é|á)) )?"
    rf"(?:vejce|vajec|vajíčka|vajíček|vajíčko)\b{_ASIDE}"
)
_ENGLISH_EGGS: Final = re.compile(
    rf"\b{_NUMBER} (?:of )?(?P<adjective>(?:beaten|whole|large|fresh|raw|boiled|whisked) )?eggs?\b"
    rf"(?! (?:noodle|white|yolk|wash|pasta|wrapper|roll|mixture|replacer|substitute))(?!-){_ASIDE}"
)
# The other way round: "4 vejce (240 g)", a weight the list no longer has.
_WEIGHT_BESIDE_COUNT: Final = re.compile(
    r"(\b\d+ (?:\w+ )?(?:vejce|vajec|vajíčka|vajíček|eggs?)) \((?:cca |asi |about )?\d+ ?g\)"
)
_GENITIVE_AFTER: Final = frozenset({"z", "ze", "do", "od", "u", "bez", "polovinu", "polovina", "zbytek"})
# After these the count would need a case of its own ("potřete 1 vejcem", "v
# rozšlehaném 1 vejci"), which grams hide. The weight stays: right, if clumsy.
_OTHER_CASE_AFTER: Final = re.compile(
    r"\b(?:s|se|k|ke|na|po|v|ve|o|nad|pod|mezi)\W*$|(?:ých|ích|ém|ím|ým|ými|ími) $"
    r"|\b(?:potř|pomaž|namaž|spoj|zahu[sš][tť]|oblož|ozdob|zali[jl]|přeli[jl]|poli[jl]|doplň|naplň|posyp)\w*\b[^.,;:]*$",
    re.IGNORECASE,
)

_SPELLING: Final = {
    **dict.fromkeys(("panvici", "panvi", "panviici", "pánvici"), "pánvi"),
    **dict.fromkeys(("panvice", "panve"), "pánve"),
    **dict.fromkeys(("panvu", "panvicu"), "pánev"),
    "panvička": "pánvička", "panvičku": "pánvičku", "panvičce": "pánvičce", "panvičky": "pánvičky",
    **dict.fromkeys(("nakrajte", "nakrajejte", "nakrajéjte", "nakrajějte", "nakrajjejte"), "nakrájejte"),
    **dict.fromkeys(("rozehrajte", "rozhřejte", "rozzehřejte", "rozohřejte"), "rozehřejte"),
    **dict.fromkeys(("privěďte", "priveďte", "přveďte"), "přiveďte"),
    **dict.fromkeys(("ochutte", "ochutťte"), "ochuťte"),
    **dict.fromkeys(("scedte", "scedťe"), "sceďte"),
    **dict.fromkeys(("hrci", "hrinci", "hroci"), "hrnci"),
    "stlumte": "ztlumte", "dušte": "duste", "sitku": "sítku", "lžički": "lžičky", "plechovki": "plechovky",
    "porcje": "porce", **dict.fromkeys(("stáleho", "stalého"), "stálého"), "celzia": "Celsia", "celszia": "Celsia",
    # Once to six times each in 3,483 recorded recipes, one letter away from a common word.
    **dict.fromkeys(("rozděřte", "rozděte", "rozděelte"), "rozdělte"), **dict.fromkeys(("zceďte", "oceďte", "sceďťe"), "sceďte"),
    **dict.fromkeys(("majeránky", "majoránki", "marjoránky", "majránky"), "majoránky"), "majeránka": "majoránka",
    **dict.fromkeys(("knédlíky", "knendlíky"), "knedlíky"), **dict.fromkeys(("dusťte", "dusete"), "duste"),
    "apečte": "a pečte", "anasekejte": "a nasekejte", "peřte": "pečte", "opeřte": "opepřete", "dechte": "dejte", "podušte": "poduste",
    "rozpálte": "rozpalte", "očištěte": "očistěte", "připavte": "připravte", "potrřete": "potřete", "namžte": "namažte", "naplnte": "naplňte",
    "dochutťe": "dochuťte", "mísě": "míse", "mistek": "misek", "lžici": "lžíci", "pokrličkou": "pokličkou", "kastrůlu": "kastrolu",
    "sůli": "soli", "vaječ": "vajec", "repkového": "řepkového", "papryky": "papriky", "čočki": "čočky", "šunki": "šunky", "cibulki": "cibulky",
    "cizranu": "cizrnu", "cizrnè": "cizrně", "jasminové": "jasmínové", "jahly": "jáhly", "quinoau": "quinou", "okurkek": "okurek",
    "stehien": "stehen", "gouláš": "guláš", "jížku": "jíšku", "omlety": "omelety", "guda": "gouda", "chute": "chutě",
    "rozpustěného": "rozpuštěného", "zapekací": "zapékací", "zapekacího": "zapékacího", "nezhustne": "nezhoustne", "nezhustnou": "nezhoustnou",
    "zhustne": "zhoustne", "dorůstova": "dorůžova", "vmíkejte": "vmíchejte", "lidicí": "pokličkou", "oloupte": "oloupejte", "naklapněte": "naklepejte", "stehem": "stehen",
    "opečádané": "opečené", "toasty": "tousty", "mažte": "namažte", "sladkej": "sladké", "eidami": "eidamu", "mozzaarelly": "mozzarelly", "vyzmažte": "vymažte", "toastovém": "toustovém", "toastový": "toustový", "toastového": "toustového", "quinoi": "quinoy", "kracherů": "krekrů", "zcezené": "scezené", "dusené": "dušené", "změknnutí": "změknutí", "constantního": "stálého", "konstantního": "stálého",
    # In the names of dishes.
    **dict.fromkeys(("jahlová", "jehlová"), "jáhlová"), "talír": "talíř", "duřenou": "dušenou", "síčková": "svíčková",
}
_MISSPELT: Final = re.compile(rf"\b(?:{'|'.join(_SPELLING)})\b", re.IGNORECASE)

# Only as what the verb washes. After "po" and "s" it stands in another case
# ("po kuřecím mase omyjte ruce"), and washing hands and boards then is right.
# Bones go from the tap into a pot of water, so they are not dried.
_MEAT: Final = (
    r"(?:(?:kuřec|krůt|kach[nň]|hus|telec|hověz|jehněč|králič)(?:í|ího|ích)|vepřov(?:é|ého|ou|á|ých)"
    r"|(?:krůt|kachn|hus)[auy]|kuře(?:te)?|králíka?|mas[oa])\b(?! kost)"
)
_ADJECTIVES: Final = r"(?:(?!uzen)\w+(?:é|ého|ou|í|ího|ích|ých) ){0,2}?"
_WASH: Final = r"(?P<wash>omyjte|umyjte|opláchněte|propláchněte)\b"
_WASHED_MEAT: Final = re.compile(
    rf"\b{_WASH}(?: a osušte)?(?P<meat>(?: a \w+jte)?(?: \d+ k?g)? {_ADJECTIVES}{_MEAT})(?P<rest>[^.;]*)", re.IGNORECASE
)
# The meat has to open the clause, so that no "prkénko od kuřecího masa" comes before it.
_MEAT_WASHED: Final = re.compile(
    rf"(?P<meat>(?:^|[.,;:] )(?:(?:mezitím|poté|pak|nejprve) )?(?:\d+ k?g )?{_ADJECTIVES}{_MEAT}"
    rf"(?: (?!a\b|\w+te\b)\w+){{0,5}}(?: \([^()]*\))?) {_WASH}(?:(?:,| a) osušte\b)?(?=[,.;]| a |$)", re.IGNORECASE
)
_WATER: Final = re.compile(r"^((?: \w+){0,2}?)(?:(?: pod| ve?)(?: \w+){0,2}?|(?: studenou| čistou| tekoucí)*) vod(?:ou|ě)\b")
# "Omyjte maso a 200 g mrkve": the carrots still want washing.
_AND_OTHERS: Final = re.compile(r"^((?: \w+){0,2}?) a (?!(?:\w+ ){0,3}\w+te\b)")
_DRIED_TOO: Final = re.compile(r"(?:,| a)(?: důkladně)? osušte(?: (?:je|ho|ji|jej|maso))?\b")


# C2 written for C3 as the first byte: each letter is 0x40 above its symbol.
_BROKEN: Final = re.compile(r"(?<=[^\W\d_])[©½¡]")


# ";oct" and "canonical_name_onion", seen in 5 of 8,000 names.
_GARBLED: Final = re.compile(r"^(?:\W+|canonical_name_)+")


def mend_letters(meals: Iterable[PlannedMeal]) -> None:
    """Put é, ý and á back where the model wrote ©, ½ and ¡ inside a word, in
    place. Before the allergen screen: "ml©ko" is milk."""
    def mended(text: str) -> str:
        return _BROKEN.sub(lambda m: chr(ord(m[0]) + 0x40), text)

    for meal in meals:
        meal.name = mended(meal.name)
        meal.meal_type_label = mended(meal.meal_type_label)
        meal.steps = [mended(step) for step in meal.steps]
        for ing in meal.ingredients:
            ing.name = _GARBLED.sub("", mended(ing.name)) or ing.name


def is_egg(english: str | None) -> bool:
    """Whether the English name says hen's eggs. Not a quail egg, not egg whites."""
    return _EGG_NAME.fullmatch((english or "").strip().lower()) is not None


def _count(grams: float) -> int | None:
    return max(1, round(grams / EGG_GRAMS)) if grams >= _LEAST_EGG else None


def _as_cracked(cracked: list[int], grams: float) -> int | None:
    """180 g and "crack 4 eggs" are four: the model takes 45 to 60 g for one."""
    return cracked[0] if len(cracked) == 1 and cracked[0] and 40 <= grams / cracked[0] <= 70 else None


def _czech_eggs(match: re.Match[str]) -> str:
    before, gap = match["before"] or "", match["gap"]
    start = f"{before}{gap}"
    count = _count(float(match["grams"].replace(",", ".")))
    until = match.string[: match.start("grams")]
    if count is None or RANGE_BEFORE.search(until) or _OTHER_CASE_AFTER.search(until):
        return match[0]
    genitive = before.lower() in _GENITIVE_AFTER and not gap.strip()
    if genitive and before.lower() in ("z", "ze"):
        start = f"{before[0]}{'e' if count in (2, 3, 4) else ''}{gap}"
    many = genitive and count > 1 or count > 4
    noun = "vajec" if many else "vejce"
    adjective = ""
    if match["adjective"]:
        stem = re.sub(r"(?:ých|ého|é|á)$", "", match["adjective"])
        ending = "ých" if many else "ého" if genitive else "é" if count == 1 else "á"
        adjective = f"{stem}{ending} "
    return f"{start}{count} {adjective}{noun}"


def _english_eggs(match: re.Match[str]) -> str:
    count = _count(float(match["grams"].replace(",", ".")))
    if count is None or RANGE_BEFORE.search(match.string[: match.start()]):
        return match[0]
    return f"{count} {match['adjective'] or ''}{'egg' if count == 1 else 'eggs'}"


def _spelt(match: re.Match[str]) -> str:
    word = _SPELLING[match[0].lower()]
    return word[0].upper() + word[1:] if match[0][0].isupper() else word


def _dried(match: re.Match[str]) -> str:
    rest = _DRIED_TOO.sub("", _WATER.sub(r"\1", match["rest"]), count=1)
    rest = _AND_OTHERS.sub(rf"\1 a {match['wash'].lower()} ", rest)
    return f"{'Osušte' if match['wash'][0].isupper() else 'osušte'}{match['meat']}{rest}"


def _dry_meat(step: str) -> str:
    return _MEAT_WASHED.sub(r"\g<meat> osušte", _WASHED_MEAT.sub(_dried, step))


WORDING: Final = 1

# Food in a tin that is weighed drained: how its steps mention it, and the sentence
# for it. Tuna is drained, not rinsed.
_CZECH_TINS: Final = (
    (re.compile(r"\bfazol", re.I), "Fazole z plechovky slijte a propláchněte vodou."),
    (re.compile(r"\bcizrn", re.I), "Cizrnu z plechovky slijte a propláchněte vodou."),
    (re.compile(r"\bčočk", re.I), "Čočku z plechovky slijte a propláchněte vodou."),
    (re.compile(r"\bluštěnin", re.I), "Luštěniny z plechovky slijte a propláchněte vodou."),
    (re.compile(r"\bhráš", re.I), "Hrášek z plechovky slijte a propláchněte vodou."),
    (re.compile(r"\bhrách|\bhrach", re.I), "Hrách z plechovky slijte a propláchněte vodou."),
    (re.compile(r"\bkukuři", re.I), "Kukuřici z plechovky slijte a propláchněte vodou."),
    (re.compile(r"\btuňák", re.I), "Tuňáka z plechovky slijte."),
)
_ENGLISH_TINS: Final = (
    (re.compile(r"\b(?:butter)?beans?\b", re.I), "Drain and rinse the canned beans."),
    (re.compile(r"\b(?:chickpea|garbanzo)s?\b", re.I), "Drain and rinse the canned chickpeas."),
    (re.compile(r"\blentils?\b", re.I), "Drain and rinse the canned lentils."),
    (re.compile(r"\bpeas?\b", re.I), "Drain and rinse the canned peas."),
    (re.compile(r"\b(?:sweet)?corn\b", re.I), "Drain and rinse the canned sweetcorn."),
    (re.compile(r"\btuna\b", re.I), "Drain the canned tuna."),
)
# "(240 g po slití)" and "(240 g drained)" give the weight and ask for nothing.
_DRAINED: Final = re.compile(
    r"\b(?:slijt|slejt|slít\b|slit[éáýo]|sceď|scezen|okap|propláchn|opláchn)|\bdrain(?:ed(?! ?\)))?\b|\brins(?:e|ed)\b", re.I
)
_IN_BRINE: Final = re.compile(r" ve? (?:slaném |vlastním )?nálevu\b| in (?:salted water|brine)\b", re.I)


def _drain_tins(meal: PlannedMeal, tins: tuple[tuple[re.Pattern[str], str], ...]) -> None:
    """Say once, at the step that first uses it, that a tin is drained."""
    drained = [ing.name for ing in meal.ingredients if (tin := tin_of(ing.name, ing.name_en)) and tin.drained]
    if not drained:
        return
    meal.steps = [_IN_BRINE.sub("", step) for step in meal.steps]
    for food, sentence in tins:
        uses = [i for i, step in enumerate(meal.steps) if food.search(step)]
        if uses and any(food.search(name) for name in drained) and not any(_DRAINED.search(meal.steps[i]) for i in uses):
            meal.steps[uses[0]] = f"{sentence} {meal.steps[uses[0]]}"


#: Lentils and split peas are cooked from dry, without soaking.
_SOAKED: Final = re.compile(r"fazole|cizrna|beans?|chickpeas?|garbanzos?")
_SAID_DRY: Final = re.compile(r"\b(?:suš|such|dried\b|dry\b)")
SOAKS: Final = re.compile(r"\b(?:na)?(?:moč|máč)|\bpřes noc\b|\bsoak|\bovernight\b", re.I)
_CZECH_NAME: Final = re.compile(r"fazole|cizrna")


def needs_soaking(name: str) -> bool:
    return bool(_SOAKED.search(name.lower())) and bool(dried_pulses([name]))


_SOAKED_IN: Final = re.compile(r"\b(?:vod[auy]|sůl|soda|water|salt|baking soda)\b", re.IGNORECASE)


def is_soaked(name: str, meal: PlannedMeal) -> bool:
    """Whether the recipe soaks ``name``: not where it soaks the rice, or leaves the chicken overnight."""
    others = [ing.name for ing in meal.ingredients if ing.name != name and not _SOAKED_IN.search(ing.name)]
    return any(
        SOAKS.search(said) and (said_at(name, said) is not None or not any(said_at(o, said, listed=True) is not None for o in others))
        for step in meal.steps for said in re.split(r"(?<=[.!?]) ", step)
    )


def say_how_pulses_come(meals: Iterable[PlannedMeal], *, home: Collection[str], tins: bool = True) -> None:
    """Call beans and chickpeas a tin where the recipe uses them as one, in place.

    ``home``: names in the fridge. What is there keeps its name, and when it is dry
    and the steps never soak it, they do now. ``tins``: False for a baby, who gets
    none (salt)."""
    at_home = {name.strip().casefold() for name in home}
    for meal in meals:
        dry: list[str] = []
        for ing in meal.ingredients:
            if not needs_soaking(ing.name) or is_soaked(ing.name, meal):
                continue
            czech = bool(_CZECH_NAME.search(ing.name.lower()))
            if ing.name.strip().casefold() in at_home or not tins or _SAID_DRY.search(ing.name.lower()):
                dry.append(
                    f"Den předem namočte do studené vody: {ing.name}. Pak vodu slijte, zalijte čistou "
                    "a vařte doměkka, prvních 10 minut prudce." if czech else
                    f"The day before, soak in cold water: {ing.name}. Then drain, cover with fresh water "
                    "and boil until soft, the first 10 minutes hard."
                )
                continue
            if ing.name_en and needs_soaking(ing.name_en):
                ing.name_en = f"canned {ing.name_en}"[:100]
            tinned = "Canned " if ing.name[:1].isupper() else "canned "
            ing.name = (f"{ing.name} v konzervě" if czech else tinned + ing.name[:1].lower() + ing.name[1:])[:100]
        meal.steps = dry + meal.steps


#: Meat with bacteria all the way through, not only on its outside. A steak or a joint of beef
#: or lamb may stay pink. UK Food Standards Agency, "Cooking your food", 2 and 4.2.
_THROUGH: Final = re.compile(
    r"\b(?:kuř[ea]|kurac|kurč|krůt|morč|morac|kach[nň]|kačac|kačic|vepř|bravč|(?<!hovězí )panenk|krkovi[cč]|sekan|karbanát|fašír|burger|klobás|čevap|játr|jater|pečeň\b|ledvink|srdíčk|králi[kč]"
    r"|mlet\w+ (?:\w+ )?(?:mas|mäs|hověz|hoväd|jehn|jahň|telec|teľac)"
    r"|chicken|turkey|duck|goose|poultry|pork|(?:minced|ground) (?:beef|lamb|meat|veal)|mince\b|meatball|patt(?:y|ies)\b|sausage|livers?\b|rabbit)", re.IGNORECASE,
)
_WHOLE_CUT: Final = re.compile(r"\b(?:steak|hověz|hoväd|jehn|jahň|telec|teľac|beef|lamb|veal|venison|sirloin|ribeye|losos|tuňák|tuniak|salmon|tuna)", re.IGNORECASE)
_BROTH: Final = re.compile(r"\w+ (?:vývar|bujón|stock|broth|bouillon)\w*", re.IGNORECASE)
#: "Dokud jsou uvnitř stále růžová". Not "dokud nejsou růžová", nor "dorůžova", which is golden.
_STAYS_PINK: Final = re.compile(
    r",? (?:dokud|než|až|aby|kým)(?: (?!ne(?!j)|nej?s|ztrat|strat|přestan|prestan|zmiz)\w+){0,6} (?P<colour>růžov|ružov)[áéý]\b(?: (?:uvnitř|uprostřed|vnútri))?(?= *(?:[.,;)]|$))",
    re.IGNORECASE,
)
_ENGLISH_PINK: Final = re.compile(
    r"(?P<till>\b(?:until|for|to|so|while|but)(?: (?:that|it|they|the|is|are|stays?|remains?|livers?|meat|still)){0,4} )?"
    r"(?P<be>\b(?:be|is|are|stays?|remains?|leave it|serve(?: it)?) )?(?<!its )(?<!their )(?<!any )(?<!the )(?<!of )(?<!no longer )(?<!not )(?<!never )(?<!no )(?<!n't )(?:(?:still|just|slightly|lightly|barely|a little|a touch|a bit) )*\b(?:medium[- ]rare|rare|pink)"
    r"(?: (?:inside|in the (?:middle|cent(?:er|re))))?(?= *(?:[.,;)]|$))", re.IGNORECASE,
)
_LIVER: Final = re.compile(r"\b(?:(?P<czech>játr(?!ov)|jater)|(?P<slovak>pečeň\b)|livers?\b(?! (?:p[aâ]t[eé]|spread|sausage|dumpling)))", re.IGNORECASE)
_FRIED: Final = re.compile(r"opék|opeč|opek|smaž|orest|restuj|\b(?:fry|sear|saut[eé]|cook|brown)\b", re.IGNORECASE)
_SAYS_DONE: Final = re.compile(r"(?:růžov|ružov)(?!\w* (?:pepř|sol|sůl|koren))|propeč|prepeč|pink(?! (?:pepper|salt))|cooked through", re.IGNORECASE)


def cook_through(meals: Iterable[PlannedMeal]) -> None:
    """No poultry, pork, liver or minced meat is left pink, in place. The model likes
    chicken livers so, and a small child may eat them."""
    for meal in meals:
        foods = _BROTH.sub("", "; ".join(ing.name for ing in meal.ingredients))
        only_such = _THROUGH.search(foods) is not None and _WHOLE_CUT.search(foods) is None
        for at, step in enumerate(meal.steps):
            if only_such or _THROUGH.search(_BROTH.sub("", step)):
                meal.steps[at] = _ENGLISH_PINK.sub(lambda m: f"{m['be'] or 'until '}cooked through", _STAYS_PINK.sub(
                    lambda m: ", kým vnútri nezmizne ružová farba" if m["colour"].lower() == "ružov" else ", dokud uvnitř nezmizí růžová barva", step,
                ))
        if any(_SAYS_DONE.search(step) for step in meal.steps):
            continue
        for at, step in reversed([*enumerate(meal.steps)]):
            if (liver := _LIVER.search(step)) and _FRIED.search(step):
                meal.steps[at] += " Uvnitř už nesmí být růžová." if liver["czech"] else " Vnútri už nesmie byť ružová." if liver["slovak"] else " No pink may be left inside."
                break


#: One, two to four, more: "1 minutu", "3 minuty", "5 minut".
_CZECH_TIMES: Final = {"min": ("minutu", "minuty", "minut"), "h": ("hodinu", "hodiny", "hodin"), "s": ("sekundu", "sekundy", "sekund")}
_SLOVAK_TIMES: Final = {"min": ("minútu", "minúty", "minút"), "h": ("hodinu", "hodiny", "hodín"), "s": ("sekundu", "sekundy", "sekúnd")}
#: "Dalších 5 minut", but "další 3 minuty".
_A_FEW: Final = {
    "dalších": "další", "posledních": "poslední", "prvních": "první", "zbývajících": "zbývající", "následujících": "následující",
    "zbylých": "zbylé", "každých": "každé", "celých": "celé", "ďalších": "ďalšie", "posledných": "posledné", "prvých": "prvé",
}
_TIME: Final = re.compile(
    # What asks for "po dobu 3 minut".
    r"(?P<of>\b(?:dob[uy]|během|behem|počas|průběhu|priebehu|do|od|z|ze|zo|kolem|okolo|bez|místo|namiesto) )?"
    rf"(?:(?P<which>{'|'.join(_A_FEW)}) )?"
    r"(?P<n>(?:\d+(?:[.,]\d+)? ?(?:[-–]|až|or|to) ?)?(?P<last>\d+(?:[.,]\d+)?))[ \u00a0]?"
    r"(?P<unit>min(?:utes?|ut[uy]?|út[uy]?|s)|h(?:ours?|odin[uy]?|odín)|s(?:econds?|ekund[uy]?|ekúnd))\b", re.IGNORECASE,
)
_ENGLISH_STEP: Final = re.compile(r"\b(?:the|until|for|and|with)\b", re.IGNORECASE)
#: What Slovak has and Czech has not: "restujte" and "nalijte" are said in both.
_SLOVAK: Final = re.compile(r"[ľĺŕô]|ajte\b")
#: Slovenian and Croatian say "dodajte" too, and write none of these.
_ACCENTS: Final = re.compile(r"[áéíóúýäľĺŕôňťď]")


def _times(step: str, words: dict[str, tuple[str, str, str]]) -> str:
    """ "Vařte 10 minutes" and "povařte 2 minut" as one says it."""
    def said(match: re.Match[str]) -> str:
        last = float(match["last"].replace(",", "."))
        one, few, many = words["min" if match["unit"][0] in "mM" else match["unit"][0].lower()]
        which, of = match["which"], match["of"] or ""
        if of:
            unit = few if last == 1 or last % 1 else many
        else:
            unit = one if last == 1 else few if last < 5 or last % 1 else many
        if which and not of and unit == few:
            few_of = _A_FEW[which.lower()]
            which = few_of.capitalize() if which[0].isupper() else few_of
        return f"{of}{which + ' ' if which else ''}{match['n']} {unit}"

    return step if _ENGLISH_STEP.search(step) else _TIME.sub(said, step)


#: "Sced'te": the hook of ď, ť and ň typed as an apostrophe.
_APOSTROPHE: Final = re.compile(r"([dtn])['’´](?=te\b)")
#: "150.0 g", the number as the program has it.
_POINT_ZERO: Final = re.compile(r"\b(\d+)\.0(?= ?[^\W\d_])")


def _hooked(match: re.Match[str]) -> str:
    return {"d": "ď", "t": "ť", "n": "ň"}[match[1]]


def _czech(step: str) -> str:
    step = _times(_dry_meat(verbs(_MISSPELT.sub(_spelt, _APOSTROPHE.sub(_hooked, step)))), _CZECH_TIMES)
    # The case first: "2 g sůl" goes by the spoon only as "soli".
    return phrases(_WEIGHT_BESIDE_COUNT.sub(r"\1", _CZECH_EGGS.sub(_czech_eggs, czech_spoons(decline_amounts(step)))))


def _english(step: str) -> str:
    return plurals(_WEIGHT_BESIDE_COUNT.sub(r"\1", _ENGLISH_EGGS.sub(_english_eggs, english_spoons(units(step)))))


def tidy_wording(meals: Iterable[PlannedMeal]) -> None:
    """Put eggs, spoons, washed meat, the Czech spelling and the case after an amount right, in place. The steps tell the
    language, and a recipe that shows neither Czech nor English stays as it is.
    Slovak shares "vajec", "soli" and a right "panvici" with Czech but has no ě, ř,
    ů or "nakrájejte", and Norwegian shares "egg" and "salt" with English."""
    for meal in meals:
        cracked = [_EGGS_SAID.get(said[1].lower()) or int(said[1]) for step in meal.steps for said in _SAID_EGGS.finditer(step)]
        for ing in meal.ingredients:
            if is_egg(ing.canonical_name or ing.name_en) and (count := _as_cracked(cracked, ing.quantity_grams) or _count(ing.quantity_grams)):
                ing.quantity_grams = float(EGG_GRAMS * count)
                ing.canonical_name = "egg"  # what the lists count pieces by
        _tidy_steps(meal)


def with_tidy_steps(meal: PlannedMeal) -> PlannedMeal:
    """The same for the steps of a recipe stored before ``PlannedMeal.wording``, as a
    copy: what was sent is still compared with what was generated. The amounts
    stay, the shopping list and the fridge went by them."""
    if meal.wording is None:
        meal = meal.model_copy()
        _tidy_steps(meal)
    return meal


def _tidy_steps(meal: PlannedMeal) -> None:
    meal.steps = [_POINT_ZERO.sub(r"\1", step) for step in meal.steps]
    text = " ".join(meal.steps)
    # An English recipe may name a food of the fridge in Czech: "300 g kuřecích prsou".
    english = re.search(r"\b(?:the|until|with)\b", text) is not None
    if re.search(r"[dhjk]ejte\b" if english else r"[ěřůĚŘŮ]|[dhjk]ejte\b", text):
        meal.steps = [_czech(step) for step in meal.steps]
        said = [*(ing.name for ing in meal.ingredients), *meal.steps]
        name = title_as_cooked(honest_title(sayings(_MISSPELT.sub(_spelt, meal.name)), said), said)
        meal.name = name[:1].upper() + name[1:]
        _drain_tins(meal, _CZECH_TINS)
    elif english:
        meal.steps = [_english(step) for step in meal.steps]
        meal.name = title_as_cooked(meal.name, [*(ing.name for ing in meal.ingredients), *meal.steps])
        _drain_tins(meal, _ENGLISH_TINS)
    elif _SLOVAK.search(text) and _ACCENTS.search(text):
        meal.steps = [_times(step, _SLOVAK_TIMES) for step in meal.steps]
    meal.wording = WORDING
