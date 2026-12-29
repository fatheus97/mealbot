"""Not cooking a meal on its day: it moves to the next day that has a meal of its
kind, what stood there moves on, and the last one gets a day at the end. The food
is bought, so nothing is dropped, and the order stays as it was planned.

Pure: positions in, positions out. The caller stores them.
"""

from collections.abc import Collection, Mapping
from typing import Final

from app.core.meal_types import MAIN_MEALS, MealType
from app.models.plan_models import LeftoverRef, MealPlanResponse, SingleDayResponse

#: 0-based day and meal, as in MealPlanResponse.days (not MealEntry's 1-based).
type Position = tuple[int, int]

#: A plan is made for 7 days at most. Each move can add one, and somebody who
#: moves this often wants another plan.
MAX_PLAN_DAYS: Final = 14

#: Meals are added one by one, so somebody has to say stop.
MAX_MEALS_A_DAY: Final = 10

_BREAKFASTS: Final = frozenset({
    MealType.BREAKFAST, MealType.SWEET_BREAKFAST, MealType.SAVORY_BREAKFAST, MealType.BRUNCH,
})
_DINNERS: Final = frozenset({MealType.DINNER, MealType.HOT_DINNER, MealType.COLD_DINNER})
# When a kind no other day of the plan has is eaten, in the numbers of slots_of.
_USUAL: Final = {"breakfast": 1, "soup": 2, "lunch": 3, "side_dish": 3, "snack": 4, "dinner": 5, "dessert": 6}


class CannotMoveError(Exception):
    """The meal is cooked or a leftover, or the plan would get too long."""


def slots_of(plan: MealPlanResponse) -> dict[Position, str]:
    """Which meals of two days stand for each other, as text that sorts in the
    order they are eaten: "1 breakfast 1", "3 lunch 1", "5 dinner 1".

    A main course is dinner when another main meal comes before it, or else
    lunch. A second meal of one kind on a day is a kind of its own. A soup, a
    snack or a dessert goes after the meal it follows on the fullest day that
    has one. Kept from the first move on (day_slot): alone on its day a meal no
    longer shows any of this."""
    kinds: dict[Position, str] = {}
    beside: dict[str, tuple[int, int]] = {}  # of a soup, snack or dessert: size of the day, its number there
    for d, day in enumerate(plan.days):
        mains = [i for i, meal in enumerate(day.meals) if meal.meal_type in MAIN_MEALS | _DINNERS]
        numbers: dict[int, int] = {i: 1 for i, meal in enumerate(day.meals) if meal.meal_type in _BREAKFASTS}
        for i in mains:
            last_of_more = len(mains) > 1 and i == mains[-1]
            numbers[i] = 5 if day.meals[i].meal_type in _DINNERS or last_of_more else 3
        names: list[str] = []
        for i, meal in enumerate(day.meals):
            name = {1: "breakfast", 3: "lunch", 5: "dinner"}.get(numbers.get(i, 0), meal.meal_type.value)
            names.append(name)
            kinds[d, i] = f"{name} {names.count(name)}"
            if i not in numbers:
                before = [n + 1 for j, n in numbers.items() if j < i]
                after = [n - 1 for j, n in numbers.items() if j > i]
                number = max(before) if before else min(after, default=2)
                beside[kinds[d, i]] = max(beside.get(kinds[d, i], (0, 0)), (len(day.meals), number))
            else:
                beside[kinds[d, i]] = (0, numbers[i])
    return {
        (d, i): plan.days[d].meals[i].day_slot or f"{beside[kind][1]} {kind}" for (d, i), kind in kinds.items()
    }


def move_later(
    plan: MealPlanResponse, meal: Position, cooked: Collection[Position], today: int = 0,
) -> dict[Position, Position]:
    """Where every meal of the plan stands once ``meal`` waits for the next day
    of its kind, from ``today`` on when its own day is over.

    * A day planned without such a meal is passed over: nobody eats at home then.
    * Leftovers follow their source at the same distance, so they never wait
      longer in the fridge than planned. The meal in their new place moves on.
    * A cooked meal stays, and so does one whose leftovers are eaten.
    """
    kind = slots_of(plan)
    source = {
        (d, m): (it.leftover_of.day_index, it.leftover_of.meal_index)
        for d, day in enumerate(plan.days) for m, it in enumerate(day.meals) if it.leftover_of is not None
    }
    done = {*cooked, *(source[p] for p in cooked if p in source)}
    if meal in done or meal in source:
        raise CannotMoveError
    slot = {(p[0], k): p[1] for p, k in kind.items()}
    at = {p: p[0] for p in kind}
    moved: set[Position] = set()

    def there(day: int, p: Position) -> list[Position]:
        return [q for q in kind if q != p and at[q] == day and kind[q] == kind[p]]

    def leaves(q: Position) -> bool:
        """Makes room: an ordinary meal, or leftovers about to follow their source."""
        return q not in done and (q not in source or (source[q] in moved and q not in moved))

    def nobody_eats(day: int, p: Position) -> bool:
        return day < len(plan.days) and not plan.days[day].added and (day, kind[p]) not in slot

    def put(p: Position, day: int) -> None:
        if day >= MAX_PLAN_DAYS:
            raise CannotMoveError
        in_the_way = [q for q in there(day, p) if q not in done and q not in source]
        at[p] = day
        for q in in_the_way:
            push(q)
        for q in [q for q, s in source.items() if s == p and q not in done]:
            moved.add(q)
            put(q, day + q[0] - p[0])

    def push(p: Position, earliest: int = 0) -> None:
        moved.add(p)
        day = max(at[p] + 1, earliest)
        while nobody_eats(day, p) or not all(leaves(q) for q in there(day, p)):
            day += 1
        put(p, day)

    push(meal, today)

    def place(p: Position) -> tuple[float, str, Position]:
        """Its place in the day: its own, that of the meal that made room, or
        before the first one that is eaten later."""
        if at[p] == p[0]:
            return p[1], kind[p], p
        later = [i for (d, k), i in slot.items() if d == at[p] and k > kind[p]]
        return slot.get((at[p], kind[p]), min(later, default=len(kind)) - 0.5), kind[p], p

    ordered = sorted(kind, key=lambda p: (at[p], place(p)))
    return {p: (at[p], sum(at[q] == at[p] for q in ordered[:i])) for i, p in enumerate(ordered)}


def place_for(plan: MealPlanResponse, day: int, meal_type: MealType) -> tuple[int, str]:
    """Where in its day a new meal goes, and its slot (slots_of): one that other
    days have and this one lacks, such as the lunch a move took away."""
    slots = slots_of(plan)
    here = [slots[day, i] for i in range(len(plan.days[day].meals))]
    kinds = [slot.split()[1] for slot in here]
    if meal_type in _BREAKFASTS:
        kind = "breakfast"
    elif meal_type in _DINNERS or (meal_type == MealType.MAIN_COURSE and "lunch" in kinds and "dinner" not in kinds):
        kind = "dinner"
    else:
        kind = "lunch" if meal_type in MAIN_MEALS else meal_type.value
    lacking = sorted(slot for slot in {*slots.values()} - {*here} if slot.split()[1] == kind)
    slot = lacking[0] if lacking else f"{_USUAL.get(kind, 4)} {kind} {kinds.count(kind) + 1}"
    return next((i for i, other in enumerate(here) if other > slot), len(here)), slot


def rearranged(plan: MealPlanResponse, to: Mapping[Position, Position]) -> list[SingleDayResponse]:
    """The plan's days with every meal in its new place and the leftovers
    pointing at the new place of their source. A day can be left empty."""
    kind = slots_of(plan)
    days = [SingleDayResponse(meals=[], added=day.added) for day in plan.days]
    days += [SingleDayResponse(meals=[], added=True) for _ in range(len(days), 1 + max(d for d, _m in to.values()))]
    for old in sorted(to, key=lambda p: to[p]):
        meal = plan.days[old[0]].meals[old[1]].model_copy(update={"day_slot": kind[old]})
        if (ref := meal.leftover_of) is not None:
            day, index = to[ref.day_index, ref.meal_index]
            meal.leftover_of = LeftoverRef(day_index=day, meal_index=index, storage=ref.storage)
        days[to[old][0]].meals.append(meal)
    return days
