"""M1/M2 tests for owner-scoped experiences, If-Match concurrency and hooks."""

from __future__ import annotations

import json
import uuid
from typing import Any

from app.core.errors import AppError
from app.db import read_tx, write_tx
from app.modules.experiences import hooks
from app.modules.experiences.service import MAX_TITLE_LENGTH
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers import (
    add_block,
    api_call,
    assert_error,
    create_experience,
    csrf_headers,
    post_json,
    signup,
)


async def _block_rows(engine: AsyncEngine, experience_id: str) -> list[dict[str, Any]]:
    async def work(conn: Any) -> list[dict[str, Any]]:
        result = await conn.execute(
            text(
                "SELECT id, position, type, config FROM experience_blocks "
                "WHERE experience_id = :id ORDER BY position"
            ),
            {"id": experience_id},
        )
        rows: list[dict[str, Any]] = []
        for row in result.mappings().all():
            item = dict(row)
            raw = item["config"]
            item["config"] = json.loads(raw) if isinstance(raw, str) else raw
            rows.append(item)
        return rows

    return await read_tx(engine, work)


async def _experience_row(engine: AsyncEngine, experience_id: str) -> dict[str, Any] | None:
    async def work(conn: Any) -> dict[str, Any] | None:
        result = await conn.execute(
            text("SELECT * FROM experiences WHERE id = :id"), {"id": experience_id}
        )
        row = result.mappings().one_or_none()
        return None if row is None else dict(row)

    return await read_tx(engine, work)


async def _count(engine: AsyncEngine, table: str) -> int:
    async def work(conn: Any) -> int:
        result = await conn.execute(text(f"SELECT count(*) FROM {table}"))
        return int(result.scalar_one())

    return await read_tx(engine, work)


async def _set_timestamps(
    engine: AsyncEngine, experience_id: str, *, created_at: str, updated_at: str
) -> None:
    async def work(conn: Any) -> None:
        await conn.execute(
            text(
                "UPDATE experiences SET created_at = :created_at, updated_at = :updated_at "
                "WHERE id = :id"
            ),
            {"created_at": created_at, "updated_at": updated_at, "id": experience_id},
        )

    await write_tx(engine, work)


async def _patch(
    client: AsyncClient,
    experience_id: str,
    payload: dict[str, Any],
    *,
    if_match: str | None = None,
) -> Any:
    headers = await csrf_headers(client)
    if if_match is not None:
        headers["If-Match"] = if_match
    return await client.patch(f"/api/v1/experiences/{experience_id}", json=payload, headers=headers)


async def test_experience_routes_require_authentication(client: AsyncClient) -> None:
    headers = await csrf_headers(client)
    missing_id = str(uuid.uuid4())

    assert_error(await client.get("/api/v1/experiences"), 401, "unauthenticated")
    assert_error(
        await client.post("/api/v1/experiences", json={"title": "No auth"}, headers=headers),
        401,
        "unauthenticated",
    )
    assert_error(await client.get(f"/api/v1/experiences/{missing_id}"), 401, "unauthenticated")
    # Authentication is checked before If-Match parsing.
    assert_error(
        await client.patch(
            f"/api/v1/experiences/{missing_id}", json={"title": "No auth"}, headers=headers
        ),
        401,
        "unauthenticated",
    )
    assert_error(
        await client.delete(f"/api/v1/experiences/{missing_id}", headers=headers),
        401,
        "unauthenticated",
    )
    assert_error(
        await client.post(f"/api/v1/experiences/{missing_id}/duplicate", headers=headers),
        401,
        "unauthenticated",
    )


async def test_create_list_get_experience(app: FastAPI, client: AsyncClient) -> None:
    profile = await signup(client)

    empty = await client.get("/api/v1/experiences")
    assert empty.status_code == 200
    assert empty.json() == {"experiences": []}

    created = await post_json(
        client,
        "/api/v1/experiences",
        {"title": "  Team Warmup  ", "description": "  Ice breaker  "},
    )
    assert created.status_code == 201, created.text
    draft = created.json()
    assert draft["title"] == "Team Warmup"
    assert draft["description"] == "Ice breaker"
    assert draft["draft_version"] == 1
    assert draft["published_revision"] == 0
    assert draft["published_at"] is None
    assert draft["blocks"] == []
    assert draft["created_at"] == draft["updated_at"]
    assert len(draft["id"]) == 36

    fetched = await client.get(f"/api/v1/experiences/{draft['id']}")
    assert fetched.status_code == 200
    assert fetched.json() == draft

    row = await _experience_row(app.state.engine, draft["id"])
    assert row is not None
    assert row["owner_id"] == profile["id"]
    assert row["title"] == "Team Warmup"
    assert row["description"] == "Ice breaker"
    assert row["draft_version"] == 1
    assert row["published_snapshot"] is None
    assert row["published_revision"] == 0
    assert row["published_at"] is None
    assert row["deleted_at"] is None

    second = await post_json(client, "/api/v1/experiences", {"title": "Second"})
    assert second.status_code == 201
    assert second.json()["description"] == ""

    listed = await client.get("/api/v1/experiences")
    assert listed.status_code == 200
    items = listed.json()["experiences"]
    assert {item["id"] for item in items} == {draft["id"], second.json()["id"]}
    assert all("blocks" not in item for item in items)

    for payload in (
        {"title": "   "},
        {"title": "x" * (MAX_TITLE_LENGTH + 1)},
        {"title": "Valid", "unexpected": 1},
        {"description": "missing title"},
    ):
        invalid = await post_json(client, "/api/v1/experiences", payload)
        assert_error(invalid, 422, "validation_error")


async def test_list_is_owner_scoped_and_ordered_by_updated_at(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client, email="host-a@example.com")
    first = await create_experience(client, title="First")
    second = await create_experience(client, title="Second")

    await _set_timestamps(
        app.state.engine,
        first["id"],
        created_at="2026-01-01T00:00:00.000000Z",
        updated_at="2026-01-01T00:00:00.000000Z",
    )
    await _set_timestamps(
        app.state.engine,
        second["id"],
        created_at="2026-02-01T00:00:00.000000Z",
        updated_at="2026-02-01T00:00:00.000000Z",
    )

    listed = await client.get("/api/v1/experiences")
    assert [item["id"] for item in listed.json()["experiences"]] == [
        second["id"],
        first["id"],
    ]
    assert set(listed.json()["experiences"][0]) == {
        "id",
        "title",
        "description",
        "draft_version",
        "published_revision",
        "published_at",
        "created_at",
        "updated_at",
    }

    other = await client_factory()
    await signup(other, email="host-b@example.com")
    assert (await other.get("/api/v1/experiences")).json() == {"experiences": []}
    others = await create_experience(other, title="Other host")
    listed_other = await other.get("/api/v1/experiences")
    assert [item["id"] for item in listed_other.json()["experiences"]] == [others["id"]]

    # Renaming bumps updated_at, moving the renamed experience to the top.
    patched = await _patch(client, first["id"], {"title": "First renamed"}, if_match="1")
    assert patched.status_code == 200, patched.text
    listed_after = await client.get("/api/v1/experiences")
    assert [item["id"] for item in listed_after.json()["experiences"]] == [
        first["id"],
        second["id"],
    ]
    assert listed_after.json()["experiences"][0]["updated_at"] > "2026-02-01T00:00:00.000000Z"

    # Soft delete hides the experience from the dashboard list.
    deleted = await client.delete(
        f"/api/v1/experiences/{first['id']}", headers=await csrf_headers(client)
    )
    assert deleted.status_code == 200
    listed_final = await client.get("/api/v1/experiences")
    assert [item["id"] for item in listed_final.json()["experiences"]] == [second["id"]]


async def test_patch_requires_if_match_and_bumps_draft_version(
    app: FastAPI, client: AsyncClient
) -> None:
    await signup(client)
    draft = await create_experience(client, title="Original")
    experience_id = draft["id"]

    renamed = await _patch(client, experience_id, {"title": "Renamed"}, if_match="1")
    assert renamed.status_code == 200, renamed.text
    renamed_body = renamed.json()
    assert renamed_body["title"] == "Renamed"
    assert renamed_body["draft_version"] == 2
    assert renamed_body["updated_at"] >= draft["updated_at"]

    # Quoted If-Match values are accepted too.
    described = await _patch(
        client, experience_id, {"description": "New description"}, if_match='"2"'
    )
    assert described.status_code == 200
    assert described.json()["draft_version"] == 3
    assert described.json()["title"] == "Renamed"
    assert described.json()["description"] == "New description"

    cleared = await _patch(client, experience_id, {"description": ""}, if_match="3")
    assert cleared.status_code == 200
    assert cleared.json()["draft_version"] == 4
    assert cleared.json()["description"] == ""

    stale = await _patch(client, experience_id, {"title": "Stale edit"}, if_match="3")
    error = assert_error(stale, 409, "stale_draft")
    current = error["details"]["current"]
    assert current["id"] == experience_id
    assert current["title"] == "Renamed"
    assert current["draft_version"] == 4
    assert current["blocks"] == []

    missing = await _patch(client, experience_id, {"title": "No header"})
    assert_error(missing, 400, "invalid_if_match")

    for bad_header in ("abc", "", "1.5", "-1", "W/1"):
        malformed = await _patch(
            client, experience_id, {"title": "Bad header"}, if_match=bad_header
        )
        assert_error(malformed, 400, "invalid_if_match")

    for payload in (
        {},
        {"title": None},
        {"description": None},
        {"title": "   "},
        {"title": "Valid", "extra": True},
    ):
        invalid = await _patch(client, experience_id, payload, if_match="4")
        assert_error(invalid, 422, "validation_error")

    row = await _experience_row(app.state.engine, experience_id)
    assert row is not None
    assert row["title"] == "Renamed"
    assert row["description"] == ""
    assert row["draft_version"] == 4


async def test_cross_tenant_and_missing_experiences_return_404(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client, email="host-a@example.com")
    draft = await create_experience(client, title="Private")
    experience_id = draft["id"]

    other = await client_factory()
    await signup(other, email="host-b@example.com")
    headers = await csrf_headers(other)

    assert_error(await other.get(f"/api/v1/experiences/{experience_id}"), 404, "not_found")
    assert_error(
        await other.patch(
            f"/api/v1/experiences/{experience_id}",
            json={"title": "Hijacked"},
            headers={**headers, "If-Match": "1"},
        ),
        404,
        "not_found",
    )
    assert_error(
        await other.delete(f"/api/v1/experiences/{experience_id}", headers=headers),
        404,
        "not_found",
    )
    assert_error(
        await other.post(f"/api/v1/experiences/{experience_id}/duplicate", headers=headers),
        404,
        "not_found",
    )

    unchanged = await client.get(f"/api/v1/experiences/{experience_id}")
    assert unchanged.status_code == 200
    assert unchanged.json()["title"] == "Private"
    assert unchanged.json()["draft_version"] == 1

    missing_id = str(uuid.uuid4())
    assert_error(await client.get(f"/api/v1/experiences/{missing_id}"), 404, "not_found")
    assert_error(
        await _patch(client, missing_id, {"title": "Nope"}, if_match="1"),
        404,
        "not_found",
    )
    assert_error(
        await client.delete(
            f"/api/v1/experiences/{missing_id}", headers=await csrf_headers(client)
        ),
        404,
        "not_found",
    )
    assert_error(
        await client.post(
            f"/api/v1/experiences/{missing_id}/duplicate", headers=await csrf_headers(client)
        ),
        404,
        "not_found",
    )


async def test_delete_soft_deletes_and_hides_experience(app: FastAPI, client: AsyncClient) -> None:
    await signup(client)
    keep = await create_experience(client, title="Keep")
    remove = await create_experience(client, title="Remove")

    no_csrf = await client.delete(f"/api/v1/experiences/{remove['id']}")
    assert_error(no_csrf, 403, "csrf_failed")
    assert (await client.get(f"/api/v1/experiences/{remove['id']}")).status_code == 200

    deleted = await client.delete(
        f"/api/v1/experiences/{remove['id']}", headers=await csrf_headers(client)
    )
    assert deleted.status_code == 200
    assert deleted.json() == {"id": remove["id"], "deleted": True}

    row = await _experience_row(app.state.engine, remove["id"])
    assert row is not None
    assert row["deleted_at"] is not None
    assert row["title"] == "Remove"

    assert_error(await client.get(f"/api/v1/experiences/{remove['id']}"), 404, "not_found")
    listed = await client.get("/api/v1/experiences")
    assert [item["id"] for item in listed.json()["experiences"]] == [keep["id"]]

    assert_error(
        await _patch(client, remove["id"], {"title": "Edit deleted"}, if_match="1"),
        404,
        "not_found",
    )
    assert_error(
        await client.delete(
            f"/api/v1/experiences/{remove['id']}", headers=await csrf_headers(client)
        ),
        404,
        "not_found",
    )
    assert_error(
        await client.post(
            f"/api/v1/experiences/{remove['id']}/duplicate", headers=await csrf_headers(client)
        ),
        404,
        "not_found",
    )
    assert (await client.get(f"/api/v1/experiences/{keep['id']}")).status_code == 200


async def test_duplicate_copies_blocks_with_new_ids_and_leaves_source_untouched(
    app: FastAPI, client: AsyncClient
) -> None:
    await signup(client)
    source = await create_experience(client, title="Workshop", description="Source description")

    welcome = {"title": "Hello", "body": "Welcome aboard"}
    content = {
        "title": "Agenda",
        "body": "Today's plan",
        "image_url": "https://example.com/agenda.png",
    }
    poll = {"question": "Ready?", "options": ["Yes", "No"]}

    res = await add_block(client, source["id"], if_match=1, block_type="welcome", config=welcome)
    assert res.status_code == 201, res.text
    res = await add_block(client, source["id"], if_match=2, block_type="content", config=content)
    assert res.status_code == 201, res.text
    res = await add_block(client, source["id"], if_match=3, block_type="poll", config=poll)
    assert res.status_code == 201, res.text

    original = res.json()
    original_ids = [block["id"] for block in original["blocks"]]
    # Non-trivial order: poll, welcome, content.
    reordered = await api_call(
        client,
        "PUT",
        f"/api/v1/experiences/{source['id']}/blocks/order",
        if_match=4,
        json_body={"block_ids": [original_ids[2], original_ids[0], original_ids[1]]},
    )
    assert reordered.status_code == 200, reordered.text
    published_res = await api_call(
        client, "POST", f"/api/v1/experiences/{source['id']}/publish", if_match=5
    )
    assert published_res.status_code == 200, published_res.text
    source_draft = published_res.json()
    assert source_draft["draft_version"] == 6
    assert source_draft["published_revision"] == 1
    source_blocks = source_draft["blocks"]
    source_snapshot = source_draft["published_snapshot"]
    assert [block["type"] for block in source_blocks] == ["poll", "welcome", "content"]
    source_row_before = await _experience_row(app.state.engine, source["id"])
    assert source_row_before is not None

    response = await post_json(client, f"/api/v1/experiences/{source['id']}/duplicate", {})
    assert response.status_code == 201, response.text
    copy = response.json()
    assert copy["id"] != source["id"]
    assert len(copy["id"]) == 36
    assert copy["title"] == "Copy of Workshop"
    assert copy["description"] == "Source description"
    assert copy["draft_version"] == 1
    assert copy["published_revision"] == 0
    assert copy["published_at"] is None
    assert copy["published_snapshot"] is None
    assert [block["type"] for block in copy["blocks"]] == ["poll", "welcome", "content"]
    assert [block["position"] for block in copy["blocks"]] == [0, 1, 2]
    original_ids_set = {block["id"] for block in source_blocks}
    copied_ids = [block["id"] for block in copy["blocks"]]
    assert len(set(copied_ids)) == 3
    assert original_ids_set.isdisjoint(copied_ids)
    for source_block, copy_block in zip(source_blocks, copy["blocks"], strict=True):
        assert len(copy_block["id"]) == 36
        assert copy_block["id"] != source_block["id"]
        assert copy_block["type"] == source_block["type"]
        assert copy_block["config"] == source_block["config"]

    source_rows = await _block_rows(app.state.engine, source["id"])
    copy_rows = await _block_rows(app.state.engine, copy["id"])
    assert [(row["type"], row["config"]) for row in copy_rows] == [
        (row["type"], row["config"]) for row in source_rows
    ]
    assert {row["id"] for row in copy_rows}.isdisjoint({row["id"] for row in source_rows})
    assert [row["position"] for row in copy_rows] == [0, 1, 2]

    # Duplicating does not touch the source row, its blocks or its published snapshot.
    source_row_after = await _experience_row(app.state.engine, source["id"])
    assert source_row_after is not None
    for column in (
        "title",
        "description",
        "draft_version",
        "published_snapshot",
        "published_revision",
        "published_at",
        "updated_at",
    ):
        assert source_row_after[column] == source_row_before[column], column
    assert await _block_rows(app.state.engine, source["id"]) == source_rows

    copy_row = await _experience_row(app.state.engine, copy["id"])
    assert copy_row is not None
    assert copy_row["draft_version"] == 1
    assert copy_row["published_snapshot"] is None
    assert copy_row["published_revision"] == 0
    assert copy_row["published_at"] is None
    assert copy_row["deleted_at"] is None
    assert copy_row["owner_id"] == source_row_after["owner_id"]

    # Editing the copy's poll leaves the source's draft and snapshot untouched.
    copy_poll = copy["blocks"][0]
    edited_copy = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{copy_poll['id']}",
        if_match=1,
        json_body={"config": {"question": "Copy question?", "options": ["A", "B"]}},
    )
    assert edited_copy.status_code == 200, edited_copy.text
    assert edited_copy.json()["draft_version"] == 2
    source_after_edit = (await client.get(f"/api/v1/experiences/{source['id']}")).json()
    assert source_after_edit["draft_version"] == 6
    assert source_after_edit["blocks"] == source_blocks
    assert source_after_edit["published_snapshot"] == source_snapshot
    copy_after_edit = (await client.get(f"/api/v1/experiences/{copy['id']}")).json()
    assert copy_after_edit["blocks"][0]["config"] == {
        "question": "Copy question?",
        "options": ["A", "B"],
    }

    # A copy of an unpublished source has no snapshot either.
    fresh = await create_experience(client, title="Fresh")
    fresh_copy = await post_json(client, f"/api/v1/experiences/{fresh['id']}/duplicate", {})
    assert fresh_copy.status_code == 201
    assert fresh_copy.json()["published_snapshot"] is None
    assert fresh_copy.json()["blocks"] == []

    # Long titles are truncated so the copy title still fits the column limit.
    long_title = "T" * MAX_TITLE_LENGTH
    long_source = await create_experience(client, title=long_title)
    long_copy = await post_json(client, f"/api/v1/experiences/{long_source['id']}/duplicate", {})
    assert long_copy.status_code == 201
    copy_title = long_copy.json()["title"]
    assert len(copy_title) == MAX_TITLE_LENGTH
    assert copy_title.startswith("Copy of ")

    # Deleted sources cannot be duplicated.
    await client.delete(f"/api/v1/experiences/{source['id']}", headers=await csrf_headers(client))
    gone = await post_json(client, f"/api/v1/experiences/{source['id']}/duplicate", {})
    assert_error(gone, 404, "not_found")


async def test_delete_checks_active_sessions_hook(
    app: FastAPI, client: AsyncClient, client_factory: Any, monkeypatch: Any
) -> None:
    await signup(client, email="host-a@example.com")
    draft = await create_experience(client, title="Has sessions")
    experience_id = draft["id"]

    calls: list[tuple[Any, str]] = []

    async def active_session_guard(conn: Any, checked_id: str) -> None:
        calls.append((conn, checked_id))
        raise AppError(
            409,
            "active_session_exists",
            "End active sessions before deleting this experience.",
        )

    original_guard = hooks.assert_no_active_sessions
    monkeypatch.setattr(hooks, "assert_no_active_sessions", active_session_guard)

    blocked = await client.delete(
        f"/api/v1/experiences/{experience_id}", headers=await csrf_headers(client)
    )
    error = assert_error(blocked, 409, "active_session_exists")
    assert "End active sessions" in error["message"]
    assert len(calls) == 1
    assert calls[0][1] == experience_id

    # The failed delete rolled back: the experience is still visible and not soft-deleted.
    still_there = await client.get(f"/api/v1/experiences/{experience_id}")
    assert still_there.status_code == 200
    row = await _experience_row(app.state.engine, experience_id)
    assert row is not None and row["deleted_at"] is None

    # Ownership is checked before the hook: another host gets 404 and the hook is not called.
    other = await client_factory()
    await signup(other, email="host-b@example.com")
    cross_tenant = await other.delete(
        f"/api/v1/experiences/{experience_id}", headers=await csrf_headers(other)
    )
    assert_error(cross_tenant, 404, "not_found")
    assert len(calls) == 1

    monkeypatch.setattr(hooks, "assert_no_active_sessions", original_guard)
    allowed = await client.delete(
        f"/api/v1/experiences/{experience_id}", headers=await csrf_headers(client)
    )
    assert allowed.status_code == 200
    deleted_row = await _experience_row(app.state.engine, experience_id)
    assert deleted_row is not None and deleted_row["deleted_at"] is not None


async def test_error_envelopes_for_405_invalid_json_and_busy(
    app: FastAPI, client: AsyncClient
) -> None:
    headers = await csrf_headers(client)

    wrong_method = await client.put("/api/v1/experiences", headers=headers)
    error_405 = assert_error(wrong_method, 405, "method_not_allowed")
    assert error_405["details"] == {}
    # The HTTPException handler preserves routing headers such as Allow.
    allow = wrong_method.headers.get("allow", "")
    assert "GET" in allow

    delete_me = await client.delete("/api/v1/auth/me", headers=headers)
    assert_error(delete_me, 405, "method_not_allowed")

    invalid_json = await client.post(
        "/api/v1/experiences",
        content="{not valid json",
        headers={**headers, "Content-Type": "application/json"},
    )
    error_json = assert_error(invalid_json, 422, "validation_error")
    assert error_json["details"]["errors"][0]["type"] == "json_invalid"

    from app.db import BusyError

    async def raise_busy() -> None:
        raise BusyError()

    app.add_api_route("/api/v1/_test/busy", raise_busy, methods=["POST"])
    busy = await client.post("/api/v1/_test/busy", headers=await csrf_headers(client))
    error_busy = assert_error(busy, 503, "busy")
    assert error_busy["retryable"] is True
    assert error_busy["details"] == {"retryable": True}
    assert busy.headers["retry-after"] == "1"

    assert await _count(app.state.engine, "experiences") == 0


async def test_duplicate_route_csrf_and_patch_csrf(app: FastAPI, client: AsyncClient) -> None:
    await signup(client)
    draft = await create_experience(client, title="CSRF target")
    experience_id = draft["id"]

    no_csrf_duplicate = await client.post(f"/api/v1/experiences/{experience_id}/duplicate")
    assert_error(no_csrf_duplicate, 403, "csrf_failed")

    no_csrf_patch = await client.patch(
        f"/api/v1/experiences/{experience_id}",
        json={"title": "No CSRF"},
        headers={"If-Match": "1"},
    )
    assert_error(no_csrf_patch, 403, "csrf_failed")
    assert await _count(app.state.engine, "experiences") == 1

    unchanged = await client.get(f"/api/v1/experiences/{experience_id}")
    assert unchanged.json()["title"] == "CSRF target"
    assert unchanged.json()["draft_version"] == 1
