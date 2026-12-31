"""Whether a dish offered instead of another one IS another one: by what it is
made of, not by its name.

"Something else, we had this on Monday" got the same minced meat, passata and
couscous twice more, each time under a new name: the model cooks what it sees in
the fridge, whatever it is told (the owner's lunch, 2026-12-31). So these foods
are taken out of its sight, and what comes back is compared with what was
turned down and with what they ate lately.
"""

import re
import unicodedata
from collections.abc import Callable, Sequence
from typing import Final

from app.core.food_key import food_key
from app.core.food_words import said_at, same_food
from app.models.plan_models import TriedDish


def _plain(text: str) -> str:
    """As people type it on a phone: "predevcirem", a curly apostrophe."""
    letters = unicodedata.normalize("NFKD", text.casefold().replace("’", "'"))
    return "".join(c for c in letters if not unicodedata.combining(c))


_THIS: Final = r"(?:to|tohle\w*|toto|tento|tenhle|tuhle|tyhle|toho|tohoto|ho|ji|stejn\w+|totez)"
_WHEN: Final = (
    r"(?:vcera\w*|predevcir\w*|predvcer\w*|nedavno|minul\w*|posledn\w*|uz|pondel\w*|uter\w*|stredu|ctvrtek|stvrtok|patek|"
    r"piatok|sobotu|nedel\w*|dn[yu]|dnem|dnama|dnami|dnech|tyden|tydn\w*|tyzd\w*|rano|obed\w*|vecer\w*)"
)
_DAY: Final = (
    r"(?:yesterday|last (?:night|week)|the other day|(?:mon|tues|wednes|thurs|fri|satur|sun)day|days? ago|recently|already|"
    r"twice|this week|for (?:lunch|dinner))"
)
#: They want a dish other than the one shown. Read in Czech, Slovak and English,
#: without accents. What it misses is asked for in their words alone.
_ANOTHER: Final = re.compile("|".join((
    r"\b(?:neco|nieco|cokoli\w*|cokolvek|uplne|radsi) (?:\w+ )?(?:jin|in)(?:eho|e|yho|y)\b",
    r"\b(?:jin|in|dals)\w{1,3} (?:jid[le]\w*|jed[el]\w*|recept\w*|obed\w*|vecer\w*|navrh\w*|napad\w*|variant\w*|moznost\w*)",
    # "To jsme měli včera", not "měl bych chuť na rizoto".
    rf"\b(?:mel|mali|jedl|varil|uvaril|delal|robil|snedl|zjedl)[aioy]?\b(?! (?:bych|bychom|bysme|by)\b)(?![^.,!?]*\bchut)"
    rf"[^.!?]*\b(?:{_THIS}|{_WHEN})\b",
    rf"\b(?:{_THIS}|{_WHEN})\b[^.!?]*\b(?:mel|mali|jedl|varil|uvaril|delal|robil|snedl|zjedl)[aioy]?\b(?! (?:bych|bychom|bysme|by)\b)(?![^.,!?]*\bchut)",
    r"\b(?:varim\w?|jim\w?|mivam\w?|mam\w?)\b[^.!?]*\b(?:porad|furt|stale)\b",
    rf"\b(?:dal\w? (?:jsem|jsme|si|sme|som)|(?:jsem|jsme|si) (?:si )?dal\w?)\b[^.!?]*\b{_WHEN}\b",
    # A plain no in words.
    r"^\W*(?:ne|ne ne|nn|nechci|nechcem|nechceme|nope|no|nah|skip|next|dalsi|fuj|ugh|yuck|meh|ble+)\b\W*(?:$|tohle|toto|to\b|this|not\b|dalsi|dej|daj|next|dik|diky|dekuji|thanks|thank)",
    r"\b(?:nemam|nemame|neni|nemal\w?) (?:na (?:to|tohle|toto) )?(?:(?:moc|vubec|dneska?|dnes) )*chut\b(?! na (?!to\b|tohle\b|toto\b))|\bchut (?:na (?:to|tohle) )?nemam",
    r"\b(?:to|tohle|toto) (?:se|sa)? ?(?:mi|nam) (?:\w+ )?nechce\b|\bnechce (?:se|sa) (?:mi|nam) (?:to|tohle|toto)\b|\bfakt ne\b|\bpregeneruj|\bpln[ye] zuby",
    r"\b(?:dej|daj)\w* (?:mi |nam )?(?:jin|in)(?:y|e|eho|yho|ou|u|ej)(?: z\b|\W*$)|\bboring\b|\bregenerate\b|\bsurprise me\b",
    r"\bnelaka|\bneber[eu]\b|\bnezaujal|\bomrzel|\bdne?s(?:ka)? (?:radsi )?ne\b|\bpro dnesek ne\b|\bnot (?:really )?(?:feeling|in the mood|today|tonight)\b",
    r"(?:^|[.,!?] ?)(?:uz |a )?(?:zase|zas|znovu|znova|porad|furt|opet) (?!dej|daj|pridej|udelej|uvar|tam |s |z |bych|by |jednou|raz )\w+|\bagain ?(?:[?!]|$)",
    r"\b(?:bylo|byla|byly) (?:to |tu |tohle )?(?:uz )?(?:vcera|predevcirem|nedavno|minule)",
    r"\b(?:zase|zas|znovu|znova|opet|opat|porad|furt|stale)\b[^.!?]{0,20}\b(?:to(?:hle|to)?|totez|same|samy|stejn\w*)\b",
    r"\b(?:jedno a )?(?:to(?:hle)? |ta |ten )?(?:to sam[ey]|to iste|totez|to stejn[ey]|stejne jidlo)\b",
    r"\b(?:tohle|toto|tohleto) (?:\w+ ){0,2}ne(?:chc|bud)\w*\b(?! tak\b| moc\b| s\b| bez\b)|^(?:tohle|toto|to) ne\b",
    r"\bprejed|\bleze (?:mi |nam |uz )*(?:to |uz )*krkem|\bdokola\b|\bohran|\bnudi|\bnuda\b|\bzmenu\b|\bzmena\b",
    r"\b(?:zkus|vymysli|navrhni|nabidni|vyber)\w*\b[^.!?]{0,15}\b(?:neco|nieco|jin\w+|dals\w+)\b(?! s\b| z\b)",
    r"\b(?:some|any)thing (?:\w+ ){0,2}(?:else|different|new|other)\b|\banything but\b",
    r"\b(?:another|different|new|other) (?:dish|meal|recipe|idea|option|suggestion|one|dinner|lunch)\b",
    rf"\b(?:had|ate|eaten|cooked|made|having|have) (?:\w+ ){{0,3}}(?:this|that|it|these|the same|{_DAY})\b",
    rf"\b(?:this|that|same)\b[^.!?]*\b{_DAY}",
    r"\bsame (?:\w+ ){0,2}(?:thing|dish|meal|again|one|stuff|food)\b|\b(?:not|no|this|that|it|really)\b[^.!?]{0,20}\bagain\b",
    r"\b(?:sick|tired|bored) (?:of|with)\b|\bfed up\b|\bbored\b|\brepeat|\benough of\b|\bnot this\b|\ba change\b|\bchange it up\b",
    r"\bdon'?t (?:want|fancy|feel like) (?:this|that|it)\b(?! (?:so|with|too|that)\b)",
)))
#: "Make it like yesterday, only without garlic" wants this very dish.
_AS_THEN: Final = re.compile(
    r"\b(?:udelej|uvar|sprav|priprav|dej|nech|make|cook|do|keep)\w*\b[^.!?]{0,20}\b(?:jako|jak|ako|stejne|like|as|the way|the same)\b"
    r"|\b(?:to sam[ey]|to iste|(?:to )?stejn[ey](?: jidlo)?|same(?: \w+)?),? (?:ale|jen|jenom|akorat|len|but|just|only|with)\b"
)
#: Food that has to go: which dish it goes into is all the same to them.
_USE_UP: Final = re.compile(
    r"\bspotreb|\bspotrebuj|\bdoji|\bdojest|\bdojedl|\botevren|\botvoren|\bzkaz|\bzkazi|\bpokaz|\bzbyl|\bzbyt|\bzbyv|\bvyuzi|"
    r"\bzpracov|\bspracov|\bzuzitk|\bprochazi|\bprojde|\bproslo|\bprosl[ae]|\bkonci|\bhnedn|\bvadn|\bprebyt|\bkazi\b|\bnevydrzi|\bmekn|\bmakn|\bklici|\bosych|\boschn|\bspecha|\bdo zitr|\bdo zajtr|\bnevyho|\bdlho stoji|\bdlouho (?:stoji|lezi)|\b(?:musi|musej|museji) pryc\b|"
    r"\buse (?:\w+ ){0,4}up\b|\busing up\b|\bused up\b|"
    r"\bleft ?overs?\b|\bleft over\b|\b(?:already |is |are |been )open(?:ed)?\b|\btoo (?:many|much)\b.{0,30}$|\bopened\b|\bexpir|\bspoil|\bgo(?:ing|es)? (?:bad|off)\b|"
    r"\bneeds? (?:using|to go|eating|to be (?:used|eaten))\b"
)
#: Said before a food, it is what they do not want: "zase kuskus", "bez rýže", "not rice again".
_NO: Final = re.compile(
    r"\b(?:ne|nechc\w*|nechcem|bez|zadn\w*|zase|zas|znovu|znova|porad|furt|uz|misto|namisto|no|not|without|instead of|sick of|"
    r"tired of|had|more|enough of|anything but|mel\w?|jedl\w?|meli|mali)\b"
)
#: Goes into every other dish, so it does not make two of them the same.
_IN_EVERY_DISH: Final = re.compile(r"\b(?:cibul|onion|salotk|shallot|porek|porku|leek)")
_CLAUSE: Final = re.compile(r"[.,;:!?()]|\s-\s|\b(?:ale|tak|takze|but|so|radsi|rather)\b")


def wants_another(said: str | None) -> bool:
    """No words is a plain no."""
    text = _plain(said or "")
    return not text.strip() or (_ANOTHER.search(text) is not None and not _AS_THEN.search(text))


def wants_it_used_up(said: str | None) -> bool:
    return _USE_UP.search(_plain(said or "")) is not None


def _asked_for(food: str, said: str) -> bool:
    """Whether they named the food as one they want."""
    name = _plain(food)
    for clause in _CLAUSE.split(_plain(said)):
        at = said_at(name, clause, listed=True)
        if at is not None and not _NO.search(" ".join(re.findall(r"\w+", clause)[:at])):
            return True
    return False


def _made_of(dish: TriedDish) -> list[str]:
    return [food for food in dish.foods if not _IN_EVERY_DISH.search(_plain(food))]


def same_dish(one: TriedDish, other: TriedDish) -> bool:
    """Two thirds of what the two are made of is in both."""
    mine, theirs = _made_of(one), _made_of(other)
    if not mine or not theirs:
        return _plain(one.name) == _plain(other.name)
    left = [*theirs]
    for food in mine:
        if (hit := next((o for o in left if food_key(o) == food_key(food) or same_food(o, food)), None)) is not None:
            left.remove(hit)
    both = len(theirs) - len(left)
    return 3 * both >= 2 * (len(mine) + len(left))


def to_leave_out(dishes: Sequence[TriedDish], said: str, stays: Callable[[str], bool]) -> list[str]:
    """What another dish than ``dishes`` is made without: their foods, except
    those somebody asked for. What a dish is built on also stays when it has to
    be used up (``stays``), until three dishes of it were turned down."""
    out: dict[str, None] = {}
    for dish in dishes:
        for n, food in enumerate(_made_of(dish)):
            base = n == 0 and stays(food) and sum(bool(d.foods) and same_food(d.foods[0], food) for d in dishes) < 3
            if not base and not _asked_for(food, said):
                out[food] = None
    return list(out)
