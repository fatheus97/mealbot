"""The steps say the same amounts as the list of ingredients, after one of them changed."""

import re
from collections.abc import Iterable, Sequence
from typing import Final

from app.core.food_words import said_at, words_of
from app.models.plan_models import IngredientAmount, PlannedMeal

_AMOUNT: Final = re.compile(r"(?<![\d.,/-])(?<!\d[ \u00a0])(?P<number>\d+(?:[.,]\d+)?)(?P<space>[ \u00a0]?)(?P<unit>g|ml|dl|l)\b")
_GRAMS: Final = {"g": 1, "ml": 1, "dl": 100, "l": 1000}
#: Where the words after an amount stop being its food.
_NEXT: Final = re.compile(r"[\d,.;:()]| (?:a|i|and|or|nebo|s|se|with|do|into|in|v|ve|na|on) ")


def say_amount(steps: Sequence[str], food: str, old: float, new: float) -> tuple[list[str], bool]:
    """``steps`` with ``new`` grams wherever they say ``old`` grams (or ml) of ``food``, and whether they did."""
    names = [word for word in words_of(food) if len(word) > 2]
    said = False

    def written(match: re.Match[str]) -> str:
        nonlocal said
        grams = float(match["number"].replace(",", ".")) * _GRAMS[match["unit"]]
        text = match.string
        # "600 ml ovesného nápoje", and "ovesný nápoj (600 ml)".
        beside = (
            re.split(r"[\d,.;:()]", text[:match.start() - 1])[-1] if text[:match.start()].endswith("(")
            else _NEXT.split(text[match.end():].strip(), maxsplit=1)[0]
        )
        if abs(grams - old) > 0.5 or not any(same_word(name, word) for name in names for word in words_of(beside)):
            return match[0]
        said = True
        unit = "ml" if match["unit"] in ("dl", "l") else match["unit"]
        return f"{new:.0f}{match['space'] or ' '}{unit}"

    return [_AMOUNT.sub(written, step) for step in steps], said


def same_word(name: str, word: str) -> bool:
    """In any form: "mléko" and "mléka", "vločky" and "vloček". Not "cukr" and "cuketa", nor
    "ryba" and "rybíz"."""
    name, word = name.removesuffix("s"), word.removesuffix("s")
    if len(name) < 6 and name[-1:] not in "aeiouyáéíóúůýě":
        return word.startswith(name)
    return word.startswith(name[:max(3, len(name) - (1 if len(name) < 6 else 2))]) and word[:5] != "rybíz"


#: What a step says about food somebody added to the list and to no step.
_ALSO: Final = {"Czech": "Přidejte i: {}.", "Slovak": "Pridajte aj: {}.", "English": "Also add: {}."}


def follow_the_list(meal: PlannedMeal, before: Sequence[IngredientAmount], language: str | None) -> None:
    """The steps of an edited ``meal`` with the amounts and the new food of its list, in place. ``before``: the
    list they were written for. A step that says the new amount already has no old one left."""
    was = {ing.name: ing.quantity_grams for ing in before}
    for ing in meal.ingredients:
        old = was.get(ing.name)
        if old and ing.quantity_grams >= 1 and abs(old - ing.quantity_grams) > 0.5:
            meal.steps, _ = say_amount(meal.steps, ing.name, old, ing.quantity_grams)
    new = [
        f"{ing.name} ({ing.quantity_grams:.0f} g)" if ing.quantity_grams >= 1 else ing.name
        for ing in meal.ingredients if ing.name not in was and not any(_says(step, ing.name) for step in meal.steps)
    ]
    if new and meal.steps and (also := _ALSO.get(language or "")):
        # Where most of the food comes together.
        foods = [ing.name for ing in meal.ingredients]
        at = max(range(len(meal.steps)), key=lambda i: sum(_says(meal.steps[i], food) for food in foods))
        meal.steps = [*meal.steps[:at], f"{meal.steps[at].rstrip()} {also.format(', '.join(new))}", *meal.steps[at + 1:]]


_WHOLE_LEMON: Final = re.compile(
    r"\b(?:1|one|a whole) (?P<en>lemon)\b(?! (?:juice|zest|wedge|slice))|(?P<z>\bz )(?:1|jednoho|celého) (?P<cz>citron|citrón)u\b", re.IGNORECASE,
)
#: A lemon is about 100 g (frontend/src/utils/pieces.ts).
_HALF_OF_IT: Final = 60


def lemon_as_listed(meals: Iterable[PlannedMeal]) -> None:
    """"The juice of 1 lemon" is half of it where the list has up to 60 g, in place: three spoons of juice to one of oil are sour."""
    for meal in meals:
        listed = [ing.quantity_grams for ing in meal.ingredients if re.fullmatch(r"(?:fresh |čerstv\w+ )?(?:lemon|citr[oó]n)", ing.name.strip(), re.IGNORECASE)]
        if len(listed) != 1 or not 0 < listed[0] <= _HALF_OF_IT or len(_WHOLE_LEMON.findall(" ".join(meal.steps))) != 1:
            continue
        meal.steps = [_WHOLE_LEMON.sub(lambda said: f"half a {said['en']}" if said["en"] else f"{said['z']}půlky {said['cz']}u", step) for step in meal.steps]


def _says(step: str, food: str) -> bool:
    if food.strip().casefold() in ("sůl", "soľ"):
        return re.search(r"\b(?:o?sol|sůl)", step, re.IGNORECASE) is not None
    return said_at(food, step, listed=True) is not None or any(
        same_word(name, word) for name in words_of(food) if len(name) > 2 for word in words_of(step)
    )


#: Batter with more liquid than this much of its flour and flakes does not hold in the pan. Of 164 recorded
#: recipes for pancakes and waffles 160 stay below it, two are at it, one is over it by mistake and one is a
#: farinata, which is right with three times its chickpea flour. Then the usual twice as much is taken:
#: crepes are 200 g of flour to 400 ml, oat and banana pancakes 60 g of oats to 120 ml.
_THINNEST: Final = 2.5
_USUAL: Final = 2.0
BATTER: Final = re.compile(r"lívan|lievan|palačin|palacin|vafl|pancake|waffle|\bcr[eê]pe", re.IGNORECASE)
_POURED: Final = re.compile(
    r"\bmlék|\bmliek|nápoj|\bdrink\b|\bmilk\b|kefír|\bkefir|podmásl|cmar|buttermilk|\bvod[ay]\b|\bwater\b", re.IGNORECASE,
)
#: Coconut milk goes by the tin, the others are no liquid.
_NOT_POURED: Final = re.compile(r"kokos|coconut|suš|powder|kondenz|condens", re.IGNORECASE)
_DRY: Final = re.compile(r"\bmouk|\bmúk|vločk|flour|\boats?\b|flakes|semolina|krupic|polent|škrob|starch", re.IGNORECASE)
_CHICKPEA: Final = re.compile(r"cizrn|cícer|chickpea|gram flour|besan", re.IGNORECASE)


def thicken_batter(meals: Iterable[PlannedMeal]) -> None:
    """Take back the liquid of a pancake batter that would be like water, in the list and in the steps, in place.

    The model wrote 600 ml of oat drink to 120 g of oat flakes (the owner, cooking, 2026-12-31). A recipe whose
    steps do not say the whole amount in one go stays: part of it may be for a sauce."""
    for meal in meals:
        if not BATTER.search(meal.name) or any(_CHICKPEA.search(ing.name) for ing in meal.ingredients):
            continue
        poured = [ing for ing in meal.ingredients if _POURED.search(ing.name) and not _NOT_POURED.search(ing.name)]
        dry = sum(ing.quantity_grams for ing in meal.ingredients if _DRY.search(ing.name) and not _POURED.search(ing.name))
        liquid = sum(ing.quantity_grams for ing in poured)
        if not dry or liquid <= _THINNEST * dry:
            continue
        steps, amounts = meal.steps, []
        for ing in poured:
            amount = max(10.0, round(ing.quantity_grams * _USUAL * dry / liquid, -1))
            steps, said = say_amount(steps, ing.name, ing.quantity_grams, amount)
            amounts.append(amount if said else 0)
        if all(amounts):
            meal.steps = steps
            for ing, amount in zip(poured, amounts, strict=True):
                ing.quantity_grams = amount
