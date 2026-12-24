"""M3 scale smoke test: 50 participants joining and connecting to one session."""

from __future__ import annotations

import asyncio
from typing import Any

from httpx import AsyncClient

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

PARTICIPANT_COUNT = 50
JOIN_WAIT_SECONDS = 20.0


async def test_fifty_concurrent_participants_join_and_connect(
    live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client, blocks=WS_BLOCKS)
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    code = session["join_code"]
    host_cookies = client_cookies(client, "iep_session")

    host_ws = await open_ws(live_server, f"/ws/v1/host/{session_id}", cookies=host_cookies)
    initial = await recv_json(host_ws)
    assert initial["revision"] == 0
    assert initial["participant_count"] == 0

    # Every phone has its own cookie jar and shares one origin/IP (127.0.0.1).
    participants = [await client_factory() for _ in range(PARTICIPANT_COUNT)]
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
    statuses = [response.status_code for response in joins]
    assert statuses == [200] * PARTICIPANT_COUNT, [response.text for response in joins]
    bodies = [response.json() for response in joins]
    assert sorted(body["state"]["revision"] for body in bodies) == list(range(1, 51))
    assert len({body["participant"]["id"] for body in bodies}) == PARTICIPANT_COUNT
    assert len({body["participant"]["display_name"] for body in bodies}) == PARTICIPANT_COUNT

    host_rest = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert host_rest["revision"] == 50
    assert host_rest["participant_count"] == 50
    assert host_rest["connected_count"] == 0

    joined, _ = await recv_until(
        host_ws,
        lambda snapshot: snapshot["revision"] == 50 and snapshot["participant_count"] == 50,
        wait_seconds=JOIN_WAIT_SECONDS,
    )
    assert joined["connected_count"] == 0
    assert len(joined["participants"]) == 50
    assert all(participant["connected"] is False for participant in joined["participants"])

    # Connect all 50 public sockets at once; the host sees 50 unique connected participants.
    sockets = await asyncio.gather(
        *(
            open_ws(
                live_server,
                f"/ws/v1/public/{session_id}",
                cookies=client_cookies(participant, "iep_participant"),
                open_timeout=JOIN_WAIT_SECONDS,
            )
            for participant in participants
        )
    )
    first_snapshots = await asyncio.gather(
        *(recv_json(ws, wait_seconds=JOIN_WAIT_SECONDS) for ws in sockets)
    )
    assert all(snapshot["revision"] == 50 for snapshot in first_snapshots)
    assert all(snapshot["session_id"] == session_id for snapshot in first_snapshots)

    connected, _ = await recv_until(
        host_ws,
        lambda snapshot: snapshot["revision"] == 50 and snapshot["connected_count"] == 50,
        wait_seconds=JOIN_WAIT_SECONDS,
    )
    assert connected["participant_count"] == 50
    assert all(participant["connected"] is True for participant in connected["participants"])
    assert live_server.app.state.realtime.connected_count(session_id) == 50

    await asyncio.gather(*(ws.close() for ws in sockets))
    disconnected, _ = await recv_until(
        host_ws,
        lambda snapshot: snapshot["revision"] == 50 and snapshot["connected_count"] == 0,
        wait_seconds=JOIN_WAIT_SECONDS,
    )
    assert disconnected["participant_count"] == 50
    assert all(participant["connected"] is False for participant in disconnected["participants"])
    assert live_server.app.state.realtime.connected_count(session_id) == 0

    await host_ws.close()
