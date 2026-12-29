"""M5 tests for join-code rate limiting, trusted proxies and shared-IP rooms."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import pytest
from app.config import Settings
from app.core.rate_limit import FixedWindowRateLimiter, resolve_client_ip
from app.modules.participants import routes as participants_routes
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from starlette.requests import Request

from tests.helpers import (
    assert_error,
    create_published_experience,
    csrf_headers,
    launch_session,
    post_json,
    signup,
)


def _wrong_code(session_code: str) -> str:
    return "ZZZZZZ" if session_code != "ZZZZZZ" else "YYYYYY"


def _request_with_xff(client_host: str, x_forwarded_for: str | None) -> Request:
    headers: list[tuple[bytes, bytes]] = []
    if x_forwarded_for is not None:
        headers.append((b"x-forwarded-for", x_forwarded_for.encode("ascii")))
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/v1/join",
            "headers": headers,
            "client": (client_host, 1234),
        }
    )


def test_settings_parse_and_validate_trusted_proxies(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TRUSTED_PROXIES", "127.0.0.1, 10.0.0.0/8, ::1")
    settings = Settings(_env_file=None)
    assert settings.trusted_proxies == ["127.0.0.1", "10.0.0.0/8", "::1"]

    with pytest.raises(ValidationError):
        Settings(_env_file=None, trusted_proxies="not-an-ip")


def test_resolve_client_ip_ignores_forwarded_header_without_trusted_proxy() -> None:
    request = _request_with_xff("127.0.0.1", "203.0.113.9")
    assert resolve_client_ip(request, trusted_proxies=[]) == "127.0.0.1"


def test_resolve_client_ip_uses_rightmost_untrusted_hop_for_trusted_proxy() -> None:
    request = _request_with_xff("127.0.0.1", "203.0.113.9, 198.51.100.7")
    assert resolve_client_ip(request, trusted_proxies=["127.0.0.1"]) == "198.51.100.7"

    chain = _request_with_xff("10.0.0.2", "203.0.113.9, 10.0.0.5")
    assert resolve_client_ip(chain, trusted_proxies=["10.0.0.0/8"]) == "203.0.113.9"

    bad_prefix = _request_with_xff("127.0.0.1", "not-an-ip, 198.51.100.7")
    assert resolve_client_ip(bad_prefix, trusted_proxies=["127.0.0.1"]) == "198.51.100.7"

    bad_rightmost = _request_with_xff("127.0.0.1", "198.51.100.7, not-an-ip")
    assert resolve_client_ip(bad_rightmost, trusted_proxies=["127.0.0.1"]) == "127.0.0.1"


def test_fixed_window_limiter_acquires_releases_and_resets() -> None:
    now = [0.0]
    limiter = FixedWindowRateLimiter(clock=lambda: now[0])

    first = limiter.acquire("key", limit=2, window_seconds=60)
    assert first.lease is not None
    second = limiter.acquire("key", limit=2, window_seconds=60)
    assert second.lease is not None
    third = limiter.acquire("key", limit=2, window_seconds=60)
    assert third.lease is None
    assert third.retry_after == 60

    limiter.release(second.lease)
    retried = limiter.acquire("key", limit=2, window_seconds=60)
    assert retried.lease is not None
    assert limiter.acquire("key", limit=2, window_seconds=60).lease is None

    now[0] = 60.0
    reset = limiter.acquire("key", limit=2, window_seconds=60)
    assert reset.lease is not None
    assert reset.retry_after == 0

    # A longer warning window must not mask a shorter window's first warning.
    assert limiter.should_warn("203.0.113.9", window_ends_at=600) is True
    assert limiter.should_warn("203.0.113.9", window_ends_at=600) is False
    assert limiter.should_warn("203.0.113.9", window_ends_at=60) is True
    assert limiter.should_warn("203.0.113.9", window_ends_at=60) is False
    assert limiter.should_warn("203.0.113.9", window_ends_at=120) is True


async def test_fifty_phones_behind_one_ip_with_mistyped_codes_all_join(
    client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    code = session["join_code"]
    wrong_code = _wrong_code(code)

    # Every participant client uses the same direct peer IP (127.0.0.1), like
    # phones sharing one Wi-Fi NAT.
    phones = [await client_factory() for _ in range(50)]
    typo_responses = await asyncio.gather(
        *(
            post_json(
                phone,
                "/api/v1/join",
                {"code": wrong_code, "display_name": f"Guest {index:02d}"},
            )
            for index, phone in enumerate(phones[:10])
        )
    )
    for response in typo_responses:
        assert_error(response, 404, "not_found")

    joins = await asyncio.gather(
        *(
            post_json(
                phone,
                "/api/v1/join",
                {"code": code, "display_name": f"Guest {index:02d}"},
            )
            for index, phone in enumerate(phones)
        )
    )
    assert [response.status_code for response in joins] == [200] * 50, [
        response.text for response in joins
    ]
    assert len({response.json()["participant"]["id"] for response in joins}) == 50
    host_view = (await client.get(f"/api/v1/sessions/{session['session_id']}")).json()
    assert host_view["participant_count"] == 50
    assert host_view["revision"] == 50


async def test_correct_code_cannot_bypass_failed_join_block(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    clock = [0.0]
    app.state.rate_limiter = FixedWindowRateLimiter(clock=lambda: clock[0])
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    code = session["join_code"]
    wrong_code = _wrong_code(code)
    phone = await client_factory()
    headers = await csrf_headers(phone)
    assert participants_routes.JOIN_FAILED_LIMIT_PER_IP == 200

    for index in range(199):
        response = await phone.post(
            "/api/v1/join",
            json={"code": wrong_code, "display_name": f"Guess {index}"},
            headers=headers,
        )
        assert_error(response, 404, "not_found")

    # One failure short of the limit: a correct code succeeds and does not
    # consume a failed-attempt slot.
    allowed = await phone.post(
        "/api/v1/join",
        json={"code": code, "display_name": "Ada"},
        headers=headers,
    )
    assert allowed.status_code == 200, allowed.text

    last_failure = await phone.post(
        "/api/v1/join",
        json={"code": wrong_code, "display_name": "Guess 199"},
        headers=headers,
    )
    assert_error(last_failure, 404, "not_found")

    blocked = await phone.post(
        "/api/v1/join",
        json={"code": code, "display_name": "Grace"},
        headers=headers,
    )
    assert_error(blocked, 429, "rate_limited")
    assert 1 <= int(blocked.headers["retry-after"]) <= 60

    blocked_guess = await phone.post(
        "/api/v1/join",
        json={"code": wrong_code, "display_name": "Guess 200"},
        headers=headers,
    )
    assert_error(blocked_guess, 429, "rate_limited")

    clock[0] = 60.0
    unblocked = await phone.post(
        "/api/v1/join",
        json={"code": code, "display_name": "Grace"},
        headers=headers,
    )
    assert unblocked.status_code == 200, unblocked.text


async def test_x_forwarded_for_is_ignored_without_trusted_proxy(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    app.state.rate_limiter = FixedWindowRateLimiter(clock=lambda: 0.0)
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    code = session["join_code"]
    wrong_code = _wrong_code(code)
    phone = await client_factory()
    csrf = await csrf_headers(phone)

    for index in range(200):
        response = await phone.post(
            "/api/v1/join",
            json={"code": wrong_code, "display_name": "Ada"},
            headers={**csrf, "X-Forwarded-For": f"203.0.113.{index + 1}"},
        )
        assert_error(response, 404, "not_found")

    blocked = await phone.post(
        "/api/v1/join",
        json={"code": code, "display_name": "Ada"},
        headers={**csrf, "X-Forwarded-For": "198.51.100.200"},
    )
    assert_error(blocked, 429, "rate_limited")


async def test_trusted_proxy_uses_rightmost_untrusted_forwarded_hop(
    app: FastAPI,
    client: AsyncClient,
    client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app.state.rate_limiter = FixedWindowRateLimiter(clock=lambda: 0.0)
    monkeypatch.setattr(app.state.settings, "trusted_proxies", ["127.0.0.1"])
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    code = session["join_code"]
    wrong_code = _wrong_code(code)
    phone = await client_factory()
    csrf = await csrf_headers(phone)
    real_ip = "198.51.100.7"

    for index in range(200):
        response = await phone.post(
            "/api/v1/join",
            json={"code": wrong_code, "display_name": "Ada"},
            headers={
                **csrf,
                "X-Forwarded-For": f"203.0.113.{index + 1}, {real_ip}",
            },
        )
        assert_error(response, 404, "not_found")

    blocked = await phone.post(
        "/api/v1/join",
        json={"code": code, "display_name": "Ada"},
        headers={**csrf, "X-Forwarded-For": f"203.0.113.250, {real_ip}"},
    )
    assert_error(blocked, 429, "rate_limited")

    other_ip = await phone.post(
        "/api/v1/join",
        json={"code": code, "display_name": "Grace"},
        headers={**csrf, "X-Forwarded-For": "203.0.113.250, 198.51.100.8"},
    )
    assert other_ip.status_code == 200, other_ip.text


async def test_rate_limit_warning_is_once_per_ip_and_window_without_secrets(
    app: FastAPI,
    client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    clock = [0.0]
    app.state.rate_limiter = FixedWindowRateLimiter(clock=lambda: clock[0])
    monkeypatch.setattr(participants_routes, "JOIN_FAILED_LIMIT_PER_IP", 2)
    phone = await client_factory()
    headers = await csrf_headers(phone)
    phone.cookies.set("iep_participant", "secret-participant-cookie")
    wrong_code = "ABC123"
    display_name = "Secret Display Name"
    caplog.set_level(logging.WARNING, logger="app.modules.participants.routes")

    for _ in range(2):
        failed = await phone.post(
            "/api/v1/join",
            json={"code": wrong_code, "display_name": display_name},
            headers=headers,
        )
        assert_error(failed, 404, "not_found")

    for _ in range(2):
        blocked = await phone.post(
            "/api/v1/join",
            json={"code": wrong_code, "display_name": display_name},
            headers=headers,
        )
        assert_error(blocked, 429, "rate_limited")

    warnings = [
        record.getMessage()
        for record in caplog.records
        if record.name == "app.modules.participants.routes"
        and "Join rate limit exceeded" in record.getMessage()
    ]
    assert len(warnings) == 1
    assert "client_ip=127.0.0.1" in warnings[0]
    assert "bucket=failed_per_ip" in warnings[0]

    clock[0] = 60.0
    for _ in range(2):
        failed = await phone.post(
            "/api/v1/join",
            json={"code": wrong_code, "display_name": display_name},
            headers=headers,
        )
        assert_error(failed, 404, "not_found")
    blocked = await phone.post(
        "/api/v1/join",
        json={"code": wrong_code, "display_name": display_name},
        headers=headers,
    )
    assert_error(blocked, 429, "rate_limited")
    blocked_again = await phone.post(
        "/api/v1/join",
        json={"code": wrong_code, "display_name": display_name},
        headers=headers,
    )
    assert_error(blocked_again, 429, "rate_limited")

    warnings = [
        record.getMessage()
        for record in caplog.records
        if record.name == "app.modules.participants.routes"
        and "Join rate limit exceeded" in record.getMessage()
    ]
    assert len(warnings) == 2
    for message in warnings:
        assert wrong_code not in message
        assert display_name not in message
        assert "secret-participant-cookie" not in message


async def test_successful_join_ceilings_apply_per_ip_and_per_code(
    app: FastAPI,
    client: AsyncClient,
    client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = [0.0]
    app.state.rate_limiter = FixedWindowRateLimiter(clock=lambda: clock[0])
    monkeypatch.setattr(participants_routes, "JOIN_SUCCESS_LIMIT_PER_IP", 2)
    monkeypatch.setattr(participants_routes, "JOIN_SUCCESS_LIMIT_PER_CODE", 3)
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    code = session["join_code"]
    phone = await client_factory()
    csrf = await csrf_headers(phone)

    for name in ("Ada", "Grace"):
        response = await phone.post(
            "/api/v1/join",
            json={"code": code, "display_name": name},
            headers=csrf,
        )
        assert response.status_code == 200, response.text

    ip_limited = await phone.post(
        "/api/v1/join",
        json={"code": code, "display_name": "Katherine"},
        headers=csrf,
    )
    assert_error(ip_limited, 429, "rate_limited")

    async with AsyncClient(
        transport=ASGITransport(app=app, client=("198.51.100.20", 1234)),
        base_url="http://testserver",
    ) as outside:
        outside_headers = await csrf_headers(outside)
        joined = await outside.post(
            "/api/v1/join",
            json={"code": code, "display_name": "Katherine"},
            headers=outside_headers,
        )
        assert joined.status_code == 200, joined.text

    async with AsyncClient(
        transport=ASGITransport(app=app, client=("198.51.100.21", 1234)),
        base_url="http://testserver",
    ) as another:
        another_headers = await csrf_headers(another)
        code_limited = await another.post(
            "/api/v1/join",
            json={"code": code, "display_name": "Margaret"},
            headers=another_headers,
        )
        assert_error(code_limited, 429, "rate_limited")

    clock[0] = 600.0
    after_reset = await phone.post(
        "/api/v1/join",
        json={"code": code, "display_name": "Barbara"},
        headers=csrf,
    )
    assert after_reset.status_code == 200, after_reset.text
