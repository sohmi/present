"""Host auth routes under ``/api/v1/auth``."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response
from sqlalchemy.ext.asyncio import AsyncEngine

from app.config import Settings
from app.modules.auth import service as auth_service
from app.modules.auth.schemas import LoginIn, SignupIn, StatusOut, UserOut
from app.modules.auth.service import SESSION_COOKIE, SESSION_TTL_SECONDS

router = APIRouter(prefix="/auth", tags=["auth"])


def _engine(request: Request) -> AsyncEngine:
    engine: AsyncEngine = request.app.state.engine
    return engine


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _set_session_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )


def _clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=SESSION_COOKIE,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
    )


@router.post("/signup", status_code=201, response_model=UserOut)
async def signup(payload: SignupIn, request: Request, response: Response) -> UserOut:
    user, token = await auth_service.signup(
        _engine(request),
        email=str(payload.email),
        password=payload.password,
        display_name=payload.display_name,
    )
    _set_session_cookie(response, token, _settings(request))
    return UserOut(**user)


@router.post("/login", response_model=UserOut)
async def login(payload: LoginIn, request: Request, response: Response) -> UserOut:
    user, token = await auth_service.login(
        _engine(request),
        email=str(payload.email),
        password=payload.password,
    )
    _set_session_cookie(response, token, _settings(request))
    return UserOut(**user)


@router.post("/logout", response_model=StatusOut)
async def logout(request: Request, response: Response) -> StatusOut:
    token = request.cookies.get(SESSION_COOKIE)
    await auth_service.logout(_engine(request), token)
    _clear_session_cookie(response, _settings(request))
    return StatusOut(status="ok")


@router.get("/me", response_model=UserOut)
async def me(request: Request) -> UserOut:
    token = request.cookies.get(SESSION_COOKIE)
    user = await auth_service.get_current_user(_engine(request), token)
    return UserOut(**user.public_dict())
