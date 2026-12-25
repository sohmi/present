"""Alembic environment.

Reads ``DATABASE_URL`` through ``app.config.Settings`` (the same source the app
uses) and runs migrations with a synchronous SQLAlchemy engine. The async
application engine itself is not used for migrations.
"""

from __future__ import annotations

import sys
from logging.config import fileConfig
from pathlib import Path

from alembic import context
from sqlalchemy import create_engine, event, pool
from sqlalchemy.engine import make_url

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from app.db import BUSY_TIMEOUT_MS, ensure_database_directory  # noqa: E402
from app.schema import metadata  # noqa: E402

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = metadata


def _sync_database_url() -> str:
    settings = get_settings()
    ensure_database_directory(settings.database_url)
    url = make_url(settings.database_url)
    if url.drivername == "sqlite+aiosqlite":
        url = url.set(drivername="sqlite")
    return url.render_as_string(hide_password=False)


def run_migrations_offline() -> None:
    """Emit SQL to stdout without creating an engine."""
    url = _sync_database_url()
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_as_batch=url.startswith("sqlite"),
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Run migrations against a synchronous SQLAlchemy engine."""
    url = _sync_database_url()
    connectable = create_engine(url, poolclass=pool.NullPool)

    if url.startswith("sqlite"):

        @event.listens_for(connectable, "connect")
        def _set_sqlite_pragmas(dbapi_connection: object, _: object) -> None:
            cursor = dbapi_connection.cursor()  # type: ignore[attr-defined]
            try:
                cursor.execute("PRAGMA journal_mode=WAL")
                # SQLite batch table rebuilds drop and recreate referenced tables;
                # keep FK enforcement off for the migration connection so dropping
                # session_blocks cannot cascade-delete responses. The app engine
                # still enables foreign_keys=ON for every runtime connection.
                cursor.execute("PRAGMA foreign_keys=OFF")
                cursor.execute(f"PRAGMA busy_timeout={BUSY_TIMEOUT_MS}")
                cursor.execute("PRAGMA synchronous=FULL")
            finally:
                cursor.close()

    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            render_as_batch=connection.dialect.name == "sqlite",
        )
        with context.begin_transaction():
            context.run_migrations()

    connectable.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
