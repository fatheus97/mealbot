"""The user's calendar day, for endpoints whose answer depends on "today"."""

from datetime import UTC, date, datetime


def users_today(sent: date | None) -> date:
    """The day the app sent when a real clock could show it (every time zone
    is within a day of UTC), else the server's UTC day: a wrong clock or a
    forged request then gets the UTC answer, not some other week's."""
    utc = datetime.now(UTC).date()
    return sent if sent is not None and abs((sent - utc).days) <= 1 else utc
