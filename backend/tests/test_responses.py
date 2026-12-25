"""M4 step 1 API tests for participant poll responses, idempotency and tallies."""

from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any

from app.db import read_tx
from app.schema import responses, sessions
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import func, select

from tests.conftest import LiveServer
from tests.helpers import (
    CONTENT_CONFIG,
    POLL_CONFIG,
    WELCOME_CONFIG,
    assert_error,
    client_cookies,
    create_published_experience,
    launch_session,
    open_ws,
    post_json,
    recv_json,
    recv_until,
    signup,
)

VOTE_BLOCKS = [
    ("welcome", WELCOME_CONFIG),
    ("poll", POLL_CONFIG),
    ("content", CONTENT_CONFIG),
]
OPTIONS = ["Coral", "Green", "Blue"]


def _blocks_by_type(session: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {block["type"]: block for block in session["blocks"]}


async def _setup_session(
    client: AsyncClient,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    await signup(client)
    published = await create_published_experience(client, blocks=VOTE_BLOCKS)
    session: dict[str, Any] = await launch_session(client, published["id"])
    return session, _blocks_by_type(session)


async def _join(participant: AsyncClient, code: str, display_name: str) -> dict[str, Any]:
    response = await post_json(
        participant,
        "/api/v1/join",
        {"code": code, "display_name": display_name},
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def _control(host: AsyncClient, session_id: str, action: str) -> dict[str, Any]:
    response = await post_json(host, f"/api/v1/sessions/{session_id}/control", {"action": action})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def _advance_to_poll(host: AsyncClient, session_id: str) -> dict[str, Any]:
    await _control(host, session_id, "next")  # welcome opens
    return await _control(host, session_id, "next")  # poll arrives pending


async def _submit(participant: AsyncClient, block_id: str, answer: Any, key: str) -> Any:
    return await post_json(
        participant,
        "/api/v1/participant/responses",
        {"block_id": block_id, "answer": answer, "idempotency_key": key},
    )


async def _response_rows(app: FastAPI, session_id: str) -> list[dict[str, Any]]:
    async def work(conn: Any) -> list[dict[str, Any]]:
        result = await conn.execute(
            select(responses)
            .where(responses.c.session_id == session_id)
            .order_by(responses.c.id.asc())
        )
        return [dict(row) for row in result.mappings().all()]

    return await read_tx(app.state.engine, work)


async def _revision(app: FastAPI, session_id: str) -> int:
    async def work(conn: Any) -> int:
        value = (
            await conn.execute(select(sessions.c.revision).where(sessions.c.id == session_id))
        ).scalar_one()
        return int(value)

    return await read_tx(app.state.engine, work)


def _canonical_hash(block_id: str, answer: Any) -> str:
    canonical = json.dumps(
        {"block_id": block_id, "answer": answer},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def test_submission_requires_cookie_and_valid_request_shape(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session, blocks = await _setup_session(client)
    session_id = session["session_id"]
    poll_id = blocks["poll"]["id"]
    participant = await client_factory()
    await _join(participant, session["join_code"], "Ada")
    revision_before = await _revision(app, session_id)

    anonymous = await client_factory()
    anonymous_response = await post_json(
        anonymous,
        "/api/v1/participant/responses",
        {"block_id": poll_id, "answer": "Coral", "idempotency_key": "k1"},
    )
    assert_error(anonymous_response, 401, "unauthenticated")

    garbage = await client_factory()
    garbage.cookies.set("iep_participant", "not-a-real-token")
    garbage_response = await post_json(
        garbage,
        "/api/v1/participant/responses",
        {"block_id": poll_id, "answer": "Coral", "idempotency_key": "k1"},
    )
    assert_error(garbage_response, 401, "unauthenticated")

    bad_payloads: list[dict[str, Any]] = [
        {"block_id": poll_id, "answer": "Coral"},
        {"block_id": poll_id, "answer": "Coral", "idempotency_key": ""},
        {"block_id": "", "answer": "Coral", "idempotency_key": "k1"},
        {"block_id": poll_id, "answer": "Coral", "idempotency_key": "k1", "extra": 1},
        {"answer": "Coral", "idempotency_key": "k1"},
    ]
    for payload in bad_payloads:
        response = await post_json(participant, "/api/v1/participant/responses", payload)
        error = assert_error(response, 422, "validation_error")
        assert error["details"]["errors"]

    assert await _response_rows(app, session_id) == []
    assert await _revision(app, session_id) == revision_before


async def test_exact_submission_order_and_state_error_codes(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session, blocks = await _setup_session(client)
    session_id = session["session_id"]
    code = session["join_code"]
    welcome_id = blocks["welcome"]["id"]
    poll_id = blocks["poll"]["id"]

    a = await client_factory()
    b = await client_factory()
    c = await client_factory()
    await _join(a, code, "Ada")
    await _join(b, code, "Grace")
    await _join(c, code, "Linus")

    # Lobby: session state is checked before block state.
    assert_error(await _submit(a, poll_id, "Coral", "lobby"), 409, "session_not_live")

    await _control(client, session_id, "next")  # welcome open (live)
    assert_error(await _submit(a, poll_id, "Coral", "not-current"), 409, "block_not_active")
    assert_error(await _submit(a, welcome_id, "Coral", "not-poll"), 409, "block_not_active")

    await _control(client, session_id, "next")  # poll pending
    # Pending poll is rejected before answer validation.
    assert_error(await _submit(a, poll_id, "Coral", "pending-ok"), 409, "block_not_open")
    assert_error(await _submit(a, poll_id, 123, "pending-bad"), 409, "block_not_open")

    await _control(client, session_id, "open")
    # Invalid answers are checked only after state: all shapes -> 422 invalid_answer.
    for index, bad_answer in enumerate(("Purple", 123, ["Coral"], None, {"a": 1})):
        response = await _submit(a, poll_id, bad_answer, f"bad-{index}")
        assert_error(response, 422, "invalid_answer")

    accepted = await _submit(a, poll_id, "Coral", "a-1")
    assert accepted.status_code == 201, accepted.text
    accepted_body = accepted.json()
    assert set(accepted_body) == {"id", "block_id", "answer", "created_at", "replayed"}
    assert accepted_body["replayed"] is False
    assert accepted_body["block_id"] == poll_id
    assert accepted_body["answer"] == "Coral"
    revision_after_accept = await _revision(app, session_id)

    await _control(client, session_id, "pause")
    paused_revision = await _revision(app, session_id)
    # Existing-key replay and existing-response checks both precede state checks.
    replay = await _submit(a, poll_id, "Coral", "a-1")
    assert replay.status_code == 200, replay.text
    assert replay.json()["replayed"] is True
    duplicate = await _submit(a, poll_id, "Green", "a-2")
    duplicate_error = assert_error(duplicate, 409, "already_submitted")
    assert duplicate_error["details"]["existing_answer"] == "Coral"
    assert_error(await _submit(b, poll_id, "Green", "b-1"), 409, "session_paused")
    assert await _revision(app, session_id) == paused_revision
    assert paused_revision == revision_after_accept + 1

    await _control(client, session_id, "resume")
    await _control(client, session_id, "close")
    assert_error(await _submit(b, poll_id, "Green", "b-1"), 409, "block_closed")
    assert_error(await _submit(b, poll_id, "Purple", "b-2"), 409, "block_closed")

    await _control(client, session_id, "open")  # reopen
    b_accepted = await _submit(b, poll_id, "Blue", "b-1")
    assert b_accepted.status_code == 201, b_accepted.text
    existing_a = await _submit(a, poll_id, "Coral", "a-3")
    existing_a_error = assert_error(existing_a, 409, "already_submitted")
    assert existing_a_error["details"]["existing_answer"] == "Coral"
    # Same key + same payload replays; same key + different payload is reuse.
    replayed_a = await _submit(a, poll_id, "Coral", "a-1")
    assert replayed_a.status_code == 200, replayed_a.text
    reused = await _submit(a, poll_id, "Green", "a-1")
    assert_error(reused, 409, "idempotency_key_reused")

    await _control(client, session_id, "reveal")
    assert_error(await _submit(c, poll_id, "Green", "c-1"), 409, "already_revealed")
    assert_error(await _submit(c, poll_id, "Purple", "c-2"), 409, "already_revealed")
    # Existing voters are still rejected as already_submitted after reveal.
    after_reveal = assert_error(await _submit(a, poll_id, "Coral", "a-4"), 409, "already_submitted")
    assert after_reveal["details"]["existing_answer"] == "Coral"
    revealed_replay = await _submit(b, poll_id, "Blue", "b-1")
    assert revealed_replay.status_code == 200, revealed_replay.text
    assert revealed_replay.json()["replayed"] is True

    await _control(client, session_id, "next")  # content opens; revealed poll left
    assert_error(await _submit(c, poll_id, "Green", "c-3"), 409, "block_not_active")

    await _control(client, session_id, "end")
    assert_error(await _submit(c, poll_id, "Green", "c-4"), 409, "session_ended")
    ended_replay = await _submit(a, poll_id, "Coral", "a-1")
    assert ended_replay.status_code == 200, ended_replay.text
    assert ended_replay.json()["replayed"] is True
    ended_duplicate = assert_error(
        await _submit(a, poll_id, "Coral", "a-5"), 409, "already_submitted"
    )
    assert ended_duplicate["details"]["existing_answer"] == "Coral"

    rows = await _response_rows(app, session_id)
    assert sorted(row["answer"] for row in rows) == ["Blue", "Coral"]
    assert all(row["block_id"] == poll_id for row in rows)


async def test_idempotent_replay_and_request_hash_across_all_states(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session, blocks = await _setup_session(client)
    session_id = session["session_id"]
    poll_id = blocks["poll"]["id"]
    welcome_id = blocks["welcome"]["id"]
    a = await client_factory()
    await _join(a, session["join_code"], "Ada")
    await _advance_to_poll(client, session_id)
    await _control(client, session_id, "open")
    revision_before = await _revision(app, session_id)

    first = await _submit(a, poll_id, "Green", "key-a")
    assert first.status_code == 201, first.text
    stored = first.json()
    assert stored["replayed"] is False
    assert await _revision(app, session_id) == revision_before + 1

    rows = await _response_rows(app, session_id)
    assert len(rows) == 1
    row = rows[0]
    assert row["participant_id"]
    assert row["block_id"] == poll_id
    assert row["answer"] == "Green"
    assert row["idempotency_key"] == "key-a"
    assert row["request_hash"] == _canonical_hash(poll_id, "Green")
    assert row["created_at"] == stored["created_at"]
    assert "idempotency_key" not in stored and "request_hash" not in stored

    revision_after_first = await _revision(app, session_id)
    replay = await _submit(a, poll_id, "Green", "key-a")
    assert replay.status_code == 200, replay.text
    assert replay.json() == {**stored, "replayed": True}
    assert await _revision(app, session_id) == revision_after_first

    # Key reuse is checked before the block/state checks, even for another block.
    assert_error(await _submit(a, welcome_id, "Green", "key-a"), 409, "idempotency_key_reused")
    assert_error(await _submit(a, poll_id, "Blue", "key-a"), 409, "idempotency_key_reused")

    # Different key -> already_submitted with existing_answer.
    duplicate = assert_error(await _submit(a, poll_id, "Green", "key-b"), 409, "already_submitted")
    assert duplicate["details"]["existing_answer"] == "Green"

    for action in ("close", "open", "reveal", "end"):
        await _control(client, session_id, action)
        revision_now = await _revision(app, session_id)
        replay_after = await _submit(a, poll_id, "Green", "key-a")
        assert replay_after.status_code == 200, (action, replay_after.text)
        assert replay_after.json() == {**stored, "replayed": True}
        assert await _revision(app, session_id) == revision_now
        duplicate_after = assert_error(
            await _submit(a, poll_id, "Green", "key-new"), 409, "already_submitted"
        )
        assert duplicate_after["details"]["existing_answer"] == "Green"
        assert len(await _response_rows(app, session_id)) == 1


async def test_reopen_blocks_existing_voters_allows_new_voters_and_tallies(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session, blocks = await _setup_session(client)
    session_id = session["session_id"]
    poll_id = blocks["poll"]["id"]
    a = await client_factory()
    b = await client_factory()
    await _join(a, session["join_code"], "Ada")
    await _join(b, session["join_code"], "Grace")
    await _advance_to_poll(client, session_id)

    pending_me = (await a.get("/api/v1/participant/me")).json()["state"]
    assert pending_me["current_block"]["state"] == "pending"
    assert pending_me["current_block"]["config"] == {"question": POLL_CONFIG["question"]}
    assert "options" not in pending_me["current_block"]["config"]
    assert pending_me["own_submission"] is None
    assert pending_me["distribution"] is None

    await _control(client, session_id, "open")
    open_me = (await a.get("/api/v1/participant/me")).json()["state"]
    assert open_me["current_block"]["config"]["options"] == OPTIONS
    assert open_me["submission_count"] == 0
    assert open_me["distribution"] is None

    accepted_a = await _submit(a, poll_id, "Coral", "same-key")
    assert accepted_a.status_code == 201, accepted_a.text

    host_state = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert host_state["poll_stats"][poll_id] == {
        "submission_count": 1,
        "tally": {"counts": {"Coral": 1, "Green": 0, "Blue": 0}, "total": 1},
    }
    me_a = (await a.get("/api/v1/participant/me")).json()["state"]
    assert me_a["own_submission"] == {
        "id": accepted_a.json()["id"],
        "block_id": poll_id,
        "answer": "Coral",
        "created_at": accepted_a.json()["created_at"],
    }
    assert me_a["submission_count"] == 1
    assert me_a["distribution"] == {
        "counts": {"Coral": 1, "Green": 0, "Blue": 0},
        "total": 1,
    }
    me_b = (await b.get("/api/v1/participant/me")).json()["state"]
    assert me_b["own_submission"] is None
    assert me_b["submission_count"] == 1
    assert me_b["distribution"] is None

    await _control(client, session_id, "close")
    closed_me = (await a.get("/api/v1/participant/me")).json()["state"]
    assert closed_me["current_block"]["state"] == "closed"
    assert closed_me["submission_count"] == 1
    assert closed_me["distribution"] == me_a["distribution"]
    closed_b = (await b.get("/api/v1/participant/me")).json()["state"]
    assert closed_b["own_submission"] is None
    assert closed_b["distribution"] is None

    await _control(client, session_id, "open")  # reopen; existing votes kept
    blocked_a = assert_error(
        await _submit(a, poll_id, "Coral", "another-key"), 409, "already_submitted"
    )
    assert blocked_a["details"]["existing_answer"] == "Coral"
    replayed_a = await _submit(a, poll_id, "Coral", "same-key")
    assert replayed_a.status_code == 200, replayed_a.text

    # Idempotency keys are scoped per participant: B may reuse A's key.
    accepted_b = await _submit(b, poll_id, "Green", "same-key")
    assert accepted_b.status_code == 201, accepted_b.text
    replay_b = await _submit(b, poll_id, "Green", "same-key")
    assert replay_b.status_code == 200, replay_b.text
    assert replay_b.json()["id"] == accepted_b.json()["id"]
    assert replay_b.json()["replayed"] is True

    host_state = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert host_state["poll_stats"][poll_id] == {
        "submission_count": 2,
        "tally": {"counts": {"Coral": 1, "Green": 1, "Blue": 0}, "total": 2},
    }
    me_a = (await a.get("/api/v1/participant/me")).json()["state"]
    me_b = (await b.get("/api/v1/participant/me")).json()["state"]
    expected_distribution = {
        "counts": {"Coral": 1, "Green": 1, "Blue": 0},
        "total": 2,
    }
    assert me_a["own_submission"]["answer"] == "Coral"
    assert me_b["own_submission"]["answer"] == "Green"
    assert me_a["submission_count"] == 2
    assert me_a["distribution"] == expected_distribution
    assert me_b["distribution"] == expected_distribution

    # Rejoining after voting restores the voter's live results before reveal.
    rejoin_a = await _join(a, session["join_code"], "Ignored")
    assert rejoin_a["participant"]["display_name"] == "Ada"
    assert rejoin_a["state"]["distribution"] == expected_distribution

    await _control(client, session_id, "reveal")
    revealed_a = (await a.get("/api/v1/participant/me")).json()["state"]
    revealed_b = (await b.get("/api/v1/participant/me")).json()["state"]
    assert revealed_a["distribution"] == expected_distribution
    assert revealed_b["distribution"] == expected_distribution
    assert revealed_a["submission_count"] == 2
    assert revealed_a["own_submission"]["answer"] == "Coral"
    assert revealed_b["own_submission"]["answer"] == "Green"
    for state in (revealed_a, revealed_b):
        assert "participants" not in state
        assert "poll_stats" not in state
        assert "blocks" not in state

    await _control(client, session_id, "next")  # advance to content
    advanced = (await a.get("/api/v1/participant/me")).json()["state"]
    assert advanced["current_block"]["type"] == "content"
    assert advanced["distribution"] is None
    assert advanced["own_submission"] is None
    assert advanced["submission_count"] is None
    # Host projection retains past poll tallies.
    host_state = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert host_state["poll_stats"][poll_id]["tally"]["total"] == 2
    # Rejoin after refresh recovery returns the same participant and no old results.
    rejoin = await _join(a, session["join_code"], "Ignored")
    assert rejoin["participant"]["display_name"] == "Ada"
    assert rejoin["state"]["current_block"]["type"] == "content"
    assert rejoin["state"]["distribution"] is None
    assert rejoin["state"]["own_submission"] is None


async def test_vote_broadcasts_host_tally_and_isolates_own_submissions(
    live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    session, blocks = await _setup_session(client)
    session_id = session["session_id"]
    poll_id = blocks["poll"]["id"]
    a = await client_factory()
    b = await client_factory()
    await _join(a, session["join_code"], "Ada")
    await _join(b, session["join_code"], "Grace")
    await _advance_to_poll(client, session_id)
    await _control(client, session_id, "open")
    app = live_server.app
    open_revision = await _revision(app, session_id)

    host_ws = await open_ws(
        live_server,
        f"/ws/v1/host/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    a_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(a, "iep_participant"),
    )
    b_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(b, "iep_participant"),
    )
    present_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    try:
        a_initial = await recv_json(a_ws)
        b_initial = await recv_json(b_ws)
        present_initial = await recv_json(present_ws)
        assert a_initial["revision"] == open_revision
        assert a_initial["own_submission"] is None
        assert b_initial["own_submission"] is None
        assert present_initial["own_submission"] is None
        assert present_initial["current_block"]["config"]["options"] == OPTIONS
        assert present_initial["distribution"] is None
        await recv_until(
            host_ws,
            lambda snap: snap["revision"] == open_revision and snap["connected_count"] == 2,
        )

        first = await _submit(a, poll_id, "Coral", "k-a")
        assert first.status_code == 201, first.text
        first_revision = await _revision(app, session_id)
        host_snapshot, _ = await recv_until(
            host_ws,
            lambda snap: (
                snap["revision"] == first_revision
                and snap["poll_stats"][poll_id]["submission_count"] == 1
            ),
        )
        assert host_snapshot["poll_stats"][poll_id]["tally"] == {
            "counts": {"Coral": 1, "Green": 0, "Blue": 0},
            "total": 1,
        }
        a_snapshot, _ = await recv_until(a_ws, lambda snap: snap["revision"] == first_revision)
        assert a_snapshot["own_submission"]["answer"] == "Coral"
        assert a_snapshot["submission_count"] == 1
        assert a_snapshot["distribution"] == {
            "counts": {"Coral": 1, "Green": 0, "Blue": 0},
            "total": 1,
        }
        b_snapshot, _ = await recv_until(b_ws, lambda snap: snap["revision"] == first_revision)
        assert b_snapshot["own_submission"] is None
        assert b_snapshot["submission_count"] == 1
        assert b_snapshot["distribution"] is None
        present_snapshot, _ = await recv_until(
            present_ws, lambda snap: snap["revision"] == first_revision
        )
        assert present_snapshot["own_submission"] is None
        assert present_snapshot["submission_count"] == 1
        assert present_snapshot["distribution"] is None

        second = await _submit(b, poll_id, "Green", "k-b")
        assert second.status_code == 201, second.text
        second_revision = await _revision(app, session_id)
        host_snapshot, _ = await recv_until(
            host_ws,
            lambda snap: (
                snap["revision"] == second_revision
                and snap["poll_stats"][poll_id]["submission_count"] == 2
            ),
        )
        assert host_snapshot["poll_stats"][poll_id]["tally"]["counts"] == {
            "Coral": 1,
            "Green": 1,
            "Blue": 0,
        }
        a_snapshot, _ = await recv_until(a_ws, lambda snap: snap["revision"] == second_revision)
        # A keeps their own submission and sees live results update when B votes.
        assert a_snapshot["own_submission"]["answer"] == "Coral"
        assert a_snapshot["distribution"] == {
            "counts": {"Coral": 1, "Green": 1, "Blue": 0},
            "total": 2,
        }
        b_snapshot, _ = await recv_until(b_ws, lambda snap: snap["revision"] == second_revision)
        assert b_snapshot["own_submission"]["answer"] == "Green"
        assert b_snapshot["distribution"] == a_snapshot["distribution"]
        present_snapshot, _ = await recv_until(
            present_ws, lambda snap: snap["revision"] == second_revision
        )
        assert present_snapshot["own_submission"] is None
        assert present_snapshot["submission_count"] == 2
        assert present_snapshot["distribution"] is None

        # Reconnecting before reveal restores the voter's own vote and live results.
        pre_reveal = await open_ws(
            live_server,
            f"/ws/v1/public/{session_id}",
            cookies=client_cookies(a, "iep_participant"),
        )
        try:
            initial = await recv_json(pre_reveal)
            assert initial["revision"] == second_revision
            assert initial["own_submission"]["answer"] == "Coral"
            assert initial["distribution"] == a_snapshot["distribution"]
        finally:
            await pre_reveal.close()

        await _control(client, session_id, "reveal")
        reveal_revision = await _revision(app, session_id)
        present_snapshot, _ = await recv_until(
            present_ws, lambda snap: snap["revision"] == reveal_revision
        )
        assert present_snapshot["distribution"] == {
            "counts": {"Coral": 1, "Green": 1, "Blue": 0},
            "total": 2,
        }
        # Reconnecting after voting restores own_submission from the initial snapshot.
        reconnected = await open_ws(
            live_server,
            f"/ws/v1/public/{session_id}",
            cookies=client_cookies(a, "iep_participant"),
        )
        try:
            initial = await recv_json(reconnected)
            assert initial["revision"] == reveal_revision
            assert initial["own_submission"]["answer"] == "Coral"
            assert initial["distribution"]["total"] == 2
        finally:
            await reconnected.close()
        me = (await a.get("/api/v1/participant/me")).json()["state"]
        assert me["own_submission"]["answer"] == "Coral"
        assert me["distribution"]["total"] == 2

        await _control(client, session_id, "next")
        advance_revision = await _revision(app, session_id)
        present_snapshot, _ = await recv_until(
            present_ws, lambda snap: snap["revision"] == advance_revision
        )
        assert present_snapshot["current_block"]["type"] == "content"
        assert present_snapshot["distribution"] is None
        assert present_snapshot["own_submission"] is None
        a_snapshot, _ = await recv_until(a_ws, lambda snap: snap["revision"] == advance_revision)
        assert a_snapshot["distribution"] is None
        assert a_snapshot["own_submission"] is None
    finally:
        await asyncio.gather(host_ws.close(), a_ws.close(), b_ws.close(), present_ws.close())


async def test_fifty_simultaneous_votes_are_counted_exactly_once(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session, blocks = await _setup_session(client)
    session_id = session["session_id"]
    code = session["join_code"]
    poll_id = blocks["poll"]["id"]
    count = 50

    participants = [await client_factory() for _ in range(count)]
    joins = await asyncio.gather(
        *(
            post_json(
                participant,
                "/api/v1/join",
                {"code": code, "display_name": f"Guest {index:02d}"},
            )
            for index, participant in enumerate(participants)
        )
    )
    assert [response.status_code for response in joins] == [200] * count, [
        response.text for response in joins
    ]
    await _advance_to_poll(client, session_id)
    await _control(client, session_id, "open")

    answers = [OPTIONS[index % len(OPTIONS)] for index in range(count)]
    votes = await asyncio.gather(
        *(
            _submit(participant, poll_id, answers[index], f"key-{index:02d}")
            for index, participant in enumerate(participants)
        )
    )
    assert [response.status_code for response in votes] == [201] * count, [
        response.text for response in votes
    ]
    vote_bodies = [response.json() for response in votes]
    assert len({body["id"] for body in vote_bodies}) == count
    assert all(body["replayed"] is False for body in vote_bodies)

    # Retrying all 50 votes with the same keys replays and adds no new rows.
    retries = await asyncio.gather(
        *(
            _submit(participant, poll_id, answers[index], f"key-{index:02d}")
            for index, participant in enumerate(participants)
        )
    )
    assert [response.status_code for response in retries] == [200] * count, [
        response.text for response in retries
    ]
    for original, retry in zip(vote_bodies, retries, strict=True):
        assert retry.json() == {**original, "replayed": True}

    async def response_count(conn: Any) -> int:
        value = (
            await conn.execute(
                select(func.count())
                .select_from(responses)
                .where(responses.c.session_id == session_id)
            )
        ).scalar_one()
        return int(value)

    assert await read_tx(app.state.engine, response_count) == count
    expected_counts = {option: answers.count(option) for option in OPTIONS}
    host_state = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert host_state["poll_stats"][poll_id] == {
        "submission_count": count,
        "tally": {"counts": expected_counts, "total": count},
    }
    # A voter sees live results before reveal (non-voter/Present privacy is covered in broadcasts).
    me = (await participants[0].get("/api/v1/participant/me")).json()["state"]
    assert me["submission_count"] == count
    assert me["distribution"] == {"counts": expected_counts, "total": count}
    assert me["own_submission"]["answer"] == answers[0]
