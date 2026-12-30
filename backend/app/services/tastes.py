"""What a single meal is, when the person asked for nothing in particular.

The week's menu has room for favourites and the model spreads them there. For
one meal at a time it did not: asked to choose, it cooked what the fridge
suggested (chicken with rice, whatever the person liked). So the pick is made
here and handed over as decided."""

import random
import re
import unicodedata
from collections.abc import Sequence
from datetime import timedelta
from typing import Final, NamedTuple

from app.core.ages import AgeBand
from app.core.food_words import same_food, words_of
from app.models.plan_models import MealPlanRequest, Tastes, TriedDish

#: How many of the single meals are one of the dishes named. The others follow
#: the kinds of food liked, or three favourites would be all somebody ever eats.
DISH_SHARE = 0.5
#: Of several meals at once, how many are picked at all. The week's menu has the
#: same third (prompts/_tastes.jinja).
PICKED_SHARE = 1 / 3

#: A cuisine shapes several dishes of the week, not each of them (rule 4 of
#: week_outline.jinja). Any other wish ("light", "bez masa") may be about every meal.
_CUISINE: Final = re.compile(
    r"\b(?:(?:[čc]esk|slovensk|italsk|asijsk|indick|mexick|st[řr]edomo[řr]sk|[řr]eck|francouzsk|[šs]pan[ěe]lsk|thajsk|"
    r"japonsk|[čc][íi]nsk|korejsk|vietnamsk|tureck|americk)\w{1,2}|czech|slovak|italian|asian|indian|mexican|"
    r"mediterranean|greek|french|spanish|thai|japanese|chinese|korean|vietnamese|turkish|american)\b"
    r"(?: (?:kuchyn\w*|j[íi]dl\w*|klasik\w*|cuisine|food|dishes|classics))?|\bhome (?:classics|cooking)\b",
    re.IGNORECASE,
)


def is_cuisine(wish: str) -> bool:
    return _CUISINE.fullmatch(wish.strip()) is not None


def cuisines_of(req: MealPlanRequest) -> list[str]:
    """The cuisines this person likes. None for a baby, nor beside a wish that
    names one, in any words: whoever asks for Thai food this week gets that.
    "Italian" and "Italian cuisine" are one."""
    if req.tastes is None or req.youngest == AgeBand.BABY or any(_CUISINE.search(w) for w in req.taste_preferences):
        return []
    return list({like.split()[0].lower(): like for like in req.tastes.likes if is_cuisine(like)}.values())


def deal_cuisines(req: MealPlanRequest, mains: Sequence[int]) -> dict[int, str]:
    """Which of ``mains`` (numbers of lunches and dinners) come from a cuisine this
    person likes: a third of them for each, so with three of them all. Dealt
    here, because the model was asked for dishes people in Czechia cook, and to
    somebody who likes Italian and Asian food it gave goulash and schnitzel."""
    cuisines = cuisines_of(req)
    if not cuisines:
        return {}
    random.shuffle(cuisines)
    count = min(len(mains), round(len(mains) * len(cuisines) / 3))
    # In turn, so two of a kind stand apart.
    return {slot: cuisines[n % len(cuisines)] for n, slot in enumerate(sorted(random.sample(mains, count)))}


#: How long a quick meal takes at most, with its preparation (the owner's decision, Q120).
_QUICK_MINUTES: Final = {"breakfasts": 15, "lunches": 30, "dinners": 30}

#: Dishes that are not on the table in half an hour, by what their title says, in
#: Czech, Slovak and English. The model puts one on about every eighth quick day
#: although it was told the time (measured 2026-12-30: goulash, broth, shepherd's pie).
_SLOW: Final = re.compile(
    r"\b(?:gulá|perkelt|segedín|rag[uú]|ragout|svíčkov|sviečkov|(?<!miso )vývar\b|pečeně|kachn|kačic|kačac|husa\b|husí|kolen[oa]\b"
    r"|žebírk|žebra|rebr[áa]|nákyp|lasagn|lazan|musak|moussak|knedlo|rolád|španělsk\w+ ptáč|moravsk\w+ vrab|francouzsk\w+ brambor"
    r"|taj[ií]n|trhan\w+ (?:mas|vepř|hověz)|dušen\w+ hověz|sekaná\b|sekanou(?: [as]\b|$)|plněn\w+ papri|plnen\w+ papri|holub[ck]"
    r"|hrachov\w+ (?:polév|kaš)|polévka hrachov|hrachovk|kynut|kysnut|bramborov\w+ salát|zemiakov\w+ šalát"
    r"|goulash|stews?\b|stewed (?:beef|chicken|lamb|meat|mutton|pork)|casserole|pie\b|braised|slow[- ]cooked|(?<!in )(?:beef|chicken|bone) broth|gratin|(?<!no-)(?<!no )bake\b|(?:baked|jacket) potato|baked (?:pasta|ziti|macaroni)"
    r"|meatloaf|pulled (?:pork|beef|chicken)|ribs\b|sunday roast)",
    re.IGNORECASE,
)
#: Slow when made from scratch, and quick on bread or in a wrap: what was roasted is
#: bought, and a toast bakes over in ten minutes.
_SLOW_ALONE: Final = re.compile(
    r"\b(?:zapečen|zap[eé]kan|pečen\w+ (?:kuř|kur[ač]|krůt|krůtí|vepř|bravč|hověz|hovädz|jehn|brambor|zemiak|zelenin)"
    r"|roast(?:ed)? (?:whole |leg of |rack of |sweet )?(?:chicken|turkey|duck|goose|pork|lamb|potato|carrot|parsnip|root|beetroot|squash|veg))",
    re.IGNORECASE,
)
_ON_BREAD: Final = re.compile(
    r"\b(?:toas|tous|topin|tortil|quesadil|wrap|sendvi|sandwich|panini|croissant|baget|baguette|bagel|housk|rohl[ií]|chl[eé]b|chleb)", re.IGNORECASE,
)
#: And those that are more than a quarter of an hour in the morning.
_SLOW_MORNING: Final = re.compile(
    r"\b(?:rýžov\w+ kaš|ryžov\w+ kaš|rice pudding|lívan|lievan|palačin|palacin|vafl|bábov|bucht|koláč|bramborá|zemiakové plac|pečen\w+ (?:ovesn|vločk|jablk|brambor)|domácí chl"
    r"|pancake|waffle|scone|hash brown|baked (?!beans)|full (?:\w+ )?breakfast)",
    re.IGNORECASE,
)


def _plain_words(text: str) -> list[str]:
    return words_of("".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c)))


def takes_longer(title: str, minutes: int | None, wishes: Sequence[str] = ()) -> bool:
    """Whether a dish of this name cannot be ready in ``minutes`` (``minutes_for``).
    One of the ``wishes`` that names it goes first: "goulash once a week"."""
    if not minutes:
        return False
    slow = _SLOW.search(title) or (None if _ON_BREAD.search(title) else _SLOW_ALONE.search(title))
    if slow is None and minutes == _QUICK_MINUTES["breakfasts"]:
        slow = _SLOW_MORNING.search(title)
    if slow is None:
        return False
    # By the first letters: "plněné papriky" asks for "plněná paprika".
    named = [word[:4] for word in _plain_words(slow[0]) if len(word) > 2]
    return not any(all(any(said.startswith(start) for said in _plain_words(wish)) for start in named) for wish in wishes)


def minutes_for(req: MealPlanRequest, slot: str | None, day: int = 0) -> int | None:
    """How many minutes the meal ``slot`` may take ``day`` days after ``req.first_day``.
    0: any, it is a breakfast there is time for, of somebody who wants it quick on
    other days. None: they said nothing about it, or the plan has no dates."""
    quick = req.tastes.quick if req.tastes else None
    if quick is None or req.first_day is None or slot is None or req.youngest == AgeBand.BABY:
        return None
    weekday = (req.first_day + timedelta(days=day)).isoweekday()
    lists = Tastes.lists_for(slot)
    for name in lists:
        if weekday in getattr(quick, name):
            return _QUICK_MINUTES[name]
    return 0 if lists == ("breakfasts",) and quick.breakfasts else None


#: "Jídla jako z restaurace", "restaurant-style dishes".
_RESTAURANT: Final = re.compile(r"\b(?:restaura|reštaur|gourmet)", re.IGNORECASE)


def eats_as_in_a_restaurant(req: MealPlanRequest) -> bool:
    """Read here, because as one of the likes it changed nothing: next to a rule that
    asks for what people cook at home, the menu was goulash and schnitzel with it as
    without it (measured 2026-12-30)."""
    return req.tastes is not None and req.youngest != AgeBand.BABY and any(map(_RESTAURANT.search, req.tastes.likes))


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
