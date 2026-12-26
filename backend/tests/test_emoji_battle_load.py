"""Step 6 load test: 50 players sending totals every 500 ms for 20 s over HTTP+WS."""

from __future__ import annotations

import asyncio
import contextlib
import json
import math
import time
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from app.core.time import to_iso
from app.db import read_tx, write_tx
from app.schema import emoji_battle_participants, emoji_battle_rounds, session_blocks
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import select, update

from tests.conftest import LiveServer
from tests.helpers import (
    CSRF_HEADER,
    client_cookies,
    create_published_experience,
    launch_session,
    open_ws,
    post_json,
    recv_json,
    signup,
)

BATTLE_CONFIG = {"title": "Fire vs Water", "emojis": ["\U0001f525", "\U0001f4a7"]}
PARTICIPANT_COUNT = 50
INTERVAL_SECONDS = 0.5
DURATION_SECONDS = 20.0
START_TOTAL = 10


async def _control(host: AsyncClient, session_id: str, action: str) -> dict[str, Any]:
    response = await post_json(host, f"/api/v1/sessions/{session_id}/control", {"action": action})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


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


async def _saved_battle_rows(
    app: FastAPI, session_id: str, block_id: str
) -> dict[str, tuple[int, int]]:
    async def work(conn: Any) -> dict[str, tuple[int, int]]:
        result = await conn.execute(
            select(
                emoji_battle_participants.c.participant_id,
                emoji_battle_participants.c.side,
                emoji_battle_participants.c.total,
            ).where(
                emoji_battle_participants.c.session_id == session_id,
                emoji_battle_participants.c.block_id == block_id,
            )
        )
        return {
            str(row["participant_id"]): (int(row["side"]), int(row["total"]))
            for row in result.mappings().all()
        }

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
    elapsed_seconds: float,
    remaining_seconds: float,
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


def _percentile_ms(latencies: list[float], fraction: float) -> float:
    ordered = sorted(latencies)
    index = max(0, min(len(ordered) - 1, math.ceil(len(ordered) * fraction) - 1))
    return round(ordered[index] * 1000.0, 2)


async def test_fifty_players_twenty_second_running_totals_load(
    app: FastAPI, live_server: LiveServer, client: AsyncClient
) -> None:
    await signup(client)
    published = await create_published_experience(
        client, title="Battle load", blocks=[("emoji_battle", BATTLE_CONFIG)]
    )
    session = await launch_session(client, published["id"])
    session_id = str(session["session_id"])
    block_id = str(session["blocks"][0]["id"])
    code = str(session["join_code"])

    participants = [
        httpx.AsyncClient(base_url=live_server.base_url, timeout=120.0)
        for _ in range(PARTICIPANT_COUNT)
    ]
    load_clients: list[httpx.AsyncClient] = []
    sockets: list[Any] = []
    reader_tasks: list[asyncio.Task[None]] = []
    try:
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
        for response in joins:
            assert response.status_code == 200, response.text
        participant_ids = [str(response.json()["participant"]["id"]) for response in joins]
        sides = [index % 2 for index in range(PARTICIPANT_COUNT)]

        await _control(client, session_id, "next")
        side_responses = await asyncio.gather(
            *(
                post_json(
                    participant,
                    "/api/v1/participant/emoji-battle/side",
                    {"block_id": block_id, "side": sides[index]},
                )
                for index, participant in enumerate(participants)
            )
        )
        for response in side_responses:
            assert response.status_code == 200, response.text
        await _control(client, session_id, "open")  # ready phase; add participants first

        # Open all 50 participant WebSockets before the active load window starts.
        sockets = list(
            await asyncio.gather(
                *(
                    open_ws(
                        live_server,
                        f"/ws/v1/public/{session_id}",
                        cookies=client_cookies(participant, "iep_participant"),
                        open_timeout=20.0,
                    )
                    for participant in participants
                )
            )
        )
        initial_snapshots = await asyncio.gather(
            *(recv_json(ws, wait_seconds=20.0) for ws in sockets)
        )
        for index, snapshot in enumerate(initial_snapshots):
            current = snapshot["current_block"]
            assert current["type"] == "emoji_battle"
            assert current["own_side"] == sides[index]
            assert current["own_total"] == 0
            assert current["totals"] == [0, 0]
            assert current["participant_counts"] == [25, 25]
            assert "participants" not in current

        await _make_active(
            app,
            session_id,
            block_id,
            elapsed_seconds=0.5,
            remaining_seconds=300.0,
        )
        await app.state.battle_scheduler.refresh(session_id)

        # Use fresh HTTP connections for the load window (setup can take longer
        # than the server's keep-alive timeout) and fetch CSRF tokens right before
        # the first tick.
        load_clients = [
            httpx.AsyncClient(
                base_url=live_server.base_url,
                timeout=120.0,
                cookies=httpx.Cookies(participant.cookies),
            )
            for participant in participants
        ]
        csrf_responses = await asyncio.gather(
            *(load_client.get("/api/v1/csrf") for load_client in load_clients)
        )
        csrf_headers: list[dict[str, str]] = []
        for csrf_response in csrf_responses:
            assert csrf_response.status_code == 200
            csrf_headers.append({CSRF_HEADER: csrf_response.json()["csrf_token"]})

        message_counts = [0] * PARTICIPANT_COUNT
        reader_errors: list[str] = []

        async def reader(index: int, ws: Any) -> None:
            try:
                while True:
                    raw = await ws.recv()
                    payload = json.loads(raw)
                    if not isinstance(payload, dict):
                        raise ValueError("snapshot is not a JSON object")
                    message_counts[index] += 1
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # pragma: no cover - surfaced via metrics assertion
                reader_errors.append(f"ws[{index}]: {type(exc).__name__}: {exc}")

        reader_tasks = [asyncio.create_task(reader(index, ws)) for index, ws in enumerate(sockets)]

        loop = asyncio.get_running_loop()
        start_at = loop.time() + 0.25
        latencies: list[float] = []
        errors: list[str] = []
        mismatches: list[str] = []
        accepted_final: dict[int, int] = {}
        ticks = int(DURATION_SECONDS / INTERVAL_SECONDS)

        async def send_total(index: int, tick: int, expected_total: int, started: float) -> None:
            side = sides[index]
            try:
                response = await load_clients[index].post(
                    "/api/v1/participant/emoji-battle/total",
                    json={"block_id": block_id, "total": expected_total},
                    headers=csrf_headers[index],
                )
            except Exception as exc:
                latencies.append(time.perf_counter() - started)
                errors.append(f"player[{index}] tick={tick}: {type(exc).__name__}: {exc}")
                return
            latencies.append(time.perf_counter() - started)
            if response.status_code != 200:
                errors.append(
                    f"player[{index}] tick={tick}: HTTP {response.status_code} "
                    f"{response.text[:160]}"
                )
                return
            body = response.json()
            accepted = body.get("accepted_total")
            if isinstance(accepted, int):
                previous = accepted_final.get(index, -1)
                accepted_final[index] = max(previous, accepted)
            if not isinstance(accepted, int) or accepted < expected_total:
                mismatches.append(
                    f"player[{index}] tick={tick}: sent={expected_total} accepted={accepted}"
                )
            if body.get("side") != side:
                errors.append(
                    f"player[{index}] tick={tick}: side={body.get('side')} expected={side}"
                )

        async def player_loop(index: int) -> None:
            # Aim at the 500 ms grid for the full 20 s window with one request in
            # flight per phone. If the server is slower than 500 ms, the phone skips
            # the missed tick (the next running total already includes those taps)
            # instead of overlapping requests or silently stretching the window.
            increment = 5 if sides[index] == 0 else 4
            tick = 0
            while tick <= ticks:
                target = start_at + tick * INTERVAL_SECONDS
                delay = target - loop.time()
                if delay > 0:
                    await asyncio.sleep(delay)
                expected_total = START_TOTAL + increment * tick
                await send_total(index, tick, expected_total, time.perf_counter())
                elapsed = loop.time() - start_at
                tick = max(tick + 1, int(elapsed / INTERVAL_SECONDS) + 1)

        await asyncio.gather(*(player_loop(index) for index in range(PARTICIPANT_COUNT)))
        send_window_seconds = round(loop.time() - start_at, 2)
        # Let the final 250 ms flush and broadcast reach the sockets.
        await asyncio.sleep(0.75)

        for task in reader_tasks:
            task.cancel()
        await asyncio.gather(*reader_tasks, return_exceptions=True)
        reader_tasks = []
        ws_messages = sum(message_counts)
        ws_min = min(message_counts) if message_counts else 0
        ws_max = max(message_counts) if message_counts else 0

        revealed = await _control(client, session_id, "reveal")
        host_block = revealed["blocks"][0]
        final_round = await _round_row(app, session_id, block_id)
        saved_rows = await _saved_battle_rows(app, session_id, block_id)

        for index in range(PARTICIPANT_COUNT):
            if index not in accepted_final:
                mismatches.append(f"player[{index}] has no accepted total")
        expected_side_totals = [
            sum(
                accepted_final.get(index, 0)
                for index in range(PARTICIPANT_COUNT)
                if sides[index] == side
            )
            for side in (0, 1)
        ]
        saved_mismatches: list[str] = []
        for index, participant_id in enumerate(participant_ids):
            expected = (sides[index], accepted_final.get(index, -1))
            actual = saved_rows.get(participant_id)
            if actual != expected:
                saved_mismatches.append(f"player[{index}] saved={actual} accepted={expected}")

        mean_ms = round((sum(latencies) / len(latencies)) * 1000.0, 2) if latencies else None
        metrics = {
            "players": PARTICIPANT_COUNT,
            "window_seconds": send_window_seconds,
            "target_interval_ms": int(INTERVAL_SECONDS * 1000),
            "target_duration_seconds": DURATION_SECONDS,
            "requests": len(latencies),
            "errors": len(errors),
            "accepted_mismatches": len(mismatches),
            "latency_ms": {
                "mean": mean_ms,
                "p50": _percentile_ms(latencies, 0.50) if latencies else None,
                "p95": _percentile_ms(latencies, 0.95) if latencies else None,
                "p99": _percentile_ms(latencies, 0.99) if latencies else None,
                "max": round(max(latencies) * 1000.0, 2) if latencies else None,
            },
            "ws_connections": len(sockets),
            "ws_messages_received": ws_messages,
            "ws_messages_min_per_socket": ws_min,
            "ws_messages_max_per_socket": ws_max,
            "ws_reader_errors": len(reader_errors),
            "saved_totals_match_accepted": not saved_mismatches,
            "saved_row_mismatches": len(saved_mismatches),
            "final_totals": expected_side_totals,
            "final_host_totals": host_block["totals"],
            "final_round_totals": [final_round["final_total_0"], final_round["final_total_1"]],
            "winner_side": host_block["winner_side"],
        }
        print("EMOJI_BATTLE_LOAD_METRICS " + json.dumps(metrics, sort_keys=True), flush=True)

        assert not errors, f"request errors: {errors[:10]} metrics={metrics}"
        assert not mismatches, f"accepted mismatches: {mismatches[:10]} metrics={metrics}"
        assert not reader_errors, f"ws reader errors: {reader_errors[:10]} metrics={metrics}"
        assert not saved_mismatches, f"saved mismatches: {saved_mismatches[:10]} metrics={metrics}"
        assert final_round["final_total_0"] == expected_side_totals[0]
        assert final_round["final_total_1"] == expected_side_totals[1]
        assert host_block["state"] == "finalized"
        assert host_block["totals"] == expected_side_totals
        assert host_block["winner_side"] == 0
        assert host_block["participant_counts"] == [25, 25]
        assert len(saved_rows) == PARTICIPANT_COUNT
        assert ws_messages > 0
        assert ws_min > 0
    finally:
        for task in reader_tasks:
            task.cancel()
        if reader_tasks:
            await asyncio.gather(*reader_tasks, return_exceptions=True)
        for ws in sockets:
            with contextlib.suppress(Exception):
                await ws.close()
        await asyncio.gather(
            *(participant.aclose() for participant in participants), return_exceptions=True
        )
        await asyncio.gather(
            *(load_client.aclose() for load_client in load_clients), return_exceptions=True
        )
