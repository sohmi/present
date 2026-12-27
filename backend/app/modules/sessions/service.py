"""Session lifecycle, join codes, control actions and snapshot reads (M3).

Every session-scoped mutation runs inside ``write_tx(..., session_id=...)`` so
it holds the process-local per-session lock, starts one ``BEGIN IMMEDIATE``
transaction, bumps ``sessions.revision`` and builds both the host and public
snapshot payloads from rows read in that same transaction. Broadcasts happen
after the transaction commits (in the route layer).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.errors import AppError
from app.core.time import utc_now, utc_now_iso
from app.db import read_tx, write_tx
from app.modules.auth.service import require_user, resolve_user
from app.modules.emoji_battle.service import (
    apply_battle_action_in_tx,
    recover_session_battles,
    recover_session_battles_in_tx,
)
from app.modules.sessions.join_codes import generate_join_code
from app.modules.sessions.projections import build_session_summary, join_url
from app.modules.sessions.snapshots import (
    build_payloads,
    build_public_for_participant,
    load_blocks,
    load_participant_count,
)
from app.modules.sessions.state_machine import ActionError, apply_action, state_from_rows
from app.schema import experiences, session_blocks, sessions

if TYPE_CHECKING:
    from app.modules.emoji_battle.coordinator import BattleCoordinator

ACTIVE_SESSION_STATUSES = ("lobby", "live", "paused")
_ALL_STATUSES = ("lobby", "live", "paused", "ended")
_MAX_CODE_ATTEMPTS = 25


@dataclass(frozen=True)
class SessionMutation:
    """Post-commit broadcast inputs built from the mutation's own transaction."""

    session_id: str
    host_state: dict[str, Any]
    public_state: dict[str, Any]
    own_submissions: dict[str, dict[str, Any]]
    cache_snapshot: Any | None = None


async def _load_session(conn: AsyncConnection, session_id: str) -> Any | None:
    result = await conn.execute(select(sessions).where(sessions.c.id == session_id))
    return result.mappings().one_or_none()


async def _load_owned_session(conn: AsyncConnection, session_id: str, host_id: str) -> Any:
    result = await conn.execute(
        select(sessions).where(sessions.c.id == session_id, sessions.c.host_id == host_id)
    )
    row = result.mappings().one_or_none()
    if row is None:
        raise AppError(404, "not_found", "Session not found.")
    return row


async def _allocate_join_code(conn: AsyncConnection) -> str:
    for _ in range(_MAX_CODE_ATTEMPTS):
        candidate = generate_join_code()
        result = await conn.execute(
            select(sessions.c.id)
            .where(
                sessions.c.join_code == candidate,
                sessions.c.status != "ended",
            )
            .limit(1)
        )
        if result.first() is None:
            return candidate
    raise AppError(
        503,
        "busy",
        "Could not allocate a join code; please try again.",
        headers={"Retry-After": "1"},
    )


async def launch_session(
    engine: AsyncEngine,
    token: str | None,
    experience_id: str,
    *,
    public_app_url: str,
) -> dict[str, Any]:
    """Copy the published snapshot into a new lobby session; return host state."""

    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        result = await conn.execute(
            select(experiences).where(
                experiences.c.id == experience_id,
                experiences.c.owner_id == user.id,
                experiences.c.deleted_at.is_(None),
            )
        )
        experience_row = result.mappings().one_or_none()
        if experience_row is None:
            raise AppError(404, "not_found", "Experience not found.")

        snapshot = experience_row["published_snapshot"]
        raw_blocks = snapshot.get("blocks") if isinstance(snapshot, dict) else None
        if (
            not isinstance(snapshot, dict)
            or not isinstance(raw_blocks, list)
            or not raw_blocks
            or int(experience_row["published_revision"]) < 1
        ):
            raise AppError(
                409,
                "not_published",
                "Publish this experience before launching a session.",
            )

        snapshot_title = snapshot.get("title")
        experience_title = (
            snapshot_title
            if isinstance(snapshot_title, str) and snapshot_title.strip()
            else str(experience_row["title"])
        )
        if len(experience_title) > 120:
            experience_title = experience_title[:120]

        session_id = str(uuid.uuid4())
        join_code = await _allocate_join_code(conn)
        now = utc_now_iso()
        await conn.execute(
            insert(sessions).values(
                id=session_id,
                experience_id=experience_id,
                host_id=user.id,
                experience_title=experience_title,
                published_revision=int(experience_row["published_revision"]),
                status="lobby",
                join_code=join_code,
                current_block_id=None,
                revision=0,
                created_at=now,
                started_at=None,
                ended_at=None,
            )
        )
        ordered = sorted(
            raw_blocks,
            key=lambda item: (int(item.get("position", 0)), str(item.get("id", ""))),
        )
        for position, block in enumerate(ordered):
            if not isinstance(block, dict):
                raise AppError(409, "not_published", "The published snapshot is invalid.")
            block_id = str(block["id"])
            block_type = str(block["type"])
            config = block.get("config")
            if not isinstance(config, dict):
                raise AppError(409, "not_published", "The published snapshot is invalid.")
            await conn.execute(
                insert(session_blocks).values(
                    session_id=session_id,
                    block_id=block_id,
                    position=position,
                    type=block_type,
                    config=dict(config),
                    state="pending",
                )
            )

        row = await _load_session(conn, session_id)
        assert row is not None
        host_state, _public_state, _own_submissions = await build_payloads(
            conn, row, public_app_url=public_app_url
        )
        return host_state

    return await write_tx(engine, work)


async def list_sessions(
    engine: AsyncEngine,
    token: str | None,
    *,
    public_app_url: str,
    status: str | None = None,
) -> list[dict[str, Any]]:
    """List the host's sessions, recent first (never joins/filters experiences)."""

    if status is not None and status not in _ALL_STATUSES:
        raise AppError(422, "validation_error", "Invalid session status filter.")

    async def work(conn: AsyncConnection) -> list[dict[str, Any]]:
        user = await require_user(conn, token)
        stmt = select(sessions).where(sessions.c.host_id == user.id)
        if status is not None:
            stmt = stmt.where(sessions.c.status == status)
        stmt = stmt.order_by(sessions.c.created_at.desc(), sessions.c.id.desc())
        rows = (await conn.execute(stmt)).mappings().all()
        return [build_session_summary(row, public_app_url=public_app_url) for row in rows]

    return await read_tx(engine, work)


async def get_host_state(
    engine: AsyncEngine,
    token: str | None,
    session_id: str,
    *,
    public_app_url: str,
    coordinator: BattleCoordinator | None = None,
) -> dict[str, Any]:
    await recover_session_battles(engine, session_id, coordinator=coordinator)

    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        row = await _load_owned_session(conn, session_id, user.id)
        host_state, _public_state, _own_submissions = await build_payloads(
            conn,
            row,
            public_app_url=public_app_url,
            battle_overlay=(
                None if coordinator is None else coordinator.overlay_for_session(session_id)
            ),
        )
        return host_state

    return await read_tx(engine, work)


async def get_present(
    engine: AsyncEngine,
    token: str | None,
    session_id: str,
    *,
    public_app_url: str,
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        row = await _load_owned_session(conn, session_id, user.id)
        join_code = str(row["join_code"])
        return {
            "session_id": str(row["id"]),
            "join_code": join_code,
            "join_url": join_url(public_app_url, join_code),
            "participant_count": await load_participant_count(conn, str(row["id"])),
        }

    return await read_tx(engine, work)


async def control_session(
    engine: AsyncEngine,
    token: str | None,
    session_id: str,
    action: str,
    *,
    public_app_url: str,
    coordinator: BattleCoordinator | None = None,
) -> SessionMutation:
    """Apply one host control action, bump revision and build snapshots."""

    async def work(conn: AsyncConnection) -> SessionMutation:
        user = await require_user(conn, token)
        await _load_owned_session(conn, session_id, user.id)
        now_dt = utc_now()
        await recover_session_battles_in_tx(conn, session_id, now_dt, coordinator=coordinator)
        row = await _load_owned_session(conn, session_id, user.id)
        block_rows = await load_blocks(conn, session_id)
        old_states = {str(block["block_id"]): str(block["state"]) for block in block_rows}
        state, block_snapshots = state_from_rows(row, block_rows)
        try:
            result = apply_action(state, block_snapshots, action)
        except ActionError as exc:
            raise AppError(409, exc.code, exc.message) from exc

        now = utc_now_iso()
        started_at = row["started_at"]
        if result.status == "live" and started_at is None:
            started_at = now
        ended_at = row["ended_at"]
        if result.status == "ended" and ended_at is None:
            ended_at = now

        await conn.execute(
            update(sessions)
            .where(sessions.c.id == session_id)
            .values(
                status=result.status,
                current_block_id=result.current_block_id,
                started_at=started_at,
                ended_at=ended_at,
                revision=int(row["revision"]) + 1,
            )
        )

        for block in result.blocks:
            if old_states.get(block.id) != block.state:
                await conn.execute(
                    update(session_blocks)
                    .where(
                        session_blocks.c.session_id == session_id,
                        session_blocks.c.block_id == block.id,
                    )
                    .values(state=block.state)
                )

        for block in result.blocks:
            if block.type != "emoji_battle":
                continue
            old_state = old_states.get(block.id, "pending")
            is_current = result.current_block_id == block.id
            if old_state != block.state or (is_current and action in {"pause", "resume"}):
                await apply_battle_action_in_tx(
                    conn,
                    session_id=session_id,
                    block_id=block.id,
                    action=action,
                    old_state=old_state,
                    new_state=block.state,
                    now=now_dt,
                    coordinator=coordinator,
                )

        updated = await _load_session(conn, session_id)
        assert updated is not None
        host_state, public_state, own_submissions = await build_payloads(
            conn,
            updated,
            public_app_url=public_app_url,
            battle_overlay=(
                None if coordinator is None else coordinator.overlay_for_session(session_id)
            ),
        )
        cache_snapshot = (
            None if coordinator is None else await coordinator.capture_snapshot(conn, session_id)
        )
        return SessionMutation(
            session_id=session_id,
            host_state=host_state,
            public_state=public_state,
            own_submissions=own_submissions,
            cache_snapshot=cache_snapshot,
        )

    committed = False
    try:
        mutation = await write_tx(engine, work, session_id=session_id)
        committed = True
        if coordinator is not None and mutation.cache_snapshot is not None:
            await coordinator.apply_snapshot(mutation.cache_snapshot)
        return mutation
    finally:
        if coordinator is not None:
            await coordinator.finish_finalizing(session_id, committed=committed)


async def read_broadcast_payloads(
    engine: AsyncEngine,
    session_id: str,
    *,
    public_app_url: str,
    coordinator: BattleCoordinator | None = None,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, dict[str, Any]]] | None:
    """Build fresh host/public/own-submission payloads for a timer broadcast."""

    await recover_session_battles(engine, session_id, coordinator=coordinator)

    async def work(
        conn: AsyncConnection,
    ) -> tuple[dict[str, Any], dict[str, Any], dict[str, dict[str, Any]]] | None:
        row = await _load_session(conn, session_id)
        if row is None:
            return None
        return await build_payloads(
            conn,
            row,
            public_app_url=public_app_url,
            battle_overlay=(
                None if coordinator is None else coordinator.overlay_for_session(session_id)
            ),
        )

    return await read_tx(engine, work)


async def read_host_state(
    engine: AsyncEngine,
    session_id: str,
    *,
    public_app_url: str,
    coordinator: BattleCoordinator | None = None,
) -> dict[str, Any] | None:
    """Internal unauthenticated snapshot read for presence broadcasts."""

    await recover_session_battles(engine, session_id, coordinator=coordinator)

    async def work(conn: AsyncConnection) -> dict[str, Any] | None:
        row = await _load_session(conn, session_id)
        if row is None:
            return None
        host_state, _public_state, _own_submissions = await build_payloads(
            conn,
            row,
            public_app_url=public_app_url,
            battle_overlay=(
                None if coordinator is None else coordinator.overlay_for_session(session_id)
            ),
        )
        return host_state

    return await read_tx(engine, work)


async def read_public_state(
    engine: AsyncEngine,
    session_id: str,
    *,
    public_app_url: str,
    participant_id: str | None = None,
    coordinator: BattleCoordinator | None = None,
) -> dict[str, Any] | None:
    """Internal snapshot read for public WebSocket connections.

    When ``participant_id`` is given (participant socket), the snapshot carries
    that participant's own submission for the current block; host/Present
    sockets pass ``None``.
    """

    await recover_session_battles(engine, session_id, coordinator=coordinator)

    async def work(conn: AsyncConnection) -> dict[str, Any] | None:
        row = await _load_session(conn, session_id)
        if row is None:
            return None
        return await build_public_for_participant(
            conn,
            row,
            participant_id,
            public_app_url=public_app_url,
            battle_overlay=(
                None if coordinator is None else coordinator.overlay_for_session(session_id)
            ),
        )

    return await read_tx(engine, work)


async def host_owns_session(engine: AsyncEngine, token: str | None, session_id: str) -> bool:
    """Return True when the host cookie resolves to the owner of ``session_id``."""

    async def work(conn: AsyncConnection) -> bool:
        user = await resolve_user(conn, token)
        if user is None:
            return False
        row = await _load_session(conn, session_id)
        return row is not None and str(row["host_id"]) == user.id

    return await read_tx(engine, work)


async def session_exists(engine: AsyncEngine, session_id: str) -> bool:
    async def work(conn: AsyncConnection) -> bool:
        return await _load_session(conn, session_id) is not None

    return await read_tx(engine, work)
