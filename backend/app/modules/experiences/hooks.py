"""Milestone hooks for behaviour shared with the sessions module.

M2 owns ``experience_blocks``, so :func:`copy_draft_blocks` copies draft blocks
into a duplicate with fresh block IDs. M3 owns ``sessions``, so
:func:`assert_no_active_sessions` blocks soft deletion while any referencing
session is ``lobby``, ``live`` or ``paused``.

Both hooks run inside the caller's ``write_tx`` transaction and receive its
connection, so later implementations need no route changes.
"""

from __future__ import annotations

import uuid

from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.errors import AppError
from app.core.time import utc_now_iso
from app.schema import experience_blocks, sessions

ACTIVE_SESSION_STATUSES = ("lobby", "live", "paused")


async def copy_draft_blocks(
    conn: AsyncConnection,
    source_experience_id: str,
    target_experience_id: str,
) -> None:
    """Copy ``source`` draft blocks into ``target`` with new IDs, preserving order."""
    result = await conn.execute(
        select(experience_blocks)
        .where(experience_blocks.c.experience_id == source_experience_id)
        .order_by(experience_blocks.c.position.asc())
    )
    rows = result.mappings().all()
    now = utc_now_iso()
    for position, row in enumerate(rows):
        await conn.execute(
            insert(experience_blocks).values(
                id=str(uuid.uuid4()),
                experience_id=target_experience_id,
                position=position,
                type=str(row["type"]),
                config=row["config"],
                created_at=now,
                updated_at=now,
            )
        )


async def assert_no_active_sessions(conn: AsyncConnection, experience_id: str) -> None:
    """Reject deletion while a referencing session is lobby/live/paused (409)."""
    result = await conn.execute(
        select(sessions.c.id)
        .where(
            sessions.c.experience_id == experience_id,
            sessions.c.status.in_(ACTIVE_SESSION_STATUSES),
        )
        .limit(1)
    )
    if result.first() is not None:
        raise AppError(
            409,
            "active_session_exists",
            "End active sessions before deleting this experience.",
        )
