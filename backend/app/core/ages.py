"""What age the youngest at the table is, as far as the food depends on it.

The rules and where they come from: docs/who-we-cook-for.md, "Age".
"""

from collections.abc import Container
from datetime import date
from enum import StrEnum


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


def youngest_of(bands: Container[AgeBand | None]) -> AgeBand | None:
    return next((band for band in AgeBand if band in bands), None)
