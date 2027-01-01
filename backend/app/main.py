"""FastAPI application factory for the Interactive Experience Platform backend."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.ext.asyncio import AsyncConnection

from app.config import PROJECT_ROOT, Settings, get_settings
from app.core.csrf import (
    CSRF_COOKIE,
    CsrfMiddleware,
    generate_csrf_token,
    is_plausible_csrf_token,
)
from app.core.errors import error_response, register_error_handlers
from app.core.hardening import HardeningMiddleware, SlidingWindow, check_settings
from app.core.rate_limit import FixedWindowRateLimiter
from app.core.security_headers import SecurityHeadersMiddleware
from app.db import create_db_engine, read_tx
from app.modules.auth.routes import router as auth_router
from app.modules.emoji_battle.coordinator import BattleCoordinator
from app.modules.emoji_battle.scheduler import BattleScheduler
from app.modules.experiences.routes import blocks_router
from app.modules.experiences.routes import router as experiences_router
from app.modules.interactions.routes import router as interactions_router
from app.modules.participants.routes import router as participants_router
from app.modules.realtime.hub import RealtimeHub
from app.modules.realtime.routes import ws_router
from app.modules.sessions import service as sessions_service
from app.modules.sessions.routes import router as sessions_router

FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"


def _configure_logging() -> None:
    """Give app loggers a stderr handler when run under plain uvicorn."""
    if not logging.getLogger().handlers:
        logging.basicConfig(
            level=logging.INFO,
            format="%(levelname)s:     %(name)s: %(message)s",
        )


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings
    engine = create_db_engine(settings.database_url)
    app.state.engine = engine
    hub = RealtimeHub(engine, public_app_url=settings.public_app_url)
    app.state.realtime = hub

    def broadcast_battle(
        session_id: str,
        host_state: Mapping[str, Any],
        public_state: Mapping[str, Any],
        own_submissions: Mapping[str, Any] | None,
    ) -> None:
        hub.broadcast(
            session_id,
            host_state=host_state,
            public_state=public_state,
            own_submissions=own_submissions,
        )

    coordinator = BattleCoordinator(
        engine,
        public_app_url=settings.public_app_url,
        on_broadcast=broadcast_battle,
    )
    app.state.battle_coordinator = coordinator
    hub.coordinator = coordinator

    async def on_battle_changed(session_id: str) -> None:
        payloads = await sessions_service.read_broadcast_payloads(
            engine,
            session_id,
            public_app_url=settings.public_app_url,
            coordinator=coordinator,
        )
        if payloads is None:
            return
        host_state, public_state, own_submissions = payloads
        hub.broadcast(
            session_id,
            host_state=host_state,
            public_state=public_state,
            own_submissions=own_submissions,
        )

    scheduler = BattleScheduler(
        engine,
        on_changed=on_battle_changed,
        coordinator=coordinator,
    )
    app.state.battle_scheduler = scheduler
    await coordinator.start()
    await scheduler.start()
    try:
        yield
    finally:
        await scheduler.stop()
        await coordinator.stop()
        await hub.close_all()
        await engine.dispose()


def create_app(
    settings: Settings | None = None,
    *,
    frontend_dist_dir: Path | None = None,
) -> FastAPI:
    """Build the FastAPI application.

    ``frontend_dist_dir`` defaults to ``frontend/dist`` and is only served when a
    built ``index.html`` is present; in development Vite serves the SPA and
    proxies ``/api`` and ``/ws`` to this app.
    """
    resolved_settings = settings or get_settings()
    check_settings(
        {
            "PUBLIC_APP_URL": resolved_settings.public_app_url,
            "COOKIE_SECURE": "true" if resolved_settings.cookie_secure else "false",
            "ALLOWED_ORIGINS": ",".join(resolved_settings.allowed_origins),
        }
    )
    _configure_logging()

    app = FastAPI(
        title="Interactive Experience Platform API",
        version="0.1.0",
        lifespan=lifespan,
    )
    app.state.settings = resolved_settings
    app.state.rate_limiter = FixedWindowRateLimiter()
    app.add_middleware(CsrfMiddleware)
    # Auth throttling and body-size checks run inside the security headers wrapper
    # so 413/429 responses still carry CSP and the other baseline headers.
    app.add_middleware(HardeningMiddleware, attempts=SlidingWindow())
    # Added last so it wraps CSRF, hardening rejections and every HTTP response too.
    app.add_middleware(SecurityHeadersMiddleware)
    register_error_handlers(app)

    @app.get("/health", tags=["meta"])
    async def health(request: Request) -> JSONResponse:
        engine = request.app.state.engine

        async def check(conn: AsyncConnection) -> None:
            await conn.exec_driver_sql("SELECT 1")

        try:
            await read_tx(engine, check)
        except Exception:
            return error_response(503, "unhealthy", "Database is not reachable.")
        return JSONResponse({"status": "ok"})

    @app.get("/api/v1/csrf", tags=["meta"])
    async def csrf(request: Request) -> JSONResponse:
        existing = request.cookies.get(CSRF_COOKIE)
        token = (
            existing
            if existing is not None and is_plausible_csrf_token(existing)
            else generate_csrf_token()
        )
        response = JSONResponse({"csrf_token": token})
        response.set_cookie(
            key=CSRF_COOKIE,
            value=token,
            httponly=False,
            samesite="lax",
            secure=resolved_settings.cookie_secure,
            path="/",
        )
        return response

    api_v1 = APIRouter(prefix="/api/v1")
    api_v1.include_router(auth_router)
    api_v1.include_router(experiences_router)
    api_v1.include_router(blocks_router)
    api_v1.include_router(sessions_router)
    api_v1.include_router(participants_router)
    api_v1.include_router(interactions_router)
    app.include_router(api_v1)
    app.include_router(ws_router)

    _attach_spa(app, frontend_dist_dir or FRONTEND_DIST_DIR)
    return app


def _attach_spa(app: FastAPI, dist_dir: Path) -> None:
    """Serve the built SPA when present; otherwise unknown paths return JSON 404."""
    index_file = dist_dir / "index.html"
    assets_dir = dist_dir / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="frontend-assets")

    @app.get("/{full_path:path}", include_in_schema=False, response_model=None)
    async def spa_fallback(full_path: str) -> FileResponse | JSONResponse:
        first_segment = full_path.split("/", 1)[0]
        is_spa_path = first_segment not in {"api", "ws", "health"}
        if index_file.is_file() and is_spa_path:
            return FileResponse(index_file)
        return error_response(404, "not_found", "Not found.")


app = create_app()
