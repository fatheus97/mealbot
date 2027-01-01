"""Pasta that is drained first lies cold in a lump by the time its sauce is done, and eggs get cold while the bread is toasted."""

import re
from collections.abc import Iterable, Sequence
from typing import Final

from app.models.plan_models import PlannedMeal
from app.services.cooking_time import minutes_in

_PASTA: Final = re.compile(
    r"\b(?:těstov|cestov|špaget|špagiet|nudl|rezanc|makar[oó]n|rýž|ryž|pasta|spaghetti|noodles|macaroni|penne|fusilli|linguine|tagliatelle|fettuccine|orzo|rice)", re.IGNORECASE,
)
_BOILED: Final = re.compile(r"\b(?:boil|cook|simmer|u?vařte|u?varte)", re.IGNORECASE)
_DRAINED: Final = re.compile(r"\bsc[ei][dď]|\bsl[ei]j|\bzceď|\bdrain", re.IGNORECASE)
#: What keeps hot under a lid. Fried, grilled and baked food does not wait for the pasta. What was fried
#: before the sauce is in it by then, and after it may come only the basil or the tuna (``_TO_FINISH`` minutes).
_SAUCE: Final = re.compile(r"\bsimmer|\b(?:po)?duste|\bpovař|\bpovar|\bvařte|\bvarte", re.IGNORECASE)
_CRISP: Final = re.compile(r"\b(?:grill|bake|roast|fry|sear|steam|grilu|peč|upeč|smaž|opék|opek)", re.IGNORECASE)
_TIED: Final = re.compile(r"^(?:meanwhile|while|in the meantime|mezitím|zatímco|medzitým)|(?:pasta|cooking|starchy) water|vod\w* z (?:těstovin|cestovin|vaření|varenia|nudlí)|\boven\b|\btroub|\brúr", re.IGNORECASE)
_AT_ONCE: Final = re.compile(r"^(?:meanwhile|in the meantime|mezitím|medzitým)", re.IGNORECASE)
_SERVING: Final = re.compile(r"(?:[,;]? (?:and then|and|then|a poté|a potom|a pak|a|poté|potom|pak)(?: (?:immediately|ihned|hned|hneď|rovnou))?|,) (?=(?:serve|podávejte|podávajte|servírujte)\b)", re.IGNORECASE)
_TOASTS: Final = re.compile(r"(?:toast|(?:nasucho )?op(?:ečte|ékejte|ekajte)(?: si)?)\b[^.]*\b(?:bread|toast|slices|chleb|chlieb|krajíc|krajc)", re.IGNORECASE)
_EGGS_IN_PAN: Final = re.compile(r"\b(?:vej|vajc|vajíč|vaječn|eggs?\b|omelet)", re.IGNORECASE)
#: Butter does not wait in a hot pan either.
_FAT_MELTS: Final = re.compile(r"(?:in (?:the same|a|another) (?:\w+ )?(?:pan|skillet), )?(?:melt|heat|rozehře|rozpus|rozp[aá]l|rozohre|roztop)", re.IGNORECASE)
_A_PAN: Final = re.compile(r"\b(?:pán[ev]|panv|pan\b|skillet)", re.IGNORECASE)
_IN_PAN: Final = re.compile(r"\b(?:pán[ev]|panv|pan\b|skillet|stir|scrambl|míchej|miešaj|fold|cook|fry|smaž|opék|opek|osmah)", re.IGNORECASE)
_IN_WATER: Final = re.compile(r"\b(?:boil|simmer|poach|u?vařte|u?varte|water|vod[aouyě])", re.IGNORECASE)
#: "Spread the remaining butter": the first of it is in the eggs.
_THE_REST: Final = re.compile(r"\bremaining|\brest of|\bzbýv|\bzbyl|\bzvyš", re.IGNORECASE)
_TOO_LONG: Final = 10
_TO_FINISH: Final = 3


#: "Toss with the dressing, top with the chicken": its "and" went with "and serve".
_LAST_OF_THREE: Final = re.compile(
    r",(?: and)? (?=(?:toss|top|stir|mix|sprinkle|drizzle|garnish|add|season|dress|pour|fold|spoon|cook|simmer|bake|arrange|combine|scatter|squeeze)\b[^,]*$)", re.IGNORECASE,
)
#: "nakrájejte", but in Czech and Slovak only: "white beans" end the same way.
_LAST_OF_THREE_CS: Final = re.compile(r", (?=\w+te\b[^,]*$)", re.IGNORECASE)


def sauce_before_pasta(meals: Iterable[PlannedMeal]) -> None:
    """Move the step that boils and drains pasta, noodles or rice behind its sauce, in place, when they
    would wait ten minutes or longer."""
    for meal in meals:
        boiled, used = _pasta(meal.steps)
        between = meal.steps[boiled + 1:used]
        sauce = max((n for n, step in enumerate(between) if _SAUCE.search(step)), default=len(between))
        if (
            sum(map(minutes_in, between)) >= _TOO_LONG and sauce < len(between)
            and sum(map(minutes_in, between[sauce + 1:])) <= _TO_FINISH
            and not any(_CRISP.search(step) for step in between[sauce:])
            and not any(_TIED.search(step) for step in (meal.steps[boiled], *between))
        ):
            after = boiled + sauce + 2
            meal.steps = [*meal.steps[:boiled], *meal.steps[boiled + 1:after], meal.steps[boiled], *meal.steps[after:]]


def serving_apart(sentence: str) -> tuple[str, str]:
    """"Toss the salad and serve with bread." as "Toss the salad." and "Serve with bread."; ("", sentence) where it only serves."""
    said = sentence.strip()
    if found := _SERVING.search(said):
        before, after = said[:found.start()].rstrip(" ,;"), said[found.end():]
        before = _LAST_OF_THREE.sub(" and ", before) if after.lower().startswith("serve") else _LAST_OF_THREE_CS.sub(" a ", before)
        return f"{before}." if before else "", after[:1].upper() + after[1:]
    return "", said


def toast_before_eggs(meals: Iterable[PlannedMeal]) -> None:
    """Toast the bread before the eggs go into the pan, in place, where the steps do it after. What the same
    step says about serving stays behind."""
    for meal in meals:
        steps = meal.steps
        toast = next((n for n, step in enumerate(steps) if n and _TOASTS.match(step)), 0)
        eggs = toast
        while eggs and _EGGS_IN_PAN.search(steps[eggs - 1]) and _IN_PAN.search(steps[eggs - 1]) and not _IN_WATER.search(steps[eggs - 1]):
            eggs -= 1
        if 0 < eggs < toast and _FAT_MELTS.match(steps[eggs - 1]) and _A_PAN.search(steps[eggs - 1]) and minutes_in(steps[eggs - 1]) <= _TO_FINISH:
            eggs -= 1
        # Nor does what is already frying wait for the bread: spring onions brown in two minutes.
        hot = next((n for n in range(eggs) if _FAT_MELTS.match(steps[n]) and _A_PAN.search(steps[n])), eggs)
        if eggs < toast and sum(map(minutes_in, steps[hot:toast])) <= _TOO_LONG:
            eggs = hot
        if eggs < toast and sum(map(minutes_in, steps[eggs:toast])) <= _TOO_LONG and not _THE_REST.search(steps[toast]):
            toasted, serve = serving_apart(steps[toast])
            meal.steps = [*steps[:eggs], toasted or serve, *steps[eggs:toast], *([_with_toast(serve)] if toasted else []), *steps[toast + 1:]]


def _with_toast(serve: str) -> str:
    """"Serve alongside the eggs" lost what is served, now that the bread is toasted steps before."""
    serve = re.sub(r"^Serve (?=alongside|with|immediately|warm|hot)", "Serve the toast ", serve)
    serve = re.sub(r"^(Serve (?:the )?(?:\w+ ){0,2}(?:eggs?|omelett?e)\b[^.]*) on top(?=\.|$)", r"\1 on the toast", serve)
    return re.sub(r"^P(?=od[aá]v[ae]jte (?:s|k|ihned|hned|hneď)\b)", "Opečený chléb p" if "podávejte" in serve.lower() else "Opečený chlieb p", serve)


def pasta_waits(meal: PlannedMeal) -> int | None:
    """How many minutes drained pasta, noodles or rice wait for the rest. None where nothing is drained.
    What is done "meanwhile" is done while it boils, however much follows it: a rough count."""
    boiled, used = _pasta(meal.steps)
    between = meal.steps[boiled + 1:used]
    boiling = minutes_in(meal.steps[boiled]) if between and _AT_ONCE.search(between[0]) else 0
    return max(0, sum(map(minutes_in, between)) - boiling) if used else None


def _pasta(steps: Sequence[str]) -> tuple[int, int]:
    """The step that boils and drains it and the next one that names it, (0, 0) without them."""
    for n, step in enumerate(steps):
        if (name := _PASTA.search(step)) and _BOILED.search(step) and _DRAINED.search(step):
            return next(((n, k) for k in range(n + 1, len(steps)) if name[0].lower() in steps[k].lower()), (0, 0))
    return 0, 0
