"""What age the youngest at the table is, as far as the food depends on it, and
how much a child eats.

The rules and where they come from: docs/who-we-cook-for.md, "Age" and "Portions".
"""

from collections.abc import Container
from datetime import date
from enum import StrEnum
from math import ceil


class AgeBand(StrEnum):
    """From the youngest up. The younger, the stricter: what one band refuses,
    every band before it refuses too, so the youngest child decides for the table.
    From 16 years on there is none."""

    BABY = "6_11_months"
    ONE = "1_year"
    TWO = "2_years"
    THREE_AND_FOUR = "3_4_years"
    SCHOOL = "5_15_years"


#: From the first birthday to the third: no ham and the like, nothing hot.
UNDER_THREE = frozenset({AgeBand.ONE, AgeBand.TWO})
#: From the first birthday to the fifth.
SMALL_CHILD = UNDER_THREE | {AgeBand.THREE_AND_FOUR}

#: The months at which a band ends. From 16 years on nothing is left out for the age.
_UNTIL = {
    AgeBand.BABY: 12, AgeBand.ONE: 24, AgeBand.TWO: 36, AgeBand.THREE_AND_FOUR: 60, AgeBand.SCHOOL: 16 * 12,
}


def months_old(born: date, today: date) -> int:
    """Whole months, counted from the LAST day of the month of birth, the only
    part of it that is known (as frontend/src/utils/personAge.ts). From the
    first, a child born on the 31st would lose the honey rule a month early."""
    return max(0, (today.year - born.year) * 12 + today.month - born.month - 1)


def age_band(born: date | None, today: date) -> AgeBand | None:
    """None for somebody whose age changes nothing. Under six months it is BABY
    too, although nobody can plan for one that young (health_consent)."""
    if born is None:
        return None
    months = months_old(born, today)
    return next((band for band, end in _UNTIL.items() if months < end), None)


#: How much a child eats beside a grown-up, by the months at which an age ends: the energy recommended for a day,
#: the mean of boys and girls over that of men and women (2,250 kcal). Public Health England, "Government Dietary
#: Recommendations", 2016, tables 1 and 2. It starts at one year; under one a baby gets a few spoons from the others'.
_GROWN_UP_KCAL = (2500 + 2000) / 2
_PORTIONS = (
    (12, 0.0),
    (24, (765 + 717) / 2 / _GROWN_UP_KCAL),
    (48, (1088 + 1004) / 2 / _GROWN_UP_KCAL),
    (84, (1482 + 1378) / 2 / _GROWN_UP_KCAL),
    (132, (1817 + 1703) / 2 / _GROWN_UP_KCAL),
)


def portion(born: date | None, today: date) -> float:
    """What somebody eats of a dish, as a part of a grown-up's portion."""
    months = None if born is None else months_old(born, today)
    return next((round(part, 2) for end, part in _PORTIONS if months is not None and months < end), 1.0)


def whole_portions(portions: float) -> int:
    """To the nearest, unless that is over a fifth too little: two grown-ups and a
    one-year-old (2.33) are cooked for as two, one grown-up with that child as two."""
    return max(1, int(portions + 0.5), ceil(round(portions * 0.8, 2)))


def people_to_cook_for(portions: float) -> int:
    """As frontend/src/hooks/useEaterChoice.ts counts it."""
    return min(10, whole_portions(portions))


def youngest_of(bands: Container[AgeBand | None]) -> AgeBand | None:
    return next((band for band in AgeBand if band in bands), None)
