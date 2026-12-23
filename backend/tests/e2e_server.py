"""Isolated backend server used by the Playwright E2E suite.

Playwright starts this file as a ``webServer`` (see ``frontend/playwright.config.ts``)
from the ``backend/`` directory. It recreates a fresh SQLite database migrated to
head and serves the built SPA plus API in a single process, so Playwright can
terminate it cleanly when the run finishes.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
DEFAULT_DB_PATH = BACKEND_DIR / "data" / "playwright_e2e.db"


def main() -> None:
    sys.path.insert(0, str(BACKEND_DIR))
    host = os.environ.get("E2E_HOST", "127.0.0.1")
    port = int(os.environ.get("E2E_PORT", "8011"))
    db_path = Path(os.environ.get("E2E_DB_PATH", str(DEFAULT_DB_PATH))).resolve()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    for suffix in ("", "-wal", "-shm"):
        Path(str(db_path) + suffix).unlink(missing_ok=True)

    base_url = f"http://{host}:{port}"
    os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{db_path.as_posix()}"
    os.environ["COOKIE_SECURE"] = "false"
    os.environ["PUBLIC_APP_URL"] = base_url
    os.environ["ALLOWED_ORIGINS"] = base_url

    from alembic import command
    from alembic.config import Config

    command.upgrade(Config(str(BACKEND_DIR / "alembic.ini")), "head")

    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        log_level="warning",
        access_log=False,
    )


if __name__ == "__main__":
    main()
