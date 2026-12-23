"""Owner-scoped experience + block draft CRUD, publishing and optimistic concurrency.

Every function resolves the host session and performs all reads/writes inside a
single ``read_tx`` or ``write_tx`` transaction. Cross-tenant and soft-deleted
experiences (and blocks belonging to them) are indistinguishable from missing
ones (404 ``not_found``). Every draft mutation checks ``If-Match`` and performs
a conditional update on ``draft_version``; a mismatch raises 409
``stale_draft`` with the current full draft in ``details.current``.
"""

from __future__ import annotations

import re
import uuid
from typing import Any, NoReturn, cast

from sqlalchemy import delete, insert, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.errors import AppError
from app.core.time import utc_now_iso
from app.db import read_tx, write_tx
from app.modules.auth.service import require_user
from app.modules.experiences import hooks
from app.modules.experiences.blocks import (
    BlockConfigError,
    validate_block_config,
)
from app.schema import experience_blocks, experiences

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


def _block_out(row: Any) -> dict[str, Any]:
    raw_config = row["config"]
    config: dict[str, Any] = raw_config if isinstance(raw_config, dict) else {}
    return {
        "id": str(row["id"]),
        "type": str(row["type"]),
        "position": int(row["position"]),
        "config": config,
    }


async def _load_blocks(conn: AsyncConnection, experience_id: str) -> list[Any]:
    result = await conn.execute(
        select(experience_blocks)
        .where(experience_blocks.c.experience_id == experience_id)
        .order_by(experience_blocks.c.position.asc(), experience_blocks.c.id.asc())
    )
    return list(result.mappings().all())


async def _draft_for(conn: AsyncConnection, row: Any) -> dict[str, Any]:
    draft = _summary(row)
    blocks = await _load_blocks(conn, str(row["id"]))
    draft["blocks"] = [_block_out(block) for block in blocks]
    snapshot = row["published_snapshot"]
    draft["published_snapshot"] = snapshot if isinstance(snapshot, dict) else None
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


async def _load_block_owned(conn: AsyncConnection, block_id: str, owner_id: str) -> tuple[Any, Any]:
    """Return ``(block_row, experience_row)`` for an active experience owned by ``owner_id``.

    The block is joined to its experience in one query so another host's block, a
    soft-deleted experience's block and a missing block are indistinguishable
    (all 404 ``not_found``).
    """
    result = await conn.execute(
        select(experience_blocks)
        .select_from(
            experience_blocks.join(
                experiences, experiences.c.id == experience_blocks.c.experience_id
            )
        )
        .where(
            experience_blocks.c.id == block_id,
            experiences.c.owner_id == owner_id,
            _ACTIVE,
        )
    )
    block = result.mappings().one_or_none()
    if block is None:
        raise AppError(404, "not_found", "Block not found.")
    experience_row = await _load_active_owned(conn, str(block["experience_id"]), owner_id)
    return block, experience_row


async def _raise_stale_draft(conn: AsyncConnection, row: Any) -> NoReturn:
    current = await _draft_for(conn, row)
    raise AppError(
        409,
        "stale_draft",
        "This experience was changed by another request.",
        details={"current": current},
    )


async def _require_current_version(conn: AsyncConnection, row: Any, expected_version: int) -> None:
    if int(row["draft_version"]) != expected_version:
        await _raise_stale_draft(conn, row)


async def _bump_experience(
    conn: AsyncConnection,
    *,
    experience_id: str,
    owner_id: str,
    expected_version: int,
    now: str,
    extra_values: dict[str, Any] | None = None,
) -> None:
    """Conditionally bump ``draft_version`` and ``updated_at`` for an active owned experience."""
    values: dict[str, Any] = {
        "draft_version": expected_version + 1,
        "updated_at": now,
    }
    if extra_values:
        values.update(extra_values)
    result = cast(
        CursorResult[Any],
        await conn.execute(
            update(experiences)
            .where(
                experiences.c.id == experience_id,
                experiences.c.owner_id == owner_id,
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
        current = await _load_active_owned(conn, experience_id, owner_id)
        await _raise_stale_draft(conn, current)


def _block_validation_error(exc: BlockConfigError) -> AppError:
    return AppError(
        422,
        "validation_error",
        "Block configuration is invalid.",
        details={"errors": exc.errors},
    )


def _validate_block_or_raise(
    block_type: str,
    config: Any,
    *,
    loc_prefix: list[Any] | None = None,
) -> dict[str, Any]:
    try:
        return validate_block_config(block_type, config, loc_prefix=loc_prefix)
    except BlockConfigError as exc:
        raise _block_validation_error(exc) from exc


async def _stage_positions(conn: AsyncConnection, experience_id: str, blocks: list[Any]) -> None:
    """Two-phase position method, phase 1: move every block into a temp range.

    The offset is above the largest stored position plus the block count, so the
    temporary range cannot collide with any existing position and every row can
    be shifted by a single positive ``UPDATE`` under the unique constraint.
    """
    if not blocks:
        return
    max_position = max(int(block["position"]) for block in blocks)
    offset = max_position + len(blocks) + 1
    await conn.execute(
        update(experience_blocks)
        .where(experience_blocks.c.experience_id == experience_id)
        .values(position=experience_blocks.c.position + offset)
    )


async def _assign_positions(conn: AsyncConnection, ordered_block_ids: list[str], now: str) -> None:
    """Two-phase position method, phase 2: assign compact final positions ``0..n-1``."""
    for position, block_id in enumerate(ordered_block_ids):
        await conn.execute(
            update(experience_blocks)
            .where(experience_blocks.c.id == block_id)
            .values(position=position, updated_at=now)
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
        return await _draft_for(conn, row)

    return await write_tx(engine, work)


async def get_experience(
    engine: AsyncEngine, token: str | None, experience_id: str
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        row = await _load_active_owned(conn, experience_id, user.id)
        return await _draft_for(conn, row)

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
        await _require_current_version(conn, row, expected_version)

        now = utc_now_iso()
        extra_values: dict[str, Any] = {}
        if "title" in changes:
            extra_values["title"] = str(changes["title"])
        if "description" in changes:
            extra_values["description"] = str(changes["description"])

        await _bump_experience(
            conn,
            experience_id=experience_id,
            owner_id=user.id,
            expected_version=expected_version,
            now=now,
            extra_values=extra_values,
        )
        updated = await _load_active_owned(conn, experience_id, user.id)
        return await _draft_for(conn, updated)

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
        return await _draft_for(conn, row)

    return await write_tx(engine, work)


async def add_block(
    engine: AsyncEngine,
    token: str | None,
    experience_id: str,
    *,
    if_match: str | None,
    block_type: str,
    config: dict[str, Any],
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        expected_version = parse_if_match(if_match)
        row = await _load_active_owned(conn, experience_id, user.id)
        await _require_current_version(conn, row, expected_version)
        normalized = _validate_block_or_raise(block_type, config)

        blocks = await _load_blocks(conn, experience_id)
        next_position = max((int(block["position"]) for block in blocks), default=-1) + 1
        now = utc_now_iso()
        await _bump_experience(
            conn,
            experience_id=experience_id,
            owner_id=user.id,
            expected_version=expected_version,
            now=now,
        )
        await conn.execute(
            insert(experience_blocks).values(
                id=str(uuid.uuid4()),
                experience_id=experience_id,
                position=next_position,
                type=block_type,
                config=normalized,
                created_at=now,
                updated_at=now,
            )
        )
        updated = await _load_active_owned(conn, experience_id, user.id)
        return await _draft_for(conn, updated)

    return await write_tx(engine, work)


async def update_block(
    engine: AsyncEngine,
    token: str | None,
    block_id: str,
    *,
    if_match: str | None,
    config: dict[str, Any],
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        expected_version = parse_if_match(if_match)
        block, row = await _load_block_owned(conn, block_id, user.id)
        await _require_current_version(conn, row, expected_version)
        normalized = _validate_block_or_raise(str(block["type"]), config)

        experience_id = str(row["id"])
        now = utc_now_iso()
        await _bump_experience(
            conn,
            experience_id=experience_id,
            owner_id=user.id,
            expected_version=expected_version,
            now=now,
        )
        await conn.execute(
            update(experience_blocks)
            .where(experience_blocks.c.id == block_id)
            .values(config=normalized, updated_at=now)
        )
        updated = await _load_active_owned(conn, experience_id, user.id)
        return await _draft_for(conn, updated)

    return await write_tx(engine, work)


async def delete_block(
    engine: AsyncEngine,
    token: str | None,
    block_id: str,
    *,
    if_match: str | None,
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        expected_version = parse_if_match(if_match)
        _block, row = await _load_block_owned(conn, block_id, user.id)
        await _require_current_version(conn, row, expected_version)

        experience_id = str(row["id"])
        blocks = await _load_blocks(conn, experience_id)
        remaining_ids = [
            str(block_row["id"]) for block_row in blocks if str(block_row["id"]) != block_id
        ]
        now = utc_now_iso()
        await _bump_experience(
            conn,
            experience_id=experience_id,
            owner_id=user.id,
            expected_version=expected_version,
            now=now,
        )
        # Two-phase delete (PLAN.md §5): move everything into a temp range,
        # remove the target, then compact the remaining blocks to 0..n-2.
        await _stage_positions(conn, experience_id, blocks)
        await conn.execute(
            delete(experience_blocks).where(
                experience_blocks.c.experience_id == experience_id,
                experience_blocks.c.id == block_id,
            )
        )
        await _assign_positions(conn, remaining_ids, now)

        updated = await _load_active_owned(conn, experience_id, user.id)
        return await _draft_for(conn, updated)

    return await write_tx(engine, work)


async def reorder_blocks(
    engine: AsyncEngine,
    token: str | None,
    experience_id: str,
    *,
    if_match: str | None,
    block_ids: list[str],
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        expected_version = parse_if_match(if_match)
        row = await _load_active_owned(conn, experience_id, user.id)
        await _require_current_version(conn, row, expected_version)

        blocks = await _load_blocks(conn, experience_id)
        current_ids = {str(block["id"]) for block in blocks}
        if (
            len(block_ids) != len(current_ids)
            or len(set(block_ids)) != len(block_ids)
            or set(block_ids) != current_ids
        ):
            raise AppError(
                422,
                "validation_error",
                "Block order is invalid.",
                details={
                    "errors": [
                        {
                            "loc": ["body", "block_ids"],
                            "msg": (
                                "block_ids must contain each block of the experience exactly once."
                            ),
                            "type": "value_error",
                        }
                    ]
                },
            )

        now = utc_now_iso()
        await _bump_experience(
            conn,
            experience_id=experience_id,
            owner_id=user.id,
            expected_version=expected_version,
            now=now,
        )
        # Two-phase reorder (PLAN.md §5): temp range first, then final 0..n-1.
        await _stage_positions(conn, experience_id, blocks)
        await _assign_positions(conn, [str(block_id) for block_id in block_ids], now)

        updated = await _load_active_owned(conn, experience_id, user.id)
        return await _draft_for(conn, updated)

    return await write_tx(engine, work)


async def publish_experience(
    engine: AsyncEngine,
    token: str | None,
    experience_id: str,
    *,
    if_match: str | None,
) -> dict[str, Any]:
    async def work(conn: AsyncConnection) -> dict[str, Any]:
        user = await require_user(conn, token)
        expected_version = parse_if_match(if_match)
        row = await _load_active_owned(conn, experience_id, user.id)
        await _require_current_version(conn, row, expected_version)

        blocks = await _load_blocks(conn, experience_id)
        if not blocks:
            raise AppError(
                422,
                "validation_error",
                "Cannot publish an experience without blocks.",
                details={
                    "errors": [
                        {
                            "loc": ["body", "blocks"],
                            "msg": "Add at least one block before publishing.",
                            "type": "value_error",
                        }
                    ]
                },
            )

        snapshot_blocks: list[dict[str, Any]] = []
        errors: list[dict[str, Any]] = []
        for index, block in enumerate(blocks):
            try:
                normalized = validate_block_config(
                    str(block["type"]),
                    block["config"],
                    loc_prefix=["body", "blocks", index, "config"],
                )
            except BlockConfigError as exc:
                errors.extend(exc.errors)
                continue
            snapshot_blocks.append(
                {
                    "id": str(block["id"]),
                    "type": str(block["type"]),
                    "position": index,
                    "config": normalized,
                }
            )
        if errors:
            raise AppError(
                422,
                "validation_error",
                "Block configuration is invalid.",
                details={"errors": errors},
            )

        snapshot = {
            "title": str(row["title"]),
            "description": str(row["description"]),
            "blocks": snapshot_blocks,
        }
        now = utc_now_iso()
        await _bump_experience(
            conn,
            experience_id=experience_id,
            owner_id=user.id,
            expected_version=expected_version,
            now=now,
            extra_values={
                "published_snapshot": snapshot,
                "published_revision": int(row["published_revision"]) + 1,
                "published_at": now,
            },
        )
        updated = await _load_active_owned(conn, experience_id, user.id)
        return await _draft_for(conn, updated)

    return await write_tx(engine, work)
