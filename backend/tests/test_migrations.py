"""M0–M2: Alembic upgrade/downgrade smoke test against a temporary SQLite file."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config

BACKEND_DIR = Path(__file__).resolve().parents[1]
M1_REVISION = "0002_m1_auth_experiences"
EXPECTED_HEAD = "0003_m2_editor_publish"
M1_TABLES = {"users", "user_sessions", "experiences"}
M2_TABLES = {"experience_blocks"}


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
        assert _tables(conn) >= M1_TABLES | M2_TABLES | {"alembic_version"}
        indexes = _indexes(conn)
        assert "ix_user_sessions_user_id" in indexes
        assert "ix_experiences_owner_active" in indexes
        assert "ix_experience_blocks_experience_position" in indexes
        partial_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
            ("ix_experiences_owner_active",),
        ).fetchone()[0]
        assert "WHERE deleted_at IS NULL" in partial_sql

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
