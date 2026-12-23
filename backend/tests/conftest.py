"""Shared M1 pytest fixtures: migrate a temporary SQLite DB and run the real app."""

from __future__ import annotations

import asyncio
import contextlib
import socket
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
import uvicorn
from alembic import command
from alembic.config import Config
from app.config import Settings
from app.main import create_app
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

BACKEND_DIR = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class LiveServer:
    app: FastAPI
    base_url: str
    ws_base_url: str
    port: int


class _TestUvicornServer(uvicorn.Server):
    """Uvicorn server without process signal handlers (runs inside pytest's loop)."""

    @contextlib.contextmanager
    def capture_signals(self) -> Iterator[None]:
        yield


@pytest_asyncio.fixture
async def live_server(app: FastAPI) -> AsyncIterator[LiveServer]:
    """Serve the already-running app on an ephemeral localhost port for real WS tests."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    port = int(sock.getsockname()[1])
    sock.listen(128)
    sock.setblocking(False)
    config = uvicorn.Config(app, log_level="warning", lifespan="off")
    server = _TestUvicornServer(config)
    task = asyncio.create_task(server.serve(sockets=[sock]))
    while not server.started:
        if task.done():
            task.result()
            raise RuntimeError("uvicorn failed to start")
        await asyncio.sleep(0.01)
    try:
        yield LiveServer(
            app=app,
            base_url=f"http://127.0.0.1:{port}",
            ws_base_url=f"ws://127.0.0.1:{port}",
            port=port,
        )
    finally:
        server.should_exit = True
        with contextlib.suppress(Exception):
            await asyncio.wait_for(task, timeout=5.0)
        with contextlib.suppress(Exception):
            sock.close()


@pytest.fixture
def migrated_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    """Create a fresh SQLite file at Alembic head and return its async URL."""
    db_path = tmp_path / "app.db"
    url = f"sqlite+aiosqlite:///{db_path.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", url)
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    command.upgrade(config, "head")
    return url


def make_settings(tmp_path: Path, database_url: str, **overrides: Any) -> Settings:
    defaults: dict[str, Any] = {
        "_env_file": None,
        "database_url": database_url,
        "cookie_secure": False,
    }
    defaults.update(overrides)
    return Settings(**defaults)


@pytest_asyncio.fixture
async def app(migrated_db: str, tmp_path: Path) -> AsyncIterator[FastAPI]:
    application = create_app(
        make_settings(tmp_path, migrated_db),
        frontend_dist_dir=tmp_path / "missing-dist",
    )
    async with application.router.lifespan_context(application):
        yield application


@pytest_asyncio.fixture
async def client(app: FastAPI) -> AsyncIterator[AsyncClient]:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as async_client:
        yield async_client


@pytest_asyncio.fixture
async def client_factory(
    app: FastAPI,
) -> AsyncIterator[Callable[[], Awaitable[AsyncClient]]]:
    """Return a factory for additional clients with independent cookie jars."""
    clients: list[AsyncClient] = []

    async def make() -> AsyncClient:
        transport = ASGITransport(app=app)
        extra = AsyncClient(transport=transport, base_url="http://testserver")
        await extra.__aenter__()
        clients.append(extra)
        return extra

    try:
        yield make
    finally:
        for extra in clients:
            await extra.aclose()
