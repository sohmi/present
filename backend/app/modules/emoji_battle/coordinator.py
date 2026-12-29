"""In-memory emoji_battle totals, 250 ms dirty flush and grouped broadcasts.

Accepted running totals, round state, player sides and participant auth live
in memory per session/battle; ``POST /participant/emoji-battle/total`` validates
and accepts taps from that cache with no DB reads or writes, and lifecycle
actions refresh the cache after commit. A background flusher persists dirty
totals every 250 ms in one
transaction per session (one ``sessions.revision`` bump and one broadcast per
session), grouped across all dirty battles in that session. Before finalisation
the coordinator flushes dirty totals inside the same transaction that freezes
the final result, so saved totals always match accepted totals.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.errors import AppError
from app.core.security import hash_token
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
from app.modules.participants.service import PARTICIPANT_TTL, resolve_cookie_participant
from app.modules.sessions.snapshots import build_payloads
from app.schema import (
    emoji_battle_participants,
    emoji_battle_rounds,
    participants,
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
    block_state: str | None = None
    round_: BattleRound | None = None
    sides: dict[str, int] = field(default_factory=dict)
    persisted_totals: dict[str, int] = field(default_factory=dict)
    loaded: bool = False
    accepted_taps: int = 0
    rejected_taps: int = 0
    slowest_save_ms: float = 0.0
    finalize_started_at: float | None = None
    summary_logged: bool = False


@dataclass(frozen=True)
class BattleCacheSnapshot:
    """Lifecycle cache data read from one committed transaction."""

    session_id: str
    revision: int
    status: str
    current_block_id: str | None
    current_block_type: str | None
    block_state: str | None
    round_: BattleRound | None
    sides: Mapping[str, int]
    persisted_totals: Mapping[str, int]


@dataclass(frozen=True)
class _SessionState:
    revision: int
    status: str
    current_block_id: str | None
    current_block_type: str | None


@dataclass(frozen=True)
class _ParticipantAuth:
    participant_id: str
    session_id: str
    joined_at: str


async def _load_cache_snapshot(
    conn: AsyncConnection, session_id: str
) -> BattleCacheSnapshot | None:
    session_row = (
        (await conn.execute(select(sessions).where(sessions.c.id == session_id)))
        .mappings()
        .one_or_none()
    )
    if session_row is None:
        return None
    raw_current = session_row["current_block_id"]
    current_block_id = None if raw_current is None else str(raw_current)
    current_block_type: str | None = None
    block_state: str | None = None
    round_: BattleRound | None = None
    sides: dict[str, int] = {}
    persisted_totals: dict[str, int] = {}
    if current_block_id is not None:
        block_row = (
            (
                await conn.execute(
                    select(session_blocks).where(
                        session_blocks.c.session_id == session_id,
                        session_blocks.c.block_id == current_block_id,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        if block_row is not None:
            current_block_type = str(block_row["type"])
            block_state = str(block_row["state"])
        if current_block_type == "emoji_battle":
            round_row = (
                (
                    await conn.execute(
                        select(emoji_battle_rounds).where(
                            emoji_battle_rounds.c.session_id == session_id,
                            emoji_battle_rounds.c.block_id == current_block_id,
                        )
                    )
                )
                .mappings()
                .one_or_none()
            )
            round_ = (
                round_from_row(round_row, state=block_state)
                if round_row is not None
                else BattleRound(state=block_state or "pending")
            )
            participant_result = await conn.execute(
                select(
                    emoji_battle_participants.c.participant_id,
                    emoji_battle_participants.c.side,
                    emoji_battle_participants.c.total,
                ).where(
                    emoji_battle_participants.c.session_id == session_id,
                    emoji_battle_participants.c.block_id == current_block_id,
                )
            )
            for row in participant_result.mappings().all():
                participant_id = str(row["participant_id"])
                sides[participant_id] = int(row["side"])
                persisted_totals[participant_id] = int(row["total"])
    return BattleCacheSnapshot(
        session_id=session_id,
        revision=int(session_row["revision"]),
        status=str(session_row["status"]),
        current_block_id=current_block_id,
        current_block_type=current_block_type,
        block_state=block_state,
        round_=round_,
        sides=sides,
        persisted_totals=persisted_totals,
    )


async def _load_restore_data(
    conn: AsyncConnection,
) -> tuple[list[BattleCacheSnapshot], dict[str, _ParticipantAuth]]:
    result = await conn.execute(
        select(sessions.c.id)
        .join(
            session_blocks,
            (session_blocks.c.session_id == sessions.c.id)
            & (session_blocks.c.block_id == sessions.c.current_block_id),
        )
        .where(
            sessions.c.status != "ended",
            session_blocks.c.type == "emoji_battle",
        )
    )
    snapshots: list[BattleCacheSnapshot] = []
    for (session_id,) in result.all():
        snapshot = await _load_cache_snapshot(conn, str(session_id))
        if snapshot is not None:
            snapshots.append(snapshot)

    cutoff = to_iso(utc_now() - PARTICIPANT_TTL)
    auth_result = await conn.execute(
        select(
            participants.c.token_hash,
            participants.c.id,
            participants.c.session_id,
            participants.c.joined_at,
        ).where(participants.c.joined_at > cutoff)
    )
    auth: dict[str, _ParticipantAuth] = {}
    for row in auth_result.mappings().all():
        auth[str(row["token_hash"])] = _ParticipantAuth(
            participant_id=str(row["id"]),
            session_id=str(row["session_id"]),
            joined_at=str(row["joined_at"]),
        )
    return snapshots, auth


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
        self._sessions: dict[str, _SessionState] = {}
        self._participants: dict[str, _ParticipantAuth] = {}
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

    async def apply_snapshot(self, snapshot: BattleCacheSnapshot | None) -> None:
        """Apply lifecycle cache data captured from a committed transaction."""
        if snapshot is None:
            return
        cached = self._sessions.get(snapshot.session_id)
        if cached is not None and snapshot.revision < cached.revision:
            return
        self._sessions[snapshot.session_id] = _SessionState(
            revision=snapshot.revision,
            status=snapshot.status,
            current_block_id=snapshot.current_block_id,
            current_block_type=snapshot.current_block_type,
        )
        if snapshot.current_block_type != "emoji_battle" or snapshot.current_block_id is None:
            return
        state = self._state(snapshot.session_id, snapshot.current_block_id)
        async with state.lock:
            state.block_state = snapshot.block_state
            state.round_ = snapshot.round_
            state.sides.update(snapshot.sides)
            state.persisted_totals = dict(snapshot.persisted_totals)
            state.loaded = True

    async def capture_snapshot(
        self, conn: AsyncConnection, session_id: str
    ) -> BattleCacheSnapshot | None:
        """Read lifecycle cache data inside the caller's transaction."""
        return await _load_cache_snapshot(conn, session_id)

    async def refresh_session(self, session_id: str) -> None:
        """Re-read one session's cache from the database."""

        async def work(conn: AsyncConnection) -> BattleCacheSnapshot | None:
            return await _load_cache_snapshot(conn, session_id)

        await self.apply_snapshot(await read_tx(self.engine, work))

    async def record_side(
        self, session_id: str, block_id: str, participant_id: str, side: int
    ) -> None:
        """Cache a committed side choice without another database read."""
        state = self._state(session_id, block_id)
        async with state.lock:
            state.sides[participant_id] = side

    def remember_participant(
        self,
        cookie_token: str | None,
        participant_id: str,
        session_id: str,
        joined_at: str,
    ) -> None:
        """Cache a committed join/rejoin token so taps skip the auth query."""
        if not cookie_token or len(cookie_token) > 256:
            return
        self._participants[hash_token(cookie_token)] = _ParticipantAuth(
            participant_id=participant_id,
            session_id=session_id,
            joined_at=joined_at,
        )

    async def _resolve_authenticated_participant(
        self, cookie_token: str | None
    ) -> tuple[str, str] | None:
        if not cookie_token or len(cookie_token) > 256:
            return None
        digest = hash_token(cookie_token)
        cutoff = to_iso(utc_now() - PARTICIPANT_TTL)
        cached = self._participants.get(digest)
        if cached is not None:
            if cached.joined_at > cutoff:
                return cached.participant_id, cached.session_id
            self._participants.pop(digest, None)
            return None

        async def work(conn: AsyncConnection) -> tuple[str, str, str] | None:
            row = await resolve_cookie_participant(conn, cookie_token)
            if row is None:
                return None
            return str(row["id"]), str(row["session_id"]), str(row["joined_at"])

        resolved = await read_tx(self.engine, work)
        if resolved is None:
            return None
        participant_id, session_id, joined_at = resolved
        self._participants[digest] = _ParticipantAuth(
            participant_id=participant_id,
            session_id=session_id,
            joined_at=joined_at,
        )
        return participant_id, session_id

    # ------------------------------------------------------------- lifecycle

    async def start(self) -> None:
        self._stopped = False
        try:
            snapshots, auth_entries = await read_tx(self.engine, _load_restore_data)
        except OperationalError:
            # A brand-new/unmigrated database has no battle tables yet.
            logger.info("Battle cache tables unavailable; skipping startup cache restore")
        else:
            self._participants.update(auth_entries)
            for snapshot in snapshots:
                await self.apply_snapshot(snapshot)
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
            if state.finalize_started_at is None:
                state.finalize_started_at = time.perf_counter()

    async def finish_finalizing(self, session_id: str, *, committed: bool) -> None:
        """Clear finalising flags for this session after commit/rollback."""
        summaries: list[tuple[str, str, int, int, int, float]] = []
        for key, state in list(self._battles.items()):
            if key[0] != session_id:
                continue
            async with state.lock:
                if not state.finalizing:
                    continue
                state.finalizing = False
                if committed:
                    if state.finalize_started_at is not None:
                        elapsed_ms = (time.perf_counter() - state.finalize_started_at) * 1000.0
                        if elapsed_ms > state.slowest_save_ms:
                            state.slowest_save_ms = elapsed_ms
                        state.finalize_started_at = None
                    if not state.summary_logged:
                        state.summary_logged = True
                        summaries.append(
                            (
                                key[0],
                                key[1],
                                len(state.sides),
                                state.accepted_taps,
                                state.rejected_taps,
                                state.slowest_save_ms,
                            )
                        )
                    state.totals.clear()
                    state.dirty.clear()
                else:
                    state.finalize_started_at = None
                    if not state.totals and not state.dirty:
                        self._battles.pop(key, None)
        for session_id, block_id, players, accepted, rejected, slowest_save_ms in summaries:
            logger.info(
                "emoji_battle round summary session_id=%s block_id=%s players=%d "
                "accepted_taps=%d rejected_taps=%d slowest_save_ms=%.2f",
                session_id,
                block_id,
                players,
                accepted,
                rejected,
                slowest_save_ms,
            )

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

    async def _note_rejected_tap(self, session_id: str, block_id: str) -> None:
        state = self._battles.get((session_id, block_id))
        if state is None:
            return
        async with state.lock:
            if not state.summary_logged:
                state.rejected_taps += 1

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
        resolved = await self._resolve_authenticated_participant(cookie_token)
        if resolved is None:
            raise AppError(401, "unauthenticated", _UNAUTHENTICATED_MESSAGE)
        participant_id, session_id = resolved

        for _ in range(3):
            session_state = self._sessions.get(session_id)
            if session_state is None:
                await self.refresh_session(session_id)
                session_state = self._sessions.get(session_id)
            if session_state is None:
                raise AppError(401, "unauthenticated", _UNAUTHENTICATED_MESSAGE)

            if session_state.status != "live":
                await self._note_rejected_tap(session_id, block_id)
                if session_state.status == "paused":
                    raise AppError(409, "session_paused", "This session is paused.")
                if session_state.status == "ended":
                    raise AppError(409, "session_ended", "This session has ended.")
                raise AppError(409, "session_not_live", "This session is not live.")
            if (
                session_state.current_block_id != block_id
                or session_state.current_block_type != "emoji_battle"
            ):
                await self._note_rejected_tap(session_id, block_id)
                raise AppError(409, "block_not_active", "This battle is not the current block.")

            state = self._battles.get((session_id, block_id))
            if state is None or not state.loaded:
                await self.refresh_session(session_id)
                continue

            recovery_now: datetime | None = None
            async with state.lock:
                if state.finalizing:
                    if not state.summary_logged:
                        state.rejected_taps += 1
                    raise AppError(409, "battle_finalized", "This battle has already finished.")
                now = self.clock()
                round_ = state.round_
                block_state = state.block_state
                if (
                    block_state in {"ready", "active"}
                    and round_ is not None
                    and advance_round(round_, now) != round_
                ):
                    recovery_now = now
                else:
                    if block_state == "finalized":
                        if not state.summary_logged:
                            state.rejected_taps += 1
                        raise AppError(409, "battle_finalized", "This battle has already finished.")
                    if block_state != "active" or round_ is None:
                        if not state.summary_logged:
                            state.rejected_taps += 1
                        raise AppError(409, "battle_not_active", "This battle is not active.")
                    if not is_accepting_totals(round_, now):
                        if not state.summary_logged:
                            state.rejected_taps += 1
                        raise AppError(
                            409, "battle_not_active", "This battle is not accepting totals."
                        )
                    side = state.sides.get(participant_id)
                    if side is None:
                        if not state.summary_logged:
                            state.rejected_taps += 1
                        raise AppError(409, "side_not_chosen", "Choose a side before tapping.")

                    previous = max(
                        state.totals.get(participant_id, 0),
                        state.persisted_totals.get(participant_id, 0),
                    )
                    cap = cap_for(round_, now)
                    accepted = max(previous, min(int(total), cap))
                    if accepted > previous:
                        state.totals[participant_id] = accepted
                        state.dirty.add(participant_id)
                    state.accepted_taps += 1
                    return {
                        "block_id": block_id,
                        "accepted_total": accepted,
                        "side": side,
                        "state": "active",
                        "phase": phase_of(round_, now),
                        "remaining_ms": remaining_ms(round_, now),
                    }

            # Overdue transition: recover in a write transaction outside the
            # state lock (finalisation may need to mark this battle finalizing).
            if recovery_now is not None:
                recovered = await recover_session_battles(
                    self.engine, session_id, recovery_now, coordinator=self
                )
                if not recovered:
                    await self.refresh_session(session_id)
                continue

        await self._note_rejected_tap(session_id, block_id)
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

        started = time.perf_counter()
        payloads, flushed, skipped = await write_tx(self.engine, work, session_id=session_id)
        save_ms = (time.perf_counter() - started) * 1000.0
        for block_id in flushed:
            state = self._battles.get((session_id, block_id))
            if state is None:
                continue
            async with state.lock:
                if not state.summary_logged and save_ms > state.slowest_save_ms:
                    state.slowest_save_ms = save_ms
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
                    state.persisted_totals[participant_id] = max(
                        state.persisted_totals.get(participant_id, 0), int(total)
                    )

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
