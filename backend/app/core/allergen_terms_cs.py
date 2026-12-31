"""Czech words for the EU-14 allergens, for both checks in `allergen_screen`.

What someone types has no English name, so `allergen_screen.edit_warnings` reads
it against these lists next to the English ones. A hit there warns and never
blocks, so where Czech usage is unclear the lists flag. The check of a generated
Czech plan reads the ingredient names against them as well, but there a hit
refuses the day, so it counts only when the English name does not clear the food
itself ("coconut yoghurt"). It does not read the steps in Czech.

**How to read an entry.** A regular expression matched at the START of a word,
because Czech inflects: "masl" reads máslo, másla, máslem and máslový. A letter
written without an accent matches any accent, so "maslo" typed without them is
read too. (Each letter becomes a character class, so an entry cannot hold one.)
A letter written WITH an accent matches only itself. That is for words that
differ by the accent alone, and there dropping it costs something:

* sýrový (of cheese) / syrový (raw): "syrova omacka" is read as cheese, a bare
  "syrovy" as raw.
* mušle (mussels) / müsli: "musli" is read as müsli.
* lískový (hazel) / liškový (of chanterelles): "liskovy" needs a noun that fits.
* máslo / mašle (bow-tie pasta), krupky / křupky (puffs), ovsem / ovšem (however),
  veka / věk (age): typed without accents, these are read as the allergen.

**Scope** is that of the English lists in dietary_reference.py, sulphites left
out as there. Where a Czech kitchen uses a word its own way, the safe side:

* Gluten. Knedlík, halušky, noky, palačinka and lívanec are made with wheat flour,
  the potato ones too, so only "bezlepkový" clears them. Krupice is wheat and
  kroupy are barley until another grain is named. Bare "vločky" are oats, pivo is
  barley malt, and bešamel and jíška start with flour. "Svíčková" is a cut of beef
  as often as the sauce, so it stays out: the sauce shows in its cream and flour.
* Milk. "Bezlaktózový" is still milk. "Kokosový jogurt" is usually milk yoghurt
  with coconut, "oříškové máslo" also means browned butter, and "rostlinná
  šlehačka" often has milk protein, so none of the three is cleared.
* Eggs. Tatarka is mayonnaise, sníh is whipped whites, trojobal has both egg and
  flour.
* Celery. "Kořenová zelenina" and "polévková zelenina" are carrot, parsley root
  and celeriac.
* "Mořské plody" are crustaceans and molluscs. "Krabí tyčinky" are fish held
  together with egg white and wheat starch.

✍️ Curated like the English lists. tests/test_allergen_terms_cs.py holds them
against every Czech name in data/nutrition/aliases.csv, both ways.
"""

from __future__ import annotations

from typing import Final

from app.core.dietary import Allergen

#: Anchovies, egg yolk and parmesan; people write it in either order.
_CAESAR: Final = (
    r"(?:caesar|cesar|cezar)\w* (?:dres|omac|zaliv)|(?:dres|omac|zaliv)\w* (?:caesar|cesar|cezar)"
)

#: Yolk with butter or cream.
_BOTTLED_WITH_EGG: Final = r"(?:holandsk|carbonar)\w* omac|omac\w* (?:holandsk|carbonar)"

CZECH_TERMS: Final[dict[Allergen, tuple[str, ...]]] = {
    Allergen.CEREALS_WITH_GLUTEN: (
        # The grains. "Lepkavá rýže" is sticky rice.
        r"lepek", r"lepk(?!av)", r"gluten(?:u|em)\b", r"obil", r"psenic", r"spald", r"kamut",
        r"chorasan", r"durum", r"tritikal", r"dvouzrnk", r"jednozrnk", r"zitn",
        r"zit(?:o|a|u|em|e)\b", r"jecmen", r"jecn", r"(?!křou)kroup", r"krupic",
        r"(?!křup)krup(?:k|ek)", r"oves\b", r"ovesn", r"(?!ovš)ovs(?:a|u|em|e)\b",
        r"vlock", r"kukuricn\w* lupink", r"cereali", r"(?!mušl)musli\b", r"granol", r"otrub", r"graham", r"bulgur",
        r"kuskus", r"ptitim", r"tarhon", r"semol", r"kernotto", r"seitan", r"klaso\b",
        # Malt, beer, yeast, starch. "Sladký" is sweet.
        r"slad(?:|u|em|y)\b", r"sladov", r"sladin", r"piv(?:o|a|u|em)\b", r"pivn",
        r"pivovarsk", r"lezak", r"birel", r"radler", r"modifikovan\w* (?:\w+ )?skrob",
        r"melt(?:a|y|u|ou)\b", r"kavovin", r"polevkov\w* koren",
        r"sojov\w* omac", r"omac\w* sojov",
        # Flour. "Moučkový cukr" is icing sugar.
        r"mouk", r"mouce\b", r"moucn", r"jisk(?!r)", r"zapraz", r"besamel",
        r"trojobal", r"obal(?:ova|e)n", r"nuget", r"stripsy", r"(?:smazen|holandsk)\w* (?:\w+ )?riz(?:e)?k",
        r"smazen\w* cibulk", r"(?<!na )bramborak",
        # Bread and pastry. Bare "toast" only as the last word: in an English step it
        # is what one does to cumin.
        r"chleb", r"chlib", r"peciv", r"housk", r"houstic", r"knackebrot", r"rohli(?:k|c)", r"baget", r"zeml",
        r"dalaman", r"kaiserk", r"vanock", r"mazan(?:ec|c)", r"muffin", r"slan\w* tycin", r"bulk(?:a|y|u|ou|ach|ami)\b",
        r"(?!věk)vek(?:a|y|u|ou)\b", r"toust", r"toast(?:ov|u|y|em|ech|\W*$)",
        r"topink", r"brio(?:s|che)", r"strouhank", r"kruton", r"krouton", r"suchar",
        r"krekr", r"preclik", r"bagel", r"croissant", r"tortill(?!as?\b)", r"piskot",
        r"fregol", r"jitrnic", r"jelit(?:o|a|k|ek)", r"koblih", r"loupak", r"strudl", r"zavin(?:|u|em|y)\b", r"lavas\b",
        r"dort", r"kolac", r"babovk", r"bucht", r"bublanin", r"vdol(?:ek|k)", r"vetrni(?:k|c)", r"trdeln", r"medovni(?:k|c)", r"marlenk",
        r"linec(?:k|\b)", r"vanocn\w* cukrov", r"vafl", r"langos", r"pletynk", r"piro(?:h|z)", r"jarn\w* zavit(?:ek|k)",
        r"horalk", r"tatrank", r"fidork", r"zmrzlin\w* (?:v )?kornout", r"kornout\w* (?:na|se) zmrzlin",
        r"susenk", r"oplat", r"pernik", r"test(?:o|a|u|em|icko|icka|icek)\b",
        # Dumplings, pancakes, pasta. "Na nudličky" is a way to cut meat.
        r"knedl", r"halusk", r"nok(?:y|u|um|ech|ami)\b", r"gnocch", r"livan",
        r"palacin", r"testovin", r"nudl(?!ic)", r"nudlic\w* do pol", r"spaget",
        r"makaron", r"kolink", r"vreten", r"vrtul", r"fl(?:ick|ek)(?:y|u|ach|ami)\b", r"mašl",
        r"fusill", r"penne\b", r"tagliatel", r"farfall", r"lasan", r"lasagn",
        r"raviol", r"tortel(?:l?in|l?on)",
        # Wheat starch holds it together.
        r"surimi", r"krab\w* tyc", r"ryb\w* prst", r"lekoric",
        # Sauces thickened with wheat or made with malt.
        r"hoisin", r"worcest", r"worchest",
        # Slovak, as in a fridge: chlieb, rožok, múka, cestoviny, rezance. A Slovak
        # names food in the Czech app too, and a missed word here is a missed allergy.
        r"chlieb", r"rozok", r"rozk", r"muk(?:a|y|u|ou)\b", r"mucn", r"cestovin", r"rezanc", r"pecivo\b",
    ),
    Allergen.CRUSTACEANS: (
        r"korys", r"krevet", r"garnat", r"krab(?!ic(?!h))", r"humr",  # "krabice" is a box
        # "Rakytník" is sea buckthorn.
        r"rak(?:|a|u|y|em|um|ech|ovi)\b", r"rac(?:i|iho|im|ich|imi)\b",
        r"langust", r"kril(?:|u|em|ovy)\b", r"skampi", r"kimc", r"kari past", r"past\w* kari",
        r"\bxo omac",
        r"morsk\w* plod", r"plod\w* more", r"dar\w* more",
    ),
    Allergen.EGGS: (
        # "Vejčitá rajčata" are plum tomatoes, "bílkovina" is protein.
        r"vejc(?!it)", r"vajec", r"vajic", r"zloutek", r"zloutk", r"bilek",
        r"bilk(?!ovin)", r"majonez", r"tatark", r"tatarsk\w* omac", r"snih\b",
        r"sneh(?:u|em)\b", r"snehov", r"pusink", r"omelet", r"volsk\w* o(?:k|c)",
        r"trojobal", r"albumin", r"brio(?:s|che)", r"piskot", r"surimi", r"krab\w* tyc",
        r"vanock", r"mazan(?:ec|c)", r"cerstv\w* (?:testovin|tagliatel)", _CAESAR,
        r"ranch\w* (?:dres|omac)", r"dres\w* ranch", r"tisic ostrov", r"dres\w* s modr\w* syr",
        r"smes\w* na (?:livan|palacin)",
        r"smakoun", r"laskonk", _BOTTLED_WITH_EGG, r"hamburgerov\w* omac", r"lineck\w* test", r"raviol", r"tortel(?:l?in|l?on)",
        r"vajc", r"zltok", r"zltk",  # Slovak
    ),
    Allergen.FISH: (
        # "Rybíz" is currants, "sledovat" is to watch. "Sled" is also a sequence, which
        # no recipe says, so it is read as herring.
        r"ryb(?!iz|nik)", r"losos", r"tunak", r"tuniak", r"tresk", r"tresc", r"makrel",
        r"pstru(?:h|z)", r"morcak", r"dorad(?:a|y|u|ou)\b", r"sprot", r"kapr(?!ad)", r"candat", r"stik(?:a|y|u|ou|am)\b", r"sardin(?!ia)",
        r"sardel", r"olejovk", r"an(?:c|s)ov",
        r"sled(?:|e|i|em|um|ich|ov(?:y|a|e|ou|ych))\b",
        r"slanec", r"uzenac", r"zavinac", r"matjes", r"pecenac", r"kaviar", r"jikr",
        r"uhor(?:|e|i|em|u|um|ich)\b", r"platys", r"platyz", r"prazm", r"hejk",
        r"stikozub", r"halibut", r"tilapi", r"pangas", r"sumec", r"sumc", r"okoun",
        r"siven", r"jeseter", r"mecoun", r"morsk\w* (?:vlk|das|jazyk)", r"krab\w* tyc",
        r"surimi", r"kimc", r"tapenad", r"taramasalat", r"puttanesc", r"worcest", r"worchest", _CAESAR,
    ),
    Allergen.PEANUTS: (
        r"arasid", r"burak", r"(?:bursk|zemn)\w* or(?:e|i)",
        r"or(?:e|i)\w* (?:bursk|zemn)", r"podzemnic", r"satay", r"sate\b",
        r"smes\w* orech", r"orech\w* smes", r"studentsk\w* smes", r"horalk",
    ),
    # "Tamarind" is a fruit.
    Allergen.SOYBEANS: (
        r"soj", r"tofu", r"tempeh", r"miso\b", r"edamam", r"natt(?:o|a)", r"tamari(?!n)",
        r"kecap manis", r"hoisin", r"(?:vegan|rostlin)\w* mlet", r"rostlin\w* bilkovin",
    ),
    Allergen.MILK: (
        r"mlek", r"mlec(?:n|k|e\b)", r"mli(?:k|c)", r"mliek", r"mliec", r"smotan", r"slahack", r"cmar\b", r"bezlaktoz", r"laktoz",
        r"kasein", r"syrovatk",
        # "Mašle" are bow-tie pasta, "šálek" is a cup.
        r"(?!mašl)masl", r"podmasl", r"smetan", r"slehack", r"creme fraiche", r"taven",
        r"jogurt", r"kefir", r"zakys", r"skyr(?:|u|em|y)\b", r"tvaroh", r"pudink", r"besamel",
        r"zmrzlin", r"(?!šál)salk(?:o|a|em)\b",
        # "Syrový" is raw.
        r"sýr", r"syr(?:|a|u|em|y|um|ech|ecek|ecky)\b",
        r"syrov\w* (?:omac|polev|pomaz|posyp|napln|krem|kulic|tyc|fondue|chut)",
        r"syreck", r"tvaruzk", r"brynz", r"bryndz", r"eidam", r"ement", r"goud",
        r"hermelin", r"niv(?:a|y|u|ou)\b", r"parm(?:a|e)(?:z|s)", r"mozz?arel", r"ricott",
        r"mascarpon", r"feta\b", r"fet(?:y|u|ou)\b", r"cedar(?!\W*plank)", r"cheddar", r"gruyer",
        r"camember", r"cambozol", r"emment", r"gorgonzol", r"burrat", r"halloumi", r"zerve\b", r"lucin",
        r"ostiep", r"ostep(?:ek|k)", r"parenic", r"scamorz", r"stracciatel", r"romadur", r"pribinac", r"termix",
        r"ajran", r"kysk(?:a|y|u|ou)\b", r"vesel\w* krav", r"tradicn\w* pomazankov", r"lipan(?:ek|k)",
        r"korbac", r"cottage", r"brie\b", r"ghi\b",
        r"pest(?:o|a|u|em)\b", r"bil\w* cokolad", r"brio(?:s|che)", r"croissant",
        r"naan", r"nutel", r"(?:cokolad|liskoorisk)\w* pomaz", r"vanock", r"mazan(?:ec|c)",
        r"maasdam", r"parmigian", r"gran\w* moravi", r"philadelphi", r"t(?:z|s)a(?:t|d)?zik", r"karamel\w* bonbon", _CAESAR, r"ranch\w* (?:dres|omac)", r"dres\w* ranch",
        r"smes\w* na (?:livan|palacin)", _BOTTLED_WITH_EGG, r"lineck\w* test",
    ),
    Allergen.TREE_NUTS: (
        r"orech", r"oresk", r"orisek", r"orisk", r"oriesk", r"mandl", r"lískov",
        r"liskov\w* (?:masl|mlek|olej|past|mouk|jad)", r"liskooris", r"vlasskoorech",
        r"kesu", r"pekan", r"pistac", r"makadam", r"kastan", r"marcipan", r"pralin",
        r"studentsk\w* smes", r"nugat", r"nutel", r"cokolad\w* pomaz", r"gianduj", r"pest(?:o|a|u|em)\b",
    ),
    Allergen.CELERY: (r"celer", r"(?:korenov|polevkov)\w* zelenin", r"zelenin\w* (?:do polev|(?:pod|na) svick)"),
    Allergen.MUSTARD: (r"horcic", r"medovohorcic", r"dijon", r"kremzsk"),
    Allergen.SESAME: (
        r"sezam", r"tahin", r"hum+us", r"cizrnov\w* pomaz", r"chalv", r"halv(?:a|y|u|ou)\b", r"gomasi",
        r"hoisin",
    ),
    # "Lupínky" are chips or flakes.
    Allergen.LUPIN: (r"lupin(?!e?k)", r"vlci\w* bob"),
    Allergen.MOLLUSCS: (
        r"mekkys", r"slavk", r"slavek", r"mušl", r"musl(?!i)", r"ustric", r"chobotnic",
        r"kalamar", r"kalmar", r"olihen", r"olihn", r"sepi(?:e|i|ov\w*)\b", r"hlemyzd",
        r"sne(?:k|ci)", r"hrebenatk", r"skebl", r"morsk\w* plod", r"plod\w* more", r"dar\w* more",
        r"\bxo omac",
    ),
}

#: As ``BOUGHT_READY_TERMS``: what a shop sells ready, read in the name of a food and not of a dish.
_BATTER: Final = (
    r"muffin", r"koblih", r"donut", r"livan", r"palacin", r"vafl", r"babovk", r"(?:dortov|piskotov)\w* korpus", r"(?:makov|povidlov|tvarohov)\w* kolac",
    r"lemon curd", r"holandsk\w* riz(?:e)?k", r"spekov\w* knedl", r"karlovarsk\w* knedl",
)
#: Not what it is made with: "omáčka na pizzu", "pizza mouka".
_PIZZA: Final = r"(?<!na )(?<!for )pizz(?:a|y|u|ou|e)\b(?! (?:test|mouk|koren|omac|mozz|syr|sauce|dough|flour|cheese|spice|season|base|crust))"
CZECH_BOUGHT_READY: Final[dict[Allergen, tuple[str, ...]]] = {
    Allergen.CEREALS_WITH_GLUTEN: (
        _PIZZA, r"korpus", r"perni(?:k|c)", r"kroket", r"(?:mozzarellov|sezamov|syrov)\w* tycin", r"skoricov\w* sne(?:k|c)", r"sp(?:a|ä)tzl", r"kvas(?:ek|k(?!ov))",
        r"tiramisu", r"satec(?:ek|k)", r"cokoladov\w* kulic", r"mlecn\w* rez", r"omac\w* z cern\w* fazol", r"robi\b", r"mrazen\w* (?:\w+ )?riz(?:e)?k",
        # Thickened with flour, in a glass or a packet.
        r"(?:koprov|rajsk|svickov|houbov|peprov|krenov|smetanov)\w* omac", r"(?:polevk|omac|smes)\w* (?:\w+ ){0,3}v prasku", r"instantn\w* (?:\w+ )?polevk", r"gulasov\w* polevk",
    ),
    Allergen.EGGS: (
        *_BATTER, r"perni(?:k|c)", r"tiramisu", r"(?:jatrov|masov)\w* knedl", r"sp(?:a|ä)tzl", r"mlecn\w* rez",
        r"(?:housk|kynut|zemlov)\w* knedl", r"knedl\w* (?:housk|kynut|zemlov)", r"obalovan\w* (?:\w+ ){0,2}(?:riz(?:e)?k|syr|eidam|hermelin)", r"smazen\w* (?:\w+ )?riz(?:e)?k", r"koktejlov\w* omac", r"rybi\w* salat",
    ),
    Allergen.MILK: (
        *_BATTER, _PIZZA, r"loupak", r"skoricov\w* sne(?:k|c)", r"cookies s cokolad", r"cokoladov\w* cookies", r"nanuk", r"pralin", r"bonbonier", r"cokoladov\w* (?:bonbon|tycin|pen)", r"proteinov\w* tycin",
        r"kav\w* 3 ?v ?1", r"cappuc", r"kapuc", r"ledov\w* kav", r"slan\w* karamel", r"budapest", r"(?:lososov|cesnekov)\w* pomaz", r"cesnekov\w* (?:baget|chleb)",
        r"pistaciov\w* krem", r"hotov\w* lasagn", r"tikka", r"korma", r"(?:koprov|svickov|houbov|peprov|krenov)\w* omac",
    ),
    Allergen.MUSTARD: (r"tatark", r"tatarsk\w* omac", r"francouzsk\w* dres", r"hamburgerov\w* omac", r"koren\w* na nakladan"),
    Allergen.CELERY: (r"svickov\w* omac",),
    Allergen.SOYBEANS: (r"gyoz", r"omac\w* z cern\w* fazol"),
    Allergen.CRUSTACEANS: (r"tom yum",),
    Allergen.FISH: (r"tom yum", r"(?<!na )sushi\b(?! (?:ryz|ocet|zazvor|nori|ras|rice|vinegar|ginger|grade))"),
}

#: Whole phrases that hold a term and are not the allergen.
CZECH_SAFE: Final[dict[Allergen, tuple[str, ...]]] = {
    Allergen.CEREALS_WITH_GLUTEN: (
        r"do peciva", r"krupicov\w* cuk\w*", r"cuk\w* krupic\w*",
        r"pernikov\w* koren\w*", r"koren\w* (?:do|na) pernik\w*",
        r"moucn\w* brambor\w*", r"brambor\w* moucn\w*",
        r"(?:mou(?:k|c)|testovin)\w* ze? (?:cizrn|ryz|pohank|kukuric|mandl|kokos|brambor"
        r"|coc|hrach|vlc)\w*",
        r"potatoes for gnocchi", r"koreni\w? na (?:testovin|spaget|pizz)\w*",
        r"bezlepkov\w* plat\w* (?:na )?lasagn\w*",
        r"vepr\w* kolink\w*", r"kolink\w* vepr\w*", r"spagetov\w* dyn\w*", r"dyn\w* spagetov\w*", r"vlockov\w* sul\w*", r"sul\w* (?:ve )?vlock\w*", r"dortov\w* zele", r"zele (?:na|do) dort\w*",
        r"(?:omac|pest)\w* na (?:testovin|spaget|pizz)\w*",
    ),
    Allergen.MILK: (
        r"maslov\w* (?:dyn|fazol|hrus|salat)\w*", r"(?:dyn|fazol|hrus|salat)\w* maslov\w*",
        r"ml(?:e|i)k\w* z (?:kokos|mandl|ovs|soj|ryz|kesu)\w*",
        r"drozdi \(?pro syrov\w* chut\w*", r"(?:\w+ )?pudinkov\w* prasek\w*", r"pudink\w* v prasku", r"zlaty klas\w*(?: pudink\w*)?", r"ztuzovac\w* (?:do )?slehack\w*", r"vodov\w* nanuk\w*", r"(?:anglick\w*|english|breakfast|toasting) muffin\w*",
        r"(?:tikka|korma)(?: masala)? (?:koren|past|smes|spice|powder|season|mix)\w*", r"koren\w* (?:na )?(?:tikka|korma)\w*",
    ),
    Allergen.TREE_NUTS: (
        r"(?:muskatov|bursk|zemn)\w* or\w+", r"kokosov\w* orech(?:|y|u|em|ech)\b",
        r"or(?:ech|is)\w* (?:muskatov|kokosov|bursk|zemn)\w*",
        r"vodn\w* kastan\w*", r"kastanov\w* (?:zampion|hub)\w*",
        r"(?:zampion|hub)\w* kastanov\w*",
    ),
    Allergen.EGGS: (r"nahrad\w* vaj\w*", r"(?:anglick\w*|english|breakfast|toasting) muffin\w*", r"pernikov\w* koren\w*", r"koren\w* pernikov\w*", r"(?:do|na) pernik\w*"),  # "vaječná náhrada" is mostly egg white
    Allergen.FISH: (r"koreni\w? na ryb\w*", r"rybi koreni\b"),  # not "rybí kořeněné filé"
    Allergen.MOLLUSCS: (
        r"testovin\w* musl\w*",
        r"hliv\w* ustric\w*", r"ustric\w* hliv\w*", r"skoricov\w* sne(?:k|c)\w*",
    ),
}

#: "<adjective> <noun>" in either order, where the adjective says what the thing is
#: made of instead: (adjectives, nouns), with None for every term of the allergen.
_VEGAN = r"vegansk|vegan"
_PLANT_MILK = (
    r"kokosov|mandlov|ovesn|sojov|ryzov|konopn|kesu|hrachov|makadamov|orechov"
    r"|lískov|liskooriskov|spaldov|pohankov|jahlov|lnen"
)
_OTHER_GRAIN = (
    r"ryzov|kukuricn|pohankov|mandlov|kokosov|cizrnov|bramborov|sojov|cockov"
    r"|fazolov|hrachov|jahlov|amarantov|quino\w*|tapiokov|maniokov|kastanov|cirokov"
    r"|tef+ov|bananov|konopn|lnen|lupinov|arasidov|orechov|dynov|slunecnicov"
    r"|lískov|liskooriskov|vlasskoorechov|cuketov|konjakov|sklenen"
)
CZECH_CLEARED: Final[dict[Allergen, tuple[tuple[str, str | None], ...]]] = {
    Allergen.CEREALS_WITH_GLUTEN: (
        (r"bezlepkov|gluten(?: |-)free", None),
        (r"bezlepkov", r"tortill"),  # a bare "tortilla" is no term here
        (
            _OTHER_GRAIN,
            r"mouk|mouc|nudl|testovin|spaget|makaron|penne|fusill|lasagn|krup"
            r"|kroup|krekr|chlebic|tortill|strouhank|otrub",
        ),
        # Not maize: corn flakes are made with barley malt.
        (_OTHER_GRAIN.replace("kukuricn|", ""), r"vlock"),
        # chilli flakes, nutritional yeast
        (r"chil\w*|cil\w*|kvasnicov", r"vlock"),
        # "Pasta" is a paste in Czech. "Miso pasta" is also an English dish, so only
        # Czech adjectives clear it.
        (
            r"arasidov|burakov|sezamov|mandlov|orechov|liskooriskov|pistaciov|rajcatov"
            r"|olivov|cesnekov|zazvorov|krevetov|ancovickov|sardelov|tamarindov|kari|wasabi|yum",
            r"past(?:a|y|e|u|ou)\b",
        ),
    ),
    Allergen.MILK: (
        (rf"{_VEGAN}|nemlecn|bezmlecn", None),
        (_PLANT_MILK, r"ml(?:e|i)k|smetan|slehack"),
        (r"rostlinn", r"ml(?:e|i)k|smetan|masl"),
        (
            _PLANT_MILK + r"|arasidov|burakov|kakaov|bambuck|slunecnicov|sezamov"
            r"|pistaciov|dynov|jablecn",
            r"masl",
        ),
        (r"sojov|ovesn|rostlinn", r"jogurt|tvaroh"),
        (r"sojov|mandlov|kesu", r"sýr|syr"),
    ),
    Allergen.EGGS: ((rf"{_VEGAN}|rostlinn|bezvajecn", None),),
    Allergen.FISH: ((_VEGAN, None),),
    Allergen.CRUSTACEANS: ((_VEGAN, None),),
    Allergen.MOLLUSCS: ((_VEGAN, None),),
}

#: "<term> bez <this>" clears the term. Not "bez laktózy": that is still milk.
CZECH_WITHOUT: Final[dict[Allergen, str]] = {
    Allergen.CEREALS_WITH_GLUTEN: r"(?:obsahu )?lepk",
    Allergen.MILK: r"mlek|mlec",
    Allergen.EGGS: r"vajec|vajic|vejc",
    Allergen.TREE_NUTS: r"orech|oris|oresk",
}
