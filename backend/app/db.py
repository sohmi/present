"""SQLite engine setup and explicit transaction helpers.

Verified against Python 3.11.9, SQLAlchemy 2.1.10 and aiosqlite 0.22.1.

The sqlite3/aiosqlite driver runs in manual-transaction mode
(``isolation_level = None``), so the driver never starts transactions on its
own. SQLAlchemy's public ``begin`` event emits exactly one explicit
``BEGIN <mode>`` per transaction: ``BEGIN DEFERRED`` by default (used by
:func:`read_tx`) and ``BEGIN IMMEDIATE`` for :func:`write_tx` through the
``sqlite_begin`` execution option.
"""

from __future__ import annotations

import asyncio
import logging
import random
from collections.abc import Awaitable, Callable
from contextlib import nullcontext
from pathlib import Path
from typing import Any, TypeVar

from sqlalchemy import event
from sqlalchemy.engine import Connection as SyncConnection
from sqlalchemy.engine import make_url
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

logger = logging.getLogger(__name__)

T = TypeVar("T")

BUSY_TIMEOUT_MS = 5000
MAX_WRITE_ATTEMPTS = 3
BACKOFF_MIN_SECONDS = 0.025
BACKOFF_MAX_SECONDS = 0.100

# Patchable in tests.
_sleep = asyncio.sleep

# Process-local per-session locks (single-process slice only).
_session_locks: dict[str, asyncio.Lock] = {}


class BusyError(Exception):
    """Raised when SQLite stayed busy across every write attempt.

    Maps to HTTP 503 ``{"code": "busy", "retryable": true}`` with
    ``Retry-After: 1`` when surfaced by the API layer.
    """

    code = "busy"
    retryable = True
    retry_after = 1

    def __init__(self) -> None:
        super().__init__("Database is busy; retry the request.")


def ensure_database_directory(database_url: str) -> None:
    """Create the parent directory for file-backed SQLite databases."""
    url = make_url(database_url)
    if not url.drivername.startswith("sqlite"):
        return
    database = url.database
    if not database or database == ":memory:" or database.startswith("file:"):
        return
    Path(database).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)


def create_db_engine(
    database_url: str,
    *,
    echo: bool = False,
    busy_timeout_ms: int = BUSY_TIMEOUT_MS,
) -> AsyncEngine:
    """Create an async SQLAlchemy engine configured for the slice's SQLite rules."""
    ensure_database_directory(database_url)
    engine = create_async_engine(
        database_url,
        echo=echo,
        connect_args={"timeout": busy_timeout_ms / 1000.0},
    )

    @event.listens_for(engine.sync_engine, "connect")
    def _on_connect(dbapi_connection: Any, connection_record: Any) -> None:
        # Take transaction control away from the sqlite3/aiosqlite driver.
        dbapi_connection.isolation_level = None
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute(f"PRAGMA busy_timeout={int(busy_timeout_ms)}")
            cursor.execute("PRAGMA synchronous=FULL")
        finally:
            cursor.close()

    @event.listens_for(engine.sync_engine, "begin")
    def _on_begin(conn: SyncConnection) -> None:
        # Every SQLAlchemy transaction starts with exactly one explicit BEGIN.
        # write_tx selects IMMEDIATE via execution options; read_tx uses the
        # default DEFERRED (a snapshot read transaction).
        mode = conn.get_execution_options().get("sqlite_begin", "DEFERRED")
        conn.exec_driver_sql("BEGIN " + mode)

    return engine


def _is_busy_error(exc: OperationalError) -> bool:
    message = str(exc.orig if exc.orig is not None else exc).lower()
    return "locked" in message or "busy" in message


def _lock_for_session(session_id: str) -> asyncio.Lock:
    lock = _session_locks.get(session_id)
    if lock is None:
        lock = asyncio.Lock()
        _session_locks[session_id] = lock
    return lock


async def read_tx(
    engine: AsyncEngine,
    work: Callable[[AsyncConnection], Awaitable[T]],
) -> T:
    """Run ``work(conn)`` inside one explicit ``BEGIN DEFERRED`` transaction.

    SQLite takes a consistent snapshot on the first read and keeps it until the
    transaction ends, so every read in ``work`` sees the same data even if other
    connections commit in between. Commits on return; rolls back if ``work``
    raises. Use this for all snapshot reads; ``work`` must only read.
    """
    async with engine.begin() as conn:
        return await work(conn)


async def write_tx(
    engine: AsyncEngine,
    work: Callable[[AsyncConnection], Awaitable[T]],
    *,
    session_id: str | None = None,
) -> T:
    """Run ``work(conn)`` inside one explicit ``BEGIN IMMEDIATE`` transaction.

    - Commits after ``work`` returns; rolls back if ``work`` raises.
    - Retries the whole ``work`` callable up to 3 attempts on SQLite
      busy/locked errors with a jittered 25-100 ms backoff, then raises
      :class:`BusyError`.
    - When ``session_id`` is given, holds the process-local per-session
      ``asyncio.Lock`` for the duration (including retries).
    - ``work`` must only use ``conn`` and must not issue transaction control.
    """
    lock = _lock_for_session(session_id) if session_id is not None else None
    lock_cm: Any = lock if lock is not None else nullcontext()

    async with lock_cm:
        attempt = 1
        while True:
            try:
                async with engine.execution_options(sqlite_begin="IMMEDIATE").begin() as conn:
                    return await work(conn)
            except OperationalError as exc:
                if not _is_busy_error(exc):
                    raise
                if attempt >= MAX_WRITE_ATTEMPTS:
                    raise BusyError() from exc
                delay = random.uniform(BACKOFF_MIN_SECONDS, BACKOFF_MAX_SECONDS)
                logger.warning(
                    "write_tx busy on attempt %d/%d; retrying in %.3fs",
                    attempt,
                    MAX_WRITE_ATTEMPTS,
                    delay,
                )
                await _sleep(delay)
                attempt += 1
