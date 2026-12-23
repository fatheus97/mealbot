"""Refresh-token reuse detection + multi-tab grace window.

Replaying an already-rotated refresh token is treated as theft: the
server revokes every session for that user and bumps token_version so
any access tokens still inside their TTL also die.

There are two carved-out exceptions:

* The row was revoked within `refresh_grace_seconds` AND has a
  `replaced_by_id`: a benign multi-tab race (two tabs both raced
  /auth/refresh with the same cookie), and the caller gets a parallel
  session instead of an account-wide nuke.
* The session that replaced it was never used: the answer with its cookies
  never arrived (a phone losing its signal), so the caller still holds the
  only cookie it ever got, and the rotation is done over.
"""
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select, update

from app.core.config import settings
from app.core.cookies import REFRESH_COOKIE_NAME
from app.models.db_models import AuthSession, User
from tests.conftest import TEST_EMAIL, TEST_PASSWORD


async def _past_the_grace_window(db_session: AsyncSession, user: User) -> None:
    """Every rotation so far happened longer ago than the grace window."""
    await db_session.execute(
        update(AuthSession)
        .where(col(AuthSession.user_id) == user.id, col(AuthSession.revoked_at).is_not(None))
        .values(revoked_at=datetime.now(UTC) - timedelta(seconds=settings.refresh_grace_seconds + 60))
    )
    await db_session.commit()


@pytest.mark.usefixtures("test_user")
async def test_refresh_reuse_outside_grace_revokes_all_sessions_and_bumps_tv(
    unauthed_client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    """Replay of a rotated refresh token AFTER the grace window = theft signal."""
    # 1. Log in twice = two parallel device sessions.
    await unauthed_client.post(
        "/api/auth/login",
        json={"email": TEST_EMAIL, "password": TEST_PASSWORD},
    )
    unauthed_client.cookies.clear()
    await unauthed_client.post(
        "/api/auth/login",
        json={"email": TEST_EMAIL, "password": TEST_PASSWORD},
    )
    rows = (await db_session.execute(
        select(AuthSession).where(AuthSession.user_id == test_user.id)
    )).scalars().all()
    assert len(rows) == 2
    assert all(s.revoked_at is None for s in rows)

    captured_refresh = unauthed_client.cookies.get(REFRESH_COOKIE_NAME)
    assert captured_refresh is not None
    old_tv = test_user.token_version

    # 2. Legitimate rotation — captured_refresh is now revoked, new cookie is live.
    #    The device uses it, so its answer did arrive.
    rotate = await unauthed_client.post("/api/auth/refresh")
    assert rotate.status_code == 204
    assert (await unauthed_client.get("/api/users")).status_code == 200

    # 3. Push the rotated row's revoked_at well outside the grace window so the
    #    replay below trips the theft alarm rather than the multi-tab branch.
    await _past_the_grace_window(db_session, test_user)

    # 4. Attacker replays the captured (now-stale-revoked) refresh token.
    unauthed_client.cookies.set(
        REFRESH_COOKIE_NAME, captured_refresh, path="/api/auth",
    )
    replay = await unauthed_client.post("/api/auth/refresh")
    assert replay.status_code == 401

    # 5. Every session for this user must now be revoked + token_version bumped.
    rows_after = (await db_session.execute(
        select(AuthSession).where(AuthSession.user_id == test_user.id)
    )).scalars().all()
    for s in rows_after:
        assert s.revoked_at is not None, (
            f"session {s.id} not revoked after refresh-reuse signal"
        )
    await db_session.refresh(test_user)
    assert test_user.token_version > old_tv, (
        "token_version not bumped — in-flight access tokens still valid"
    )


@pytest.mark.usefixtures("test_user")
async def test_mass_revoke_replay_is_ended_session_not_theft(
    unauthed_client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    """Replaying a refresh token revoked by an explicit mass-revoke (logout-all,
    and likewise password change) is a stale-session replay, NOT theft. Such a
    row was never rotated (replaced_by_id IS NULL), so refresh must return a
    plain 401 WITHOUT re-revoking or bumping token_version again — otherwise the
    cascade would, after a password change, log the just-kept device out.
    """
    await unauthed_client.post(
        "/api/auth/login",
        json={"email": TEST_EMAIL, "password": TEST_PASSWORD},
    )
    captured_refresh = unauthed_client.cookies.get(REFRESH_COOKIE_NAME)
    assert captured_refresh is not None

    # logout-all mass-revokes (replaced_by_id stays NULL) and bumps tv once.
    assert (await unauthed_client.post("/api/auth/logout-all")).status_code == 204
    await db_session.refresh(test_user)
    tv_after_logout_all = test_user.token_version

    # Replay the pre-logout refresh token.
    unauthed_client.cookies.set(REFRESH_COOKIE_NAME, captured_refresh, path="/api/auth")
    replay = await unauthed_client.post("/api/auth/refresh")
    assert replay.status_code == 401

    # No theft cascade: token_version is unchanged from the logout-all value.
    await db_session.refresh(test_user)
    assert test_user.token_version == tv_after_logout_all, (
        "mass-revoke replay wrongly triggered the theft path (extra tv bump)"
    )


@pytest.mark.usefixtures("test_user")
async def test_refresh_reuse_within_grace_mints_parallel_session(
    unauthed_client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    """Within the grace window, a replay (e.g. two tabs racing) must succeed
    with a fresh session and MUST NOT trigger the account-wide theft revoke."""
    await unauthed_client.post(
        "/api/auth/login",
        json={"email": TEST_EMAIL, "password": TEST_PASSWORD},
    )
    captured_refresh = unauthed_client.cookies.get(REFRESH_COOKIE_NAME)
    assert captured_refresh is not None
    old_tv = test_user.token_version

    # First refresh — legitimate rotation.
    first = await unauthed_client.post("/api/auth/refresh")
    assert first.status_code == 204

    # Replay the captured (just-revoked, well within the grace window) refresh.
    # Simulates a second tab firing /refresh moments after the first.
    unauthed_client.cookies.set(
        REFRESH_COOKIE_NAME, captured_refresh, path="/api/auth",
    )
    second = await unauthed_client.post("/api/auth/refresh")
    assert second.status_code == 204, (
        "multi-tab race within grace window must NOT trigger the theft alarm"
    )

    # token_version unchanged → no chain revocation fired.
    await db_session.refresh(test_user)
    assert test_user.token_version == old_tv

    # We now have THREE rows for this user: the first revoked rotation, the
    # second rotation (now the active one before the grace replay), and the
    # parallel grace session minted for the racing tab. The grace-minted row
    # must be unrevoked.
    rows = (await db_session.execute(
        select(AuthSession).where(AuthSession.user_id == test_user.id)
    )).scalars().all()
    unrevoked = [s for s in rows if s.revoked_at is None]
    assert len(unrevoked) >= 2, (
        f"expected the grace-minted session to be live alongside the rotation "
        f"chain head, got {len(unrevoked)} unrevoked rows"
    )


@pytest.mark.usefixtures("test_user")
async def test_a_lost_answer_is_not_theft(
    unauthed_client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    """A phone renews its session, the server rotates, and the answer is lost
    with the signal. Minutes later the phone tries again with the only cookie it
    has. That must not sign the person out, least of all on every device."""
    login = {"email": TEST_EMAIL, "password": TEST_PASSWORD}
    await unauthed_client.post("/api/auth/login", json=login)
    held = unauthed_client.cookies.get(REFRESH_COOKIE_NAME)
    assert held is not None
    old_tv = test_user.token_version

    # Twice in a row: a weak signal does not fail only once.
    for _ in range(2):
        assert (await unauthed_client.post("/api/auth/refresh")).status_code == 204
        unauthed_client.cookies.clear()
        unauthed_client.cookies.set(REFRESH_COOKIE_NAME, held, path="/api/auth")
        await _past_the_grace_window(db_session, test_user)

    assert (await unauthed_client.post("/api/auth/refresh")).status_code == 204
    assert (await unauthed_client.get("/api/users")).status_code == 200
    await db_session.refresh(test_user)
    assert test_user.token_version == old_tv

    # The two that nobody ever got are closed: one device, one session.
    live = (await db_session.execute(
        select(AuthSession)
        .where(AuthSession.user_id == test_user.id, col(AuthSession.revoked_at).is_(None))
    )).scalars().all()
    assert len(live) == 1

    # And the old cookie is theft again, now that the new session is in use.
    unauthed_client.cookies.clear()
    unauthed_client.cookies.set(REFRESH_COOKIE_NAME, held, path="/api/auth")
    await _past_the_grace_window(db_session, test_user)
    assert (await unauthed_client.post("/api/auth/refresh")).status_code == 401
    await db_session.refresh(test_user)
    assert test_user.token_version > old_tv


@pytest.mark.usefixtures("test_user")
async def test_a_session_given_away_as_lost_raises_the_alarm_when_it_turns_up(
    unauthed_client: AsyncClient, test_user: User, db_session: AsyncSession,
) -> None:
    """The replaced session was not lost after all: its owner had not used it
    yet, and somebody else came with the old cookie first. Whoever refreshes
    second finds a session in use in place of theirs, and everybody is out."""
    login = {"email": TEST_EMAIL, "password": TEST_PASSWORD}
    await unauthed_client.post("/api/auth/login", json=login)
    stolen = unauthed_client.cookies.get(REFRESH_COOKIE_NAME)
    assert stolen is not None
    assert (await unauthed_client.post("/api/auth/refresh")).status_code == 204
    owners = unauthed_client.cookies.get(REFRESH_COOKIE_NAME)
    assert owners is not None
    await _past_the_grace_window(db_session, test_user)

    unauthed_client.cookies.clear()
    unauthed_client.cookies.set(REFRESH_COOKIE_NAME, stolen, path="/api/auth")
    assert (await unauthed_client.post("/api/auth/refresh")).status_code == 204
    assert (await unauthed_client.get("/api/users")).status_code == 200
    await _past_the_grace_window(db_session, test_user)

    unauthed_client.cookies.clear()
    unauthed_client.cookies.set(REFRESH_COOKIE_NAME, owners, path="/api/auth")
    assert (await unauthed_client.post("/api/auth/refresh")).status_code == 401
    live = (await db_session.execute(
        select(AuthSession)
        .where(AuthSession.user_id == test_user.id, col(AuthSession.revoked_at).is_(None))
    )).scalars().all()
    assert live == []
