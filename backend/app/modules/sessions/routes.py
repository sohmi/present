"""Host session routes under ``/api/v1/sessions`` (PLAN.md §8)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Query, Request
from sqlalchemy.ext.asyncio import AsyncEngine

from app.config import Settings
from app.modules.auth.service import SESSION_COOKIE
from app.modules.emoji_battle.coordinator import BattleCoordinator
from app.modules.emoji_battle.scheduler import BattleScheduler
from app.modules.realtime.hub import RealtimeHub
from app.modules.sessions import service
from app.modules.sessions.schemas import SessionControlIn, SessionCreateIn

router = APIRouter(prefix="/sessions", tags=["sessions"])


def _engine(request: Request) -> AsyncEngine:
    engine: AsyncEngine = request.app.state.engine
    return engine


def _hub(request: Request) -> RealtimeHub:
    hub: RealtimeHub = request.app.state.realtime
    return hub


def _scheduler(request: Request) -> BattleScheduler | None:
    scheduler: BattleScheduler | None = getattr(request.app.state, "battle_scheduler", None)
    return scheduler


def _coordinator(request: Request) -> BattleCoordinator | None:
    coordinator: BattleCoordinator | None = getattr(request.app.state, "battle_coordinator", None)
    return coordinator


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _token(request: Request) -> str | None:
    return request.cookies.get(SESSION_COOKIE)


@router.post("", status_code=201)
async def create_session(payload: SessionCreateIn, request: Request) -> dict[str, Any]:
    host_state = await service.launch_session(
        _engine(request),
        _token(request),
        payload.experience_id,
        public_app_url=_settings(request).public_app_url,
    )
    return _hub(request).decorate_host_state(host_state, host_state["session_id"])


@router.get("")
async def list_sessions(
    request: Request,
    status: Literal["lobby", "live", "paused", "ended"] | None = Query(default=None),
) -> dict[str, Any]:
    items = await service.list_sessions(
        _engine(request),
        _token(request),
        public_app_url=_settings(request).public_app_url,
        status=status,
    )
    return {"sessions": items}


@router.get("/{session_id}")
async def get_session(session_id: str, request: Request) -> dict[str, Any]:
    host_state = await service.get_host_state(
        _engine(request),
        _token(request),
        session_id,
        public_app_url=_settings(request).public_app_url,
        coordinator=_coordinator(request),
    )
    return _hub(request).decorate_host_state(host_state, session_id)


@router.get("/{session_id}/present")
async def get_present(session_id: str, request: Request) -> dict[str, Any]:
    return await service.get_present(
        _engine(request),
        _token(request),
        session_id,
        public_app_url=_settings(request).public_app_url,
    )


@router.post("/{session_id}/control")
async def control_session(
    session_id: str, payload: SessionControlIn, request: Request
) -> dict[str, Any]:
    mutation = await service.control_session(
        _engine(request),
        _token(request),
        session_id,
        payload.action,
        public_app_url=_settings(request).public_app_url,
        coordinator=_coordinator(request),
    )
    hub = _hub(request)
    hub.broadcast(
        session_id,
        host_state=mutation.host_state,
        public_state=mutation.public_state,
        own_submissions=mutation.own_submissions,
    )
    scheduler = _scheduler(request)
    if scheduler is not None:
        await scheduler.refresh(session_id)
    return hub.decorate_host_state(mutation.host_state, session_id)
