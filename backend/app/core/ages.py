"""What age the youngest at the table is, as far as the food depends on it.

The rules and where they come from: docs/who-we-cook-for.md, "Age".
"""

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
