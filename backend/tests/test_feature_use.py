"""Which buttons are tapped (services/feature_use.py): totals by day, ours apart, never who."""

from datetime import date, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select

from app.models.db_models import RuleCount, User
from app.services.feature_use import FEATURES, feature_report

ENDPOINT = "/api/feature-use"


async def _counted(session: AsyncSession) -> dict[str, int]:
    return {row.rule: row.count for row in (await session.execute(select(RuleCount).order_by(col(RuleCount.rule)))).scalars()}


async def test_taps_add_up_and_unknown_names_are_left_out(client: AsyncClient, db_session: AsyncSession, test_user: User) -> None:
    for names in (["swap", "swap", "scan"], ["swap", "gone_since", "x" * 500], []):
        assert (await client.post(ENDPOINT, json={"names": names})).status_code == 204
    assert await _counted(db_session) == {"used.scan": 1, "used.swap": 3}


@pytest.mark.parametrize("field", ["is_admin", "is_comped"])
async def test_our_own_taps_are_kept_apart(client: AsyncClient, db_session: AsyncSession, test_user: User, field: str) -> None:
    setattr(test_user, field, True)
    await db_session.commit()
    assert (await client.post(ENDPOINT, json={"names": ["swap"]})).status_code == 204
    assert await _counted(db_session) == {"ours.swap": 1}


async def test_nobody_taps_signed_out_or_fifty_one_at_once(unauthed_client: AsyncClient, client: AsyncClient, db_session: AsyncSession) -> None:
    assert (await client.post(ENDPOINT, json={"names": ["swap"] * 51})).status_code == 422
    assert await _counted(db_session) == {}


async def test_signed_out_is_refused(unauthed_client: AsyncClient) -> None:
    assert (await unauthed_client.post(ENDPOINT, json={"names": ["swap"]})).status_code in (401, 403)


async def test_the_report_has_every_button_and_thirty_days(db_session: AsyncSession) -> None:
    today = date(2027, 2, 15)
    assert (await feature_report(db_session, today)).since is None
    db_session.add_all([
        RuleCount(day=today, rule="used.swap", count=2), RuleCount(day=today - timedelta(days=29), rule="used.swap", count=1),
        RuleCount(day=today - timedelta(days=30), rule="used.swap", count=50), RuleCount(day=today, rule="ours.swap", count=7),
        RuleCount(day=today, rule="ours.heart", count=9), RuleCount(day=today, rule="ours.scan", count=40), RuleCount(day=today, rule="meals_moved", count=99),
    ])
    await db_session.flush()
    report = await feature_report(db_session, today)
    assert (report.since, len(report.rows)) == (today - timedelta(days=30), len(FEATURES))
    assert [(row.label, row.customers, row.ours) for row in report.rows[:3]] == [("Not in the mood for it", 3, 7), ("Scan a receipt", 0, 40), ("Make a plan", 0, 0)]


def test_every_name_fits_the_table() -> None:
    assert all(len(name) <= 25 for name in FEATURES)
    assert len(set(FEATURES.values())) == len(FEATURES)


async def test_only_an_admin_reads_the_report(client: AsyncClient, db_session: AsyncSession, test_user: User) -> None:
    assert (await client.get("/api/admin/stats/features")).status_code == 403
    test_user.is_admin = True
    await db_session.commit()
    answer = await client.get("/api/admin/stats/features")
    assert (answer.status_code, answer.json()["days"], len(answer.json()["rows"])) == (200, 30, len(FEATURES))
