"""Request protections that need no other project code.

Wired up in app/main.py:

    from app.core.hardening import HardeningMiddleware, SlidingWindow, check_settings

    check_settings(settings_mapping)
    app.add_middleware(HardeningMiddleware, attempts=SlidingWindow())

Each middleware instance keeps its own sliding window (so app factories and tests
do not share counters). Counters reset on restart and need a single worker.
Behind a reverse proxy, run uvicorn with --forwarded-allow-ips=<proxy ip>,
or every visitor will look like the proxy.
"""

from __future__ import annotations

import os
import time
from collections import deque
from collections.abc import Callable, Mapping
from pathlib import Path

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

LOGIN_PATHS = ("/auth/login",)
SIGNUP_PATHS = ("/auth/signup", "/auth/register")
LOGIN_FAILURE_STATUSES = {400, 401, 422}
LOGIN_WINDOW_SECONDS = 15 * 60
SIGNUP_WINDOW_SECONDS = 60 * 60
MAX_BODY_BYTES = 256 * 1024
OFF = {"false", "0", "no", "off"}
ON = {"true", "1", "yes", "on"}


def load_settings() -> dict[str, str]:
    """Read .env (project root, then backend/). Real environment variables win."""
    values: dict[str, str] = {}
    here = Path(__file__).resolve()
    for folder in (here.parents[3], here.parents[2]):
        env_file = folder / ".env"
        if not env_file.is_file():
            continue
        text = env_file.read_text(encoding="utf-8-sig", errors="replace")
        for line in text.splitlines():
            key, separator, value = line.partition("=")
            if separator and not key.strip().startswith("#"):
                values[key.strip()] = value.strip().strip("\"'")
    values.update(os.environ)
    return values


def check_settings(settings: Mapping[str, str] | None = None) -> None:
    """Refuse to start an https site with settings meant for Wi-Fi testing."""
    values = load_settings() if settings is None else settings
    if not values.get("PUBLIC_APP_URL", "").strip().lower().startswith("https://"):
        return
    if values.get("COOKIE_SECURE", "").strip().lower() not in ON:
        raise RuntimeError("PUBLIC_APP_URL is https, so set COOKIE_SECURE=true")
    if "http://" in values.get("ALLOWED_ORIGINS", "").lower():
        raise RuntimeError("PUBLIC_APP_URL is https, so remove http:// origins")


class SlidingWindow:
    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = {}

    def retry_after(self, key: str, limit: int, window: int, now: float) -> int:
        """Seconds the caller must wait, or 0 if another attempt is allowed."""
        hits = self._hits.get(key)
        if hits is None:
            return 0
        while hits and now - hits[0] >= window:
            hits.popleft()
        if len(hits) < limit:
            return 0
        return int(window - (now - hits[0])) + 1

    def add(self, key: str, now: float) -> None:
        self._hits.setdefault(key, deque()).append(now)

    def remove(self, key: str, moment: float) -> None:
        hits = self._hits.get(key)
        if hits and moment in hits:
            hits.remove(moment)

    def clear(self) -> None:
        self._hits.clear()


_attempts = SlidingWindow()


def reset() -> None:
    """Forget all attempts. Tests call this between cases."""
    _attempts.clear()


def _error(
    status: int, code: str, message: str, headers: dict[str, str] | None = None
) -> JSONResponse:
    body = {"error": {"code": code, "message": message, "details": None}}
    return JSONResponse(body, status_code=status, headers=headers)


def _too_many(wait: int) -> JSONResponse:
    message = f"Too many attempts. Try again in {wait} seconds."
    return _error(429, "rate_limited", message, {"Retry-After": str(wait)})


class HardeningMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        settings: Mapping[str, str] | None = None,
        clock: Callable[[], float] = time.monotonic,
        attempts: SlidingWindow | None = None,
    ) -> None:
        values = load_settings() if settings is None else settings
        self.app = app
        self.clock = clock
        self.attempts = attempts if attempts is not None else _attempts
        self.allow_signup = values.get("ALLOW_SIGNUP", "true").lower() not in OFF
        self.login_limit = int(values.get("LOGIN_MAX_FAILURES", "20"))
        self.signup_limit = int(values.get("SIGNUP_MAX_PER_HOUR", "20"))

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] not in {"POST", "PUT", "PATCH"}:
            await self.app(scope, receive, send)
            return

        chunks: list[bytes] = []
        size = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunks.append(message.get("body", b""))
            size += len(chunks[-1])
            if size > MAX_BODY_BYTES:
                too_large = _error(413, "payload_too_large", "Request is too large.")
                await too_large(scope, receive, send)
                return
            if not message.get("more_body", False):
                break

        delivered = False

        async def replay() -> Message:
            nonlocal delivered
            if delivered:
                return await receive()
            delivered = True
            return {"type": "http.request", "body": b"".join(chunks)}

        path = scope["path"].rstrip("/")
        client = scope.get("client")
        address = client[0] if client else "unknown"

        if path.endswith(SIGNUP_PATHS):
            await self._signup(address, scope, replay, send)
        elif path.endswith(LOGIN_PATHS):
            await self._login(address, scope, replay, send)
        else:
            await self.app(scope, replay, send)

    async def _signup(self, address: str, scope: Scope, receive: Receive, send: Send) -> None:
        if not self.allow_signup:
            closed = _error(403, "signups_closed", "Signups are closed.")
            await closed(scope, receive, send)
            return
        key, now = f"signup:{address}", self.clock()
        wait = self.attempts.retry_after(key, self.signup_limit, SIGNUP_WINDOW_SECONDS, now)
        if wait:
            await _too_many(wait)(scope, receive, send)
            return
        self.attempts.add(key, now)
        await self.app(scope, receive, send)

    async def _login(self, address: str, scope: Scope, receive: Receive, send: Send) -> None:
        key, now = f"login:{address}", self.clock()
        wait = self.attempts.retry_after(key, self.login_limit, LOGIN_WINDOW_SECONDS, now)
        if wait:
            await _too_many(wait)(scope, receive, send)
            return
        # Count the attempt before checking it, so parallel guesses cannot slip past.
        self.attempts.add(key, now)

        async def watch(message: Message) -> None:
            if (
                message["type"] == "http.response.start"
                and message["status"] not in LOGIN_FAILURE_STATUSES
            ):
                self.attempts.remove(key, now)
            await send(message)

        await self.app(scope, receive, watch)
