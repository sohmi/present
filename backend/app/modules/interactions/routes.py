"""Participant response route: ``POST /participant/responses`` (PLAN.md §8)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request, Response
from sqlalchemy.ext.asyncio import AsyncEngine

from app.config import Settings
from app.modules.interactions import service
from app.modules.interactions.schemas import ResponseIn
from app.modules.participants.service import PARTICIPANT_COOKIE
from app.modules.realtime.hub import RealtimeHub

router = APIRouter(tags=["interactions"])


def _engine(request: Request) -> AsyncEngine:
    engine: AsyncEngine = request.app.state.engine
    return engine


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _hub(request: Request) -> RealtimeHub:
    hub: RealtimeHub = request.app.state.realtime
    return hub


@router.post("/participant/responses", status_code=201)
async def submit_response(
    payload: ResponseIn, request: Request, response: Response
) -> dict[str, Any]:
    mutation = await service.submit_response(
        _engine(request),
        cookie_token=request.cookies.get(PARTICIPANT_COOKIE),
        block_id=payload.block_id,
        answer=payload.answer,
        idempotency_key=payload.idempotency_key,
        public_app_url=_settings(request).public_app_url,
    )
    if mutation.broadcast:
        assert mutation.host_state is not None and mutation.public_state is not None
        _hub(request).broadcast(
            mutation.session_id,
            host_state=mutation.host_state,
            public_state=mutation.public_state,
            own_submissions=mutation.own_submissions,
        )
    response.status_code = mutation.status_code
    return mutation.body
