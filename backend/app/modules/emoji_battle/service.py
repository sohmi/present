"""DB-backed emoji_battle round lifecycle helpers (PLAN.md §15).

These helpers run inside an existing transaction (``control_session`` and the
scheduler/recovery paths) and never broadcast; callers build snapshots and
broadcast after commit. Step 5 adds in-memory totals and the 250 ms flusher on
top of the same round rows.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Any

from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.errors import AppError
from app.core.time import utc_now, utc_now_iso
from app.db import read_tx, write_tx
from app.modules.emoji_battle.lifecycle import (
    BattleRound,
    advance_round,
    finalize_round,
    initial_round,
    next_deadline,
    pause_round,
    resume_round,
    round_from_row,
    round_to_values,
    start_round,
)
from app.modules.participants.service import resolve_cookie_participant
from app.modules.sessions.projections import with_participant_submission
from app.modules.sessions.snapshots import build_payloads
from app.schema import emoji_battle_participants, emoji_battle_rounds, session_blocks, sessions

if TYPE_CHECKING:
    from app.modules.emoji_battle.coordinator import BattleCoordinator

_UNAUTHENTICATED_MESSAGE = "Join a session first."


@dataclass(frozen=True)
class SideMutation:
    """Outcome of one side choice; the route broadcasts only when requested."""

    session_id: str
    participant: dict[str, Any]
    state: dict[str, Any]
    broadcast: bool
    host_state: dict[str, Any] | None = None
    public_state: dict[str, Any] | None = None
    own_submissions: dict[str, dict[str, Any]] | None = None


def _participant_public(row: Any) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "display_name": str(row["display_name"]),
        "joined_at": str(row["joined_at"]),
    }


def _session_status_error(status: str) -> AppError | None:
    if status == "paused":
        return AppError(409, "session_paused", "This session is paused.")
    if status == "ended":
        return AppError(409, "session_ended", "This session has ended.")
    if status != "live":
        return AppError(409, "session_not_live", "This session is not live.")
    return None


async def _resolve_participant_session(
    engine: AsyncEngine, cookie_token: str | None
) -> tuple[str, str] | None:
    async def work(conn: AsyncConnection) -> tuple[str, str] | None:
        row = await resolve_cookie_participant(conn, cookie_token)
        if row is None:
            return None
        return str(row["id"]), str(row["session_id"])

    return await read_tx(engine, work)


async def choose_side(
    engine: AsyncEngine,
    *,
    cookie_token: str | None,
    block_id: str,
    side: int,
    public_app_url: str,
    coordinator: BattleCoordinator | None = None,
) -> SideMutation:
    """Choose/lock a side while the current live battle is pending/open."""
    resolved = await _resolve_participant_session(engine, cookie_token)
    if resolved is None:
        raise AppError(401, "unauthenticated", _UNAUTHENTICATED_MESSAGE)
    participant_id, session_id = resolved

    async def work(conn: AsyncConnection) -> SideMutation:
        participant = await resolve_cookie_participant(conn, cookie_token)
        if (
            participant is None
            or str(participant["id"]) != participant_id
            or str(participant["session_id"]) != session_id
        ):
            raise AppError(401, "unauthenticated", _UNAUTHENTICATED_MESSAGE)
        session_row = (
            (await conn.execute(select(sessions).where(sessions.c.id == session_id)))
            .mappings()
            .one_or_none()
        )
        if session_row is None:
            raise AppError(401, "unauthenticated", _UNAUTHENTICATED_MESSAGE)
        status_error = _session_status_error(str(session_row["status"]))
        if status_error is not None:
            raise status_error

        current_block_id = (
            None
            if session_row["current_block_id"] is None
            else str(session_row["current_block_id"])
        )
        block_row = None
        if current_block_id == block_id:
            block_row = (
                (
                    await conn.execute(
                        select(session_blocks).where(
                            session_blocks.c.session_id == session_id,
                            session_blocks.c.block_id == block_id,
                        )
                    )
                )
                .mappings()
                .one_or_none()
            )
        if (
            block_row is None
            or current_block_id != block_id
            or str(block_row["type"]) != "emoji_battle"
        ):
            raise AppError(409, "block_not_active", "This battle is not the current block.")
        if str(block_row["state"]) not in {"pending", "open"}:
            raise AppError(
                409,
                "side_selection_closed",
                "Side selection is closed for this battle.",
            )

        existing = (
            (
                await conn.execute(
                    select(emoji_battle_participants).where(
                        emoji_battle_participants.c.session_id == session_id,
                        emoji_battle_participants.c.block_id == block_id,
                        emoji_battle_participants.c.participant_id == participant_id,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        if existing is not None:
            if int(existing["side"]) != side:
                raise AppError(
                    409,
                    "side_locked",
                    "You have already chosen the other side.",
                )
            host_state, public_state, own_submissions = await build_payloads(
                conn,
                session_row,
                public_app_url=public_app_url,
                battle_overlay=(
                    None if coordinator is None else coordinator.overlay_for_session(session_id)
                ),
            )
            state = with_participant_submission(
                public_state,
                host_state,
                own_submissions.get(participant_id),
                participant_id=participant_id,
            )
            return SideMutation(
                session_id=session_id,
                participant=_participant_public(participant),
                state=state,
                broadcast=False,
            )

        now = utc_now_iso()
        await conn.execute(
            insert(emoji_battle_participants).values(
                session_id=session_id,
                block_id=block_id,
                participant_id=participant_id,
                side=side,
                total=0,
                updated_at=now,
            )
        )
        await conn.execute(
            update(sessions)
            .where(sessions.c.id == session_id)
            .values(revision=int(session_row["revision"]) + 1)
        )
        updated = (
            (await conn.execute(select(sessions).where(sessions.c.id == session_id)))
            .mappings()
            .one()
        )
        host_state, public_state, own_submissions = await build_payloads(
            conn,
            updated,
            public_app_url=public_app_url,
            battle_overlay=(
                None if coordinator is None else coordinator.overlay_for_session(session_id)
            ),
        )
        state = with_participant_submission(
            public_state,
            host_state,
            own_submissions.get(participant_id),
            participant_id=participant_id,
        )
        return SideMutation(
            session_id=session_id,
            participant=_participant_public(participant),
            state=state,
            broadcast=True,
            host_state=host_state,
            public_state=public_state,
            own_submissions=own_submissions,
        )

    mutation = await write_tx(engine, work, session_id=session_id)
    if coordinator is not None:
        await coordinator.record_side(session_id, block_id, participant_id, side)
    return mutation


async def load_round(conn: AsyncConnection, session_id: str, block_id: str) -> BattleRound | None:
    result = await conn.execute(
        select(
            emoji_battle_rounds,
            session_blocks.c.state.label("block_state"),
        )
        .join(
            session_blocks,
            (session_blocks.c.session_id == emoji_battle_rounds.c.session_id)
            & (session_blocks.c.block_id == emoji_battle_rounds.c.block_id),
        )
        .where(
            emoji_battle_rounds.c.session_id == session_id,
            emoji_battle_rounds.c.block_id == block_id,
        )
    )
    row = result.mappings().one_or_none()
    if row is None:
        return None
    return round_from_row(row, state=str(row["block_state"]))


async def save_round(
    conn: AsyncConnection, session_id: str, block_id: str, round_: BattleRound
) -> None:
    values = round_to_values(round_)
    existing = await conn.execute(
        select(emoji_battle_rounds.c.session_id).where(
            emoji_battle_rounds.c.session_id == session_id,
            emoji_battle_rounds.c.block_id == block_id,
        )
    )
    if existing.first() is None:
        await conn.execute(
            insert(emoji_battle_rounds).values(
                session_id=session_id,
                block_id=block_id,
                **values,
            )
        )
    else:
        await conn.execute(
            update(emoji_battle_rounds)
            .where(
                emoji_battle_rounds.c.session_id == session_id,
                emoji_battle_rounds.c.block_id == block_id,
            )
            .values(**values)
        )


async def ensure_round(
    conn: AsyncConnection, session_id: str, block_id: str, state: str = "open"
) -> BattleRound:
    existing = await load_round(conn, session_id, block_id)
    if existing is not None:
        return existing
    round_ = initial_round(state)
    await save_round(conn, session_id, block_id, round_)
    return round_


async def load_totals(conn: AsyncConnection, session_id: str, block_id: str) -> tuple[int, int]:
    """Sum persisted participant totals for both sides."""
    result = await conn.execute(
        select(emoji_battle_participants.c.side, emoji_battle_participants.c.total).where(
            emoji_battle_participants.c.session_id == session_id,
            emoji_battle_participants.c.block_id == block_id,
        )
    )
    totals = [0, 0]
    for side, total in result.all():
        side_index = int(side)
        if side_index in (0, 1):
            totals[side_index] += int(total)
    return totals[0], totals[1]


async def finalize_battle_in_tx(
    conn: AsyncConnection,
    session_id: str,
    block_id: str,
    now: datetime,
    *,
    totals: tuple[int, int] | None = None,
) -> BattleRound:
    """Freeze final totals/winner and set the block state to finalized."""
    round_ = await load_round(conn, session_id, block_id)
    if round_ is None:
        round_ = initial_round("open")
    if totals is None:
        totals = await load_totals(conn, session_id, block_id)
    finalized = finalize_round(round_, now, totals)
    await save_round(conn, session_id, block_id, finalized)
    await conn.execute(
        update(session_blocks)
        .where(
            session_blocks.c.session_id == session_id,
            session_blocks.c.block_id == block_id,
        )
        .values(state="finalized")
    )
    return finalized


async def apply_battle_action_in_tx(
    conn: AsyncConnection,
    *,
    session_id: str,
    block_id: str,
    action: str,
    old_state: str,
    new_state: str,
    now: datetime,
    totals: tuple[int, int] | None = None,
    coordinator: BattleCoordinator | None = None,
) -> None:
    """Mirror a state-machine transition into the battle round row."""
    if action == "pause" and new_state in {"ready", "active"}:
        round_ = await load_round(conn, session_id, block_id)
        if round_ is not None:
            paused = pause_round(round_, now)
            if paused != round_:
                await save_round(conn, session_id, block_id, paused)
        return
    if action == "resume" and new_state in {"ready", "active"}:
        round_ = await load_round(conn, session_id, block_id)
        if round_ is not None:
            resumed = resume_round(round_, now)
            if resumed != round_:
                await save_round(conn, session_id, block_id, resumed)
        return
    if action == "open" and new_state == "ready":
        await save_round(conn, session_id, block_id, start_round(now))
        return
    if new_state == "open" and old_state != "open":
        await ensure_round(conn, session_id, block_id, "open")
        return
    if new_state == "finalized":
        if coordinator is not None:
            await coordinator.mark_finalizing(session_id, block_id)
            await coordinator.flush_dirty_in_tx(conn, session_id, block_id, now)
        await finalize_battle_in_tx(conn, session_id, block_id, now, totals=totals)
        return


async def recover_session_battles_in_tx(
    conn: AsyncConnection,
    session_id: str,
    now: datetime,
    *,
    totals: tuple[int, int] | None = None,
    coordinator: BattleCoordinator | None = None,
) -> bool:
    """Advance an overdue current battle inside the caller's transaction.

    Returns True when a transition happened (the caller must bump the session
    revision exactly once). Paused sessions and non-live sessions are skipped.
    """
    session_result = await conn.execute(select(sessions).where(sessions.c.id == session_id))
    session_row = session_result.mappings().one_or_none()
    if session_row is None or str(session_row["status"]) != "live":
        return False
    current_block_id = session_row["current_block_id"]
    if current_block_id is None:
        return False
    block_result = await conn.execute(
        select(session_blocks).where(
            session_blocks.c.session_id == session_id,
            session_blocks.c.block_id == str(current_block_id),
        )
    )
    block_row = block_result.mappings().one_or_none()
    if block_row is None or str(block_row["type"]) != "emoji_battle":
        return False
    block_state = str(block_row["state"])
    if block_state not in {"ready", "active"}:
        return False
    round_ = await load_round(conn, session_id, str(current_block_id))
    if round_ is None:
        return False
    advanced = advance_round(round_, now)
    if advanced == round_:
        return False
    block_id = str(current_block_id)
    if advanced.state == "finalized":
        if coordinator is not None:
            await coordinator.mark_finalizing(session_id, block_id)
            await coordinator.flush_dirty_in_tx(conn, session_id, block_id, now)
        if totals is None:
            totals = await load_totals(conn, session_id, block_id)
        finalized = finalize_round(advanced, advanced.finalized_at or now, totals)
        await save_round(conn, session_id, block_id, finalized)
    else:
        await save_round(conn, session_id, block_id, advanced)
    if advanced.state != block_state:
        await conn.execute(
            update(session_blocks)
            .where(
                session_blocks.c.session_id == session_id,
                session_blocks.c.block_id == block_id,
            )
            .values(state=advanced.state)
        )
    await conn.execute(
        update(sessions)
        .where(sessions.c.id == session_id)
        .values(revision=int(session_row["revision"]) + 1)
    )
    return True


async def recover_session_battles(
    engine: AsyncEngine,
    session_id: str,
    now: datetime | None = None,
    *,
    coordinator: BattleCoordinator | None = None,
) -> bool:
    """Lazy recovery entry point for request paths (own transaction)."""
    moment = now or utc_now()
    snapshot: Any | None = None

    async def work(conn: AsyncConnection) -> bool:
        nonlocal snapshot
        changed = await recover_session_battles_in_tx(
            conn, session_id, moment, coordinator=coordinator
        )
        if changed and coordinator is not None:
            snapshot = await coordinator.capture_snapshot(conn, session_id)
        return changed

    committed = False
    try:
        result = await write_tx(engine, work, session_id=session_id)
        committed = True
        if coordinator is not None and snapshot is not None:
            await coordinator.apply_snapshot(snapshot)
        return result
    finally:
        if coordinator is not None:
            await coordinator.finish_finalizing(session_id, committed=committed)


async def recover_overdue_battles(
    engine: AsyncEngine,
    now: datetime | None = None,
    *,
    coordinator: BattleCoordinator | None = None,
) -> list[str]:
    """Startup recovery: advance every overdue live battle; return changed session ids."""
    moment = now or utc_now()

    async def find_sessions(conn: AsyncConnection) -> list[str]:
        result = await conn.execute(
            select(sessions.c.id)
            .join(
                session_blocks,
                (session_blocks.c.session_id == sessions.c.id)
                & (session_blocks.c.block_id == sessions.c.current_block_id),
            )
            .where(
                sessions.c.status == "live",
                session_blocks.c.type == "emoji_battle",
                session_blocks.c.state.in_(("ready", "active")),
            )
        )
        return [str(row[0]) for row in result.all()]

    session_ids = await read_tx(engine, find_sessions)
    changed: list[str] = []
    for session_id in session_ids:
        if await recover_session_battles(engine, session_id, moment, coordinator=coordinator):
            changed.append(session_id)
    return changed


async def load_active_battle_deadlines(
    engine: AsyncEngine,
) -> dict[str, datetime]:
    """Return ``session_id -> next deadline`` for live, unpaused battles."""

    async def work(conn: AsyncConnection) -> dict[str, datetime]:
        result = await conn.execute(
            select(
                sessions.c.id,
                emoji_battle_rounds,
                session_blocks.c.state.label("block_state"),
            )
            .join(
                session_blocks,
                (session_blocks.c.session_id == sessions.c.id)
                & (session_blocks.c.block_id == sessions.c.current_block_id),
            )
            .join(
                emoji_battle_rounds,
                (emoji_battle_rounds.c.session_id == sessions.c.id)
                & (emoji_battle_rounds.c.block_id == sessions.c.current_block_id),
            )
            .where(
                sessions.c.status == "live",
                session_blocks.c.type == "emoji_battle",
                session_blocks.c.state.in_(("ready", "active")),
            )
        )
        deadlines: dict[str, datetime] = {}
        for row in result.mappings().all():
            round_ = round_from_row(row, state=str(row["block_state"]))
            deadline = next_deadline(round_)
            if deadline is not None:
                deadlines[str(row["id"])] = deadline
        return deadlines

    return await read_tx(engine, work)


async def load_session_battle_deadline(engine: AsyncEngine, session_id: str) -> datetime | None:
    """Return the next deadline for one session's current live battle, if any."""

    async def work(conn: AsyncConnection) -> datetime | None:
        result = await conn.execute(
            select(
                emoji_battle_rounds,
                session_blocks.c.state.label("block_state"),
            )
            .join(
                sessions,
                (sessions.c.id == emoji_battle_rounds.c.session_id)
                & (sessions.c.current_block_id == emoji_battle_rounds.c.block_id),
            )
            .join(
                session_blocks,
                (session_blocks.c.session_id == emoji_battle_rounds.c.session_id)
                & (session_blocks.c.block_id == emoji_battle_rounds.c.block_id),
            )
            .where(
                sessions.c.id == session_id,
                sessions.c.status == "live",
                session_blocks.c.type == "emoji_battle",
                session_blocks.c.state.in_(("ready", "active")),
            )
        )
        row = result.mappings().one_or_none()
        if row is None:
            return None
        round_ = round_from_row(row, state=str(row["block_state"]))
        return next_deadline(round_)

    return await read_tx(engine, work)
