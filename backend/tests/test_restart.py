"""M4 durability test: real server process restart against the same SQLite file."""

from __future__ import annotations

import asyncio
import os
import socket
import sqlite3
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx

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
    signup,
)

BACKEND_DIR = Path(__file__).resolve().parents[1]
VOTE_BLOCKS = [
    ("welcome", WELCOME_CONFIG),
    ("poll", POLL_CONFIG),
    ("content", CONTENT_CONFIG),
]
BATTLE_CONFIG = {"title": "Fire vs Water", "emojis": ["\U0001f525", "\U0001f4a7"]}


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _start_server(db_path: Path, port: int, log_path: Path) -> subprocess.Popen[bytes]:
    base_url = f"http://127.0.0.1:{port}"
    env = os.environ.copy()
    env.update(
        {
            "DATABASE_URL": f"sqlite+aiosqlite:///{db_path.as_posix()}",
            "COOKIE_SECURE": "false",
            "PUBLIC_APP_URL": base_url,
            "ALLOWED_ORIGINS": f"{base_url},http://localhost:5173",
            "PYTHONPATH": os.pathsep.join(
                part for part in (str(BACKEND_DIR), env.get("PYTHONPATH", "")) if part
            ),
        }
    )
    with log_path.open("wb") as log:
        return subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--log-level",
                "warning",
                "--no-access-log",
            ],
            cwd=str(BACKEND_DIR),
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
        )


async def _stop_server(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return
    process.terminate()
    try:
        await asyncio.to_thread(process.wait, 10)
    except subprocess.TimeoutExpired:
        process.kill()
        await asyncio.to_thread(process.wait, 10)


def _log_text(log_path: Path) -> str:
    if not log_path.is_file():
        return "<no server log>"
    return log_path.read_text(encoding="utf-8", errors="replace")


async def _wait_ready(
    base_url: str,
    process: subprocess.Popen[bytes],
    log_path: Path,
    *,
    max_wait: float = 25.0,
) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + max_wait
    async with httpx.AsyncClient(timeout=1.0) as probe:
        while loop.time() < deadline:
            if process.poll() is not None:
                raise AssertionError(
                    f"server exited early with code {process.returncode}:\n{_log_text(log_path)}"
                )
            try:
                response = await probe.get(f"{base_url}/health")
                if response.status_code == 200:
                    return
            except httpx.HTTPError:
                pass
            await asyncio.sleep(0.05)
    raise AssertionError(f"server did not become ready:\n{_log_text(log_path)}")


async def test_votes_tallies_and_own_submission_survive_real_server_restart(
    tmp_path: Path, migrated_db: str
) -> None:
    db_path = Path(migrated_db.removeprefix("sqlite+aiosqlite:///"))
    assert db_path == tmp_path / "app.db"

    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    ws_base_url = f"ws://127.0.0.1:{port}"
    log_one = tmp_path / "server-1.log"
    log_two = tmp_path / "server-2.log"

    host = httpx.AsyncClient(base_url=base_url, timeout=15.0)
    participant_a = httpx.AsyncClient(base_url=base_url, timeout=15.0)
    participant_b = httpx.AsyncClient(base_url=base_url, timeout=15.0)
    first: subprocess.Popen[bytes] | None = None
    second: subprocess.Popen[bytes] | None = None
    try:
        first = _start_server(db_path, port, log_one)
        await _wait_ready(base_url, first, log_one)

        await signup(host)
        published = await create_published_experience(host, blocks=VOTE_BLOCKS)
        session = await launch_session(host, published["id"])
        session_id = session["session_id"]
        blocks = {block["type"]: block for block in session["blocks"]}
        poll_id = blocks["poll"]["id"]
        code = session["join_code"]

        for participant, display_name in (
            (participant_a, "Ada"),
            (participant_b, "Grace"),
        ):
            joined = await post_json(
                participant,
                "/api/v1/join",
                {"code": code, "display_name": display_name},
            )
            assert joined.status_code == 200, joined.text

        for action in ("next", "next", "open"):
            controlled = await post_json(
                host,
                f"/api/v1/sessions/{session_id}/control",
                {"action": action},
            )
            assert controlled.status_code == 200, controlled.text

        vote_a = await post_json(
            participant_a,
            "/api/v1/participant/responses",
            {"block_id": poll_id, "answer": "Coral", "idempotency_key": "restart-a"},
        )
        assert vote_a.status_code == 201, vote_a.text
        stored_a = vote_a.json()
        vote_b = await post_json(
            participant_b,
            "/api/v1/participant/responses",
            {"block_id": poll_id, "answer": "Green", "idempotency_key": "restart-b"},
        )
        assert vote_b.status_code == 201, vote_b.text

        host_before = (await host.get(f"/api/v1/sessions/{session_id}")).json()
        a_before = (await participant_a.get("/api/v1/participant/me")).json()
        b_before = (await participant_b.get("/api/v1/participant/me")).json()
        expected_tally = {
            "submission_count": 2,
            "tally": {"counts": {"Coral": 1, "Green": 1, "Blue": 0}, "total": 2},
        }
        assert host_before["poll_stats"][poll_id] == expected_tally
        assert host_before["revision"] == 7
        assert a_before["state"]["own_submission"] == {
            "id": stored_a["id"],
            "block_id": poll_id,
            "answer": "Coral",
            "created_at": stored_a["created_at"],
        }
        assert b_before["state"]["own_submission"]["answer"] == "Green"
        assert a_before["state"]["submission_count"] == 2
        assert a_before["state"]["distribution"] == expected_tally["tally"]
        assert b_before["state"]["distribution"] == expected_tally["tally"]

        # Stop the real server process and start a brand-new process on the same DB.
        await _stop_server(first)
        first = None
        second = _start_server(db_path, port, log_two)
        await _wait_ready(base_url, second, log_two)

        host_after = (await host.get(f"/api/v1/sessions/{session_id}")).json()
        assert host_after["status"] == "live"
        assert host_after["revision"] == host_before["revision"]
        assert host_after["participant_count"] == 2
        assert host_after["blocks"] == host_before["blocks"]
        assert host_after["poll_stats"][poll_id] == expected_tally

        a_after = (await participant_a.get("/api/v1/participant/me")).json()
        b_after = (await participant_b.get("/api/v1/participant/me")).json()
        assert a_after == a_before
        assert b_after == b_before
        assert a_after["state"]["own_submission"]["answer"] == "Coral"
        assert b_after["state"]["own_submission"]["answer"] == "Green"
        assert a_after["state"]["submission_count"] == 2
        assert a_after["state"]["distribution"] == expected_tally["tally"]
        assert b_after["state"]["distribution"] == expected_tally["tally"]

        # Stored idempotency record and one-vote-per-participant also survive.
        replay_a = await post_json(
            participant_a,
            "/api/v1/participant/responses",
            {"block_id": poll_id, "answer": "Coral", "idempotency_key": "restart-a"},
        )
        assert replay_a.status_code == 200, replay_a.text
        assert replay_a.json() == {**stored_a, "replayed": True}

        duplicate_a = await post_json(
            participant_a,
            "/api/v1/participant/responses",
            {"block_id": poll_id, "answer": "Blue", "idempotency_key": "restart-new"},
        )
        assert duplicate_a.status_code == 409, duplicate_a.text
        assert duplicate_a.json()["error"]["code"] == "already_submitted"
        assert duplicate_a.json()["error"]["details"]["existing_answer"] == "Coral"

        # A participant WebSocket reconnecting to the new process gets own_submission.
        ws = await open_ws(
            SimpleNamespace(ws_base_url=ws_base_url),
            f"/ws/v1/public/{session_id}",
            cookies=client_cookies(participant_a, "iep_participant"),
            origin=base_url,
        )
        try:
            initial = await recv_json(ws)
            assert initial["revision"] == host_after["revision"]
            assert initial["own_submission"]["answer"] == "Coral"
            assert initial["submission_count"] == 2
            assert initial["distribution"] == expected_tally["tally"]
        finally:
            await ws.close()
    finally:
        if first is not None:
            await _stop_server(first)
        if second is not None:
            await _stop_server(second)
        await host.aclose()
        await participant_a.aclose()
        await participant_b.aclose()


def _battle_participant_row(
    db_path: Path, session_id: str, block_id: str
) -> tuple[int, int] | None:
    with sqlite3.connect(db_path, timeout=5) as conn:
        row = conn.execute(
            "SELECT side, total FROM emoji_battle_participants "
            "WHERE session_id = ? AND block_id = ?",
            (session_id, block_id),
        ).fetchone()
    return None if row is None else (int(row[0]), int(row[1]))


async def test_battle_side_and_saved_total_survive_real_server_restart(
    tmp_path: Path, migrated_db: str
) -> None:
    db_path = Path(migrated_db.removeprefix("sqlite+aiosqlite:///"))
    assert db_path == tmp_path / "app.db"

    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    log_one = tmp_path / "battle-server-1.log"
    log_two = tmp_path / "battle-server-2.log"

    host = httpx.AsyncClient(base_url=base_url, timeout=15.0)
    participant = httpx.AsyncClient(base_url=base_url, timeout=15.0)
    first: subprocess.Popen[bytes] | None = None
    second: subprocess.Popen[bytes] | None = None
    try:
        first = _start_server(db_path, port, log_one)
        await _wait_ready(base_url, first, log_one)

        await signup(host)
        published = await create_published_experience(
            host,
            title="Battle restart",
            blocks=[("emoji_battle", BATTLE_CONFIG)],
        )
        session = await launch_session(host, published["id"])
        session_id = str(session["session_id"])
        block_id = str(session["blocks"][0]["id"])
        code = str(session["join_code"])

        joined = await post_json(participant, "/api/v1/join", {"code": code, "display_name": "Ada"})
        assert joined.status_code == 200, joined.text

        arrived = await post_json(
            host, f"/api/v1/sessions/{session_id}/control", {"action": "next"}
        )
        assert arrived.status_code == 200, arrived.text

        chosen = await post_json(
            participant,
            "/api/v1/participant/emoji-battle/side",
            {"block_id": block_id, "side": 1},
        )
        assert chosen.status_code == 200, chosen.text

        opened = await post_json(host, f"/api/v1/sessions/{session_id}/control", {"action": "open"})
        assert opened.status_code == 200, opened.text

        # Wait for the scheduler's ready -> active transition (3 s get-ready).
        loop = asyncio.get_running_loop()
        deadline = loop.time() + 10.0
        while loop.time() < deadline:
            detail = await host.get(f"/api/v1/sessions/{session_id}")
            assert detail.status_code == 200, detail.text
            if detail.json()["blocks"][0]["state"] == "active":
                break
            await asyncio.sleep(0.1)
        else:
            raise AssertionError("battle did not become active")

        reported = await post_json(
            participant,
            "/api/v1/participant/emoji-battle/total",
            {"block_id": block_id, "total": 15},
        )
        assert reported.status_code == 200, reported.text
        assert reported.json()["accepted_total"] == 15

        # Wait for the 250 ms dirty flush to persist side + total.
        deadline = loop.time() + 3.0
        row: tuple[int, int] | None = None
        while loop.time() < deadline:
            row = await asyncio.to_thread(_battle_participant_row, db_path, session_id, block_id)
            if row == (1, 15):
                break
            await asyncio.sleep(0.05)
        assert row == (1, 15), f"dirty total was not flushed: {row}"

        # Restart the real server process against the same SQLite file.
        await _stop_server(first)
        first = None
        second = _start_server(db_path, port, log_two)
        await _wait_ready(base_url, second, log_two)

        assert await asyncio.to_thread(_battle_participant_row, db_path, session_id, block_id) == (
            1,
            15,
        )
        # The new process restores the persisted total as the floor: a resent
        # lower running total is ignored and cannot double-count.
        resent = await post_json(
            participant,
            "/api/v1/participant/emoji-battle/total",
            {"block_id": block_id, "total": 5},
        )
        assert resent.status_code == 200, resent.text
        body = resent.json()
        assert body["accepted_total"] == 15
        assert body["side"] == 1
        assert body["phase"] in {"active", "grace"}
    finally:
        if first is not None:
            await _stop_server(first)
        if second is not None:
            await _stop_server(second)
        await host.aclose()
        await participant.aclose()
