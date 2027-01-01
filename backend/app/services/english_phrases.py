"""English recipe steps as a cookbook would print them.

A food is on the list in the singular ("chickpea", "bread slice"), and the model copies it
into the steps: "Rinse 400 g canned chickpea", "Toast 120 g bread slice". Only listed nouns
change, and only right after a weight or a number, where the noun ends the name of the food:
"100 g raspberry jam" and "a bread slice" stay.
"""

import re
from typing import Final

#: Foods of which even a small weight is many, and those that lie on a plate one by one.
_ALWAYS: Final = {
    **{noun: f"{noun}s" for noun in (
        "chickpea", "bean", "lentil", "pea", "olive", "caper", "peanut", "almond", "walnut", "cashew", "hazelnut", "pecan", "pistachio", "nut",
        "seed", "kernel", "raisin", "sultana", "currant", "date", "fig", "apricot", "plum", "grape", "sardine", "mushroom", "champignon", "noodle", "crouton", "breadcrumb",
        "sprout", "scallion", "gherkin", "pickle", "prawn", "mussel", "clam", "scallop", "meatball", "dumpling", "cracker",
        "slice", "strip", "wedge", "chunk", "flake", "crumb", "chip", "cube", "floret", "wrap", "tortilla", "bagel", "croissant", "bun",
        "sausage", "frankfurter", "cornflake", "oat", "rice cake", "roll", "pancake", "waffle", "biscuit", "scone",
    )},
    **{f"{stem}y": f"{stem}ies" for stem in (
        "raspberr", "blueberr", "strawberr", "blackberr", "cranberr", "gooseberr", "berr", "cherr", "anchov",
    )},
    "leaf": "leaves", "cherry tomato": "cherry tomatoes", "grape tomato": "grape tomatoes", "peach half": "peach halves",
}
#: One of these is a meal's worth, so it takes the weight of two: "120 g onion" is one onion.
_FROM_TWO: Final = {
    "potato": "potatoes", "tomato": "tomatoes", "carrot": "carrots", "onion": "onions", "apple": "apples", "banana": "bananas",
    "radish": "radishes",
}
_TWO_PIECES: Final = 200
#: Counted, so any number above one will do: "2 garlic clove".
_COUNTED: Final = {"clove": "cloves", "egg": "eggs", "stalk": "stalks", "fillet": "fillets", **_ALWAYS, **_FROM_TWO}


def _longest_first(nouns: dict[str, str]) -> str:
    return "|".join(sorted(nouns, key=len, reverse=True))


#: The noun is the last word of the food: what follows is no part of its name.
_ENDS: Final = (
    r"(?=[.,;:)]|$| (?:and|or|in|into|to|on|onto|over|with|for|until|then|from|at|per|by|under|through|between|among|across|around|inside|while|as|before|after"
    r"|together|evenly|gently|thoroughly|lightly|lengthwise|horizontally|finely|thinly|roughly|coarsely|generously|neatly|carefully|flat|is|are|all|aside)\b)"
)
_BEFORE: Final = r"(?P<before>(?:of )?(?:[a-z][a-z'-]*,? ){0,4}?)"
_WEIGHED: Final = re.compile(
    rf"(?<![\w.,/-])(?P<n>\d+(?:\.\d+)?)(?P<unit> ?(?:g|ml|kg) ){_BEFORE}(?P<noun>{_longest_first({**_ALWAYS, **_FROM_TWO})}){_ENDS}", re.I
)
_NUMBER: Final = re.compile(rf"(?<![\w.,/-])(?P<n>[2-9]|1\d)(?P<unit> )(?P<before>(?:[a-z][a-z-]*(?<!\bg)(?<!\bml) ){{0,2}}?)(?P<noun>{_longest_first(_COUNTED)}){_ENDS}", re.I)
#: "1 tablespoon of chia seed", "a handful of basil leaf".
_SPOONED: Final = re.compile(rf"(?P<n>(?:spoons?|handful|pinch)(?: of)?)(?P<unit> )(?P<before>(?:[a-z][a-z-]* ){{0,3}}?)(?P<noun>{_longest_first(_ALWAYS)}){_ENDS}", re.I)
#: The minced garlic was counted once, when it was minced.
_THE_CLOVE: Final = re.compile(r"\b(?P<how>(?:the|remaining) (?:(?:finely|freshly) )?(?:minced|chopped|sliced|crushed|grated|pressed) garlic) cloves?\b", re.I)
#: Another thing begins, and the weight is not of the noun: "with", "and".
_ANOTHER: Final = re.compile(r"\b(?:cm|mm|inch|minute|and|or|with|in|into|on|onto|to|for|from|over|until|the|a|an|each|per)\b", re.I)


#: "A 200 g potato", "each 120 g bagel": one of them.
_JUST_ONE: Final = re.compile(r"\b(?:an?|each|every|per|one|single|another) $", re.I)
#: Nothing else "it" could be: not "add 200 g chickpea to the pan and cover it". A fork is no matter.
_NO_OTHER: Final = r"(?:(?: with a (?:fork|masher|potato masher|spoon|knife))|(?!\b(?:the|an?|your|another|each|this)\b)[^.;\d])"
#: "Peel 300 g potato and cut it into cubes": what the sentence goes on to say of the food.
_THAT_ONE: Final = re.compile(rf"^(?P<until>{_NO_OTHER}{{0,40}}?(?:\band|;|,)(?: then)? [a-z]+ (?:them and [a-z]+ )?)it\b(?! (?:is|has|all)\b)", re.I)
_UNTIL_IT: Final = re.compile(rf"^(?P<until>(?:{_NO_OTHER}|\d){{0,60}}?\buntil )it (?P<does>break|thicken|soften|brown|wilt)s\b", re.I)


def _plural(match: re.Match[str]) -> str:
    noun = match["noun"]
    small = noun.lower()
    if _JUST_ONE.search(match.string[: match.start()]):
        return match[0]
    if match.re is _WEIGHED and small == "leaf" and match["before"].lower().endswith("bay "):  # one leaf weighs next to nothing
        return match[0]
    if _ANOTHER.search(match["before"]) or (match.re is _WEIGHED and small in _FROM_TWO and "kg" not in match["unit"] and float(match["n"]) < _TWO_PIECES):
        return match[0]
    many = _COUNTED[small]
    return f"{match['n']}{match['unit']}{match['before']}{many[:1].upper() + many[1:] if noun[0].isupper() else many}"


def plurals(step: str) -> str:
    step = _THE_CLOVE.sub(r"\g<how>", step)
    for pattern in (_WEIGHED, _NUMBER, _SPOONED):
        done, rest = "", step
        while match := pattern.search(rest):
            said = _plural(match)
            done, rest = done + rest[: match.start()] + said, rest[match.end() :]
            if said != match[0]:
                while (told := _THAT_ONE.sub(r"\g<until>them", rest)) != rest:
                    rest = told
                rest = _UNTIL_IT.sub(r"\g<until>they \g<does>", rest)
                rest = re.sub(rf"\bthe ((?:\w+ )?){match['noun']} is\b", rf"the \g<1>{_COUNTED[match['noun'].lower()]} are", rest)
        step = done + rest
    return step


#: "120 m milk", "with 280 g water and 2 salt".
_CUT_UNIT: Final = re.compile(r"\b(\d+) m (?=(?:[a-z]+ )?(?:milk|water|cream|broth|stock|juice|oil|wine|buttermilk)\b)")
_NO_UNIT: Final = re.compile(r"(?<![\w.,/-])(\d+) (?=(?:sea |table |fine )?salt\b)")


#: "1 can (400 g) of canned chickpeas".
_CAN_OF_CANNED: Final = re.compile(r"(\b(?:cans?|tins?)(?: \([^)]*\))?(?: of)? )(?:canned|tinned) ", re.I)


def units(step: str) -> str:
    """The letters missing from a unit, before the weights are turned into spoons, and a can said once."""
    return _CAN_OF_CANNED.sub(r"\1", _NO_UNIT.sub(r"\1 g ", _CUT_UNIT.sub(r"\1 ml ", step)))
