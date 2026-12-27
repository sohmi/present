"""M3 API tests for session launch, projections, control actions and delete guard."""

from __future__ import annotations

from typing import Any

from app.modules.sessions.join_codes import JOIN_CODE_ALPHABET, JOIN_CODE_LENGTH
from httpx import AsyncClient

from tests.helpers import (
    CONTENT_CONFIG,
    DEFAULT_BLOCKS,
    POLL_CONFIG,
    WELCOME_CONFIG,
    api_call,
    assert_error,
    create_published_experience,
    csrf_headers,
    launch_session,
    post_json,
    signup,
)


def _blocks_by_type(session: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {block["type"]: block for block in session["blocks"]}


async def control(client: AsyncClient, session_id: str, action: str) -> dict[str, Any]:
    response = await post_json(client, f"/api/v1/sessions/{session_id}/control", {"action": action})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def test_launch_copies_published_snapshot_and_returns_host_state(client: AsyncClient) -> None:
    await signup(client)
    published = await create_published_experience(client)
    snapshot = published["published_snapshot"]

    session = await launch_session(client, published["id"])

    assert session["experience_id"] == published["id"]
    assert session["experience_title"] == "Team Warmup"
    assert session["published_revision"] == 1
    assert session["status"] == "lobby"
    assert session["current_block_id"] is None
    assert session["revision"] == 0
    assert session["participant_count"] == 0
    assert session["connected_count"] == 0
    assert session["participants"] == []
    join_code = session["join_code"]
    assert len(join_code) == JOIN_CODE_LENGTH
    assert all(ch in JOIN_CODE_ALPHABET for ch in join_code)
    assert session["join_url"] == f"http://localhost:5173/s/{join_code}"

    assert [block["id"] for block in session["blocks"]] == [
        block["id"] for block in snapshot["blocks"]
    ]
    assert [block["position"] for block in session["blocks"]] == [0, 1, 2]
    assert [block["type"] for block in session["blocks"]] == ["welcome", "content", "poll"]
    assert all(block["state"] == "pending" for block in session["blocks"])
    assert [block["config"] for block in session["blocks"]] == [
        {"title": "Welcome", "body": "Hello there"},
        {"title": "Agenda", "body": "What we will do", "image_url": None},
        {"question": "Which colour?", "options": ["Coral", "Green", "Blue"]},
    ]
    poll_id = _blocks_by_type(session)["poll"]["id"]
    assert session["poll_stats"] == {
        poll_id: {
            "submission_count": 0,
            "tally": {"counts": {"Coral": 0, "Green": 0, "Blue": 0}, "total": 0},
        }
    }


async def test_launch_requires_published_non_deleted_owned_experience(
    client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    draft = await post_json(client, "/api/v1/experiences", {"title": "Draft only"})
    assert draft.status_code == 201
    experience_id = draft.json()["id"]

    unpublished = await post_json(client, "/api/v1/sessions", {"experience_id": experience_id})
    assert_error(unpublished, 409, "not_published")

    published = await create_published_experience(client)
    other = await client_factory()
    await signup(other, email="other@example.com")
    cross_tenant = await post_json(other, "/api/v1/sessions", {"experience_id": published["id"]})
    assert_error(cross_tenant, 404, "not_found")

    deleted = await api_call(client, "DELETE", f"/api/v1/experiences/{published['id']}")
    assert deleted.status_code == 200, deleted.text
    gone = await post_json(client, "/api/v1/sessions", {"experience_id": published["id"]})
    assert_error(gone, 404, "not_found")

    anonymous = await client_factory()
    unauth = await post_json(anonymous, "/api/v1/sessions", {"experience_id": published["id"]})
    assert_error(unauth, 401, "unauthenticated")

    extra = await post_json(
        client, "/api/v1/sessions", {"experience_id": published["id"], "extra": True}
    )
    assert_error(extra, 422, "validation_error")


async def test_launch_twice_list_filter_present_and_ownership(
    client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    first = await launch_session(client, published["id"])
    second = await launch_session(client, published["id"])

    assert first["session_id"] != second["session_id"]
    assert first["join_code"] != second["join_code"]
    assert [b["id"] for b in first["blocks"]] == [b["id"] for b in second["blocks"]]

    listed = await client.get("/api/v1/sessions")
    assert listed.status_code == 200
    sessions = listed.json()["sessions"]
    assert [item["id"] for item in sessions] == [second["session_id"], first["session_id"]]
    assert all(item["experience_title"] == "Team Warmup" for item in sessions)
    assert all("blocks" not in item for item in sessions)
    assert sessions[0]["created_at"] >= sessions[1]["created_at"]

    assert (await client.get("/api/v1/sessions?status=lobby")).json()["sessions"] == sessions
    assert (await client.get("/api/v1/sessions?status=live")).json() == {"sessions": []}
    invalid_filter = await client.get("/api/v1/sessions?status=bogus")
    assert_error(invalid_filter, 422, "validation_error")

    detail = await client.get(f"/api/v1/sessions/{first['session_id']}")
    assert detail.status_code == 200
    assert detail.json()["session_id"] == first["session_id"]

    present = await client.get(f"/api/v1/sessions/{first['session_id']}/present")
    assert present.status_code == 200
    assert present.json() == {
        "session_id": first["session_id"],
        "join_code": first["join_code"],
        "join_url": first["join_url"],
        "participant_count": 0,
    }

    other = await client_factory()
    await signup(other, email="other@example.com")
    assert (await other.get("/api/v1/sessions")).json() == {"sessions": []}
    assert_error(await other.get(f"/api/v1/sessions/{first['session_id']}"), 404, "not_found")
    assert_error(
        await other.get(f"/api/v1/sessions/{first['session_id']}/present"), 404, "not_found"
    )
    assert_error(
        await post_json(
            other, f"/api/v1/sessions/{first['session_id']}/control", {"action": "next"}
        ),
        404,
        "not_found",
    )

    anonymous = await client_factory()
    assert_error(await anonymous.get("/api/v1/sessions"), 401, "unauthenticated")
    assert_error(
        await anonymous.get(f"/api/v1/sessions/{first['session_id']}"), 401, "unauthenticated"
    )
    assert_error(
        await post_json(
            anonymous, f"/api/v1/sessions/{first['session_id']}/control", {"action": "next"}
        ),
        401,
        "unauthenticated",
    )
    assert_error(
        await post_json(anonymous, "/api/v1/sessions", {"experience_id": published["id"]}),
        401,
        "unauthenticated",
    )


async def test_control_lobby_to_live_pending_poll_open_close_reveal_pause_end(
    client: AsyncClient,
) -> None:
    await signup(client)
    published = await create_published_experience(
        client,
        blocks=[
            ("welcome", WELCOME_CONFIG),
            ("poll", POLL_CONFIG),
            ("content", CONTENT_CONFIG),
        ],
    )
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    blocks = _blocks_by_type(session)
    welcome_id = blocks["welcome"]["id"]
    content_id = blocks["content"]["id"]
    poll_id = blocks["poll"]["id"]

    async def expect_error(action: str, code: str, expected_status: int = 409) -> None:
        response = await post_json(
            client, f"/api/v1/sessions/{session_id}/control", {"action": action}
        )
        assert_error(response, expected_status, code)

    # Lobby: only next and end are allowed.
    for action in ("previous", "open", "close", "reveal", "pause", "resume"):
        await expect_error(action, "invalid_action")
    unknown = await post_json(
        client, f"/api/v1/sessions/{session_id}/control", {"action": "teleport"}
    )
    assert_error(unknown, 422, "validation_error")
    assert (await client.get(f"/api/v1/sessions/{session_id}")).json()["revision"] == 0

    started = await control(client, session_id, "next")
    assert started["status"] == "live"
    assert started["revision"] == 1
    assert started["current_block_id"] == welcome_id
    assert {b["id"]: b["state"] for b in started["blocks"]} == {
        welcome_id: "open",
        content_id: "pending",
        poll_id: "pending",
    }

    # Display block rejects open/close/reveal.
    for action in ("open", "close", "reveal"):
        await expect_error(action, "invalid_action")

    arrived = await control(client, session_id, "next")
    assert arrived["revision"] == 2
    assert arrived["current_block_id"] == poll_id
    assert {b["id"]: b["state"] for b in arrived["blocks"]} == {
        welcome_id: "closed",
        content_id: "pending",
        poll_id: "pending",
    }
    # Pending poll rejects close/reveal.
    await expect_error("close", "block_not_open")
    await expect_error("reveal", "block_not_open")
    # Failed actions do not bump revision.
    assert (await client.get(f"/api/v1/sessions/{session_id}")).json()["revision"] == 2

    opened = await control(client, session_id, "open")
    assert opened["revision"] == 3
    assert _blocks_by_type(opened)["poll"]["state"] == "open"
    await expect_error("open", "already_open")

    closed = await control(client, session_id, "close")
    assert closed["revision"] == 4
    assert _blocks_by_type(closed)["poll"]["state"] == "closed"
    await expect_error("close", "invalid_action")

    reopened = await control(client, session_id, "open")
    assert reopened["revision"] == 5
    assert _blocks_by_type(reopened)["poll"]["state"] == "open"
    assert reopened["poll_stats"][poll_id]["submission_count"] == 0

    revealed = await control(client, session_id, "reveal")
    assert revealed["revision"] == 6
    assert _blocks_by_type(revealed)["poll"]["state"] == "revealed"
    await expect_error("open", "cannot_reopen_revealed")
    await expect_error("reveal", "already_revealed")
    await expect_error("close", "invalid_action")

    advanced = await control(client, session_id, "next")
    assert advanced["revision"] == 7
    assert advanced["current_block_id"] == content_id
    assert {b["id"]: b["state"] for b in advanced["blocks"]} == {
        welcome_id: "closed",
        content_id: "open",
        poll_id: "revealed",
    }
    with_next = await post_json(
        client, f"/api/v1/sessions/{session_id}/control", {"action": "next"}
    )
    assert_error(with_next, 409, "no_next_block")

    back_to_poll = await control(client, session_id, "previous")
    assert back_to_poll["current_block_id"] == poll_id
    assert _blocks_by_type(back_to_poll)["poll"]["state"] == "revealed"
    assert _blocks_by_type(back_to_poll)["content"]["state"] == "closed"

    back_to_welcome = await control(client, session_id, "previous")
    assert back_to_welcome["current_block_id"] == welcome_id
    # A previously visited (closed) block keeps its state on re-entry.
    assert _blocks_by_type(back_to_welcome)["welcome"]["state"] == "closed"
    assert _blocks_by_type(back_to_welcome)["poll"]["state"] == "revealed"
    with_previous = await post_json(
        client, f"/api/v1/sessions/{session_id}/control", {"action": "previous"}
    )
    assert_error(with_previous, 409, "no_previous_block")

    at_poll = await control(client, session_id, "next")
    at_content = await control(client, session_id, "next")
    assert at_poll["current_block_id"] == poll_id
    assert _blocks_by_type(at_poll)["poll"]["state"] == "revealed"
    assert at_content["current_block_id"] == content_id
    assert _blocks_by_type(at_content)["poll"]["state"] == "revealed"
    # Content was closed when left, so returning to it keeps it closed.
    assert _blocks_by_type(at_content)["content"]["state"] == "closed"
    assert at_content["revision"] == 11

    paused = await control(client, session_id, "pause")
    assert paused["status"] == "paused"
    assert paused["revision"] == 12
    assert paused["current_block_id"] == content_id
    for action in ("next", "previous", "open", "close", "reveal", "pause"):
        await expect_error(action, "invalid_action")
    assert (await client.get(f"/api/v1/sessions/{session_id}")).json()["revision"] == 12

    resumed = await control(client, session_id, "resume")
    assert resumed["status"] == "live"
    assert resumed["revision"] == 13
    assert {b["id"]: b["state"] for b in resumed["blocks"]} == {
        welcome_id: "closed",
        content_id: "closed",
        poll_id: "revealed",
    }

    ended = await control(client, session_id, "end")
    assert ended["status"] == "ended"
    assert ended["revision"] == 14
    assert ended["current_block_id"] == content_id
    assert {b["id"]: b["state"] for b in ended["blocks"]} == {
        welcome_id: "closed",
        content_id: "closed",
        poll_id: "revealed",
    }
    for action in ("next", "previous", "open", "close", "reveal", "pause", "resume", "end"):
        await expect_error(action, "session_ended")
    assert (await client.get(f"/api/v1/sessions/{session_id}")).json()["revision"] == 14

    listed = (await client.get("/api/v1/sessions?status=ended")).json()["sessions"]
    assert [item["id"] for item in listed] == [session_id]
    assert listed[0]["started_at"] is not None
    assert listed[0]["ended_at"] is not None


async def test_navigation_never_reopens_closed_poll_and_skipped_pending_stays_pending(
    client: AsyncClient,
) -> None:
    await signup(client)
    published = await create_published_experience(
        client,
        blocks=[
            ("poll", {"question": "First poll?", "options": ["Yes", "No"]}),
            ("content", {"title": "Middle", "body": "Info"}),
            ("poll", {"question": "Second poll?", "options": ["A", "B"]}),
        ],
    )
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    first_poll, content, second_poll = [b["id"] for b in session["blocks"]]

    def states(payload: dict[str, Any]) -> dict[str, str]:
        return {b["id"]: b["state"] for b in payload["blocks"]}

    # next from lobby to a pending poll keeps it pending (stays pending until open).
    arrived = await control(client, session_id, "next")
    assert arrived["current_block_id"] == first_poll
    assert states(arrived) == {
        first_poll: "pending",
        content: "pending",
        second_poll: "pending",
    }

    # Skipping the pending poll leaves it pending, and moving back leaves it pending.
    skipped = await control(client, session_id, "next")
    assert skipped["current_block_id"] == content
    assert states(skipped) == {
        first_poll: "pending",
        content: "open",
        second_poll: "pending",
    }
    back = await control(client, session_id, "previous")
    assert back["current_block_id"] == first_poll
    assert states(back) == {
        first_poll: "pending",
        content: "closed",
        second_poll: "pending",
    }
    assert (
        assert_error(
            await post_json(client, f"/api/v1/sessions/{session_id}/control", {"action": "close"}),
            409,
            "block_not_open",
        )["code"]
        == "block_not_open"
    )

    opened = await control(client, session_id, "open")
    assert states(opened)[first_poll] == "open"
    closed = await control(client, session_id, "close")
    assert states(closed)[first_poll] == "closed"

    moved = await control(client, session_id, "next")
    assert moved["current_block_id"] == content
    # Content was visited and closed, so re-entering keeps it closed.
    assert states(moved) == {
        first_poll: "closed",
        content: "closed",
        second_poll: "pending",
    }
    # Moving back to a closed poll does NOT reopen voting.
    returned = await control(client, session_id, "previous")
    assert returned["current_block_id"] == first_poll
    assert states(returned) == {
        first_poll: "closed",
        content: "closed",
        second_poll: "pending",
    }
    # Deliberate Reopen poll.
    reopened = await control(client, session_id, "open")
    assert states(reopened)[first_poll] == "open"
    revealed = await control(client, session_id, "reveal")
    assert states(revealed)[first_poll] == "revealed"


async def test_ending_from_lobby_is_allowed_and_preserves_state(client: AsyncClient) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    ended = await control(client, session["session_id"], "end")
    assert ended["status"] == "ended"
    assert ended["current_block_id"] is None
    assert ended["revision"] == 1
    assert all(b["state"] == "pending" for b in ended["blocks"])
    listed = (await client.get("/api/v1/sessions")).json()["sessions"]
    assert listed[0]["started_at"] is None
    assert listed[0]["ended_at"] is not None


async def test_draft_edits_and_republish_do_not_change_existing_session(
    client: AsyncClient,
) -> None:
    await signup(client)
    published_v1 = await create_published_experience(client)
    experience_id = published_v1["id"]
    original_blocks = published_v1["blocks"]
    original_snapshot_blocks = published_v1["published_snapshot"]["blocks"]
    first_session = await launch_session(client, experience_id)

    # Edit the draft title and first block; add a new block; publish revision 2.
    patched = await api_call(
        client,
        "PATCH",
        f"/api/v1/experiences/{experience_id}",
        if_match=published_v1["draft_version"],
        json_body={"title": "Renamed Warmup"},
    )
    assert patched.status_code == 200, patched.text
    draft = patched.json()
    welcome_id = original_blocks[0]["id"]
    edited_block = await api_call(
        client,
        "PATCH",
        f"/api/v1/blocks/{welcome_id}",
        if_match=draft["draft_version"],
        json_body={"config": {"title": "Changed Welcome", "body": "Changed body"}},
    )
    assert edited_block.status_code == 200, edited_block.text
    draft = edited_block.json()
    added = await api_call(
        client,
        "POST",
        f"/api/v1/experiences/{experience_id}/blocks",
        if_match=draft["draft_version"],
        json_body={"type": "content", "config": {"title": "Extra", "body": "Extra body"}},
    )
    assert added.status_code == 201, added.text
    draft = added.json()
    published_v2 = await api_call(
        client,
        "POST",
        f"/api/v1/experiences/{experience_id}/publish",
        if_match=draft["draft_version"],
    )
    assert published_v2.status_code == 200, published_v2.text
    assert published_v2.json()["published_revision"] == 2

    # The existing session keeps its own copied blocks and stored metadata.
    existing = (await client.get(f"/api/v1/sessions/{first_session['session_id']}")).json()
    assert existing["experience_title"] == "Team Warmup"
    assert existing["published_revision"] == 1
    assert existing["blocks"] == first_session["blocks"]
    assert [b["id"] for b in existing["blocks"]] == [b["id"] for b in original_snapshot_blocks]
    assert existing["blocks"][0]["config"] == {"title": "Welcome", "body": "Hello there"}
    assert len(existing["blocks"]) == 3

    # A new session copies the republished snapshot at revision 2.
    second_session = await launch_session(client, experience_id)
    assert second_session["experience_title"] == "Renamed Warmup"
    assert second_session["published_revision"] == 2
    assert len(second_session["blocks"]) == 4
    assert second_session["blocks"][0]["id"] == welcome_id
    assert second_session["blocks"][0]["config"] == {
        "title": "Changed Welcome",
        "body": "Changed body",
    }
    assert second_session["blocks"][3]["config"]["title"] == "Extra"
    assert [b["position"] for b in second_session["blocks"]] == [0, 1, 2, 3]
    assert all(b["state"] == "pending" for b in second_session["blocks"])


async def test_delete_blocked_while_session_active_and_ended_session_survives_delete(
    client: AsyncClient,
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    experience_id = published["id"]
    session = await launch_session(client, experience_id)
    session_id = session["session_id"]

    async def delete_experience() -> Any:
        headers = await csrf_headers(client)
        return await client.delete(f"/api/v1/experiences/{experience_id}", headers=headers)

    blocked_lobby = await delete_experience()
    assert_error(blocked_lobby, 409, "active_session_exists")

    await control(client, session_id, "next")
    blocked_live = await delete_experience()
    assert_error(blocked_live, 409, "active_session_exists")

    await control(client, session_id, "pause")
    blocked_paused = await delete_experience()
    assert_error(blocked_paused, 409, "active_session_exists")

    await control(client, session_id, "end")
    allowed = await delete_experience()
    assert allowed.status_code == 200, allowed.text

    # Deleted experience is gone from the dashboard and cannot be fetched/launched.
    assert (await client.get("/api/v1/experiences")).json()["experiences"] == []
    assert_error(await client.get(f"/api/v1/experiences/{experience_id}"), 404, "not_found")
    assert_error(
        await post_json(client, "/api/v1/sessions", {"experience_id": experience_id}),
        404,
        "not_found",
    )

    # The ended session stays listed with its stored title, blocks and states.
    listed = (await client.get("/api/v1/sessions")).json()["sessions"]
    assert [item["id"] for item in listed] == [session_id]
    assert listed[0]["experience_title"] == "Team Warmup"
    assert listed[0]["status"] == "ended"

    detail = await client.get(f"/api/v1/sessions/{session_id}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["experience_title"] == "Team Warmup"
    assert body["status"] == "ended"
    assert len(body["blocks"]) == len(DEFAULT_BLOCKS)
    assert _blocks_by_type(body)["welcome"]["config"] == WELCOME_CONFIG
    assert _blocks_by_type(body)["content"]["config"] == CONTENT_CONFIG
    assert _blocks_by_type(body)["poll"]["config"] == POLL_CONFIG
    assert body["revision"] == 3


async def test_control_requires_csrf(client: AsyncClient) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])

    no_csrf = await client.post(
        f"/api/v1/sessions/{session['session_id']}/control", json={"action": "next"}
    )
    assert_error(no_csrf, 403, "csrf_failed")

    no_csrf_launch = await client.post("/api/v1/sessions", json={"experience_id": published["id"]})
    assert_error(no_csrf_launch, 403, "csrf_failed")
