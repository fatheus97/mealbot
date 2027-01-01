"""A dish with broth or soy sauce has its salt already. The model adds a teaspoon more.

Grams of salt in 100 g are the American table's (USDA FoodData Central, SR Legacy, sodium times 2.54).
"""

import re
from collections.abc import Container, Iterable
from functools import partial
from typing import Final

from app.core.ages import AgeBand
from app.core.dietary import DietType
from app.core.meal_types import MAIN_MEALS
from app.models.plan_models import PlannedMeal
from app.services.step_order import serving_apart

_SALT: Final = re.compile(r"(?:\w+ )?(?:sůl|soľ|salt)", re.IGNORECASE)
_UNSALTED: Final = re.compile(r"nesolen|neslan|bez soli|unsalted|no.salt|low.(?:sodium|salt)|reduced.(?:sodium|salt)|snížen", re.IGNORECASE)
#: The first that fits counts. Broth is the one from a carton or a cube with water, not the powder.
#: Only what the whole pot tastes of: sausages next to potatoes do not salt the potatoes.
_SALTY: Final = tuple((re.compile(names, re.IGNORECASE), share) for names, share in (
    (r"\bs[oó]j\w* omáč|\bsoy sauce|\btamari|\bshoyu", 0.14),
    (r"rybí omáč|fish sauce", 0.2),
    (r"ústřicov\w* omáč|oyster sauce", 0.07),
    (r"\bmiso\b", 0.09),
    (r"bujón|bouillon|stock cube|kostk\w* (?:\w+ )?vývar|vývar\w* (?:v prášku|v kostce|kostk)|(?:broth|stock) powder", 0.6),
    (r"vývar|\bbroth\b|\bstock\b", 0.008),
))
_SPOON: Final = re.compile(
    r"(?P<cz>(?:půl|čtvrt|\d+(?:,\d)?) lžičk(?P<case>u|y|ou|ami)|(?:pol|štvrť|\d+(?:,\d)?) lyžičk(?P<sk>u|y|ou|ami)) soli\b"
    r"|(?P<en>(?:half a teaspoon|(?:a )?quarter teaspoon|(?:\d+(?:\.\d)?|a|one) teaspoons?) of|(?<![\d.,])\d+(?:\.\d+)? tsp(?: of)?) (?=(?:\w+ ){0,2}salt\b)", re.IGNORECASE,
)
_PINCH: Final = re.compile(r"(?P<two>2 )?(?:(?P<cz>špet\w+)|(?P<sk>štip\w+)|(?P<en>pinch(?:es)?))(?: soli\b| of (?:\w+ )?salt\b)", re.IGNORECASE)
_IN_WATER: Final = re.compile(r"\bvod[auyě]|\bvodou|\bwater", re.IGNORECASE)
_SERVES: Final = re.compile(r"(?:serve|ladle|garnish|plate|divide|spoon|podávejte|podávajte|rozdělte|rozdeľte|nalijte do (?:misek|misiek|talířů)|dobrou chuť|dobrú chuť)\b", re.IGNORECASE)
#: The same inside a sentence, where "divide" and "spoon" are still cooking.
_AND_SERVES: Final = re.compile(r"\b(?:serve|podávejte|podávajte|servírujte)\b|\bna (?:talíř|tanier)", re.IGNORECASE)
_TASTED: Final = re.compile(r"ochutn|dle chuti|podle chuti|podľa chuti|\btaste\b", re.IGNORECASE)
_SWEET: Final = re.compile(r"\b(?:cukr(?!ov[áéýo]\w* (?:kukuřic|hrách|hráš|řep))\w*|sugar(?! (?:snap|pea|beet))|med|medu|džem\w*|kaka\w+|čokolád\w*|javor\w*|honey|jam|cocoa|chocolate|maple)\b", re.IGNORECASE)
#: Above this share of the weight the sugar makes a dish sweet; below it, it is in the cabbage.
_SWEET_DISH: Final = 0.03
_SENTENCE: Final = re.compile(r"[^.;]*(?:\.\d[^.;]*)*[.;]?")
_TEASPOON: Final = 6.0
#: A pinch is half a gram, in teaspoons.
_PINCHED: Final = 0.5 / _TEASPOON
#: Rice in so much water drinks it up with the salt. In more, or where something is drained, the salt goes with the water.
_DRUNK_UP: Final = re.compile(r"(?=.*(?:rýž|ryž|rice|quino|kuskus|couscous|bulgur)).*\b[1-5]\d\d ?ml\b", re.IGNORECASE)
_DRAINED: Final = re.compile(r"\bsc[ei][dď]|\bsl[ei]j|\bzceď|\bdrain", re.IGNORECASE)
#: A teaspoon of six grams on 300 g of chicken is two per cent. A cook puts on about one.
_MEAT: Final = re.compile(
    r"\b(?:kuřec|krůt|kachn|vepř|hověz|jehn|telec|mas[oa]\b|steak|ryb[auy]\b|losos|tresk|pstruh|filet|kurac|morčac|bravč|hoväd|mäs[oa]\b"
    r"|chicken|turkey|duck|beef|pork|lamb|veal|meat\b|fish\b|salmon|cod\b|trout|tuna|fillet|sirloin)", re.IGNORECASE,
)
_WITH_IT: Final = re.compile(
    r"brambor|zemiak|potato|zelenin|vegetab|vývar|broth|stock|omáčk|sauce|rajč|tomat|rýž|ryž|rice|těstov|pasta|cibul|onion|mrkv|carrot|cuket|zucchini|strouhank|breadcrumb|mouk|flour|vej|egg",
    re.IGNORECASE,
)
_MOST_ON_MEAT: Final = 0.0125
#: So much of its weight is salt in a dish that is well salted; in bread it is more.
_WELL_SALTED: Final = 0.007
#: How a cook says so much of a spoon: in Czech after a verb and after "s", and in English.
_SIZES: Final = {
    _PINCHED: ("špetku", "špetkou", "a pinch of "), 0.25: ("čtvrt lžičky", "čtvrt lžičkou", "a quarter teaspoon of "),
    0.5: ("půl lžičky", "půl lžičkou", "half a teaspoon of "), 1.0: ("1 lžičku", "1 lžičkou", "1 teaspoon of "),
}
_EGG: Final = re.compile(r"(?:\w+ )?(?:vejce|vajc(?:e|ia)|vajíčk[oa]|eggs?)", re.IGNORECASE)
_BEATEN: Final = re.compile(r"vej|vajc|vajíč|\beggs?\b", re.IGNORECASE)
_THREE_EGGS: Final = 150
_FIVE_EGGS: Final = 290
_BRINGS_SALT: Final = re.compile(
    r"\bsýr|\bsyr|eidam|gouda|čedar|cheddar|parmez|parmaz|\bfeta|balkán|halloumi|(?<!ricotta )cheese|šunk|ham\b|párk|párok|sausage|klobás|slanin|bacon|salám|salami|prosciut|chorizo|oliv[ay]\b|olives",
    re.IGNORECASE,
)
_SALTY_BESIDE: Final = 40
_FLOUR: Final = re.compile(r"\bmouk|\bmúk|flour|vločk|\boats?\b", re.IGNORECASE)
_EGGS_IN_DOUGH: Final = 50
_ONE_PINCH: Final = re.compile(r"(?:\b(?:1|a|one) )?(?:\bpinch of (?=(?:\w+ )?salt\b)|\b(?:špetku|špetkou|štipku|štipkou)(?= soli\b))", re.IGNORECASE)
#: What is boiled in water that is poured away, or in as much as it takes.
_BOILED: Final = re.compile(
    r"brambor|batát|zemiak|potato|těstovin|cestovin|špaget|penne|nudl|rezanc|pasta\b|spaghetti|macaroni|noodle|rýž|ryž|\brice|quino|bulgur", re.IGNORECASE,
)
_BOILS: Final = re.compile(r"\b(?:u|po|do)?vař|\b(?:u|po)?var[ít]|\bboil|\bcook\b|\bsimmer", re.IGNORECASE)
_THE_WATER: Final = re.compile(
    r"\b(?:(?:ve?|vo|so?|se) )?(?:(?:vroucí|vařící|vriac\w+|studen\w+|horkou|horké) )?(?P<cz>vod(?:ou|ě|e))\b"
    r"|\bdo (?:(?:vroucí|vařící|vriacej|studené|studenej|horké) )?(?P<into>vody)\b"
    r"|\b(?:in|of|with|bring) (?:(?:boiling|simmering|cold|hot|fresh|a pot of|plenty of|enough) )*(?P<en>water)\b", re.IGNORECASE,
)
_WASHED: Final = re.compile(r"(?:rins|wash|soak|proplách|opláchn|omyj|umyj|namoč|\bpod\b|under)(?:(?! (?:and|then|a|poté|pak|potom) )[^,;])*$", re.IGNORECASE)
_STEAMED: Final = re.compile(r"steam|\bpář|\bpar[eou]|vej|vajc|\begg", re.IGNORECASE)
_SAID_SALT: Final = re.compile(r"\bsol|\bsůl|\bsoľ|osol|\bsalt", re.IGNORECASE)
_MEASURED: Final = re.compile(r"\d ?(?:ml|l|g|cups?) (?:(?:of|cold|hot|boiling|studen\w+|hork\w+|vroucí|vriac\w+|teplé|teplej) ){0,2}(?:vod|water)", re.IGNORECASE)
_SALTED: Final = {"vodou": "osolenou vodou", "vodě": "osolené vodě", "vode": "osolenej vode", "water": "salted water"}
_TO_TASTE: Final = {
    "cz": "Jídlo ochutnejte a podle potřeby dosolte.",
    "sk": "Jedlo ochutnajte a podľa potreby dosoľte.",
    "en": "Taste the dish and add salt if it needs any.",
}


def salt_to_taste(meals: Iterable[PlannedMeal]) -> None:
    """Where broth, soy sauce and the like bring at least as much salt as the recipe adds, the
    teaspoons become a pinch and the last step says to add salt to taste. In place. What goes into the
    water for rice and pasta stays."""
    for meal in meals:
        added = sum(ing.quantity_grams for ing in meal.ingredients if _SALT.fullmatch(ing.name.strip()))
        if not added or in_broth_and_sauces(meal) < added:
            continue
        before = after = 0.0
        language = ""
        steps = []
        for step in meal.steps:
            told = ""
            for sentence in _SENTENCE.findall(step):
                pinches = sum(2 if pinch["two"] else 1 for pinch in _PINCH.finditer(sentence)) * _PINCHED
                before += pinches
                after += pinches
                for spoon in _SPOON.finditer(sentence):
                    before += _teaspoons(spoon[0])
                    after += _teaspoons(spoon[0]) if _IN_WATER.search(sentence) else _PINCHED
                    if not _IN_WATER.search(sentence):
                        language = "en" if spoon["en"] else "sk" if spoon["sk"] else "cz"
                told += sentence if _IN_WATER.search(sentence) else _with(_SPOON.sub(partial(_spoon_of, _PINCHED), sentence))
            steps.append(told)
        if not language:
            continue
        meal.steps = _tasted(steps, language)
        for ing in meal.ingredients:
            if _SALT.fullmatch(ing.name.strip()):
                ing.quantity_grams = min(ing.quantity_grams, max(0.5, round(ing.quantity_grams * after / before, 1)))


def _with_small_child(youngest: AgeBand | None) -> bool:
    return youngest not in (None, AgeBand.SCHOOL)


def salt_as_listed(meals: Iterable[PlannedMeal], youngest: AgeBand | None) -> None:
    """A dish that comes out too salty is salted as its list says, in place, and meat by its weight. The model lists
    3 to 4 g for two, as it is told, and then puts a teaspoon on the meat and another on the vegetables.
    What is poured away with the water for potatoes and pasta does not count, nor does what goes into the water of a soup.
    Where a small child eats, the little on the list is the most there is."""
    for meal in meals:
        most = _MOST_ON_MEAT * sum(
            ing.quantity_grams for ing in meal.ingredients
            if _MEAT.search(ing.name) and not any(names.search(ing.name) for names, _ in _SALTY)  # not "chicken broth"
        ) / _TEASPOON
        meal.steps = ["".join(_less_on_meat(said, most) for said in _SENTENCE.findall(step)) for step in meal.steps]
        weight = sum(ing.quantity_grams for ing in meal.ingredients)
        listed = sum(ing.quantity_grams for ing in meal.ingredients if _SALT.fullmatch(ing.name.strip()))
        drained = any(_DRAINED.search(step) for step in meal.steps)
        steps = [[(said, _stays(said, step, drained)) for said in _SENTENCE.findall(step)] for step in meal.steps]
        kept = [said for step in steps for said, stays in step if stays]
        spoons = sum(_teaspoons(spoon[0]) for said in kept for spoon in _SPOON.finditer(said))
        pinches = sum(2 if pinch["two"] else 1 for said in kept for pinch in _PINCH.finditer(said)) * _PINCHED
        enough = listed if _with_small_child(youngest) else max(listed, _WELL_SALTED * weight)
        if not listed or not spoons or (spoons + pinches) * _TEASPOON <= enough:
            continue
        share = max(0.0, listed / _TEASPOON - pinches) / spoons

        def less(spoon: re.Match[str], share: float = share) -> str:
            return _spoon_of(min(_SIZES, key=lambda size: (round(abs(size - _teaspoons(spoon[0]) * share), 3), -size)), spoon)

        meal.steps = ["".join(_with(_SPOON.sub(less, said)) if stays else said for said, stays in step) for step in steps]


def taste_a_main(meals: Iterable[PlannedMeal]) -> None:
    """A savoury lunch or dinner with salt in it is tasted at the end, in place: a level quarter of a
    teaspoon is right for eggs and toast and little for a pound of potatoes."""
    for meal in meals:
        said = " ".join(meal.steps)
        if meal.meal_type not in MAIN_MEALS or _TASTED.search(said) or _sweet(meal):
            continue
        if amount := _SPOON.search(said) or _PINCH.search(said):
            meal.steps = _tasted(meal.steps, "en" if amount["en"] else "sk" if amount["sk"] else "cz")


def salt_the_eggs(meals: Iterable[PlannedMeal], youngest: AgeBand | None, diets: Container[DietType]) -> None:
    """A pinch is little for three eggs and more, and half a teaspoon is much where ham, sausages or cheese
    salt them too: a level quarter of a teaspoon in both, in place. A small child and a diet low
    in salt never get more, nor does a dish that is salted by the spoon elsewhere."""
    spared = _with_small_child(youngest) or DietType.DASH in diets
    for meal in meals:
        eggs = sum(ing.quantity_grams for ing in meal.ingredients if _EGG.fullmatch(ing.name.strip()))
        listed = sum(ing.quantity_grams for ing in meal.ingredients if _SALT.fullmatch(ing.name.strip()))
        salty = sum(ing.quantity_grams for ing in meal.ingredients if _BRINGS_SALT.search(ing.name)) >= _SALTY_BESIDE
        said = " ".join(meal.steps)
        dough = any(_FLOUR.search(ing.name) and ing.quantity_grams >= _EGGS_IN_DOUGH for ing in meal.ingredients)
        if not _THREE_EGGS <= eggs <= _FIVE_EGGS or not listed or dough or _sweet(meal):
            continue
        few = not spared and len(_PINCH.findall(said)) <= 2 and not _SPOON.search(said) and not salty and in_broth_and_sauces(meal) < 1
        for n, step in enumerate(meal.steps):
            meal.steps[n] = "".join(
                sentence if not _BEATEN.search(sentence) or _IN_WATER.search(sentence)
                else _with(_ONE_PINCH.sub(_quarter, sentence)) if few
                else _with(_SPOON.sub(lambda spoon: _spoon_of(min(0.25, _teaspoons(spoon[0])), spoon), sentence)) if salty else sentence
                for sentence in _SENTENCE.findall(step)
            )


def _quarter(pinch: re.Match[str]) -> str:
    said = pinch[0].lower()
    if "pinch" in said:
        return "a quarter teaspoon of "
    spoon = "štvrť lyžič" if "štip" in said else "čtvrt lžič"
    return f"{spoon}{'kou' if said.endswith('ou') else 'ky'}"


def salt_the_water(meals: Iterable[PlannedMeal], youngest: AgeBand | None, diets: Container[DietType]) -> None:
    """Potatoes, pasta and grains are boiled in salted water, in place. Salt on top later does not get into them.
    Not for a small child (prompts/_portions.jinja) nor for a diet low in salt, and not where the
    water is measured, because then it is eaten."""
    if _with_small_child(youngest) or DietType.DASH in diets:
        return
    for meal in meals:
        listed = sum(ing.quantity_grams for ing in meal.ingredients if _SALT.fullmatch(ing.name.strip()))
        if not listed or in_broth_and_sauces(meal) >= listed or _sweet(meal):
            continue
        for n, step in enumerate(meal.steps):
            after = " ".join(said for said in meal.steps[n + 1:n + 2] if not _MEAT.search(said))  # the salt there is the meat's
            if not _BOILED.search(step) or _SAID_SALT.search(f"{step} {after}") or _MEASURED.search(step):
                continue
            meal.steps[n] = "".join(_in_salted_water(said) for said in _SENTENCE.findall(step))


def _in_salted_water(said: str) -> str:
    if not _BOILS.search(said) or _STEAMED.search(said):
        return said
    for water in _THE_WATER.finditer(said):
        if not _WASHED.search(said[:water.start()] + water[0]):
            noun = water.lastgroup or ""
            salted = _SALTED[water[noun].lower()] if noun != "into" else "osolené vody" if re.search("[řěů]", said) else "osolenej vody"
            before = re.sub(r"\b([vV])[eo] $", r"\1 ", said[:water.start(noun)])
            return f"{before}{salted}{said[water.end(noun):]}"
    return said


def _sweet(meal: PlannedMeal) -> bool:
    sugar = sum(ing.quantity_grams for ing in meal.ingredients if _SWEET.search(ing.name))
    return sugar > _SWEET_DISH * sum(ing.quantity_grams for ing in meal.ingredients)


def _tasted(steps: list[str], language: str) -> list[str]:
    """Before the last step serves. Where one sentence finishes the dish and serves it, between the two: raw
    lentils and a salad that is not mixed yet cannot be tasted."""
    *cooked, last = steps
    said = [sentence for sentence in _SENTENCE.findall(last) if sentence.strip()]
    serving = next((n for n, sentence in enumerate(said) if _SERVES.match(sentence.strip()) or _AND_SERVES.search(sentence)), len(said))
    done, serve = "", said[serving].strip() if serving < len(said) else ""
    if not _SERVES.match(serve):
        done, serve = serving_apart(serve)
    before = " ".join(filter(None, ("".join(said[:serving]).strip(), done)))
    after = " ".join(filter(None, (serve, "".join(said[serving + 1:]).strip())))
    if re.fullmatch(r"\w+\W*", before):  # "Nakrájejte a podávejte teplé": what is cut is not said twice
        before, after = "", last.strip()
    elif before and re.fullmatch(r"(?:serve|podávejte|podávajte|servírujte)[.!]?", after, re.IGNORECASE):
        after = ""  # Nothing is lost with a lone "Serve."
    return [*cooked, " ".join(filter(None, (f"{before.rstrip('.!')}." if before else "", _TO_TASTE[language], after)))]


def in_broth_and_sauces(meal: PlannedMeal) -> float:
    """Grams of salt the broth and the sauces of a dish bring along."""
    return sum(
        ing.quantity_grams * next((share for names, share in _SALTY if names.search(ing.name)), 0.0)
        for ing in meal.ingredients if not _UNSALTED.search(ing.name)
    )


def _less_on_meat(said: str, most: float) -> str:
    """At most ``most`` teaspoons on the meat, where nothing else lies with it."""
    spoon = _SPOON.search(said)
    if not most or not spoon or _teaspoons(spoon[0]) <= most or not _MEAT.search(said) or _WITH_IT.search(said) or _IN_WATER.search(said):
        return said
    return _with(_SPOON.sub(partial(_spoon_of, max((size for size in _SIZES if size <= most), default=_PINCHED)), said))


def _stays(said: str, step: str, drained: bool) -> bool:
    """Whether the salt of this sentence is eaten, not poured away."""
    return _IN_WATER.search(said) is None or not drained and _DRUNK_UP.match(step) is not None


def _spoon_of(size: float, spoon: re.Match[str]) -> str:
    """``size`` teaspoons in the words of the ``spoon`` that stood there."""
    after_verb, with_it, english = _SIZES[size]
    said = english if spoon["en"] else f"{with_it if (spoon['case'] or spoon['sk']) in ('ou', 'ami') else after_verb} soli"
    if spoon["sk"]:
        said = said.replace("špetk", "štipk").replace("čtvrt", "štvrť").replace("půl", "pol").replace("lžičk", "lyžičk")
    return said if spoon.string[:spoon.start()].strip() else said[:1].upper() + said[1:]


def _with(said: str) -> str:
    """ "S půl lžičkou" but "se špetkou", and in Slovak "so štipkou"."""
    return re.sub(r"\b([sS]) (?=štipk)", r"\1o ", re.sub(r"\b([sS]) (?=špetk)", r"\1e ", re.sub(r"\b([sS])[eo] (?=(?:1|půl|čtvrt|pol|štvrť) l[žy]\w+ soli)", r"\1 ", said)))


def _teaspoons(said: str) -> float:
    number = re.match(r"\d+(?:[.,]\d+)?", said)
    if number:
        return float(number[0].replace(",", "."))
    return 0.5 if re.match(r"půl|pol|half", said, re.IGNORECASE) else 0.25 if re.match(r"čtvrt|štvrť|(?:a )?quarter", said, re.IGNORECASE) else 1.0

