"""Process-local WebSocket registry, coalescing mailbox and sender tasks (PLAN.md §7).

Everything here is single-process only: the registry, derived connected count
and presence fields live in memory and never persist. Each accepted socket gets
a dedicated sender task with a one-slot "latest snapshot" mailbox. A queued
snapshot is replaced only by one with the same or a higher ``revision``; presence
is read from this registry immediately before sending, not at enqueue time.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Protocol

from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.sessions.projections import with_participant_submission, with_presence

if TYPE_CHECKING:
    from app.modules.emoji_battle.coordinator import BattleCoordinator

logger = logging.getLogger(__name__)

WS_SEND_TIMEOUT_SECONDS = 5.0
CLOSE_TIMEOUT_SECONDS = 1.0


class WebSocketLike(Protocol):
    async def send_json(self, data: Any) -> None: ...
    async def close(self, code: int = 1000, reason: str | None = None) -> None: ...


class SocketConnection:
    """One accepted WebSocket plus its one-slot coalescing snapshot mailbox."""

    def __init__(
        self,
        websocket: WebSocketLike,
        *,
        hub: RealtimeHub,
        role: str,
        session_id: str,
        participant_id: str | None = None,
    ) -> None:
        self.websocket = websocket
        self.hub = hub
        self.role = role
        self.session_id = session_id
        self.participant_id = participant_id
        self._pending: dict[str, Any] | None = None
        self._wake = asyncio.Event()
        self._stopped = False
        self.failing = False
        self.task: asyncio.Task[None] | None = None

    @property
    def pending_revision(self) -> int | None:
        if self._pending is None:
            return None
        return int(self._pending["revision"])

    def offer(self, payload: Mapping[str, Any]) -> bool:
        """Queue ``payload``; replace only when revision >= queued revision.

        Returns True when the mailbox now holds the offered snapshot.
        """
        if self._stopped:
            return False
        revision = int(payload["revision"])
        pending = self._pending
        if pending is not None and revision < int(pending["revision"]):
            return False
        self._pending = dict(payload)
        self._wake.set()
        return True

    def stop(self) -> None:
        self._stopped = True
        self._pending = None
        self._wake.set()

    async def sender_loop(self) -> None:
        """Send the latest queued snapshot until stopped; drop on failure/timeout."""
        while True:
            await self._wake.wait()
            self._wake.clear()
            if self._stopped:
                return
            payload = self._pending
            self._pending = None
            if payload is None:
                continue
            outgoing = self.hub.prepare_outgoing(self, payload)
            try:
                await asyncio.wait_for(
                    self.websocket.send_json(outgoing),
                    timeout=self.hub.send_timeout,
                )
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.info(
                    "Dropping slow/failed WebSocket session=%s role=%s",
                    self.session_id,
                    self.role,
                )
                self.failing = True
                await self.hub.cleanup_failed_socket(self)
                return


class RealtimeHub:
    """Registry of open sockets per session plus broadcast helpers."""

    def __init__(
        self,
        engine: AsyncEngine | None = None,
        *,
        public_app_url: str | None = None,
        send_timeout: float | None = None,
    ) -> None:
        self.engine = engine
        self.public_app_url = public_app_url
        self.coordinator: BattleCoordinator | None = None
        self.send_timeout = WS_SEND_TIMEOUT_SECONDS if send_timeout is None else send_timeout
        self._sockets: dict[str, dict[str, set[SocketConnection]]] = {}
        self._participant_sockets: dict[str, dict[str, set[SocketConnection]]] = {}

    # ------------------------------------------------------------------ registry

    def register(self, conn: SocketConnection) -> None:
        roles = self._sockets.setdefault(conn.session_id, {"host": set(), "public": set()})
        roles[conn.role].add(conn)
        if conn.participant_id is not None:
            by_participant = self._participant_sockets.setdefault(conn.session_id, {})
            by_participant.setdefault(conn.participant_id, set()).add(conn)

    def unregister(self, conn: SocketConnection) -> bool:
        """Remove ``conn``; return True only if it was still registered."""
        removed = False
        roles = self._sockets.get(conn.session_id)
        if roles is not None:
            role_set = roles.get(conn.role)
            if role_set is not None and conn in role_set:
                role_set.discard(conn)
                removed = True
            if not roles.get("host") and not roles.get("public"):
                self._sockets.pop(conn.session_id, None)
        if conn.participant_id is not None:
            by_participant = self._participant_sockets.get(conn.session_id)
            if by_participant is not None:
                participant_set = by_participant.get(conn.participant_id)
                if participant_set is not None:
                    participant_set.discard(conn)
                    if not participant_set:
                        by_participant.pop(conn.participant_id, None)
                if not by_participant:
                    self._participant_sockets.pop(conn.session_id, None)
        return removed

    def connected_participant_ids(self, session_id: str) -> set[str]:
        """Unique participant IDs with at least one open participant socket."""
        by_participant = self._participant_sockets.get(session_id, {})
        return {participant_id for participant_id, sockets in by_participant.items() if sockets}

    def connected_count(self, session_id: str) -> int:
        return len(self.connected_participant_ids(session_id))

    def host_sockets(self, session_id: str) -> set[SocketConnection]:
        return set(self._sockets.get(session_id, {}).get("host", set()))

    def public_sockets(self, session_id: str) -> set[SocketConnection]:
        return set(self._sockets.get(session_id, {}).get("public", set()))

    def total_sockets(self) -> int:
        return sum(len(roles["host"]) + len(roles["public"]) for roles in self._sockets.values())

    # ---------------------------------------------------------------- projection

    def decorate_host_state(self, host_state: Mapping[str, Any], session_id: str) -> dict[str, Any]:
        """Fill presence for a REST host response from the current registry."""
        return with_presence(host_state, self.connected_participant_ids(session_id))

    def prepare_outgoing(
        self, conn: SocketConnection, payload: Mapping[str, Any]
    ) -> dict[str, Any]:
        """Apply registry presence (and per-participant fields) right before send."""
        if conn.role == "host":
            return with_presence(payload, self.connected_participant_ids(conn.session_id))
        return dict(payload)

    # ---------------------------------------------------------------- broadcasts

    def broadcast_host(self, session_id: str, host_state: Mapping[str, Any]) -> None:
        for conn in self.host_sockets(session_id):
            conn.offer(host_state)

    def broadcast(
        self,
        session_id: str,
        *,
        host_state: Mapping[str, Any],
        public_state: Mapping[str, Any],
        own_submissions: Mapping[str, Any] | None = None,
    ) -> None:
        """Enqueue host and public snapshots after a committed mutation."""
        self.broadcast_host(session_id, host_state)
        for conn in self.public_sockets(session_id):
            payload: Mapping[str, Any] = public_state
            if conn.participant_id is not None:
                own_submission = (
                    None if own_submissions is None else own_submissions.get(conn.participant_id)
                )
                payload = with_participant_submission(
                    public_state,
                    host_state,
                    own_submission,
                    participant_id=conn.participant_id,
                )
            conn.offer(payload)

    async def refresh_host_presence(self, session_id: str) -> None:
        """Read a fresh host snapshot from the DB and enqueue it to host sockets."""
        if self.engine is None or self.public_app_url is None:
            return
        from app.modules.sessions import service as sessions_service

        try:
            host_state = await sessions_service.read_host_state(
                self.engine,
                session_id,
                public_app_url=self.public_app_url,
                coordinator=self.coordinator,
            )
        except Exception:  # pragma: no cover - defensive during shutdown
            logger.exception("Failed to read host snapshot for presence refresh")
            return
        if host_state is not None:
            self.broadcast_host(session_id, host_state)

    # ------------------------------------------------------------ failure cleanup

    async def cleanup_failed_socket(self, conn: SocketConnection) -> None:
        """Remove a failed/timed-out socket and refresh host presence."""
        removed = self.unregister(conn)
        conn.stop()
        with contextlib.suppress(Exception):
            await asyncio.wait_for(conn.websocket.close(code=1011), timeout=CLOSE_TIMEOUT_SECONDS)
        if removed and conn.participant_id is not None:
            await self.refresh_host_presence(conn.session_id)

    async def close_all(self) -> None:
        """Stop all sockets/tasks on application shutdown."""
        connections: list[SocketConnection] = []
        for roles in self._sockets.values():
            connections.extend(roles.get("host", set()))
            connections.extend(roles.get("public", set()))
        for conn in connections:
            self.unregister(conn)
            conn.stop()
        current = asyncio.current_task()
        sender_tasks = [
            conn.task for conn in connections if conn.task is not None and conn.task is not current
        ]
        for task in sender_tasks:
            task.cancel()
        if sender_tasks:
            await asyncio.gather(*sender_tasks, return_exceptions=True)
