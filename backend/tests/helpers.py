"""Small API helpers shared by M1/M2/M3 tests."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from httpx import AsyncClient, Response
from websockets.asyncio.client import connect as websockets_connect

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection

    from tests.conftest import LiveServer

CSRF_HEADER = "X-CSRF-Token"
DEFAULT_PASSWORD = "correct horse battery"
DEFAULT_WS_ORIGIN = "http://localhost:5173"


async def csrf_headers(client: AsyncClient) -> dict[str, str]:
    """Fetch (or reuse) the CSRF cookie and return the matching request header."""
    response = await client.get("/api/v1/csrf")
    assert response.status_code == 200
    return {CSRF_HEADER: response.json()["csrf_token"]}


async def csrf_token(client: AsyncClient) -> str:
    return (await csrf_headers(client))[CSRF_HEADER]


async def post_json(
    client: AsyncClient, url: str, payload: dict[str, Any], **kwargs: Any
) -> Response:
    headers = {**(kwargs.pop("headers", None) or {}), **await csrf_headers(client)}
    return await client.post(url, json=payload, headers=headers, **kwargs)


async def api_call(
    client: AsyncClient,
    method: str,
    url: str,
    *,
    if_match: str | int | None = None,
    json_body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    include_csrf: bool = True,
) -> Response:
    """Call the API with optional CSRF/If-Match headers and an optional JSON body."""
    merged: dict[str, str] = dict(headers or {})
    if include_csrf:
        merged.update(await csrf_headers(client))
    if if_match is not None:
        merged["If-Match"] = str(if_match)
    kwargs: dict[str, Any] = {"headers": merged}
    if json_body is not None:
        kwargs["json"] = json_body
    return await client.request(method, url, **kwargs)


async def add_block(
    client: AsyncClient,
    experience_id: str,
    *,
    if_match: str | int,
    block_type: str,
    config: dict[str, Any],
) -> Response:
    return await api_call(
        client,
        "POST",
        f"/api/v1/experiences/{experience_id}/blocks",
        if_match=if_match,
        json_body={"type": block_type, "config": config},
    )


async def signup(
    client: AsyncClient,
    *,
    email: str = "host@example.com",
    password: str = DEFAULT_PASSWORD,
    display_name: str = "Host Person",
) -> dict[str, Any]:
    response = await post_json(
        client,
        "/api/v1/auth/signup",
        {"email": email, "password": password, "display_name": display_name},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


async def create_experience(
    client: AsyncClient,
    *,
    title: str = "Team Warmup",
    description: str = "",
) -> dict[str, Any]:
    response = await post_json(
        client,
        "/api/v1/experiences",
        {"title": title, "description": description},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


WELCOME_CONFIG: dict[str, Any] = {"title": "Welcome", "body": "Hello there"}
CONTENT_CONFIG: dict[str, Any] = {
    "title": "Agenda",
    "body": "What we will do",
    "image_url": None,
}
POLL_CONFIG: dict[str, Any] = {"question": "Which colour?", "options": ["Coral", "Green", "Blue"]}
DEFAULT_BLOCKS: list[tuple[str, dict[str, Any]]] = [
    ("welcome", WELCOME_CONFIG),
    ("content", CONTENT_CONFIG),
    ("poll", POLL_CONFIG),
]


async def create_published_experience(
    client: AsyncClient,
    *,
    title: str = "Team Warmup",
    blocks: list[tuple[str, dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    """Create an experience with the given blocks and publish it."""
    draft = await create_experience(client, title=title)
    experience_id = draft["id"]
    version = draft["draft_version"]
    for block_type, config in DEFAULT_BLOCKS if blocks is None else blocks:
        added = await add_block(
            client,
            experience_id,
            if_match=version,
            block_type=block_type,
            config=config,
        )
        assert added.status_code == 201, added.text
        version = added.json()["draft_version"]
    published = await api_call(
        client,
        "POST",
        f"/api/v1/experiences/{experience_id}/publish",
        if_match=version,
    )
    assert published.status_code == 200, published.text
    body: dict[str, Any] = published.json()
    return body


async def launch_session(client: AsyncClient, experience_id: str) -> dict[str, Any]:
    response = await post_json(client, "/api/v1/sessions", {"experience_id": experience_id})
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def client_cookies(client: AsyncClient, *names: str) -> dict[str, str]:
    """Return the named cookies currently held by an httpx client."""
    wanted = set(names)
    return {
        cookie.name: cookie.value
        for cookie in client.cookies.jar
        if cookie.name in wanted and cookie.value is not None
    }


async def open_ws(
    live_server: LiveServer,
    path: str,
    *,
    cookies: dict[str, str] | None = None,
    origin: str | None = DEFAULT_WS_ORIGIN,
    extra_headers: dict[str, str] | None = None,
    open_timeout: float = 5.0,
) -> ClientConnection:
    """Open a real WebSocket connection against the test uvicorn server."""
    headers = dict(extra_headers or {})
    if cookies:
        headers["Cookie"] = "; ".join(f"{name}={value}" for name, value in cookies.items())
    return await websockets_connect(
        f"{live_server.ws_base_url}{path}",
        origin=origin,
        additional_headers=headers,
        proxy=None,
        open_timeout=open_timeout,
        max_size=4 * 1024 * 1024,
    )


async def recv_json(ws: ClientConnection, *, wait_seconds: float = 3.0) -> dict[str, Any]:
    raw = await asyncio.wait_for(ws.recv(), timeout=wait_seconds)
    data: dict[str, Any] = json.loads(raw)
    return data


async def recv_until(
    ws: ClientConnection,
    predicate: Callable[[dict[str, Any]], bool],
    *,
    wait_seconds: float = 3.0,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Read snapshots until ``predicate`` matches; returns it plus everything seen."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + wait_seconds
    seen: list[dict[str, Any]] = []
    while True:
        remaining = deadline - loop.time()
        if remaining <= 0:
            raise AssertionError(
                f"Timed out waiting for WebSocket snapshot; saw revisions "
                f"{[item.get('revision') for item in seen]}"
            )
        payload = await recv_json(ws, wait_seconds=remaining)
        seen.append(payload)
        if predicate(payload):
            return payload, seen


def assert_error(response: Response, status: int, code: str) -> dict[str, Any]:
    """Assert the response is the plan's error envelope and return the ``error`` object."""
    assert response.status_code == status, response.text
    body = response.json()
    assert set(body) == {"error"}
    error = body["error"]
    assert error["code"] == code
    assert isinstance(error["message"], str) and error["message"]
    assert isinstance(error["details"], dict)
    result: dict[str, Any] = error
    return result
