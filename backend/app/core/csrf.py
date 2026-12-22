"""CSRF double-submit cookie protection for all non-safe `/api` requests."""

from __future__ import annotations

import secrets
from http.cookies import SimpleCookie

from starlette.datastructures import Headers
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.errors import error_response

CSRF_COOKIE = "iep_csrf"
CSRF_HEADER = "x-csrf-token"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
_MIN_TOKEN_LENGTH = 16
_MAX_TOKEN_LENGTH = 256


def generate_csrf_token() -> str:
    """Generate a random CSRF token (43 URL-safe characters from 32 bytes)."""
    return secrets.token_urlsafe(32)


def is_plausible_csrf_token(token: str | None) -> bool:
    if token is None:
        return False
    return _MIN_TOKEN_LENGTH <= len(token) <= _MAX_TOKEN_LENGTH


def _cookie_value(cookie_header: str, name: str) -> str | None:
    if not cookie_header:
        return None
    jar = SimpleCookie()
    try:
        jar.load(cookie_header)
    except Exception:  # malformed Cookie header
        return None
    morsel = jar.get(name)
    return morsel.value if morsel is not None else None


class CsrfMiddleware:
    """Require ``X-CSRF-Token`` to match the ``iep_csrf`` cookie on unsafe `/api`.

    Safe methods (GET/HEAD/OPTIONS) and non-`/api` paths (such as `/health` and
    the future WebSocket routes) pass through untouched.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = str(scope.get("path", ""))
        method = str(scope.get("method", "GET")).upper()
        is_api_path = path == "/api" or path.startswith("/api/")
        if not is_api_path or method in SAFE_METHODS:
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        cookie_token = _cookie_value(headers.get("cookie", ""), CSRF_COOKIE)
        header_token = headers.get(CSRF_HEADER)

        if (
            not is_plausible_csrf_token(cookie_token)
            or not is_plausible_csrf_token(header_token)
            or not secrets.compare_digest(cookie_token or "", header_token or "")
        ):
            response = error_response(
                403,
                "csrf_failed",
                "Missing or invalid CSRF token.",
            )
            await response(scope, receive, send)
            return

        await self.app(scope, receive, send)
