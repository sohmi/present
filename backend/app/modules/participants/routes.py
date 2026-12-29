"""Participant routes: ``POST /join`` and ``GET /participant/me`` (PLAN.md §8)."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Request, Response
from sqlalchemy.ext.asyncio import AsyncEngine

from app.config import Settings
from app.core.errors import AppError
from app.core.rate_limit import FixedWindowRateLimiter, RateLimitLease, resolve_client_ip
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

logger = logging.getLogger(__name__)

router = APIRouter(tags=["participants"])

# PLAN.md §11 join limits: fixed windows, in memory, reset on restart.
JOIN_FAILED_LIMIT_PER_IP = 200
JOIN_FAILED_WINDOW_SECONDS = 60
JOIN_SUCCESS_LIMIT_PER_IP = 1_000
JOIN_SUCCESS_LIMIT_PER_CODE = 1_000
JOIN_SUCCESS_WINDOW_SECONDS = 10 * 60


def _limiter(request: Request) -> FixedWindowRateLimiter:
    limiter: FixedWindowRateLimiter = request.app.state.rate_limiter
    return limiter


def _acquire_join_lease(
    limiter: FixedWindowRateLimiter,
    key: str,
    *,
    client_ip: str,
    bucket: str,
    limit: int,
    window_seconds: int,
) -> RateLimitLease:
    decision = limiter.acquire(key, limit=limit, window_seconds=window_seconds)
    if decision.lease is None:
        if limiter.should_warn(client_ip, window_ends_at=decision.window_ends_at):
            logger.warning(
                "Join rate limit exceeded client_ip=%s bucket=%s limit=%d "
                "window_seconds=%d retry_after=%d",
                client_ip,
                bucket,
                limit,
                window_seconds,
                decision.retry_after,
            )
        raise AppError(
            429,
            "rate_limited",
            "Too many join attempts. Please try again shortly.",
            headers={"Retry-After": str(decision.retry_after)},
        )
    return decision.lease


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
    limiter = _limiter(request)
    client_ip = resolve_client_ip(request, trusted_proxies=settings.trusted_proxies)
    normalized_code = payload.code.strip().upper()

    # Reserve the failed-attempt slot before resolving the code so a correct
    # code cannot bypass an already-exhausted failed-attempt block.
    leases: list[RateLimitLease] = []
    try:
        failed_lease = _acquire_join_lease(
            limiter,
            f"join:failed:{client_ip}",
            client_ip=client_ip,
            bucket="failed_per_ip",
            limit=JOIN_FAILED_LIMIT_PER_IP,
            window_seconds=JOIN_FAILED_WINDOW_SECONDS,
        )
        leases.append(failed_lease)
        ip_lease = _acquire_join_lease(
            limiter,
            f"join:success:ip:{client_ip}",
            client_ip=client_ip,
            bucket="success_per_ip",
            limit=JOIN_SUCCESS_LIMIT_PER_IP,
            window_seconds=JOIN_SUCCESS_WINDOW_SECONDS,
        )
        leases.append(ip_lease)
        code_lease = _acquire_join_lease(
            limiter,
            f"join:success:code:{normalized_code}",
            client_ip=client_ip,
            bucket="success_per_code",
            limit=JOIN_SUCCESS_LIMIT_PER_CODE,
            window_seconds=JOIN_SUCCESS_WINDOW_SECONDS,
        )
        leases.append(code_lease)
    except AppError:
        for lease in leases:
            limiter.release(lease)
        raise

    try:
        result = await service.join(
            _engine(request),
            code=payload.code,
            display_name=payload.display_name,
            cookie_token=request.cookies.get(PARTICIPANT_COOKIE),
            public_app_url=settings.public_app_url,
            coordinator=_coordinator(request),
        )
    except AppError:
        # Keep the failed-attempt hit, but release the tentative success slots.
        limiter.release(ip_lease)
        limiter.release(code_lease)
        raise
    except BaseException:
        for lease in leases:
            limiter.release(lease)
        raise
    limiter.release(failed_lease)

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
