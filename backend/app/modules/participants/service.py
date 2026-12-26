"""Participant join/rejoin, cookie identity and state recovery (PLAN.md §8).

A participant identity is an opaque 256-bit token stored only in the HttpOnly
``iep_participant`` cookie; ``participants.token_hash`` holds its SHA-256 digest.
Join-code resolution prefers a non-ended session and otherwise picks the most
recently ended session with that code. Ended sessions reject ``/join`` with 409
``session_ended`` even when a valid cookie is present.
"""

from __future__ import annotations

import unicodedata
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import case, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.errors import AppError
from app.core.security import generate_opaque_token, hash_token
from app.core.time import to_iso, utc_now, utc_now_iso
from app.db import read_tx, write_tx
from app.modules.sessions.projections import with_participant_submission
from app.modules.sessions.snapshots import build_payloads, build_public_for_participant
from app.schema import participants, sessions

if TYPE_CHECKING:
    from app.modules.emoji_battle.coordinator import BattleCoordinator

PARTICIPANT_COOKIE = "iep_participant"
PARTICIPANT_TTL = timedelta(hours=12)
PARTICIPANT_TTL_SECONDS = int(PARTICIPANT_TTL.total_seconds())
DISPLAY_NAME_MAX_LENGTH = 30
_MAX_JOIN_LOOKUP_ATTEMPTS = 3


@dataclass(frozen=True)
class JoinResult:
    """Result of ``POST /join``; snapshots are built inside the join transaction."""

    participant: dict[str, Any]
    state: dict[str, Any]
    host_state: dict[str, Any]
    public_state: dict[str, Any]
    own_submissions: dict[str, dict[str, Any]]
    session_id: str
    cookie_token: str | None


def _participant_public(row: Any) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "display_name": str(row["display_name"]),
        "joined_at": str(row["joined_at"]),
    }


def _name_error(message: str) -> AppError:
    return AppError(
        422,
        "validation_error",
        "Display name is invalid.",
        details={
            "errors": [
                {
                    "loc": ["body", "display_name"],
                    "msg": message,
                    "type": "value_error",
                }
            ]
        },
    )


def sanitize_display_name(raw: str) -> str:
    """Strip control chars, trim whitespace and enforce 1-30 characters."""
    stripped_controls = "".join(ch for ch in raw if unicodedata.category(ch) != "Cc")
    name = stripped_controls.strip()
    if not name:
        raise _name_error("Display name must not be empty.")
    if len(name) > DISPLAY_NAME_MAX_LENGTH:
        raise _name_error("Display name must be at most 30 characters.")
    return name


async def resolve_cookie_participant(conn: AsyncConnection, token: str | None) -> Any | None:
    """Resolve a raw participant cookie token to its unexpired row, or None."""
    if not token or len(token) > 256:
        return None
    cutoff = to_iso(utc_now() - PARTICIPANT_TTL)
    result = await conn.execute(
        select(participants).where(
            participants.c.token_hash == hash_token(token),
            participants.c.joined_at > cutoff,
        )
    )
    return result.mappings().one_or_none()


async def _resolve_code_session(conn: AsyncConnection, code: str) -> Any | None:
    """Resolve a join code: non-ended first, else most recently ended."""
    priority = case((sessions.c.status != "ended", 0), else_=1)
    result = await conn.execute(
        select(sessions)
        .where(sessions.c.join_code == code)
        .order_by(
            priority.asc(),
            sessions.c.ended_at.desc(),
            sessions.c.created_at.desc(),
            sessions.c.id.desc(),
        )
        .limit(1)
    )
    return result.mappings().one_or_none()


async def join(
    engine: AsyncEngine,
    *,
    code: str,
    display_name: str,
    cookie_token: str | None,
    public_app_url: str,
    coordinator: BattleCoordinator | None = None,
) -> JoinResult:
    """Join/rejoin a session by code and return participant + public state."""
    normalized_code = code.strip().upper()

    async def lookup(conn: AsyncConnection) -> str | None:
        row = await _resolve_code_session(conn, normalized_code)
        return None if row is None else str(row["id"])

    for _ in range(_MAX_JOIN_LOOKUP_ATTEMPTS):
        resolved_id = await read_tx(engine, lookup)
        if resolved_id is None:
            raise AppError(404, "not_found", "No session found for that join code.")

        async def work(conn: AsyncConnection, expected_id: str = resolved_id) -> JoinResult | None:
            row = await _resolve_code_session(conn, normalized_code)
            if row is None or str(row["id"]) != expected_id:
                # The code resolution changed between lookup and lock acquisition.
                return None
            session_id = str(row["id"])
            if str(row["status"]) == "ended":
                # Ended check takes precedence over any participant cookie.
                raise AppError(409, "session_ended", "This session has ended.")

            existing_cookie = await resolve_cookie_participant(conn, cookie_token)
            now = utc_now_iso()
            new_token: str | None = None
            if existing_cookie is not None and str(existing_cookie["session_id"]) == session_id:
                # Rejoin: same participant, submitted display_name ignored.
                participant_row = existing_cookie
                await conn.execute(
                    update(participants)
                    .where(participants.c.id == str(existing_cookie["id"]))
                    .values(last_seen_at=now)
                )
            else:
                name = sanitize_display_name(display_name)
                normalized_name = name.casefold()
                duplicate = await conn.execute(
                    select(participants.c.id)
                    .where(
                        participants.c.session_id == session_id,
                        participants.c.display_name_normalized == normalized_name,
                    )
                    .limit(1)
                )
                if duplicate.first() is not None:
                    raise AppError(
                        409,
                        "name_taken",
                        "That display name is already taken in this session.",
                    )
                participant_id = str(uuid.uuid4())
                new_token = generate_opaque_token()
                await conn.execute(
                    insert(participants).values(
                        id=participant_id,
                        session_id=session_id,
                        display_name=name,
                        display_name_normalized=normalized_name,
                        token_hash=hash_token(new_token),
                        joined_at=now,
                        last_seen_at=now,
                    )
                )
                participant_row = {
                    "id": participant_id,
                    "session_id": session_id,
                    "display_name": name,
                    "joined_at": now,
                }

            # Every join/rejoin bumps the session revision in the same transaction.
            await conn.execute(
                update(sessions)
                .where(sessions.c.id == session_id)
                .values(revision=int(row["revision"]) + 1)
            )
            updated = (
                (await conn.execute(select(sessions).where(sessions.c.id == session_id)))
                .mappings()
                .one()
            )
            host_state, public_state, own_submissions = await build_payloads(
                conn,
                updated,
                public_app_url=public_app_url,
                battle_overlay=(
                    None if coordinator is None else coordinator.overlay_for_session(session_id)
                ),
            )
            participant_id = str(participant_row["id"])
            participant_view = with_participant_submission(
                public_state,
                host_state,
                own_submissions.get(participant_id),
                participant_id=participant_id,
            )
            return JoinResult(
                participant=_participant_public(participant_row),
                state=participant_view,
                host_state=host_state,
                public_state=public_state,
                own_submissions=own_submissions,
                session_id=session_id,
                cookie_token=new_token,
            )

        try:
            outcome = await write_tx(engine, work, session_id=resolved_id)
        except IntegrityError as exc:
            # Backstop for the per-session display-name unique constraint.
            raise AppError(
                409,
                "name_taken",
                "That display name is already taken in this session.",
            ) from exc
        if outcome is not None:
            if coordinator is not None:
                token = outcome.cookie_token or cookie_token
                if token is not None:
                    coordinator.remember_participant(
                        token,
                        str(outcome.participant["id"]),
                        outcome.session_id,
                        str(outcome.participant["joined_at"]),
                    )
            return outcome

    raise AppError(409, "conflict", "The join code changed; please try again.")


async def get_me(
    engine: AsyncEngine,
    cookie_token: str | None,
    *,
    public_app_url: str,
    coordinator: BattleCoordinator | None = None,
) -> dict[str, Any]:
    """Resolve the participant cookie to participant + public state (even if ended)."""

    async def work(conn: AsyncConnection) -> dict[str, Any]:
        participant_row = await resolve_cookie_participant(conn, cookie_token)
        if participant_row is None:
            raise AppError(401, "unauthenticated", "Join a session first.")
        session_id = str(participant_row["session_id"])
        session_row = (
            (await conn.execute(select(sessions).where(sessions.c.id == session_id)))
            .mappings()
            .one_or_none()
        )
        if session_row is None:
            raise AppError(401, "unauthenticated", "Join a session first.")
        public_state = await build_public_for_participant(
            conn,
            session_row,
            str(participant_row["id"]),
            public_app_url=public_app_url,
            battle_overlay=(
                None if coordinator is None else coordinator.overlay_for_session(session_id)
            ),
        )
        return {
            "participant": _participant_public(participant_row),
            "state": public_state,
        }

    return await read_tx(engine, work)


async def resolve_socket_participant(
    engine: AsyncEngine,
    cookie_token: str | None,
    session_id: str,
) -> dict[str, Any] | None:
    """Return the participant row (public fields + session_id) for a WS handshake."""

    async def work(conn: AsyncConnection) -> dict[str, Any] | None:
        row = await resolve_cookie_participant(conn, cookie_token)
        if row is None or str(row["session_id"]) != session_id:
            return None
        return _participant_public(row)

    return await read_tx(engine, work)
