"""Step 5 tests: side choice, in-memory running totals, 250 ms flush and finalisation flush."""

from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from app.core.time import to_iso
from app.db import read_tx, write_tx
from app.modules.emoji_battle.lifecycle import ACTIVE_MS
from app.schema import (
    emoji_battle_participants,
    emoji_battle_rounds,
    session_blocks,
    sessions,
)
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import select, update

from tests.helpers import (
    assert_error,
    create_published_experience,
    launch_session,
    post_json,
    signup,
)

BATTLE_CONFIG = {"title": "Fire vs Water", "emojis": ["\U0001f525", "\U0001f4a7"]}


async def _battle_session(host: AsyncClient) -> tuple[str, str]:
    await signup(host)
    published = await create_published_experience(
        host, title="Battle night", blocks=[("emoji_battle", BATTLE_CONFIG)]
    )
    session = await launch_session(host, published["id"])
    return str(session["session_id"]), str(session["blocks"][0]["id"])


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


async def _block_state(app: FastAPI, session_id: str, block_id: str) -> str:
    async def work(conn: Any) -> str:
        result = await conn.execute(
            select(session_blocks.c.state).where(
                session_blocks.c.session_id == session_id,
                session_blocks.c.block_id == block_id,
            )
        )
        return str(result.scalar_one())

    return await read_tx(app.state.engine, work)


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


# ----------------------------------------------------------------- side choice


async def test_side_selection_locks_and_validates_state(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id = await _battle_session(client)
    lobby_participant = await client_factory()
    joined = await post_json(
        lobby_participant,
        "/api/v1/join",
        {"code": (await _session_row(app, session_id))["join_code"], "display_name": "Ada"},
    )
    assert joined.status_code == 200, joined.text
    ada_id = str(joined.json()["participant"]["id"])
    ada = lobby_participant

    # Lobby sessions reject side choice with session_not_live.
    assert_error(await _side(ada, block_id, 0), 409, "session_not_live")

    await _control(client, session_id, "next")
    assert_error(await _side(ada, str(uuid.uuid4()), 0), 409, "block_not_active")
    for invalid in (2, -1, True, "0", 0.0, None):
        assert_error(await _side(ada, block_id, invalid), 422, "validation_error")

    before = await _session_row(app, session_id)
    chosen = await _side(ada, block_id, 0)
    assert chosen.status_code == 200, chosen.text
    body = chosen.json()
    assert body["participant"]["id"] == ada_id
    assert body["state"]["current_block"]["id"] == block_id
    row = await _battle_participant_row(app, session_id, block_id, ada_id)
    assert row is not None
    assert (row["side"], row["total"]) == (0, 0)
    after = await _session_row(app, session_id)
    assert after["revision"] == int(before["revision"]) + 1

    # Same side is idempotent (no extra revision/broadcast); other side is locked.
    same = await _side(ada, block_id, 0)
    assert same.status_code == 200, same.text
    assert (await _session_row(app, session_id))["revision"] == after["revision"]
    assert_error(await _side(ada, block_id, 1), 409, "side_locked")

    # Once the round starts (ready/active/finalized), side selection is closed.
    await _control(client, session_id, "open")
    assert_error(await _side(ada, block_id, 0), 409, "side_selection_closed")
    await _control(client, session_id, "pause")
    assert_error(await _side(ada, block_id, 0), 409, "session_paused")
    await _control(client, session_id, "resume")
    await _control(client, session_id, "end")
    assert_error(await _side(ada, block_id, 0), 409, "session_ended")


# ----------------------------------------------------------------- running totals


async def test_total_cap_lower_ignored_and_no_db_write_per_request(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id = await _battle_session(client)
    session = await _session_row(app, session_id)
    ada, ada_id = await _join(client_factory, str(session["join_code"]), "Ada")
    await _control(client, session_id, "next")
    assert (await _side(ada, block_id, 0)).status_code == 200
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id, elapsed_seconds=5, remaining_seconds=15)

    coordinator = app.state.battle_coordinator
    await coordinator.stop()
    revision_before = int((await _session_row(app, session_id))["revision"])

    first = await _total(ada, block_id, 10)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["accepted_total"] == 10
    assert body["side"] == 0
    assert body["phase"] == "active"
    assert body["remaining_ms"] is not None and body["remaining_ms"] > 0

    assert (await _total(ada, block_id, 50)).json()["accepted_total"] == 50
    # Lower and resent totals never decrease or double-count.
    assert (await _total(ada, block_id, 20)).json()["accepted_total"] == 50
    assert (await _total(ada, block_id, 50)).json()["accepted_total"] == 50
    # 20 + 15 * floor(5 active seconds) = 95.
    assert (await _total(ada, block_id, 500)).json()["accepted_total"] == 95
    assert (await _total(ada, block_id, 95)).json()["accepted_total"] == 95

    # No DB write or broadcast occurs per total request.
    row = await _battle_participant_row(app, session_id, block_id, ada_id)
    assert row is not None
    assert row["total"] == 0
    assert int((await _session_row(app, session_id))["revision"]) == revision_before

    # The cap grows with elapsed active time (20 + 15 * 10 = 170).
    now = datetime.now(UTC)
    await _update_round(
        app,
        session_id,
        block_id,
        active_started_at=to_iso(now - timedelta(seconds=10)),
        active_ends_at=to_iso(now + timedelta(seconds=10)),
    )
    assert (await _total(ada, block_id, 200)).json()["accepted_total"] == 170
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 0
    assert int((await _session_row(app, session_id))["revision"]) == revision_before


async def test_total_rejections_for_side_block_and_session_state(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id = await _battle_session(client)
    session = await _session_row(app, session_id)
    ada, _ = await _join(client_factory, str(session["join_code"]), "Ada")
    await _control(client, session_id, "next")

    # Open (not active) battle rejects totals.
    assert_error(await _total(ada, block_id, 1), 409, "battle_not_active")
    assert_error(await _total(ada, str(uuid.uuid4()), 1), 409, "block_not_active")
    assert (await _side(ada, block_id, 0)).status_code == 200
    await _control(client, session_id, "open")
    assert_error(await _total(ada, block_id, 1), 409, "battle_not_active")

    await _make_active(app, session_id, block_id)
    ben, _ = await _join(client_factory, str(session["join_code"]), "Ben")
    assert_error(await _total(ben, block_id, 5), 409, "side_not_chosen")
    for invalid in (-1, True, "5", 1.5, None):
        assert_error(await _total(ada, block_id, invalid), 422, "validation_error")

    await _control(client, session_id, "pause")
    assert_error(await _total(ada, block_id, 5), 409, "session_paused")
    await _control(client, session_id, "resume")
    await _control(client, session_id, "end")
    assert_error(await _total(ada, block_id, 5), 409, "session_ended")

    # Unauthenticated participant is rejected.
    stranger = await client_factory()
    assert_error(await _total(stranger, block_id, 5), 401, "unauthenticated")


async def test_grace_window_accepts_and_rejects_more_than_one_second_after_end(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id = await _battle_session(client)
    session = await _session_row(app, session_id)
    ada, ada_id = await _join(client_factory, str(session["join_code"]), "Ada")
    await _control(client, session_id, "next")
    assert (await _side(ada, block_id, 0)).status_code == 200
    await _control(client, session_id, "open")

    coordinator = app.state.battle_coordinator
    await coordinator.stop()

    now = datetime.now(UTC)
    await _update_round(
        app,
        session_id,
        block_id,
        ready_ends_at=None,
        active_started_at=to_iso(now - timedelta(seconds=20)),
        active_ends_at=to_iso(now + timedelta(seconds=10)),
        grace_ends_at=None,
        active_elapsed_ms=0,
    )
    await _set_block_state(app, session_id, block_id, "active")
    assert (await _total(ada, block_id, 100)).json()["accepted_total"] == 100

    # Move active end 50 ms into the past: the server lazily transitions to
    # grace and still accepts an in-flight total during the 1 s window.
    grace_now = datetime.now(UTC)
    active_end = grace_now - timedelta(milliseconds=50)
    await _update_round(
        app,
        session_id,
        block_id,
        active_started_at=to_iso(active_end - timedelta(seconds=20)),
        active_ends_at=to_iso(active_end),
        grace_ends_at=None,
    )
    in_grace = await _total(ada, block_id, 120)
    assert in_grace.status_code == 200, in_grace.text
    grace_body = in_grace.json()
    assert grace_body["accepted_total"] == 120
    assert grace_body["phase"] == "grace"
    assert 0 < int(grace_body["remaining_ms"]) <= 1000
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 0

    # More than 1 s after active time ended the round finalizes before
    # rejecting, and the dirty accepted total is flushed into the final result.
    late_now = datetime.now(UTC)
    await _update_round(
        app,
        session_id,
        block_id,
        active_ends_at=to_iso(late_now - timedelta(milliseconds=1100)),
        grace_ends_at=to_iso(late_now - timedelta(milliseconds=100)),
    )
    assert_error(await _total(ada, block_id, 500), 409, "battle_finalized")
    assert await _block_state(app, session_id, block_id) == "finalized"
    round_row = await _round_row(app, session_id, block_id)
    assert round_row["finalized_at"] is not None
    assert (round_row["final_total_0"], round_row["final_total_1"]) == (120, 0)
    assert round_row["winner_side"] == 0
    participant_row = await _battle_participant_row(app, session_id, block_id, ada_id)
    assert participant_row is not None
    assert participant_row["total"] == 120


async def test_early_reveal_flushes_dirty_totals_before_finalisation(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id = await _battle_session(client)
    session = await _session_row(app, session_id)
    ada, ada_id = await _join(client_factory, str(session["join_code"]), "Ada")
    await _control(client, session_id, "next")
    assert (await _side(ada, block_id, 0)).status_code == 200
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id)

    coordinator = app.state.battle_coordinator
    await coordinator.stop()
    assert (await _total(ada, block_id, 40)).json()["accepted_total"] == 40
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 0

    revision_before = int((await _session_row(app, session_id))["revision"])
    revealed = await _control(client, session_id, "reveal")
    assert revealed["blocks"][0]["state"] == "finalized"
    row = await _round_row(app, session_id, block_id)
    assert (row["final_total_0"], row["final_total_1"]) == (40, 0)
    assert row["winner_side"] == 0
    participant_row = await _battle_participant_row(app, session_id, block_id, ada_id)
    assert participant_row is not None
    assert participant_row["total"] == 40
    # Flush and finalisation share the reveal transaction: one revision bump.
    assert int((await _session_row(app, session_id))["revision"]) == revision_before + 1
    assert_error(await _total(ada, block_id, 50), 409, "battle_finalized")


# ------------------------------------------------------------------ persistence


async def test_dirty_totals_flush_grouped_with_one_revision_and_broadcast(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id = await _battle_session(client)
    session = await _session_row(app, session_id)
    code = str(session["join_code"])
    ada, ada_id = await _join(client_factory, code, "Ada")
    ben, ben_id = await _join(client_factory, code, "Ben")
    await _control(client, session_id, "next")
    assert (await _side(ada, block_id, 0)).status_code == 200
    assert (await _side(ben, block_id, 1)).status_code == 200
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id, elapsed_seconds=5)

    coordinator = app.state.battle_coordinator
    await coordinator.stop()
    broadcasts: list[tuple[str, int]] = []
    original = coordinator.on_broadcast

    def record(
        changed_session_id: str,
        host_state: Any,
        public_state: Any,
        own_submissions: Any,
    ) -> None:
        broadcasts.append((changed_session_id, int(host_state["revision"])))
        if original is not None:
            original(changed_session_id, host_state, public_state, own_submissions)

    coordinator.on_broadcast = record

    revision_before = int((await _session_row(app, session_id))["revision"])
    assert (await _total(ada, block_id, 10)).json()["accepted_total"] == 10
    assert (await _total(ben, block_id, 20)).json()["accepted_total"] == 20
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 0
    assert (await _battle_participant_row(app, session_id, block_id, ben_id))["total"] == 0
    assert int((await _session_row(app, session_id))["revision"]) == revision_before
    assert broadcasts == []

    changed = await coordinator.flush_once()
    assert changed == [session_id]
    assert len(broadcasts) == 1
    assert broadcasts[0] == (session_id, revision_before + 1)
    assert int((await _session_row(app, session_id))["revision"]) == revision_before + 1
    ada_row = await _battle_participant_row(app, session_id, block_id, ada_id)
    ben_row = await _battle_participant_row(app, session_id, block_id, ben_id)
    assert ada_row is not None and ada_row["total"] == 10
    assert ben_row is not None and ben_row["total"] == 20

    # Nothing left dirty: a second tick writes/broadcasts nothing.
    assert await coordinator.flush_once() == []
    assert len(broadcasts) == 1
    assert int((await _session_row(app, session_id))["revision"]) == revision_before + 1


async def test_background_flusher_persists_dirty_totals_periodically(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id = await _battle_session(client)
    session = await _session_row(app, session_id)
    ada, ada_id = await _join(client_factory, str(session["join_code"]), "Ada")
    await _control(client, session_id, "next")
    assert (await _side(ada, block_id, 0)).status_code == 200
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id, elapsed_seconds=5)

    coordinator = app.state.battle_coordinator
    assert coordinator.flush_interval == 0.25
    broadcasts: list[str] = []
    original = coordinator.on_broadcast

    def record(
        changed_session_id: str,
        host_state: Any,
        public_state: Any,
        own_submissions: Any,
    ) -> None:
        broadcasts.append(changed_session_id)
        if original is not None:
            original(changed_session_id, host_state, public_state, own_submissions)

    coordinator.on_broadcast = record

    revision_before = int((await _session_row(app, session_id))["revision"])
    assert (await _total(ada, block_id, 10)).json()["accepted_total"] == 10
    # The background loop persists within a few 250 ms ticks.
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 2.0
    row = None
    while loop.time() < deadline:
        row = await _battle_participant_row(app, session_id, block_id, ada_id)
        if row is not None and row["total"] == 10:
            break
        await asyncio.sleep(0.05)
    assert row is not None and row["total"] == 10
    assert broadcasts == [session_id]
    assert int((await _session_row(app, session_id))["revision"]) == revision_before + 1


async def test_round_summary_logs_counts_once_and_redacts_sensitive_values(
    app: FastAPI,
    client: AsyncClient,
    client_factory: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    session_id, block_id = await _battle_session(client)
    session = await _session_row(app, session_id)
    code = str(session["join_code"])
    ada, _ = await _join(client_factory, code, "Ada Lovelace")
    ben, _ = await _join(client_factory, code, "Grace Hopper")
    carole, _ = await _join(client_factory, code, "Carole")
    await _control(client, session_id, "next")
    assert (await _side(ada, block_id, 0)).status_code == 200
    assert (await _side(ben, block_id, 1)).status_code == 200
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id, elapsed_seconds=5, remaining_seconds=15)

    coordinator = app.state.battle_coordinator
    await coordinator.stop()
    caplog.set_level(logging.INFO, logger="app.modules.emoji_battle.coordinator")

    assert (await _total(ada, block_id, 10)).status_code == 200
    assert (await _total(ben, block_id, 20)).status_code == 200
    assert (await _total(ada, block_id, 15)).status_code == 200
    assert_error(await _total(carole, block_id, 5), 409, "side_not_chosen")
    await coordinator.flush_once()

    revealed = await _control(client, session_id, "reveal")
    assert revealed["blocks"][0]["state"] == "finalized"
    # Repeated finalisation cleanup / late taps must not emit another summary.
    await coordinator.finish_finalizing(session_id, committed=True)
    assert_error(await _total(ada, block_id, 99), 409, "battle_finalized")

    messages = [
        record.getMessage()
        for record in caplog.records
        if record.name == "app.modules.emoji_battle.coordinator"
        and "emoji_battle round summary" in record.getMessage()
    ]
    assert len(messages) == 1
    message = messages[0]
    assert f"session_id={session_id}" in message
    assert f"block_id={block_id}" in message
    assert "players=2 " in message
    assert "accepted_taps=3 " in message
    assert "rejected_taps=1 " in message
    slowest = next(part for part in message.split() if part.startswith("slowest_save_ms="))
    assert float(slowest.split("=", 1)[1]) >= 0.0
    participant_cookie = ada.cookies.get("iep_participant") or "missing-cookie"
    for sensitive in (code, "Ada Lovelace", "Grace Hopper", "Carole", participant_cookie):
        assert sensitive not in message


async def test_concurrent_totals_serialize_without_lost_updates(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    session_id, block_id = await _battle_session(client)
    session = await _session_row(app, session_id)
    code = str(session["join_code"])
    ada, ada_id = await _join(client_factory, code, "Ada")
    ben, ben_id = await _join(client_factory, code, "Ben")
    await _control(client, session_id, "next")
    assert (await _side(ada, block_id, 0)).status_code == 200
    assert (await _side(ben, block_id, 1)).status_code == 200
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id, elapsed_seconds=10)

    coordinator = app.state.battle_coordinator
    await coordinator.stop()
    ada_totals = [10, 20, 30, 40, 50, 60]
    ben_totals = [5, 15, 25, 35, 45, 55]
    responses = await asyncio.gather(
        *(_total(ada, block_id, value) for value in ada_totals),
        *(_total(ben, block_id, value) for value in ben_totals),
    )
    for response in responses:
        assert response.status_code == 200, response.text
    assert (await _total(ada, block_id, 60)).json()["accepted_total"] == 60
    assert (await _total(ben, block_id, 55)).json()["accepted_total"] == 55

    assert await coordinator.flush_once() == [session_id]
    assert (await _battle_participant_row(app, session_id, block_id, ada_id))["total"] == 60
    assert (await _battle_participant_row(app, session_id, block_id, ben_id))["total"] == 55
    await _control(client, session_id, "reveal")
    final_round = await _round_row(app, session_id, block_id)
    assert (final_round["final_total_0"], final_round["final_total_1"]) == (60, 55)
    assert final_round["winner_side"] == 0
    assert ACTIVE_MS == 20_000
