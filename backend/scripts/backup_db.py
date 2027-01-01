"""Copy the database to a folder OneDrive does not sync.

Safe to run while the server is running. From backend/:

    .venv\\Scripts\\python.exe scripts\\backup_db.py
"""

from __future__ import annotations

import os
import sqlite3
from contextlib import closing
from datetime import datetime
from pathlib import Path

KEEP = 20


def backup(source: Path, folder: Path, keep: int = KEEP) -> Path:
    if not source.is_file():
        raise FileNotFoundError(f"No database at {source}")
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"app-{datetime.now():%Y%m%d-%H%M%S-%f}.db"
    with (
        closing(sqlite3.connect(source)) as live,
        closing(sqlite3.connect(target)) as copy,
    ):
        live.backup(copy)
        result = copy.execute("PRAGMA integrity_check").fetchone()
    if result != ("ok",):
        target.unlink()
        raise RuntimeError(f"Backup failed its integrity check: {result}")
    for old in sorted(folder.glob("app-*.db"))[:-keep]:
        old.unlink()
    return target


def main() -> None:
    source = Path(__file__).resolve().parents[1] / "data" / "app.db"
    base = Path(os.environ.get("LOCALAPPDATA") or Path.home())
    print(f"Backed up to {backup(source, base / 'iep-backups')}")


if __name__ == "__main__":
    main()
