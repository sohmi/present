"""M1 tests for host auth: signup, login, logout, me, Argon2id and session cookies."""

from __future__ import annotations

import hashlib
from datetime import datetime
from pathlib import Path
from typing import Any

from app.db import read_tx, write_tx
from app.main import create_app
from app.modules.auth.service import SESSION_COOKIE
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import make_settings
from tests.helpers import (
    CSRF_HEADER,
    DEFAULT_PASSWORD,
    assert_error,
    csrf_headers,
    csrf_token,
    post_json,
    signup,
)


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


async def _fetch_all(engine: AsyncEngine, table: str) -> list[dict[str, Any]]:
    async def work(conn: Any) -> list[dict[str, Any]]:
        result = await conn.execute(text(f"SELECT * FROM {table}"))
        return [dict(row) for row in result.mappings().all()]

    return await read_tx(engine, work)


def _set_cookie_header(response: Any) -> str:
    return str(response.headers["set-cookie"])


async def test_signup_creates_argon2id_user_and_opaque_session_cookie(
    app: FastAPI, client: AsyncClient
) -> None:
    response = await post_json(
        client,
        "/api/v1/auth/signup",
        {
            "email": "Host@Example.COM",
            "password": "s3cret-pass",
            "display_name": "  Ada Host  ",
        },
    )
    assert response.status_code == 201, response.text
    profile = response.json()
    assert set(profile) == {"id", "email", "display_name", "created_at"}
    assert profile["email"] == "host@example.com"
    assert profile["display_name"] == "Ada Host"
    assert len(profile["id"]) == 36
    assert profile["created_at"].endswith("Z")
    assert "password" not in response.text

    set_cookie = _set_cookie_header(response)
    lowered = set_cookie.lower()
    assert f"{SESSION_COOKIE}=" in set_cookie
    assert "httponly" in lowered
    assert "samesite=lax" in lowered
    assert "path=/" in lowered
    assert "max-age=2592000" in lowered
    assert "secure" not in lowered

    token = client.cookies.get(SESSION_COOKIE)
    assert token is not None
    assert len(token) >= 43
    assert token not in profile.values()

    users = await _fetch_all(app.state.engine, "users")
    sessions = await _fetch_all(app.state.engine, "user_sessions")
    assert len(users) == 1
    assert len(sessions) == 1
    user = users[0]
    session = sessions[0]
    assert user["id"] == profile["id"]
    assert user["email"] == "host@example.com"
    assert user["display_name"] == "Ada Host"
    assert user["password_hash"].startswith("$argon2id$")
    assert "s3cret-pass" not in user["password_hash"]
    assert session["user_id"] == user["id"]
    assert session["token_hash"] == hashlib.sha256(token.encode("utf-8")).hexdigest()
    assert session["token_hash"] != token
    assert len(session["token_hash"]) == 64
    ttl = _parse_iso(session["expires_at"]) - _parse_iso(session["created_at"])
    assert abs(ttl.total_seconds() - 30 * 24 * 3600) < 1

    me = await client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json() == profile


async def test_signup_cookie_secure_flag_follows_settings(migrated_db: str, tmp_path: Path) -> None:
    application = create_app(
        make_settings(tmp_path, migrated_db, cookie_secure=True),
        frontend_dist_dir=tmp_path / "missing-dist",
    )
    async with application.router.lifespan_context(application):
        transport = ASGITransport(app=application)
        # HTTPS base URL so httpx sends the Secure cookie back on the POST.
        async with AsyncClient(transport=transport, base_url="https://testserver") as secure_client:
            response = await post_json(
                secure_client,
                "/api/v1/auth/signup",
                {
                    "email": "secure@example.com",
                    "password": DEFAULT_PASSWORD,
                    "display_name": "Secure Host",
                },
            )
            assert response.status_code == 201, response.text
            lowered = _set_cookie_header(response).lower()
            assert "secure" in lowered
            assert "httponly" in lowered
            assert "samesite=lax" in lowered


async def test_signup_rejects_duplicate_email_case_insensitively(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client, email="host@example.com")

    other = await client_factory()
    response = await post_json(
        other,
        "/api/v1/auth/signup",
        {
            "email": "HOST@Example.com",
            "password": DEFAULT_PASSWORD,
            "display_name": "Second Host",
        },
    )
    error = assert_error(response, 409, "email_taken")
    assert "already exists" in error["message"]
    assert other.cookies.get(SESSION_COOKIE) is None

    assert len(await _fetch_all(app.state.engine, "users")) == 1
    assert len(await _fetch_all(app.state.engine, "user_sessions")) == 1


async def test_signup_validation_errors_use_error_envelope(client: AsyncClient) -> None:
    cases: list[tuple[dict[str, Any], str]] = [
        ({"email": "bad-email", "password": DEFAULT_PASSWORD, "display_name": "A"}, "email"),
        ({"email": "a@example.com", "password": "short", "display_name": "A"}, "password"),
        (
            {"email": "a@example.com", "password": DEFAULT_PASSWORD, "display_name": "   "},
            "display_name",
        ),
        ({"email": "a@example.com", "password": DEFAULT_PASSWORD}, "display_name"),
        (
            {
                "email": "a@example.com",
                "password": DEFAULT_PASSWORD,
                "display_name": "A",
                "is_admin": True,
            },
            "is_admin",
        ),
    ]
    for payload, expected_field in cases:
        response = await post_json(client, "/api/v1/auth/signup", payload)
        error = assert_error(response, 422, "validation_error")
        errors = error["details"]["errors"]
        assert isinstance(errors, list) and errors
        assert any(expected_field in item["loc"] for item in errors)
        assert all({"loc", "msg", "type"} <= set(item) for item in errors)
        assert f"{SESSION_COOKIE}=" not in response.headers.get("set-cookie", "")


async def test_login_creates_new_session_and_rejects_bad_credentials(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    profile = await signup(client, email="host@example.com", password=DEFAULT_PASSWORD)
    first_token = client.cookies.get(SESSION_COOKIE)

    login_client = await client_factory()
    response = await post_json(
        login_client,
        "/api/v1/auth/login",
        {"email": "HOST@example.com", "password": DEFAULT_PASSWORD},
    )
    assert response.status_code == 200, response.text
    assert response.json() == profile
    assert "httponly" in _set_cookie_header(response).lower()
    second_token = login_client.cookies.get(SESSION_COOKIE)
    assert second_token is not None and second_token != first_token

    sessions = await _fetch_all(app.state.engine, "user_sessions")
    assert len(sessions) == 2
    stored_hashes = {row["token_hash"] for row in sessions}
    assert hashlib.sha256(str(second_token).encode("utf-8")).hexdigest() in stored_hashes

    assert (await login_client.get("/api/v1/auth/me")).status_code == 200
    assert (await client.get("/api/v1/auth/me")).status_code == 200

    wrong_password = await post_json(
        login_client,
        "/api/v1/auth/login",
        {"email": "host@example.com", "password": "wrong-password"},
    )
    error_wrong = assert_error(wrong_password, 401, "invalid_credentials")

    unknown_email = await post_json(
        login_client,
        "/api/v1/auth/login",
        {"email": "nobody@example.com", "password": DEFAULT_PASSWORD},
    )
    error_unknown = assert_error(unknown_email, 401, "invalid_credentials")
    assert error_wrong["message"] == error_unknown["message"]
    assert len(await _fetch_all(app.state.engine, "user_sessions")) == 2

    invalid_login = await post_json(
        login_client, "/api/v1/auth/login", {"email": "host@example.com", "password": ""}
    )
    assert_error(invalid_login, 422, "validation_error")


async def test_me_requires_valid_unexpired_session_cookie(
    app: FastAPI, client: AsyncClient
) -> None:
    no_cookie = await client.get("/api/v1/auth/me")
    assert_error(no_cookie, 401, "unauthenticated")

    client.cookies.set(SESSION_COOKIE, "not-a-real-session-token")
    bogus = await client.get("/api/v1/auth/me")
    assert_error(bogus, 401, "unauthenticated")
    client.cookies.clear()

    profile = await signup(client)
    assert (await client.get("/api/v1/auth/me")).json() == profile

    token = client.cookies.get(SESSION_COOKIE)
    assert token is not None
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()

    async def expire(conn: Any) -> None:
        await conn.execute(
            text("UPDATE user_sessions SET expires_at = :past WHERE token_hash = :token_hash"),
            {"past": "2000-01-01T00:00:00.000000Z", "token_hash": token_hash},
        )

    await write_tx(app.state.engine, expire)

    expired = await client.get("/api/v1/auth/me")
    assert_error(expired, 401, "unauthenticated")


async def test_logout_deletes_only_current_session_and_clears_cookie(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    other = await client_factory()
    login_response = await post_json(
        other,
        "/api/v1/auth/login",
        {"email": "host@example.com", "password": DEFAULT_PASSWORD},
    )
    assert login_response.status_code == 200
    assert len(await _fetch_all(app.state.engine, "user_sessions")) == 2

    headers = await csrf_headers(other)
    logout = await other.post("/api/v1/auth/logout", headers=headers)
    assert logout.status_code == 200
    assert logout.json() == {"status": "ok"}
    set_cookie = _set_cookie_header(logout).lower()
    assert f"{SESSION_COOKIE}=" in set_cookie
    assert "max-age=0" in set_cookie

    assert_error(await other.get("/api/v1/auth/me"), 401, "unauthenticated")
    assert (await client.get("/api/v1/auth/me")).status_code == 200
    remaining = await _fetch_all(app.state.engine, "user_sessions")
    assert len(remaining) == 1
    assert (
        remaining[0]["token_hash"]
        == hashlib.sha256(str(client.cookies.get(SESSION_COOKIE)).encode("utf-8")).hexdigest()
    )

    # Logging out again without a valid session is idempotent and still clears the cookie.
    second_logout = await other.post("/api/v1/auth/logout", headers=await csrf_headers(other))
    assert second_logout.status_code == 200
    assert "max-age=0" in _set_cookie_header(second_logout).lower()
    assert (await client.get("/api/v1/auth/me")).status_code == 200


async def test_unsafe_auth_routes_require_csrf(app: FastAPI, client: AsyncClient) -> None:
    payload = {
        "email": "host@example.com",
        "password": DEFAULT_PASSWORD,
        "display_name": "Host",
    }
    no_token = await client.post("/api/v1/auth/signup", json=payload)
    assert_error(no_token, 403, "csrf_failed")
    assert len(await _fetch_all(app.state.engine, "users")) == 0

    token = await csrf_token(client)
    signup_response = await client.post(
        "/api/v1/auth/signup", json=payload, headers={CSRF_HEADER: token}
    )
    assert signup_response.status_code == 201

    # Cookie is present, header is missing.
    login_no_header = await client.post(
        "/api/v1/auth/login", json={"email": "host@example.com", "password": DEFAULT_PASSWORD}
    )
    assert_error(login_no_header, 403, "csrf_failed")

    logout_no_header = await client.post("/api/v1/auth/logout")
    assert_error(logout_no_header, 403, "csrf_failed")
    assert (await client.get("/api/v1/auth/me")).status_code == 200
