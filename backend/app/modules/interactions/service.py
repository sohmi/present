"""M4 response submission: validation, idempotency and persistence (PLAN.md §8).

The exact order inside the serialized write transaction is:

1. Validate request shape (done by the route schema); hash ``{block_id, answer}``.
2. Look up ``(participant_id, idempotency_key)``: same hash -> replay 200;
   different hash -> 409 ``idempotency_key_reused``.
3. Look up ``(participant_id, block_id)``: existing -> 409 ``already_submitted``
   with ``existing_answer``.
4. Validate session/block state, then the answer itself.
5. Insert the response, bump ``sessions.revision``, rebuild snapshots from the
   same transaction, commit, broadcast (route) and return 201.

A unique-constraint ``IntegrityError`` from the insert is a backstop: the
transaction rolls back and steps 2-3 run again against the committed rows.
"""

from __future__ import annotations

import hashlib
import json
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from sqlalchemy import insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.errors import AppError
from app.core.time import utc_now_iso
from app.db import read_tx, write_tx
from app.modules.participants.service import resolve_cookie_participant
from app.modules.sessions.snapshots import build_payloads, response_public
from app.schema import responses, session_blocks, sessions

_UNAUTHENTICATED_MESSAGE = "Join a session first."


@dataclass(frozen=True)
class ResponseMutation:
    """Outcome of one submission attempt; route broadcasts only if requested."""

    session_id: str
    status_code: int
    body: dict[str, Any]
    broadcast: bool
    host_state: dict[str, Any] | None = None
    public_state: dict[str, Any] | None = None
    own_submissions: Mapping[str, Any] | None = None


def request_hash(block_id: str, answer: Any) -> str:
    """SHA-256 of canonical JSON ``{block_id, answer}``."""
    canonical = json.dumps(
        {"block_id": block_id, "answer": answer},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def _lookup_by_key(
    conn: AsyncConnection, participant_id: str, idempotency_key: str
) -> Any | None:
    result = await conn.execute(
        select(responses).where(
            responses.c.participant_id == participant_id,
            responses.c.idempotency_key == idempotency_key,
        )
    )
    return result.mappings().one_or_none()


async def _lookup_by_block(conn: AsyncConnection, participant_id: str, block_id: str) -> Any | None:
    result = await conn.execute(
        select(responses).where(
            responses.c.participant_id == participant_id,
            responses.c.block_id == block_id,
        )
    )
    return result.mappings().one_or_none()


def _replay_body(row: Any) -> dict[str, Any]:
    return {**response_public(row), "replayed": True}


async def _resolve_existing(
    conn: AsyncConnection,
    participant_id: str,
    block_id: str,
    idempotency_key: str,
    digest: str,
) -> dict[str, Any] | None:
    """Run steps 2-3; return a replay body, raise a conflict, or return None."""
    by_key = await _lookup_by_key(conn, participant_id, idempotency_key)
    if by_key is not None:
        if str(by_key["request_hash"]) == digest:
            return _replay_body(by_key)
        raise AppError(
            409,
            "idempotency_key_reused",
            "This idempotency key was already used for a different response.",
        )

    by_block = await _lookup_by_block(conn, participant_id, block_id)
    if by_block is not None:
        raise AppError(
            409,
            "already_submitted",
            "You have already submitted a response to this poll.",
            details={"existing_answer": by_block["answer"]},
        )
    return None


async def _resolve_participant_session(
    engine: AsyncEngine, cookie_token: str | None
) -> tuple[str, str] | None:
    async def work(conn: AsyncConnection) -> tuple[str, str] | None:
        row = await resolve_cookie_participant(conn, cookie_token)
        if row is None:
            return None
        return str(row["id"]), str(row["session_id"])

    return await read_tx(engine, work)


async def submit_response(
    engine: AsyncEngine,
    *,
    cookie_token: str | None,
    block_id: str,
    answer: Any,
    idempotency_key: str,
    public_app_url: str,
) -> ResponseMutation:
    """Accept one poll response or resolve an idempotent/duplicate attempt."""
    resolved = await _resolve_participant_session(engine, cookie_token)
    if resolved is None:
        raise AppError(401, "unauthenticated", _UNAUTHENTICATED_MESSAGE)
    participant_id, session_id = resolved
    digest = request_hash(block_id, answer)

    async def work(conn: AsyncConnection) -> ResponseMutation:
        participant = await resolve_cookie_participant(conn, cookie_token)
        if (
            participant is None
            or str(participant["id"]) != participant_id
            or str(participant["session_id"]) != session_id
        ):
            raise AppError(401, "unauthenticated", _UNAUTHENTICATED_MESSAGE)

        replay_body = await _resolve_existing(
            conn, participant_id, block_id, idempotency_key, digest
        )
        if replay_body is not None:
            return ResponseMutation(
                session_id=session_id,
                status_code=200,
                body=replay_body,
                broadcast=False,
            )

        session_row = (
            (await conn.execute(select(sessions).where(sessions.c.id == session_id)))
            .mappings()
            .one_or_none()
        )
        if session_row is None:
            raise AppError(401, "unauthenticated", _UNAUTHENTICATED_MESSAGE)
        session_status = str(session_row["status"])
        if session_status != "live":
            if session_status == "paused":
                raise AppError(409, "session_paused", "This session is paused.")
            if session_status == "ended":
                raise AppError(409, "session_ended", "This session has ended.")
            raise AppError(409, "session_not_live", "This session is not live.")

        current_block_id = (
            None
            if session_row["current_block_id"] is None
            else str(session_row["current_block_id"])
        )
        target = None
        if current_block_id == block_id:
            target = (
                (
                    await conn.execute(
                        select(session_blocks).where(
                            session_blocks.c.session_id == session_id,
                            session_blocks.c.block_id == block_id,
                        )
                    )
                )
                .mappings()
                .one_or_none()
            )
        if target is None or str(target["type"]) != "poll":
            raise AppError(409, "block_not_active", "This poll is not the current block.")

        block_state = str(target["state"])
        if block_state == "pending":
            raise AppError(409, "block_not_open", "This poll has not opened yet.")
        if block_state == "closed":
            raise AppError(409, "block_closed", "This poll is no longer accepting responses.")
        if block_state == "revealed":
            raise AppError(409, "already_revealed", "This poll has already been revealed.")

        raw_config = target["config"]
        config: Mapping[str, Any] = raw_config if isinstance(raw_config, Mapping) else {}
        raw_options = config.get("options")
        options = [str(option) for option in raw_options] if isinstance(raw_options, list) else []
        if not isinstance(answer, str) or answer not in options:
            raise AppError(422, "invalid_answer", "Choose one of the poll options.")

        response_id = str(uuid.uuid4())
        now = utc_now_iso()
        await conn.execute(
            insert(responses).values(
                id=response_id,
                session_id=session_id,
                block_id=block_id,
                participant_id=participant_id,
                answer=answer,
                idempotency_key=idempotency_key,
                request_hash=digest,
                created_at=now,
            )
        )
        await conn.execute(
            update(sessions)
            .where(sessions.c.id == session_id)
            .values(revision=int(session_row["revision"]) + 1)
        )
        updated = (
            (await conn.execute(select(sessions).where(sessions.c.id == session_id)))
            .mappings()
            .one()
        )
        stored = (
            (await conn.execute(select(responses).where(responses.c.id == response_id)))
            .mappings()
            .one()
        )
        host_state, public_state, own_submissions = await build_payloads(
            conn, updated, public_app_url=public_app_url
        )
        return ResponseMutation(
            session_id=session_id,
            status_code=201,
            body={**response_public(stored), "replayed": False},
            broadcast=True,
            host_state=host_state,
            public_state=public_state,
            own_submissions=own_submissions,
        )

    try:
        return await write_tx(engine, work, session_id=session_id)
    except IntegrityError as exc:
        # Backstop for the two unique constraints: rollback already happened,
        # so re-run steps 2-3 against committed rows to return the right result.
        message = str(exc.orig if exc.orig is not None else exc)
        if "UNIQUE constraint failed" not in message:
            raise

        async def backstop(conn: AsyncConnection) -> dict[str, Any] | None:
            return await _resolve_existing(conn, participant_id, block_id, idempotency_key, digest)

        replay_body = await read_tx(engine, backstop)
        if replay_body is None:
            raise
        return ResponseMutation(
            session_id=session_id,
            status_code=200,
            body=replay_body,
            broadcast=False,
        )
