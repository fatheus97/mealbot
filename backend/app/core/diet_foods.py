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

from app.core.ages import SMALL_CHILD, UNDER_THREE, AgeBand
from app.core.dietary import Allergen, DietType

# Czech, Slovak and English, the languages plans are made in.
#
# Two kinds of words: an animal is one whatever stands beside it, a cut or a shape
# only until the name says what it is made of (a mushroom burger, a salmon steak).
_PIG: Final = (
    r"vepř\w*|bravč\w*|pork\w*|bůč\w*|bôč\w*|špek\w*|o?škvar\w*|lard|lardons?|gammon|guanciale|n?duja|"
    r"prosciut\w*|pancett\w*|pršut\w*|jitrnic\w*|jaternic\w*|jel[ií]t\w*|krvavni\w*|tlačen\w*|brawn|(?:black|white) pudding|coppa|"
    r"šunkov\w* (?:rohlík|bulk|housk|šátečk|táč)\w*|sausage rolls?|kie[lł]bas\w*|vysočin\w*|poličan\w*|jam[oó]n|head cheese|krkovi\w*|prejt|sulc|huspenin\w*|kan(?:čí|ec|ce)|divočák\w*|"
    r"(?:wild )?boar|lardo|capicola|soppressata|andouille|crackling|carnitas|prase\w*|praseč\w*|selátk\w*|selečí|"
    r"diviač\w*|diviak\w*|čajovk\w*|moravsk\w* vrab\w*|"
    # "Anglická" alone is bacon; the mustard and the frozen vegetables are not.
    r"anglická(?! (?:hořčic|zelenin|směs|omáčk|marmelád|okurk))"
)
#: Pork, unless the name says of what animal or plant they are.
_PORK_SHAPED: Final = (
    r"slanin\w*|bacon|bekon|speck|sádl\w*|masť|šun(?:k|ek)\w*|hams?|klobás\w*|sal[áa]m\w*|chorizo|salsicci\w*|sausages?|\w*wurst|"
    r"párk\w*|párek|párečk\w*|špekáč\w*|frankfurt\w*|debrecín\w*|hot ?dogs?|wieners?|pepperoni|v[uú]řt\w*|buřt\w*|uzenin\w*|"
    r"uzenk\w*|údenin\w*|utopen(?:ec|c\w*)|holandsk\w* říz\w*|(?:^|(?<=\bse )|(?<=\bs )|(?<=domácí )|(?<=pečená )|(?<=pečenou )|(?<=mražená )|(?<=[ds]ká )|(?<=ová )|(?<=ecí ))sekan[áou]+(?=$| (?:se?|na|peč\w*$)\b)|paštik\w*|paštét\w*|gelatine?|želatin\w*|aspik|mortadell\w*|panenk\w*|tenderloins?|kolen[oa]|lančmít\w*|luncheon meat|cold cuts|charcuterie|spam|kabanos\w*|"
    r"uzen\w+ mas(?:o|em|a)|smoked meat|spare ?ribs|marshmallow\w*"  # the last is gelatine
)
_BEAST: Final = (
    r"hověz\w*|hovädz\w*|(?:roast)?beef\w*|roastbíf|rostbíf|rib ?eye|svíčkov\w*|roštěn\w*|kližk\w*|brisket|sirloin|oxtail|"
    r"telec\w*|teľac\w*|veal|jehně\w*|jahňa\w*|lambs?|mutton|skopov\w*|baran\w*|kuř(?:e|ec|at|át)\w*|kura\w*|kurč\w*|"
    r"chickens?|slepi[cč]\w*|krůt\w*|mor(?:ka|ky|čac\w*)|turkeys?|kach[nň]\w*|kači(?:ca|c)\w*|kačac\w*|kačk\w*|ducks?|"
    r"hus(?:a|y|í\w*|ac\w*)|goose|foie gras|králi\w*|rabbits?|zajíc\w*|zaječ\w*|zajac\w*|zajač\w*|hares?|srnč\w*|jelen\w*|daňč\w*|diviny|"
    r"zvěřin\w*|bažant\w*|deer|pheasants?|křepel\w*|pštros\w*|venison|elk|bison|ostrich|partridges?|quails?|guinea fowl|capon|pigeon|squab|králík\w*|perličk\w*|merguez|game|drůbež\w*|hydin\w*|poultry"
)
_MEAT_SHAPED: Final = (
    r"mas(?:o|a|em|ov\w*|ox)|mäs\w*|meat\w*|mince|jat[eé]r\w*|játr\w*|játrov\w*|jatýr\w*|pečeň|pečienk\w*|livers?|ledvin\w*|"
    r"kidneys?|dršť\w*|tripe|suet|tallow|bone broth|žaludky|pastrami|bresaola|plec[eí]?|plecko|kýt\w*|uzený bok|kotlet\w*|"
    r"cracklings?|sweetbreads|escalopes?|křídl\w*|křidél\w*|krídl\w*|steh(?:n|en|ýn)\w*|drumsticks?|wings?|thighs?|biftek\w*|bifte\w*|tatarák\w*|haggis|osso buco|"
    r"čabajk\w*|[čc]evap\w*|jerky|\w*burger\w*|karbanát\w*|fašír\w*|řízk\w*|řízek|rez(?:eň|ne|ňov)|schnitzels?|nugget\w*|"
    r"nugetk?\w*|gyros|kebab\w*|steaks?|ribs?|žebír\w*|žebra|rebr\w*|paštik\w*|paštét\w*|pâté|pate|cutlets?"
)
#: Said alone: "uzené" after another word only says that it is smoked.
_ALONE: Final = r"^(?:domácí |libové |\w+sk[éá] )?(?:uzené|údené|mleté)$|^sekaná$|^(?:mletá|gulášová) směs$"


def _words(*lists: str, alone: bool = False) -> re.Pattern[str]:
    return re.compile(rf"\b(?:{'|'.join(lists)})\b" + (f"|{_ALONE}" if alone else ""), re.IGNORECASE)


_AN_ANIMAL: Final = _words(_PIG, _BEAST)
_A_PIG: Final = _words(_PIG)
_SHAPED: Final = _words(_PORK_SHAPED, _MEAT_SHAPED, alone=True)
_SHAPED_AS_PORK: Final = _words(_PORK_SHAPED)
_PLANT_OR_FISH_PATE: Final = (
    r"(?:zeleninov|čočkov|cizrnov|fazolov|květákov)\w* (?:paštik|paštét|sekan|klobás|salám|párk|párek|holandsk)\w*|"
    r"(?:houbov|žampionov|hráškov|dýňov|řepov|mrkvov|lilkov|olivov|rajčatov|mandlov|drožďov|tuňákov|sardinkov|makrelov|sleďov|tresč)\w* (?:paštik|paštét)\w*|"
    r"(?:paštik|paštét)\w* (?:ze? (?:\w+ )?|\()(?:zelenin|hub|houb|žampion|hrášk|dýn|řep|mrkv|lilk|oliv|rajčat|čočk|cizrn|fazol|tuňák|sardin|makrel|sleď|tres[ck])\w*"
)
_NOT_OF_PORK: Final = _words(_BEAST, _PLANT_OR_FISH_PATE, r"halal|k[oó]šer\w*|kosher|ryb\w*|fish|losos\w*|salmon")

#: Fish the allergen lists do not name.
_MORE_FISH: Final = _words(r"skate|bottarga|lox|mullet|char|brill|dorade|rockfish|pollack|escolar|sea urchin")
_FISHY: Final = (
    r"ryb\w*|fish|seafood|losos\w*|salmon|tuňá\w*|tuniak\w*|tuna|tres[kčt]\w*|cod|halibut\w*|mečoun\w*|swordfish|štikozub\w*|"
    r"hake|haddock|sea ?bass|mořsk\w*|morsk\w*|pstruh\w*|trout|kap(?:r|ř)\w*|carp|makrel\w*|mackerel|žralo\w*|shark|kingfish|"
    r"mahi|okoun\w*|perch|sum(?:ec|c)\w*|catfish|monkfish|skate|šprot\w*|sprats?|krevet\w*|shrimps?|prawns?|krab\w*|crabs?|"
    r"kalam[aá]r\w*|squid"
)
_OF_PLANTS: Final = (
    r"zelenin\w*|vegetables?|květák\w*|cauliflower|brokolic\w*|celer\w*|celeriac|zel(?:n|í|á)\w*|cabbage|lilk\w*|eggplants?|"
    r"aubergines?|cuket\w*|courgettes?|zucchini|hou(?:b|bov)\w*|hub\w*|hlív\w*|mushrooms?|brambor\w*|potato\w*|fazol\w*|fazuľ\w*|"
    r"beans?|čočk\w*|čočkov\w*|šošovic\w*|lentils?|cizrn\w*|cícer\w*|chickpeas?|hrach\w*|hrášk\w*|peas?|ovesn\w*|oats?|jáhl\w*|"
    r"pohank\w*|kokos\w*|coconuts?|jackfruit|sýr\w*|syrov\w*|hermelín\w*|camembert\w*|halloumi|paneer|cheese"
)
#: What goes with a burger or a steak, and what is only meant for meat.
_GOES_WITH: Final = (
    r"housk\w*|bulk\w*|žeml\w*|žemľ\w*|rohlík\w*|buns?|rolls?|omáčk\w*|sauces?|relish|fries|hranolk\w*"
)
_FOR_MEAT: Final = r"koření|korenie|kořenící|seasonings?|spices?|spice mix|rub"
_MADE_OF: Final = _words(_FISHY, _OF_PLANTS)
_BESIDE_MEAT: Final = _words(_GOES_WITH)
_A_SPICE: Final = _words(_FOR_MEAT)
#: Named after a dish with meat in it, the first of the two with bacon.
_WITH_BACON: Final = _words(r"[ck]arbonar\w*")
_WITH_MINCE: Final = _words(r"(?<!na )boloňsk\w*(?! omáčk\w* v prášku)|(?<!for )bolognese(?! mix)")
_MEATBALLS: Final = _words(r"meatballs?|masov\w*|mas(?:em|o)")
#: Animals that do not chew the cud, fish without scales. Pork and shellfish are read elsewhere.
_NOT_KOSHER: Final = _words(
    r"král[ií]\w*|rabbits?|zajíc\w*|zaječ\w*|hares?|sum(?:ec|c)\w*|catfish|pangas\w*|basa|(?<!lososový )(?<!lososí )(?<!pstruhový )(?<!lilkový )(?<!cuketový )kaviár\w*(?! z (?:lilk|cuket|losos|pstruh|(?:mořsk\w* )?řas))|(?<!salmon )(?<!trout )(?<!eggplant )(?<!aubergine )(?<!vegan )(?<!seaweed )caviar(?! lime)|úhoř\w*|eels?|žralo\w*|shark|monkfish|mořsk\w* ď\w*|mečoun\w*|swordfish"
)
_PLANT_MEAT: Final = re.compile(
    r"\b(?:veg[aá]n\w*|vegán\w*|vege|veggie\w*|vegetari\w*|vegetarián\w*|rostlinn\w*|rastlinn\w*|sój\w*|soya?(?![- ](?:glazed|marinated|braised))|bezmas\w*|"
    r"plant(?:[- ]based)?|meat(?:[- ]free|less)|bez masa|tofu|temp(?:eh\w*|e)|seitan\w*|robi|quorn)\b",
    re.IGNORECASE,
)
# "Ham (contains soya)", "chicken with tofu": what comes after these is no word for what the food is.
_AND_THEN: Final = re.compile(r"\s*[(,]|\s+(?:s|se|so|v|ve|na|with|in|on|and|or|nebo|contains|obsahuje)\s+"
                              r"|\s+(?:plněn\w*|filled with|stuffed with)\s+", re.IGNORECASE)
#: "Lamb and mint sausages": one thing, said after what it is made of.
_ONE_SAUSAGE: Final = re.compile(r"^(\w+) and \w+ (?=(?:sausages?|burgers?|meatballs|salami)$)", re.IGNORECASE)
#: "Klobása (halal)", "šunka (krůtí)": the kind, said after the name.
_KIND_AFTER: Final = re.compile(
    r"^([^(]+?)\s*\(((?:\d+ ?% )?(?:halal|k[oó]šer|kosher|beef|chicken|turkey|lamb|veal|duck|hověz|telec|kuřec|krůt|jehně|kach|"
    r"veg[aá]n|vege|vegetari[aá]|rostlinn|sójov|soy|plant|tofu|seitan|tempeh|houbov|čočkov|cizrnov|zeleninov|mushroom|lentil|meat-?free|meatless|nealko|non-alcoholic|alcohol-free)[\w-]*)(?:,[^)]*)?\)$",
    re.IGNORECASE,
)
_ALCOHOL: Final = re.compile(
    r"\b(?:vín(?:o|a|u|em|ě)|wines?|piv(?:o|a|u|em|ě)|beers?|ale|lager|stout|ležák\w*|cider|rum|tuzemák|vodk\w*|whisk\w*|brandy|"
    r"koňak\w*|cognac|likér\w*|liqueurs?|sherry|marsala|port wine|portsk\w*|vermouth|vermut\w*|martini|mirin|sak[eé]|gin|tequila|"
    r"amaretto|bourbon|calvados|madeira|limoncello|grappa|ouzo|triple sec|kirsch|absinthe?|aperol|campari|sangria|cointreau|baileys|(?:ruby|tawny) port|prosecco|champagne|šampaňsk\w*|sekt|slivovic\w*|becherovk\w*|fernet|griotk\w*|burčák\w*|vaječň[aá]k\w*|medovin\w*|plzeň|cava|absint|grand marnier|kahl[uú]a|guinness|irish cream|pastis|"
    r"pernod)\b(?! (?:vinegar|leaves|extract|essence|flavou?ring))",
    re.IGNORECASE,
)
#: "Nealkoholické bílé víno", "ocet z bílého vína", "víno bez alkoholu": taken out before looking for alcohol.
_NO_ALCOHOL: Final = re.compile(
    r"\b(?:dětsk\w* šampaňsk\w*|(?:nealko\w*|non[- ]alcoholic|alcohol[- ]free|dealcoholi[sz]ed) (?:\w+ )?\w+|\w+ \(?(?:nealko\w*|non[- ]alcoholic|alcohol[- ]free|bez alkoholu)|"
    r"(?:ocet|oct[aue]m?) (?:z \w+ )?\w+|bourbon\w* vanil\w*|vanil\w* (?:cuk\w+ |pod\w+ |lus\w+ |extra\w+ |past\w+ |beans? |sugar )?bourbon\w*|vinegar[,(]? \(?(?:\w+ )?(?:wine|cider|sherry|champagne))\b", re.IGNORECASE,
)
#: "Tea and coffee are not suitable for babies or young children" (NHS, "Drinks and cups for babies
#: and young children"). Herbs and fruit are no tea here, nor is what goes into a coffee.
_CAFFEINE: Final = re.compile(
    r"(?<!do )(?<!cikorková )(?<!obilná )(?<!bezkofeinová )(?<!decaf )(?<!decaffeinated )(?<!žitná )(?<!špaldová )(?<!ječná )(?<!chicory )(?<!barley )(?<!di )\b(?:káv(?:a|y|u|ou|ě|ov(?!in)\w*)(?! bez kofeinu| bezkofein| obiln| cikork| z cikork)(?<!kávová(?= smetan))(?<!kávové(?= mlék))|kafe|nescaf[eé]|kapu[cč][ií]no|čaj (?:černý|zelený|bílý|english breakfast)|coffee(?! (?:creamer|cream|whitener)|, decaf)|espress\w*|cappuccin\w*|latte|"
    r"(?:černý|zelený|bílý|ledový|earl grey|instantní) čaj|(?:black|green|white|iced|earl grey|english breakfast) tea|matcha|cold brew)\b",
    re.IGNORECASE,
)
_ENERGY_DRINK: Final = re.compile(r"\b(?:energetick\w* nápoj\w*|energeťák\w*|energy drinks?)\b", re.IGNORECASE)
_HONEY: Final = re.compile(r"\b(?:med|medu|medem|medy|medov\w*(?! melou)|včelí\w*|honey)\b", re.IGNORECASE)
#: Foods whose name borrows one of the words above.
_NO_SUCH_THING: Final = re.compile(
    r"\b(?:(?:slepič|slepač|kuřec|kurac|křepel|prepel|kach|kač|hus|krůt|pštros)\w* (?:vejc|vajec|vajíč|vajc)\w*|(?:vejc|vajec|vajíč|vajc)\w* (?:slepič|kuřec|křepelč|kach|kač|hus|od )\w*|"
    r"(?:hen|chicken|duck|goose|quail|turkey)(?:'?s'?)? eggs?|"
    r"fazol\w* (?:\w+ )?ledvin\w*|ledvin\w* fazol\w*|fazuľ\w* (?:\w+ )?obličk\w*|kidney beans?|kuřátk\w* (?:z |\()?h(?:ou|ub)\w*|"
    r"(?:masit|masov|mäsit)\w* (?:rajč|paradaj)\w*|rajč\w* masit\w*|beef(?:steak)? tomato\w*|masa harina|"
    r"pigeon peas?|lambs?['’]?s? lettuce|baran\w* roh\w*|beran\w* roh\w*|"
    r"(?:tapiok|cukrov)\w* perličk\w*|perličk\w* (?:tapiok|cukrov)\w*|perličkov\w* cibul\w*|cibul\w* perličk\w*|"
    r"(?:pod|na) svíčkovou|rajč\w* beefsteak\w*|char[- ]?grilled|corn masa|masa (?:flour|dough)|chicken of the woods|(?:na|for) (?:hot ?dog|pár[ek]|klobás|hamburger|burger|kuře|kuřat|maso|steak)\w*|"
    r"hroznov\w* vín\w*|(?:ginger|root) (?:beer|ale)|zázvorov\w* piv\w*|"
    r"meloun\w* (?:\w+ )?medov\w*|vín\w* hroznov\w*|vín\w* \(hroznov\w*|pampeliškov\w* med\w*|dandelion honey)\b",
    re.IGNORECASE,
)
# The screen for infants reads English; these are the ones the nutrition table has no English name for.
_NOT_FOR_INFANTS: Final = re.compile(
    r"\b(?:med|medu|medem|medov\w*(?! melou)|uzen\w*(?! paprik)|úden\w*|sal[áa]m\w*|klobás\w*|šun(?:k|ek)\w*|slanin\w*|"
    r"solen\w*|slan\w*|nakládan\w*|cukr\w*|čokolád\w*|sirup\w*|bujón\w*)\b",
    re.IGNORECASE,
)
_SWEETENED: Final = re.compile(
    r"\b(?:med(?:u|em|ov\w*)?|cukr\w*|sladidl\w*|čokolád\w*|sirup\w*|džem\w*|marmelád\w*|sušenk\w*)\b", re.IGNORECASE,
)
#: Foods whose English name says less: "sausages" for "párky", "cheese" for "hermelín".
_ONLY_CZECH_SAYS_IT: Final = (
    r"párk\w*|párek|párečk\w*|špekáč\w*|v[uú]řt\w*|buřt\w*|debrecín\w*|utopen(?:ec|c\w*)|kabanos\w*|"
    r"hermelín\w*|niv[auy]|cambozol\w*|plísňov\w*|s (?:\w+ ){0,3}plísn\w*|nepasterizovan\w*|"
    r"tatarák\w*(?! z (?:červen\w* )?(?:řep|avokád|rajč|mrkv|cuket|hub|žampi)\w*)|tatarsk\w* biftek\w*"
)
_NOT_UNDER_FIVE_IN_CZECH: Final = re.compile(rf"\b(?:{_ONLY_CZECH_SAYS_IT})\b", re.IGNORECASE)
_NOT_UNDER_FIVE: Final = re.compile(
    rf"\b(?:{_ONLY_CZECH_SAYS_IT}|ořech\w*|orech\w*|oříš\w*|mandl\w*|kešu|arašíd\w*|pistáci\w*|pekan\w*|"
    r"popcorn\w*|popping corn|pukanc\w*|studentsk\w* směs\w*|lékořic\w*|zrající kozí sýr\w*|bonb[oó]n\w*|lízát\w*|žvýkač\w*|marshmallow\w*|rýžov\w* (?:mlék|mliek|nápoj)\w*)\b",
    re.IGNORECASE,
)
_MERCURY_FISH: Final = re.compile(r"\b(?:žralo[kč]\w*|mečoun\w*|marlín\w*)\b", re.IGNORECASE)
_WITH_PIECES: Final = re.compile(r"\b(?:křup|kousk|nahrub|hrub)\w*\b", re.IGNORECASE)
#: Smooth or ground, nuts are wanted from six months on (prompts/_children.jinja).
_FOR_INFANTS: Final = re.compile(
    r"\b(?:medov\w* meloun\w*|meloun\w* (?:\w+ )?medov\w*|(?:arašíd|mandl|kešu|ořech|lísk|orech|pistáci)\w* (?:másl|masl|past|krém|olej|mlék|mliek|nápoj|smetan|omáčk|arom)\w*|"
    r"(?:másl|past|olej)\w* z (?:\w+ )?(?:arašíd|mandl|kešu|ořech|pistáci)\w*|kokosov\w* (?:ořech|oříš)\w*|"
    r"(?:(?:na|u|po)?mlet|drcen)\w* (?:\w+ )?(?:mandl|ořech|orech|arašíd|kešu)\w*|mandl\w* (?:na|u|po)?mlet\w*|mandlov\w* mou[kč]\w*|"
    r"cukrov\w* (?:kukuř|hráš|melou|lusk)\w*|(?:kukuř|hráš)\w* cukrov\w*|muškátov\w* (?:ořech|oříš)\w*|"
    r"bez (?:(?:přidan\w*|soli|cukr\w*|a) )*(?:soli|cukr\w*))\b",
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


_NO_MEAT: Final = frozenset({DietType.VEGETARIAN, DietType.VEGAN, DietType.PESCATARIAN})
_NO_PORK: Final = _NO_MEAT | {DietType.HALAL, DietType.KOSHER}


def allergens_of(diets: Iterable[DietType]) -> set[Allergen]:
    """The allergens whose foods these diets leave out."""
    return {allergen for diet in diets for allergen in _BY_ALLERGEN.get(diet, ())}


#: Diets people keep because the food makes them ill.
_AS_AN_ALLERGY: Final = frozenset({DietType.GLUTEN_FREE, DietType.DAIRY_FREE})


def with_diet_allergens(allergens: Iterable[Allergen], diets: Iterable[DietType]) -> list[Allergen]:
    """The declared allergens, and those of a diet that is checked like an allergy."""
    return sorted({*allergens, *allergens_of(_AS_AN_ALLERGY & set(diets))})


def only_czech_says_it(name: str) -> bool:
    """Whether a Czech name says a food that is not for a child under five and whose
    English name may not say so. For the screen of a finished recipe, which reads
    the English one (services/infant_screen.py)."""
    return _NOT_UNDER_FIVE_IN_CZECH.search(" ".join(name.split())) is not None


def is_not_for_the_age(name: str, youngest: AgeBand | None) -> bool:
    """Whether a Czech name says a food the youngest at the table must not get: for a
    word somebody typed or has in the fridge, where there may be no English one. A
    finished recipe has both, and there this would refuse ground almonds."""
    if youngest is None:
        return False
    name = " ".join(name.split())
    if _MERCURY_FISH.search(name):
        return True
    if youngest == AgeBand.SCHOOL:
        return False
    if not _WITH_PIECES.search(name):
        name = _FOR_INFANTS.sub(" ", name)
    return bool(_NOT_UNDER_FIVE.search(name) or (youngest == AgeBand.BABY and _NOT_FOR_INFANTS.search(name)))


def is_better_not_offered(name: str, youngest: AgeBand | None) -> bool:
    """Whether a name says a food the prompt asks to leave out at this age: alcohol, and
    for a small child sweet, under three salty too. No recipe is refused for it, but a
    model that is shown the honey cooks with it (docs/who-we-cook-for.md, "Age")."""
    if youngest is None:
        return False
    name = " ".join(name.split())
    if _ALCOHOL.search(_NO_ALCOHOL.sub(" ", _NO_SUCH_THING.sub("-", name))) and not _A_SPICE.search(name):
        return True
    if _ENERGY_DRINK.search(name):
        return True
    if youngest != AgeBand.SCHOOL and _CAFFEINE.search(name):
        return True
    if youngest not in SMALL_CHILD:
        return False
    name = _FOR_INFANTS.sub(" ", " ".join(name.split()))
    return bool(_SWEETENED.search(name) or (youngest in UNDER_THREE and _NOT_FOR_INFANTS.search(name)))


def is_off_the_diet(name: str, diets: Iterable[DietType]) -> bool:
    """Whether a food is meat, pork, honey or alcohol one of the diets leaves out."""
    chosen = set(diets)
    name = " ".join(name.split())
    name = _KIND_AFTER.sub(r"\2 \1", _NO_SUCH_THING.sub("-", name))
    name = _ONE_SAUSAGE.sub(r"\1 ", name)
    end = found.start() if (found := _AND_THEN.search(name)) else len(name)
    itself, beside = name[:end], name[end:]
    of_plants = _PLANT_MEAT.search(itself) is not None
    if (DietType.VEGAN in chosen and _HONEY.search(name) and not of_plants) or (
        DietType.HALAL in chosen and _ALCOHOL.search(_NO_ALCOHOL.sub(" ", name)) and not _A_SPICE.search(itself)
    ):
        return True
    if _A_SPICE.search(itself):  # koření na kuře
        return False
    if not of_plants and not _MADE_OF.search(name) and (
        _WITH_BACON.search(name) and chosen & _NO_PORK or _WITH_MINCE.search(name) and chosen & _NO_MEAT
    ):
        return True
    if chosen & _NO_MEAT:
        meat_beside = bool(_AN_ANIMAL.search(beside) or _SHAPED_AS_PORK.search(beside) or _MEATBALLS.search(beside))
        if _BESIDE_MEAT.search(itself):
            return meat_beside or _A_PIG.search(itself) is not None
        # A salmon burger is left to the check for fish.
        return bool(
            (DietType.PESCATARIAN not in chosen and _MORE_FISH.search(name)) or
            meat_beside or (not of_plants and (
                _AN_ANIMAL.search(itself) or (_SHAPED.search(itself) and not _MADE_OF.search(name))
                or (_SHAPED_AS_PORK.search(itself) and not _MADE_OF.search(itself))  # a sausage with cheese in it
            ))
        )
    if chosen & {DietType.HALAL, DietType.KOSHER}:
        if DietType.KOSHER in chosen and _NOT_KOSHER.search(name):
            return True
        return any(
            _A_PIG.search(part) or (_SHAPED_AS_PORK.search(part) and not _NOT_OF_PORK.search(part))
            for part in ((beside,) if of_plants or (_BESIDE_MEAT.search(itself) and not _A_PIG.search(itself)) else (itself, beside))
        )
    return False


def holds_pork(name: str) -> bool:
    """For who eats no pork without a diet: ham and most sausages are pork too."""
    return is_off_the_diet(_ALCOHOL.sub(" ", name), [DietType.HALAL])
