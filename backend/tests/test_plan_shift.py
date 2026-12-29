"""Moving a meal to the next day of its kind (app.services.plan_shift)."""

import random
from itertools import permutations

import pytest

from app.core.meal_types import MealType
from app.models.plan_models import (
    IngredientAmount,
    LeftoverRef,
    MealPlanResponse,
    PlannedMeal,
    SingleDayResponse,
)
from app.services.leftovers import validate_leftover_graph
from app.services.plan_shift import (
    CannotMoveError,
    Position,
    move_later,
    place_for,
    rearranged,
    slots_of,
)

_TYPES = {
    "B": MealType.SAVORY_BREAKFAST, "S": MealType.SNACK, "L": MealType.LIGHT_LUNCH,
    "O": MealType.SOUP, "E": MealType.DESSERT, "M": MealType.MAIN_COURSE, "D": MealType.HOT_DINNER, "C": MealType.COLD_DINNER,
}


def _plan(*days: str) -> MealPlanResponse:
    """"B M D<1.2": a breakfast, a main course and a dinner of leftovers of day 1's second meal."""
    built = []
    for d, day in enumerate(days, start=1):
        meals = []
        for word in day.split():
            letter, _, ref = word.partition("<")
            link = [int(x) - 1 for x in ref.split(".")] if ref else None
            meals.append(PlannedMeal(
                name=f"{letter}{d}", meal_type=_TYPES[letter], steps=["Cook"],
                ingredients=[] if link else [IngredientAmount(name="rice", quantity_grams=100)],
                leftover_of=LeftoverRef(day_index=link[0], meal_index=link[1]) if link else None,
            ))
        built.append(SingleDayResponse(meals=meals))
    return MealPlanResponse(plan_id=1, days=built, shopping_list=[])


def _after(plan: MealPlanResponse, day: int, meal: int, cooked: set[Position] | None = None, today: int = 1) -> list[str]:
    done = {(d - 1, m - 1) for d, m in cooked or set()}
    days = rearranged(plan, move_later(plan, (day - 1, meal - 1), done, today - 1))
    assert validate_leftover_graph(plan.model_copy(update={"days": days})) == []
    return [" ".join(m.name for m in d.meals) for d in days]


@pytest.mark.parametrize(("days", "move", "after"), [
    # Every dinner a day later, breakfasts and lunches where they were.
    (["B M D", "B M D", "B M D"], (1, 3), ["B1 M1", "B2 M2 D1", "B3 M3 D2", "D3"]),
    (["B M D", "B M D", "B M D"], (2, 3), ["B1 M1 D1", "B2 M2", "B3 M3 D2", "D3"]),
    (["B M D", "B M D"], (2, 3), ["B1 M1 D1", "B2 M2", "D2"]),
    # Lunch: the day keeps its dinner.
    (["B M D", "B M D"], (1, 2), ["B1 D1", "B2 M1 D2", "M2"]),
    # Leftovers come with their dinner, and the lunch in their new place moves too.
    (["M D", "M<1.2 D", "M D"], (1, 2), ["M1", "D1", "M2 D2", "M3 D3"]),
    (["M D", "M<1.2 D", "M<2.2 D"], (1, 2), ["M1", "D1", "M2 D2", "M3 D3"]),
    (["M D", "M D<1.2", "M D"], (1, 2), ["M1", "M2 D1", "M3 D2", "D3"]),
    # Leftovers of a dinner that stays are in nobody's way: they would wait too long.
    (["M D", "M D", "M<2.2 D", "M D"], (2, 1), ["M1 D1", "D2", "M3 D3", "M2 D4", "M4"]),
    # Nobody has dinner at home on day 2.
    (["M D", "M", "M D"], (1, 2), ["M1", "M2", "M3 D1", "D3"]),
    # Two main courses a day are lunch and dinner, whatever the next day calls them.
    (["L M", "M D"], (1, 2), ["L1", "M2 M1", "D2"]),
    (["M M", "M M"], (1, 2), ["M1", "M2 M1", "M2"]),
    (["D", "C"], (1, 1), ["", "D1", "C2"]),
])
def test_where_the_meals_go(days: list[str], move: Position, after: list[str]) -> None:
    assert _after(_plan(*days), *move) == after


@pytest.mark.parametrize("days, letter, place", [
    # The lunch that day 2 lacks, whatever main meal is picked for it.
    (["B M D", "B D"], "L", (1, "3 lunch 1")),
    (["B M D", "B D"], "M", (1, "3 lunch 1")),
    # A main course beside a lunch is dinner.
    (["B M D", "B L"], "M", (2, "5 dinner 1")),
    # The snack of this plan is a morning one.
    (["B S M D", "B M D"], "S", (1, "2 snack 1")),
    (["B M D", "B M D"], "S", (2, "4 snack 1")),
    (["M D", "M D"], "L", (1, "3 lunch 2")),
    (["M D", ""], "B", (0, "1 breakfast 1")),
])
def test_where_a_new_meal_goes(days: list[str], letter: str, place: tuple[int, str]) -> None:
    assert place_for(_plan(*days), 1, _TYPES[letter]) == place


@pytest.mark.parametrize("day", ["O M D E", "B S M D", "B O M E D", "M D S", "M D"])
def test_a_day_the_plan_gets_is_eaten_in_the_order_of_the_others(day: str) -> None:
    # Soup before the main course and dessert after dinner, whichever moved first.
    words = day.split()
    for order in permutations(f"{w}2" for w in words):
        plan = _plan(day, day)
        for name in order:
            at = next((d, m) for d, it in enumerate(plan.days) for m, meal in enumerate(it.meals) if meal.name == name)
            plan = plan.model_copy(update={"days": rearranged(plan, move_later(plan, at, set()))})
        assert [[m.name for m in it.meals] for it in plan.days] == [[f"{w}1" for w in words], [], [f"{w}2" for w in words]]


def test_a_cooked_meal_stays_on_its_day() -> None:
    assert _after(_plan("M D", "M D", "M D"), 1, 2, cooked={(2, 2)}) == ["M1", "M2 D2", "M3 D1", "D3"]
    # Its leftovers eaten, the source was cooked, whether or not somebody said so.
    assert _after(_plan("M D", "M D", "M<2.2 D"), 1, 2, cooked={(3, 1)}) == ["M1", "M2 D2", "M3 D1", "D3"]


def test_a_meal_of_a_past_day_waits_for_today() -> None:
    plan = _plan("D", "D", "D", "D")
    # Yesterday's own dinner is over too, and nobody asked for it.
    assert _after(plan, 1, 1, today=3) == ["", "D2", "D1", "D3", "D4"]
    assert _after(plan, 1, 1, cooked={(2, 1)}, today=3) == ["", "D2", "D1", "D3", "D4"]
    # Its leftovers go with it and are not in its way.
    assert _after(_plan("M", "M<1.1", "M", "M"), 1, 1, today=3) == ["", "", "M1", "M2", "M3", "M4"]


@pytest.mark.parametrize(("days", "move", "cooked"), [
    (["M D", "M<1.2 D"], (2, 1), set()),  # leftovers go where their source goes
    (["M D", "M D"], (1, 2), {(1, 2)}),
    (["M D", "M<1.2 D"], (1, 2), {(2, 1)}),  # its leftovers are eaten
    (["D"] * 14, (3, 1), set()),
])
def test_what_cannot_move(days: list[str], move: Position, cooked: set[Position]) -> None:
    with pytest.raises(CannotMoveError):
        _after(_plan(*days), *move, cooked=cooked)


def test_nothing_is_lost_or_early_in_any_plan() -> None:
    rng = random.Random(7)
    for _ in range(3000):
        days: list[list[str]] = []
        for d in range(rng.randint(1, 7)):
            day = [w for w in rng.choice(["B M D", "B L M", "B S M D", "D", "M", "M M", "B M C", "B"]).split()]
            for i in range(len(day)):
                back = [(e, j) for e in range(max(0, d - 2), d) for j, w in enumerate(days[e]) if "<" not in w and w != "B"]
                if day[i] in "MLDC" and back and rng.random() < 0.3:
                    e, j = rng.choice(back)
                    day[i] += f"<{e + 1}.{j + 1}"
            days.append(day)
        plan = _plan(*map(" ".join, days))
        cooked = {(d, m) for d, day in enumerate(days) for m in range(len(day)) if rng.random() < 0.15}
        move = rng.choice([(d, m) for d, day in enumerate(days) for m in range(len(day))])
        today = rng.randint(0, len(days) - 1)
        try:
            to = move_later(plan, move, cooked, today)
        except CannotMoveError:
            source_eaten = any(days[d][m].endswith(f"<{move[0] + 1}.{move[1] + 1}") for d, m in cooked)
            assert move in cooked or "<" in days[move[0]][move[1]] or source_eaten
            continue
        assert len(set(to.values())) == len(to) == sum(map(len, days))
        assert to[move][0] >= max(move[0] + 1, today)
        assert all(new[0] >= old[0] for old, new in to.items())
        assert all(to[p][0] == p[0] for p in cooked)
        after = plan.model_copy(update={"days": rearranged(plan, to)})
        assert validate_leftover_graph(after) == []
        # A dinner stays a dinner, whatever is left beside it: the next move counts on it.
        before, now = slots_of(plan), slots_of(after)
        assert all(now[new] == before[old] for old, new in to.items())
        assert [now[p] for p in sorted(now)] == [k for _, k in sorted((p[0], k) for p, k in now.items())]
        for old, new in to.items():
            ref = plan.days[old[0]].meals[old[1]].leftover_of
            if ref is not None:
                assert new[0] - to[ref.day_index, ref.meal_index][0] == old[0] - ref.day_index
