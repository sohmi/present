"""Step 6 tests: battle projections, privacy, grouped broadcasts and reconnect restoration."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from app.core.time import to_iso
from app.db import read_tx, write_tx
from app.modules.sessions.projections import (
    build_host_state,
    build_public_state,
    with_participant_submission,
)
from app.schema import emoji_battle_participants, emoji_battle_rounds, session_blocks, sessions
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import select, update

from tests.conftest import LiveServer
from tests.helpers import (
    client_cookies,
    create_published_experience,
    launch_session,
    open_ws,
    post_json,
    recv_json,
    recv_until,
    signup,
)

BATTLE_CONFIG = {"title": "Fire vs Water", "emojis": ["\U0001f525", "\U0001f4a7"]}
PUBLIC_URL = "http://localhost:5173"


async def _battle_session(host: AsyncClient) -> tuple[str, str, str]:
    await signup(host)
    published = await create_published_experience(
        host, title="Battle night", blocks=[("emoji_battle", BATTLE_CONFIG)]
    )
    session = await launch_session(host, published["id"])
    return (
        str(session["session_id"]),
        str(session["blocks"][0]["id"]),
        str(session["join_code"]),
    )


async def _control(host: AsyncClient, session_id: str, action: str) -> dict[str, Any]:
    response = await post_json(host, f"/api/v1/sessions/{session_id}/control", {"action": action})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def _join(client_factory: Any, code: str, display_name: str) -> tuple[AsyncClient, str]:
    client = await client_factory()
    joined = await post_json(client, "/api/v1/join", {"code": code, "display_name": display_name})
    assert joined.status_code == 200, joined.text
    return client, str(joined.json()["participant"]["id"])


async def _side(client: AsyncClient, block_id: str, side: Any) -> Any:
    return await post_json(
        client,
        "/api/v1/participant/emoji-battle/side",
        {"block_id": block_id, "side": side},
    )


async def _total(client: AsyncClient, block_id: str, total: Any) -> Any:
    return await post_json(
        client,
        "/api/v1/participant/emoji-battle/total",
        {"block_id": block_id, "total": total},
    )


async def _session_row(app: FastAPI, session_id: str) -> dict[str, Any]:
    async def work(conn: Any) -> dict[str, Any]:
        result = await conn.execute(select(sessions).where(sessions.c.id == session_id))
        return dict(result.mappings().one())

    return await read_tx(app.state.engine, work)


async def _round_row(app: FastAPI, session_id: str, block_id: str) -> dict[str, Any]:
    async def work(conn: Any) -> dict[str, Any]:
        result = await conn.execute(
            select(emoji_battle_rounds).where(
                emoji_battle_rounds.c.session_id == session_id,
                emoji_battle_rounds.c.block_id == block_id,
            )
        )
        return dict(result.mappings().one())

    return await read_tx(app.state.engine, work)


async def _battle_participant_row(
    app: FastAPI, session_id: str, block_id: str, participant_id: str
) -> dict[str, Any] | None:
    async def work(conn: Any) -> dict[str, Any] | None:
        result = await conn.execute(
            select(emoji_battle_participants).where(
                emoji_battle_participants.c.session_id == session_id,
                emoji_battle_participants.c.block_id == block_id,
                emoji_battle_participants.c.participant_id == participant_id,
            )
        )
        row = result.mappings().one_or_none()
        return None if row is None else dict(row)

    return await read_tx(app.state.engine, work)


async def _update_round(app: FastAPI, session_id: str, block_id: str, **values: Any) -> None:
    async def work(conn: Any) -> None:
        await conn.execute(
            update(emoji_battle_rounds)
            .where(
                emoji_battle_rounds.c.session_id == session_id,
                emoji_battle_rounds.c.block_id == block_id,
            )
            .values(**values)
        )

    await write_tx(app.state.engine, work, session_id=session_id)
    await app.state.battle_coordinator.refresh_session(session_id)


async def _set_block_state(app: FastAPI, session_id: str, block_id: str, state: str) -> None:
    async def work(conn: Any) -> None:
        await conn.execute(
            update(session_blocks)
            .where(
                session_blocks.c.session_id == session_id,
                session_blocks.c.block_id == block_id,
            )
            .values(state=state)
        )

    await write_tx(app.state.engine, work, session_id=session_id)
    await app.state.battle_coordinator.refresh_session(session_id)


async def _make_active(
    app: FastAPI,
    session_id: str,
    block_id: str,
    *,
    elapsed_seconds: float = 5.0,
    remaining_seconds: float = 15.0,
) -> None:
    now = datetime.now(UTC)
    await _update_round(
        app,
        session_id,
        block_id,
        ready_ends_at=None,
        active_started_at=to_iso(now - timedelta(seconds=elapsed_seconds)),
        active_ends_at=to_iso(now + timedelta(seconds=remaining_seconds)),
        grace_ends_at=None,
        active_elapsed_ms=0,
        paused_phase=None,
        paused_remaining_ms=None,
    )
    await _set_block_state(app, session_id, block_id, "active")


def _assert_public_battle(snapshot: dict[str, Any], *, identified: bool = False) -> dict[str, Any]:
    current = snapshot["current_block"]
    assert current["type"] == "emoji_battle"
    assert "participants" not in current
    if identified:
        assert "own_side" in current
        assert "own_total" in current
    else:
        assert "own_side" not in current
        assert "own_total" not in current
    assert "own_side" not in snapshot
    assert "own_total" not in snapshot
    return current


# ---------------------------------------------------------------- pure projections


def test_battle_projections_overlay_floor_own_fields_and_final_tie() -> None:
    now = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
    session_row = {
        "id": "sess-1",
        "experience_id": "exp-1",
        "experience_title": "Battle night",
        "published_revision": 1,
        "join_code": "K7M2QX",
        "status": "live",
        "revision": 5,
        "current_block_id": "battle-1",
        "created_at": "2026-01-01T00:00:00.000000Z",
        "started_at": "2026-01-01T00:01:00.000000Z",
        "ended_at": None,
    }
    block = {
        "session_id": "sess-1",
        "block_id": "battle-1",
        "position": 0,
        "type": "emoji_battle",
        "state": "active",
        "config": BATTLE_CONFIG,
    }
    active_round = {
        "active_started_at": to_iso(now - timedelta(seconds=5)),
        "active_ends_at": to_iso(now + timedelta(seconds=15)),
        "grace_ends_at": None,
        "active_elapsed_ms": 0,
        "paused_phase": None,
        "paused_remaining_ms": None,
        "final_total_0": 0,
        "final_total_1": 0,
        "winner_side": None,
    }
    battle_participants = [
        {"participant_id": "p1", "display_name": "Ada", "side": 0, "total": 10},
        {"participant_id": "p2", "display_name": "Bo", "side": 1, "total": 20},
    ]
    overlay = {"p1": 25, "p2": 15}  # p2's lower memory value never decreases persisted 20.

    shared = build_public_state(
        session_row,
        [block],
        public_app_url=PUBLIC_URL,
        battle_round=active_round,
        battle_participants=battle_participants,
        battle_overlay=overlay,
        now=now,
    )
    current = _assert_public_battle(shared)
    assert current["config"] == BATTLE_CONFIG
    assert current["title"] == "Fire vs Water"
    assert current["emojis"] == ["\U0001f525", "\U0001f4a7"]
    assert current["state"] == "active"
    assert current["phase"] == "active"
    assert current["remaining_ms"] == 15_000
    assert current["totals"] == [25, 20]
    assert current["participant_counts"] == [1, 1]

    viewer = build_public_state(
        session_row,
        [block],
        public_app_url=PUBLIC_URL,
        battle_round=active_round,
        battle_participants=battle_participants,
        battle_overlay=overlay,
        viewer_participant_id="p2",
        now=now,
    )
    viewer_current = viewer["current_block"]
    assert viewer_current["own_side"] == 1
    assert viewer_current["own_total"] == 20
    assert "participants" not in viewer_current

    host = build_host_state(
        session_row,
        [block],
        [
            {
                "id": "p1",
                "display_name": "Ada",
                "joined_at": "2026-01-01T00:01:00Z",
            },
            {
                "id": "p2",
                "display_name": "Bo",
                "joined_at": "2026-01-01T00:02:00Z",
            },
        ],
        public_app_url=PUBLIC_URL,
        battle_round=active_round,
        battle_participants=battle_participants,
        battle_overlay=overlay,
        now=now,
    )
    host_block = host["blocks"][0]
    assert host_block["totals"] == [25, 20]
    assert "own_side" not in host_block
    assert {
        row["participant_id"]: (row["side"], row["total"]) for row in host_block["participants"]
    } == {"p1": (0, 25), "p2": (1, 20)}

    personalized = with_participant_submission(shared, host, None, participant_id="p2")
    assert personalized["current_block"]["own_side"] == 1
    assert personalized["current_block"]["own_total"] == 20
    assert "participants" not in personalized["current_block"]

    # Finalized tie: final totals/winner come from the round, not live rows/overlay.
    finalized_block = {**block, "state": "finalized"}
    finalized_round = {
        "final_total_0": 30,
        "final_total_1": 30,
        "winner_side": None,
    }
    finalized = build_public_state(
        session_row,
        [finalized_block],
        public_app_url=PUBLIC_URL,
        battle_round=finalized_round,
        battle_participants=battle_participants,
        battle_overlay={"p1": 999},
        now=now,
    )
    final_current = _assert_public_battle(finalized)
    assert final_current["state"] == "finalized"
    assert final_current["phase"] == "finalized"
    assert final_current["remaining_ms"] == 0
    assert final_current["totals"] == [30, 30]
    assert final_current["winner_side"] is None
    final_host = build_host_state(
        session_row,
        [finalized_block],
        [],
        public_app_url=PUBLIC_URL,
        battle_round=finalized_round,
        battle_participants=battle_participants,
        battle_overlay={"p1": 999},
        now=now,
    )
    assert {
        row["participant_id"]: row["total"] for row in final_host["blocks"][0]["participants"]
    } == {"p1": 10, "p2": 20}

    # Non-current battle blocks carry only base block fields, never live battle data.
    non_current_host = build_host_state(
        {**session_row, "current_block_id": None},
        [block],
        [],
        public_app_url=PUBLIC_URL,
        battle_round=active_round,
        battle_participants=battle_participants,
        battle_overlay=overlay,
        now=now,
    )
    assert "phase" not in non_current_host["blocks"][0]
    assert "participants" not in non_current_host["blocks"][0]


# ---------------------------------------------------------------- realtime / snapshots


async def test_battle_snapshots_privacy_and_grouped_broadcast(
    app: FastAPI, live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id, code = await _battle_session(client)
    ada, ada_id = await _join(client_factory, code, "Ada")
    ben, ben_id = await _join(client_factory, code, "Ben")
    cy, cy_id = await _join(client_factory, code, "Cy")

    await _control(client, session_id, "next")  # current battle auto-opens
    assert (await _side(ada, block_id, 0)).status_code == 200
    assert (await _side(ben, block_id, 1)).status_code == 200

    ada_side = await _side(ada, block_id, 0)  # idempotent no-op, keeps own fields
    assert ada_side.status_code == 200, ada_side.text
    ada_current = ada_side.json()["state"]["current_block"]
    assert (ada_current["state"], ada_current["phase"], ada_current["remaining_ms"]) == (
        "open",
        "open",
        None,
    )
    assert ada_current["own_side"] == 0
    assert ada_current["own_total"] == 0
    assert "participants" not in ada_current

    ben_current = (await ben.get("/api/v1/participant/me")).json()["state"]["current_block"]
    assert ben_current["own_side"] == 1
    assert ben_current["own_total"] == 0
    cy_current = (await cy.get("/api/v1/participant/me")).json()["state"]["current_block"]
    assert cy_current["own_side"] is None
    assert cy_current["own_total"] == 0

    host_rest = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    host_block = host_rest["blocks"][0]
    assert {
        row["participant_id"]: (row["side"], row["total"]) for row in host_block["participants"]
    } == {ada_id: (0, 0), ben_id: (1, 0)}
    assert cy_id not in {row["participant_id"] for row in host_block["participants"]}
    assert "own_side" not in host_block and "own_total" not in host_block

    host_ws = await open_ws(
        live_server,
        f"/ws/v1/host/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    host_initial = await recv_json(host_ws)
    assert "own_side" not in host_initial["blocks"][0]
    present_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    present_initial = await recv_json(present_ws)
    _assert_public_battle(present_initial)
    assert ada_id not in str(present_initial) and ben_id not in str(present_initial)

    ada_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(ada, "iep_participant"),
    )
    ada_initial = await recv_json(ada_ws)
    ada_shared = _assert_public_battle(ada_initial, identified=True)
    assert ada_shared["own_side"] == 0 and ada_shared["own_total"] == 0
    assert ben_id not in str(ada_initial)
    ben_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(ben, "iep_participant"),
    )
    ben_initial = await recv_json(ben_ws)
    ben_shared = _assert_public_battle(ben_initial, identified=True)
    assert ben_shared["own_side"] == 1 and ben_shared["own_total"] == 0
    assert ada_id not in str(ben_initial)
    cy_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(cy, "iep_participant"),
    )
    cy_initial = await recv_json(cy_ws)
    cy_shared = _assert_public_battle(cy_initial, identified=True)
    assert cy_shared["own_side"] is None and cy_shared["own_total"] == 0

    # Start the round, then make it active directly to avoid waiting through ready.
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id, elapsed_seconds=5, remaining_seconds=15)

    coordinator = app.state.battle_coordinator
    await coordinator.stop()
    assert (await _total(ada, block_id, 25)).status_code == 200
    assert (await _total(ben, block_id, 40)).status_code == 200
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 0
    assert (await _battle_participant_row(app, session_id, block_id, ben_id))["total"] == 0

    revision_before = int((await _session_row(app, session_id))["revision"])
    assert await coordinator.flush_once() == [session_id]
    expected_revision = revision_before + 1

    host_frame, _ = await recv_until(
        host_ws, lambda snapshot: snapshot["revision"] == expected_revision
    )
    host_block_frame = host_frame["blocks"][0]
    assert host_block_frame["state"] == "active"
    assert host_block_frame["phase"] == "active"
    assert host_block_frame["remaining_ms"] > 0
    assert host_block_frame["totals"] == [25, 40]
    assert host_block_frame["participant_counts"] == [1, 1]
    assert {
        row["participant_id"]: (row["side"], row["total"])
        for row in host_block_frame["participants"]
    } == {ada_id: (0, 25), ben_id: (1, 40)}
    assert "own_side" not in host_block_frame

    present_frame, _ = await recv_until(
        present_ws, lambda snapshot: snapshot["revision"] == expected_revision
    )
    present_current = _assert_public_battle(present_frame)
    assert present_current["phase"] == "active"
    assert present_current["totals"] == [25, 40]
    assert present_current["participant_counts"] == [1, 1]
    assert ada_id not in str(present_frame) and ben_id not in str(present_frame)

    ada_frame, _ = await recv_until(
        ada_ws, lambda snapshot: snapshot["revision"] == expected_revision
    )
    ada_current_frame = _assert_public_battle(ada_frame, identified=True)
    assert ada_current_frame["totals"] == [25, 40]
    assert ada_current_frame["own_side"] == 0
    assert ada_current_frame["own_total"] == 25
    assert ben_id not in str(ada_frame)

    ben_frame, _ = await recv_until(
        ben_ws, lambda snapshot: snapshot["revision"] == expected_revision
    )
    ben_current_frame = _assert_public_battle(ben_frame, identified=True)
    assert ben_current_frame["own_side"] == 1
    assert ben_current_frame["own_total"] == 40
    assert ada_id not in str(ben_frame)

    cy_frame, _ = await recv_until(
        cy_ws, lambda snapshot: snapshot["revision"] == expected_revision
    )
    cy_current_frame = _assert_public_battle(cy_frame, identified=True)
    assert cy_current_frame["own_side"] is None
    assert cy_current_frame["own_total"] == 0

    me_ada = (await ada.get("/api/v1/participant/me")).json()
    assert me_ada["state"]["current_block"]["own_side"] == 0
    assert me_ada["state"]["current_block"]["own_total"] == 25
    assert ben_id not in str(me_ada)
    me_ben = (await ben.get("/api/v1/participant/me")).json()
    assert me_ben["state"]["current_block"]["own_side"] == 1
    assert me_ben["state"]["current_block"]["own_total"] == 40
    assert ada_id not in str(me_ben)

    for ws in (host_ws, present_ws, ada_ws, ben_ws, cy_ws):
        await ws.close()


async def test_final_scores_broadcast_immediately_on_finalization(
    app: FastAPI, live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id, code = await _battle_session(client)
    ada, ada_id = await _join(client_factory, code, "Ada")
    ben, ben_id = await _join(client_factory, code, "Ben")
    await _control(client, session_id, "next")
    await _side(ada, block_id, 0)
    await _side(ben, block_id, 1)
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id)

    host_ws = await open_ws(
        live_server,
        f"/ws/v1/host/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    await recv_json(host_ws)
    present_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    await recv_json(present_ws)
    ada_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(ada, "iep_participant"),
    )
    await recv_json(ada_ws)
    ben_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(ben, "iep_participant"),
    )
    await recv_json(ben_ws)

    coordinator = app.state.battle_coordinator
    await coordinator.stop()
    assert (await _total(ada, block_id, 30)).status_code == 200
    assert (await _total(ben, block_id, 50)).status_code == 200
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 0
    assert (await _battle_participant_row(app, session_id, block_id, ben_id))["total"] == 0
    revision_before = int((await _session_row(app, session_id))["revision"])

    revealed = await _control(client, session_id, "reveal")
    expected_revision = revision_before + 1
    host_block = revealed["blocks"][0]
    assert host_block["state"] == "finalized"
    assert host_block["phase"] == "finalized"
    assert host_block["remaining_ms"] == 0
    assert host_block["totals"] == [30, 50]
    assert host_block["participant_counts"] == [1, 1]
    assert host_block["winner_side"] == 1
    assert {
        row["participant_id"]: (row["side"], row["total"]) for row in host_block["participants"]
    } == {ada_id: (0, 30), ben_id: (1, 50)}

    host_frame, _ = await recv_until(
        host_ws, lambda snapshot: snapshot["revision"] == expected_revision
    )
    assert host_frame["blocks"][0]["state"] == "finalized"
    assert host_frame["blocks"][0]["totals"] == [30, 50]
    assert host_frame["blocks"][0]["winner_side"] == 1
    assert host_frame["blocks"][0]["remaining_ms"] == 0

    present_frame, _ = await recv_until(
        present_ws, lambda snapshot: snapshot["revision"] == expected_revision
    )
    present_current = _assert_public_battle(present_frame)
    assert present_current["state"] == "finalized"
    assert present_current["phase"] == "finalized"
    assert present_current["remaining_ms"] == 0
    assert present_current["totals"] == [30, 50]
    assert present_current["winner_side"] == 1
    assert ada_id not in str(present_frame) and ben_id not in str(present_frame)

    ada_frame, _ = await recv_until(
        ada_ws, lambda snapshot: snapshot["revision"] == expected_revision
    )
    ada_current = _assert_public_battle(ada_frame, identified=True)
    assert ada_current["totals"] == [30, 50]
    assert ada_current["own_side"] == 0
    assert ada_current["own_total"] == 30
    assert ben_id not in str(ada_frame)
    ben_frame, _ = await recv_until(
        ben_ws, lambda snapshot: snapshot["revision"] == expected_revision
    )
    ben_current = _assert_public_battle(ben_frame, identified=True)
    assert ben_current["own_side"] == 1
    assert ben_current["own_total"] == 50
    assert ada_id not in str(ben_frame)

    round_row = await _round_row(app, session_id, block_id)
    assert (round_row["final_total_0"], round_row["final_total_1"]) == (30, 50)
    assert round_row["winner_side"] == 1
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 30
    assert (await _battle_participant_row(app, session_id, block_id, ben_id))["total"] == 50

    me_ada = (await ada.get("/api/v1/participant/me")).json()["state"]["current_block"]
    assert me_ada["state"] == "finalized"
    assert me_ada["winner_side"] == 1
    assert me_ada["own_total"] == 30
    assert ben_id not in str(me_ada)

    for ws in (host_ws, present_ws, ada_ws, ben_ws):
        await ws.close()


async def test_reconnect_restores_side_and_unflushed_total_from_overlay(
    app: FastAPI, live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id, code = await _battle_session(client)
    ada, ada_id = await _join(client_factory, code, "Ada")
    ben, ben_id = await _join(client_factory, code, "Ben")
    await _control(client, session_id, "next")
    await _side(ada, block_id, 0)
    await _side(ben, block_id, 1)
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id, elapsed_seconds=5, remaining_seconds=15)

    coordinator = app.state.battle_coordinator
    await coordinator.stop()
    assert (await _total(ada, block_id, 35)).status_code == 200
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 0
    revision_before = int((await _session_row(app, session_id))["revision"])

    me = await ada.get("/api/v1/participant/me")
    assert me.status_code == 200, me.text
    me_state = me.json()["state"]
    me_current = _assert_public_battle(me_state, identified=True)
    assert me_state["revision"] == revision_before
    assert me_current["state"] == "active"
    assert me_current["totals"] == [35, 0]
    assert me_current["own_side"] == 0
    assert me_current["own_total"] == 35
    assert ben_id not in str(me.json())

    host_rest = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    host_block = host_rest["blocks"][0]
    assert host_block["totals"] == [35, 0]
    assert {
        row["participant_id"]: (row["side"], row["total"]) for row in host_block["participants"]
    } == {ada_id: (0, 35), ben_id: (1, 0)}

    rejoin = await post_json(ada, "/api/v1/join", {"code": code, "display_name": "Ignored"})
    assert rejoin.status_code == 200, rejoin.text
    rejoin_body = rejoin.json()
    assert rejoin_body["participant"]["display_name"] == "Ada"
    rejoin_state = rejoin_body["state"]
    assert rejoin_state["revision"] == revision_before + 1
    rejoin_current = _assert_public_battle(rejoin_state, identified=True)
    assert rejoin_current["totals"] == [35, 0]
    assert rejoin_current["own_side"] == 0
    assert rejoin_current["own_total"] == 35

    present_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    present_initial = await recv_json(present_ws)
    present_current = _assert_public_battle(present_initial)
    assert present_initial["revision"] == revision_before + 1
    assert present_current["totals"] == [35, 0]
    assert ada_id not in str(present_initial)

    host_ws = await open_ws(
        live_server,
        f"/ws/v1/host/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    host_initial = await recv_json(host_ws)
    host_current_block = host_initial["blocks"][0]
    assert host_current_block["totals"] == [35, 0]
    assert {
        row["participant_id"]: (row["side"], row["total"])
        for row in host_current_block["participants"]
    } == {ada_id: (0, 35), ben_id: (1, 0)}

    ada_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(ada, "iep_participant"),
    )
    ada_initial = await recv_json(ada_ws)
    ada_current = _assert_public_battle(ada_initial, identified=True)
    assert ada_initial["revision"] == revision_before + 1
    assert ada_current["totals"] == [35, 0]
    assert ada_current["own_side"] == 0
    assert ada_current["own_total"] == 35
    assert ben_id not in str(ada_initial)

    # The persisted row is still zero: reconnect restored from the in-memory overlay.
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 0

    final = await _control(client, session_id, "reveal")
    assert final["blocks"][0]["state"] == "finalized"
    assert final["blocks"][0]["totals"] == [35, 0]
    round_row = await _round_row(app, session_id, block_id)
    assert (round_row["final_total_0"], round_row["final_total_1"]) == (35, 0)
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 35

    for ws in (present_ws, host_ws, ada_ws):
        await ws.close()


async def test_scheduler_broadcasts_battle_phase_transitions(
    app: FastAPI, live_server: LiveServer, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id, code = await _battle_session(client)
    ada, _ = await _join(client_factory, code, "Ada")
    ben, _ = await _join(client_factory, code, "Ben")
    await _control(client, session_id, "next")
    await _side(ada, block_id, 0)
    await _side(ben, block_id, 1)
    await _control(client, session_id, "open")

    host_ws = await open_ws(
        live_server,
        f"/ws/v1/host/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    host_initial = await recv_json(host_ws)
    assert host_initial["blocks"][0]["phase"] == "ready"
    assert host_initial["blocks"][0]["remaining_ms"] > 0
    present_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(client, "iep_session"),
    )
    present_initial = await recv_json(present_ws)
    assert present_initial["current_block"]["phase"] == "ready"
    ada_ws = await open_ws(
        live_server,
        f"/ws/v1/public/{session_id}",
        cookies=client_cookies(ada, "iep_participant"),
    )
    ada_initial = await recv_json(ada_ws)
    assert ada_initial["current_block"]["phase"] == "ready"
    assert ada_initial["current_block"]["own_side"] == 0

    revision_initial = int((await _session_row(app, session_id))["revision"])
    scheduler = app.state.battle_scheduler

    now = datetime.now(UTC)
    await _update_round(
        app, session_id, block_id, ready_ends_at=to_iso(now + timedelta(milliseconds=250))
    )
    await scheduler.refresh(session_id)

    active_frame, _ = await recv_until(
        present_ws,
        lambda snapshot: snapshot["revision"] == revision_initial + 1,
        wait_seconds=5.0,
    )
    active_current = _assert_public_battle(active_frame)
    assert active_current["state"] == "active"
    assert active_current["phase"] == "active"
    assert active_current["remaining_ms"] is not None
    assert 0 < active_current["remaining_ms"] <= 20_000
    ada_active, _ = await recv_until(
        ada_ws, lambda snapshot: snapshot["revision"] == revision_initial + 1, wait_seconds=5.0
    )
    assert ada_active["current_block"]["own_side"] == 0

    now = datetime.now(UTC)
    await _update_round(
        app,
        session_id,
        block_id,
        active_started_at=to_iso(now - timedelta(seconds=1)),
        active_ends_at=to_iso(now + timedelta(milliseconds=250)),
        grace_ends_at=None,
    )
    await scheduler.refresh(session_id)

    grace_frame, _ = await recv_until(
        present_ws,
        lambda snapshot: snapshot["revision"] == revision_initial + 2,
        wait_seconds=5.0,
    )
    grace_current = _assert_public_battle(grace_frame)
    assert grace_current["state"] == "active"
    assert grace_current["phase"] == "grace"
    assert grace_current["remaining_ms"] is not None
    assert 0 < grace_current["remaining_ms"] <= 1_000

    now = datetime.now(UTC)
    await _update_round(
        app, session_id, block_id, grace_ends_at=to_iso(now + timedelta(milliseconds=200))
    )
    await scheduler.refresh(session_id)

    final_frame, _ = await recv_until(
        present_ws,
        lambda snapshot: snapshot["revision"] == revision_initial + 3,
        wait_seconds=5.0,
    )
    final_current = _assert_public_battle(final_frame)
    assert final_current["state"] == "finalized"
    assert final_current["phase"] == "finalized"
    assert final_current["remaining_ms"] == 0
    assert final_current["totals"] == [0, 0]
    assert final_current["winner_side"] is None

    host_final, _ = await recv_until(
        host_ws, lambda snapshot: snapshot["revision"] == revision_initial + 3, wait_seconds=5.0
    )
    assert host_final["blocks"][0]["state"] == "finalized"
    assert host_final["blocks"][0]["winner_side"] is None
    ada_final, _ = await recv_until(
        ada_ws, lambda snapshot: snapshot["revision"] == revision_initial + 3, wait_seconds=5.0
    )
    ada_final_current = _assert_public_battle(ada_final, identified=True)
    assert ada_final_current["state"] == "finalized"
    assert ada_final_current["own_side"] == 0
    assert ada_final_current["own_total"] == 0

    for ws in (host_ws, present_ws, ada_ws):
        await ws.close()
