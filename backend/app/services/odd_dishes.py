"""Food that makes nonsense of the dish it is in, and a soup for breakfast.

Dried tomatoes had to be used up, and the small model put them on top of a sweet oat
porridge (the owner, 2027-01-02). A rule of the prompt says what a breakfast is
(prompts/_meal_kinds.jinja); what the model makes of it is checked here. Such a dish is
asked for once more without that food: rather no tomatoes than those. Never a refusal.
"""

import re
from collections.abc import Iterable, Sequence
from typing import Final

from app.core.ages import AgeBand
from app.core.meal_types import MealType
from app.models.plan_models import MealPlanRequest, PlannedMeal
from app.services.tastes import cuisines_of

#: A savoury breakfast may be a savoury porridge: whoever asked for one gets it.
SWEET: Final = frozenset({
    MealType.BREAKFAST, MealType.SWEET_BREAKFAST, MealType.BRUNCH, MealType.SNACK, MealType.DESSERT,
})
_BREAKFASTS: Final = frozenset({
    MealType.BREAKFAST, MealType.SWEET_BREAKFAST, MealType.SAVORY_BREAKFAST, MealType.BRUNCH,
})
#: A porridge of grain or flakes, muesli, or a bowl of yogurt. Mashed potatoes are a "kaše" too.
_BOWL: Final = re.compile(
    r"\b(?:ovesn|ovsen|vločk|krupi[cč]|rýžov|ryžov|jáhlov|pšenov|prosov|pohankov|quino|bulgur|kuskus|špaldov|ječn|mléčn|mliečn)\w*(?: \w+)? kaš[eaií]"
    r"|\bkaš[eaií]\w* z \w*(?:ovesn|ovsen|vloč|krup|jáhl)\w*|\bporridge\b|\b(?:oatmeal|overnight oats|baked oats)\b"
    r"|\bm[üu]sli\b|\bmuesli\b|\bgranol|^(?:\w+ )?(?:jogurt|yogh?urt)\b(?! (?:dip|sauce|dressing|omáčk))",
    re.IGNORECASE,
)
_SAVOURY_ON_PURPOSE: Final = re.compile(r"\bslan|\bsavou?ry|\bcongee|\bmiso|\bkimchi|\braita|\btzatziki|\blabneh", re.IGNORECASE)
#: Czech, Slovak and English. Not here: what sweet recipes do hold (carrots, pumpkin, courgettes,
#: beetroot, sweet potatoes, eggs, curd and cream cheese).
_SAVOURY: Final = re.compile(
    r"\b(?:rajč|rajsk|paradaj|cibul|česnek|česnak|cesnak|oliv(?:y|a|ami)\b|okurk|uhork|paprik|houb|hub[yá]|žampion|šampiň|hlív|špenát|salát|šalát|rukol"
    r"|brokolic|květák|karfiol|zelí|kapust|pór|celer|zeler|chřest|špargľ|ředkv|reďk|hráš|hrách|fazol|fazuľ|čočk|šošovic|cizrn|cícer|brambor|zemiak"
    r"|mas[oa]\b|mäs[oa]\b|kuřec|kurac|krůt|morčac|hověz|hovädz|vepř|bravč|jehněč|jahňac|šunk|slanin|klobás|pár(?:ek|ky|kov)|salám|prosciut"
    r"|losos|tuňák|tuniak|sardin|makrel|ryb|krevet|uzen\w+ tofu|hořčic|horčic|kečup|sójov\w+ omáčk|majon|kapar|pesto"
    r"|eidam|gouda|čedar|čeddar|parmaz|parmez|feta\b|niva\b|balkánsk|mozzarel|(?:plátkov|tvrd|strouhan|polotvrd)\w* (?:\w+ )?(?:sýr|syr)"
    r"|tomato|onion|garlic|olives?\b(?! oil)|cucumber|gherkin|pickle|bell pepper|mushroom|spinach|lettuce|arugula|broccoli|cauliflower|cabbage|kale\b|leek"
    r"|celery|celeriac|asparagus|radish|peas?\b|lentil|chickpea|potato|chicken|turkey|beef|pork|lamb|ham\b|bacon"
    r"|sausage|salami|salmon|tuna|sardine|mackerel|fish\b|shrimp|prawn|smoked tofu|mustard|ketchup|soy sauce|mayonnaise|capers?\b"
    r"|edam|cheddar|parmesan|(?:hard|sliced|grated) cheese|(?:kidney|black|white|green|butter|pinto|baked|navy|haricot|cannellini) beans?)",
    re.IGNORECASE,
)
#: Named like one of those, and at home in a sweet dish: currants ("rybíz") are no fish ("ryba").
_SWEET_AFTER_ALL: Final = re.compile(
    r"\b(?:rybíz\w*|ríbez\w*|ovocn\w+ [sš]alát\w*|sladk\w+ (?:brambor|zemiak)\w*|sweet potato\w*|chicken eggs?"
    r"|(?:\w+ )?(?:škrob|mouk|múk|starch|flour|protein|nápoj|drink|milk)\w*(?: z \w+)?)\b",
    re.IGNORECASE,
)
_SOUP: Final = re.compile(r"\b(?:pol[eé]v|polievk|vývar\b|soups?\b|broth\b|goulash|gulá)", re.IGNORECASE)
#: Where a soup is a breakfast.
_SOUP_IN_THE_MORNING: Final = re.compile(r"\b(?:miso|ph[oở]\b|ramen|khao|tom (?:yum|kha)|asi[aej]|japon|čín|chin|korej|korea|thaj|thai|viet)", re.IGNORECASE)


def _is_savoury(text: str) -> bool:
    return _SAVOURY.search(_SWEET_AFTER_ALL.sub("", text)) is not None


def told_by(req: MealPlanRequest) -> list[str]:
    """What the person said about food, in their own words."""
    return [*req.taste_preferences, *cuisines_of(req), *(req.tastes.breakfasts if req.tastes else [])]


def odd_foods(title: str, foods: Iterable[str], meal_type: str | None, told: Sequence[str] = ()) -> list[str]:
    """The ``foods`` that do not belong in the dish, or the dish itself when it is a soup
    for breakfast. The title counts as well: a menu has nothing else. Whoever speaks of a
    savoury porridge, or of a soup or a place where one is a breakfast (``told``), gets it."""
    if meal_type in _BREAKFASTS and _SOUP.search(title):
        fine = _SOUP_IN_THE_MORNING.search(title) or any(_SOUP.search(said) or _SOUP_IN_THE_MORNING.search(said) for said in told)
        return [] if fine else [title]
    if meal_type not in SWEET or not _BOWL.search(title) or _SAVOURY_ON_PURPOSE.search(title):
        return []
    if any(_SAVOURY_ON_PURPOSE.search(said) or (_BOWL.search(said) and _is_savoury(said)) for said in told):
        return []
    return [food for food in foods if _is_savoury(food)] or ([title] if _is_savoury(title) else [])


def odd_in(meals: Sequence[PlannedMeal], youngest: AgeBand | None, told: Sequence[str]) -> list[str]:
    """What to leave out of the next answer. Nothing for a baby, whose porridge is made with vegetables and meat."""
    return [] if youngest == AgeBand.BABY else [
        food for meal in meals
        for food in odd_foods(meal.name, [i.name if _is_savoury(i.name) else i.name_en or "" for i in meal.ingredients], meal.meal_type, told)
    ]
