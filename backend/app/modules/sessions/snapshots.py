"""DB-backed snapshot loading and projection assembly shared by all modules.

Every function takes an open connection so callers can build host/public
snapshots inside the same transaction that performed a mutation (PLAN.md §7).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncConnection

from app.modules.sessions.projections import build_host_state, build_public_state
from app.schema import participants, responses, session_blocks


async def load_blocks(conn: AsyncConnection, session_id: str) -> list[Any]:
    result = await conn.execute(
        select(session_blocks)
        .where(session_blocks.c.session_id == session_id)
        .order_by(session_blocks.c.position.asc(), session_blocks.c.block_id.asc())
    )
    return list(result.mappings().all())


async def load_participants(conn: AsyncConnection, session_id: str) -> list[Any]:
    result = await conn.execute(
        select(participants)
        .where(participants.c.session_id == session_id)
        .order_by(participants.c.joined_at.asc(), participants.c.id.asc())
    )
    return list(result.mappings().all())


async def load_tallies(conn: AsyncConnection, session_id: str) -> dict[str, dict[str, Any]]:
    """Per-block submission counts and option counts from stored responses."""
    result = await conn.execute(
        select(responses.c.block_id, responses.c.answer, func.count())
        .where(responses.c.session_id == session_id)
        .group_by(responses.c.block_id, responses.c.answer)
    )
    tallies: dict[str, dict[str, Any]] = {}
    for block_id, answer, count in result.all():
        entry = tallies.setdefault(
            str(block_id),
            {"submission_count": 0, "counts": {}},
        )
        amount = int(count)
        if isinstance(answer, str):
            counts: dict[str, int] = entry["counts"]
            counts[answer] = counts.get(answer, 0) + amount
        entry["submission_count"] += amount
    return tallies


def response_public(row: Any) -> dict[str, Any]:
    """Participant-safe shape of a stored response (never keys or hashes)."""
    return {
        "id": str(row["id"]),
        "block_id": str(row["block_id"]),
        "answer": row["answer"],
        "created_at": str(row["created_at"]),
    }


async def load_own_submissions(
    conn: AsyncConnection, session_row: Any
) -> dict[str, dict[str, Any]]:
    """Map participant_id -> public response for the current block only."""
    current_block_id = session_row["current_block_id"]
    if current_block_id is None:
        return {}
    result = await conn.execute(
        select(responses).where(
            responses.c.session_id == str(session_row["id"]),
            responses.c.block_id == str(current_block_id),
        )
    )
    return {str(row["participant_id"]): response_public(row) for row in result.mappings().all()}


async def load_own_submission(
    conn: AsyncConnection, session_row: Any, participant_id: str | None
) -> dict[str, Any] | None:
    """Return one participant's public response for the current block, or None."""
    current_block_id = session_row["current_block_id"]
    if participant_id is None or current_block_id is None:
        return None
    result = await conn.execute(
        select(responses).where(
            responses.c.session_id == str(session_row["id"]),
            responses.c.block_id == str(current_block_id),
            responses.c.participant_id == participant_id,
        )
    )
    row = result.mappings().one_or_none()
    return None if row is None else response_public(row)


async def build_payloads(
    conn: AsyncConnection,
    session_row: Any,
    *,
    public_app_url: str,
    battle_overlay: Mapping[str, Mapping[str, int]] | None = None,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, dict[str, Any]]]:
    """Build ``(host_state, shared_public_state, own_submissions)`` in one snapshot.

    ``shared_public_state`` intentionally carries ``own_submission: None`` and no
    unrevealed distribution; the realtime hub overlays each identified
    participant's entry from ``own_submissions`` (plus live results for voters)
    per connection so one voter's answer or unrevealed tally never leaks to
    another participant's or Present's snapshot.

    ``battle_overlay`` is accepted for step 5 coordinator compatibility (the
    in-memory accepted totals per block/participant) but intentionally ignored
    until step 6 adds battle projections and snapshot overlays.
    """
    del battle_overlay
    session_id = str(session_row["id"])
    block_rows = await load_blocks(conn, session_id)
    participant_rows = await load_participants(conn, session_id)
    tallies = await load_tallies(conn, session_id)
    own_submissions = await load_own_submissions(conn, session_row)
    host_state = build_host_state(
        session_row,
        block_rows,
        participant_rows,
        public_app_url=public_app_url,
        tallies=tallies,
    )
    public_state = build_public_state(
        session_row,
        block_rows,
        public_app_url=public_app_url,
        tallies=tallies,
    )
    return host_state, public_state, own_submissions


async def build_public_for_participant(
    conn: AsyncConnection,
    session_row: Any,
    participant_id: str | None,
    *,
    public_app_url: str,
) -> dict[str, Any]:
    """Build the public projection for one participant (own vote + live results if voted)."""
    session_id = str(session_row["id"])
    block_rows = await load_blocks(conn, session_id)
    tallies = await load_tallies(conn, session_id)
    own_submission = await load_own_submission(conn, session_row, participant_id)
    return build_public_state(
        session_row,
        block_rows,
        public_app_url=public_app_url,
        tallies=tallies,
        own_submission=own_submission,
    )
