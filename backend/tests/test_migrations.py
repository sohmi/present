"""M0–M4: Alembic upgrade/downgrade smoke test against a temporary SQLite file."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config

BACKEND_DIR = Path(__file__).resolve().parents[1]
M1_REVISION = "0002_m1_auth_experiences"
M2_REVISION = "0003_m2_editor_publish"
M3_REVISION = "0004_m3_sessions"
EXPECTED_HEAD = "0005_m4_responses"
M1_TABLES = {"users", "user_sessions", "experiences"}
M2_TABLES = {"experience_blocks"}
M3_TABLES = {"sessions", "session_blocks", "participants"}
M4_TABLES = {"responses"}


def _tables(conn: sqlite3.Connection) -> set[str]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall()
    return {row[0] for row in rows}


def _indexes(conn: sqlite3.Connection) -> set[str]:
    rows = conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall()
    return {row[0] for row in rows}


def test_alembic_upgrade_head_and_downgrade_base(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "migrate.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_path.as_posix()}")

    config = Config(str(BACKEND_DIR / "alembic.ini"))
    command.upgrade(config, "head")

    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchall() == [
            (EXPECTED_HEAD,)
        ]
        assert _tables(conn) >= M1_TABLES | M2_TABLES | M3_TABLES | M4_TABLES | {"alembic_version"}
        indexes = _indexes(conn)
        assert "ix_user_sessions_user_id" in indexes
        assert "ix_experiences_owner_active" in indexes
        assert "ix_experience_blocks_experience_position" in indexes
        assert "ix_sessions_host_status" in indexes
        assert "ix_sessions_experience_status" in indexes
        assert "uq_sessions_join_code_active" in indexes
        assert "ix_participants_session_id" in indexes
        assert "ix_responses_session_block" in indexes
        partial_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
            ("ix_experiences_owner_active",),
        ).fetchone()[0]
        assert "WHERE deleted_at IS NULL" in partial_sql
        join_code_partial_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
            ("uq_sessions_join_code_active",),
        ).fetchone()[0]
        assert "UNIQUE" in join_code_partial_sql
        assert "WHERE status != 'ended'" in join_code_partial_sql

        block_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
            ("experience_blocks",),
        ).fetchone()[0]
        assert "UNIQUE" in block_sql
        assert "ck_experience_blocks_type" in block_sql

        # UNIQUE (experience_id, position) is implemented as a unique index.
        index_rows = conn.execute("PRAGMA index_list('experience_blocks')").fetchall()
        unique_indexes = [row[1] for row in index_rows if row[2] == 1]
        assert unique_indexes, index_rows
        unique_columns = [
            [info[2] for info in conn.execute(f"PRAGMA index_info('{name}')").fetchall()]
            for name in unique_indexes
        ]
        assert ["experience_id", "position"] in unique_columns

        # M3 constraints: session block states, participant name uniqueness.
        session_blocks_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
            ("session_blocks",),
        ).fetchone()[0]
        assert "ck_session_blocks_state" in session_blocks_sql
        assert "uq_session_blocks_session_position" in session_blocks_sql
        sessions_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
            ("sessions",),
        ).fetchone()[0]
        assert "ck_sessions_status" in sessions_sql
        participants_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
            ("participants",),
        ).fetchone()[0]
        assert "uq_participants_session_display_name" in participants_sql

        # M4 constraints: one response per participant/block, participant-scoped
        # idempotency keys, and a composite FK to the session's copied blocks.
        responses_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
            ("responses",),
        ).fetchone()[0]
        assert "uq_responses_participant_block" in responses_sql
        assert "uq_responses_participant_idempotency" in responses_sql
        assert "fk_responses_session_block" in responses_sql
        assert "FOREIGN KEY(participant_id) REFERENCES participants (id) ON DELETE CASCADE" in (
            responses_sql
        )
        response_unique_columns = [
            [info[2] for info in conn.execute(f"PRAGMA index_info('{name}')").fetchall()]
            for name in (
                row[1]
                for row in conn.execute("PRAGMA index_list('responses')").fetchall()
                if row[2] == 1
            )
        ]
        assert ["participant_id", "block_id"] in response_unique_columns
        assert ["participant_id", "idempotency_key"] in response_unique_columns
        responses_fk = conn.execute("PRAGMA foreign_key_list('responses')").fetchall()
        assert any(
            row[2] == "session_blocks"
            and row[3] == "session_id"
            and row[4] == "session_id"
            and row[6] == "CASCADE"
            for row in responses_fk
        ), responses_fk
        assert any(
            row[2] == "session_blocks" and row[3] == "block_id" and row[4] == "block_id"
            for row in responses_fk
        ), responses_fk

    # Downgrading M4 drops only the responses table.
    command.downgrade(config, M3_REVISION)
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchall() == [
            (M3_REVISION,)
        ]
        tables = _tables(conn)
        assert tables.isdisjoint(M4_TABLES)
        assert tables >= M1_TABLES | M2_TABLES | M3_TABLES
        assert "ix_responses_session_block" not in _indexes(conn)

    # Downgrading M3 drops only the M3 tables.
    command.downgrade(config, M2_REVISION)
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchall() == [
            (M2_REVISION,)
        ]
        tables = _tables(conn)
        assert tables.isdisjoint(M3_TABLES)
        assert tables >= M1_TABLES | M2_TABLES

    # Downgrading M2 drops only experience_blocks.
    command.downgrade(config, M1_REVISION)
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchall() == [
            (M1_REVISION,)
        ]
        tables = _tables(conn)
        assert "experience_blocks" not in tables
        assert tables >= M1_TABLES

    command.downgrade(config, "base")
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchall() == []
        assert _tables(conn) == {"alembic_version"}


def test_upgrade_from_m1_preserves_existing_data(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "m1-to-m2.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_path.as_posix()}")
    config = Config(str(BACKEND_DIR / "alembic.ini"))

    # Start at the M1 revision and seed representative M1 rows.
    command.upgrade(config, M1_REVISION)
    host_id = "11111111-1111-1111-1111-111111111111"
    session_id = "22222222-2222-2222-2222-222222222222"
    active_id = "33333333-3333-3333-3333-333333333333"
    deleted_id = "44444444-4444-4444-4444-444444444444"
    created_at = "2026-12-20T10:00:00.000000Z"
    updated_at = "2026-12-21T11:30:00.000000Z"
    expires_at = "2027-01-19T10:00:00.000000Z"
    deleted_at = "2026-12-22T09:15:00.000000Z"
    password_hash = "$argon2id$v=19$m=65536,t=3,p=4$legacy-hash"
    token_hash = "a" * 64

    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO users (id, email, password_hash, display_name, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (host_id, "legacy@example.com", password_hash, "Legacy Host", created_at),
        )
        conn.execute(
            "INSERT INTO user_sessions "
            "(id, user_id, token_hash, expires_at, created_at, last_seen_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (session_id, host_id, token_hash, expires_at, created_at, updated_at),
        )
        conn.execute(
            "INSERT INTO experiences "
            "(id, owner_id, title, description, draft_version, published_snapshot, "
            "published_revision, published_at, deleted_at, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                active_id,
                host_id,
                "M1 launch warmup",
                "Keep this description — unicode survives",
                4,
                None,
                0,
                None,
                None,
                created_at,
                updated_at,
            ),
        )
        conn.execute(
            "INSERT INTO experiences "
            "(id, owner_id, title, description, draft_version, published_snapshot, "
            "published_revision, published_at, deleted_at, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                deleted_id,
                host_id,
                "Soft-deleted M1 draft",
                "",
                2,
                None,
                0,
                None,
                deleted_at,
                created_at,
                deleted_at,
            ),
        )
        conn.commit()
        before = {
            table: conn.execute(f"SELECT * FROM {table} ORDER BY id").fetchall()
            for table in sorted(M1_TABLES)
        }
        assert len(before["users"]) == 1
        assert len(before["user_sessions"]) == 1
        assert len(before["experiences"]) == 2

    # Upgrade to head (M4) and assert every M1 row is byte-for-byte intact.
    command.upgrade(config, EXPECTED_HEAD)
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchall() == [
            (EXPECTED_HEAD,)
        ]
        assert _tables(conn) >= M1_TABLES | M2_TABLES | M3_TABLES | M4_TABLES | {"alembic_version"}
        after = {
            table: conn.execute(f"SELECT * FROM {table} ORDER BY id").fetchall()
            for table in sorted(M1_TABLES)
        }
        assert after == before
        assert conn.execute("SELECT COUNT(*) FROM experience_blocks").fetchone() == (0,)
        for table in sorted(M3_TABLES | M4_TABLES):
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,)
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)

        # The new M2 table accepts a block referencing a pre-existing M1 experience.
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute(
            "INSERT INTO experience_blocks "
            "(id, experience_id, position, type, config, created_at, updated_at) "
            "VALUES (?, ?, 0, 'welcome', ?, ?, ?)",
            (
                "55555555-5555-5555-5555-555555555555",
                active_id,
                '{"title": "Post-upgrade", "body": "M1 parent row survives"}',
                created_at,
                updated_at,
            ),
        )
        conn.commit()
        block = conn.execute(
            "SELECT experience_id, position, type, config FROM experience_blocks"
        ).fetchall()
        assert block == [
            (
                active_id,
                0,
                "welcome",
                '{"title": "Post-upgrade", "body": "M1 parent row survives"}',
            )
        ]
        assert conn.execute(
            "SELECT COUNT(*) FROM experiences WHERE id = ?", (active_id,)
        ).fetchone() == (1,)


def test_upgrade_from_m3_preserves_session_data(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "m3-to-m4.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_path.as_posix()}")
    config = Config(str(BACKEND_DIR / "alembic.ini"))

    command.upgrade(config, M3_REVISION)

    host_id = "11111111-1111-1111-1111-111111111111"
    host_session_id = "22222222-2222-2222-2222-222222222222"
    experience_id = "33333333-3333-3333-3333-333333333333"
    experience_block_id = "44444444-4444-4444-4444-444444444444"
    session_id = "55555555-5555-5555-5555-555555555555"
    welcome_block_id = "66666666-6666-6666-6666-666666666666"
    poll_block_id = "77777777-7777-7777-7777-777777777777"
    participant_a_id = "88888888-8888-8888-8888-888888888888"
    participant_b_id = "99999999-9999-9999-9999-999999999999"
    created_at = "2026-12-23T10:00:00.000000Z"
    started_at = "2026-12-23T10:01:00.000000Z"
    joined_at = "2026-12-23T10:02:00.000000Z"
    expires_at = "2027-01-22T10:00:00.000000Z"
    poll_config = {"question": "Ready?", "options": ["Yes", "No"]}
    welcome_config = {"title": "Welcome", "body": "M3 session data"}

    with sqlite3.connect(db_path) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute(
            "INSERT INTO users (id, email, password_hash, display_name, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (host_id, "m3-host@example.com", "$argon2id$legacy", "M3 Host", created_at),
        )
        conn.execute(
            "INSERT INTO user_sessions "
            "(id, user_id, token_hash, expires_at, created_at, last_seen_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (host_session_id, host_id, "1" * 64, expires_at, created_at, created_at),
        )
        conn.execute(
            "INSERT INTO experiences "
            "(id, owner_id, title, description, draft_version, published_snapshot, "
            "published_revision, published_at, deleted_at, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                experience_id,
                host_id,
                "Legacy M3 Experience",
                "M3 session rows must survive M4",
                5,
                json.dumps(
                    {
                        "title": "Legacy M3 Experience",
                        "description": "M3 session rows must survive M4",
                        "blocks": [
                            {
                                "id": welcome_block_id,
                                "position": 0,
                                "type": "welcome",
                                "config": welcome_config,
                            },
                            {
                                "id": poll_block_id,
                                "position": 1,
                                "type": "poll",
                                "config": poll_config,
                            },
                        ],
                    }
                ),
                3,
                created_at,
                None,
                created_at,
                created_at,
            ),
        )
        conn.execute(
            "INSERT INTO experience_blocks "
            "(id, experience_id, position, type, config, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                experience_block_id,
                experience_id,
                0,
                "welcome",
                json.dumps(welcome_config),
                created_at,
                created_at,
            ),
        )
        conn.execute(
            "INSERT INTO sessions "
            "(id, experience_id, host_id, experience_title, published_revision, "
            "status, join_code, current_block_id, revision, created_at, started_at, ended_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                session_id,
                experience_id,
                host_id,
                "Legacy M3 Session",
                3,
                "live",
                "M3KEEP",
                poll_block_id,
                12,
                created_at,
                started_at,
                None,
            ),
        )
        conn.executemany(
            "INSERT INTO session_blocks "
            "(session_id, block_id, position, type, config, state) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [
                (
                    session_id,
                    welcome_block_id,
                    0,
                    "welcome",
                    json.dumps(welcome_config),
                    "closed",
                ),
                (
                    session_id,
                    poll_block_id,
                    1,
                    "poll",
                    json.dumps(poll_config),
                    "open",
                ),
            ],
        )
        conn.executemany(
            "INSERT INTO participants "
            "(id, session_id, display_name, display_name_normalized, token_hash, "
            "joined_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    participant_a_id,
                    session_id,
                    "Ada",
                    "ada",
                    "a" * 64,
                    joined_at,
                    joined_at,
                ),
                (
                    participant_b_id,
                    session_id,
                    "Grace",
                    "grace",
                    "b" * 64,
                    joined_at,
                    joined_at,
                ),
            ],
        )
        conn.commit()
        tracked_tables = sorted(M1_TABLES | M2_TABLES | M3_TABLES)
        before = {
            table: conn.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
            for table in tracked_tables
        }
        assert before["sessions"][0][0] == session_id
        assert len(before["session_blocks"]) == 2
        assert len(before["participants"]) == 2

    # Upgrade to M4 head: every pre-existing M1-M3 row stays byte-for-byte intact.
    command.upgrade(config, EXPECTED_HEAD)
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchall() == [
            (EXPECTED_HEAD,)
        ]
        tables = _tables(conn)
        assert tables >= M1_TABLES | M2_TABLES | M3_TABLES | M4_TABLES | {"alembic_version"}
        after = {
            table: conn.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
            for table in tracked_tables
        }
        assert after == before
        assert conn.execute("SELECT COUNT(*) FROM responses").fetchone() == (0,)

        # The new M4 table accepts rows referencing pre-existing M3 session data.
        response_id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute(
            "INSERT INTO responses "
            "(id, session_id, block_id, participant_id, answer, idempotency_key, "
            "request_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                response_id,
                session_id,
                poll_block_id,
                participant_a_id,
                json.dumps("Yes"),
                "legacy-upgrade-key",
                "c" * 64,
                joined_at,
            ),
        )
        conn.commit()
        stored = conn.execute(
            "SELECT session_id, block_id, participant_id, answer, idempotency_key, "
            "request_hash FROM responses WHERE id = ?",
            (response_id,),
        ).fetchone()
        assert stored == (
            session_id,
            poll_block_id,
            participant_a_id,
            json.dumps("Yes"),
            "legacy-upgrade-key",
            "c" * 64,
        )
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)

    # Downgrading back to M3 drops only responses and leaves M3 data intact.
    command.downgrade(config, M3_REVISION)
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchall() == [
            (M3_REVISION,)
        ]
        assert "responses" not in _tables(conn)
        downgraded = {
            table: conn.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
            for table in tracked_tables
        }
        assert downgraded == before
