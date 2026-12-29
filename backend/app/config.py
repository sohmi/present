"""Application settings loaded from environment variables and the root `.env`."""

from __future__ import annotations

import ipaddress
from pathlib import Path
from typing import Annotated

from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[1]
PROJECT_ROOT = BACKEND_DIR.parent
DEFAULT_DATABASE_URL = "sqlite+aiosqlite:///./data/app.db"
DEFAULT_PUBLIC_APP_URL = "http://localhost:5173"
DEFAULT_ALLOWED_ORIGIN = "http://localhost:5173"


class Settings(BaseSettings):
    """Runtime configuration.

    Field names map case-insensitively to the environment variables documented
    in `.env.example` (for example ``database_url`` <- ``DATABASE_URL``).
    """

    model_config = SettingsConfigDict(
        env_file=PROJECT_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    database_url: str = DEFAULT_DATABASE_URL
    public_app_url: str = DEFAULT_PUBLIC_APP_URL
    allowed_origins: Annotated[list[str], NoDecode] = [DEFAULT_ALLOWED_ORIGIN]
    trusted_proxies: Annotated[list[str], NoDecode] = []
    cookie_secure: bool = False

    @field_validator("public_app_url")
    @classmethod
    def _normalize_public_app_url(cls, value: str) -> str:
        normalized = value.strip().rstrip("/")
        if not normalized:
            raise ValueError("PUBLIC_APP_URL must not be empty")
        return normalized

    @field_validator("allowed_origins", mode="before")
    @classmethod
    def _split_allowed_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [part.strip().rstrip("/") for part in value.split(",") if part.strip()]
        if isinstance(value, (list, tuple)):
            return [str(part).strip().rstrip("/") for part in value if str(part).strip()]
        return value

    @field_validator("allowed_origins")
    @classmethod
    def _validate_allowed_origins(cls, value: list[str]) -> list[str]:
        if not value:
            raise ValueError("ALLOWED_ORIGINS must contain at least one origin")
        for origin in value:
            if origin == "*" or "*" in origin:
                raise ValueError(
                    "ALLOWED_ORIGINS must be an explicit list; wildcards are not allowed"
                )
            if not (origin.startswith("http://") or origin.startswith("https://")):
                raise ValueError(
                    f"ALLOWED_ORIGINS entry must start with http:// or https://: {origin!r}"
                )
        return value

    @field_validator("trusted_proxies", mode="before")
    @classmethod
    def _split_trusted_proxies(cls, value: object) -> object:
        if isinstance(value, str):
            return [part.strip() for part in value.split(",") if part.strip()]
        if isinstance(value, (list, tuple)):
            return [str(part).strip() for part in value if str(part).strip()]
        return value

    @field_validator("trusted_proxies")
    @classmethod
    def _validate_trusted_proxies(cls, value: list[str]) -> list[str]:
        for entry in value:
            try:
                ipaddress.ip_network(entry, strict=False)
            except ValueError as exc:
                raise ValueError(
                    f"TRUSTED_PROXIES entry must be an IP address or CIDR: {entry!r}"
                ) from exc
        return value


def get_settings() -> Settings:
    """Return settings read fresh from the environment (and root `.env`)."""
    return Settings()
