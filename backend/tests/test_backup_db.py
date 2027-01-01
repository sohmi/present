from __future__ import annotations

import importlib.util
import sqlite3
from contextlib import closing
from pathlib import Path
from types import ModuleType

import pytest

BACKUP_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "backup_db.py"


def _load_backup_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location("backup_db", BACKUP_SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_backup_copies_database_and_prunes_old_files(tmp_path: Path) -> None:
    source = tmp_path / "app.db"
    with closing(sqlite3.connect(source)) as connection:
        connection.execute("CREATE TABLE widgets (id INTEGER PRIMARY KEY, name TEXT)")
        connection.execute("INSERT INTO widgets (name) VALUES ('camera')")
        connection.commit()

    folder = tmp_path / "backups"
    folder.mkdir()
    for day in ("01", "02", "03"):
        (folder / f"app-202601{day}-000000-000000.db").write_bytes(b"old backup")

    backup_db = _load_backup_module()
    target = backup_db.backup(source, folder, keep=2)

    names = {path.name for path in folder.glob("app-*.db")}
    assert len(names) == 2
    assert target.name in names
    assert "app-20260103-000000-000000.db" in names
    assert "app-20260101-000000-000000.db" not in names
    with closing(sqlite3.connect(target)) as copy:
        assert copy.execute("SELECT name FROM widgets").fetchall() == [("camera",)]
        assert copy.execute("PRAGMA integrity_check").fetchone() == ("ok",)


def test_backup_rejects_missing_source(tmp_path: Path) -> None:
    backup_db = _load_backup_module()
    with pytest.raises(FileNotFoundError):
        backup_db.backup(tmp_path / "missing.db", tmp_path / "backups")
