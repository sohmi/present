"""WebSocket endpoints: host projection + shared public projection (PLAN.md §7).

Handshakes are authenticated from cookies and require an explicit allowed
``Origin``; anything else is closed before acceptance. Each socket gets a
dedicated sender task with a one-slot coalescing mailbox. Participant socket
connect/disconnect triggers a fresh host snapshot so presence stays current.
"""

from __future__ import annotations

import asyncio
import contextlib

from fastapi import APIRouter, WebSocket
from sqlalchemy.ext.asyncio import AsyncEngine
from starlette.websockets import WebSocketDisconnect

from app.config import Settings
from app.modules.auth.service import SESSION_COOKIE
from app.modules.participants import service as participants_service
from app.modules.participants.service import PARTICIPANT_COOKIE
from app.modules.realtime.hub import RealtimeHub, SocketConnection
from app.modules.sessions import service as sessions_service

ws_router = APIRouter()


def _origin_allowed(websocket: WebSocket, settings: Settings) -> bool:
    origin = websocket.headers.get("origin")
    if origin is None:
        return False
    return origin.strip().rstrip("/") in settings.allowed_origins


async def _reject(websocket: WebSocket, code: int = 1008) -> None:
    await websocket.close(code=code)


async def _cleanup_connection(hub: RealtimeHub, conn: SocketConnection) -> None:
    removed = hub.unregister(conn)
    conn.stop()
    if conn.task is not None:
        if not conn.failing:
            conn.task.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await conn.task
    with contextlib.suppress(Exception):
        await conn.websocket.close()
    if removed and conn.participant_id is not None:
        await hub.refresh_host_presence(conn.session_id)


async def _receive_until_disconnect(websocket: WebSocket) -> None:
    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                return
    except WebSocketDisconnect:
        return


@ws_router.websocket("/ws/v1/host/{session_id}")
async def host_socket(websocket: WebSocket, session_id: str) -> None:
    app = websocket.app
    settings: Settings = app.state.settings
    engine: AsyncEngine = app.state.engine
    hub: RealtimeHub = app.state.realtime

    if not _origin_allowed(websocket, settings):
        await _reject(websocket)
        return
    host_token = websocket.cookies.get(SESSION_COOKIE)
    if not await sessions_service.host_owns_session(engine, host_token, session_id):
        await _reject(websocket)
        return

    await websocket.accept()
    conn = SocketConnection(
        websocket,
        hub=hub,
        role="host",
        session_id=session_id,
        participant_id=None,
    )
    hub.register(conn)
    conn.task = asyncio.create_task(conn.sender_loop())
    try:
        initial = await sessions_service.read_host_state(
            engine,
            session_id,
            public_app_url=settings.public_app_url,
            coordinator=getattr(app.state, "battle_coordinator", None),
        )
        if initial is not None:
            conn.offer(initial)
        await _receive_until_disconnect(websocket)
    finally:
        await _cleanup_connection(hub, conn)


@ws_router.websocket("/ws/v1/public/{session_id}")
async def public_socket(websocket: WebSocket, session_id: str) -> None:
    app = websocket.app
    settings: Settings = app.state.settings
    engine: AsyncEngine = app.state.engine
    hub: RealtimeHub = app.state.realtime

    if not _origin_allowed(websocket, settings):
        await _reject(websocket)
        return
    if not await sessions_service.session_exists(engine, session_id):
        await _reject(websocket)
        return

    host_token = websocket.cookies.get(SESSION_COOKIE)
    is_host = await sessions_service.host_owns_session(engine, host_token, session_id)
    participant_id: str | None = None
    if not is_host:
        participant = await participants_service.resolve_socket_participant(
            engine, websocket.cookies.get(PARTICIPANT_COOKIE), session_id
        )
        if participant is None:
            await _reject(websocket)
            return
        participant_id = str(participant["id"])

    await websocket.accept()
    conn = SocketConnection(
        websocket,
        hub=hub,
        role="public",
        session_id=session_id,
        participant_id=participant_id,
    )
    hub.register(conn)
    conn.task = asyncio.create_task(conn.sender_loop())
    try:
        initial = await sessions_service.read_public_state(
            engine,
            session_id,
            public_app_url=settings.public_app_url,
            participant_id=participant_id,
            coordinator=getattr(app.state, "battle_coordinator", None),
        )
        if initial is not None:
            conn.offer(initial)
        if conn.participant_id is not None:
            await hub.refresh_host_presence(session_id)
        await _receive_until_disconnect(websocket)
    finally:
        await _cleanup_connection(hub, conn)
