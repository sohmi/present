"""M3 realtime tests: WS handshake auth, projections, presence, coalescing, disconnects."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from app.modules.realtime.hub import RealtimeHub, SocketConnection
from fastapi import FastAPI
from httpx import AsyncClient
from websockets.exceptions import InvalidStatus

from tests.conftest import LiveServer
from tests.helpers import (
    CONTENT_CONFIG,
    POLL_CONFIG,
    WELCOME_CONFIG,
    client_cookies,
    create_published_experience,
    launch_session,
    open_ws,
    post_json,
    recv_json,
    recv_until,
    signup,
)

WS_BLOCKS = [
    ("welcome", WELCOME_CONFIG),
    ("poll", POLL_CONFIG),
    ("content", CONTENT_CONFIG),
]


async def _control(host: AsyncClient, session_id: str, action: str) -> dict[str, Any]:
    response = await post_json(host, f"/api/v1/sessions/{session_id}/control", {"action": action})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def _join_participant(
    client_factory: Any, code: str, display_name: str
) -> tuple[AsyncClient, dict[str, str]]:
    participant = await client_factory()
    response = await post_json(
        participant, "/api/v1/join", {"code": code, "display_name": display_name}
    )
    assert response.status_code == 200, response.text
    cookies = client_cookies(participant, "iep_participant")
    assert "iep_participant" in cookies
    return participant, cookies


async def _expect_rejected(server: LiveServer, path: str, **kwargs: Any) -> None:
    with pytest.raises(InvalidStatus) as excinfo:
        ws = await open_ws(server, path, **kwargs)
        await ws.close()
    assert excinfo.value.response.status_code == 403


async def test_ws_handshake_requires_allowed_origin_and_role_cookie(
    live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    code = session["join_code"]

    host_cookies = client_cookies(client, "iep_session")
    assert "iep_session" in host_cookies

    other_host = await client_factory()
    await signup(other_host, email="other@example.com")
    other_host_cookies = client_cookies(other_host, "iep_session")

    _participant_client, participant_cookies = await _join_participant(client_factory, code, "Ada")
    other_session = await launch_session(client, published["id"])
    _other_participant, other_participant_cookies = await _join_participant(
        client_factory, other_session["join_code"], "Bo"
    )

    host_path = f"/ws/v1/host/{session_id}"
    public_path = f"/ws/v1/public/{session_id}"

    # Missing or non-allowlisted Origin is rejected even with a valid cookie.
    await _expect_rejected(live_server, host_path, cookies=host_cookies, origin=None)
    await _expect_rejected(
        live_server,
        host_path,
        cookies=host_cookies,
        origin="http://evil.example",
    )
    await _expect_rejected(
        live_server,
        host_path,
        cookies=host_cookies,
        origin="http://localhost:5173.evil.example",
    )
    await _expect_rejected(
        live_server,
        public_path,
        cookies=participant_cookies,
        origin="http://evil.example",
    )

    # Host endpoint requires the owning host's cookie.
    await _expect_rejected(live_server, host_path, cookies=None)
    await _expect_rejected(live_server, host_path, cookies=participant_cookies)
    await _expect_rejected(live_server, host_path, cookies=other_host_cookies)
    await _expect_rejected(live_server, "/ws/v1/host/does-not-exist", cookies=host_cookies)

    # Public endpoint requires the session's host or one of its participants.
    await _expect_rejected(live_server, public_path, cookies=None)
    await _expect_rejected(live_server, public_path, cookies=other_host_cookies)
    await _expect_rejected(live_server, public_path, cookies=other_participant_cookies)
    await _expect_rejected(live_server, "/ws/v1/public/does-not-exist", cookies=host_cookies)

    # Public endpoint accepts the owning host (Present) and participants.
    present = await open_ws(live_server, public_path, cookies=host_cookies)
    first = await recv_json(present)
    assert first["session_id"] == session_id
    assert "blocks" not in first

    participant_ws = await open_ws(live_server, public_path, cookies=participant_cookies)
    participant_first = await recv_json(participant_ws)
    assert participant_first["session_id"] == session_id

    # The host socket accepts the owning host at the allowlisted origin.
    host_ws = await open_ws(live_server, host_path, cookies=host_cookies)
    host_first = await recv_json(host_ws)
    assert host_first["session_id"] == session_id
    for ws in (present, participant_ws, host_ws):
        await ws.close()


async def test_host_present_and_participant_snapshots_follow_control_actions(
    live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client, blocks=WS_BLOCKS)
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    code = session["join_code"]
    host_cookies = client_cookies(client, "iep_session")

    host_ws = await open_ws(live_server, f"/ws/v1/host/{session_id}", cookies=host_cookies)
    host_initial = await recv_json(host_ws)
    assert host_initial["status"] == "lobby"
    assert host_initial["revision"] == 0
    assert host_initial["current_block_id"] is None
    assert [b["state"] for b in host_initial["blocks"]] == ["pending", "pending", "pending"]
    assert host_initial["participant_count"] == 0
    assert host_initial["connected_count"] == 0
    assert host_initial["participants"] == []

    present_ws = await open_ws(live_server, f"/ws/v1/public/{session_id}", cookies=host_cookies)
    present_initial = await recv_json(present_ws)
    assert present_initial["status"] == "lobby"
    assert present_initial["revision"] == 0
    assert present_initial["participant_count"] == 0
    assert present_initial["current_block"] is None
    assert present_initial["submission_count"] is None
    assert present_initial["distribution"] is None
    assert "blocks" not in present_initial
    assert "participants" not in present_initial
    assert "poll_stats" not in present_initial
    assert "Which colour" not in str(present_initial)

    participant_client, participant_cookies = await _join_participant(client_factory, code, "Ada")
    joined = await recv_until(host_ws, lambda s: s["revision"] == 1)
    assert joined[0]["participant_count"] == 1
    assert joined[0]["connected_count"] == 0
    assert joined[0]["participants"][0]["display_name"] == "Ada"
    assert joined[0]["participants"][0]["connected"] is False
    present_joined = await recv_until(present_ws, lambda s: s["revision"] == 1)
    assert present_joined[0]["session_id"] == session_id
    assert present_joined[0]["participant_count"] == 1
    assert "participants" not in present_joined[0]
    assert "Ada" not in str(present_joined[0])
    assert "Which colour" not in str(present_joined[0])

    participant_ws = await open_ws(
        live_server, f"/ws/v1/public/{session_id}", cookies=participant_cookies
    )
    participant_initial = await recv_json(participant_ws)
    assert participant_initial["revision"] == 1
    assert participant_initial["status"] == "lobby"
    assert participant_initial["participant_count"] == 1
    assert participant_initial["own_submission"] is None
    assert participant_initial["current_block"] is None
    assert "participants" not in participant_initial
    assert "Ada" not in str(participant_initial)
    assert "Which colour" not in str(participant_initial)

    # Connecting the participant triggers a fresh host snapshot with presence.
    host_presence = await recv_until(
        host_ws, lambda s: s["revision"] == 1 and s["connected_count"] == 1
    )
    assert host_presence[0]["participants"][0]["connected"] is True

    await _control(client, session_id, "next")  # welcome opens
    welcome_host = await recv_until(host_ws, lambda s: s["revision"] == 2)
    assert welcome_host[0]["current_block_id"] == host_initial["blocks"][0]["id"]
    assert [b["state"] for b in welcome_host[0]["blocks"]] == ["open", "pending", "pending"]
    welcome_public = await recv_until(participant_ws, lambda s: s["revision"] == 2)
    assert welcome_public[0]["current_block"]["type"] == "welcome"
    assert welcome_public[0]["current_block"]["state"] == "open"
    assert welcome_public[0]["current_block"]["config"] == {
        "title": "Welcome",
        "body": "Hello there",
    }
    assert welcome_public[0]["own_submission"] is None
    assert "Which colour" not in str(welcome_public[0])
    present_welcome = await recv_until(present_ws, lambda s: s["revision"] == 2)
    assert present_welcome[0]["current_block"]["type"] == "welcome"
    assert "participants" not in present_welcome[0]

    await _control(client, session_id, "next")  # poll arrives but stays pending
    poll_host = await recv_until(host_ws, lambda s: s["revision"] == 3)
    poll_id = host_initial["blocks"][1]["id"]
    assert poll_host[0]["current_block_id"] == poll_id
    assert poll_host[0]["blocks"][1]["state"] == "pending"
    assert poll_host[0]["poll_stats"][poll_id]["submission_count"] == 0
    assert poll_host[0]["poll_stats"][poll_id]["tally"] == {
        "counts": {"Coral": 0, "Green": 0, "Blue": 0},
        "total": 0,
    }
    pending_public = await recv_until(participant_ws, lambda s: s["revision"] == 3)
    assert pending_public[0]["current_block"]["type"] == "poll"
    assert pending_public[0]["current_block"]["state"] == "pending"
    assert pending_public[0]["current_block"]["config"] == {"question": "Which colour?"}
    assert "Coral" not in str(pending_public[0])
    assert pending_public[0]["submission_count"] is None
    assert pending_public[0]["distribution"] is None
    pending_present = await recv_until(present_ws, lambda s: s["revision"] == 3)
    assert pending_present[0]["current_block"]["config"] == {"question": "Which colour?"}
    assert "Coral" not in str(pending_present[0])

    await _control(client, session_id, "open")
    opened_host = await recv_until(host_ws, lambda s: s["revision"] == 4)
    assert opened_host[0]["blocks"][1]["state"] == "open"
    opened_public = await recv_until(participant_ws, lambda s: s["revision"] == 4)
    assert opened_public[0]["current_block"]["state"] == "open"
    assert opened_public[0]["current_block"]["config"] == {
        "question": "Which colour?",
        "options": ["Coral", "Green", "Blue"],
    }
    assert opened_public[0]["submission_count"] == 0
    assert opened_public[0]["distribution"] is None
    present_opened = await recv_until(present_ws, lambda s: s["revision"] == 4)
    assert present_opened[0]["current_block"]["state"] == "open"
    assert present_opened[0]["current_block"]["config"]["options"] == [
        "Coral",
        "Green",
        "Blue",
    ]

    await _control(client, session_id, "reveal")
    revealed_host = await recv_until(host_ws, lambda s: s["revision"] == 5)
    assert revealed_host[0]["blocks"][1]["state"] == "revealed"
    assert revealed_host[0]["poll_stats"][poll_id]["tally"]["total"] == 0
    revealed_public = await recv_until(participant_ws, lambda s: s["revision"] == 5)
    assert revealed_public[0]["current_block"]["state"] == "revealed"
    assert revealed_public[0]["distribution"] == {
        "counts": {"Coral": 0, "Green": 0, "Blue": 0},
        "total": 0,
    }
    assert revealed_public[0]["submission_count"] == 0
    present_revealed = await recv_until(present_ws, lambda s: s["revision"] == 5)
    assert present_revealed[0]["distribution"] == {
        "counts": {"Coral": 0, "Green": 0, "Blue": 0},
        "total": 0,
    }

    await _control(client, session_id, "next")  # advancing hides the revealed poll publicly
    advanced_host = await recv_until(host_ws, lambda s: s["revision"] == 6)
    assert advanced_host[0]["current_block_id"] == host_initial["blocks"][2]["id"]
    assert advanced_host[0]["poll_stats"][poll_id]["submission_count"] == 0
    assert advanced_host[0]["blocks"][1]["state"] == "revealed"
    advanced_public = await recv_until(participant_ws, lambda s: s["revision"] == 6)
    assert advanced_public[0]["current_block"]["type"] == "content"
    assert advanced_public[0]["current_block"]["config"] == {
        "title": "Agenda",
        "body": "What we will do",
        "image_url": None,
    }
    assert advanced_public[0]["distribution"] is None
    assert advanced_public[0]["submission_count"] is None
    assert "Which colour" not in str(advanced_public[0])
    assert "Coral" not in str(advanced_public[0])
    present_advanced = await recv_until(present_ws, lambda s: s["revision"] == 6)
    assert present_advanced[0]["current_block"]["type"] == "content"
    assert present_advanced[0]["distribution"] is None

    # A participant can recover the same state over REST; mutations return host state.
    me = await participant_client.get("/api/v1/participant/me")
    assert me.status_code == 200
    assert me.json()["state"] == advanced_public[0]

    for ws in (host_ws, present_ws, participant_ws):
        await ws.close()


async def test_public_participant_count_updates_live_and_present_without_names(
    live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client, blocks=WS_BLOCKS)
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    code = session["join_code"]
    host_cookies = client_cookies(client, "iep_session")

    present_ws = await open_ws(live_server, f"/ws/v1/public/{session_id}", cookies=host_cookies)
    initial = await recv_json(present_ws)
    assert initial["participant_count"] == 0

    present_response = await client.get(f"/api/v1/sessions/{session_id}/present")
    assert present_response.status_code == 200
    assert present_response.json()["participant_count"] == 0
    assert "participants" not in present_response.json()

    await _join_participant(client_factory, code, "Ada Lovelace")
    joined_public = await recv_until(present_ws, lambda s: s["participant_count"] == 1)
    assert joined_public[0]["participant_count"] == 1
    assert "participants" not in joined_public[0]
    assert "Ada Lovelace" not in str(joined_public[0])
    present_after_one = await client.get(f"/api/v1/sessions/{session_id}/present")
    assert present_after_one.status_code == 200
    assert present_after_one.json()["participant_count"] == 1
    assert "Ada Lovelace" not in str(present_after_one.json())

    await _join_participant(client_factory, code, "Bo Chen")
    joined_second = await recv_until(present_ws, lambda s: s["participant_count"] == 2)
    assert joined_second[0]["participant_count"] == 2
    assert "Bo Chen" not in str(joined_second[0])
    present_after_two = await client.get(f"/api/v1/sessions/{session_id}/present")
    assert present_after_two.status_code == 200
    assert present_after_two.json()["participant_count"] == 2
    assert "participants" not in present_after_two.json()
    assert "Ada Lovelace" not in str(present_after_two.json())
    assert "Bo Chen" not in str(present_after_two.json())

    await present_ws.close()


async def test_connected_count_unique_participants_multiple_tabs_excludes_host_and_present(
    live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client, blocks=WS_BLOCKS)
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    code = session["join_code"]
    host_cookies = client_cookies(client, "iep_session")
    hub: RealtimeHub = live_server.app.state.realtime

    host_ws = await open_ws(live_server, f"/ws/v1/host/{session_id}", cookies=host_cookies)
    await recv_json(host_ws)  # initial lobby snapshot
    present_ws = await open_ws(live_server, f"/ws/v1/public/{session_id}", cookies=host_cookies)
    await recv_json(present_ws)  # initial public snapshot
    assert hub.connected_count(session_id) == 0
    assert hub.total_sockets() == 2

    _ada_client, ada_cookies = await _join_participant(client_factory, code, "Ada")
    await recv_until(host_ws, lambda s: s["revision"] == 1 and s["participant_count"] == 1)

    # Ada's first tab makes her connected.
    ada_tab1 = await open_ws(live_server, f"/ws/v1/public/{session_id}", cookies=ada_cookies)
    assert (await recv_json(ada_tab1))["revision"] == 1
    first_connected = await recv_until(
        host_ws, lambda s: s["revision"] == 1 and s["connected_count"] == 1
    )
    assert first_connected[0]["participant_count"] == 1
    ada = first_connected[0]["participants"][0]
    assert ada["display_name"] == "Ada"
    assert ada["connected"] is True

    # A second tab for the same participant counts once.
    ada_tab2 = await open_ws(live_server, f"/ws/v1/public/{session_id}", cookies=ada_cookies)
    assert (await recv_json(ada_tab2))["revision"] == 1
    second_connected = await recv_json(host_ws)
    assert second_connected["revision"] == 1
    assert second_connected["participant_count"] == 1
    assert second_connected["connected_count"] == 1
    assert second_connected["participants"][0]["connected"] is True

    _bo_client, bo_cookies = await _join_participant(client_factory, code, "Bo")
    await recv_until(host_ws, lambda s: s["revision"] == 2 and s["participant_count"] == 2)
    bo_ws = await open_ws(live_server, f"/ws/v1/public/{session_id}", cookies=bo_cookies)
    assert (await recv_json(bo_ws))["revision"] == 2
    both_connected = await recv_until(
        host_ws, lambda s: s["revision"] == 2 and s["connected_count"] == 2
    )
    flags = {p["display_name"]: p["connected"] for p in both_connected[0]["participants"]}
    assert flags == {"Ada": True, "Bo": True}

    _cy_client, _cy_cookies = await _join_participant(client_factory, code, "Cy")
    three_joined = await recv_until(host_ws, lambda s: s["revision"] == 3)
    assert three_joined[0]["participant_count"] == 3
    assert three_joined[0]["connected_count"] == 2
    flags = {p["display_name"]: p["connected"] for p in three_joined[0]["participants"]}
    assert flags == {"Ada": True, "Bo": True, "Cy": False}

    # Closing one of Ada's tabs keeps her connected (still one socket open).
    await ada_tab1.close()
    still_connected = await recv_json(host_ws)
    assert still_connected["revision"] == 3
    assert still_connected["connected_count"] == 2
    flags = {p["display_name"]: p["connected"] for p in still_connected["participants"]}
    assert flags == {"Ada": True, "Bo": True, "Cy": False}

    # Closing her last tab disconnects Ada.
    await ada_tab2.close()
    ada_gone = await recv_until(host_ws, lambda s: s["connected_count"] == 1)
    assert ada_gone[0]["revision"] == 3
    flags = {p["display_name"]: p["connected"] for p in ada_gone[0]["participants"]}
    assert flags == {"Ada": False, "Bo": True, "Cy": False}

    await bo_ws.close()
    none_connected = await recv_until(host_ws, lambda s: s["connected_count"] == 0)
    assert none_connected[0]["revision"] == 3
    flags = {p["display_name"]: p["connected"] for p in none_connected[0]["participants"]}
    assert flags == {"Ada": False, "Bo": False, "Cy": False}

    # Host and Present sockets never contribute to the connected count.
    assert hub.connected_count(session_id) == 0
    assert hub.total_sockets() == 2

    # REST host state is decorated from the same registry.
    rest_state = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert rest_state["participant_count"] == 3
    assert rest_state["connected_count"] == 0

    await host_ws.close()
    await present_ws.close()


async def test_reconnect_receives_fresh_snapshot_and_rest_recovery(
    live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client, blocks=WS_BLOCKS)
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    code = session["join_code"]
    participant_client, participant_cookies = await _join_participant(client_factory, code, "Ada")

    ws = await open_ws(live_server, f"/ws/v1/public/{session_id}", cookies=participant_cookies)
    initial = await recv_json(ws)
    assert initial["revision"] == 1

    # Rejoin with the same cookie bumps the revision and broadcasts a fresh snapshot.
    rejoin = await post_json(participant_client, "/api/v1/join", {"code": code, "display_name": ""})
    assert rejoin.status_code == 200, rejoin.text
    assert rejoin.json()["state"]["revision"] == 2
    rejoined = await recv_until(ws, lambda s: s["revision"] == 2)
    assert rejoined[0]["status"] == "lobby"

    await _control(client, session_id, "next")  # rev 3, welcome
    welcome = await recv_until(ws, lambda s: s["revision"] == 3)
    assert welcome[0]["current_block"]["type"] == "welcome"
    await ws.close()

    # Mutations happen while the participant is disconnected.
    await _control(client, session_id, "next")  # rev 4, pending poll
    await _control(client, session_id, "open")  # rev 5, open poll

    reconnect = await open_ws(
        live_server, f"/ws/v1/public/{session_id}", cookies=participant_cookies
    )
    fresh = await recv_json(reconnect)
    assert fresh["revision"] == 5
    assert fresh["status"] == "live"
    assert fresh["current_block"]["type"] == "poll"
    assert fresh["current_block"]["state"] == "open"
    assert fresh["current_block"]["config"] == {
        "question": "Which colour?",
        "options": ["Coral", "Green", "Blue"],
    }
    assert fresh["own_submission"] is None
    assert fresh["distribution"] is None

    me = await participant_client.get("/api/v1/participant/me")
    assert me.status_code == 200
    assert me.json()["state"] == fresh

    # A full host REST refresh recovers the same revision and state.
    host_state = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert host_state["revision"] == 5
    assert host_state["current_block_id"] == fresh["current_block_id"]
    assert host_state["blocks"][1]["state"] == "open"

    # Ending broadcasts the ended public state; reconnecting still recovers it.
    await _control(client, session_id, "end")  # rev 6
    ended = await recv_until(reconnect, lambda s: s["revision"] == 6)
    assert ended[0]["status"] == "ended"
    assert ended[0]["current_block"]["type"] == "poll"
    assert ended[0]["distribution"] is None
    await reconnect.close()

    ended_reconnect = await open_ws(
        live_server, f"/ws/v1/public/{session_id}", cookies=participant_cookies
    )
    ended_initial = await recv_json(ended_reconnect)
    assert ended_initial["revision"] == 6
    assert ended_initial["status"] == "ended"
    assert ended_initial["current_block"]["id"] == fresh["current_block_id"]
    await ended_reconnect.close()


async def test_burst_of_control_actions_yields_monotonic_revisions_and_final_state(
    live_server: LiveServer, client: AsyncClient
) -> None:
    await signup(client)
    published = await create_published_experience(client, blocks=WS_BLOCKS)
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    host_cookies = client_cookies(client, "iep_session")

    host_ws = await open_ws(live_server, f"/ws/v1/host/{session_id}", cookies=host_cookies)
    initial = await recv_json(host_ws)
    assert initial["revision"] == 0

    for action in ("next", "next", "open", "close", "reveal"):
        await _control(client, session_id, action)

    final, seen = await recv_until(host_ws, lambda s: s["revision"] == 5)
    revisions = [item["revision"] for item in seen]
    assert revisions == sorted(revisions)
    assert all(revision >= 1 for revision in revisions)
    assert [b["state"] for b in final["blocks"]] == [
        "closed",
        "revealed",
        "pending",
    ]
    assert final["status"] == "live"
    assert final["current_block_id"] == initial["blocks"][1]["id"]
    await host_ws.close()


class RecordingWebSocket:
    """In-memory socket double with controllable blocking/failure."""

    def __init__(
        self,
        *,
        block_event: asyncio.Event | None = None,
        fail_with: Exception | None = None,
    ) -> None:
        self.block_event = block_event
        self.fail_with = fail_with
        self.sent: list[dict[str, Any]] = []
        self.closed: list[int] = []
        self.started = asyncio.Event()

    async def send_json(self, data: Any) -> None:
        self.started.set()
        if self.block_event is not None:
            await self.block_event.wait()
        if self.fail_with is not None:
            raise self.fail_with
        self.sent.append(data)

    async def close(self, code: int = 1000, reason: str | None = None) -> None:
        self.closed.append(code)


async def _wait_for(predicate: Any, *, wait_seconds: float = 2.0) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + wait_seconds
    while not predicate():
        if loop.time() >= deadline:
            raise AssertionError("Timed out waiting for condition")
        await asyncio.sleep(0.005)


def _host_payload(revision: int) -> dict[str, Any]:
    return {
        "revision": revision,
        "connected_count": 0,
        "participants": [
            {"id": "p1", "connected": False},
            {"id": "p2", "connected": False},
        ],
    }


async def test_mailbox_replaces_only_with_same_or_higher_revision() -> None:
    hub = RealtimeHub(send_timeout=1.0)
    conn = SocketConnection(
        RecordingWebSocket(), hub=hub, role="public", session_id="s1", participant_id="p1"
    )

    assert conn.offer({"revision": 5, "tag": "five"}) is True
    assert conn.pending_revision == 5
    # An older snapshot never replaces the queued newer one.
    assert conn.offer({"revision": 3, "tag": "three"}) is False
    assert conn.pending_revision == 5
    # Same revision replaces (presence refreshes reuse the revision).
    assert conn.offer({"revision": 5, "tag": "five-b"}) is True
    assert conn.pending_revision == 5
    assert conn.offer({"revision": 6, "tag": "six"}) is True
    assert conn.pending_revision == 6
    assert conn.offer({"revision": 4, "tag": "four"}) is False
    assert conn.pending_revision == 6

    conn.stop()
    assert conn.pending_revision is None
    assert conn.offer({"revision": 7, "tag": "seven"}) is False


async def test_sender_coalesces_while_blocked_and_reapplies_presence_at_send_time() -> None:
    block = asyncio.Event()
    ws = RecordingWebSocket(block_event=block)
    hub = RealtimeHub(send_timeout=2.0)
    host_conn = SocketConnection(ws, hub=hub, role="host", session_id="s1")
    hub.register(host_conn)
    sender = asyncio.create_task(host_conn.sender_loop())

    host_conn.offer({**_host_payload(5), "tag": "five"})
    await asyncio.wait_for(ws.started.wait(), timeout=1.0)

    # While revision 5 is in flight, newer snapshots coalesce and older ones are ignored.
    assert host_conn.offer({**_host_payload(6), "tag": "six"}) is True
    assert host_conn.offer({**_host_payload(7), "tag": "seven"}) is True
    assert host_conn.offer({**_host_payload(6), "tag": "late-six"}) is False
    assert host_conn.offer({**_host_payload(7), "tag": "seven-b"}) is True
    assert host_conn.pending_revision == 7

    block.set()
    await _wait_for(lambda: len(ws.sent) == 1)
    assert ws.sent[0]["tag"] == "five"

    # The queued rev 7 snapshot is sent next; no intermediate 6 is delivered.
    await _wait_for(lambda: len(ws.sent) == 2)
    assert [entry["tag"] for entry in ws.sent] == ["five", "seven-b"]
    assert [entry["revision"] for entry in ws.sent] == [5, 7]

    host_conn.stop()
    sender.cancel()
    await asyncio.gather(sender, return_exceptions=True)
    hub.unregister(host_conn)


async def test_presence_is_read_from_registry_immediately_before_sending() -> None:
    ws = RecordingWebSocket()
    hub = RealtimeHub(send_timeout=1.0)
    host_conn = SocketConnection(ws, hub=hub, role="host", session_id="s1")
    hub.register(host_conn)

    # Queue a host snapshot whose enqueue-time presence is stale (nobody connected).
    # Then simulate out-of-order connect + disconnect before the sender runs.
    host_conn.offer(_host_payload(4))
    p1_conn = SocketConnection(
        RecordingWebSocket(), hub=hub, role="public", session_id="s1", participant_id="p1"
    )
    hub.register(p1_conn)
    assert hub.unregister(p1_conn) is True
    p1_conn.stop()

    sender = asyncio.create_task(host_conn.sender_loop())
    await _wait_for(lambda: len(ws.sent) == 1)
    first = ws.sent[0]
    assert first["revision"] == 4
    assert first["connected_count"] == 0
    assert {p["id"]: p["connected"] for p in first["participants"]} == {
        "p1": False,
        "p2": False,
    }

    # Connect p1 (two sockets) and p2, then re-offer a host snapshot queued with stale data.
    host_conn.offer(_host_payload(4))
    p1_tab1 = SocketConnection(
        RecordingWebSocket(), hub=hub, role="public", session_id="s1", participant_id="p1"
    )
    p1_tab2 = SocketConnection(
        RecordingWebSocket(), hub=hub, role="public", session_id="s1", participant_id="p1"
    )
    p2_conn = SocketConnection(
        RecordingWebSocket(), hub=hub, role="public", session_id="s1", participant_id="p2"
    )
    for conn in (p1_tab1, p1_tab2, p2_conn):
        hub.register(conn)
    await _wait_for(lambda: len(ws.sent) == 2)
    second = ws.sent[1]
    assert second["revision"] == 4
    assert second["connected_count"] == 2
    assert {p["id"]: p["connected"] for p in second["participants"]} == {
        "p1": True,
        "p2": True,
    }

    # Disconnect p1's two tabs and p2; queued snapshot was enqueued before disconnects.
    host_conn.offer(_host_payload(4))
    for conn in (p1_tab1, p1_tab2, p2_conn):
        assert hub.unregister(conn) is True
        conn.stop()
    await _wait_for(lambda: len(ws.sent) == 3)
    third = ws.sent[2]
    assert third["connected_count"] == 0
    assert {p["id"]: p["connected"] for p in third["participants"]} == {
        "p1": False,
        "p2": False,
    }

    host_conn.stop()
    sender.cancel()
    await asyncio.gather(sender, return_exceptions=True)
    hub.unregister(host_conn)


async def test_slow_socket_timeout_removes_socket_and_refreshes_host_presence() -> None:
    hub = RealtimeHub(send_timeout=0.05)
    refresh_calls: list[str] = []

    async def fake_refresh(session_id: str) -> None:
        refresh_calls.append(session_id)

    hub.refresh_host_presence = fake_refresh  # type: ignore[method-assign]

    slow_ws = RecordingWebSocket(block_event=asyncio.Event())  # never unblocks
    slow_conn = SocketConnection(
        slow_ws, hub=hub, role="public", session_id="s1", participant_id="p1"
    )
    hub.register(slow_conn)
    task = asyncio.create_task(slow_conn.sender_loop())
    slow_conn.task = task
    slow_conn.offer({"revision": 1})

    await _wait_for(lambda: task.done())
    assert slow_conn.failing is True
    assert slow_ws.closed == [1011]
    assert hub.connected_participant_ids("s1") == set()
    assert hub.total_sockets() == 0
    assert refresh_calls == ["s1"]

    # A fresh socket for the same participant connects and receives snapshots normally.
    fresh_ws = RecordingWebSocket()
    fresh_conn = SocketConnection(
        fresh_ws, hub=hub, role="public", session_id="s1", participant_id="p1"
    )
    hub.register(fresh_conn)
    fresh_task = asyncio.create_task(fresh_conn.sender_loop())
    fresh_conn.task = fresh_task
    fresh_conn.offer({"revision": 2})
    await _wait_for(lambda: len(fresh_ws.sent) == 1)
    assert fresh_ws.sent[0]["revision"] == 2
    assert hub.connected_count("s1") == 1

    fresh_conn.stop()
    fresh_task.cancel()
    await asyncio.gather(fresh_task, return_exceptions=True)
    hub.unregister(fresh_conn)


async def test_failed_send_removes_socket_and_only_participants_refresh_presence() -> None:
    hub = RealtimeHub(send_timeout=1.0)
    refresh_calls: list[str] = []

    async def fake_refresh(session_id: str) -> None:
        refresh_calls.append(session_id)

    hub.refresh_host_presence = fake_refresh  # type: ignore[method-assign]

    failing_ws = RecordingWebSocket(fail_with=ConnectionError("send failed"))
    failing_conn = SocketConnection(
        failing_ws, hub=hub, role="public", session_id="s1", participant_id="p1"
    )
    hub.register(failing_conn)
    task = asyncio.create_task(failing_conn.sender_loop())
    failing_conn.task = task
    failing_conn.offer({"revision": 1})
    await _wait_for(lambda: task.done())
    assert failing_conn.failing is True
    assert failing_ws.closed == [1011]
    assert hub.connected_participant_ids("s1") == set()
    assert hub.total_sockets() == 0
    assert refresh_calls == ["s1"]

    # A failed host or Present socket (no participant_id) is removed without presence refresh.
    host_fail_ws = RecordingWebSocket(fail_with=RuntimeError("broken pipe"))
    host_fail = SocketConnection(host_fail_ws, hub=hub, role="host", session_id="s1")
    hub.register(host_fail)
    host_task = asyncio.create_task(host_fail.sender_loop())
    host_fail.task = host_task
    host_fail.offer({"revision": 1})
    await _wait_for(lambda: host_task.done())
    assert host_fail_ws.closed == [1011]
    assert hub.total_sockets() == 0
    assert refresh_calls == ["s1"]


async def test_app_shutdown_closes_open_sockets(app: FastAPI) -> None:
    # Exercises hub cleanup bookkeeping; the app's lifespan teardown calls close_all.
    hub: RealtimeHub = app.state.realtime
    ws = RecordingWebSocket()
    conn = SocketConnection(ws, hub=hub, role="public", session_id="no-such-session")
    hub.register(conn)
    task = asyncio.create_task(conn.sender_loop())
    conn.task = task
    await hub.close_all()
    await _wait_for(lambda: task.done())
    assert hub.total_sockets() == 0
    assert conn.failing is False
