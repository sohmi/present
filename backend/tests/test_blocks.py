"""M2 tests for block CRUD, validation, reorder, ownership and publish snapshots."""

from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any

import pytest
from app.db import read_tx, write_tx
from app.modules.experiences import service as experiences_service
from fastapi import FastAPI
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers import (
    DEFAULT_PASSWORD,
    add_block,
    api_call,
    assert_error,
    create_experience,
    csrf_headers,
    post_json,
    signup,
)

WELCOME_CONFIG = {"title": "Welcome", "body": "Hello everyone"}
CONTENT_CONFIG = {
    "title": "Agenda",
    "body": "What we'll cover",
    "image_url": "https://example.com/pic.png",
}
POLL_CONFIG = {"question": "Ready?", "options": ["Yes", "No"]}


async def _draft(client: AsyncClient, experience_id: str) -> dict[str, Any]:
    response = await client.get(f"/api/v1/experiences/{experience_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def _add_block(
    client: AsyncClient,
    experience_id: str,
    *,
    version: int,
    block_type: str,
    config: dict[str, Any],
) -> dict[str, Any]:
    response = await add_block(
        client, experience_id, if_match=version, block_type=block_type, config=config
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


async def _experience_row(engine: AsyncEngine, experience_id: str) -> dict[str, Any]:
    async def work(conn: Any) -> dict[str, Any]:
        result = await conn.execute(
            text("SELECT * FROM experiences WHERE id = :id"), {"id": experience_id}
        )
        row = result.mappings().one()
        item = dict(row)
        raw = item["published_snapshot"]
        item["published_snapshot"] = json.loads(raw) if isinstance(raw, str) else raw
        return item

    return await read_tx(engine, work)


async def _block_rows(engine: AsyncEngine, experience_id: str) -> list[dict[str, Any]]:
    async def work(conn: Any) -> list[dict[str, Any]]:
        result = await conn.execute(
            text(
                "SELECT id, experience_id, position, type, config, created_at, updated_at "
                "FROM experience_blocks WHERE experience_id = :id ORDER BY position"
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


def _error_locs(error: dict[str, Any]) -> list[list[Any]]:
    return [list(item["loc"]) for item in error["details"]["errors"]]


async def test_block_and_publish_routes_require_authentication(client: AsyncClient) -> None:
    headers = await csrf_headers(client)
    missing = str(uuid.uuid4())
    cases: list[tuple[str, str, dict[str, Any] | None]] = [
        (
            "POST",
            f"/api/v1/experiences/{missing}/blocks",
            {"type": "welcome", "config": {"title": "Hi"}},
        ),
        ("PATCH", f"/api/v1/blocks/{missing}", {"config": {"title": "Hi"}}),
        ("DELETE", f"/api/v1/blocks/{missing}", None),
        ("PUT", f"/api/v1/experiences/{missing}/blocks/order", {"block_ids": []}),
        ("POST", f"/api/v1/experiences/{missing}/publish", None),
    ]
    for method, path, body in cases:
        kwargs: dict[str, Any] = {"headers": {**headers, "If-Match": "1"}}
        if body is not None:
            kwargs["json"] = body
        response = await client.request(method, path, **kwargs)
        assert_error(response, 401, "unauthenticated")


async def test_add_blocks_normalizes_configs_and_validates_server_side(
    app: FastAPI, client: AsyncClient
) -> None:
    await signup(client)
    exp = await create_experience(client, title="Editor test")
    eid = exp["id"]

    welcome_response = await add_block(
        client,
        eid,
        if_match=1,
        block_type="welcome",
        config={"title": "  Welcome  ", "body": "  Hello  "},
    )
    assert welcome_response.status_code == 201, welcome_response.text
    draft = welcome_response.json()
    assert draft["draft_version"] == 2
    assert len(draft["blocks"]) == 1
    welcome = draft["blocks"][0]
    assert welcome["type"] == "welcome"
    assert welcome["position"] == 0
    assert len(welcome["id"]) == 36
    assert welcome["config"] == {"title": "Welcome", "body": "Hello"}

    # Minimal content config is valid and gets normalized defaults.
    draft = await _add_block(client, eid, version=2, block_type="content", config={})
    assert draft["draft_version"] == 3
    content = draft["blocks"][1]
    assert content["position"] == 1
    assert content["config"] == {"title": "", "body": "", "image_url": None}

    draft = await _add_block(client, eid, version=3, block_type="poll", config=POLL_CONFIG)
    assert draft["draft_version"] == 4
    poll = draft["blocks"][2]
    assert poll["position"] == 2
    assert poll["config"] == POLL_CONFIG
    assert [block["position"] for block in draft["blocks"]] == [0, 1, 2]

    rows = await _block_rows(app.state.engine, eid)
    assert [(row["position"], row["type"]) for row in rows] == [
        (0, "welcome"),
        (1, "content"),
        (2, "poll"),
    ]
    assert rows[0]["config"] == {"title": "Welcome", "body": "Hello"}

    invalid_cases: list[tuple[str, dict[str, Any]]] = [
        ("welcome", {"title": "   "}),
        ("welcome", {}),
        ("welcome", {"title": "x" * 81}),
        ("welcome", {"title": "ok", "body": "b" * 301}),
        ("welcome", {"title": "ok", "extra": 1}),
        ("content", {"title": "t" * 81}),
        ("content", {"body": "b" * 1001}),
        ("content", {"image_url": "ftp://example.com/a.png"}),
        ("content", {"image_url": "javascript:alert(1)"}),
        ("content", {"image_url": "https://example.com/" + "a" * 490}),
        ("content", {"unexpected": True}),
        ("poll", {}),
        ("poll", {"question": "", "options": ["A", "B"]}),
        ("poll", {"question": "q" * 201, "options": ["A", "B"]}),
        ("poll", {"question": "Q", "options": ["Only one"]}),
        ("poll", {"question": "Q", "options": list("ABCDEFGHI")}),
        ("poll", {"question": "Q", "options": ["A", "   "]}),
        ("poll", {"question": "Q", "options": ["Same", " Same "]}),
        ("poll", {"question": "Q", "options": ["A", "B", "x" * 101]}),
        ("poll", {"question": "Q", "options": ["A", 2]}),
        ("poll", {"question": "Q", "options": "A,B"}),
    ]
    for block_type, config in invalid_cases:
        response = await add_block(client, eid, if_match=4, block_type=block_type, config=config)
        error = assert_error(response, 422, "validation_error")
        errors = error["details"]["errors"]
        assert isinstance(errors, list) and errors, (block_type, config)
        assert all({"loc", "msg", "type"} <= set(item) for item in errors)
        assert all(isinstance(item["msg"], str) and item["msg"] for item in errors)

    unknown = await add_block(client, eid, if_match=4, block_type="quiz", config={})
    error = assert_error(unknown, 422, "validation_error")
    assert any(item["loc"][-1] == "type" for item in error["details"]["errors"])

    extra_body = await api_call(
        client,
        "POST",
        f"/api/v1/experiences/{eid}/blocks",
        if_match=4,
        json_body={"type": "welcome", "config": {"title": "Hi"}, "position": 0},
    )
    assert_error(extra_body, 422, "validation_error")

    # None of the rejected requests bumped the draft version.
    unchanged = await _draft(client, eid)
    assert unchanged["draft_version"] == 4
    assert len(unchanged["blocks"]) == 3
    assert len(await _block_rows(app.state.engine, eid)) == 3

    # Boundary values are accepted.
    draft = await _add_block(
        client,
        eid,
        version=4,
        block_type="welcome",
        config={"title": "T" * 80, "body": "B" * 300},
    )
    assert draft["draft_version"] == 5
    draft = await _add_block(
        client,
        eid,
        version=5,
        block_type="poll",
        config={"question": "Q" * 200, "options": [f"Option {i}" for i in range(8)]},
    )
    assert draft["draft_version"] == 6
    draft = await _add_block(
        client,
        eid,
        version=6,
        block_type="content",
        config={
            "title": "T" * 80,
            "body": "B" * 1000,
            "image_url": "https://example.com/" + "a" * 480,
        },
    )
    assert draft["draft_version"] == 7
    assert len(draft["blocks"]) == 6
    assert [block["position"] for block in draft["blocks"]] == [0, 1, 2, 3, 4, 5]


async def test_content_image_url_is_optional_and_accepts_http_or_https(
    client: AsyncClient,
) -> None:
    await signup(client)
    exp = await create_experience(client, title="Content images")
    eid = exp["id"]

    response = await add_block(
        client,
        eid,
        if_match=1,
        block_type="content",
        config={
            "title": "  Agenda  ",
            "body": "  Plan  ",
            "image_url": "  http://example.com/pic.png  ",
        },
    )
    assert response.status_code == 201, response.text
    created = response.json()
    block = created["blocks"][0]
    assert block["config"] == {
        "title": "Agenda",
        "body": "Plan",
        "image_url": "http://example.com/pic.png",
    }

    updated = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{block['id']}",
        if_match=created["draft_version"],
        json_body={
            "config": {
                "title": "Agenda",
                "body": "Plan",
                "image_url": "https://example.com/pic.png",
            }
        },
    )
    assert updated.status_code == 200, updated.text
    updated_body = updated.json()
    assert updated_body["blocks"][0]["config"]["image_url"] == "https://example.com/pic.png"

    cleared = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{block['id']}",
        if_match=updated_body["draft_version"],
        json_body={"config": {"title": "Agenda", "body": "Plan", "image_url": "   "}},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["blocks"][0]["config"]["image_url"] is None

    for image_url in (
        "ftp://example.com/pic.png",
        "javascript:alert(1)",
        "https://",
        "https://example.com/pic image.png",
    ):
        rejected = await add_block(
            client,
            eid,
            if_match=cleared.json()["draft_version"],
            block_type="content",
            config={"title": "Bad", "body": "", "image_url": image_url},
        )
        assert rejected.status_code == 422, rejected.text


async def test_update_block_validates_bumps_version_and_keeps_type(
    client: AsyncClient,
) -> None:
    await signup(client)
    exp = await create_experience(client, title="Update blocks")
    eid = exp["id"]
    draft = await _add_block(client, eid, version=1, block_type="poll", config=POLL_CONFIG)
    block_id = draft["blocks"][0]["id"]

    updated = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{block_id}",
        if_match=2,
        json_body={"config": {"question": "  New question?  ", "options": [" A ", "B"]}},
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["draft_version"] == 3
    assert body["blocks"][0]["id"] == block_id
    assert body["blocks"][0]["type"] == "poll"
    assert body["blocks"][0]["config"] == {"question": "New question?", "options": ["A", "B"]}
    assert len(body["blocks"]) == 1

    for payload in (
        {"config": POLL_CONFIG, "type": "welcome"},
        {"config": POLL_CONFIG, "extra": 1},
        {},
    ):
        bad = await api_call(
            client, "PATCH", f"/api/v1/blocks/{block_id}", if_match=3, json_body=payload
        )
        assert_error(bad, 422, "validation_error")

    # Validation uses the block's stored type (poll), not the submitted shape.
    invalid = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{block_id}",
        if_match=3,
        json_body={"config": {"title": "not a poll"}},
    )
    error = assert_error(invalid, 422, "validation_error")
    locs = _error_locs(error)
    assert ["body", "config", "question"] in locs
    assert ["body", "config", "options"] in locs

    missing = await api_call(
        client, "PATCH", f"/api/v1/blocks/{block_id}", json_body={"config": POLL_CONFIG}
    )
    assert_error(missing, 400, "invalid_if_match")
    for bad_header in ("abc", "-1", "1.0", "W/1", ""):
        malformed = await api_call(
            client,
            "PATCH",
            f"/api/v1/blocks/{block_id}",
            if_match=bad_header,
            json_body={"config": POLL_CONFIG},
        )
        assert_error(malformed, 400, "invalid_if_match")

    stale = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{block_id}",
        if_match=2,
        json_body={"config": {"question": "Stale?", "options": ["A", "B"]}},
    )
    error = assert_error(stale, 409, "stale_draft")
    current = error["details"]["current"]
    assert current["draft_version"] == 3
    assert current["blocks"][0]["config"] == {
        "question": "New question?",
        "options": ["A", "B"],
    }

    final = await _draft(client, eid)
    assert final["draft_version"] == 3
    assert final["blocks"][0]["config"] == {"question": "New question?", "options": ["A", "B"]}


async def test_delete_middle_block_compacts_positions_atomically(
    app: FastAPI, client: AsyncClient
) -> None:
    await signup(client)
    exp = await create_experience(client, title="Delete blocks")
    eid = exp["id"]
    await _add_block(client, eid, version=1, block_type="welcome", config=WELCOME_CONFIG)
    await _add_block(client, eid, version=2, block_type="content", config=CONTENT_CONFIG)
    await _add_block(client, eid, version=3, block_type="poll", config=POLL_CONFIG)
    draft = await _add_block(
        client,
        eid,
        version=4,
        block_type="content",
        config={"title": "Second content", "body": "More"},
    )
    ids = [block["id"] for block in draft["blocks"]]
    assert [block["position"] for block in draft["blocks"]] == [0, 1, 2, 3]

    stale = await api_call(client, "DELETE", f"/api/v1/blocks/{ids[1]}", if_match=4)
    error = assert_error(stale, 409, "stale_draft")
    assert error["details"]["current"]["draft_version"] == 5
    assert [block["id"] for block in error["details"]["current"]["blocks"]] == ids

    missing = await api_call(client, "DELETE", f"/api/v1/blocks/{ids[1]}")
    assert_error(missing, 400, "invalid_if_match")

    deleted = await api_call(client, "DELETE", f"/api/v1/blocks/{ids[1]}", if_match=5)
    assert deleted.status_code == 200, deleted.text
    body = deleted.json()
    assert body["draft_version"] == 6
    assert [block["id"] for block in body["blocks"]] == [ids[0], ids[2], ids[3]]
    assert [block["position"] for block in body["blocks"]] == [0, 1, 2]
    assert [block["type"] for block in body["blocks"]] == ["welcome", "poll", "content"]
    assert [block["config"] for block in body["blocks"]] == [
        WELCOME_CONFIG,
        POLL_CONFIG,
        {"title": "Second content", "body": "More", "image_url": None},
    ]

    rows = await _block_rows(app.state.engine, eid)
    assert [row["id"] for row in rows] == [ids[0], ids[2], ids[3]]
    assert [row["position"] for row in rows] == [0, 1, 2]

    again = await api_call(client, "DELETE", f"/api/v1/blocks/{ids[1]}", if_match=6)
    assert_error(again, 404, "not_found")

    first_deleted = await api_call(client, "DELETE", f"/api/v1/blocks/{ids[0]}", if_match=6)
    assert first_deleted.status_code == 200, first_deleted.text
    body = first_deleted.json()
    assert [block["id"] for block in body["blocks"]] == [ids[2], ids[3]]
    assert [block["position"] for block in body["blocks"]] == [0, 1]

    last_deleted = await api_call(client, "DELETE", f"/api/v1/blocks/{ids[3]}", if_match=7)
    assert last_deleted.status_code == 200, last_deleted.text
    body = last_deleted.json()
    assert body["draft_version"] == 8
    assert [block["id"] for block in body["blocks"]] == [ids[2]]
    assert [block["position"] for block in body["blocks"]] == [0]

    rows = await _block_rows(app.state.engine, eid)
    assert [(row["id"], row["position"]) for row in rows] == [(ids[2], 0)]

    # The database still enforces UNIQUE (experience_id, position).
    async def insert_duplicate_position(conn: Any) -> None:
        await conn.execute(
            text(
                "INSERT INTO experience_blocks "
                "(id, experience_id, position, type, config, created_at, updated_at) "
                "VALUES (:id, :eid, 0, 'welcome', '{}', :now, :now)"
            ),
            {
                "id": str(uuid.uuid4()),
                "eid": eid,
                "now": "2026-01-01T00:00:00.000000Z",
            },
        )

    with pytest.raises(IntegrityError):
        await write_tx(app.state.engine, insert_duplicate_position)


async def test_reorder_blocks_is_atomic_and_requires_complete_permutation(
    app: FastAPI, client: AsyncClient
) -> None:
    await signup(client)
    exp = await create_experience(client, title="Reorder")
    eid = exp["id"]
    await _add_block(client, eid, version=1, block_type="welcome", config=WELCOME_CONFIG)
    await _add_block(client, eid, version=2, block_type="content", config=CONTENT_CONFIG)
    draft = await _add_block(client, eid, version=3, block_type="poll", config=POLL_CONFIG)
    ids = [block["id"] for block in draft["blocks"]]
    assert draft["draft_version"] == 4

    other_exp = await create_experience(client, title="Other")
    other_draft = await _add_block(
        client, other_exp["id"], version=1, block_type="content", config={}
    )
    other_id = other_draft["blocks"][0]["id"]
    order_url = f"/api/v1/experiences/{eid}/blocks/order"

    invalid_orders = [
        [ids[0], ids[1]],
        [ids[0], ids[1], ids[1]],
        [ids[0], ids[1], ids[2], other_id],
        [ids[0], ids[1], str(uuid.uuid4())],
        [],
    ]
    for order in invalid_orders:
        bad = await api_call(client, "PUT", order_url, if_match=4, json_body={"block_ids": order})
        error = assert_error(bad, 422, "validation_error")
        assert error["details"]["errors"][0]["loc"] == ["body", "block_ids"]

    stale = await api_call(
        client,
        "PUT",
        order_url,
        if_match=3,
        json_body={"block_ids": [ids[2], ids[0], ids[1]]},
    )
    error = assert_error(stale, 409, "stale_draft")
    assert error["details"]["current"]["draft_version"] == 4
    assert [block["id"] for block in error["details"]["current"]["blocks"]] == ids

    missing = await api_call(
        client, "PUT", order_url, json_body={"block_ids": [ids[2], ids[0], ids[1]]}
    )
    assert_error(missing, 400, "invalid_if_match")

    bad_body = await api_call(
        client, "PUT", order_url, if_match=4, json_body={"block_ids": ids, "extra": True}
    )
    assert_error(bad_body, 422, "validation_error")

    before = await _draft(client, eid)
    assert before["draft_version"] == 4
    assert [block["id"] for block in before["blocks"]] == ids

    reordered = await api_call(
        client,
        "PUT",
        order_url,
        if_match='"4"',
        json_body={"block_ids": [ids[2], ids[0], ids[1]]},
    )
    assert reordered.status_code == 200, reordered.text
    body = reordered.json()
    assert body["draft_version"] == 5
    assert [block["id"] for block in body["blocks"]] == [ids[2], ids[0], ids[1]]
    assert [block["position"] for block in body["blocks"]] == [0, 1, 2]
    assert [block["type"] for block in body["blocks"]] == ["poll", "welcome", "content"]
    rows = await _block_rows(app.state.engine, eid)
    assert [row["id"] for row in rows] == [ids[2], ids[0], ids[1]]
    assert [row["position"] for row in rows] == [0, 1, 2]
    assert sorted(row["position"] for row in rows) == [0, 1, 2]

    second = await api_call(
        client,
        "PUT",
        order_url,
        if_match=5,
        json_body={"block_ids": [ids[0], ids[2], ids[1]]},
    )
    assert second.status_code == 200, second.text
    assert second.json()["draft_version"] == 6
    assert [block["id"] for block in second.json()["blocks"]] == [ids[0], ids[2], ids[1]]
    assert [(row["id"], row["position"]) for row in await _block_rows(app.state.engine, eid)] == [
        (ids[0], 0),
        (ids[2], 1),
        (ids[1], 2),
    ]

    # Reordering one experience never reorders another.
    other_after = await _draft(client, other_exp["id"])
    assert other_after["draft_version"] == 2
    assert [block["position"] for block in other_after["blocks"]] == [0]


async def test_stale_edits_return_current_draft_for_every_block_mutation(
    client: AsyncClient,
) -> None:
    await signup(client)
    exp = await create_experience(client, title="Stale")
    eid = exp["id"]
    await _add_block(client, eid, version=1, block_type="welcome", config=WELCOME_CONFIG)
    draft = await _add_block(client, eid, version=2, block_type="content", config=CONTENT_CONFIG)
    ids = [block["id"] for block in draft["blocks"]]
    assert draft["draft_version"] == 3

    # Another tab/request renames the experience first.
    patched = await api_call(
        client,
        "PATCH",
        f"/api/v1/experiences/{eid}",
        if_match=3,
        json_body={"title": "Changed elsewhere"},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["draft_version"] == 4

    operations: list[tuple[str, str, dict[str, Any] | None]] = [
        (
            "POST",
            f"/api/v1/experiences/{eid}/blocks",
            {"type": "poll", "config": POLL_CONFIG},
        ),
        ("PATCH", f"/api/v1/blocks/{ids[0]}", {"config": {"title": "Stale edit", "body": ""}}),
        ("DELETE", f"/api/v1/blocks/{ids[1]}", None),
        (
            "PUT",
            f"/api/v1/experiences/{eid}/blocks/order",
            {"block_ids": [ids[1], ids[0]]},
        ),
        ("POST", f"/api/v1/experiences/{eid}/publish", None),
    ]
    for method, path, body in operations:
        response = await api_call(client, method, path, if_match=3, json_body=body)
        error = assert_error(response, 409, "stale_draft")
        current = error["details"]["current"]
        assert current["id"] == eid
        assert current["draft_version"] == 4
        assert current["title"] == "Changed elsewhere"
        assert [block["id"] for block in current["blocks"]] == ids
        assert current["blocks"][0]["config"] == {
            "title": "Welcome",
            "body": "Hello everyone",
        }
        assert current["blocks"][1]["config"] == CONTENT_CONFIG
        assert current["published_revision"] == 0
        assert current["published_snapshot"] is None

    final = await _draft(client, eid)
    assert final["draft_version"] == 4
    assert [block["id"] for block in final["blocks"]] == ids
    assert [block["position"] for block in final["blocks"]] == [0, 1]


async def test_block_routes_are_owner_scoped_and_hidden_when_deleted(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client, email="host-a@example.com")
    exp = await create_experience(client, title="Private blocks")
    eid = exp["id"]
    await _add_block(client, eid, version=1, block_type="welcome", config=WELCOME_CONFIG)
    draft = await _add_block(client, eid, version=2, block_type="poll", config=POLL_CONFIG)
    ids = [block["id"] for block in draft["blocks"]]

    other = await client_factory()
    await signup(other, email="host-b@example.com")
    other_headers = await csrf_headers(other)

    def other_with(version: str) -> dict[str, str]:
        return {**other_headers, "If-Match": version}

    add_foreign = await other.post(
        f"/api/v1/experiences/{eid}/blocks",
        json={"type": "content", "config": {}},
        headers=other_with("3"),
    )
    assert_error(add_foreign, 404, "not_found")
    patch_foreign = await other.patch(
        f"/api/v1/blocks/{ids[0]}",
        json={"config": {"title": "Hijack"}},
        headers=other_with("3"),
    )
    assert_error(patch_foreign, 404, "not_found")
    delete_foreign = await other.delete(f"/api/v1/blocks/{ids[1]}", headers=other_with("3"))
    assert_error(delete_foreign, 404, "not_found")
    reorder_foreign = await other.put(
        f"/api/v1/experiences/{eid}/blocks/order",
        json={"block_ids": [ids[1], ids[0]]},
        headers=other_with("3"),
    )
    assert_error(reorder_foreign, 404, "not_found")
    publish_foreign = await other.post(
        f"/api/v1/experiences/{eid}/publish", headers=other_with("3")
    )
    assert_error(publish_foreign, 404, "not_found")
    own_reorder_with_foreign_block = await other.put(
        f"/api/v1/experiences/{eid}/blocks/order",
        json={"block_ids": ids},
        headers=other_with("3"),
    )
    assert_error(own_reorder_with_foreign_block, 404, "not_found")

    # Unknown block/experience ids return the same 404 envelope.
    missing_block = str(uuid.uuid4())
    assert_error(
        await other.patch(
            f"/api/v1/blocks/{missing_block}",
            json={"config": {"title": "X"}},
            headers=other_with("1"),
        ),
        404,
        "not_found",
    )
    assert_error(
        await api_call(
            client,
            "PATCH",
            f"/api/v1/blocks/{missing_block}",
            if_match=3,
            json_body={"config": {"title": "X"}},
        ),
        404,
        "not_found",
    )
    missing_exp = str(uuid.uuid4())
    assert_error(
        await api_call(
            client,
            "POST",
            f"/api/v1/experiences/{missing_exp}/blocks",
            if_match=1,
            json_body={"type": "welcome", "config": {"title": "Hi"}},
        ),
        404,
        "not_found",
    )
    assert_error(
        await api_call(
            client,
            "PUT",
            f"/api/v1/experiences/{missing_exp}/blocks/order",
            if_match=1,
            json_body={"block_ids": []},
        ),
        404,
        "not_found",
    )
    assert_error(
        await api_call(client, "POST", f"/api/v1/experiences/{missing_exp}/publish", if_match=1),
        404,
        "not_found",
    )

    unchanged = await _draft(client, eid)
    assert unchanged["draft_version"] == 3
    assert [block["id"] for block in unchanged["blocks"]] == ids
    assert unchanged["blocks"][0]["config"] == {
        "title": "Welcome",
        "body": "Hello everyone",
    }
    assert unchanged["published_revision"] == 0
    assert unchanged["published_snapshot"] is None

    deleted = await client.delete(f"/api/v1/experiences/{eid}", headers=await csrf_headers(client))
    assert deleted.status_code == 200
    deleted_block_route = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{ids[0]}",
        if_match=3,
        json_body={"config": {"title": "After delete", "body": ""}},
    )
    assert_error(deleted_block_route, 404, "not_found")
    assert_error(
        await api_call(client, "DELETE", f"/api/v1/blocks/{ids[1]}", if_match=3),
        404,
        "not_found",
    )
    assert_error(
        await api_call(
            client,
            "PUT",
            f"/api/v1/experiences/{eid}/blocks/order",
            if_match=3,
            json_body={"block_ids": [ids[1], ids[0]]},
        ),
        404,
        "not_found",
    )
    assert_error(
        await api_call(
            client,
            "POST",
            f"/api/v1/experiences/{eid}/blocks",
            if_match=3,
            json_body={"type": "content", "config": {}},
        ),
        404,
        "not_found",
    )
    assert_error(
        await api_call(client, "POST", f"/api/v1/experiences/{eid}/publish", if_match=3),
        404,
        "not_found",
    )
    rows = await _block_rows(app.state.engine, eid)
    assert [row["id"] for row in rows] == ids
    assert [row["config"] for row in rows] == [
        {"title": "Welcome", "body": "Hello everyone"},
        POLL_CONFIG,
    ]


async def _second_session_for_same_host(client: AsyncClient, client_factory: Any) -> AsyncClient:
    """Return a second cookie jar logged into the same host account."""
    other = await client_factory()
    login = await post_json(
        other,
        "/api/v1/auth/login",
        {"email": "host@example.com", "password": DEFAULT_PASSWORD},
    )
    assert login.status_code == 200, login.text
    assert login.json()["email"] == "host@example.com"
    return other


async def test_concurrent_block_edits_with_same_if_match_exactly_one_wins(
    app: FastAPI,
    client: AsyncClient,
    client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await signup(client)
    other = await _second_session_for_same_host(client, client_factory)
    exp = await create_experience(client, title="Concurrent block edits")
    eid = exp["id"]
    draft = await _add_block(client, eid, version=1, block_type="welcome", config=WELCOME_CONFIG)
    block_id = draft["blocks"][0]["id"]
    version = draft["draft_version"]
    assert version == 2

    headers_a = await csrf_headers(client)
    headers_b = await csrf_headers(other)
    url = f"/api/v1/blocks/{block_id}"

    async def edit(api: AsyncClient, csrf: dict[str, str], title: str) -> Response:
        return await api.patch(
            url,
            json={"config": {"title": title, "body": f"from {title}"}},
            headers={**csrf, "If-Match": str(version)},
        )

    # Test-only instrumentation makes the overlap deterministic instead of relying
    # on asyncio.gather timing. Request A is paused inside its write transaction
    # after passing the version check and before its conditional update, holding
    # SQLite's IMMEDIATE write lock. Request B, carrying the same If-Match, is then
    # started and must genuinely contend for the write transaction rather than run
    # after A has already returned.
    real_write_tx = experiences_service.write_tx
    real_bump_experience = experiences_service._bump_experience
    first_inside_write = asyncio.Event()
    second_at_write = asyncio.Event()
    release_first_write = asyncio.Event()
    write_attempts = 0
    first_paused = False

    async def tracked_write_tx(engine: AsyncEngine, work: Any, **kwargs: Any) -> Any:
        nonlocal write_attempts
        write_attempts += 1
        if write_attempts == 2:
            second_at_write.set()
        return await real_write_tx(engine, work, **kwargs)

    async def gated_bump_experience(conn: Any, **kwargs: Any) -> None:
        nonlocal first_paused
        if not first_paused:
            first_paused = True
            first_inside_write.set()
            await release_first_write.wait()
        await real_bump_experience(conn, **kwargs)

    monkeypatch.setattr(experiences_service, "write_tx", tracked_write_tx)
    monkeypatch.setattr(experiences_service, "_bump_experience", gated_bump_experience)

    first_task = asyncio.create_task(edit(client, headers_a, "Tab A"))
    second_task: asyncio.Task[Response] | None = None
    second_blocked_while_first_held_lock = False
    try:
        await asyncio.wait_for(first_inside_write.wait(), timeout=5)
        assert not first_task.done()
        second_task = asyncio.create_task(edit(other, headers_b, "Tab B"))
        await asyncio.wait_for(second_at_write.wait(), timeout=5)
        # B has reached write_tx and must stay pending while A holds the lock.
        await asyncio.sleep(0.1)
        second_blocked_while_first_held_lock = not second_task.done()
    finally:
        release_first_write.set()
    first = await first_task
    assert second_task is not None
    second = await second_task
    assert second_blocked_while_first_held_lock, "second write did not contend for the lock"

    # Both requests carried the same If-Match; A acquired the lock first and wins,
    # while B waits for A to commit, then fails the stale-version check.
    assert first.request.headers["if-match"] == str(version)
    assert second.request.headers["if-match"] == str(version)
    assert first.status_code == 200, first.text
    assert second.status_code == 409, second.text

    winner = first.json()
    error = assert_error(second, 409, "stale_draft")
    winning_config = {"title": "Tab A", "body": "from Tab A"}
    assert winner["blocks"][0]["config"] == winning_config
    assert winner["draft_version"] == version + 1
    assert winner["published_revision"] == 0

    # The conflict payload and final stored draft both reflect the single winner.
    assert error["details"]["current"]["draft_version"] == version + 1
    assert error["details"]["current"]["blocks"][0]["config"] == winning_config
    final = await _draft(client, eid)
    assert final["draft_version"] == version + 1
    assert final["blocks"][0]["config"] == winning_config
    rows = await _block_rows(app.state.engine, eid)
    assert rows[0]["config"] == winning_config


async def test_publish_snapshots_draft_and_later_edits_leave_snapshot_unchanged(
    app: FastAPI, client: AsyncClient
) -> None:
    await signup(client)
    exp = await create_experience(client, title="Publish me", description="Snapshot test")
    eid = exp["id"]

    empty_publish = await api_call(client, "POST", f"/api/v1/experiences/{eid}/publish", if_match=1)
    error = assert_error(empty_publish, 422, "validation_error")
    assert error["details"]["errors"]
    assert (await _draft(client, eid))["draft_version"] == 1

    await _add_block(client, eid, version=1, block_type="welcome", config=WELCOME_CONFIG)
    await _add_block(client, eid, version=2, block_type="content", config=CONTENT_CONFIG)
    draft = await _add_block(client, eid, version=3, block_type="poll", config=POLL_CONFIG)
    ids = [block["id"] for block in draft["blocks"]]

    missing = await api_call(client, "POST", f"/api/v1/experiences/{eid}/publish")
    assert_error(missing, 400, "invalid_if_match")
    stale = await api_call(client, "POST", f"/api/v1/experiences/{eid}/publish", if_match=3)
    error = assert_error(stale, 409, "stale_draft")
    assert error["details"]["current"]["draft_version"] == 4
    assert error["details"]["current"]["published_snapshot"] is None

    published_response = await api_call(
        client, "POST", f"/api/v1/experiences/{eid}/publish", if_match=4
    )
    assert published_response.status_code == 200, published_response.text
    published = published_response.json()
    assert published["draft_version"] == 5
    assert published["published_revision"] == 1
    assert published["published_at"] is not None
    expected_snapshot = {
        "title": "Publish me",
        "description": "Snapshot test",
        "blocks": [
            {
                "id": ids[0],
                "type": "welcome",
                "position": 0,
                "config": WELCOME_CONFIG,
            },
            {
                "id": ids[1],
                "type": "content",
                "position": 1,
                "config": CONTENT_CONFIG,
            },
            {
                "id": ids[2],
                "type": "poll",
                "position": 2,
                "config": POLL_CONFIG,
            },
        ],
    }
    assert published["published_snapshot"] == expected_snapshot
    row = await _experience_row(app.state.engine, eid)
    assert row["published_snapshot"] == expected_snapshot
    assert row["published_revision"] == 1
    published_at = published["published_at"]
    assert row["published_at"] == published_at

    # Later draft edits: rename/describe, edit a block, add, reorder and delete a block.
    renamed = await api_call(
        client,
        "PATCH",
        f"/api/v1/experiences/{eid}",
        if_match=5,
        json_body={"title": "Publish me v2", "description": "Changed draft"},
    )
    assert renamed.status_code == 200 and renamed.json()["draft_version"] == 6
    edited_poll = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{ids[2]}",
        if_match=6,
        json_body={"config": {"question": "Changed question", "options": ["Maybe", "Yes"]}},
    )
    assert edited_poll.status_code == 200 and edited_poll.json()["draft_version"] == 7
    added = await _add_block(
        client,
        eid,
        version=7,
        block_type="content",
        config={"title": "Extra", "body": "Added later"},
    )
    extra_id = added["blocks"][-1]["id"]
    reordered = await api_call(
        client,
        "PUT",
        f"/api/v1/experiences/{eid}/blocks/order",
        if_match=8,
        json_body={"block_ids": [extra_id, ids[1], ids[0], ids[2]]},
    )
    assert reordered.status_code == 200 and reordered.json()["draft_version"] == 9
    removed = await api_call(client, "DELETE", f"/api/v1/blocks/{ids[1]}", if_match=9)
    assert removed.status_code == 200 and removed.json()["draft_version"] == 10

    after = await _draft(client, eid)
    assert after["draft_version"] == 10
    assert after["title"] == "Publish me v2"
    assert [block["id"] for block in after["blocks"]] == [extra_id, ids[0], ids[2]]
    assert after["published_revision"] == 1
    assert after["published_at"] == published_at
    assert after["published_snapshot"] == expected_snapshot
    row = await _experience_row(app.state.engine, eid)
    assert row["published_snapshot"] == expected_snapshot
    assert row["published_revision"] == 1
    assert row["published_at"] == published_at

    # Republishing replaces the snapshot at the next revision for future sessions.
    republished_response = await api_call(
        client, "POST", f"/api/v1/experiences/{eid}/publish", if_match=10
    )
    assert republished_response.status_code == 200, republished_response.text
    republished = republished_response.json()
    assert republished["draft_version"] == 11
    assert republished["published_revision"] == 2
    assert republished["published_at"] >= published_at
    snapshot2 = republished["published_snapshot"]
    assert snapshot2["title"] == "Publish me v2"
    assert snapshot2["description"] == "Changed draft"
    assert [block["id"] for block in snapshot2["blocks"]] == [extra_id, ids[0], ids[2]]
    assert [block["position"] for block in snapshot2["blocks"]] == [0, 1, 2]
    assert snapshot2["blocks"][0]["type"] == "content"
    assert snapshot2["blocks"][0]["config"] == {
        "title": "Extra",
        "body": "Added later",
        "image_url": None,
    }
    assert snapshot2["blocks"][1]["config"] == WELCOME_CONFIG
    assert snapshot2["blocks"][2]["config"] == {
        "question": "Changed question",
        "options": ["Maybe", "Yes"],
    }
    row = await _experience_row(app.state.engine, eid)
    assert row["published_snapshot"] == snapshot2
    assert row["published_revision"] == 2


async def test_publish_rejects_corrupt_stored_block_config(
    app: FastAPI, client: AsyncClient
) -> None:
    await signup(client)
    exp = await create_experience(client, title="Corrupt")
    eid = exp["id"]
    draft = await _add_block(client, eid, version=1, block_type="poll", config=POLL_CONFIG)
    block_id = draft["blocks"][0]["id"]

    async def corrupt(conn: Any) -> None:
        await conn.execute(
            text("UPDATE experience_blocks SET config = :config WHERE id = :id"),
            {
                "config": json.dumps({"question": "", "options": ["Only one"]}),
                "id": block_id,
            },
        )

    await write_tx(app.state.engine, corrupt)
    response = await api_call(client, "POST", f"/api/v1/experiences/{eid}/publish", if_match=2)
    error = assert_error(response, 422, "validation_error")
    locs = _error_locs(error)
    assert ["body", "blocks", 0, "config", "question"] in locs
    assert any(loc[-1] == "options" for loc in locs)

    after = await _draft(client, eid)
    assert after["draft_version"] == 2
    assert after["published_revision"] == 0
    assert after["published_at"] is None
    assert after["published_snapshot"] is None


async def test_block_and_publish_mutations_require_csrf(client: AsyncClient) -> None:
    await signup(client)
    exp = await create_experience(client, title="CSRF blocks")
    eid = exp["id"]
    draft = await _add_block(client, eid, version=1, block_type="welcome", config=WELCOME_CONFIG)
    block_id = draft["blocks"][0]["id"]

    cases: list[tuple[str, str, dict[str, Any] | None]] = [
        (
            "POST",
            f"/api/v1/experiences/{eid}/blocks",
            {"type": "content", "config": {}},
        ),
        ("PATCH", f"/api/v1/blocks/{block_id}", {"config": {"title": "No CSRF", "body": ""}}),
        ("DELETE", f"/api/v1/blocks/{block_id}", None),
        (
            "PUT",
            f"/api/v1/experiences/{eid}/blocks/order",
            {"block_ids": [block_id]},
        ),
        ("POST", f"/api/v1/experiences/{eid}/publish", None),
    ]
    for method, path, body in cases:
        response: Response
        if body is None:
            response = await client.request(method, path, headers={"If-Match": "2"})
        else:
            response = await client.request(method, path, json=body, headers={"If-Match": "2"})
        assert_error(response, 403, "csrf_failed")

    unchanged = await _draft(client, eid)
    assert unchanged["draft_version"] == 2
    assert [block["id"] for block in unchanged["blocks"]] == [block_id]
    assert unchanged["blocks"][0]["config"] == {
        "title": "Welcome",
        "body": "Hello everyone",
    }
    assert unchanged["published_revision"] == 0
    assert unchanged["published_snapshot"] is None


async def test_emoji_battle_config_validation_and_publish_snapshot(
    client: AsyncClient,
) -> None:
    await signup(client)
    exp = await create_experience(client, title="Battle test")
    eid = exp["id"]

    added = await add_block(
        client,
        eid,
        if_match=1,
        block_type="emoji_battle",
        config={"title": "  Fire vs Water  ", "emojis": [" \U0001f525 ", "\U0001f4a7"]},
    )
    assert added.status_code == 201, added.text
    draft = added.json()
    assert draft["draft_version"] == 2
    battle = draft["blocks"][0]
    assert battle["type"] == "emoji_battle"
    assert battle["config"] == {"title": "Fire vs Water", "emojis": ["\U0001f525", "\U0001f4a7"]}

    # Minimal config: optional title defaults to empty, emojis are required.
    draft = await _add_block(
        client,
        eid,
        version=2,
        block_type="emoji_battle",
        config={"emojis": ["\u26a1", "\U0001f30a"]},
    )
    assert draft["blocks"][1]["config"] == {"title": "", "emojis": ["\u26a1", "\U0001f30a"]}

    invalid_cases: list[dict[str, Any]] = [
        {},
        {"emojis": ["\U0001f525"]},
        {"emojis": ["\U0001f525", "\U0001f4a7", "\u26a1"]},
        {"emojis": ["\U0001f525", "\U0001f525"]},
        {"emojis": ["\U0001f525", "   "]},
        {"emojis": ["\U0001f525", 2]},
        {"emojis": ["\U0001f525", "x" * 17]},
        {"emojis": ["\U0001f525", "a\nb"]},
        {"emojis": "fire,water"},
        {"title": "t" * 81, "emojis": ["\U0001f525", "\U0001f4a7"]},
        {"emojis": ["\U0001f525", "\U0001f4a7"], "extra": True},
    ]
    for config in invalid_cases:
        response = await add_block(
            client, eid, if_match=3, block_type="emoji_battle", config=config
        )
        error = assert_error(response, 422, "validation_error")
        assert error["details"]["errors"], config

    # Publish freezes the normalized emoji_battle config into the snapshot.
    published = await api_call(client, "POST", f"/api/v1/experiences/{eid}/publish", if_match=3)
    assert published.status_code == 200, published.text
    snapshot = published.json()["published_snapshot"]
    assert snapshot["blocks"][0]["type"] == "emoji_battle"
    assert snapshot["blocks"][0]["config"] == {
        "title": "Fire vs Water",
        "emojis": ["\U0001f525", "\U0001f4a7"],
    }
    assert snapshot["blocks"][1]["config"] == {"title": "", "emojis": ["\u26a1", "\U0001f30a"]}

    # Later draft edits never change the published snapshot.
    battle_id = draft["blocks"][0]["id"]
    edited = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{battle_id}",
        if_match=4,
        json_body={"config": {"title": "Changed", "emojis": ["\u2600", "\u2601"]}},
    )
    assert edited.status_code == 200, edited.text
    current = await _draft(client, eid)
    assert current["published_snapshot"]["blocks"][0]["config"] == {
        "title": "Fire vs Water",
        "emojis": ["\U0001f525", "\U0001f4a7"],
    }
