"""Turns of phrase a Czech cookbook would not print, put right in the steps.

Three AIs who had not seen our code read 364 recorded Czech recipes as proofreaders, and the
rules come from what two of them found (2026-12-31, evals/recordings/proofread.tsv).
Two in three had something, and most of it was the same dozen things again:

- "Uvařte rýži po dobu 18 minut": a verb of the finished act beside how long it takes.
  Czech wants the lasting one there, "vařte rýži 18 minut".
- "Oloupeme brambory" in a recipe that says "nakrájejte" everywhere else.
- "Orestujte cibule", "přidejte červená paprika": the name as the list has it.
- "Utřený 2 stroužky česneku", "nakrájenou 300 g mrkve": the amount in the wrong place.
- "Dokud brambory změknou" for "nezměknou", "vmíchejte sýr, dokud se nerozpustí".
- "V 320 ml", "s šunkou" for "ve 320 ml", "se šunkou".
- "V osolené vodě s 1 lžičkou soli": salted twice.
- "Osolte pomocí 1 lžičky soli".

Every verb and noun is listed: what is not here stays as the model wrote it.
"""

import re
from typing import Final

from app.services.amount_case import FEMININE, plural_genitives

#: An imperative, or anything else that ends like one: a new thing to do begins.
_NO_VERB: Final = r"(?:(?!\b\w+te\b)[^.;:])*?"

# ── "oloupeme" ──────────────────────────────────────────────────────────────
#: "Oloupeme", "vaříte" and what the reader is told instead. Seen in 3,490 recorded recipes.
_TOLD: Final = {
    **{f"{stem}{ending}": told for stem, told in {
        "oloupe": "oloupejte", "rozehřeje": "rozehřejte", "přivede": "přiveďte", "zalije": "zalijte", "posype": "posypte",
        "omyje": "omyjte", "vyjme": "vyjměte", "opeče": "opečte", "peče": "pečte", "pokape": "pokapejte", "prohřeje": "prohřejte",
        "vsype": "vsypte", "stáhne": "stáhněte", "přisype": "přisypte", "slije": "slijte", "přesune": "přesuňte",
        "podlije": "podlijte", "použije": "použijte", "nasype": "nasypte", "přilije": "přilijte", "opláchne": "opláchněte",
        "nařízne": "nařízněte", "rozklepne": "rozklepněte",
        "restuje": "restujte", "orestuje": "orestujte", "prolisuje": "prolisujte", "rozmixuje": "rozmixujte",
        "mixuje": "mixujte", "vytvaruje": "vytvarujte", "servíruje": "servírujte",
        "nakrájí": "nakrájejte", "dusí": "duste", "vaří": "vařte", "scedí": "sceďte", "uvaří": "uvařte",
        "dochutí": "dochuťte", "ochutí": "ochuťte", "vloží": "vložte", "zchladí": "zchlaďte", "očistí": "očistěte",
        "rozválí": "rozválejte", "položí": "položte", "osolí": "osolte", "rozloží": "rozložte", "rozdělí": "rozdělte",
        "rozpůlí": "rozpulte", "sníží": "snižte", "vrátí": "vraťte", "odstaví": "odstavte", "osuší": "osušte",
        "zabalí": "zabalte", "vykrojí": "vykrojte", "připraví": "připravte", "rozpustí": "rozpusťte", "smaží": "smažte",
        "osmaží": "osmažte", "navrství": "navrstvěte", "vytvoří": "vytvořte", "spaří": "spařte",
        "přidá": "přidejte", "podává": "podávejte", "nechá": "nechte", "vmíchá": "vmíchejte", "nastrouhá": "nastrouhejte",
        "rozmačká": "rozmačkejte", "opéká": "opékejte", "promíchá": "promíchejte", "rozšťouchá": "rozšťouchejte",
        "smíchá": "smíchejte", "prohřívá": "prohřívejte", "zamíchá": "zamíchejte", "rozmíchá": "rozmíchejte",
        "přendá": "přendejte", "nasekává": "nasekávejte", "naseká": "nasekejte",
        "vymačká": "vymačkejte", "tvoří": "tvořte", "táhne": "táhněte", "přelévá": "přelévejte", "sbírá": "sbírejte", "zbaví": "zbavte", "zapráší": "zaprašte",
        "míchá": "míchejte", "dá": "dejte",
    }.items() for ending in ("me", "te")},
    "opepříme": "opepřete", "potřeme": "potřete", "utřeme": "utřete", "rozprostřeme": "rozprostřete", "nevaříme": "nevařte",
}
#: After these the reader is not told anything: "pokud používáte", "než přidáme", "abyste dostali".
_NOT_TOLD: Final = re.compile(
    r"\b(?:pokud|když|až|než|aby\w*|který\w*|kter[áéouýí]\w*|co|dokud|jakmile|jak|jestli\w*|kdy\w*|kam|kde|zda|protože|že|či|neboť|přičemž)\b", re.I
)
#: The model slips into Slovak, which says "nakrájame" as we say "nakrájíme".
_SLOVAK: Final = re.compile(r"[ľĺŕôä]|\b\w+(?:ame|ieme|[aeiú]ť)\b")
_TOLD_WORD: Final = re.compile(rf"\b(?:{'|'.join(_TOLD)})\b", re.I)


def _like(word: str, first: str) -> str:
    return word[0].upper() + word[1:] if first[0].isupper() else word


#: "Vaříte 10 minut a poté scedíte" tells, "z 1 kg brambor připravíte 4 porce" does not.
_STARTS: Final = re.compile(r"(?:^|\b(?:a|poté|pak|potom|nakonec)(?: (?:ji|je|jej|ho|si))?)\s*$", re.I)
#: The step goes on as "we" where nothing is told: "připravíme tak, že housky nakrájíme". Then all of it stays.
_WE: Final = re.compile(r"\b(?:\w{2,}(?:íme|áme|eme)|jsme|\w*bychom)\b", re.I)


def _tell(match: re.Match[str]) -> str:
    clause = re.split(r"[.;:!?,]", match.string[: match.start()])[-1]
    if _NOT_TOLD.search(clause) or (match[0].lower().endswith("te") and not _STARTS.search(clause)):
        return match[0]
    return _like(_TOLD[match[0].lower()], match[0])


def _told(step: str) -> str:
    now = _TOLD_WORD.sub(_tell, step)
    return step if _WE.search(now) else now


# ── "uvařte po dobu 18 minut" ───────────────────────────────────────────────
#: The finished act and the lasting one. "Povařte" and "poduste" go with a time as they are.
_LASTING: Final = {
    "uvařte": "vařte", "orestujte": "restujte", "zarestujte": "restujte", "opečte": "opékejte", "osmahněte": "smažte",
    "osmažte": "smažte", "usmažte": "smažte", "upečte": "pečte", "zapečte": "zapékejte", "prohřejte": "prohřívejte",
    "ohřejte": "ohřívejte", "zahřejte": "zahřívejte", "opražte": "pražte", "uduste": "duste", "udusťe": "duste",
}
_HOW_LONG: Final = (
    r"(?P<which>(?:(?:asi|cca|zhruba|přibližně|alespoň|minimálně|dalších|další|ještě|celkem|celých) ){0,2})"
    r"(?P<time>\d+(?:[.,]\d+)?(?: ?(?:[-–]|až) ?\d+)? ?(?:min|hod|h\b|sek|vteř)\w*)"
)
_FINISHED: Final = re.compile(
    rf"\b(?P<verb>{'|'.join(_LASTING)})\b(?P<what>{_NO_VERB})(?P<how>\b(?:po dobu|za) |(?<=[ (])){_HOW_LONG}(?P<after>.?)", re.I
)
#: "Vařte po dobu 10 minut" is right, and longer than it need be.
_FOR: Final = re.compile(rf"\bpo dobu (?={_HOW_LONG})", re.I)


_WHEN: Final = re.compile(r"\b(?:po|každ\w+|během|do|na|od|před|v|ve|o) $", re.I)

#: "Uvařte nebo ohřejte 10 minut": the time is for both, and the first would stay as it is.
_EITHER: Final = re.compile(r"\w+te (?:nebo|či) $", re.I)


def _last(match: re.Match[str]) -> str:
    how = match["how"].strip().lower()
    # "Opečte steak, za 5 minut ho otočte": what comes after five minutes is something else.
    if how == "za" and (match["after"] not in ("", ".", ",", ";", ")") and not match.string[match.end("time"):].startswith(" a ") or match["what"].rstrip().endswith((",", " a"))):
        return match[0]
    # "Po 5 minutách", "každé 2 minuty", "na 5 minut" say when, not how long.
    if not how and _WHEN.search(match["what"]) or _EITHER.search(match.string[: match.start()]):
        return match[0]
    time = match.start("which") if match["which"] else match.start("time")
    return f"{_like(_LASTING[match['verb'].lower()], match['verb'])}{match['what']}{match[0][time - match.start():]}"


# ── the name as the list has it ─────────────────────────────────────────────
_OBJECTS: Final = {
    **{noun: f"{noun[:-1]}u" for noun in FEMININE if noun.endswith("a")},
    "cibule": "cibuli", "rýže": "rýži", "krupice": "krupici", "skořice": "skořici", "hořčice": "hořčici", "krkovice": "krkovici",
}
_AS_LISTED: Final = re.compile(
    rf"(?P<verb>\b\w+te (?:(?:na něm|v něm|na ní|do něj|do ní|společně|také|poté|pak) )?)(?P<adjectives>(?:\w+á ){{0,3}})(?P<noun>{'|'.join(_OBJECTS)})\b(?! \w+á\b)",
    re.I,
)


def _as_object(match: re.Match[str]) -> str:
    adjectives = "".join(f"{word[:-1]}ou " for word in match["adjectives"].split())
    return f"{match['verb']}{adjectives}{_OBJECTS[match['noun'].lower()]}"


# ── the amount in the wrong place ───────────────────────────────────────────
#: What is done to a food before it goes in. Not "posypané 30 g ořechů": those are strewn on something else.
_DONE: Final = (
    r"(?:na|po|roz|vy)?(?:kráj|sek|strouh|drob|půl)(?:en|án|an)|rozkrojen|pokrájen|oloup[aá]n|(?:o|vy)čištěn|očistěn|omyt|umyt|osušen|propláchnut|opláchnut"
    r"|(?:u|před)?vařen|(?:o|u|před)?pečen|(?:o|u)?smažen|(?:o|za)?restován|orestovan|(?:po|u)?dušen|sce?zen|okapan|okapán|slit|namočen"
    r"|utřen|třen|prolisován|prolisovan|lisovan|propasírovan|(?:roze)?třen|rozmačkan|rozšťouchan|(?:roz|u)šlehan|rozpuštěn|rozmixovan|(?:na)?mlet|(?:roz)?drcen|vypeckovan|odměřen"
)
_CLOVES: Final = re.compile(rf"\b(?P<done>{_DONE})(?:ý|é|ou|ých) (?P<n>\d+) strouž(?:ek|ky|ků) česneku\b", re.I)
_BEFORE_AMOUNT: Final = re.compile(rf"\b(?P<done>{_DONE})(?P<end>ou|ý|é) (?P<amount>\d+(?:[.,]\d+)? (?:g|kg|ml)) (?P<food>(?:\w+(?:é|ého|ých|í|ího|ích) ){{0,2}})(?P<noun>\w+)\b", re.I)


def _cloves(match: re.Match[str]) -> str:
    n = int(match["n"])
    ending, noun = ("ý", "stroužek") if n == 1 else ("é", "stroužky") if n < 5 else ("ých", "stroužků")
    return f"{n} {match['done'].lower()}{ending} {noun} česneku"


#: What the food may stand after: a verb, a comma, "a", a preposition.
_OPENS: Final = re.compile(r"(?:[.,;:(]|te|^(?:a|i|do|k|ke|s|se|z|ze|v|ve|na|něm|ní|něj|ho|je|ji|pak|poté|také|ještě|spolu|společně|zbylou|zbylé))$", re.I)
_FEMININE_GENITIVES: Final = frozenset(FEMININE.values())
_PLURAL_GENITIVES: Final = plural_genitives()


def _amount_first(match: re.Match[str]) -> str:
    noun = match["noun"].lower()
    before = match.string[: match.start()].rsplit(None, 1)
    # "Nadrobno nakrájenou 100 g cibule": the adverb would be left behind.
    if before and not _OPENS.search(before[-1]):
        return match[0]
    if noun in _FEMININE_GENITIVES or match["end"].lower() == "ou" and re.search(r"[yeě]$", noun):
        ending = "é"
    elif match["end"].lower() == "ý" and re.search(r"[uae]$", noun):
        ending = "ého"
    elif noun in _PLURAL_GENITIVES:
        ending = "ých"
    else:
        return match[0]
    return f"{match['amount']} {match['done'].lower()}{ending} {match['food']}{match['noun']}"


# ── "dokud" ─────────────────────────────────────────────────────────────────
_UNTIL: Final = re.compile(
    r"\b(?P<until>dokud (?:(?!ne)\w+ ){0,6}?)(?P<verb>(?:z?měkn|zhoustn|ztuhn|zezlátn|zhnědn|zatáhn|vsákn|začn|vychladn|zavadn)(?:e|ou)"
    r"|(?:zesklovat|rozpust|roztav|odpař|spoj|vytvoř|zrůžov|uvař|zpěn)í|vstřeb(?:á|ají)|rozta(?:je|jí)|upeč(?:e|ou)|zkaramelizuj(?:e|í))\b", re.I
)
#: Adding is done at once, stirring lasts until the cheese melts.
_STIR_UNTIL: Final = re.compile(r"(?P<added>\b(?:vmíchejte|přidejte|přimíchejte|smíchejte)\b(?:(?!\b\w+te\b)[^.;:])*?), (?=dokud (?:\w+ ){0,4}?(?:nerozpustí|neroztaví|nerozta|nespojí|nevstřeb))", re.I)

# ── v, s, z ─────────────────────────────────────────────────────────────────
#: Two, three, four, twelve to fourteen, twenty to forty-nine, a hundred to four hundred and ninety-nine.
_CLUSTER: Final = r"(?:[234]|1[234]|[234]\d|[1234]\d\d)(?![\d])"
_WITH_CLUSTER: Final = r"(?:[234]|7|17|7\d|1\d\d|7\d\d)(?!\d)"
_PREPOSITIONS: Final = (
    (re.compile(rf"\b([vV]) (?={_CLUSTER})"), r"\1e "), (re.compile(r"\b([vV])e (?=(?:[15-9]|1[015-9]|[5-9]\d|[5-9]\d\d|1000)(?!\d))"), r"\1 "),
    # Never "se" to "s": "těsto se 10 minut hněte".
    (re.compile(rf"\b([sS]) (?={_WITH_CLUSTER})"), r"\1e "),
    (re.compile(r"\b([sS]) (?=[sšzž])(?!sebou\b)"), r"\1e "), (re.compile(r"\b([zZ]) (?=[sšzž])"), r"\1e "), (re.compile(r"\b([vV]) (?=[vf])"), r"\1e "),
)

# ── the rest ────────────────────────────────────────────────────────────────
_SPOON_OF_SALT: Final = r"(?=se? (?:přídavkem )?(?:\d|půl|špetk)[^.,;]{0,25}\bsoli\b)"
_SALTED_IN: Final = re.compile(rf"\bve? (?P<hot>vroucí )?osolené (?P<hot2>vroucí )?vodě {_SPOON_OF_SALT}", re.I)
_SALTED_INTO: Final = re.compile(rf"\bdo (?P<hot>vroucí )?osolené (?P<hot2>vroucí )?vody {_SPOON_OF_SALT}", re.I)
# "Pomocí 1,5 lžíce másla" stays: without "pomocí" two amounts would stand side by side.
_SPOON: Final = r"(?:půl|\d+) (?:lžičk|lžiček|lžíc|lžic)\w*"
_BY_MEANS_OF: Final = re.compile(rf"\bpomocí (?P<spoon>{_SPOON})(?P<of>(?: \w+){{1,3}}?)(?: a (?P<other>{_SPOON}))?(?=[.,;]| na | do | a \w+te\b| a \d+,\d+ lži|$)", re.I)
#: The cut by itself: before a noun "zadní" is an adjective.
_BEEF: Final = re.compile(r"(\d k?g) hovězí (zadní|přední)(?= (?:na|a|do|v|s|se|ve)\b|[.,;]|$)")
_CLOVES_IT: Final = re.compile(r"(\b\d+ (?:\w+ )?stroužk\w+ česneku a (?:\w+ )?\w+te) ho\b", re.I)
_EGGS: Final = re.compile(r"\b(?:vejce|vajec|vajíč|vaječn)", re.I)
_FRIED_EGGS: Final = re.compile(rf"\b(?:(?:u|o)?pečte|opékejte|u?vařte)\b(?={_NO_VERB}\bvolsk)", re.I)
_SCRAMBLED: Final = re.compile(r"\b(za (?:občasného|stálého|neustálého) míchání) opékejte\b", re.I)

#: "Přidejte brambory, červená paprika, 1 lžičku soli": further down the list of things to add.
_LISTED_TOO: Final = re.compile(rf"(?P<verb>\b\w+te\b(?:(?!\b\w+te\b)[^.;:])*?, )(?P<adjectives>(?:\w+á )+)(?P<noun>{'|'.join(_OBJECTS)})\b(?=[,.]| a )", re.I)
#: "Namažte 2 lžícemi másla na chléb": the butter goes on, not the bread.
_SPREAD: Final = re.compile(r"\b(?P<verb>(?:na|roze)(?:mažte|třete)) (?P<n>\d+) (?P<noun>lžic|lžíc|lžičk)\w+ (?P<what>\w+) (?=(?:rovnoměrně )?na\b)", re.I)
#: "Namažte chléb pomocí 1,5 lžíce másla": one spreads butter on bread. Whole spoons have their case by then.
#: Not "každý plátek": the amount is for all of them.
_BUTTER_ON: Final = re.compile(r"\b(?P<na>[Nn]a)mažte (?!každ)(?P<on>[^.;,]{2,60}?)(?P<evenly> rovnoměrně)? pomocí (?=\d+(?:,\d+ lžíc|,\d+ lžičk| g )\w*)")
_ON_IT: Final = {"jej": "něj", "ho": "něj", "je": "ně", "ji": "ni"}
#: The turns that take one pattern each.
_TURNS: Final = (
    # Nobody salts with pepper.
    (re.compile(r"\b(osolte (?:(?!opepř|okořeň|ochuť|přihoď|přidej|posyp|pokap|vmíchej|potř|pomocí)[^.;,]){0,60}?(?:lžičkou|špetkou|lžící) soli a) "
                r"(?=(?:půl |\d+ |zbýv\w+ ){0,2}(?:lžičkou|špetkou|lžící) (?:mletého |čerstvě |černého ){0,3}pepře)", re.I), r"\1 opepřete "),
    (re.compile(r"\b([Vv]) předehřáté troubě na (?=\d{2,3} ?(?:°|stup))"), r"\1 troubě předehřáté na "),
    # Butter melts, oil gets hot.
    (re.compile(r"\b([Rr])ozpuštěn(?=(?:ém|ých|ého) (?:(?!másl|sádl|tuk|čokol)[^\s.;,]+ ){0,4}?olej)"), r"\1ozehřát"),
    (re.compile(r"(\bjáh(?:el|ly)\b[^.;]{0,60}\babyste) zbavili"), r"\1 je zbavili"),
    (re.compile(r"\b([Oo])dvažte (?=\d+(?:,\d+)? m?l\b)"), r"\1dměřte "),
    # "1 plechovku (400 g) rajčat v plechovce".
    (re.compile(r"(\bplechovk\w*(?: \(\d+ g\))?(?: [^\W\d]+){1,3}?) v (?:plechovce|konzervě)\b", re.I), r"\1"),
    (re.compile(r"\bdo (?=(?:zlatova|růžova|měkka|křupava|hněda)\b)"), "do"),
)
#: The model breaks into a capital in the middle of a sentence.
_CAPITAL: Final = re.compile(r"(?<=[^\W\d_A-ZÁ-Ž] )[A-ZČŘŠŽ](?=\w+te\b)")
#: "Pečené kuřecí prsa": breasts and legs are neuter.
_BIRD_PARTS: Final = re.compile(r"\b(\w+)é (?=(?:kuřecí|krůtí|kachní|husí) (?:prsa|stehna|křídla|játra)\b)", re.I)
_SAYINGS: Final = (
    (re.compile(r"\bpod lidem\b"), "pod pokličkou"), (re.compile(r"(?<=ou )quinoy\b"), "quinou"), (re.compile(r"\bobčasného otočení\b"), "občasného otáčení"),
    (re.compile(r"\b([Mm])íchaná vaječná snídaně\b"), r"\1íchaná vejce"), (re.compile(r"\bvolským oknem\b"), "volským okem"),
)


def _with_a_spoon(spoon: str) -> str:
    n, noun = spoon.split(" ", 1)
    small = noun.startswith("lžič")
    if n in ("1", "půl"):
        return f"{n} {'lžičkou' if small else 'lžící'}"
    return f"{n} {'lžičkami' if small else 'lžícemi'}"


def _by_means_of(match: re.Match[str]) -> str:
    other = f" a {_with_a_spoon(match['other'])}" if match["other"] else ""
    return f"{_with_a_spoon(match['spoon'])}{match['of']}{other}"


def verbs(step: str) -> str:
    """How the reader is told what to do, and for how long. Before anything reads the times."""
    if _SLOVAK.search(step):
        return step
    step = _FOR.sub("", _FINISHED.sub(_last, _told(step)))
    if _EGGS.search(step):
        step = _FRIED_EGGS.sub(lambda m: _like("smažte", m[0]), _SCRAMBLED.sub(r"\1 smažte", step))
    return _STIR_UNTIL.sub(r"\g<added> a míchejte, ", _UNTIL.sub(r"\g<until>ne\g<verb>", step))


def phrases(step: str) -> str:
    """The rest, after the amounts have their case and their spoons."""
    step = _BEEF.sub(r"\1 hovězího \2ho", _LISTED_TOO.sub(_as_object, _AS_LISTED.sub(_as_object, step)))
    step = _BEFORE_AMOUNT.sub(_amount_first, _CLOVES.sub(_cloves, step))
    step = _SALTED_INTO.sub(lambda m: f"do {m['hot'] or m['hot2'] or ''}vody ", _SALTED_IN.sub(lambda m: f"ve {m['hot'] or m['hot2'] or ''}vodě ", step))
    step = _CLOVES_IT.sub(r"\1 je", _BY_MEANS_OF.sub(_by_means_of, step))
    step = _BUTTER_ON.sub(_butter_on, _SPREAD.sub(_spread, step))
    for wrong, right in _TURNS:
        step = wrong.sub(right, step)
    return sayings(_CAPITAL.sub(lambda m: m[0].lower(), step))


def _butter_on(match: re.Match[str]) -> str:
    return f"{match['na']} {_ON_IT.get(match['on'], match['on'])}{match['evenly'] or ''} namažte "


def _spread(match: re.Match[str]) -> str:
    n, small = int(match["n"]), match["noun"] == "lžičk"
    spoon = ("lžičku" if n == 1 else "lžičky" if n < 5 else "lžiček") if small else ("lžíci" if n == 1 else "lžíce" if n < 5 else "lžic")
    return f"{match['verb']} {n} {spoon} {match['what']} "


def sayings(text: str) -> str:
    """What a step and the name of a dish have in common: "s šunkou", "pečené kuřecí prsa"."""
    text = _BIRD_PARTS.sub(r"\1á ", text)
    for wrong, right in _SAYINGS:
        text = wrong.sub(right, text)
    for wrong, right in _PREPOSITIONS:
        text = wrong.sub(right, text)
    return text
