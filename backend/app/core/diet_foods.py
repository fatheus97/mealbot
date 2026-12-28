"""Which foods of the fridge a diet leaves out, read off their names.

A dish made only from what is at home is dealt its food by code
(week_outline.deal_home), so the code has to know that chicken is nothing for a
vegetarian. The prompt says it too, but a model told "made of chicken and rice"
cooks chicken and rice.

Only diets that rule a food out by its name are here. How much of a food fits
(DASH, diabetes, low-FODMAP) stays with the model, which chooses among the foods
it is given.
"""

import re
from collections.abc import Iterable
from typing import Final

from app.core.dietary import Allergen, DietType

# Czech, Slovak and English, the languages plans are made in.
_PORK: Final = (
    r"vepř\w*|bravč\w*|pork\w*|bůč\w*|bôč\w*|slanin\w*|bacon|speck|špek\w*|škvar\w*|sádl\w*|masť|lard|šun(?:k|ek)\w*|hams?|gammon|"
    r"prosciut\w*|pancett\w*|pršut\w*|jitrnic\w*|jaternic\w*|jel[ií]t\w*|tlačen\w*|brawn|klobás\w*|sal[áa]m\w*|chorizo|"
    r"salsicci\w*|sausages?|\w*wurst|párk\w*|párek|párečk\w*|špekáč\w*|frankfurt\w*|debrecín\w*|hot ?dogs?|wieners?|pepperoni|"
    r"v[uú]řt\w*|buřt\w*|uzenin\w*|uzenk\w*|údenin\w*|gelatine?|želatin\w*|mortadell\w*|krkovi\w*|panenk\w*|poličan\w*|"
    r"vysočin\w*|jam[oó]n|head cheese|lančmít\w*|luncheon meat|kolen[oa]|prejt|sulc|huspenin\w*|aspik|tenderloin|kan(?:čí|ec|ce)|divočák\w*"
)
_MEAT: Final = re.compile(
    rf"\b(?:{_PORK}|hověz\w*|hovädz\w*|(?:roast)?beef\w*|roastbíf|rostbíf|rib ?eye|svíčkov\w*|roštěn\w*|kližk\w*|brisket|sirloin|"
    r"telec\w*|teľac\w*|veal|jehně\w*|jahňa\w*|lambs?(?!['’])|mutton|skopov\w*|baran\w*(?! roh)|kuř(?:e|ec|at|át)\w*|kura\w*|kurč\w*|"
    r"chickens?|slepi[cč]\w*|krůt\w*|mor(?:ka|ky|čac\w*)|turkeys?|kach[nň]\w*|kači(?:ca|c)\w*|ducks?|hus(?:a|y|í\w*|ac\w*)|goose|"
    r"králi\w*|rabbits?|zajíc\w*|zaječ\w*|srnč\w*|jelen\w*|daňč\w*|diviak\w*|diviny|zvěřin\w*|bažant\w*|křepel\w*|pštros\w*|venison|"
    r"game|drůbež\w*|hydin\w*|poultry|mas(?:o|a|em|ov\w*|ox)|mäs\w*|meat\w*|mince|jat[eé]r\w*|játr\w*|játrov\w*|jatýr\w*|pečeň|"
    r"pečienk\w*|livers?|ledvinky|dršť\w*|žaludky|srdíčka kuřecí|kidneys?(?! bean)|pastrami|plec[eí]?|plecko|kýt\w*|uzený bok|"
    r"kotlet\w*|křídl\w*|křidél\w*|krídl\w*|steh(?:n|en|ýn)\w*|drumsticks?|wings?|thighs?|biftek\w*|bifte\w*|tatarák\w*|kabanos\w*|"
    r"čabajk\w*|jerky)\b"
    r"|\b(?:uzené|údené)$|^sekaná$",
    re.IGNORECASE,
)
_ONLY_PORK: Final = re.compile(rf"\b(?:{_PORK})\b", re.IGNORECASE)
# Meat unless the name says what else they are made of: a cauliflower steak, a fish finger.
_SHAPED: Final = re.compile(
    r"\b(?:\w*burger\w*|karbanát\w*|řízk\w*|řízek|rez(?:eň|ne|ňov)|nugget\w*|nugetk?\w*|gyros|kebab\w*|steaks?|ribs?|žebír\w*|"
    r"žebra|rebr\w*|paštik\w*|paštét\w*|pâté|pate|cutlets?)\b",
    re.IGNORECASE,
)
_SHAPED_OF: Final = re.compile(
    r"\b(?:zelenin\w*|květák\w*|brokolic\w*|celer\w*|hou(?:b|bov)\w*|hub\w*|brambor\w*|sýr\w*|halloumi|vegg?ie\w*|vegetables?|cauliflower|"
    r"mushrooms?|cheese|ryb\w*|fish|losos\w*|tuňá\w*|tres\w*|mečoun\w*|salmon|tuna|swordfish|cod|housk\w*|bulk\w*|buns?)\b",
    re.IGNORECASE,
)
_PLANT_MEAT: Final = re.compile(
    r"\b(?:veg[aá]n\w*|vegetari\w*|vegetarián\w*|rostlinn\w*|rastlinn\w*|sój\w*|soya?|bezmas\w*|plant[- ]based|meat[- ]free|meatless|"
    r"tofu|tempeh?|seitan|robi)\b",
    re.IGNORECASE,
)
# "Ham (contains soya)", "chicken with tofu": what comes after these is no word for what the food is.
_AND_THEN: Final = re.compile(r"\s*[(,]|\s+(?:s|se|so|v|ve|na|z|ze|with|in|on|from|contains|obsahuje)\s+", re.IGNORECASE)
_ALCOHOL: Final = re.compile(
    r"\b(?:vín[oa]|wine|piv[oa]|beer|rum|tuzemák|vodk\w*|whisk\w*|brandy|koňak|cognac|likér\w*|liqueur|sherry|slivovic\w*)\b"
    r"(?! vinegar)",
    re.IGNORECASE,
)
_HONEY: Final = re.compile(r"\b(?:med|medu|medy|včelí\w*|honey)\b", re.IGNORECASE)
# The screen for infants reads English; these are the ones the nutrition table has no English name for.
_NOT_FOR_INFANTS: Final = re.compile(
    r"\b(?:med|medu|uzen\w*|úden\w*|sal[áa]m\w*|klobás\w*|párk\w*|párek|šun(?:k|ek)\w*|slanin\w*|ořech\w*|orech\w*|oříš\w*|mandl\w*|"
    r"kešu|arašíd\w*|solen\w*|slan\w*|nakládan\w*|cukr\w*|čokolád\w*|sirup\w*|bujón\w*)\b",
    re.IGNORECASE,
)

_SEAFOOD: Final = frozenset({Allergen.FISH, Allergen.CRUSTACEANS, Allergen.MOLLUSCS})
#: What the allergen lists already know by name.
_BY_ALLERGEN: Final[dict[DietType, frozenset[Allergen]]] = {
    DietType.VEGETARIAN: _SEAFOOD,
    DietType.VEGAN: _SEAFOOD | {Allergen.MILK, Allergen.EGGS},
    DietType.GLUTEN_FREE: frozenset({Allergen.CEREALS_WITH_GLUTEN}),
    DietType.DAIRY_FREE: frozenset({Allergen.MILK}),
    DietType.PALEO: frozenset({Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK, Allergen.PEANUTS, Allergen.SOYBEANS}),
    DietType.KOSHER: frozenset({Allergen.CRUSTACEANS, Allergen.MOLLUSCS}),
}
#: Bread, rice and potatoes are most of what these two leave out.
STARCH_FREE: Final = frozenset({DietType.KETO, DietType.LOW_CARB})


def allergens_of(diets: Iterable[DietType]) -> set[Allergen]:
    """The allergens whose foods these diets leave out."""
    return {allergen for diet in diets for allergen in _BY_ALLERGEN.get(diet, ())}


def is_off_the_diet(name: str, diets: Iterable[DietType]) -> bool:
    """Whether a food is meat, pork, honey or alcohol one of the diets leaves out."""
    chosen = set(diets)
    name = " ".join(name.split())
    if (
        (DietType.VEGAN in chosen and _HONEY.search(name))
        or (DietType.HALAL in chosen and _ALCOHOL.search(name))
        or (DietType.BABY_FOOD in chosen and _NOT_FOR_INFANTS.search(name))
    ):
        return True
    no_meat = bool(chosen & {DietType.VEGETARIAN, DietType.VEGAN, DietType.PESCATARIAN})
    if not no_meat and not chosen & {DietType.HALAL, DietType.KOSHER}:
        return False
    meat = _MEAT if no_meat else _ONLY_PORK
    end = found.start() if (found := _AND_THEN.search(name)) else len(name)
    itself, beside = name[:end], name[end:]
    if meat.search(beside):
        return True
    if _PLANT_MEAT.search(itself):
        return False
    return bool(meat.search(itself) or (no_meat and _SHAPED.search(itself) and not _SHAPED_OF.search(name)))
