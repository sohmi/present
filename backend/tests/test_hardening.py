from collections.abc import Iterator
from pathlib import Path

import pytest
from app.config import Settings
from app.core import hardening
from app.core.csrf import CSRF_HEADER
from app.main import create_app
from fastapi import FastAPI
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

LOGIN = "/api/v1/auth/login"
SIGNUP = "/api/v1/auth/signup"


async def login(request: Request) -> JSONResponse:
    body = await request.json()
    return JSONResponse({}, status_code=200 if body["password"] == "right" else 401)


async def signup(request: Request) -> JSONResponse:
    return JSONResponse({}, status_code=201)


async def echo(request: Request) -> JSONResponse:
    return JSONResponse({"size": len(await request.body())})


class Clock:
    now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture(autouse=True)
def fresh() -> Iterator[None]:
    hardening.reset()
    yield
    hardening.reset()


def client(clock: Clock | None = None, **settings: str) -> TestClient:
    app = Starlette(
        routes=[
            Route(LOGIN, login, methods=["POST"]),
            Route(SIGNUP, signup, methods=["POST"]),
            Route("/echo", echo, methods=["POST"]),
        ]
    )
    app.add_middleware(hardening.HardeningMiddleware, settings=settings, clock=clock or Clock())
    return TestClient(app)


def test_failed_logins_block_even_the_right_password_then_expire() -> None:
    clock = Clock()
    api = client(clock, LOGIN_MAX_FAILURES="3")
    for _ in range(3):
        assert api.post(LOGIN, json={"password": "wrong"}).status_code == 401
    blocked = api.post(LOGIN, json={"password": "right"})
    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) > 0
    clock.now += hardening.LOGIN_WINDOW_SECONDS
    assert api.post(LOGIN, json={"password": "right"}).status_code == 200


def test_successful_logins_are_not_counted() -> None:
    api = client(LOGIN_MAX_FAILURES="3")
    for _ in range(10):
        assert api.post(LOGIN, json={"password": "right"}).status_code == 200


def test_signup_can_be_closed() -> None:
    response = client(ALLOW_SIGNUP="false").post(SIGNUP, json={})
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "signups_closed"


def test_signups_are_limited() -> None:
    api = client(SIGNUP_MAX_PER_HOUR="2")
    codes = [api.post(SIGNUP, json={}).status_code for _ in range(3)]
    assert codes == [201, 201, 429]


def test_large_bodies_are_refused_and_normal_ones_arrive_whole() -> None:
    api = client()
    assert api.post("/echo", content=b"x" * 5000).json() == {"size": 5000}
    too_big = b"x" * (hardening.MAX_BODY_BYTES + 1)
    assert api.post("/echo", content=too_big).status_code == 413


def test_https_refuses_insecure_settings() -> None:
    site = {"PUBLIC_APP_URL": "https://polls.example.com"}
    with pytest.raises(RuntimeError):
        hardening.check_settings(site)
    with pytest.raises(RuntimeError):
        hardening.check_settings({**site, "COOKIE_SECURE": "false"})
    with pytest.raises(RuntimeError):
        hardening.check_settings({**site, "ALLOWED_ORIGINS": "http://localhost:8000"})
    hardening.check_settings({**site, "COOKIE_SECURE": "true"})
    hardening.check_settings({"PUBLIC_APP_URL": "http://192.168.1.5:8000"})


def _app(tmp_path: Path, migrated_db: str) -> FastAPI:
    settings = Settings(_env_file=None, database_url=migrated_db, cookie_secure=False)
    return create_app(settings, frontend_dist_dir=tmp_path / "missing-dist")


def test_app_factory_wires_login_throttling_and_security_headers(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, migrated_db: str
) -> None:
    monkeypatch.setenv("LOGIN_MAX_FAILURES", "2")
    api = _app(tmp_path, migrated_db)
    with TestClient(api) as client:
        token = client.get("/api/v1/csrf").json()["csrf_token"]
        headers = {CSRF_HEADER: token}
        payload = {"email": "host@example.com", "password": "wrong-password"}
        for _ in range(2):
            assert client.post(LOGIN, json=payload, headers=headers).status_code == 401

        blocked = client.post(LOGIN, json=payload, headers=headers)
        assert blocked.status_code == 429
        assert blocked.json()["error"]["code"] == "rate_limited"
        assert int(blocked.headers["Retry-After"]) > 0
        assert "content-security-policy" in blocked.headers


def test_app_factory_keeps_attempt_windows_isolated(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, migrated_db: str
) -> None:
    monkeypatch.setenv("LOGIN_MAX_FAILURES", "1")
    first_app = _app(tmp_path, migrated_db)
    second_app = _app(tmp_path, migrated_db)
    payload = {"email": "host@example.com", "password": "wrong-password"}
    with TestClient(first_app) as first, TestClient(second_app) as second:
        first_token = first.get("/api/v1/csrf").json()["csrf_token"]
        second_token = second.get("/api/v1/csrf").json()["csrf_token"]
        assert (
            first.post(LOGIN, json=payload, headers={CSRF_HEADER: first_token}).status_code == 401
        )
        assert (
            first.post(LOGIN, json=payload, headers={CSRF_HEADER: first_token}).status_code == 429
        )
        assert (
            second.post(LOGIN, json=payload, headers={CSRF_HEADER: second_token}).status_code == 401
        )


def test_app_factory_can_close_signups(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, migrated_db: str
) -> None:
    monkeypatch.setenv("ALLOW_SIGNUP", "false")
    api = _app(tmp_path, migrated_db)
    with TestClient(api) as client:
        token = client.get("/api/v1/csrf").json()["csrf_token"]
        response = client.post(
            "/api/v1/auth/signup",
            json={
                "email": "host@example.com",
                "password": "correct horse battery",
                "display_name": "Host Person",
            },
            headers={CSRF_HEADER: token},
        )
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "signups_closed"
        assert "content-security-policy" in response.headers


def test_app_factory_refuses_https_with_insecure_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PUBLIC_APP_URL", "https://polls.example.com")
    monkeypatch.setenv("COOKIE_SECURE", "false")
    monkeypatch.setenv("ALLOWED_ORIGINS", "https://polls.example.com")
    with pytest.raises(RuntimeError):
        create_app(Settings(_env_file=None))
