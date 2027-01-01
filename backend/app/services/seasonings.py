"""The list of ingredients says as much salt, pepper and spice as the steps put in.

The model lists 2 g of pepper by habit and the steps take a pinch, or it lists 4 g of salt for a teaspoon
on the meat and another in the water. Two AIs in the role of a cook, reading 195 recipes in January 2027,
named nothing more often. The steps are what is cooked, so the list follows them.
"""

import re
from collections.abc import Iterable, Sequence
from typing import Final

from app.core.food_words import words_of
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.spoons import czech_spoons, english_spoons, fat_spoon, seasoning_spoon
from app.services.step_amounts import same_word

_PINCH_GRAMS: Final = 0.5
_SAID: Final = re.compile(
    r"(?:(?<![\w/.,–-])(?<!\bof )(?P<number>\d+(?:[.,]\d+)?|půl|pol|čtvrt|štvrť|half an?|(?:a )?quarter|an?|one) )?"
    r"(?P<unit>lžičk\w*|lyžičk\w*|lžíc\w*|lžic\w*|lyžic\w*|špet\w+|štip\w+|teaspoons?|tsp|tablespoons?|tbsp|pinch(?:es)?)(?: of)? "
    r"(?P<food>[^\W\d]+(?: [^\W\d]+){0,3})", re.IGNORECASE,
)
_NUMBERS: Final = {"půl": 0.5, "pol": 0.5, "half a": 0.5, "half an": 0.5, "čtvrt": 0.25, "štvrť": 0.25, "a quarter": 0.25, "quarter": 0.25}
#: From here on the words are no longer the seasoning.
_FOOD_ENDS: Final = re.compile(
    r" (?:a|i|and|or|nebo|alebo|s|se|so|with|do|into|in|v|ve|vo|na|on|onto|over|to|from|for|until|while|then|evenly|pak|poté|podle|dokud)\b.*", re.IGNORECASE,
)
_ADJECTIVE: Final = re.compile(
    r"mlet|suš|dried|ground|čern|čiern|black|bíl|biel|white|červen|red$|sladk|sweet|uzen|úden|smoked|pál|hot$|štipl|moř|mor|sea$|kuchy|table|čerst|fresh|cel[ýáé]|whole"
    r"|drcen|drven|jemn|hrub|fine|coarse|kosher|jedl|powder|flakes|leaves|nov[éý]|římsk|rímsk|mix|extra|virgin|pan[ei]n|oliv|řepk|repk|slune[cč]|slnečn|rostl|rastl|vegetable|sunflower|rapeseed|canola|sesam|sezam|coconut|kokos|unsalted|nesolen", re.IGNORECASE,
)
#: Garlic powder is not the garlic on the list.
_FRESH_TOO: Final = re.compile(r"garlic|česne|cesnak|onion|cibul|ginger|zázvor|ďumbier", re.IGNORECASE)
_POWDERED: Final = re.compile(r"powder|dried|ground|suš|mlet|granul", re.IGNORECASE)
#: Its spoon is `spoons.fat_spoon`. Nut and cocoa butters weigh more. Up to 100 g of it are for the pan, more is a dough.
_FAT: Final = re.compile(r"^(?!.*(?:peanut|almond|cashew|nut\b|araš|mandl|kešu|oříšk|orieš|cocoa|kakao))(?:.* )?(?:oil|oleje?|olejem?|oleja|butter|másl\w+|masl\w+|ghee)$", re.IGNORECASE)
_MOST_FAT: Final = 100
_SALT: Final = re.compile(r"\b(?:sůl|sol[ií]|soľ|salt)\b", re.IGNORECASE)
_TO_TASTE: Final = re.compile(r"[^.]*(?:\btaste\b|ochutn|dle chuti|podle chuti|podľa chuti)[^.]*", re.IGNORECASE)
_PEPPER: Final = re.compile(
    r"(?<![\w/.,–-])(?P<number>\d+(?:[.,]\d+)?) (?:(?P<case>lžičk(?:u|y|ou|ami)|(?P<table>lžíc(?:e|i|í|emi)))"
    r"|(?P<en>(?:teaspoons?|tsp|(?P<entable>tablespoons?|tbsp))(?: of)?)) "
    r"(?=(?:(?:čerstvě|mlet\w+|černého|bílého|freshly|ground|black|white|cracked) )*(?:pepře|pepper)\b(?! (?:flakes|paste|sauce)))", re.IGNORECASE,
)
_GOULASH: Final = re.compile(r"guláš(?!ov)|goulash|na paprice|paprik[aá]š|paprikash", re.IGNORECASE)
_PAPRIKA: Final = re.compile(
    r"(?<![\w/.,–-])(?P<number>\d+(?:[.,]\d+)?|půl|half a) (?P<unit>lžičk(?:u|y|ou|ami)|teaspoons?|tsp)(?: of)? (?P<food>(?:(?:mlet|sladk|červen|ground|sweet|hungarian)\w* )*paprik[ya]\b)", re.IGNORECASE,
)
_NAMED_PEPPER: Final = re.compile(r"pepřov|na pepři|peppered|black pepper|pepper(?:corn)? (?:steak|sauce|chicken|beef|crab)|poivre", re.IGNORECASE)
#: A dish for four. So much weighs what goes into the pot, water not counted where it is not listed.
_A_TEASPOON_FOR: Final = 1500
#: More than this is food: 100 g of red pepper.
_MOST: Final = 20
#: So much the list may be off: a teaspoon of paprika is anything between 2 and 2.5 g.
_CLOSE: Final = 0.3


def pepper_gently(meals: Iterable[PlannedMeal]) -> None:
    """Half a teaspoon of ground pepper for a dish of two, in place, where the model writes one or two: a level one is
    2 g and a stew for four gets so much. A dish named after its pepper keeps it."""
    for meal in meals:
        if _NAMED_PEPPER.search(meal.name):
            continue
        enough = 1.0 if sum(ing.quantity_grams for ing in meal.ingredients) >= _A_TEASPOON_FOR else 0.5

        def less(said: re.Match[str], enough: float = enough) -> str:
            if float(said["number"].replace(",", ".")) * (3 if said["table"] or said["entable"] else 1) <= enough:
                return said[0]
            if said["en"]:
                return "1 teaspoon of " if enough == 1 else "half a teaspoon of "
            with_it = said["case"].endswith(("ou", "í", "mi"))
            return f"{'1' if enough == 1 else 'půl'} lžič{'kou' if with_it else 'ku' if enough == 1 else 'ky'} "

        meal.steps = [re.sub(r"\b([Ss])e (?=(?:půl|1) lžičkou)", r"\1 ", _PEPPER.sub(less, step)) for step in meal.steps]


def paprika_for_goulash(meals: Iterable[PlannedMeal]) -> None:
    """A goulash takes the sweet paprika its list has, in place. The model lists 5 or 10 g and writes one
    teaspoon for every five, which are two."""
    for meal in meals:
        listed = [ing.quantity_grams for ing in meal.ingredients if seasoning_spoon(ing.name) and re.search(r"paprik", ing.name, re.IGNORECASE)]
        said = [(n, found) for n, step in enumerate(meal.steps) for found in _PAPRIKA.finditer(step)]
        if not _GOULASH.search(meal.name) or len(listed) != 1 or len(said) != 1 or listed[0] > _MOST:
            continue
        (n, spoons), (teaspoon, tablespoon) = said[0], seasoning_spoon("paprika") or (2, 6)
        if (_grams(spoons["number"], spoons["unit"].lower(), teaspoon, tablespoon) or listed[0]) >= listed[0] * (1 - _CLOSE):
            continue
        step = meal.steps[n]
        weighed = f"{step[:spoons.start()]}{listed[0]:g} g {'of ' if spoons['unit'].lower().startswith('t') else ''}{spoons['food']}{step[spoons.end():]}"
        told = (english_spoons if spoons["unit"].lower().startswith("t") else czech_spoons)(weighed)
        if told != weighed:
            meal.steps[n] = told


def list_what_is_used(meals: Iterable[PlannedMeal]) -> None:
    """In place. A seasoning stays as it is where a step names it without an amount, or where two of the list could be meant."""
    for meal in meals:
        text = _TO_TASTE.sub("", " ".join(meal.steps))
        vegetables = [ing.name for ing in meal.ingredients if ing.quantity_grams > _MOST and not _FAT.search(ing.name)]
        seasonings = [ing for ing in meal.ingredients if ing.quantity_grams <= (_MOST_FAT if _FAT.search(ing.name) else _MOST) and not (ing.is_spice and ing.quantity_grams == 1)]  # 1 g: "to taste"
        used: dict[int, float] = {}
        rest, done, at = "", 0, 0
        while said := _SAID.search(text, at):
            food = _FOOD_ENDS.sub("", said["food"])
            at = said.start("food") + len(food)
            meant = _meant(food, seasonings)
            grams = _grams(said["number"], said["unit"].lower(), *spoon) if (spoon := fat_spoon() if _FAT.search(food) else seasoning_spoon(food) or seasoning_spoon(f"mleté {food}")) else None
            if grams and len(meant) == 1:
                used[meant[0]] = used.get(meant[0], 0) + grams
                rest, done = rest + text[done:said.start()], at  # whatever is not read stays there, and is bare
        rest += text[done:]
        for n, grams in used.items():
            ing = seasonings[n]
            # "Dice the pepper" is the red one, where the list has one.
            bare = any(_names(ing.name, word) and not any(_names(name, word) for name in vegetables) for word in words_of(rest))
            if not bare and abs(grams - ing.quantity_grams) > _CLOSE * max(grams, ing.quantity_grams):
                ing.quantity_grams = round(grams, 1)


def _names(listed: str, word: str) -> bool:
    """Whether ``word`` of a step is the noun of the ``listed`` seasoning."""
    if _SALT.search(listed):
        return _SALT.fullmatch(word) is not None
    return any(same_word(noun, word) for noun in words_of(listed) if len(noun) > 2 and not _ADJECTIVE.match(noun))


def _meant(food: str, seasonings: Sequence[IngredientAmount]) -> list[int]:
    """Which of ``seasonings`` a step means by ``food``: those with its noun, and of them the ones with most of its words."""
    words = words_of(food)
    fits = {
        n: sum(any(same_word(name, word) for name in words_of(ing.name) if len(name) > 2) for word in words)
        for n, ing in enumerate(seasonings) if any(_names(ing.name, word) for word in words)
        and not (_FRESH_TOO.search(food) and bool(_POWDERED.search(food)) != bool(_POWDERED.search(ing.name)))
    }
    return [n for n, score in fits.items() if score == max(fits.values())]


def _grams(number: str | None, unit: str, teaspoon: float, tablespoon: float) -> float | None:
    """None for a spoon whose number is not read: "třetinu lžičky", "1/2 tsp"."""
    pinch = unit.startswith(("špet", "štip", "pinch"))
    if number is None and not pinch:
        return None
    said = (number or "1").lower()
    count = _NUMBERS.get(said) or (float(said.replace(",", ".")) if said[0].isdigit() else 1.0)
    if pinch:
        return count * _PINCH_GRAMS
    return count * (tablespoon if unit.startswith(("lžíc", "lžic", "lyžic", "table", "tb")) and not unit.startswith(("lžičk", "lyžičk")) else teaspoon)
