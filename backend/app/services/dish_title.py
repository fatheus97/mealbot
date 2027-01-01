"""A title names only what is in the dish.

The menu of the week gives a dish its title before the recipe is written, and the
recipe sometimes leaves one of its foods out: "Omeleta s párky a zelenou cibulkou"
of sausages and eggs (the owner, 2026-12-30). About one Czech recipe in ninety did it,
of 4,201 generated ones. The food goes from the title: that is exact and costs nothing,
where asking again would cost a wait and could bring another slip.

The way it is cooked has to be true too: a cook found "Pečené kuřecí prso" that is fried in a pan and "Roasted
Chickpeas" straight from the tin (2027-01-01, 21 of 1,137 recorded recipes).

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
těstoviny nudle nudličky špagety penne makarony kolínka flíčky fusilli farfalle tagliatelle linguine fettuccine lasagne orzo vřetena rigatoni gnocchi ravioli tortellini cannelloni pappardelle bucatini tarhoňa ramen udon soba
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


_MEAT: Final = r"(?:kuřec|krůt|kachn|vepř|hověz|telec|jehn|mas[oae]|prs|steak|řízk|filet|ryb|los[oe]s|tresk|pstruh)"
_COOKED_MEAT: Final = r"(?:chicken|turkey|duck|beef|pork|lamb|veal|steak|sausages?|salmon|cod|trout|tuna|fish|fillet|broccoli|zucchini|peppers?)\b"
#: The name says so, the steps say nothing of it, and they say this instead.
_NAMED: Final = (
    (re.compile(rf"\b(?P<how>pečen)(?=(?:é|á|ý|ým|ými|ou|ého|ých) (?:\w+ )?{_MEAT})", re.I), "opečen",
     re.compile(r"troub|gril|rošt|horkovzd|\b(?:u|do|za)?peč(?!liv)", re.I),
     re.compile(rf"(?=[^.;]*(?:opék|opeč|restuj|smaž))[^.;]*\b{_MEAT}", re.I)),
    (re.compile(rf"(?<!-)\b(?P<how>grilled|roast(?:ed)?|baked) (?=(?:(?!and |with |cheese )\w+ ){{0,2}}{_COOKED_MEAT})", re.I), "pan-fried ",
     re.compile(r"\boven|broil|grill|roast|\bbak(?:e|ing)|air.?fry|cold cuts|deli\b|cooked (?:chicken|turkey|beef)", re.I),
     re.compile(rf"(?=[^.;]*\b(?:skillet|pan|wok|oil)\b)(?=[^.;]*\b(?:cook|fry|sear|brown|saut[eé]))[^.;]*\b{_COOKED_MEAT}", re.I)),
    (re.compile(r"\b(?P<how>roasted) (?=chickpeas\b)", re.I), "", re.compile(r"\boven|broil|grill|roast|\bbak(?:e|ing)|fry|skillet|\bpan\b|crisp", re.I), re.compile("chickpea", re.I)),
)


def title_as_cooked(title: str, said: Iterable[str]) -> str:
    """``title`` with "fried" for meat that is called roast or grilled and never sees an oven or a grill."""
    text = ". ".join(said)
    for named, instead, does, cooked in _NAMED:
        how = named.search(title)
        if how and not does.search(text) and cooked.search(text):
            word = instead[:1].upper() + instead[1:] if how["how"][0].isupper() else instead
            if word == "Pan-fried " and title[how.end()].isupper():
                word = "Pan-Fried "  # as the rest of the title is written
            read = f"{title[:how.start()]}{word}{title[how.end():]}"
            title = read[:1].upper() + read[1:] if title[0].isupper() else read
    return title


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
