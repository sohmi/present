"""M0 tests for app factory, settings, /health, CSRF middleware and SPA fallback."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from app.config import Settings
from app.core.csrf import CSRF_COOKIE, CSRF_HEADER
from app.main import create_app
from fastapi.testclient import TestClient
from pydantic import ValidationError


def _settings(tmp_path: Path, **overrides: Any) -> Settings:
    defaults: dict[str, Any] = {
        "_env_file": None,
        "database_url": f"sqlite+aiosqlite:///{(tmp_path / 'app.db').as_posix()}",
    }
    defaults.update(overrides)
    return Settings(**defaults)


def test_health_ok(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_settings_parse_lan_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PUBLIC_APP_URL", "http://192.168.1.20:5173/")
    monkeypatch.setenv("ALLOWED_ORIGINS", "http://localhost:5173, http://192.168.1.20:5173/")
    monkeypatch.setenv("COOKIE_SECURE", "true")
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite:///./custom.db")

    settings = Settings(_env_file=None)

    assert settings.public_app_url == "http://192.168.1.20:5173"
    assert settings.allowed_origins == [
        "http://localhost:5173",
        "http://192.168.1.20:5173",
    ]
    assert settings.cookie_secure is True
    assert settings.database_url == "sqlite+aiosqlite:///./custom.db"


def test_settings_reject_wildcard_and_empty_origins() -> None:
    with pytest.raises(ValidationError):
        Settings(_env_file=None, allowed_origins="*")
    with pytest.raises(ValidationError):
        Settings(_env_file=None, allowed_origins="http://localhost:5173,*")
    with pytest.raises(ValidationError):
        Settings(_env_file=None, allowed_origins="  ,  ")
    with pytest.raises(ValidationError):
        Settings(_env_file=None, allowed_origins="localhost:5173")


def test_csrf_endpoint_sets_readable_lax_cookie_and_reuses_token(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path, cookie_secure=False))
    with TestClient(app) as client:
        first = client.get("/api/v1/csrf")
        assert first.status_code == 200
        token = first.json()["csrf_token"]
        assert len(token) >= 32

        set_cookie = first.headers["set-cookie"]
        lowered = set_cookie.lower()
        assert set_cookie.startswith(f"{CSRF_COOKIE}={token}")
        assert "httponly" not in lowered
        assert "path=/" in lowered
        assert "samesite=lax" in lowered
        assert "secure" not in lowered

        assert client.cookies.get(CSRF_COOKIE) == token

        second = client.get("/api/v1/csrf")
        assert second.status_code == 200
        assert second.json()["csrf_token"] == token


def test_csrf_endpoint_replaces_invalid_existing_cookie(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        client.cookies.set(CSRF_COOKIE, "too-short")
        response = client.get("/api/v1/csrf")
        token = response.json()["csrf_token"]
        assert token != "too-short"
        assert len(token) >= 32
        assert response.cookies.get(CSRF_COOKIE) == token


def test_csrf_cookie_has_secure_flag_when_configured(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path, cookie_secure=True))
    with TestClient(app) as client:
        response = client.get("/api/v1/csrf")
    assert response.status_code == 200
    assert "secure" in response.headers["set-cookie"].lower()


def test_csrf_blocks_unsafe_api_requests_without_matching_token(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        # No cookie, no header.
        missing = client.post("/api/v1/does-not-exist", json={})
        assert missing.status_code == 403
        assert missing.json() == {
            "error": {
                "code": "csrf_failed",
                "message": "Missing or invalid CSRF token.",
                "details": {},
            }
        }

        # Obtain a valid cookie/token pair.
        token = client.get("/api/v1/csrf").json()["csrf_token"]

        # Cookie present (sent automatically by the client), header missing.
        no_header = client.post("/api/v1/does-not-exist", json={})
        assert no_header.status_code == 403
        assert no_header.json()["error"]["code"] == "csrf_failed"

        # Header mismatches the cookie.
        mismatch = client.post(
            "/api/v1/does-not-exist",
            json={},
            headers={CSRF_HEADER: "x" * len(token)},
        )
        assert mismatch.status_code == 403

        # Matching cookie + header passes the middleware and reaches routing.
        allowed = client.post(
            "/api/v1/does-not-exist",
            json={},
            headers={CSRF_HEADER: token},
        )
        # (The catch-all SPA route matches the path, so routing answers 405, not 403.)
        assert allowed.status_code == 405
        assert allowed.json()["error"]["code"] == "method_not_allowed"
        assert "error" in allowed.json()

        # The /api prefix (without /v1) is protected too.
        api_root = client.post("/api", json={})
        assert api_root.status_code == 403
        assert api_root.json()["error"]["code"] == "csrf_failed"

        # Non-/api paths are not subject to CSRF middleware (405 from routing here).
        health_post = client.post("/health")
        assert health_post.status_code == 405
        assert health_post.json() != {
            "error": {
                "code": "csrf_failed",
                "message": "Missing or invalid CSRF token.",
                "details": {},
            }
        }


def test_csrf_ignores_matching_but_implausibly_short_tokens(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/does-not-exist",
            json={},
            headers={CSRF_HEADER: "short", "Cookie": f"{CSRF_COOKIE}=short"},
        )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "csrf_failed"


def test_safe_methods_pass_without_csrf(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
        assert client.get("/api/v1/csrf").status_code == 200
        # Unknown GET under /api passes CSRF and returns the JSON 404 envelope.
        missing = client.get("/api/v1/does-not-exist")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "not_found"


def test_spa_fallback_when_built_frontend_exists(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(
        '<!doctype html><title>Shell</title><div id="root"></div>', encoding="utf-8"
    )
    (dist / "assets" / "app.js").write_text("console.log('shell');", encoding="utf-8")

    app = create_app(_settings(tmp_path), frontend_dist_dir=dist)
    with TestClient(app) as client:
        root = client.get("/")
        assert root.status_code == 200
        assert '<div id="root"></div>' in root.text
        assert "text/html" in root.headers["content-type"]

        deep_link = client.get("/some/client/route")
        assert deep_link.status_code == 200
        assert '<div id="root"></div>' in deep_link.text

        asset = client.get("/assets/app.js")
        assert asset.status_code == 200
        assert "console.log" in asset.text

        api_missing = client.get("/api/v1/nope")
        assert api_missing.status_code == 404
        assert api_missing.json()["error"]["code"] == "not_found"

        ws_missing = client.get("/ws/v1/nope")
        assert ws_missing.status_code == 404
        assert ws_missing.json()["error"]["code"] == "not_found"


def test_security_headers_on_spa_and_assets_over_http(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(
        '<!doctype html><title>Shell</title><div id="root"></div>', encoding="utf-8"
    )
    (dist / "assets" / "app.js").write_text("console.log('shell');", encoding="utf-8")

    app = create_app(_settings(tmp_path, cookie_secure=True), frontend_dist_dir=dist)
    with TestClient(app) as client:
        csp = (
            "default-src 'self'; "
            "script-src 'self'; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: https: http:; "
            "font-src 'self' data:; "
            "connect-src 'self' ws: wss:; "
            "media-src 'self' blob:; "
            "object-src 'none'; "
            "base-uri 'self'; "
            "form-action 'self'; "
            "frame-ancestors 'none'"
        )
        for path in ("/", "/some/client/route", "/assets/app.js"):
            response = client.get(path)
            assert response.status_code == 200
            assert response.headers["content-security-policy"] == csp
            assert response.headers["x-content-type-options"] == "nosniff"
            assert response.headers["x-frame-options"] == "DENY"
            assert response.headers["referrer-policy"] == "strict-origin-when-cross-origin"
            assert (
                response.headers["permissions-policy"] == "camera=(), microphone=(), geolocation=()"
            )
            assert "strict-transport-security" not in response.headers

        csrf_rejected = client.post("/api/v1/does-not-exist", json={})
        assert csrf_rejected.status_code == 403
        assert csrf_rejected.headers["content-security-policy"] == csp
        assert csrf_rejected.headers["x-frame-options"] == "DENY"
        assert "strict-transport-security" not in csrf_rejected.headers


def test_hsts_is_sent_only_over_https(tmp_path: Path) -> None:
    http_app = create_app(_settings(tmp_path), frontend_dist_dir=tmp_path / "missing-dist")
    with TestClient(http_app) as http_client:
        http_response = http_client.get("/health")
    assert http_response.status_code == 200
    assert "strict-transport-security" not in http_response.headers

    https_app = create_app(_settings(tmp_path), frontend_dist_dir=tmp_path / "missing-dist")
    with TestClient(https_app, base_url="https://testserver") as https_client:
        https_response = https_client.get("/health")
    assert https_response.status_code == 200
    assert (
        https_response.headers["strict-transport-security"] == "max-age=31536000; includeSubDomains"
    )


def test_spa_fallback_returns_json_404_without_build(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path), frontend_dist_dir=tmp_path / "missing-dist")
    with TestClient(app) as client:
        response = client.get("/")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_405_and_validation_errors_use_error_envelope(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path), frontend_dist_dir=tmp_path / "missing-dist")
    with TestClient(app) as client:
        token = client.get("/api/v1/csrf").json()["csrf_token"]
        headers = {CSRF_HEADER: token}

        wrong_method = client.delete("/api/v1/csrf", headers=headers)
        assert wrong_method.status_code == 405
        assert wrong_method.json() == {
            "error": {
                "code": "method_not_allowed",
                "message": "Method not allowed.",
                "details": {},
            }
        }

        invalid_body = client.post(
            "/api/v1/auth/signup",
            json={"email": "not-an-email", "password": "short"},
            headers=headers,
        )
        assert invalid_body.status_code == 422
        body = invalid_body.json()
        assert set(body) == {"error"}
        assert body["error"]["code"] == "validation_error"
        assert body["error"]["message"] == "Request validation failed."
        errors = body["error"]["details"]["errors"]
        assert isinstance(errors, list) and len(errors) >= 2
        assert all({"loc", "msg", "type"} <= set(item) for item in errors)


def test_app_database_access_goes_through_transaction_helpers() -> None:
    """Only db.py may create engines/connections; modules must use read_tx/write_tx."""
    app_dir = Path(__file__).resolve().parents[1] / "app"
    forbidden = (
        "create_async_engine",
        "create_engine",
        ".connect(",
        ".begin(",
        "AsyncSession",
        "Session(",
    )
    offenders: list[tuple[str, str]] = []
    for path in app_dir.rglob("*.py"):
        if path.name == "db.py":
            continue
        source = path.read_text(encoding="utf-8")
        for needle in forbidden:
            if needle in source:
                offenders.append((str(path.relative_to(app_dir)), needle))
    assert offenders == []
