"""DB-backed snapshot loading and projection assembly shared by all modules.

Every function takes an open connection so callers can build host/public
snapshots inside the same transaction that performed a mutation (PLAN.md §7).
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.time import utc_now
from app.modules.sessions.projections import build_host_state, build_public_state
from app.schema import (
    emoji_battle_participants,
    emoji_battle_rounds,
    participants,
    responses,
    session_blocks,
)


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


async def load_participant_count(conn: AsyncConnection, session_id: str) -> int:
    result = await conn.execute(
        select(func.count())
        .select_from(participants)
        .where(participants.c.session_id == session_id)
    )
    return int(result.scalar_one())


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


async def load_current_battle(
    conn: AsyncConnection,
    session_row: Any,
    block_rows: list[Any],
) -> tuple[str | None, dict[str, Any] | None, list[Any]]:
    """Load the current emoji_battle's round and participant rows, if any."""
    raw_current = session_row["current_block_id"]
    if raw_current is None:
        return None, None, []
    current_block_id = str(raw_current)
    current_block = next(
        (row for row in block_rows if str(row["block_id"]) == current_block_id),
        None,
    )
    if current_block is None or str(current_block["type"]) != "emoji_battle":
        return None, None, []

    session_id = str(session_row["id"])
    round_row = (
        (
            await conn.execute(
                select(emoji_battle_rounds).where(
                    emoji_battle_rounds.c.session_id == session_id,
                    emoji_battle_rounds.c.block_id == current_block_id,
                )
            )
        )
        .mappings()
        .one_or_none()
    )
    participant_result = await conn.execute(
        select(
            emoji_battle_participants.c.participant_id,
            emoji_battle_participants.c.side,
            emoji_battle_participants.c.total,
            participants.c.display_name,
        )
        .join(
            participants,
            participants.c.id == emoji_battle_participants.c.participant_id,
        )
        .where(
            emoji_battle_participants.c.session_id == session_id,
            emoji_battle_participants.c.block_id == current_block_id,
        )
        .order_by(participants.c.joined_at.asc(), participants.c.id.asc())
    )
    battle_participants = [dict(row) for row in participant_result.mappings().all()]
    return (
        current_block_id,
        None if round_row is None else dict(round_row),
        battle_participants,
    )


def _battle_overlay_for_block(
    battle_overlay: Mapping[str, Mapping[str, int]] | None,
    block_id: str | None,
) -> dict[str, int] | None:
    if battle_overlay is None or block_id is None:
        return None
    raw = battle_overlay.get(block_id)
    if not isinstance(raw, Mapping):
        return None
    return {str(participant_id): int(total) for participant_id, total in raw.items()}


async def build_payloads(
    conn: AsyncConnection,
    session_row: Any,
    *,
    public_app_url: str,
    battle_overlay: Mapping[str, Mapping[str, int]] | None = None,
    now: datetime | None = None,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, dict[str, Any]]]:
    """Build ``(host_state, shared_public_state, own_submissions)`` in one snapshot.

    ``shared_public_state`` intentionally carries ``own_submission: None`` and no
    unrevealed distribution; the realtime hub overlays each identified
    participant's entry from ``own_submissions`` (plus live results for voters)
    and, for battles, their own side/total from the host-only rows per
    connection so one participant's fields never leak to another participant or
    Present.

    ``battle_overlay`` maps ``block_id -> {participant_id: accepted_total}`` from
    the coordinator's in-memory totals. It is overlaid (as a floor with the
    persisted row) onto the current battle's totals/projections.
    """
    session_id = str(session_row["id"])
    moment = now or utc_now()
    block_rows = await load_blocks(conn, session_id)
    participant_rows = await load_participants(conn, session_id)
    tallies = await load_tallies(conn, session_id)
    own_submissions = await load_own_submissions(conn, session_row)
    current_block_id, battle_round, battle_participants = await load_current_battle(
        conn, session_row, block_rows
    )
    current_overlay = _battle_overlay_for_block(battle_overlay, current_block_id)
    host_state = build_host_state(
        session_row,
        block_rows,
        participant_rows,
        public_app_url=public_app_url,
        tallies=tallies,
        battle_round=battle_round,
        battle_participants=battle_participants,
        battle_overlay=current_overlay,
        now=moment,
    )
    public_state = build_public_state(
        session_row,
        block_rows,
        public_app_url=public_app_url,
        tallies=tallies,
        participant_count=len(participant_rows),
        battle_round=battle_round,
        battle_participants=battle_participants,
        battle_overlay=current_overlay,
        now=moment,
    )
    return host_state, public_state, own_submissions


async def build_public_for_participant(
    conn: AsyncConnection,
    session_row: Any,
    participant_id: str | None,
    *,
    public_app_url: str,
    battle_overlay: Mapping[str, Mapping[str, int]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Build the public projection for one participant (own fields + live results)."""
    session_id = str(session_row["id"])
    moment = now or utc_now()
    block_rows = await load_blocks(conn, session_id)
    participant_count = await load_participant_count(conn, session_id)
    tallies = await load_tallies(conn, session_id)
    own_submission = await load_own_submission(conn, session_row, participant_id)
    current_block_id, battle_round, battle_participants = await load_current_battle(
        conn, session_row, block_rows
    )
    current_overlay = _battle_overlay_for_block(battle_overlay, current_block_id)
    return build_public_state(
        session_row,
        block_rows,
        public_app_url=public_app_url,
        tallies=tallies,
        own_submission=own_submission,
        participant_count=participant_count,
        battle_round=battle_round,
        battle_participants=battle_participants,
        battle_overlay=current_overlay,
        viewer_participant_id=participant_id,
        now=moment,
    )
