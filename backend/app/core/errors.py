"""JSON error envelope, application errors and FastAPI exception handlers."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.db import BusyError

_STATUS_CODES: dict[int, str] = {
    400: "bad_request",
    401: "unauthenticated",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    422: "validation_error",
    429: "rate_limited",
    503: "busy",
}

_CANONICAL_MESSAGES: dict[int, str] = {
    400: "Bad request.",
    401: "Authentication required.",
    403: "Forbidden.",
    404: "Not found.",
    405: "Method not allowed.",
    409: "Conflict.",
    422: "Request validation failed.",
    429: "Too many requests.",
    503: "Service unavailable.",
}


class AppError(Exception):
    """Domain error rendered as the standard JSON error envelope."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details or {}
        self.headers = headers


def error_response(
    status_code: int,
    code: str,
    message: str,
    *,
    details: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    """Build the API error envelope: ``{"error": {"code", "message", "details"}}``."""
    return JSONResponse(
        status_code=status_code,
        content={"error": {"code": code, "message": message, "details": details or {}}},
        headers=headers,
    )


def _validation_details(exc: RequestValidationError) -> list[dict[str, Any]]:
    """Convert pydantic validation errors into JSON-safe ``details.errors`` entries."""
    errors: list[dict[str, Any]] = []
    for error in exc.errors():
        loc = [part if isinstance(part, (str, int)) else str(part) for part in error.get("loc", ())]
        errors.append(
            {
                "loc": loc,
                "msg": str(error.get("msg", "Invalid value.")),
                "type": str(error.get("type", "value_error")),
            }
        )
    return errors


def register_error_handlers(app: FastAPI) -> None:
    """Install envelope handlers for domain, HTTP, validation and busy errors."""

    @app.exception_handler(AppError)
    async def _handle_app_error(_request: Request, exc: AppError) -> JSONResponse:
        return error_response(
            exc.status_code,
            exc.code,
            exc.message,
            details=exc.details,
            headers=exc.headers,
        )

    @app.exception_handler(BusyError)
    async def _handle_busy(_request: Request, exc: BusyError) -> JSONResponse:
        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": exc.code,
                    "message": str(exc),
                    "details": {"retryable": exc.retryable},
                    "retryable": exc.retryable,
                }
            },
            headers={"Retry-After": str(exc.retry_after)},
        )

    @app.exception_handler(RequestValidationError)
    async def _handle_validation(_request: Request, exc: RequestValidationError) -> JSONResponse:
        return error_response(
            422,
            "validation_error",
            "Request validation failed.",
            details={"errors": _validation_details(exc)},
        )

    @app.exception_handler(StarletteHTTPException)
    async def _handle_http(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = _STATUS_CODES.get(exc.status_code, "http_error")
        if exc.status_code in {404, 405} or not isinstance(exc.detail, str) or not exc.detail:
            message = _CANONICAL_MESSAGES.get(exc.status_code, "Request failed.")
        else:
            message = exc.detail
        return error_response(
            exc.status_code,
            code,
            message,
            headers=dict(exc.headers) if exc.headers else None,
        )
