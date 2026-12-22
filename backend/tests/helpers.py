"""Small API helpers shared by M1 tests."""

from __future__ import annotations

from typing import Any

from httpx import AsyncClient, Response

CSRF_HEADER = "X-CSRF-Token"
DEFAULT_PASSWORD = "correct horse battery"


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
