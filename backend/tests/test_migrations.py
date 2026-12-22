"""M0/M1: Alembic upgrade/downgrade smoke test against a temporary SQLite file."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config

BACKEND_DIR = Path(__file__).resolve().parents[1]
EXPECTED_HEAD = "0002_m1_auth_experiences"
M1_TABLES = {"users", "user_sessions", "experiences"}


def _tables(conn: sqlite3.Connection) -> set[str]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall()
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
        assert _tables(conn) >= M1_TABLES | {"alembic_version"}
        indexes = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'index'"
            ).fetchall()
        }
        assert "ix_user_sessions_user_id" in indexes
        assert "ix_experiences_owner_active" in indexes
        partial_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
            ("ix_experiences_owner_active",),
        ).fetchone()[0]
        assert "WHERE deleted_at IS NULL" in partial_sql

    command.downgrade(config, "base")
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchall() == []
        assert _tables(conn) == {"alembic_version"}
