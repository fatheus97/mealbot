"""The genitive a food needs after its amount in a Czech step.

The model now and then copies the name from the ingredient list: "300 g vepřová
kýta", "2 g sůl", "30 g olivový olej" (in 37 of 904 fresh Czech recipes, 2026-12-28).
After a weight or a spoon the genitive is right whatever the sentence asks for
("v 50 g mouky", "se 2 lžícemi mouky"), so nothing around it has to be read.

Only listed nouns. Endings alone don't tell the gender ("sůl", "olej"), and
"papriky" or "jablka" after a weight is right already. Add one when a real plan shows it.
"""

import re
import unicodedata
from typing import Final

_MASCULINE: Final = {
    "olej": "oleje", "ocet": "octa", "pepř": "pepře", "kmín": "kmínu", "zázvor": "zázvoru", "kopr": "kopru",
    "cukr": "cukru", "med": "medu", "škrob": "škrobu", "prášek": "prášku", "protlak": "protlaku", "kečup": "kečupu",
    "vývar": "vývaru", "sýr": "sýra", "eidam": "eidamu", "parmazán": "parmazánu", "hermelín": "hermelínu",
    "tvaroh": "tvarohu", "jogurt": "jogurtu", "chléb": "chleba", "bulgur": "bulguru", "kuskus": "kuskusu",
    "česnek": "česneku", "celer": "celeru", "pórek": "pórku", "hrášek": "hrášku", "hrách": "hrachu",
    "špenát": "špenátu", "květák": "květáku", "losos": "lososa", "tuňák": "tuňáka", "salám": "salámu",
    "pstruh": "pstruha", "filet": "filetu", "citron": "citronu", "banán": "banánu", "sirup": "sirupu",
    "tymián": "tymiánu", "rozmarýn": "rozmarýnu", "oříšek": "oříšku", "křen": "křenu", "chřest": "chřestu",
    "salát": "salátu", "pór": "póru", "knedlík": "knedlíku", "rohlík": "rohlíku", "nápoj": "nápoje",
}
FEMININE: Final = {
    "sůl": "soli", "mouka": "mouky", "strouhanka": "strouhanky", "voda": "vody", "smetana": "smetany",
    "omáčka": "omáčky", "šťáva": "šťávy", "kurkuma": "kurkumy", "majoránka": "majoránky", "petržel": "petržele",
    "petrželka": "petrželky", "pažitka": "pažitky", "mrkev": "mrkve", "cuketa": "cukety", "paprika": "papriky",
    "okurka": "okurky", "zelenina": "zeleniny", "čočka": "čočky", "cizrna": "cizrny", "quinoa": "quinoy",
    "pohanka": "pohanky", "kýta": "kýty", "panenka": "panenky", "šunka": "šunky", "slanina": "slaniny",
    "klobása": "klobásy", "treska": "tresky", "feta": "fety", "mozzarella": "mozzarelly",
    "gouda": "goudy", "majonéza": "majonézy", "polenta": "polenty", "krupička": "krupičky", "cibulka": "cibulky",
    "kapusta": "kapusty", "kedlubna": "kedlubny", "limetka": "limetky", "máta": "máty", "nať": "natě", "plec": "plece",
    "koteleta": "kotelety", "zavařenina": "zavařeniny",
    # The same word in both cases, listed for the adjective before it.
    **{same: same for same in (
        "cibule", "rýže", "krupice", "skořice", "hořčice", "brokolice", "kukuřice", "dýně", "krkovice",
    )},
}
_NEUTER: Final = {
    "máslo": "másla", "mléko": "mléka", "sádlo": "sádla", "maso": "masa", "kakao": "kakaa", "oregano": "oregana",
    "pesto": "pesta", "víno": "vína", "jablko": "jablka", "rajče": "rajčete", "avokádo": "avokáda", "mango": "manga",
    "stehno": "stehna", "prso": "prsa", "pečivo": "pečiva",
    **{same: same for same in ("zelí", "koření", "tofu", "droždí", "filé")},
}
_PLURAL: Final = {
    "prsa": "prsou", "stehna": "stehen", "brambory": "brambor", "rajčata": "rajčat", "těstoviny": "těstovin",
    "špagety": "špaget", "vločky": "vloček", "nudle": "nudlí", "fazole": "fazolí", "žampiony": "žampionů",
    "párky": "párků", "batáty": "batátů", "ořechy": "ořechů", "arašídy": "arašídů", "krevety": "krevet",
    "povidla": "povidel", "játra": "jater", "kroupy": "krup", "houby": "hub", "kosti": "kostí",
}
# Noun, its genitive, and what the endings of its adjectives turn into.
_NOUNS: Final = {
    noun: (genitive, endings)
    for nouns, endings in (
        (_MASCULINE, {"ý": "ého", "í": "ího"}), (FEMININE, {"á": "é"}),
        (_NEUTER, {"é": "ého", "í": "ího"}), (_PLURAL, {"á": "ých", "é": "ých", "í": "ích"}),
    )
    for noun, genitive in nouns.items()
}
_AFTER_AMOUNT: Final = re.compile(
    r"(?P<amount>\b\d+(?:[.,]\d+)? ?(?:g|kg|ml|dl|l)|\b(?:lž[ií][cč]|špet)\w*) "
    rf"(?P<adjectives>(?:(?:extra|\w+[ěýáéí]) ){{0,3}})(?P<noun>{'|'.join(_NOUNS)})\b"
    r"(?!-| \w+[ýáé]\b)"  # "100 g sýr nastrouhaný": half of it put right reads no better
)


def plural_genitives() -> frozenset[str]:
    return frozenset(_PLURAL.values())


def _declined(match: re.Match[str]) -> str:
    noun, endings = _NOUNS[match["noun"]]
    adjectives = [word[:-1] + endings.get(word[-1], word[-1]) for word in match["adjectives"].split()]
    return " ".join([match["amount"], *adjectives, noun])


def decline_amounts(step: str) -> str:
    return _AFTER_AMOUNT.sub(_declined, step)


#: Alone they name no one food: a cut, a dish, water, what every dish has.
_NO_FOOD: Final = frozenset({
    "voda", "maso", "sůl", "pepř", "koření", "prášek", "nápoj", "šťáva", "omáčka", "filet", "filé", "nať", "plec", "kýta", "panenka",
    "koteleta", "stehno", "stehna", "prso", "prsa", "salát", "zelenina", "pečivo", "oříšek", "ořechy", "mléko", "sýr",
    "těstoviny", "špagety", "nudle", "arašídy", "rajče", "rajčata", "žampiony", "houby", "kosti",
})


def genitives() -> list[tuple[str, str, str]]:
    """Every food listed here as "cibule", and what it is after "bez" and after "nechci",
    without accents: "cibule", "cibuli"."""
    out = []
    for noun, (genitive, _) in _NOUNS.items():
        if noun not in _NO_FOOD:
            accusative = noun[:-1] + {"a": "u", "e": "i"}[noun[-1]] if noun in FEMININE and noun[-1] in "ae" else noun
            gone, wanted = ("".join(c for c in unicodedata.normalize("NFKD", w) if not unicodedata.combining(c)) for w in (genitive, accusative))
            out.append((noun, gone, wanted))
    return out
