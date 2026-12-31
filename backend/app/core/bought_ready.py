"""Baked goods, ready meals and sauces as a shop sells them, with the allergens nearly
every one of them holds and the name does not say: eggs in a muffin, milk in a pizza.

They stand apart from ``PRODUCT_TERMS`` because a dish of the same name can be cooked
without: pancakes of banana and oats, a pizza without cheese. So these are read in the
name of a food (the fridge, an ingredient), never in the name of a dish, a wish or a
sentence. They only ever add to what the other lists find; nothing here clears a food.

Czech entries are written as in ``allergen_terms_cs.py``. A food only some brands make
with the allergen belongs into ``FREE_FROM_PRODUCTS``. Scored in ``evals/replay.py``
(step ``safe.allergens``).

No person has read these lists yet. An AI wrote them, two others that had not seen them
tried to find what they miss.
"""

from typing import Final

from app.core.dietary import Allergen

#: Flour, eggs and milk.
_BAKED: Final = (
    "muffin", "doughnut", "donut", "waffle", "pancake", "yorkshire pudding", "cupcake", "brownie", "sponge cake", "victoria sponge", "carrot cake",
    "battenberg", "eclair", "éclair", "profiterole", "trifle", "quiche", "toad in the hole", "eggy bread", "jaffa cake", "fairy cake", "drizzle cake",
    "sticky toffee pudding",
)
_CUSTARD: Final = ("lemon curd", "creme brulee", "crème brûlée")
_BAKED_CS: Final = (
    r"muffin", r"koblih", r"donut", r"livan", r"palacin", r"vafl", r"babovk", r"(?:dortov|piskotov|kakaov)\w* korpus", r"(?:makov|povidlov|tvarohov)\w* kolac",
    r"holandsk\w* riz(?:e)?k", r"spekov\w* knedl", r"karlovarsk\w* knedl", r"dort(?:|u|y|em|ik\w*)\b", r"zakus(?:ek|k)", r"kremrol", r"rakvick", r"vetrni(?:k|c)",
    r"vene?c(?:ek|k)", r"indian(?:ek|k)", r"puncov\w* rez", r"medovni(?:k|c)", r"marlenk", r"zemlovk",
    r"bublanin", r"slan\w* kolac", r"kolac\w* s (?:povidl|tvaroh|mak)", r"smazak", r"rolad\w* (?:s krem|jahod|malin|piskot|cokolad|kakao|orech)", r"(?:jahod|malin|piskot|cokolad|kakao|orech)\w* rolad",
)
_CUSTARD_CS: Final = (r"lemon curd", r"ryzov\w* nakyp", r"creme brulee", r"krem brule")

READY_TERMS: Final[dict[Allergen, tuple[str, ...]]] = {
    Allergen.CEREALS_WITH_GLUTEN: (
        *_BAKED, "pizza", "porridge", "cereal bar", "crispy fried onion", "oatcake", "kiev", "tiramisu", "stir fry sauce", "stir-fry sauce", "brown sauce",
        "black bean sauce", "marmite", "ale", "mince pie", "pork pie", "christmas pudding", "custard tart", "custard cream", "ginger nut", "flapjack",
        "cheese straw", "onion ring", "horlicks", "sponge finger", "sandwich", "blt", "bakewell", "bombay mix", "teacake", "burrito", "quesadilla",
        "scampi", "steak bake", "banoffee", "cheesecake", "chow mein", "white sauce",
    ),
    Allergen.EGGS: (*_BAKED, *_CUSTARD, "tiramisu", "salad cream", "quorn", "bread dumpling", "coleslaw", "potato salad", "macaron", "sponge finger",
        "cheesecake", "coronation chicken", "prawn cocktail", "carbonara", "nougat", "blt"),
    Allergen.MILK: (
        *_BAKED, *_CUSTARD, "pizza", "scone", "cinnamon roll", "chocolate chip cookie", "kiev", "garlic bread", "instant hot chocolate", "mushroom sauce",
        "peppercorn sauce", "protein bar", "rice pudding", "chocolate mousse", "creamed horseradish", "tikka masala", "korma", "pain au chocolat",
        "shepherd's pie", "cottage pie", "fish pie", "beef lasagne", "frozen lasagne", "moussaka", "bread sauce", "horlicks", "eggnog", "custard tart",
        "hot cross bun", "choc ice", "chocolate digestive", "banoffee", "latte", "quesadilla", "steak bake", "white sauce", "carbonara", "garlic dough ball",
    ),
    Allergen.TREE_NUTS: ("battenberg", "macaron", "bakewell", "trail mix"),
    Allergen.PEANUTS: ("pad thai",),
    Allergen.SESAME: ("baba ganoush", "baba ghanoush", "prawn toast"),
    Allergen.MUSTARD: ("french dressing", "salad cream", "tartar sauce", "tartare sauce"),
    Allergen.CELERY: ("marmite", "vegeta", "podravka"),
    Allergen.SOYBEANS: (
        "stir fry sauce", "stir-fry sauce", "gyoza", "chocolate hazelnut spread", "chocolate sandwich biscuit", "biscuit spread", "caramelised biscuit", "speculoos",
    ),
    Allergen.CRUSTACEANS: ("tom yum",),
    Allergen.FISH: ("tom yum",),
}

#: Sweets and biscuits known by their brand only, where the pack is sure to say it.
_BRANDS: Final[dict[str, tuple[Allergen, ...]]] = {
    "snickers": (Allergen.PEANUTS, Allergen.MILK, Allergen.EGGS, Allergen.SOYBEANS),
    "reese's": (Allergen.PEANUTS, Allergen.MILK, Allergen.SOYBEANS),
    "m&ms peanut": (Allergen.PEANUTS, Allergen.MILK, Allergen.SOYBEANS),
    "studentská pečeť": (Allergen.PEANUTS, Allergen.MILK, Allergen.SOYBEANS),
    "studentska pecet": (Allergen.PEANUTS, Allergen.MILK, Allergen.SOYBEANS),
    "ferrero rocher": (Allergen.TREE_NUTS, Allergen.MILK, Allergen.CEREALS_WITH_GLUTEN, Allergen.SOYBEANS),
    "raffaello": (Allergen.TREE_NUTS, Allergen.MILK, Allergen.CEREALS_WITH_GLUTEN),
    "toblerone": (Allergen.TREE_NUTS, Allergen.MILK, Allergen.EGGS),
    "nutella": (Allergen.TREE_NUTS, Allergen.MILK, Allergen.SOYBEANS),
    "kinder bueno": (Allergen.TREE_NUTS, Allergen.MILK, Allergen.CEREALS_WITH_GLUTEN, Allergen.SOYBEANS),
    "tatranky": (Allergen.TREE_NUTS, Allergen.CEREALS_WITH_GLUTEN),
    "twix": (Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK, Allergen.SOYBEANS),
    "kitkat": (Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK),
    "kit kat": (Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK),
    "maltesers": (Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK, Allergen.SOYBEANS),
    "mars bar": (Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK, Allergen.SOYBEANS),
    "mars tyčinka": (Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK, Allergen.SOYBEANS),
    "oreo": (Allergen.CEREALS_WITH_GLUTEN, Allergen.SOYBEANS),
    "biscoff": (Allergen.CEREALS_WITH_GLUTEN, Allergen.SOYBEANS),
    "mila řezy": (Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK),
    "delissa": (Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK),
    "cornetto": (Allergen.CEREALS_WITH_GLUTEN, Allergen.MILK),
    "cini minis": (Allergen.CEREALS_WITH_GLUTEN,),
    "hobnob": (Allergen.CEREALS_WITH_GLUTEN,),
    "rich tea": (Allergen.CEREALS_WITH_GLUTEN,),
    "twiglets": (Allergen.CEREALS_WITH_GLUTEN,),
    "bounty": (Allergen.MILK,),
    "milka": (Allergen.MILK,),
    "kofila": (Allergen.MILK,),
    "míša řez": (Allergen.MILK,),
    "magnum": (Allergen.MILK,),
    "viennetta": (Allergen.MILK,),
    "creme egg": (Allergen.MILK, Allergen.EGGS),
    "baileys": (Allergen.MILK,),
}
for _brand, _holds in _BRANDS.items():
    for _allergen in _holds:
        READY_TERMS[_allergen] = (*READY_TERMS.get(_allergen, ()), _brand)

#: Most are thickened with flour and cream.
_SAUCES_CS: Final = r"(?:koprov|svickov|houbov|peprov|krenov)\w* omac"
READY_TERMS_CS: Final[dict[Allergen, tuple[str, ...]]] = {
    Allergen.CEREALS_WITH_GLUTEN: (
        *_BAKED_CS, r"pizz", r"perni(?:k|c)", r"kroket", r"(?:mozzarellov|sezamov|syrov)\w* tycin", r"skoricov\w* sne(?:k|c)", r"sp(?:a|ä)tzl", r"specl", r"kvas(?:ek|k(?!ov))",
        r"tiramisu", r"satec(?:ek|k)", r"cokoladov\w* kulic", r"mlecn\w* rez", r"omac\w* z cern\w* fazol", r"robi\b", r"karbanat", r"(?:domac|pecen|kurec|masov|studen)\w* sekan(?:a|e|ou)\b", r"(?:a|i|s|se|nebo) sekan(?:a|e|ou)\b(?! \w)", r"(?<![^áíéý,;] )(?<! \()sekan(?:a|e|ou)\b(?! (?!pecen|domac|na\b|s\b|se\b)\w)",
        r"pelmen", r"bramborov\w* sisk", r"smazen\w* (?:syr|eidam|hermelin)", r"vidensk\w* riz(?:e)?k", r"cheesecake", r"kinder bueno", r"predpecen\w* korpus", r"mrazen\w* kurec\w* riz(?:e)?k", r"sendvic(?!ov)", r"pendrek", r"rusk\w* zmrzlin", r"pecenac",
        _SAUCES_CS, r"(?:rajsk|smetanov)\w* omac", r"svickov\w* na smetan", r"(?:polevk|omac)\w* (?:\w+ ){0,3}v prasku", r"smes\w* na (?:\w+ ){1,2}v prasku",
        r"instantn\w* (?:\w+ )?polevk", r"gulasov\w* polevk", r"cinsk\w* polevk",
        r"bramborac(?:ky|ek|kach)\b", r"burrit", r"quesadill", r"gulas\w* v konzerv", r"jarni\w* rol(?:ek|k)", r"kornout", r"predsmazen", r"masov\w* kulic", r"nock(?:y|ami)\b",
        r"smazen\w* (?:kvetak|cuket|zampion|brokolic|kapr|tresk|ryb)", r"(?:kvetak|zampion)\w* smazen", r"(?:vegansk|rostlinn)\w* riz(?:e)?k", r"polomacen", r"hreben\w* orechov", r"orechov\w* hreben",
    ),
    Allergen.EGGS: (
        *_BAKED_CS, *_CUSTARD_CS, r"perni(?:k|c)", r"tiramisu", r"(?:jatrov|masov|housk|kynut|zemlov)\w* knedl", r"knedl\w* (?:housk|kynut|zemlov)", r"sp(?:a|ä)tzl", r"specl", r"mlecn\w* rez", r"karbanat",
        r"mrazen\w* kurec\w* riz(?:e)?k", r"obalovan\w* (?:\w+ ){0,2}(?:riz(?:e)?k|syr|eidam|hermelin)", r"(?:smazen|vidensk)\w* (?:\w+ )?riz(?:e)?k", r"koktejlov\w* omac", r"rybi\w* salat", r"oblozen\w* chleb", r"oblozen\w* chlebic",
        r"francouzsk\w* brambor", r"(?:vlassk|bramborov|parizsk|pochoutkov|feferonkov|vajickov)\w* salat", r"coleslaw",
        r"cheesecake", r"kokosk(?:y|a|ek|ami)\b", r"tureck\w* med", r"cesnekov\w* dres", r"dres\w* cesnekov", r"smazen\w* (?:kvetak|cuket|zampion|brokolic|kapr|tresk|ryb)", r"(?:kvetak|zampion)\w* smazen",
    ),
    Allergen.MILK: (
        *_BAKED_CS, *_CUSTARD_CS, r"pizz", r"loupak", r"skoricov\w* sne(?:k|c)", r"cookies s cokolad", r"cokoladov\w* cookies", r"nanuk", r"pralink", r"bonbonier", r"cokoladov\w* (?:bonbon|tycin|pen(?:a|y|u|ou)\b)", r"proteinov\w* tycin",
        r"kav\w* 3 ?v ?1", r"cappuc", r"kapuc(?!inka\b)", r"ledov\w* kav", r"slan\w* karamel", r"karamel(?:y|ky|ka)\b", r"budapest(?!\w* koren)", r"(?:lososov|cesnekov|krenov)\w* pomaz", r"cesnekov\w* (?:baget|chleb)", r"pistaciov\w* krem",
        r"(?:hotov|mrazen|zbytek|zbytk|bolonsk)\w* lasa(?:n|gn)", r"tikka", r"korma", _SAUCES_CS, r"svickov\w* na smetan", r"kinder", r"fidork", r"lentilk", r"actimel", r"kulajd", r"laskonk", r"marokank",
        r"vanilkov\w* rohli(?:c|k)", r"lineck", r"bucht", r"krupicov\w* kas", r"sopsk\w* salat", r"sunkov\w* pen(?:a|y|u|ou)\b", r"kure na paprice", r"obalovan\w* (?:syr|eidam|hermelin)",
        r"kolac(?:ky|ku|cich|ek)\b", r"latte", r"ledov\w* kaf", r"ryzov\w* pudi?n", r"zlat\w* polomacen", r"zapecen\w* testovin", r"quesadill",
    ),
    Allergen.TREE_NUTS: (r"laskonk", r"medovni(?:k|c)", r"marlenk", r"marokank", r"vanilkov\w* rohli(?:c|k)", r"kinder bueno"),
    Allergen.MUSTARD: (r"tatark", r"tatarsk\w* omac", r"francouzsk\w* dres", r"hamburgerov\w* omac", r"koren\w* na nakladan"),
    Allergen.CELERY: (r"svickov\w* (?:omac|na smetan)", r"vegeta\b", r"podravk", r"herbamare"),
    Allergen.SOYBEANS: (r"gyoz", r"omac\w* z cern\w* fazol", r"(?:liskoorisk|cokoladov|susenkov)\w* pomaz", r"karamelizovan\w* susenk", r"kakaov\w* susenk\w* s krem"),
    Allergen.CRUSTACEANS: (r"tom yum",),
    Allergen.FISH: (r"tom yum", r"sushi\b"),
}

_WHAT_FOR: Final = r"(?:\w+ )?(?:pizz(?:u|y)|muffin(?:y|u)|koblih(?:y|)|donut(?:y|u)|livan(?:ce|cu)|palacin(?:ky|ek)|vafl(?:e|i)|babovk(?:u|y)|dort(?:y|u|)|perni(?:k|ku|cku)|sushi|zakusky|tikka masala|korma|karbanatky|sekanou|burrit(?:o|a)|quesadill(?:u|y)|pad thai)\b"
_CURRY: Final = r"(?:tikka(?: masala)?|korma)"
#: What the food is for, or what grows or is mixed under such a name: taken out before looking.
#: "Na pizzu", "do muffinů"; not "na pizze", which is on it.
NOT_THE_FOOD_CS: Final = (
    rf"(?:na|pro|do) {_WHAT_FOR}(?: (?:a|i|nebo) {_WHAT_FOR})?", r"pernikov\w* (?:koren|sirup|prichut)\w*", r"koren\w* pernikov\w*", r"dortov\w* (?:zele|form)\w*",
    r"vodov\w* nanuk\w*", r"(?:kuku|bezlep|ryzov|pohankov)\w* kvas\w*", r"kvas\w* z (?:kukuric|ryz|pohank)\w*", r"anglick\w* muffin\w*",
    r"pizza (?:koren|mouk|omac|test|zaklad|past|smes|drozd|sugo|bylin|olej)\w*", r"(?:koren|mouk|omac|test|past|sugo|oregano|passat)\w* (?!(?:a|i|s|se|nebo) )(?:\w+ )?pizza\b",
    r"burrit\w* (?:koren|smes|omac)\w*", r"(?:koren|nudl|omac|past)\w* pad thai", r"pad thai (?:nudl|omac|past)\w*",
    r"pizzov\w* (?:koren|mouk|omac|test|zaklad|smes|syr)\w*",
    r"sushi (?:koren|ryz|ocet|zazvor|nori|ras|smes|wasabi|mirin|omac|sezam|rice|vinegar|seaweed|ginger|soy)\w*", r"(?:koren|ryz|ocet|zazvor|nori|ras|smes)\w* (?:nori )?sushi\b",
    rf"{_CURRY} (?:kari |curry )?(?:koren|past|smes|marin)\w*", rf"(?:koren|past|smes)\w* (?:garam )?{_CURRY}\b",
)
#: The same in English, in lower case.
NOT_THE_FOOD: Final = (
    r"\bfor (?:\w+ )?(?:pizzas?|pancakes|muffins|cupcakes|doughnuts|waffles)\b|"
    r"\bpizza (?:sauce|dough|base|crust|flour|seasoning|spice|herb|topping|passata|(?:mozzarella|cheese)(?! (?:and|a|s|with|&) )|oil|sugo|yeast)s?\b|\bpassata pizza\b|"
    r"\b(?:pancake|waffle|muffin|brownie|sponge cake|doughnut|cupcake) (?:mix|syrup|case|peache?|tin)s?\b|"
    r"\bcoleslaw (?:mix|vegetable)s?\b|\bfish pie mix\b|\b(?:red|white|raw|fresh|pickled|sliced|thin|cut) onion rings?\b|\bdonut peach(?:es)?\b|\bgyoza (?:wrapper|skin)s?\b|"
    r"\bsandwich (?:ham|pickle|filler|filling|spread|bag|meat|turkey|tomatoe?|cheese|slice|cucumber|chicken)s?\b|\bpad thai (?:\w+ )?(?:noodle|sauce|paste)s?\b|\bburrito (?:seasoning|spice|mix|sauce)s?\b|"
    r"\bpotato waffles?\b|\bwaffle (?:fries|cut|potato)\b|\b(?:english|breakfast|toasting) muffins?\b|"
    r"\b(?:tikka(?: masala)?|korma) (?:(?:curry|spice|cooking) )?(?:spice|paste|powder|seasoning|marinade|mix)s?\b|\b(?:rice|quinoa|millet|buckwheat|corn) porridge\b|\brice pudding rice\b|"
    # "Ale" is "but" in Czech.
    r"\bginger ale\b|\bale (?=\w)|(?<=, )ale\b"
)
