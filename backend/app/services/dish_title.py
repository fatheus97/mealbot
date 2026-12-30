"""A title names only what is in the dish.

The menu of the week gives a dish its title before the recipe is written, and the
recipe sometimes leaves one of its foods out: "Omeleta s párky a zelenou cibulkou"
of sausages and eggs (the owner, 2026-12-30). About one Czech recipe in ninety did it,
of 4,201 generated ones. The food goes from the title: that is exact and costs nothing,
where asking again would cost a wait and could bring another slip.

Only foods this table knows, only after "s", and only when neither the ingredients
nor the steps say the food or one that does for it. English titles did it in two
recipes of a thousand and are left alone."""

import re
from collections.abc import Iterable
from typing import Final

#: Foods in the words a title says them with. Words on one line do for one another,
#: also in the ingredients. What people make at home (kaše, omáčka, knedlíky) is not
#: here: the ingredients say what it is made of.
_FOODS: Final = tuple(tuple(line.split()) for line in """
cibule cibulka šalotka pórek
chléb chleba toast toust topinka rohlík houska bageta bulka veka žemle ciabatta bagel pečivo tortilla pita naan placka focaccia knäckebrot kaiserka dalamánek vánočka loupák croissant brioška lavaš
těstoviny nudle nudličky špagety penne makarony kolínka flíčky fusilli farfalle tagliatelle linguine fettuccine lasagne orzo vřetena mušle rigatoni gnocchi noky ravioli tortellini cannelloni pappardelle bucatini tarhoňa ramen udon soba pasta
rýže
brambory brambor hranolky
batáty
kuskus
bulgur
pohanka
jáhly
kroupy
quinoa
fazole fazolky
čočka
cizrna
hrách hrášek
mrkev karotka
celer
petržel petrželka
řepa
ředkev ředkvičky
kedlubna
zelí kapusta kadeřávek
květák
brokolice
špenát mangold
rukola polníček
rajče rajčata rajčátka
paprika papriky
okurka okurky
cuketa
lilek
dýně hokkaido
chřest
kukuřice
avokádo
olivy
kapary
žampiony houby hřiby hříbky hlíva shiitake šitake lišky portobello bedla
česnek
zázvor
křen
kopr
pažitka
bazalka
koriandr
máta
jablka jablko
hrušky hruška
banán banány
jahody
maliny
borůvky
ostružiny
švestky
meruňky
broskve nektarinky
třešně višně
pomeranč mandarinka
citron citrón limetka
ananas
mango
datle
fíky
rozinky
brusinky
rybíz
ořechy oříšky mandle kešu pistácie arašídy pekany makadamie kaštany piniové
vejce vajíčka vajec žloutky bílky
šunka slanina pancetta prosciutto bůček špek
párky párek klobása klobásky buřty
salám
tuňák
losos
treska
makrela
sardinky
krevety
tofu
tempeh
sýr eidam gouda guda čedar cheddar mozzarella parmazán parmezán feta balkán balkánský niva hermelín cottage ricotta emental halloumi gruyère gorgonzola pecorino padano parmigiano reggiano lučina žervé gervais eidamský roquefort provolone burrata ementál akawi oštiepok korbáčiky tvarůžky brynza camembert brie mascarpone tvaroh
jogurt skyr
smetana
máslo
med
skořice
kakao čokoláda
mák
povidla džem marmeláda
hořčice
kečup
majonéza
""".strip().splitlines())

_PLAIN: Final = str.maketrans("áéíóúůýěčďňřšťžľĺôäŕ", "aeiouuyecdnrstzlloar")
#: Endings of all cases, and what is left when "cibule" or "párek" drops its "e".
_ENDING: Final = re.compile(r"(?<=\w{2})(?:ami|emi|ech|ich|ach|mi|em|im|am|ou|[aeiouy])$")


def _stem(word: str) -> str:
    stem = _ENDING.sub("", word.translate(_PLAIN))
    return re.sub(r"(?<=\w{2})e(?=[kvrlnt]$)", "", stem)


_STEMS: Final = tuple(frozenset(_stem(word) for word in line) for line in _FOODS)


def _words(text: str) -> list[str]:
    return re.findall(r"[^\W\d_]+", text.casefold())


def _promised(part: str) -> frozenset[str] | None:
    """The line of the food a part of a title ends with: "zelenou cibulkou"."""
    words = _words(part)
    return next((line for line in _STEMS if _stem(words[-1]) in line), None) if words else None


def honest_title(title: str, said: Iterable[str]) -> str:
    """``title`` without the foods that ``said``, the ingredients and the steps, never mention."""
    match = re.fullmatch(r"(?P<dish>[^,()]+?) (?P<joint>se?) (?P<foods>[^()–:-]+)", title)
    if not match or re.search(r" (?:se?|na|ve?|ze?|bez|po|pod|do|od|podle) ", match["foods"]):
        return title  # What belongs to what is not certain there.
    known = {_stem(word) for text in said for word in _words(text)}
    parts = re.split(r", | a | i ", match["foods"])
    kept = [
        part for part in parts
        if (line := _promised(part)) is None or any(word.startswith(stem) for stem in line for word in known)
    ]
    if len(kept) == len(parts):
        return title
    if not kept:
        return match["dish"]
    joint = match["joint"] if kept[0] == parts[0] else "se" if kept[0][0] in "sšzž" else "s"
    return f"{match['dish']} {joint} {', '.join(kept[:-1])}{' a ' if kept[1:] else ''}{kept[-1]}"
