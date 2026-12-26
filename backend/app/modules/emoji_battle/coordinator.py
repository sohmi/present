"""In-memory emoji_battle totals, 250 ms dirty flush and grouped broadcasts.

Accepted running totals live in memory per ``(session_id, block_id)`` and are
returned immediately by ``POST /participant/emoji-battle/total`` without a DB
write. A background flusher persists dirty totals every 250 ms in one
transaction per session (one ``sessions.revision`` bump and one broadcast per
session), grouped across all dirty battles in that session. Before finalisation
the coordinator flushes dirty totals inside the same transaction that freezes
the final result, so saved totals always match accepted totals.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.errors import AppError
from app.core.time import to_iso, utc_now
from app.db import read_tx, write_tx
from app.modules.emoji_battle.lifecycle import (
    BattleRound,
    advance_round,
    cap_for,
    is_accepting_totals,
    phase_of,
    remaining_ms,
    round_from_row,
)
from app.modules.emoji_battle.service import recover_session_battles
from app.modules.participants.service import resolve_cookie_participant
from app.modules.sessions.snapshots import build_payloads
from app.schema import (
    emoji_battle_participants,
    emoji_battle_rounds,
    session_blocks,
    sessions,
)

logger = logging.getLogger(__name__)

FLUSH_INTERVAL_SECONDS = 0.25
_UNAUTHENTICATED_MESSAGE = "Join a session first."
Payloads = tuple[dict[str, Any], dict[str, Any], dict[str, dict[str, Any]]]

BroadcastCallback = Callable[
    [str, Mapping[str, Any], Mapping[str, Any], Mapping[str, Any] | None],
    None,
]


@dataclass
class _BattleState:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    totals: dict[str, int] = field(default_factory=dict)
    dirty: set[str] = field(default_factory=set)
    finalizing: bool = False


@dataclass(frozen=True)
class _TotalContext:
    participant_id: str
    session_id: str
    session_status: str
    current_block_id: str | None
    block_type: str | None
    block_state: str | None
    round_row: Any | None
    side: int | None
    persisted_total: int


async def _resolve_participant_session(
    engine: AsyncEngine, cookie_token: str | None
) -> tuple[str, str] | None:
    async def work(conn: AsyncConnection) -> tuple[str, str] | None:
        row = await resolve_cookie_participant(conn, cookie_token)
        if row is None:
            return None
        return str(row["id"]), str(row["session_id"])

    return await read_tx(engine, work)


async def _load_total_context(
    conn: AsyncConnection,
    *,
    cookie_token: str | None,
    participant_id: str,
    session_id: str,
    block_id: str,
) -> _TotalContext:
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
    round_row = (
        (
            await conn.execute(
                select(emoji_battle_rounds).where(
                    emoji_battle_rounds.c.session_id == session_id,
                    emoji_battle_rounds.c.block_id == block_id,
                )
            )
        )
        .mappings()
        .one_or_none()
    )
    battle_participant = (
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
    return _TotalContext(
        participant_id=participant_id,
        session_id=session_id,
        session_status=str(session_row["status"]),
        current_block_id=(
            None
            if session_row["current_block_id"] is None
            else str(session_row["current_block_id"])
        ),
        block_type=None if block_row is None else str(block_row["type"]),
        block_state=None if block_row is None else str(block_row["state"]),
        round_row=round_row,
        side=None if battle_participant is None else int(battle_participant["side"]),
        persisted_total=(0 if battle_participant is None else int(battle_participant["total"])),
    )


async def _write_totals(
    conn: AsyncConnection,
    session_id: str,
    block_id: str,
    totals: Mapping[str, int],
    now: datetime,
) -> None:
    updated_at = to_iso(now)
    for participant_id, total in totals.items():
        await conn.execute(
            update(emoji_battle_participants)
            .where(
                emoji_battle_participants.c.session_id == session_id,
                emoji_battle_participants.c.block_id == block_id,
                emoji_battle_participants.c.participant_id == participant_id,
            )
            .values(total=int(total), updated_at=updated_at)
        )


class BattleCoordinator:
    """Per-battle in-memory totals, finalisation flush and 250 ms flusher."""

    def __init__(
        self,
        engine: AsyncEngine,
        *,
        public_app_url: str,
        on_broadcast: BroadcastCallback | None = None,
        clock: Callable[[], datetime] = utc_now,
        flush_interval: float = FLUSH_INTERVAL_SECONDS,
    ) -> None:
        self.engine = engine
        self.public_app_url = public_app_url
        self.on_broadcast = on_broadcast
        self.clock = clock
        self.flush_interval = flush_interval
        self._battles: dict[tuple[str, str], _BattleState] = {}
        self._flush_lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None
        self._stopped = False

    # ------------------------------------------------------------------ state

    def _state(self, session_id: str, block_id: str) -> _BattleState:
        key = (session_id, block_id)
        state = self._battles.get(key)
        if state is None:
            state = _BattleState()
            self._battles[key] = state
        return state

    def overlay_for_session(self, session_id: str) -> dict[str, dict[str, int]]:
        """Return ``block_id -> {participant_id: accepted_total}`` from memory."""
        overlay: dict[str, dict[str, int]] = {}
        for (sid, block_id), state in list(self._battles.items()):
            if sid == session_id and state.totals:
                overlay[block_id] = dict(state.totals)
        return overlay

    # ------------------------------------------------------------- lifecycle

    async def start(self) -> None:
        self._stopped = False
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self._stopped = True
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
        # Best-effort final flush of dirty totals on graceful shutdown.
        with contextlib.suppress(Exception):
            await self.flush_once()

    async def _loop(self) -> None:
        while not self._stopped:
            await asyncio.sleep(self.flush_interval)
            if self._stopped:
                return
            try:
                await self.flush_once()
            except asyncio.CancelledError:
                raise
            except Exception:  # pragma: no cover - keep flusher alive
                logger.exception("emoji_battle flusher tick failed")

    # ----------------------------------------------------------- finalisation

    async def mark_finalizing(self, session_id: str, block_id: str) -> None:
        """Block new total requests while a finalisation transaction runs."""
        state = self._state(session_id, block_id)
        async with state.lock:
            state.finalizing = True

    async def finish_finalizing(self, session_id: str, *, committed: bool) -> None:
        """Clear finalising flags for this session after commit/rollback."""
        for key, state in list(self._battles.items()):
            if key[0] != session_id:
                continue
            async with state.lock:
                if not state.finalizing:
                    continue
                state.finalizing = False
                if committed or (not state.totals and not state.dirty):
                    state.totals.clear()
                    state.dirty.clear()
                    self._battles.pop(key, None)

    async def flush_dirty_in_tx(
        self,
        conn: AsyncConnection,
        session_id: str,
        block_id: str,
        now: datetime,
    ) -> dict[str, int]:
        """Persist dirty totals inside the caller's transaction.

        Dirty entries are intentionally left in memory until the caller's
        transaction commits (``finish_finalizing`` drops them for finalisation;
        ``ack_flush`` clears them for non-final transitions) so a rollback does
        not lose accepted totals.
        """
        state = self._battles.get((session_id, block_id))
        if state is None:
            return {}
        async with state.lock:
            dirty = {
                participant_id: state.totals[participant_id]
                for participant_id in state.dirty
                if participant_id in state.totals
            }
        if dirty:
            await _write_totals(conn, session_id, block_id, dirty, now)
        return dirty

    # ---------------------------------------------------------------- totals

    async def submit_total(
        self,
        *,
        cookie_token: str | None,
        block_id: str,
        total: int,
    ) -> dict[str, Any]:
        """Accept a running total in memory and return the accepted value."""
        if total < 0:
            raise AppError(422, "validation_error", "Total must be a non-negative integer.")
        resolved = await _resolve_participant_session(self.engine, cookie_token)
        if resolved is None:
            raise AppError(401, "unauthenticated", _UNAUTHENTICATED_MESSAGE)
        participant_id, session_id = resolved

        for _ in range(3):
            state = self._state(session_id, block_id)
            recovery_now: datetime | None = None
            async with state.lock:
                if state.finalizing:
                    raise AppError(409, "battle_finalized", "This battle has already finished.")
                now = self.clock()
                context = await read_tx(
                    self.engine,
                    lambda conn: _load_total_context(
                        conn,
                        cookie_token=cookie_token,
                        participant_id=participant_id,
                        session_id=session_id,
                        block_id=block_id,
                    ),
                )
                round_: BattleRound | None = None
                if context.round_row is not None and context.block_state in {"ready", "active"}:
                    round_ = round_from_row(context.round_row, state=context.block_state)
                    if (
                        context.session_status == "live"
                        and context.current_block_id == block_id
                        and context.block_type == "emoji_battle"
                        and advance_round(round_, now) != round_
                    ):
                        recovery_now = now

                if recovery_now is None:
                    if context.session_status != "live":
                        if context.session_status == "paused":
                            raise AppError(409, "session_paused", "This session is paused.")
                        if context.session_status == "ended":
                            raise AppError(409, "session_ended", "This session has ended.")
                        raise AppError(409, "session_not_live", "This session is not live.")
                    if context.current_block_id != block_id or context.block_type != "emoji_battle":
                        raise AppError(
                            409, "block_not_active", "This battle is not the current block."
                        )
                    if context.block_state == "finalized":
                        raise AppError(409, "battle_finalized", "This battle has already finished.")
                    if context.block_state != "active" or round_ is None:
                        raise AppError(409, "battle_not_active", "This battle is not active.")
                    if not is_accepting_totals(round_, now):
                        raise AppError(
                            409, "battle_not_active", "This battle is not accepting totals."
                        )
                    if context.side is None:
                        raise AppError(409, "side_not_chosen", "Choose a side before tapping.")

                    previous = max(state.totals.get(participant_id, 0), context.persisted_total)
                    cap = cap_for(round_, now)
                    accepted = max(previous, min(int(total), cap))
                    if accepted > previous:
                        state.totals[participant_id] = accepted
                        state.dirty.add(participant_id)
                    return {
                        "block_id": block_id,
                        "accepted_total": accepted,
                        "side": context.side,
                        "state": "active",
                        "phase": phase_of(round_, now),
                        "remaining_ms": remaining_ms(round_, now),
                    }

            # Overdue transition: recover in a write transaction outside the
            # state lock (finalisation may need to mark this battle finalizing).
            if recovery_now is not None:
                await recover_session_battles(
                    self.engine, session_id, recovery_now, coordinator=self
                )
                continue

        raise AppError(409, "battle_not_active", "This battle is not accepting totals.")

    # ---------------------------------------------------------------- flusher

    async def flush_once(self) -> list[str]:
        """Persist all dirty battles once; return session ids that broadcast."""
        async with self._flush_lock:
            sessions_dirty: dict[str, dict[str, dict[str, int]]] = {}
            for (session_id, block_id), state in list(self._battles.items()):
                async with state.lock:
                    if state.finalizing or not state.dirty:
                        continue
                    dirty = {
                        participant_id: state.totals[participant_id]
                        for participant_id in state.dirty
                        if participant_id in state.totals
                    }
                if dirty:
                    sessions_dirty.setdefault(session_id, {})[block_id] = dirty

            changed: list[str] = []
            for session_id, blocks_dirty in sessions_dirty.items():
                if await self._flush_session(session_id, blocks_dirty):
                    changed.append(session_id)
            return changed

    async def _flush_session(
        self, session_id: str, blocks_dirty: dict[str, dict[str, int]]
    ) -> bool:
        now = self.clock()

        async def work(
            conn: AsyncConnection,
        ) -> tuple[Payloads | None, dict[str, dict[str, int]], list[str]]:
            session_row = (
                (await conn.execute(select(sessions).where(sessions.c.id == session_id)))
                .mappings()
                .one_or_none()
            )
            if session_row is None:
                return None, {}, list(blocks_dirty)

            current_block_id = (
                None
                if session_row["current_block_id"] is None
                else str(session_row["current_block_id"])
            )
            flushed: dict[str, dict[str, int]] = {}
            skipped: list[str] = []
            for block_id, dirty in blocks_dirty.items():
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
                    or str(block_row["type"]) != "emoji_battle"
                    or str(block_row["state"]) != "active"
                    or current_block_id != block_id
                ):
                    skipped.append(block_id)
                    continue
                await _write_totals(conn, session_id, block_id, dirty, now)
                flushed[block_id] = dict(dirty)

            if not flushed:
                return None, {}, skipped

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
            payloads = await build_payloads(
                conn,
                updated,
                public_app_url=self.public_app_url,
                battle_overlay=self.overlay_for_session(session_id),
            )
            return payloads, flushed, skipped

        payloads, flushed, skipped = await write_tx(self.engine, work, session_id=session_id)
        for block_id in skipped:
            await self._clear_inactive(session_id, block_id)
        if payloads is None:
            return False
        # The transaction committed: clear dirty markers now (leaving newer
        # unflushed values dirty) so a callback failure cannot cause a re-flush.
        for block_id, dirty in flushed.items():
            await self.ack_flush(session_id, block_id, dirty)
        host_state, public_state, own_submissions = payloads
        if self.on_broadcast is not None:
            try:
                self.on_broadcast(session_id, host_state, public_state, own_submissions)
            except Exception:  # pragma: no cover - keep flusher alive
                logger.exception("emoji_battle broadcast callback failed")
        return True

    async def ack_flush(self, session_id: str, block_id: str, flushed: Mapping[str, int]) -> None:
        """Clear dirty markers only when memory still holds the flushed value."""
        state = self._battles.get((session_id, block_id))
        if state is None:
            return
        async with state.lock:
            for participant_id, total in flushed.items():
                if state.totals.get(participant_id) == total:
                    state.dirty.discard(participant_id)

    async def _clear_inactive(self, session_id: str, block_id: str) -> None:
        state = self._battles.get((session_id, block_id))
        if state is None:
            return
        async with state.lock:
            if state.finalizing:
                return
            state.dirty.clear()
            state.totals.clear()
            self._battles.pop((session_id, block_id), None)
