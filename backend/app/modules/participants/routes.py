"""Participant routes: ``POST /join`` and ``GET /participant/me`` (PLAN.md §8)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request, Response
from sqlalchemy.ext.asyncio import AsyncEngine

from app.config import Settings
from app.modules.emoji_battle import service as battle_service
from app.modules.emoji_battle.coordinator import BattleCoordinator
from app.modules.emoji_battle.schemas import BattleSideIn, BattleTotalIn
from app.modules.participants import service
from app.modules.participants.service import (
    PARTICIPANT_COOKIE,
    PARTICIPANT_TTL_SECONDS,
)
from app.modules.realtime.hub import RealtimeHub
from app.modules.sessions.schemas import JoinIn

router = APIRouter(tags=["participants"])


def _engine(request: Request) -> AsyncEngine:
    engine: AsyncEngine = request.app.state.engine
    return engine


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _hub(request: Request) -> RealtimeHub:
    hub: RealtimeHub = request.app.state.realtime
    return hub


def _coordinator(request: Request) -> BattleCoordinator:
    coordinator: BattleCoordinator | None = getattr(request.app.state, "battle_coordinator", None)
    if coordinator is None:
        raise RuntimeError("Battle coordinator is not running.")
    return coordinator


def _set_participant_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        key=PARTICIPANT_COOKIE,
        value=token,
        max_age=PARTICIPANT_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )


@router.post("/join")
async def join(payload: JoinIn, request: Request, response: Response) -> dict[str, Any]:
    settings = _settings(request)
    result = await service.join(
        _engine(request),
        code=payload.code,
        display_name=payload.display_name,
        cookie_token=request.cookies.get(PARTICIPANT_COOKIE),
        public_app_url=settings.public_app_url,
        coordinator=_coordinator(request),
    )
    if result.cookie_token is not None:
        _set_participant_cookie(response, result.cookie_token, settings)
    _hub(request).broadcast(
        result.session_id,
        host_state=result.host_state,
        public_state=result.public_state,
        own_submissions=result.own_submissions,
    )
    return {"participant": result.participant, "state": result.state}


@router.get("/participant/me")
async def participant_me(request: Request) -> dict[str, Any]:
    return await service.get_me(
        _engine(request),
        request.cookies.get(PARTICIPANT_COOKIE),
        public_app_url=_settings(request).public_app_url,
        coordinator=_coordinator(request),
    )


@router.post("/participant/emoji-battle/side")
async def choose_battle_side(payload: BattleSideIn, request: Request) -> dict[str, Any]:
    mutation = await battle_service.choose_side(
        _engine(request),
        cookie_token=request.cookies.get(PARTICIPANT_COOKIE),
        block_id=payload.block_id,
        side=payload.side,
        public_app_url=_settings(request).public_app_url,
        coordinator=_coordinator(request),
    )
    if mutation.broadcast:
        assert mutation.host_state is not None and mutation.public_state is not None
        _hub(request).broadcast(
            mutation.session_id,
            host_state=mutation.host_state,
            public_state=mutation.public_state,
            own_submissions=mutation.own_submissions,
        )
    return {"participant": mutation.participant, "state": mutation.state}


@router.post("/participant/emoji-battle/total")
async def submit_battle_total(payload: BattleTotalIn, request: Request) -> dict[str, Any]:
    return await _coordinator(request).submit_total(
        cookie_token=request.cookies.get(PARTICIPANT_COOKIE),
        block_id=payload.block_id,
        total=payload.total,
    )
