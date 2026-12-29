"""What a single meal is, when the person asked for nothing in particular.

The week's menu has room for favourites and the model spreads them there. For
one meal at a time it did not: asked to choose, it cooked what the fridge
suggested (chicken with rice, whatever the person liked). So the pick is made
here and handed over as decided."""

import random
from collections.abc import Sequence
from typing import NamedTuple

from app.core.ages import AgeBand
from app.core.food_words import same_food
from app.models.plan_models import MealPlanRequest, TriedDish

#: How many of the single meals are one of the dishes named. The others follow
#: the kinds of food liked, or three favourites would be all somebody ever eats.
DISH_SHARE = 0.5
#: Of several meals at once, how many are picked at all. The week's menu has the
#: same third (prompts/_tastes.jinja).
PICKED_SHARE = 1 / 3


class Favourite(NamedTuple):
    name: str
    #: False: a kind of food ("Italian"), not one dish.
    is_dish: bool


def favourites_for(
    req: MealPlanRequest, slots: Sequence[str], *, instead_of: Sequence[TriedDish] = ()
) -> dict[str, Favourite]:
    """What ``slots`` (meal types) are: a favourite dish that was not
    cooked lately (``past_meals``), or a kind of food liked. One slot always gets
    one, of several about a third do. In place of a dish somebody turned down
    only a kind: of a dish nobody here knows what it is made of, and "goulash"
    after beef with mushrooms would be beef once more.
    Nothing when this request has a wish of its own, or may use
    only what is in the fridge, or is for an infant."""
    asked = req.taste_preferences or req.ingredients_to_use or req.stock_only
    if req.tastes is None or asked or req.youngest == AgeBand.BABY:
        return {}
    seen = " | ".join(req.past_meals).lower()
    turned_down = [dish.foods[0] for dish in instead_of if dish.foods]
    likes = [like for like in req.tastes.likes if not any(same_food(like, food) for food in turned_down)]
    picks: dict[str, Favourite] = {}
    for slot in dict.fromkeys(slots):
        if len(slots) > 1 and random.random() >= PICKED_SHARE:
            continue
        taken = {pick.name for pick in picks.values()}
        dishes = [
            d for d in req.tastes.dishes_for(slot) if not instead_of and d.lower() not in seen and d not in taken
        ]
        if dishes and random.random() < DISH_SHARE:
            picks[slot] = Favourite(random.choice(dishes), True)
        elif likes:
            picks[slot] = Favourite(random.choice(likes), False)
    return picks


def recent_without(recent: Sequence[str], wishes: Sequence[str]) -> list[str]:
    """The dishes not to cook again, without those somebody asks for now:
    whoever types "pizza" wants one, also the day after a pizza."""
    asked = [wish.lower() for wish in wishes]
    return [dish for dish in recent if not any(wish in dish.lower() for wish in asked)]
