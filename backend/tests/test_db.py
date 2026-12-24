"""M0 proof tests for SQLite engine configuration, ``write_tx`` and ``read_tx``.

These tests exercise the real SQLAlchemy / aiosqlite stack against temporary
SQLite files and inspect the SQL actually emitted (through SQLAlchemy's SQL log
and the ``before_cursor_execute`` event) as well as transaction semantics.

Note on SQLAlchemy's echo log: every explicit ``engine.begin()`` emits the
lifecycle log label ``BEGIN (implicit)``. That label is produced by SQLAlchemy
itself and is not SQL sent to SQLite. The actual statements sent to SQLite are
captured in ``SqlLog.statements`` via ``before_cursor_execute`` and begin with
our one explicit ``BEGIN DEFERRED`` (read_tx) or ``BEGIN IMMEDIATE`` (write_tx).
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any

import app.db as db
import pytest
from app.db import (
    BACKOFF_MAX_SECONDS,
    BACKOFF_MIN_SECONDS,
    MAX_WRITE_ATTEMPTS,
    BusyError,
    create_db_engine,
    read_tx,
    write_tx,
)
from sqlalchemy import event, text
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

_RAW_TX_LOGS = frozenset({"BEGIN", "BEGIN IMMEDIATE", "BEGIN DEFERRED", "COMMIT", "ROLLBACK"})


class _RecordHandler(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(record.getMessage())


class SqlLog:
    """Captures SQLAlchemy's SQL log plus raw statements for one engine."""

    def __init__(self, engine: AsyncEngine) -> None:
        self.statements: list[str] = []
        self._engine = engine
        self._handler = _RecordHandler()
        self._logger = logging.getLogger("sqlalchemy.engine.Engine")
        self._old_level = self._logger.level

        def _before_cursor_execute(
            conn: Any,
            cursor: Any,
            statement: str,
            parameters: Any,
            context: Any,
            executemany: bool,
        ) -> None:
            self.statements.append(statement)

        self._before_cursor_execute = _before_cursor_execute
        event.listen(engine.sync_engine, "before_cursor_execute", _before_cursor_execute)
        self._logger.setLevel(logging.INFO)
        self._logger.addHandler(self._handler)

    @property
    def logged(self) -> list[str]:
        return list(self._handler.messages)

    def clear(self) -> None:
        self._handler.messages.clear()
        self.statements.clear()

    def close(self) -> None:
        self._logger.removeHandler(self._handler)
        self._logger.setLevel(self._old_level)
        event.remove(self._engine.sync_engine, "before_cursor_execute", self._before_cursor_execute)


def _sql_log(engine: AsyncEngine) -> tuple[SqlLog, Callable[[], None]]:
    log = SqlLog(engine)
    return log, log.close


def _executed_begins(log: SqlLog) -> list[str]:
    """Transaction-control statements actually executed as SQL, in order."""
    return [statement for statement in log.statements if statement.startswith("BEGIN")]


def _tx_log_lines(log: SqlLog) -> list[str]:
    """Raw BEGIN/COMMIT/ROLLBACK log lines (excluding SQLAlchemy lifecycle labels)."""
    return [message for message in log.logged if message in _RAW_TX_LOGS]


@asynccontextmanager
async def _engine(
    tmp_path: Any, name: str = "test.db", **kwargs: Any
) -> AsyncIterator[AsyncEngine]:
    engine = create_db_engine(f"sqlite+aiosqlite:///{tmp_path / name}", **kwargs)
    try:
        yield engine
    finally:
        await engine.dispose()


async def _create_log_table(engine: AsyncEngine) -> None:
    async def work(conn: AsyncConnection) -> None:
        await conn.exec_driver_sql(
            "CREATE TABLE tx_log ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "tx TEXT NOT NULL, "
            "n INTEGER NOT NULL, "
            "UNIQUE (tx, n))"
        )

    await write_tx(engine, work)


async def _log_rows(engine: AsyncEngine) -> list[tuple[int, str, int]]:
    async def read(conn: AsyncConnection) -> list[tuple[int, str, int]]:
        res = await conn.execute(text("SELECT id, tx, n FROM tx_log ORDER BY id"))
        return [(int(row[0]), str(row[1]), int(row[2])) for row in res.all()]

    return await read_tx(engine, read)


async def test_pragmas_are_applied_on_every_connection(tmp_path: Any) -> None:
    async with _engine(tmp_path) as engine:

        async def read_pragmas(conn: AsyncConnection) -> tuple[Any, ...]:
            journal = (await conn.exec_driver_sql("PRAGMA journal_mode")).scalar_one()
            foreign_keys = (await conn.exec_driver_sql("PRAGMA foreign_keys")).scalar_one()
            busy_timeout = (await conn.exec_driver_sql("PRAGMA busy_timeout")).scalar_one()
            synchronous = (await conn.exec_driver_sql("PRAGMA synchronous")).scalar_one()
            return journal, foreign_keys, busy_timeout, synchronous

        assert await write_tx(engine, read_pragmas) == ("wal", 1, 5000, 2)

        # Open more connections than the pool would normally keep checked out.
        conns = [engine.connect() for _ in range(7)]
        opened = [await c.__aenter__() for c in conns]
        try:
            for conn in opened:
                assert (await conn.exec_driver_sql("PRAGMA foreign_keys")).scalar_one() == 1
                assert (await conn.exec_driver_sql("PRAGMA busy_timeout")).scalar_one() == 5000
                assert (await conn.exec_driver_sql("PRAGMA synchronous")).scalar_one() == 2
        finally:
            for c in reversed(conns):
                await c.__aexit__(None, None, None)


async def test_write_tx_sql_log_has_one_begin_immediate_and_no_implicit_begin(
    tmp_path: Any,
) -> None:
    async with _engine(tmp_path) as engine:
        log, close = _sql_log(engine)
        try:
            await _create_log_table(engine)
            log.clear()

            async def work(conn: AsyncConnection) -> str:
                await conn.execute(
                    text("INSERT INTO tx_log (tx, n) VALUES (:tx, :n)"), {"tx": "a", "n": 1}
                )
                await conn.execute(
                    text("INSERT INTO tx_log (tx, n) VALUES (:tx, :n)"), {"tx": "a", "n": 2}
                )
                return "ok"

            assert await write_tx(engine, work) == "ok"

            messages = log.logged
            assert messages.count("BEGIN IMMEDIATE") == 1
            assert messages.count("COMMIT") == 1
            assert messages.count("ROLLBACK") == 0
            assert _tx_log_lines(log) == ["BEGIN IMMEDIATE", "COMMIT"]

            # Actual SQL sent to SQLite: BEGIN IMMEDIATE is the first statement,
            # and it is the only BEGIN. COMMIT is performed via DBAPI commit().
            assert log.statements[0] == "BEGIN IMMEDIATE"
            assert log.statements.count("BEGIN IMMEDIATE") == 1
            assert _executed_begins(log) == ["BEGIN IMMEDIATE"]
            assert "COMMIT" not in log.statements
            assert "ROLLBACK" not in log.statements

            # A second transaction gets exactly one BEGIN IMMEDIATE of its own.
            async def work_b(conn: AsyncConnection) -> str:
                await conn.execute(
                    text("INSERT INTO tx_log (tx, n) VALUES (:tx, :n)"), {"tx": "b", "n": 1}
                )
                return "ok-b"

            log.clear()
            assert await write_tx(engine, work_b) == "ok-b"
            assert log.logged.count("BEGIN IMMEDIATE") == 1
            assert log.logged.count("COMMIT") == 1
            assert log.logged.count("ROLLBACK") == 0
            assert _executed_begins(log) == ["BEGIN IMMEDIATE"]
            assert _tx_log_lines(log) == ["BEGIN IMMEDIATE", "COMMIT"]
        finally:
            close()


async def test_write_tx_rolls_back_on_error_and_releases_connection(tmp_path: Any) -> None:
    async with _engine(tmp_path) as engine:
        await _create_log_table(engine)
        log, close = _sql_log(engine)
        try:
            log.clear()

            async def failing(conn: AsyncConnection) -> None:
                await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('bad', 1)"))
                raise ValueError("boom")

            with pytest.raises(ValueError, match="boom"):
                await write_tx(engine, failing)

            # BEGIN IMMEDIATE was issued once; the rollback is SQLAlchemy's
            # transaction rollback (DBAPI rollback, no raw ROLLBACK statement).
            assert _tx_log_lines(log) == ["BEGIN IMMEDIATE", "ROLLBACK"]
            assert log.logged.count("COMMIT") == 0
            assert _executed_begins(log) == ["BEGIN IMMEDIATE"]
            assert "ROLLBACK" not in log.statements

            assert await _log_rows(engine) == []

            async def insert_good(conn: AsyncConnection) -> None:
                await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('good', 1)"))

            await write_tx(engine, insert_good)
            assert [row[1] for row in await _log_rows(engine)] == ["good"]
        finally:
            close()


async def test_concurrent_writes_same_session_lock_do_not_interleave(tmp_path: Any) -> None:
    async with _engine(tmp_path) as engine:
        await _create_log_table(engine)
        log, close = _sql_log(engine)
        try:
            log.clear()
            active = 0
            max_active = 0
            starts: dict[str, float] = {}
            ends: dict[str, float] = {}
            both_started = asyncio.Event()

            async def tx_work(tx: str) -> Callable[[AsyncConnection], Any]:
                async def work(conn: AsyncConnection) -> None:
                    nonlocal active, max_active
                    active += 1
                    max_active = max(max_active, active)
                    starts[tx] = time.monotonic()
                    try:
                        await conn.execute(
                            text("INSERT INTO tx_log (tx, n) VALUES (:tx, 1)"), {"tx": tx}
                        )
                        if len(starts) == 2:
                            both_started.set()
                        # Hold the transaction open long enough that unrestricted
                        # concurrent callers would overlap.
                        await asyncio.sleep(0.08)
                        await conn.execute(
                            text("INSERT INTO tx_log (tx, n) VALUES (:tx, 2)"), {"tx": tx}
                        )
                    finally:
                        ends[tx] = time.monotonic()
                        active -= 1

                return work

            results = await asyncio.gather(
                write_tx(engine, await tx_work("A"), session_id="session-lock-test"),
                write_tx(engine, await tx_work("B"), session_id="session-lock-test"),
            )
            assert results == [None, None]
            assert max_active == 1
            assert both_started.is_set()

            # The per-session lock made the second writer wait for the first to finish.
            first, second = sorted(("A", "B"), key=lambda tx: starts[tx])
            assert starts[second] >= ends[first]
            assert ends[first] <= ends[second]

            messages = log.logged
            assert messages.count("BEGIN IMMEDIATE") == 2
            assert messages.count("COMMIT") == 2
            assert messages.count("ROLLBACK") == 0
            assert _executed_begins(log) == ["BEGIN IMMEDIATE", "BEGIN IMMEDIATE"]
            assert _tx_log_lines(log) == [
                "BEGIN IMMEDIATE",
                "COMMIT",
                "BEGIN IMMEDIATE",
                "COMMIT",
            ]

            stored = await _log_rows(engine)
            assert len(stored) == 4
            # Each transaction's two rows are adjacent (no interleaving).
            for tx in ("A", "B"):
                ids = [row[0] for row in stored if row[1] == tx]
                assert len(ids) == 2
                assert abs(ids[1] - ids[0]) == 1
        finally:
            close()


async def test_second_writer_is_blocked_while_first_holds_the_session_lock(
    tmp_path: Any,
) -> None:
    async with _engine(tmp_path) as engine:
        await _create_log_table(engine)
        entered_a = asyncio.Event()
        release_a = asyncio.Event()
        events: list[str] = []
        session_id = "session-lock-held"

        async def work_a(conn: AsyncConnection) -> None:
            events.append("A:start")
            await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('A', 1)"))
            entered_a.set()
            await release_a.wait()
            events.append("A:end")

        async def work_b(conn: AsyncConnection) -> None:
            events.append("B:start")
            await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('B', 1)"))
            events.append("B:end")

        task_a = asyncio.create_task(write_tx(engine, work_a, session_id=session_id))
        await entered_a.wait()
        lock = db._lock_for_session(session_id)
        assert lock.locked() is True

        task_b = asyncio.create_task(write_tx(engine, work_b, session_id=session_id))
        # Let B's task run repeatedly while A still holds the lock. If the lock
        # did not block it, B would start its work (and insert its row) here.
        for _ in range(10):
            await asyncio.sleep(0)
        await asyncio.sleep(0.05)
        assert events == ["A:start"]
        assert task_b.done() is False
        assert await _log_rows(engine) == []

        release_a.set()
        await asyncio.gather(task_a, task_b)

        assert events == ["A:start", "A:end", "B:start", "B:end"]
        assert lock.locked() is False
        assert task_b.done() is True
        assert [row[1] for row in await _log_rows(engine)] == ["A", "B"]


async def test_concurrent_writes_without_lock_wait_on_sqlite_and_serialize(
    tmp_path: Any,
) -> None:
    # No session_id => no asyncio lock; SQLite's write lock must serialize them.
    async with _engine(tmp_path, busy_timeout_ms=500) as engine:
        await _create_log_table(engine)
        log, close = _sql_log(engine)
        try:
            log.clear()
            active = 0
            max_active = 0
            a_started = asyncio.Event()
            completion_order: list[str] = []

            async def work_a(conn: AsyncConnection) -> None:
                nonlocal active, max_active
                active += 1
                max_active = max(max_active, active)
                try:
                    await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('A', 1)"))
                    a_started.set()
                    await asyncio.sleep(0.08)
                    await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('A', 2)"))
                finally:
                    active -= 1

            async def work_b(conn: AsyncConnection) -> None:
                nonlocal active, max_active
                active += 1
                max_active = max(max_active, active)
                try:
                    await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('B', 1)"))
                    await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('B', 2)"))
                finally:
                    active -= 1

            async def run_b() -> None:
                await a_started.wait()
                await write_tx(engine, work_b, session_id="session-b")
                completion_order.append("B")

            async def run_a() -> None:
                await write_tx(engine, work_a, session_id="session-a")
                completion_order.append("A")

            await asyncio.gather(run_a(), run_b())

            assert max_active == 1
            # Avoid wall-clock comparisons: Windows time.monotonic() ticks coarsely.
            assert completion_order == ["A", "B"]

            messages = log.logged
            assert messages.count("BEGIN IMMEDIATE") == 2
            assert messages.count("COMMIT") == 2
            assert messages.count("ROLLBACK") == 0
            assert _executed_begins(log) == ["BEGIN IMMEDIATE", "BEGIN IMMEDIATE"]

            stored = await _log_rows(engine)
            assert len(stored) == 4
            # B's work could not even start until A committed.
            assert [row[1] for row in stored[:2]] == ["A", "A"]
            assert [row[1] for row in stored[2:]] == ["B", "B"]
        finally:
            close()


class _HeldLock:
    """An open write transaction on a separate connection, held across awaits."""

    def __init__(self, cm: Any, conn: AsyncConnection) -> None:
        self._cm = cm
        self.conn = conn

    async def release(self) -> None:
        cm, self._cm = self._cm, None
        if cm is not None:
            await cm.__aexit__(None, None, None)


async def _acquire_holder_lock(engine: AsyncEngine) -> _HeldLock:
    cm = engine.execution_options(sqlite_begin="IMMEDIATE").begin()
    holder: AsyncConnection = await cm.__aenter__()
    await holder.exec_driver_sql("CREATE TABLE IF NOT EXISTS holder_probe (id INTEGER PRIMARY KEY)")
    await holder.exec_driver_sql("INSERT INTO holder_probe (id) VALUES (1)")
    return _HeldLock(cm, holder)


async def _release_holder_lock(holder: _HeldLock) -> None:
    await holder.release()


async def test_write_held_open_waits_busy_timeout_then_retries_per_policy(
    tmp_path: Any,
) -> None:
    busy_timeout_ms = 150
    async with _engine(tmp_path, busy_timeout_ms=busy_timeout_ms) as engine:
        await _create_log_table(engine)
        holder = await _acquire_holder_lock(engine)
        log, close = _sql_log(engine)
        sleeps: list[float] = []
        original_sleep = db._sleep
        released = False

        async def fake_sleep(delay: float) -> None:
            nonlocal released
            sleeps.append(delay)
            # Release the competing writer when the first retry backoff happens.
            await _release_holder_lock(holder)
            released = True
            await asyncio.sleep(0)

        db._sleep = fake_sleep  # type: ignore[assignment]
        try:
            log.clear()

            async def work(conn: AsyncConnection) -> None:
                await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('after', 1)"))

            started = time.monotonic()
            await write_tx(engine, work, session_id="session-busy-retry")
            elapsed = time.monotonic() - started

            assert released is True
            # First attempt had to wait out the full busy_timeout before failing.
            assert elapsed >= busy_timeout_ms / 1000 * 0.8
            assert len(sleeps) == 1
            assert BACKOFF_MIN_SECONDS <= sleeps[0] <= BACKOFF_MAX_SECONDS

            # Two attempts => two explicit BEGIN IMMEDIATE SQL statements. The
            # failed BEGIN never opened a transaction: SQLAlchemy logs a
            # lifecycle ROLLBACK for its cleanup, but no ROLLBACK SQL is sent.
            assert _executed_begins(log) == ["BEGIN IMMEDIATE", "BEGIN IMMEDIATE"]
            assert log.logged.count("BEGIN IMMEDIATE") == 2
            assert log.logged.count("ROLLBACK") == 1
            assert "ROLLBACK" not in log.statements
            assert log.logged.count("COMMIT") == 1
            assert "COMMIT" not in log.statements
            assert _tx_log_lines(log) == [
                "BEGIN IMMEDIATE",
                "ROLLBACK",
                "BEGIN IMMEDIATE",
                "COMMIT",
            ]

            async def counts(conn: AsyncConnection) -> tuple[int, int]:
                a = int((await conn.execute(text("SELECT count(*) FROM tx_log"))).scalar_one())
                b = int(
                    (await conn.execute(text("SELECT count(*) FROM holder_probe"))).scalar_one()
                )
                return a, b

            assert await read_tx(engine, counts) == (1, 1)
        finally:
            db._sleep = original_sleep  # type: ignore[assignment]
            close()
            if not released:
                await _release_holder_lock(holder)


async def test_busy_exhausts_three_attempts_then_raises_busy_error(tmp_path: Any) -> None:
    busy_timeout_ms = 80
    async with _engine(tmp_path, busy_timeout_ms=busy_timeout_ms) as engine:
        await _create_log_table(engine)
        holder = await _acquire_holder_lock(engine)
        log, close = _sql_log(engine)
        sleeps: list[float] = []
        original_sleep = db._sleep
        released = False

        async def fake_sleep(delay: float) -> None:
            sleeps.append(delay)
            await asyncio.sleep(0)

        db._sleep = fake_sleep  # type: ignore[assignment]
        try:
            log.clear()

            async def work(conn: AsyncConnection) -> None:
                await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('never', 1)"))

            started = time.monotonic()
            with pytest.raises(BusyError) as exc_info:
                await write_tx(engine, work, session_id="session-busy-exhausted")
            elapsed = time.monotonic() - started

            assert exc_info.value.code == "busy"
            assert exc_info.value.retryable is True
            assert exc_info.value.retry_after == 1
            assert elapsed >= (busy_timeout_ms / 1000) * MAX_WRITE_ATTEMPTS * 0.8
            # Two backoffs between three attempts.
            assert len(sleeps) == MAX_WRITE_ATTEMPTS - 1 == 2
            assert all(BACKOFF_MIN_SECONDS <= s <= BACKOFF_MAX_SECONDS for s in sleeps)

            assert log.logged.count("BEGIN IMMEDIATE") == 3
            assert log.logged.count("COMMIT") == 0
            # Each failed BEGIN gets SQLAlchemy's lifecycle rollback cleanup;
            # no transaction was opened, so no ROLLBACK SQL is sent to SQLite.
            assert log.logged.count("ROLLBACK") == 3
            assert "ROLLBACK" not in log.statements
            assert "COMMIT" not in log.statements
            assert _executed_begins(log) == ["BEGIN IMMEDIATE"] * 3
            assert _tx_log_lines(log) == ["BEGIN IMMEDIATE", "ROLLBACK"] * 3

            # Release the holder and prove the connection/transaction state is clean.
            await _release_holder_lock(holder)
            released = True
            await write_tx(engine, work)
        finally:
            db._sleep = original_sleep  # type: ignore[assignment]
            close()
            if not released:
                await _release_holder_lock(holder)


async def test_non_busy_operational_error_is_not_retried(tmp_path: Any) -> None:
    async with _engine(tmp_path) as engine:
        log, close = _sql_log(engine)
        sleeps: list[float] = []
        original_sleep = db._sleep

        async def fake_sleep(delay: float) -> None:
            sleeps.append(delay)

        db._sleep = fake_sleep  # type: ignore[assignment]
        try:
            log.clear()

            async def work(conn: AsyncConnection) -> None:
                await conn.execute(text("SELECT * FROM table_that_does_not_exist"))

            with pytest.raises(OperationalError):
                await write_tx(engine, work)

            assert sleeps == []
            assert log.logged.count("BEGIN IMMEDIATE") == 1
            assert log.logged.count("ROLLBACK") == 1
            assert log.logged.count("COMMIT") == 0
            assert _tx_log_lines(log) == ["BEGIN IMMEDIATE", "ROLLBACK"]
            assert _executed_begins(log) == ["BEGIN IMMEDIATE"]
        finally:
            db._sleep = original_sleep  # type: ignore[assignment]
            close()


async def test_integrity_error_is_not_treated_as_busy(tmp_path: Any) -> None:
    async with _engine(tmp_path) as engine:
        await _create_log_table(engine)

        async def once(conn: AsyncConnection) -> None:
            await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('dup', 1)"))

        await write_tx(engine, once)
        with pytest.raises(IntegrityError):
            await write_tx(engine, once)


async def test_read_tx_sql_log_has_one_begin_deferred_and_no_write_begin(tmp_path: Any) -> None:
    async with _engine(tmp_path) as engine:
        await _create_log_table(engine)

        async def insert(conn: AsyncConnection) -> None:
            await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('seed', 1)"))

        await write_tx(engine, insert)
        log, close = _sql_log(engine)
        try:
            log.clear()

            async def work(conn: AsyncConnection) -> int:
                result = await conn.execute(text("SELECT count(*) FROM tx_log"))
                return int(result.scalar_one())

            assert await read_tx(engine, work) == 1

            assert log.statements[0] == "BEGIN DEFERRED"
            assert _executed_begins(log) == ["BEGIN DEFERRED"]
            assert "BEGIN IMMEDIATE" not in log.statements
            assert "COMMIT" not in log.statements
            assert "ROLLBACK" not in log.statements
            assert log.logged.count("BEGIN DEFERRED") == 1
            assert log.logged.count("BEGIN IMMEDIATE") == 0
            assert log.logged.count("COMMIT") == 1
            assert log.logged.count("ROLLBACK") == 0
            assert _tx_log_lines(log) == ["BEGIN DEFERRED", "COMMIT"]
        finally:
            close()


async def test_read_tx_snapshot_stays_consistent_across_other_connection_commit(
    tmp_path: Any,
) -> None:
    db_url = f"sqlite+aiosqlite:///{tmp_path / 'snapshot.db'}"
    engine = create_db_engine(db_url)
    other_engine = create_db_engine(db_url)
    try:
        await _create_log_table(engine)

        async def insert_outside(conn: AsyncConnection) -> None:
            await conn.execute(text("INSERT INTO tx_log (tx, n) VALUES ('outside', 1)"))

        async def count(conn: AsyncConnection) -> int:
            result = await conn.execute(text("SELECT count(*) FROM tx_log"))
            return int(result.scalar_one())

        async def read_work(conn: AsyncConnection) -> tuple[int, int, int]:
            first = int((await conn.execute(text("SELECT count(*) FROM tx_log"))).scalar_one())
            # Commit a write from another connection while this read transaction
            # is open and has already taken its snapshot.
            await write_tx(other_engine, insert_outside)
            outside_after_commit = await read_tx(other_engine, count)
            second = int((await conn.execute(text("SELECT count(*) FROM tx_log"))).scalar_one())
            return first, second, outside_after_commit

        first, second, outside_after_commit = await read_tx(engine, read_work)

        # Both reads inside the same read_tx match; the outside commit is visible
        # to other connections but not to the open snapshot.
        assert first == 0
        assert second == 0
        assert outside_after_commit == 1

        # Once read_tx ends, a new snapshot sees the committed write.
        assert await read_tx(engine, count) == 1
    finally:
        await other_engine.dispose()
        await engine.dispose()
