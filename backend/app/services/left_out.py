"""What somebody typed they do not want in a dish: "bez cibule", "gluten-free", "nechci rýži".

The model reads the wish, and mostly keeps to it. Told "bez masa" it still put dried ham
in, twice of two (diet_screen.diet_of_a_wish, which stays in charge of meat). So the food
goes to the foods this one dish avoids, and a group that a name does not show (gluten,
milk, eggs, nuts, fish) to the allergen screen. Both read the finished dish.

When in doubt nothing is left out: "ne tolik cibule", "kuře bez kosti", "bez trouby".
What this misses, the model still reads.
"""

import re
from collections.abc import Sequence
from typing import Final

from app.core.dietary import Allergen
from app.core.food_words import same_food, words_of
from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, MealPlanRequest, PlannedMeal
from app.services.allergen_screen import screen_meals_for_allergens
from app.services.amount_case import nominative

#: Where a wish turns to something else. "Bez česneku a cibule" stays in one piece.
_CLAUSE: Final = re.compile(
    r"[,.;:!?\n]|(?<!nothing )(?<!nic )(?<!klidně )(?<!ok )(?<!okay )(?<!fine )\b(?=(?:se?|with|ale|(?<!anything )but|rad[šs]i|raději|rad[šs]ej|spíše?|jen|jenom|klidně|třeba|něco|niečo|dej|daj|použij|použi|maybe|rather|just|only|something|use|give)\b)", re.IGNORECASE,
)
_NO: Final = (
    r"nechc\w+|nej[íi]m\w*|nesn[áa][šs]\w*|nem[ůu][žz]\w*(?: j[íie]st)?|nem[aá]m\w*(?: (?:r[aá]d\w*|doma|chu[tť]))*|vynech\w*"
)
_WITHOUT: Final = re.compile(
    r"\b(?:bez|without|nic se?|nothing with|nedáve\w*|[žz][áa]dn\w+|žiadn\w+|místo|miesto|instead of|kromě|okrem|except"
    r"|jin\w+ než|other than|anything but|out of|nejsem fan\w+|not (?:a (?:big )?fan of|into|keen on)|ne|no|not|skip|leave out"
    r"|alergi\w+|allergic|allergy|(?:don'?t|do not|can'?t|cannot) (?:want|eat|like|have|do|feel like)|hate"
    rf"|{_NO}) (?P<foods>.+)", re.IGNORECASE,
)
_AFTER: Final = re.compile(rf"^(?P<foods>.+?) (?:ne|{_NO})$", re.IGNORECASE)
_FREE: Final = re.compile(r"\b(?P<foods>bezlepk\w*|bezmléčn\w*|(?:gluten|dairy|egg|nut|peanut|soy|fish)(?=[- ]free\b))", re.IGNORECASE)
#: "Těstoviny bez lepku" asks for gluten-free ones. Only these words let a group back in.
_FINE: Final = re.compile(r"\b(?:klidně|můž\w+|moh\w+|nevadí|ok|okay|fine|allowed)\b", re.IGNORECASE)
#: Less of it, or about cooking: not a food that must be gone.
_NOT_ALL: Final = re.compile(
    r"\b(?:moc|tolik|tol'?ko|příliš|příl[ií]šn\w*|mnoho|too|(?:so|as|that) (?:much|many)|jen|only|just|kost\w*|k[ůo]ž\w*|slupk\w*|bones?|skin|(?:vař|smaž|peč|duš)en[íi]|cooking|baking|frying"
    r"|nemus\w*|jin\w+ než .+ nechc\w+|(?:doesn'?t|don'?t|does not|do not) (?:have|need) to|proč|why)\b", re.IGNORECASE,
)
_FILLER: Final = re.compile(
    r"\b(?:na|bez|pikantní\w*|pálivé\w*|toho?|t[aeuéy]|žádn\w+|jakéhokoli\w*|zase|opět|dnes\w*|teď|pros[ií]m\w*|doma|v[ůô]bec|už"
    r"|n[ěe]j|ní|nich|cokoli\w*|(?:v|ve|in) .+|it|them|the|any|to|no|without|spicy|again|please|pls|thanks?(?: you)?|for me|tonight|today|at home|at all)\b", re.IGNORECASE,
)
_AND: Final = re.compile(r"\b(?:a|ani|i|nebo|či|and|or|nor|alebo)\b|[&/+]", re.IGNORECASE)

_GROUPS: Final = tuple((re.compile(rf"(?:{words})", re.IGNORECASE), allergens) for words, allergens in (
    (r"lepe?k\w*|bezlepk\w*|gluten\w*", (Allergen.CEREALS_WITH_GLUTEN,)),
    (r"mlé[kč]\w*|bezmléčn\w*|mliek\w*|milk|dairy", (Allergen.MILK,)),
    (r"vaj[ecíič]\w*|vejc\w*|eggs?", (Allergen.EGGS,)),
    (r"ořech\w*|oříšk\w*|orech\w*|nuts?", (Allergen.TREE_NUTS, Allergen.PEANUTS)),
    (r"arašíd\w*|burák\w*|arašid\w*|peanuts?", (Allergen.PEANUTS,)),
    (r"ryb\w?|ryby|fish", (Allergen.FISH,)),
    (r"mořsk\w+ plod\w*|seafood|shellfish", (Allergen.CRUSTACEANS, Allergen.MOLLUSCS)),
    (r"s[óo]j\w*|soya?", (Allergen.SOYBEANS,)),
    (r"sezam\w*|sesame", (Allergen.SESAME,)),
))
#: A word for many foods, whose names do not say it.
_KINDS: Final = tuple((re.compile(rf"(?:{words})", re.IGNORECASE), foods) for words, foods in (
    (r"sýr\w*|syr\w*|cheese", (
        "sýr", "eidam", "gouda", "čedar", "parmazán", "mozzarella", "feta", "hermelín", "niva", "cheese", "cheddar", "parmesan",
    )),
    (r"hub|houb\w*|húb|mushrooms?", ("houby", "žampiony", "hlíva", "mushrooms")),
    (r"těstovin\w*|cestovin\w*|pasta", ("těstoviny", "špagety", "nudle", "penne", "fusilli", "pasta", "spaghetti", "noodles", "macaroni")),
    (r"luštěnin\w*|strukovin\w*|legumes?|pulses?", ("fazole", "cizrna", "čočka", "hrách", "beans", "chickpeas", "lentils")),
    (r"rajč\w*|rajčin\w*|paradaj\w*", ("rajče", "rajčata", "paradajky")),
    (r"r[ýy]ž\w*|rice", ("rýže", "ryža", "rice")),
    (r"cibul\w*|onions?", ("cibule", "cibuľa", "onion")),
    (r"may(?:o|onnaise)|majonéz\w*|majk\w*", ("majonéza", "mayonnaise")),
    (r"kuře\w*|kuřat\w*|kurač\w*", ("kuře", "kuřecí maso")),
))


def _pieces(clause: str) -> list[str] | None:
    """The foods one piece of a wish turns down. None: it turns nothing down, and may name what they want."""
    found = _WITHOUT.search(clause) or _AFTER.search(clause) or _FREE.search(clause)
    if found is None:
        return None
    if _NOT_ALL.search(clause) or re.match(r"(?:se?|with)\b", clause, re.IGNORECASE):
        return []
    return [" ".join(_FILLER.sub(" ", food).split()) for food in _AND.split(found["foods"])]


def leave_out(req: MealPlanRequest, words: Sequence[str]) -> MealPlanRequest:
    """``req`` for one dish made from ``words``, without what they turn down. What later
    words name again is back in."""
    foods: dict[tuple[str, ...], None] = {}  # each with all its names
    groups: dict[Allergen, None] = {}
    for said in words:
        read = {clause: _pieces(clause) for part in _CLAUSE.split(" ".join(said.split())) if (clause := part.strip())}
        # "Laktóza mi dělá problém" is no wish for milk.
        wanted = " ".join(clause for clause, gone in read.items() if gone is None and not re.search("la[ck]t[óo]", clause, re.I))
        gone_now = [food for gone in read.values() for food in gone or () if len(food) > 2 and len(food.split()) < 4]
        foods = {names: None for names in foods if not any(same_food(name, wanted) for name in names)}
        allowed = " ".join(clause for clause in read if clause in wanted and _FINE.search(clause))
        for group in _read(allowed, list(groups), req.language):
            del groups[group]
        for food in gone_now:
            allergens = next((a for words_, a in _GROUPS if words_.fullmatch(food)), ())
            if allergens:
                groups.update(dict.fromkeys(a for a in allergens if a not in _read(allowed, [a], req.language)))
                continue
            names = next((f for words_, f in _KINDS if words_.fullmatch(food)), (nominative(food.lower()),))
            if not any(same_food(name, wanted) for name in names):
                foods[names] = None
    if not foods and not groups:
        return req
    return req.model_copy(update={
        "avoid_ingredients": list(dict.fromkeys([*req.avoid_ingredients, *(name for names in foods for name in names)])),
        "allergens": list(dict.fromkeys([*req.allergens, *groups])),
    })


def _read(food: str, allergens: Sequence[Allergen], language: str | None) -> set[Allergen]:
    """Which of ``allergens`` the words name as food they want."""
    if not allergens or not words_of(food):
        return set()
    dish = PlannedMeal.model_construct(name="", meal_type=MealType.DINNER, steps=[], ingredients=[
        IngredientAmount.model_construct(name=food, name_en=food, quantity_grams=1),
    ])
    return {hit.allergen for hit in screen_meals_for_allergens([dish], allergens, language=language)}
