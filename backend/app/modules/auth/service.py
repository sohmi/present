"""Host auth service: Argon2id passwords and opaque DB-backed sessions.

Raw session tokens exist only in the ``iep_session`` cookie; the database stores
their SHA-256 hex digest in ``user_sessions.token_hash``. Password hashing and
verification run outside write transactions so the SQLite write lock is held
only for short database statements.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.errors import AppError
from app.core.security import (
    generate_opaque_token,
    hash_password,
    hash_token,
    password_needs_rehash,
    verify_password,
)
from app.core.time import to_iso, utc_now
from app.db import read_tx, write_tx
from app.schema import user_sessions, users

SESSION_COOKIE = "iep_session"
SESSION_TTL = timedelta(days=30)
SESSION_TTL_SECONDS = int(SESSION_TTL.total_seconds())


@dataclass(frozen=True)
class AuthenticatedUser:
    id: str
    email: str
    display_name: str
    created_at: str
    session_id: str

    def public_dict(self) -> dict[str, str]:
        return {
            "id": self.id,
            "email": self.email,
            "display_name": self.display_name,
            "created_at": self.created_at,
        }


def _public_user(row: Any) -> dict[str, str]:
    return {
        "id": str(row["id"]),
        "email": str(row["email"]),
        "display_name": str(row["display_name"]),
        "created_at": str(row["created_at"]),
    }


async def _find_user_by_email(conn: AsyncConnection, email: str) -> Any | None:
    result = await conn.execute(select(users).where(users.c.email == email))
    return result.mappings().one_or_none()


async def resolve_user(conn: AsyncConnection, token: str | None) -> AuthenticatedUser | None:
    """Resolve a raw session cookie token to its unexpired user, or None."""
    if not token or len(token) > 256:
        return None
    stmt = (
        select(
            user_sessions.c.id.label("session_id"),
            users.c.id,
            users.c.email,
            users.c.display_name,
            users.c.created_at,
        )
        .select_from(user_sessions.join(users, users.c.id == user_sessions.c.user_id))
        .where(
            user_sessions.c.token_hash == hash_token(token),
            user_sessions.c.expires_at > to_iso(utc_now()),
        )
    )
    row = (await conn.execute(stmt)).mappings().one_or_none()
    if row is None:
        return None
    return AuthenticatedUser(
        id=str(row["id"]),
        email=str(row["email"]),
        display_name=str(row["display_name"]),
        created_at=str(row["created_at"]),
        session_id=str(row["session_id"]),
    )


async def require_user(conn: AsyncConnection, token: str | None) -> AuthenticatedUser:
    """Resolve the cookie token or raise 401 ``unauthenticated``."""
    user = await resolve_user(conn, token)
    if user is None:
        raise AppError(401, "unauthenticated", "You need to log in.")
    return user


async def signup(
    engine: AsyncEngine,
    *,
    email: str,
    password: str,
    display_name: str,
) -> tuple[dict[str, str], str]:
    """Create a user and a 30-day session; return the public profile and raw token."""
    normalized_email = email.strip().lower()
    password_hash = hash_password(password)

    async def work(conn: AsyncConnection) -> tuple[dict[str, str], str]:
        existing = await conn.execute(select(users.c.id).where(users.c.email == normalized_email))
        if existing.first() is not None:
            raise AppError(409, "email_taken", "An account with this email already exists.")
        now = utc_now()
        created_at = to_iso(now)
        user_id = str(uuid.uuid4())
        token = generate_opaque_token()
        await conn.execute(
            insert(users).values(
                id=user_id,
                email=normalized_email,
                password_hash=password_hash,
                display_name=display_name,
                created_at=created_at,
            )
        )
        await conn.execute(
            insert(user_sessions).values(
                id=str(uuid.uuid4()),
                user_id=user_id,
                token_hash=hash_token(token),
                expires_at=to_iso(now + SESSION_TTL),
                created_at=created_at,
                last_seen_at=created_at,
            )
        )
        return (
            {
                "id": user_id,
                "email": normalized_email,
                "display_name": display_name,
                "created_at": created_at,
            },
            token,
        )

    try:
        return await write_tx(engine, work)
    except IntegrityError as exc:
        raise AppError(409, "email_taken", "An account with this email already exists.") from exc


async def login(engine: AsyncEngine, *, email: str, password: str) -> tuple[dict[str, str], str]:
    """Verify credentials and create a fresh session; return profile and raw token."""
    normalized_email = email.strip().lower()

    async def load(conn: AsyncConnection) -> Any | None:
        return await _find_user_by_email(conn, normalized_email)

    row = await read_tx(engine, load)
    if row is None or not verify_password(str(row["password_hash"]), password):
        raise AppError(401, "invalid_credentials", "Email or password is incorrect.")

    user_id = str(row["id"])
    new_password_hash = (
        hash_password(password) if password_needs_rehash(str(row["password_hash"])) else None
    )
    token = generate_opaque_token()

    async def create_session(conn: AsyncConnection) -> None:
        now = utc_now()
        now_iso = to_iso(now)
        if new_password_hash is not None:
            await conn.execute(
                update(users).where(users.c.id == user_id).values(password_hash=new_password_hash)
            )
        await conn.execute(
            insert(user_sessions).values(
                id=str(uuid.uuid4()),
                user_id=user_id,
                token_hash=hash_token(token),
                expires_at=to_iso(now + SESSION_TTL),
                created_at=now_iso,
                last_seen_at=now_iso,
            )
        )

    await write_tx(engine, create_session)
    return _public_user(row), token


async def logout(engine: AsyncEngine, token: str | None) -> None:
    """Delete the session row for ``token`` if it looks valid; no-op otherwise."""
    if not token or len(token) > 256:
        return
    token_hash = hash_token(token)

    async def work(conn: AsyncConnection) -> None:
        await conn.execute(delete(user_sessions).where(user_sessions.c.token_hash == token_hash))

    await write_tx(engine, work)


async def get_current_user(engine: AsyncEngine, token: str | None) -> AuthenticatedUser:
    """Return the authenticated host for ``token`` or raise 401."""

    async def work(conn: AsyncConnection) -> AuthenticatedUser:
        return await require_user(conn, token)

    return await read_tx(engine, work)
