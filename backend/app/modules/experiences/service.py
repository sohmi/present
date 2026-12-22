"""Owner-scoped experience CRUD with optimistic draft concurrency.

Every function resolves the host session and performs all reads/writes inside a
single ``read_tx`` or ``write_tx`` transaction. Cross-tenant and soft-deleted
experiences are indistinguishable from missing ones (404 ``not_found``).
"""

from __future__ import annotations

import re
import uuid
from typing import Any, cast

from sqlalchemy import insert, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.errors import AppError
from app.core.time import utc_now_iso
from app.db import read_tx, write_tx
from app.modules.auth.service import require_user
from app.modules.experiences import hooks
from app.schema import experiences

MAX_TITLE_LENGTH = 120
COPY_PREFIX = "Copy of "
_IF_MATCH_RE = re.compile(r'^\s*"?(\d+)"?\s*$')
_ACTIVE = experiences.c.deleted_at.is_(None)


def parse_if_match(raw: str | None) -> int:
    """Parse ``If-Match: <draft_version>`` (plain or quoted integer) or raise 400."""
    if raw is None:
        raise AppError(
            400,
            "invalid_if_match",
            "If-Match header with the current draft version is required.",
        )
    match = _IF_MATCH_RE.match(raw)
    if match is None:
        raise AppError(
            400,
            "invalid_if_match",
            "If-Match header must be the current numeric draft version.",
        )
    return int(match.group(1))


def _summary(row: Any) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "title": str(row["title"]),
        "description": str(row["description"]),
        "draft_version": int(row["draft_version"]),
        "published_revision": int(row["published_revision"]),
        "published_at": None if row["published_at"] is None else str(row["published_at"]),
        "created_at": str(row["created_at"]),
        "updated_at": str(row["updated_at"]),
    }


def _draft(row: Any) -> dict[str, Any]:
    draft = _summary(row)
    # M2 adds experience_blocks; until then every draft has no blocks.
    draft["blocks"] = []
    return draft


async def _load_active_owned(conn: AsyncConnection, experience_id: str, owner_id: str) -> Any:
    result = await conn.execute(
        select(experiences).where(
            experiences.c.id == experience_id,
            experiences.c.owner_id == owner_id,
            _ACTIVE,
        )
    )
    row = result.mappings().one_or_none()
    if row is None:
        raise AppError(404, "not_found", "Experience not found.")
    return row


def _stale_draft(row: Any) -> AppError:
    return AppError(
        409,
        "stale_draft",
        "This experience was changed by another request.",
        details={"current": _draft(row)},
    )


async def list_experiences(engine: AsyncEngine, token: str | None) -> list[dict[str, Any]]:
    async def work(conn: AsyncConnection) -> list[dict[str, Any]]:
        user = await require_user(conn, token)
        result = await conn.execute(
            select(experiences)
            .where(experiences.c.owner_id == user.id, _ACTIVE)
            .order_by(
                experiences.c.updated_at.desc(),
                experiences.c.created_at.desc(),
                experiences.c.id.desc(),
            )
        )
        return [_summary(row) for row in result.mappings().all()]

    return await read_tx(engine, work)


async def create_experience(
    engine: AsyncEngine,
    token: str | None,
    *,
    title: str,
    description: str,
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        now = utc_now_iso()
        new_id = str(uuid.uuid4())
        await conn.execute(
            insert(experiences).values(
                id=new_id,
                owner_id=user.id,
                title=title,
                description=description,
                draft_version=1,
                published_snapshot=None,
                published_revision=0,
                published_at=None,
                deleted_at=None,
                created_at=now,
                updated_at=now,
            )
        )
        row = await _load_active_owned(conn, new_id, user.id)
        return _draft(row)

    return await write_tx(engine, work)


async def get_experience(
    engine: AsyncEngine, token: str | None, experience_id: str
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        row = await _load_active_owned(conn, experience_id, user.id)
        return _draft(row)

    return await read_tx(engine, work)


async def update_experience(
    engine: AsyncEngine,
    token: str | None,
    experience_id: str,
    *,
    if_match: str | None,
    changes: dict[str, Any],
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        expected_version = parse_if_match(if_match)
        row = await _load_active_owned(conn, experience_id, user.id)
        current_version = int(row["draft_version"])
        if current_version != expected_version:
            raise _stale_draft(row)

        values: dict[str, Any] = {
            "draft_version": current_version + 1,
            "updated_at": utc_now_iso(),
        }
        if "title" in changes:
            values["title"] = str(changes["title"])
        if "description" in changes:
            values["description"] = str(changes["description"])

        result = cast(
            CursorResult[Any],
            await conn.execute(
                update(experiences)
                .where(
                    experiences.c.id == experience_id,
                    experiences.c.owner_id == user.id,
                    experiences.c.draft_version == expected_version,
                    _ACTIVE,
                )
                .values(**values)
            ),
        )
        if result.rowcount != 1:
            # Defensive: BEGIN IMMEDIATE prevents a concurrent writer between the
            # read and the update, but keep the same 404/stale contract if the
            # conditional update ever matches nothing.
            current = await _load_active_owned(conn, experience_id, user.id)
            raise _stale_draft(current)

        updated = await _load_active_owned(conn, experience_id, user.id)
        return _draft(updated)

    return await write_tx(engine, work)


async def delete_experience(engine: AsyncEngine, token: str | None, experience_id: str) -> None:
    async def work(conn: AsyncConnection) -> None:
        user = await require_user(conn, token)
        await _load_active_owned(conn, experience_id, user.id)
        await hooks.assert_no_active_sessions(conn, experience_id)
        now = utc_now_iso()
        await conn.execute(
            update(experiences)
            .where(
                experiences.c.id == experience_id,
                experiences.c.owner_id == user.id,
                _ACTIVE,
            )
            .values(deleted_at=now, updated_at=now)
        )

    await write_tx(engine, work)


async def duplicate_experience(
    engine: AsyncEngine, token: str | None, source_id: str
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        source = await _load_active_owned(conn, source_id, user.id)
        now = utc_now_iso()
        copy_id = str(uuid.uuid4())
        await conn.execute(
            insert(experiences).values(
                id=copy_id,
                owner_id=user.id,
                title=(COPY_PREFIX + str(source["title"]))[:MAX_TITLE_LENGTH],
                description=str(source["description"]),
                draft_version=1,
                published_snapshot=None,
                published_revision=0,
                published_at=None,
                deleted_at=None,
                created_at=now,
                updated_at=now,
            )
        )
        await hooks.copy_draft_blocks(conn, source_id, copy_id)
        row = await _load_active_owned(conn, copy_id, user.id)
        return _draft(row)

    return await write_tx(engine, work)
