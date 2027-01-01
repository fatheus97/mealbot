from collections import defaultdict
from collections.abc import Mapping

from app.core.food_key import (
    does_as_well,
    food_key,
    is_always_at_home,
    is_water,
    line_key,
    place_on_line,
)
from app.core.tins import Tin, tin_of
from app.models.plan_models import (
    IngredientAmount,
    PlannedMeal,
    ShoppingListItem,
    SingleDayResponse,
    StockItemDTO,
)


def compute_shopping_list_from_plan(
    days: list[SingleDayResponse],
    initial_fridge: list[StockItemDTO],
    staples: frozenset[str] | None = None,
    include_spices: bool = True,
) -> list[ShoppingListItem]:
    """
    Compute how much needs to be bought for the whole plan, based on:
    - total required grams from all meals,
    - initial fridge state before planning.

    Any ingredient that is fully covered by the fridge will not appear
    in the shopping list.

    One line per food_key: the recipes' spellings of one food are added up,
    and its line is named as the fridge names it, else by the spelling most of
    it is needed under. Water is never on the list.

    ``staples`` are the names of what the user "always has" (salt, oil, flour…),
    matched by food_key too. They are excluded exactly like spices — dropped before
    aggregation so they never reach the list — because the result is frozen into
    ``response_json`` and never recomputed on read. Passed in (rather than read
    from a global) so the exclusion is applied per-user at generation time and
    older plans, whose lists were already frozen, are never retroactively changed.

    ``include_spices`` is the user's "Include spices in shopping list" preference,
    honored HERE deterministically rather than trusting the LLM's ``is_spice``
    tagging. A spice (is_spice=true) is dropped ONLY when include_spices is off.
    When it's on, spices stay on the list even if the model mistakenly tagged one
    is_spice=true — so the preference can't be silently broken by a bad tag. (The
    prompt is also branched on include_spices, but that alone is prompt-compliance;
    this is the guarantee.)
    """
    staple_keys = {food_key(name) for name in staples or ()}
    # Required grams per food over all days and meals, by the recipes' spelling
    required: dict[str, dict[str, float]] = {}
    # Canonical (English) key per aggregated ingredient, so the shopping list can
    # be shown in pieces. Deliberately FIRST-WINS and dropped on disagreement:
    # two meals that name the same food but disagree on what it is
    # mean we cannot trust either, and showing a confident wrong piece count is
    # worse than showing grams.
    canonical: dict[str, str | None] = {}
    canonical_conflict: set[str] = set()
    # The tin each spelling of a food comes in (None: not tinned), with its English name.
    tins: dict[str, dict[Tin | None, str | None]] = {}
    for day in days:
        for meal in day.meals:
            # A leftover's food was bought as part of its source meal (which was
            # cooked in a larger batch), so counting its ingredients here would
            # buy the same food twice. THE double-buy guard: the result is frozen
            # into response_json and every read replays it rather than
            # recomputing, so a miss here is permanent for that plan.
            #
            # Belt-and-braces with PlannedMeal's validator, which already forbids
            # a leftover from carrying ingredients — don't rely on the list merely
            # happening to be empty.
            if meal.is_leftover:
                continue
            for ing in meal.ingredients:
                if ing.is_spice and not include_spices:
                    # Seasoning, and the user asked to keep spices OFF the list.
                    continue
                if meal.from_home and is_always_at_home(ing.name, ing.name_en, ing.quantity_grams):
                    # Cooked before anybody goes shopping: nothing to buy a pinch of
                    # cumin for, and the hint at the switch says spices are assumed.
                    continue
                key = food_key(ing.name)
                if not staple_keys.isdisjoint((key, *does_as_well(key))) or is_water(ing.name, ing.name_en):
                    # A user "always have" staple or what it does for, or water: never on the list.
                    continue
                spellings = required.setdefault(key, defaultdict(float))
                spellings[ing.name.lower()] += ing.quantity_grams
                tins.setdefault(key, {})[tin_of(ing.name, ing.name_en)] = ing.name_en
                if key in canonical:
                    if canonical[key] != ing.canonical_name:
                        canonical_conflict.add(key)
                else:
                    canonical[key] = ing.canonical_name

    # Initial fridge amounts
    available: dict[str, float] = {}
    pretty_name: dict[str, str] = {}
    for item in initial_fridge:
        key = food_key(item.name)
        available[key] = available.get(key, 0.0) + item.quantity_grams
        # remember original casing
        pretty_name.setdefault(key, item.name)

    # Compute what we actually need to buy. ShoppingListItem, not
    # IngredientAmount: `missing` is a SUM across every meal, so the per-meal
    # sanity cap must not apply to it (see ShoppingListItem's docstring — a
    # capped aggregate would make the stored plan permanently unopenable, not
    # just fail here). Normal validating construction is correct now that the
    # type carries the right bounds.
    stand_ins = _stand_ins({key: sum(spellings.values()) for key, spellings in required.items()}, available)
    shopping: list[ShoppingListItem] = []
    for key, spellings in required.items():
        have = available.get(key, 0.0)
        missing = sum(spellings.values()) - have - sum(grams for asked, _, grams in stand_ins if asked == key)
        if missing > 1e-6:
            shopping.append(
                ShoppingListItem(
                    name=pretty_name.get(key) or max(spellings, key=lambda name: spellings[name]),
                    quantity_grams=missing,
                    canonical_name=None if key in canonical_conflict else canonical.get(key),
                    # Of a tinned food, and only when every meal means the tin.
                    name_en=next((en for tin, en in tins[key].items() if tin and len(tins[key]) == 1), None),
                )
            )

    return _on_one_line(shopping)


def _on_one_line(items: list[ShoppingListItem]) -> list[ShoppingListItem]:
    """What is bought once stands on the list once (food_key.line_key), under the name that does for the rest."""
    lines: dict[str, ShoppingListItem] = {}
    for item in items:
        key = line_key(item.name)
        if (other := lines.get(key)) is not None:
            first = min(other, item, key=lambda one: place_on_line(one.name))
            item = first.model_copy(update={"quantity_grams": other.quantity_grams + item.quantity_grams})
        lines[key] = item
    return list(lines.values())


def _stand_ins(needs: Mapping[str, float], has: Mapping[str, float]) -> list[tuple[str, str, float]]:
    """(food asked for, food taken instead, grams), by food_key: what ``has``
    holds beyond what is needed by name stands in for a food there is too little
    of (food_key.does_as_well), as the cook will use it."""
    spare = {key: have - needs.get(key, 0.0) for key, have in has.items()}
    found: list[tuple[str, str, float]] = []
    for key, need in needs.items():
        missing = need - has.get(key, 0.0)
        for other in does_as_well(key):
            taken = min(missing, spare.get(other, 0.0))
            if taken > 0:
                missing -= taken
                spare[other] -= taken
                found.append((key, other, taken))
    return found


def subtract_used_from_fridge(
    fridge: list[StockItemDTO],
    meals: list[PlannedMeal],
) -> list[StockItemDTO]:
    """
    Subtract the amounts of fridge ingredients used in the given meals.

    We only subtract ingredients that are explicitly listed in
    uses_existing_ingredients for each meal. Matched by food_key, as confirm
    takes the food (allocate_fifo).
    """
    # Aggregate how much of each fridge ingredient was used
    used_grams: defaultdict[str, float] = defaultdict(float)

    for meal in meals:
        # Same reason as compute_shopping_list_from_plan: a leftover consumes
        # nothing beyond its source. This function drives the SIMULATED fridge
        # that generation walks forward day by day, so counting a leftover here
        # would make day N+1's prompt see a fridge emptier than reality and plan
        # around food that was never actually eaten.
        if meal.is_leftover:
            continue
        for ing in meal.ingredients:
            if ing.is_spice:
                continue
            used_grams[food_key(ing.name)] += ing.quantity_grams

    available: defaultdict[str, float] = defaultdict(float)
    for item in fridge:
        available[food_key(item.name)] += item.quantity_grams
    for _, other, grams in _stand_ins(used_grams, available):
        used_grams[other] += grams

    new_fridge: list[StockItemDTO] = []
    for item in fridge:
        key = food_key(item.name)
        # Two rows of one food share what was used, rather than each losing it all.
        taken = min(item.quantity_grams, used_grams[key])
        used_grams[key] -= taken
        remaining = item.quantity_grams - taken
        if remaining > 0:
            new_fridge.append(item.model_copy(update={"quantity_grams": remaining}))

    return new_fridge


def merge_shopping_lists(items: list[IngredientAmount]) -> list[IngredientAmount]:
    """
    Merge shopping list entries with the same ingredient name by summing grams.
    """
    totals: dict[str, float] = {}

    for ing in items:
        if ing.is_spice:
            continue
        key = ing.name.lower()
        totals[key] = totals.get(key, 0.0) + ing.quantity_grams

    merged: list[IngredientAmount] = []
    for key, qty in totals.items():
        # Keep the original name capitalization from the first occurrence
        # (simple heuristic: use key as-is; or store name mapping if you prefer).
        merged.append(IngredientAmount(name=key, quantity_grams=qty))

    return merged
