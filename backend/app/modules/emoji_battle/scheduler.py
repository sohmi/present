"""Deadline scheduler and overdue recovery for emoji_battle (PLAN.md §15).

The scheduler is process-local and single-process like the rest of the slice.
It wakes at the earliest battle deadline, advances the round in a transaction
(``ready → active → grace → finalized``), and calls an optional ``on_changed``
callback after commit (used by the realtime layer to broadcast). Startup and
request paths also call the recovery helpers directly, so a missed wake-up or
restart still finalizes overdue rounds.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.time import utc_now
from app.modules.emoji_battle.service import (
    load_active_battle_deadlines,
    load_session_battle_deadline,
    recover_overdue_battles,
    recover_session_battles,
)

if TYPE_CHECKING:
    from app.modules.emoji_battle.coordinator import BattleCoordinator

logger = logging.getLogger(__name__)

Clock = Callable[[], datetime]
ChangedCallback = Callable[[str], Awaitable[None]]


class BattleScheduler:
    """Wake at battle deadlines and advance/finalize rounds."""

    def __init__(
        self,
        engine: AsyncEngine,
        *,
        clock: Clock = utc_now,
        on_changed: ChangedCallback | None = None,
        max_sleep_seconds: float = 1.0,
        coordinator: BattleCoordinator | None = None,
    ) -> None:
        self.engine = engine
        self.clock = clock
        self.on_changed = on_changed
        self.max_sleep_seconds = max_sleep_seconds
        self.coordinator = coordinator
        self._deadlines: dict[str, datetime] = {}
        self._wake = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._stopped = False

    async def start(self) -> None:
        """Recover overdue battles and start the background loop."""
        self._stopped = False
        await self.recover_and_seed()
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self._stopped = True
        self._wake.set()
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task

    async def recover_and_seed(self, now: datetime | None = None) -> list[str]:
        """Startup recovery: advance overdue rounds, then seed deadlines."""
        moment = now or self.clock()
        try:
            changed = await recover_overdue_battles(
                self.engine, moment, coordinator=self.coordinator
            )
        except OperationalError:
            # A brand-new/unmigrated database has no battle tables yet.
            logger.info("Battle tables unavailable; skipping startup recovery")
            self._deadlines = {}
            self._wake.set()
            return []
        for session_id in changed:
            await self._notify(session_id)
        try:
            self._deadlines = await load_active_battle_deadlines(self.engine)
        except OperationalError:
            logger.info("Battle tables unavailable; starting with no deadlines")
            self._deadlines = {}
        self._wake.set()
        return changed

    def schedule(self, session_id: str, deadline: datetime | None) -> None:
        if deadline is None:
            self._deadlines.pop(session_id, None)
        else:
            self._deadlines[session_id] = deadline
        self._wake.set()

    def unschedule(self, session_id: str) -> None:
        self._deadlines.pop(session_id, None)
        self._wake.set()

    async def refresh(self, session_id: str) -> None:
        """Re-read one session's next deadline after a control action."""
        deadline = await load_session_battle_deadline(self.engine, session_id)
        self.schedule(session_id, deadline)

    async def tick(self, now: datetime | None = None) -> list[str]:
        """Advance every session whose scheduled deadline is due at ``now``."""
        moment = now or self.clock()
        due = [
            session_id
            for session_id, deadline in list(self._deadlines.items())
            if deadline <= moment
        ]
        changed: list[str] = []
        for session_id in due:
            if await recover_session_battles(
                self.engine, session_id, moment, coordinator=self.coordinator
            ):
                changed.append(session_id)
            # Notify even when a request path already recovered the round, so
            # sockets still receive the transition snapshot.
            await self._notify(session_id)
        if due:
            self._deadlines = await load_active_battle_deadlines(self.engine)
        return changed

    async def _notify(self, session_id: str) -> None:
        if self.on_changed is None:
            return
        try:
            await self.on_changed(session_id)
        except Exception:  # pragma: no cover - defensive during shutdown
            logger.exception("Battle scheduler callback failed for session %s", session_id)

    async def _loop(self) -> None:
        while not self._stopped:
            now = self.clock()
            deadlines = [deadline for deadline in self._deadlines.values()]
            if deadlines:
                earliest = min(deadlines)
                delay = max(0.0, (earliest - now).total_seconds())
                delay = min(delay, self.max_sleep_seconds)
            else:
                delay = self.max_sleep_seconds
            self._wake.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), timeout=delay)
            if self._stopped:
                return
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:  # pragma: no cover - keep scheduler alive
                logger.exception("Battle scheduler tick failed")
