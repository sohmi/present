"""DB-backed emoji_battle round lifecycle helpers (PLAN.md §15).

These helpers run inside an existing transaction (``control_session`` and the
scheduler/recovery paths) and never broadcast; callers build snapshots and
broadcast after commit. Step 5 adds in-memory totals and the 250 ms flusher on
top of the same round rows.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.time import utc_now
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
from app.schema import emoji_battle_participants, emoji_battle_rounds, session_blocks, sessions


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
        await finalize_battle_in_tx(conn, session_id, block_id, now, totals=totals)
        return


async def recover_session_battles_in_tx(
    conn: AsyncConnection,
    session_id: str,
    now: datetime,
    *,
    totals: tuple[int, int] | None = None,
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
) -> bool:
    """Lazy recovery entry point for request paths (own transaction)."""
    moment = now or utc_now()

    async def work(conn: AsyncConnection) -> bool:
        return await recover_session_battles_in_tx(conn, session_id, moment)

    return await write_tx(engine, work, session_id=session_id)


async def recover_overdue_battles(
    engine: AsyncEngine,
    now: datetime | None = None,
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
        if await recover_session_battles(engine, session_id, moment):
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
