"""The oil in the pan: linseed oil is for salads, and what is breaded needs more than a film of it."""

import re
from collections.abc import Collection, Iterable
from functools import partial
from typing import Final

from app.models.plan_models import PlannedMeal

#: "Not suitable for roasting, frying and baking": Verbraucherzentrale, "Speiseöle – welche eignen sich
#: für was?", 5 August 2026. It says nothing of the kind about walnut or pumpkin seed oil.
#: No word end after "olej": the case ending behind it ("e", "em") stays in the text and still fits the new name.
_LINSEED: Final = re.compile(
    r"\b(?P<stem>lněn|ľanov)(?P<ending>ý|ého|ému|ém|ým|om) olej|\b(?P<noun>olej(?:e|i|em)?) z lněných semínek|\b(?:flax ?seed|flax|linseed) oil\b", re.IGNORECASE,
)
_ENDING: Final = {"olej": "ý", "oleje": "ého", "oleji": "ém", "olejem": "ým"}
#: "Rozehřejte pánev s olejem", "opékejte na oleji", "potřete olejem a pečte". Not "opečte chléb a pokapejte ho olejem".
_COLD: Final = r"(?:(?!pokap|zakáp|zakap|přelij|prelej|dochu|smích|promích|vmích|zmieš|premieš|drizzle|dress|serve|toss|stir|mix|finish|season)[^.;])*?"
_HEATED: Final = re.compile(
    rf"(?:rozehř|rozohr|rozpal|zahř|zohr|\bheat){_COLD}LINSEED"
    rf"|(?:smaž|opék|opeč|opek|orest|restuj|praž|\bfry|saut[eé]|\bsear|\bbrown|\bcook){_COLD} (?:na|in|with) {_COLD}LINSEED"
    r"|LINSEED[^.;]*?(?:\b(?:peč|upeč|zapeč|smaž|opék|opeč|opek|orest|restuj|griluj)|\b(?:roast|bake|fry|saut[eé]|grill)\b)", re.IGNORECASE,
)
_FOR_THE_PAN: Final = re.compile(r"(?:slunečnicový|řepkový|olivový|rostlinný|slnečnicový|repkový) olej|(?:sunflower|rapeseed|canola|olive|vegetable) oil", re.IGNORECASE)


#: "Obalte řízky v mouce, vejci a strouhance", "coat the cutlets in breadcrumbs". Crumbs in a meatball are not.
_BREADED: Final = re.compile(r"\bobal|\bobaľ|\btroj ?obal|\b(?:coat|dredge|dip|press|roll)\b[^.]*\b(?:breadcrumbs|panko)", re.IGNORECASE)
_CRUMBS: Final = re.compile(r"strouhan[kc]|strúhank|breadcrumbs|panko", re.IGNORECASE)
_OIL: Final = re.compile(r"\bolej|\boil\b", re.IGNORECASE)
_IN_THE_PAN: Final = re.compile(r"rozehř|rozohr|rozpal|smaž|\bheat|\bfry", re.IGNORECASE)
_SAYS_HOW_DEEP: Final = re.compile(r"\bcm\b|centimet|vrstv|výšky|ponoř|frit|halfway|\bdeep|\binch", re.IGNORECASE)
_ENOUGH: Final = 150
#: The sentence that names the oil, its full stop and the rest of the step. "2.5 tablespoons" has no full stop.
_AFTER_THE_OIL: Final = re.compile(r"^(.*?(?:\bolej|\boil\b).*?)(?:\.(?= |$)|$)(.*)$", re.IGNORECASE | re.DOTALL)


def enough_oil_for_breading(meals: Iterable[PlannedMeal]) -> None:
    """Say how deep the oil has to be, in place. The model gives breaded cutlets for two 50 g of oil,
    a millimetre in the pan. The list keeps it: about that much is eaten, the rest stays in the pan."""
    for meal in meals:
        breaded = next((n for n, step in enumerate(meal.steps) if _BREADED.search(step)), None)
        crumbs = _CRUMBS.search(" ".join(meal.steps))
        if breaded is None or crumbs is None:
            continue
        hot = [n for n, step in enumerate(meal.steps) if n >= breaded and _OIL.search(step) and _IN_THE_PAN.search(step)]
        oil = max((ing.quantity_grams for ing in meal.ingredients if _OIL.search(ing.name)), default=0)
        if not hot or oil >= _ENOUGH or any(_OIL.search(step) and _SAYS_HOW_DEEP.search(step) for step in meal.steps):
            continue
        said = _AFTER_THE_OIL.sub(rf"\1. {_how_deep(crumbs[0].lower())}\2", meal.steps[hot[0]].strip())
        meal.steps = [*meal.steps[:hot[0]], said, *meal.steps[hot[0] + 1:]]


def _how_deep(crumbs: str) -> str:
    if crumbs.startswith("strouh"):
        return "Oleje má být tolik, aby obalené kusy byly ponořené asi do poloviny, podle potřeby ho přilijte."
    if crumbs.startswith("strúh"):
        return "Oleja má byť toľko, aby obalené kusy boli ponorené asi do polovice, podľa potreby ho prilejte."
    return "The oil should come about halfway up the breaded pieces, so add more if it does not."


def fry_in_another_oil(meals: Iterable[PlannedMeal], *, home: Collection[str]) -> None:
    """Linseed oil the steps heat becomes an oil for the pan, in place: the one the recipe has, else
    one from ``home``, else sunflower oil. A dish that never heats it keeps it; one that does changes
    it everywhere, also on its salad, because the list has the oil once."""
    for meal in meals:
        linseed = next((ing for ing in meal.ingredients if _LINSEED.search(ing.name)), None)
        if linseed is None or not any(_HEATED.search(_LINSEED.sub("LINSEED", step)) for step in meal.steps):
            continue
        other = next((ing for ing in meal.ingredients if _FOR_THE_PAN.fullmatch(ing.name.strip())), None)
        found = _LINSEED.search(linseed.name)
        english = found is not None and not (found["stem"] or found["noun"])
        oils = [name.strip().lower() for name in home if _FOR_THE_PAN.fullmatch(name.strip()) and ("oil" in name.lower()) is english]
        slovak = found is not None and (found["stem"] or "").lower() == "ľanov"
        name = other.name if other else oils[0] if oils else "sunflower oil" if english else "slnečnicový olej" if slovak else "slunečnicový olej"
        meal.steps = [_LINSEED.sub(partial(_in_its_case, name), step) for step in meal.steps]
        if other:
            other.quantity_grams += linseed.quantity_grams
            meal.ingredients = [ing for ing in meal.ingredients if ing is not linseed]
        else:
            linseed.name, linseed.name_en = name, None if linseed.name_en is None else _english(name)


def _in_its_case(name: str, match: re.Match[str]) -> str:
    if name.endswith("oil") or not (match["stem"] or match["noun"]):
        return name.lower()
    ending = match["ending"] or _ENDING[match["noun"].lower()]
    noun = " olej" if match["stem"] else " " + match["noun"].lower()
    return name.lower().removesuffix(" olej")[:-1] + ending + noun


def _english(name: str) -> str:
    return next((english for start, english in (("řep", "rapeseed oil"), ("rep", "rapeseed oil"), ("oliv", "olive oil"), ("rost", "vegetable oil")) if name.lower().startswith(start)), "sunflower oil")
