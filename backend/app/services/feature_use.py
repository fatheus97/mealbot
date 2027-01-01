"""Which buttons of the app people use, as daily totals: what nobody taps can go, what they like can grow.

A button carries its name in the page (``data-used``) and the app sends the names it
collected (frontend/src/utils/featureUse.ts). They are kept next to the counts of our
rules, as "used.swap", or "ours.swap" for the admin and the accounts we let in for free,
whose taps are mostly tests. Totals only, never who or when in the day.
"""

from collections import Counter
from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta
from typing import Final

from sqlalchemy import func, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.admin_schemas import FeatureUseResponse, FeatureUseRow
from app.models.db_models import RuleCount
from app.services.rule_counts import save_rule_counts

REPORT_DAYS: Final = 30

#: Name in the page, the screen it is on, what it does. The CI job "locale parity" compares
#: the names with the web code. At most 25 letters: RuleCount keeps 30.
FEATURES: Final[dict[str, tuple[str, str]]] = {
    "new_plan": ("New", "Make a plan"),
    "cook_now": ("New", "Cook now"),
    "own_days": ("New", "Other meals on some days"),
    "only_from_home": ("New", "Only from what is at home"),
    "home_meals": ("New", "Some meals only from what is at home"),
    "draft_again": ("New plan", "Make it again"),
    "lock": ("New plan", "Keep this meal"),
    "confirm_plan": ("New plan", "Confirm the plan"),
    "cook_mode": ("Recipe", "Start cooking"),
    "timer": ("Recipe", "Timer"),
    "cooked": ("Recipe", "Cooked"),
    "rest": ("Recipe", "Something is left"),
    "favourite": ("Recipe", "Heart"),
    "swap": ("Recipe", "Not in the mood for it"),
    "missing": ("Recipe", "Something is missing"),
    "move_meal": ("Recipe", "Not cooking today"),
    "edit_recipe": ("Recipe", "Edit"),
    "add_meal": ("Plan", "Add a meal"),
    "finish_plan": ("Plan", "Finish the plan"),
    "repeat_plan": ("Plans", "Repeat"),
    "calendar": ("Plans", "Calendar"),
    "cookbook": ("Plans", "Cookbook"),
    "copy_recipe": ("Cookbook", "Copy the recipe"),
    "fridge_add": ("Fridge", "Add a food"),
    "scan": ("Fridge", "Scan a receipt"),
    "scan_clipboard": ("Fridge", "Scan from the clipboard"),
    "opened": ("Fridge", "The pack is open"),
    "use_soon": ("Fridge", "Use soon"),
    "use_up": ("Fridge", "Use it in the new plan"),
    "start_fresh": ("Fridge", "Start fresh"),
    "tick": ("Shopping", "Tick a food off"),
    "bought_all": ("Shopping", "All bought"),
    "list_to_fridge": ("Shopping", "Put into the fridge"),
    "list_copy": ("Shopping", "Copy the list"),
    "list_share": ("Shopping", "Share the list"),
    "nutrition": ("Settings", "Show nutrition"),
    "phone_health": ("Settings", "Save to the phone's health app"),
    "health_import": ("Settings", "Import past meals to the health app"),
    "staples": ("Settings", "Add a food that is always at home"),
    "add_person": ("Settings", "Add a person we cook for"),
    "invite": ("Settings", "Invite into the household"),
    "data_export": ("Settings", "Download my data"),
    "feedback": ("Everywhere", "Feedback bubble"),
}


async def count_features(session: AsyncSession, names: Iterable[str], *, ours: bool) -> None:
    """Add them to today's totals. A name that is not ours is left out: an app open since
    before a change may still send one. Commits, and never raises."""
    who = "ours" if ours else "used"
    await save_rule_counts(session, Counter(f"{who}.{name}" for name in names if name in FEATURES))


async def feature_report(session: AsyncSession, today: date | None = None) -> FeatureUseResponse:
    """Every button with its taps of the last 30 UTC days, those of customers first. One nobody
    tapped is there with a zero, which is the point."""
    since = (today or datetime.now(UTC).date()) - timedelta(days=REPORT_DAYS - 1)
    counted = or_(col(RuleCount.rule).startswith("used.", autoescape=True), col(RuleCount.rule).startswith("ours.", autoescape=True))
    first = (await session.execute(select(func.min(col(RuleCount.day))).where(counted))).scalar_one()
    sums = await session.execute(
        select(col(RuleCount.rule), func.sum(col(RuleCount.count))).where(counted, col(RuleCount.day) >= since).group_by(col(RuleCount.rule))
    )
    taps = {rule: int(count) for rule, count in sums}
    rows = [
        FeatureUseRow(screen=screen, label=label, customers=taps.get(f"used.{name}", 0), ours=taps.get(f"ours.{name}", 0))
        for name, (screen, label) in FEATURES.items()
    ]
    return FeatureUseResponse(days=REPORT_DAYS, since=first, rows=sorted(rows, key=lambda row: (-row.customers, -row.ours)))
