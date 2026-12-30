"""Single source of truth for the user-facing meal-slot taxonomy.

Mirror: ``frontend/src/constants/mealTypes.ts`` — keep the two files in sync by hand.
"""

from __future__ import annotations

from enum import StrEnum
from typing import Final


class MealType(StrEnum):
    # StrEnum (Python 3.11+) makes ``str(MealType.SNACK) == "snack"`` and lets
    # SQLAlchemy/JSON serialize instances to their raw values without having to
    # touch ``.value`` at every call site.
    #
    # A plain breakfast, lunch or dinner leaves sweet or savory, light or
    # filling, hot or cold to the plan. They are also what the first plans
    # stored, before the finer slots existed.
    BREAKFAST = "breakfast"
    SWEET_BREAKFAST = "sweet_breakfast"
    SAVORY_BREAKFAST = "savory_breakfast"
    BRUNCH = "brunch"
    SNACK = "snack"
    SOUP = "soup"
    LUNCH = "lunch"
    LIGHT_LUNCH = "light_lunch"
    MAIN_COURSE = "main_course"
    SIDE_DISH = "side_dish"
    DINNER = "dinner"
    HOT_DINNER = "hot_dinner"
    COLD_DINNER = "cold_dinner"
    DESSERT = "dessert"


#: What so many meals a day are, for somebody who chose no kinds (mirrored in the
#: frontend's mealTypes.ts, whose form says so). Said here, because whatever goes by the kind of a meal (a cuisine
#: for the dinners, a quick breakfast) passed over everybody who had not chosen.
DAY_OF: Final[tuple[tuple[MealType, ...], ...]] = (
    (MealType.DINNER,),
    (MealType.LUNCH, MealType.DINNER),
    (MealType.BREAKFAST, MealType.LUNCH, MealType.DINNER),
    (MealType.BREAKFAST, MealType.LUNCH, MealType.SNACK, MealType.DINNER),
    (MealType.BREAKFAST, MealType.SNACK, MealType.LUNCH, MealType.SNACK, MealType.DINNER),
    (MealType.BREAKFAST, MealType.SNACK, MealType.LUNCH, MealType.SNACK, MealType.DINNER, MealType.DESSERT),
)

#: The lunches and dinners that are a whole meal of their own.
MAIN_MEALS: Final = frozenset({
    MealType.LUNCH, MealType.LIGHT_LUNCH, MealType.MAIN_COURSE, MealType.DINNER, MealType.HOT_DINNER,
})
