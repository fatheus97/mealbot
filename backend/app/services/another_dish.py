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
from os.path import commonprefix
from typing import Final

from app.core.food_key import food_key
from app.core.food_words import said_at
from app.models.plan_models import TriedDish, TurnedDown


def _plain(text: str) -> str:
    """As people type it on a phone: "predevcirem", a curly apostrophe."""
    letters = unicodedata.normalize("NFKD", text.casefold().replace("’", "'"))
    return "".join(c for c in letters if not unicodedata.combining(c))


#: "Something else", said outright. Not the side of it ("místo kuskusu něco jiného", "něco
#: jiného k tomu"), nor the same dish by another recipe ("jiný recept na palačinky").
_ELSE: Final = re.compile("|".join((
    r"\b(?:neco|nieco|cokoli\w*|cokolvek|co|uplne|radsi|radsej) (?:\w+ )?(?:(?:jin|in)(?:eho|e|yho|y|aciho|si)|jinak)\b",
    r"\b(?:jin|in|dals)\w{1,3} (?:jid[le]\w*|jed[el]\w*|recept\w*|obed\w*|vecer\w*|snidan\w*|navrh\w*|napad\w*|variant\w*|moznost\w*|poliv\w*|polevk\w*)(?! na (?!obed|veceri|snidani|dnes))",
    r"\b(?:dej|daj)\w* (?:mi |nam )?(?:(?:jin|in)(?:y|e|eho|yho|ou|u|ej)|dalsi|neco|nieco)(?: z\b|\W*$)|\bzmenu\b|\bprekvap",
    r"\b(?:some|any)thing (?:\w+ )?(?:else|different|new|other)\b",
    r"\b(?:another|different|new|other) (?:dish|meal|recipe|idea|option|suggestion|one|dinner|lunch|breakfast|soup)\b(?! for (?!lunch|dinner|today|tonight))",
    r"\bwhat else\b|\ba change\b(?! of)|\bsurprise me\b|\banything but\b",
    r"\b(?:don't|dont|do not|never) (?:want|make|cook|suggest|give|eat|need) (?:\w+ ){1,3}again\b",
)))
#: "Něco lehčího", "něco s kuřetem": another dish too, but one that keeps to what they said before.
_SOME: Final = re.compile("|".join((
    r"\b(?:neco|nieco) (?!podobn|stejn)(?:\w+(?:iho|eho|yho)|se?|zo?|ze|so) ",
    r"\b(?:neco|nieco) (?!podobn|stejn)\w+(?:iho|eho|yho)$",
    r"\b(?:some|any)thing (?!like\b|on\b|in\b|to\b|for\b|is\b|similar)\w+",
)))
#: In the same breath, it is about a part of the dish: "dej tam něco křupavého".
_IN_IT: Final = re.compile(
    r"\b(?:dej\w* tam|dal\w* bych tam|pridej\w*|pridaj\w*|vymen\w*|nahrad\w*|nemam\w*(?! (?:chut|nalad|na|rad))|hod\w* tam|k tomu|add|swap|replace|put|use|don't have|with it)\b"
)
_BESIDE_IT: Final = re.compile(r"\b(?:k|ke|ku) \w+|\b(?:misto|miesto|namisto|namiesto|instead of|with it|on the side|as (?:a|the) side)\b")
#: "Zase špagety, prosím", "make it like yesterday": they want it again.
_AGAIN: Final = re.compile(
    r"\b(?:udelej|uvar|sprav|priprav|nech|make|cook|do|keep)\w*\b[^.!?]{0,20}\b(?:jako|jak|ako|co|stejne|as|the way|the same|again)\b"
    r"|\b(?:make|cook|do) (?:it|this|that) like\b|\b(?:chci|chceme|want|love|like|loved|have|chut na)\b[^.!?]*\b(?:znovu|znova|zase|again)\b(?! (?:to|tohle|this)\b)"
    r"|\b(?:zase|zas|znovu|znova|opet)\b[^.,!?]*\b(?:prosim|chci|bych|by)\b"
)
_NOT_AGAIN: Final = re.compile(r"\b(?:don't|dont|do not|not|never|nechc\w*|ne|nie)\b")
#: What somebody says who only does not want the dish: no word here asks for anything. A reply
#: of just these is a plain no. Anything else in it is a wish, for the model to read.
_COMPLAINT: Final = frozenset(["a", "aj", "ale", "ako", "alebo", "ani", "asi", "az", "bude", "budu", "budeme", "by", "byl", "byla", "bylo", "byly", "bola", "bolo", "ci", "cely", "co", "dal", "dala", "dali", "dalsi", "dame", "davam", "dej", "daj", "deti", "dite", "dcera", "syn", "manzel", "manzelka", "manzelovi", "rodina", "dik", "diky", "dekuji", "dekuju", "dakujem", "dnes", "dneska", "mozna", "jindy", "omylem", "nechce", "wtf", "dokola", "dokolecka", "den", "dny", "dni", "dnem", "dnema", "dnech", "dlouho", "do", "fakt", "furt", "fuj", "hele", "ho", "hej", "hm", "hmm", "i", "jak", "jako", "je", "jeho", "jedl", "jedla", "jedli", "jedlo", "jeme", "jedol", "jen", "jenom", "jest", "ji", "jidlo", "jidla", "jim", "jime", "jist", "jo", "jsem", "jsme", "jsou", "kazdy", "kazdou", "kazde", "krkem", "leze", "lezie", "me", "mi", "mam", "mame", "mali", "mel", "mela", "meli", "mal", "mala", "minule", "minuly", "minulou", "mne", "moc", "mne", "my", "na", "nad", "nahodou", "nam", "nas", "nase", "nechat", "nechci", "nechce", "nechceme", "nechcem", "necheme", "nejak", "nejde", "nejedi", "nejedia", "nejem", "nejim", "nejime", "nemal", "nemam", "nemame", "nemusim", "nemusime", "nemuzu", "neni", "nerad", "nerada", "nechutna", "nechutnalo", "nechuti", "nechutia", "nebere", "nebavi", "nebavi", "neberu", "nelaka", "nelakaji", "nelibi", "nesedi", "nesnasim", "nesnasime", "nevypada", "nezaujalo", "nezaujala", "nic", "nikdo", "nie", "nieje", "nn", "ne", "no", "nope", "noo", "nuda", "nudi", "nudne", "obcas", "obed", "obedu", "od", "omrzelo", "omrzel", "opet", "opat", "pak", "plne", "plny", "zuby", "porad", "pondeli", "pondelok", "utery", "utorok", "streda", "stredu", "ctvrtek", "stvrtok", "patek", "piatok", "sobota", "sobotu", "nedele", "nedeli", "nedelu", "posledni", "poslednich", "posledne", "pred", "predevcirem", "predvcerem", "predevcerom", "prave", "preskoc", "pregeneruj", "pregenerovat", "prejedl", "prejedeny", "prejedene", "proste", "prosim", "prosimte", "radi", "rad", "rada", "recept", "rano", "s", "sa", "se", "si", "skoro", "skoda", "skutecne", "snad", "stale", "stejny", "stejna", "stejne", "stejneho", "rovnake", "rovnaky", "same", "samy", "sama", "jedno", "smutny", "som", "sme", "snidani", "snidane", "ta", "tady", "tak", "takhle", "takove", "takovy", "tahle", "ted", "ted", "ten", "tenhle", "tenhleto", "tento", "tento", "ti", "to", "toho", "tohohle", "tohle", "tohleto", "tomu", "toto", "totez", "tuhle", "tu", "ty", "tyden", "tydne", "tydnu", "tyzden", "tyzdni", "tydnem", "u", "uplne", "uplny", "urcite", "uz", "v", "vam", "varil", "varila", "varili", "varim", "varime", "uvaril", "uvarila", "uvarili", "delal", "delala", "delali", "robil", "robila", "robili", "vazne", "vcera", "vcerejsi", "vcerejsim", "vcerajsi", "vecer", "vecere", "veceri", "vecera", "veceru", "veru", "velmi", "vobec", "vubec", "vzdy", "vzdycky", "z", "za", "zadna", "zadne", "zase", "zas", "zasa", "zrovna", "ze", "zena", "znova", "znovu", "chut", "chute", "chuti", "naladu", "nalada", "trikrat", "dvakrat", "jednou", "krat", "treti", "treti", "druhy", "dve", "dva", "tri", "ctyri", "par", "a", "about", "again", "ago", "all", "already", "also", "am", "an", "and", "any", "appeal", "appeals", "appealing", "are", "ate", "at", "bad", "been", "before", "bit", "bland", "blah", "bored", "boring", "but", "can", "could", "couple", "day", "days", "did", "didnt", "dinner", "dinners", "do", "does", "doesn't", "doesnt", "don't", "dont", "eat", "eaten", "eating", "eats", "else", "enough", "every", "ever", "fancy", "fed", "feel", "feeling", "few", "for", "friday", "fun", "gross", "had", "hate", "hated", "hates", "have", "having", "he", "her", "him", "his", "i", "i'm", "im", "i've", "ive", "in", "is", "isn't", "isnt", "it", "it's", "its", "just", "keen", "keep", "keeps", "kid", "kids", "husband", "wife", "daughter", "son", "last", "lately", "lol", "mom", "mum", "mama", "babicky", "mamy", "praci", "skole", "skolce", "jidelne", "kantyne", "tejden", "minulej", "vikend", "sobotu", "blee", "ble", "ohrane", "nelaka", "zkus", "zkuste", "vymysli", "nabidni", "skus", "exactly", "basically", "name", "new", "thanks", "love", "like", "liked", "likes", "literally", "looks", "lunch", "made", "make", "many", "maybe", "me", "meal", "meh", "monday", "mood", "morning", "my", "nah", "never", "next", "night", "no", "nobody", "nope", "not", "ok", "of", "off", "often", "on", "once", "one", "ones", "other", "our", "ours", "pass", "please", "really", "recently", "same", "saturday", "she", "sick", "skip", "so", "some", "sorry", "still", "stuff", "suggest", "suggesting", "sunday", "thank", "thanks", "that", "that's", "thats", "the", "them", "these", "they", "thing", "this", "thrice", "thursday", "time", "times", "tired", "to", "today", "tonight", "too", "tuesday", "twice", "two", "three", "ugh", "up", "us", "very", "wait", "want", "was", "wasn't", "we", "we've", "weve", "wednesday", "week", "weeks", "were", "what", "what's", "why", "will", "with", "won't", "wont", "would", "yesterday", "yesterday's", "yuck", "ew", "you", "your", "boring", "dull", "repetitive", "dislike", "disliked", "similar", "family", "stand", "can't", "cant", "cannot", "regenerate"]) - {"s", "with", "for", "from", "make", "z"}
_KNOWN: Final = _COMPLAINT | {word[:5] for word in _COMPLAINT if len(word) > 4}
#: "Tohle jsme měli ve středu", "my mum made this on Sunday": they had it, and ask for nothing.
_HAD: Final = re.compile(
    r"\b(?:mel|mali|jedl|varil|uvaril|delal|robil|snedl|zjedl|dal)\w{0,2}\b(?! (?:bych|bychom|bysme|by)\b)"
    r"|\b(?:bylo|byla|byly|bolo) (?:to |tu |tohle )?(?:uz )?(?:vcera|predevc\w+|predvc\w+|nedavno|minul\w*)"
    r"|\b(?:had|ate|eaten|cooked|made)\b|\b(?:again|zase|zas|zasa|porad|furt|dokola)\b|\b(?:sick|tired|bored) (?:of|with)\b|\bfed up\b|\bplne zuby\b|\b(?:same|to same|to samy|to iste|stejn\w*)\b"
)
_ASKS: Final = re.compile(
    r"\b(?:chci|chcem\w*|chtel\w*|bych|prosim|taky|tiez|dej (?!pokoj)\w*|daj|dajte|pridej|udelej\w*|uvar|make|cook|do that|add|use|want|also|please|i'd|let's|can|could|treba|napriklad|cook|kdyz)\b"
    # "Ten guláš, co jsme měli v úterý", "the curry we had on Tuesday", "svíčkovou jako dělala máma".
    r"|^(?:ten|tu|ta|ty|to|the|that|those) (?!sam|stejn|ist|same)\w+(?: \w+){0,3}?,? (?:co|ktery|kterou|jak|we|you|i) |\b(?:jako|like) (?:delal|varil|robil|my|mom|mum)"
)
_REFUSES: Final = re.compile(
    _HAD.pattern + r"|\b(?:ne|nie|nic|no|not|nothing|never|nah|nope|dost|enough|fuj|ugh|yuck|hates?|dislikes?|gross|uz|moc|leze|lezie|krome|okrem|nez|except|vcera\w*|predevc\w+|yesterday\w*)\b"
    r"|\bne(?!co\b|jak\w*|jlep\w*|jrad\w*)\w{2,}|\b(?:don't|dont|doesn't|doesnt|won't|wont|can't|cant|isn't|wasn't)\b"
)
_SUCH_AS: Final = re.compile(r"\b(?:treba|napriklad|napr|trebars|maybe|perhaps|(?<!n't )(?<!dont )(?<!feel )(?<!i'd )(?<!would )like|such as|for example)\b")
#: "Něco jiného, ale z mletého masa" says of what, not which dish.
_OF_WHAT: Final = re.compile(r"^\W*(?:(?:ale|but|a|and) )?(?:s|se|so|z|ze|zo|with|from|use) ")
_CLAUSE: Final = re.compile(r"[.,;:!?()]|\s-\s|\b(?:ale|tak|takze|but|so|radsi|radsej|rather)\b")
#: A change of the very dish, how it is cooked included: then it may be made of the same food.
_CHANGE: Final = re.compile(
    r"\b(?:bez|min|mene|menej|mensi\w*|vic|vice|viac|vetsi\w*|pridej\w*|pridaj\w*|misto|miesto|namisto|namiesto|nahrad\w*|vymen\w*|vynech\w*|vyhod\w*|uber|uberte|udelej (?:to|ho|ji)|sprav to|"
    r"(?:to same|to samy|to iste|stejn\w*|same)(?: \w+)?,? (?:ale|jen|jenom|akorat|len|but|just|only|with|s|so)|to jako|pro|porci|porce|less|more|without|add|no (?!tak\b|thanks?\b|way\b)|leave (?:\w+ )?out|take (?:\w+ )?out|the rest|skip|instead|swap|replace|make it|extra|servings?|portions?|people"
    r"|(?:by to|to by|to) (?:bylo|slo|jde|byla)|jde to|slo by|muze byt|moze byt|samou|priloh\w*|chybi|staci|hod|pre|jo|can i|could (?:you|i)|fine|love|keep|side|double|not (?:so|too)|use a"
    r"|rychlejsi|jednodussi|ostrejsi|jemnejsi|paliv\w*|spicy|spicier|quicker|simpler|minut\w*|min|mins|minutes|hodin\w*|skrat|zkrat"
    r"|troub\w*|hrnc\w*|panv\w*|gril\w*|zap[ei]\w+|upe\w+|upi\w+|pect|pect|peceny|smaz\w*|oven|cooker|air ?fryer|bak(?:e|ed|ing)|fry|fried|frying|roast\w*|grill\w*|tam|k tomu|jinak|osol\w*|longer|delsi|dele|celozrn\w*|wholegrain|vymen\w*|swap)\b"
)
#: "No spinach" keeps the dish.
_LESS: Final = re.compile(r"\b(?:no|without|bez) (?!thanks\b|thank\b|way\b|more\b|please\b)\w")
#: Food that has to go: which dish it goes into is all the same to them.
_USE_UP: Final = re.compile(
    r"\bspotreb|\bdoji|\bdojest|\bdojedl|\bsnist se\b|\botevren|\botvoren|\bnacat|\bnacet|\bzkaz|\bpokaz|\bzbyl|\bzbyt|\bzbyv|\bzostal|\bvyuzi|\bzbavit"
    r"|\bzpracov|\bspracov|\bzuzitk|\bprochazi|\bprojde|\bproslo|\bprosl[ae]|\bkonci|\bhnedn|\bvadn|\bprebyt|\bkazi\b|\bnevydrzi|\bmekn|\bmakn|\bklici|\bosych|\boschn"
    r"|\bspecha (?:to|mi|nam|uz)|\bdo zitr|\bdo zajtr|\bnevyho|\bdlho stoji|\bdlouho (?:stoji|lezi)|\b(?:musi|musej|museji) (?:se )?(?:pryc|snist)\b|\bmame moc\b"
    r"|\buse (?:\w+ ){0,4}up\b|\busing up\b|\bused up\b|\buse (?:it|them|the open)\b|\bleft ?overs?\b|\bleft\b|\b(?:already |is |are |been )?open(?:ed)?\b|\btoo (?:many|much)\b.{0,30}$"
    r"|\bexpir|\bspoil|\bwilt|\bgo(?:ing|es)? (?:bad|off)\b|\babout to turn\b|\bfinish the\b|\bneeds? (?:using|to go|eating|to be (?:used|eaten))\b"
)
#: Said right before a food they want: "něco jiného s kuřetem". Without it a food is named
#: because they are tired of it: "kuskus jsme měli včera".
_WITH: Final = re.compile(
    r"\b(?:s|se|so|z|ze|zo|na|with|from|using|of|out of|chci|chtel\w*|chcem|dej|daj|want|spotrebovat|spotrebuj|spotrebovali|zpracovat|zuzitkovat|vyuzit|use|use up)"
    r" (?:(?:to|ten|tu|nejak\w*|trochu|otevren\w*|nacat\w*|the|some|my|open|opened|that) )*(?:\w+ (?:\w+ )?(?:a|i|nebo|alebo|and|or) ){0,3}$"
)
_NO: Final = re.compile(r"\b(?:nic|ne|bez|nechc\w*|nez|krome|okrem|zase|zas|porad|furt|no|not|nothing|without|than|except|don't|tired|sick|enough|nemam\w*|nejim\w*|nejedi)\b")
_FINE: Final = re.compile(r"^\W*(?:\w+ )?(?:klidne|jo|ano|muze byt|is fine|is ok)\b")

#: Goes into every other dish, so it does not make two of them the same.
_IN_EVERY_DISH: Final = re.compile(r"\b(?:cibul|onion|salotk|shallot|porek|porku|leek|cesnek|garlic)")
#: Which cut, which colour, how it is sold.
_NO_FOOD: Final = re.compile(
    r"\b(?:mas[oa]|maso|mas\w?|meat|filet\w*|fillets?|steak\w*|prs[ao]\w*|breasts?|stehn\w*|stehyn\w*|thighs?|kyt\w|plec\w*|panenk\w*|loin|tenderloin|bil\w{1,3}|white|cerven\w*|red|zelen[yae]\w*|zlut\w*|yellow"
    r"|cerstv\w*|fresh|mrazen\w*|frozen|konzerv\w*|canned|tinned|v|ve|ke|a|of|in|platk\w*|kousk\w*|slic\w*|boneless|skinless|bez|kosti|kuze|cel\w|uzen\w*|kysan\w*|cern\w*|hned\w{1,2}|green|smoked|black|brown|sour|whole|baby|mal\w|velk\w)\b"
)
_MINCED: Final = re.compile(r"\b(?:mlet\w*|minced?|ground)\b")
#: Another food than what it is made of: rice noodles are no rice, chicken broth is no chicken.
_MADE: Final = re.compile(r"\b(nudl|noodle|mouk|flour|vyvar|broth|stock|omack|sauce|olej|oil|mlek|milk|susen|dried|powder|prasek|maslo|butter|chips|hranolk)")
_PASTA: Final = re.compile(r"\b(?:testov|spaget|spagh|penne|fusil|makar|macar|farfal|tagliat|pasta\b|linguin|rigaton|kolink|vrtul)\w*")
_SIDE: Final = re.compile(r"\b(?:ryz|rice|kuskus|couscous|bulgur|quinoa|brambor|potato|batat|knedl|chleb|bread|rohlik|tortill|polent|gnocch|noky|pohank|nudl|noodle|kroup|jahl|pasta)")


def _words(text: str) -> list[str]:
    return re.findall(r"[\w']+", text)


def _named(food: str, said: str) -> int | None:
    """Where ``said`` names the food, in any form, or None."""
    clause = _words(_plain(said))
    for word in _words(_NO_FOOD.sub(" ", _plain(food))):
        stem = word[:-2] if len(word) > 5 else word[:-1] if word[-1] in "aeiouy" else word
        if len(stem) > 2 and (at := next((n for n, one in enumerate(clause) if one.startswith(stem)), None)) is not None:
            return at
    # "Z vajíček", "mrkve", which start otherwise.
    return said_at(food, said, listed=True)


def _is_complaint(text: str, dishes: Sequence[TriedDish]) -> bool:
    if _LESS.search(text):
        return False
    # The food of the dish is a wish too ("kuře, prosím"), unless something here says no to it.
    of_it = {word for dish in dishes for name in (dish.name, *dish.foods) for word in _words(_plain(name)) if len(word) > 3} if _REFUSES.search(text) else ()
    return all(word in _KNOWN or word[:5] in _KNOWN or any(_one_word(word, name, 2) for name in of_it) for word in _words(text))


def _one_word(one: str, other: str, ending: int) -> bool:
    """In two forms, with at most so many letters of an ending: "kuskus", "kuskusem"."""
    same = len(commonprefix([one, other]))
    return same >= max(3, min(len(one), len(other)) - 1) and max(len(one), len(other)) - same <= ending


def _names_a_dish(text: str, dishes: Sequence[TriedDish]) -> bool:
    """Whether "something else" goes on to say what: "třeba kuře na paprice", "něco sladkého, palačinky"."""
    clauses = [clause for clause in re.split(r"[.,;:!?()]", text) if clause.strip()]
    asks = next((n for n, clause in enumerate(clauses) if _ELSE.search(clause) or _SOME.search(clause)), len(clauses))
    return _SUCH_AS.search(text) is not None or any(
        not (_ELSE.search(clause) or _SOME.search(clause) or _REFUSES.search(clause) or _OF_WHAT.search(clause) or wants_it_used_up(clause) or _is_complaint(clause, dishes))
        for clause in clauses[asks + 1:]
    )


def _says(kind: re.Pattern[str], said: str) -> bool:
    return any(
        kind.search(clause) and not _BESIDE_IT.search(clause) and not _IN_IT.search(clause) for clause in re.split(r"[.,;:!?()]", _plain(said))
    )


def wants_another(said: str | None, dish: TriedDish | None = None, earlier: Sequence[TurnedDown] = ()) -> bool:
    """Whether a reply to ``dish`` asks for another one, and for nothing about this one. No words
    is a plain no. After a wish ("rizoto", "kuře") a no is about how that turned out, unless it
    says "something else". False is also the answer to a reply not understood: the model reads it."""
    text = _plain(said or "")
    dishes = [dish] if dish else []
    if (_says(_ELSE, text) or _says(_SOME, text)) and _names_a_dish(text, dishes):
        return False
    if _says(_ELSE, text) and not _wants_it_again(text):
        return True
    if any(
        turn.said and (_says(_SOME, turn.said) or not wants_it_used_up(turn.said) and not wants_another(turn.said, TriedDish(name=turn.dish)))
        for turn in earlier
    ):
        return False
    if not text.strip():
        return True
    if _wants_it_again(text):
        return False
    return _says(_SOME, text) or _is_complaint(text, dishes) or (
        _HAD.search(text) is not None and not _ASKS.search(text) and not _CHANGE.search(text.replace("jako", "").replace("as ", ""))
    )


def _wants_it_again(text: str) -> bool:
    return _AGAIN.search(text) is not None and not _NOT_AGAIN.search(text)


def wants_it_used_up(said: str) -> bool:
    return _USE_UP.search(_plain(said)) is not None


_FROM_HOME: Final = re.compile(
    r"\b(?:doma|ledni\w+|lednick\w+|chladnick\w+|mraz\w+|zasob\w*|spiz\w*|co mam\w*|nemusi\w* nakup\w+|nechc\w+ nakup\w+|bez nakup\w*"
    r"|at home|fridge|freezer|pantry|(?:what(?:ever)?|food|(?:any|every)?thing|things|stuff|ingredients) (?:i|we)(?: already)? have(?! never| not)|have to use(?! (?:an?|my|less|fewer|more|no)\b)|no shopping)\b",
)


def speaks_of_home(said: str | None) -> bool:
    """They mean food they have, so the next dish is made knowing all of it. "Not from the
    fridge" counts too: it only makes the fridge known, as it was for every dish before."""
    return said is not None and (wants_it_used_up(said) or _FROM_HOME.search(_plain(said)) is not None)


def asks_for(dish: TriedDish, said: str | None) -> bool:
    """Whether they name ``dish`` or its side: "guláš z toho otevřeného masa"."""
    said = said or ""
    names = [word for word in _words(_NO_FOOD.sub(" ", _plain(dish.name))) if len(word) > 3 and all(_named(food, word) is None for food in dish.foods)]
    return any(one.startswith(word[:max(4, len(word) - 2)]) for word in names for one in _words(_plain(said))) or any(
        _SIDE.search(_PASTA.sub("pasta", _plain(food))) and _named(food, said) is not None for food in dish.foods[1:]
    )


def _wanted(food: str, said: str) -> bool | None:
    """Whether they named the food as one they want, or (False) as one they do not, or not at all."""
    found = None
    for clause in _CLAUSE.split(said.casefold().replace("’", "'")):
        if (at := _named(food, clause)) is not None:
            words = _words(_plain(clause))
            # A few words are enough, and more of them could be made to match in too many ways.
            before = " ".join(words[max(0, at - 12):at]) + " "
            if _USE_UP.search(_plain(clause)) or _FINE.search(" ".join(words[at + 1:])) or (
                _WITH.search(before) and not _NO.search(" ".join(words))
            ):
                return True
            found = False
    return found


def _made_of(dish: TriedDish) -> list[str]:
    return [food for food in dish.foods if not _IN_EVERY_DISH.search(_plain(food))]


def _one_food(one: str, other: str) -> bool:
    """"Mleté maso" and "mleté hovězí maso", not two cuts of two animals."""
    if food_key(one) == food_key(other):
        return True
    a, b = (_PASTA.sub("pasta", _plain(food)) for food in (one, other))
    if {*_MADE.findall(a)} != {*_MADE.findall(b)}:
        return False
    mine, theirs = ([w.removesuffix("s") for w in _words(_MINCED.sub(" ", _NO_FOOD.sub(" ", food))) if len(w) > 2] for food in (a, b))
    if not mine or not theirs:
        return bool(_MINCED.search(a) and _MINCED.search(b))
    return any(_one_word(x, y, 3 if len(commonprefix([x, y])) > 4 else 2) for x in mine for y in theirs)


def same_dish(one: TriedDish, other: TriedDish) -> bool:
    """Whether the two are made of the same: built on one food, with no other side to it, and
    with three foods or two thirds of them in both."""
    mine, theirs = _made_of(one), _made_of(other)
    if not mine or not theirs:
        return _plain(one.name) == _plain(other.name)
    if not any(_one_food(mine[0], food) for food in theirs) or not any(_one_food(theirs[0], food) for food in mine):
        return False
    sides = [[food for food in foods if _SIDE.search(_PASTA.sub("pasta", _plain(food)))] for foods in (mine, theirs)]
    if all(sides) and not any(_one_food(a, b) for a in sides[0] for b in sides[1]):
        return False
    left = [*theirs]
    for food in mine:
        if (hit := next((o for o in left if _one_food(o, food)), None)) is not None:
            left.remove(hit)
    both = len(theirs) - len(left)
    return both > 2 or 3 * both >= 2 * (len(mine) + len(left))


def to_leave_out(dishes: Sequence[TriedDish], said: Sequence[str], stays: Callable[[str], bool]) -> list[str]:
    """What another dish than ``dishes`` is made without: their foods, except those the latest
    of the replies asks for and those any of them wants used up. What a dish is built on also
    stays when it has to be used up (``stays``), until three dishes of it were turned down or
    somebody is tired of it."""
    out: dict[str, None] = {}
    for dish in dishes:
        for n, food in enumerate(_made_of(dish)):
            latest = _wanted(food, said[-1]) if said and said[-1] else None
            earlier = latest is None and any(wants_it_used_up(one) and _wanted(food, one) for one in said)
            base = latest is None and (n == 0 or bool(said) and wants_it_used_up(said[-1])) and stays(food) and sum(bool(d.foods) and _one_food(d.foods[0], food) for d in dishes) < 3
            if not (latest or earlier or base):
                out[food] = None
    return list(out)
