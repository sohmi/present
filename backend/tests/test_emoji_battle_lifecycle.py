"""Step 4 tests: pure emoji_battle lifecycle, state machine, scheduler and recovery."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from app.core.time import to_iso
from app.db import read_tx, write_tx
from app.modules.emoji_battle.lifecycle import (
    ACTIVE_MS,
    CAP_BASE,
    CAP_PER_SECOND,
    GRACE_MS,
    READY_MS,
    BattleRound,
    active_elapsed_ms,
    advance_round,
    cap_for,
    finalize_round,
    is_accepting_totals,
    next_deadline,
    pause_round,
    phase_of,
    remaining_ms,
    resume_round,
    round_from_row,
    round_to_values,
    side_choice_allowed,
    start_round,
    winner_from_totals,
)
from app.modules.emoji_battle.scheduler import BattleScheduler
from app.modules.emoji_battle.service import recover_overdue_battles
from app.schema import emoji_battle_rounds, session_blocks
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

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
BATTLE_CONFIG = {"title": "Fire vs Water", "emojis": ["\U0001f525", "\U0001f4a7"]}


def _at(ms: int) -> datetime:
    return T0 + timedelta(milliseconds=ms)


# ---------------------------------------------------------------- pure lifecycle


def test_ready_active_grace_finalized_timeline() -> None:
    ready = start_round(T0)
    assert ready.state == "ready"
    assert phase_of(ready, T0) == "ready"
    assert remaining_ms(ready, T0) == READY_MS
    assert remaining_ms(ready, _at(1000)) == READY_MS - 1000
    assert next_deadline(ready) == _at(READY_MS)
    assert not is_accepting_totals(ready, T0)

    active = advance_round(ready, _at(READY_MS))
    assert active.state == "active"
    assert phase_of(active, _at(READY_MS)) == "active"
    assert remaining_ms(active, _at(READY_MS)) == ACTIVE_MS
    assert is_accepting_totals(active, _at(READY_MS))
    assert is_accepting_totals(active, _at(READY_MS + ACTIVE_MS - 1))
    assert not is_accepting_totals(active, _at(READY_MS + ACTIVE_MS))
    assert next_deadline(active) == _at(READY_MS + ACTIVE_MS)

    grace = advance_round(active, _at(READY_MS + ACTIVE_MS))
    assert grace.state == "active"
    assert phase_of(grace, _at(READY_MS + ACTIVE_MS)) == "grace"
    assert remaining_ms(grace, _at(READY_MS + ACTIVE_MS)) == GRACE_MS
    assert is_accepting_totals(grace, _at(READY_MS + ACTIVE_MS + GRACE_MS - 1))
    assert not is_accepting_totals(grace, _at(READY_MS + ACTIVE_MS + GRACE_MS))
    assert next_deadline(grace) == _at(READY_MS + ACTIVE_MS + GRACE_MS)

    finalized = advance_round(grace, _at(READY_MS + ACTIVE_MS + GRACE_MS))
    assert finalized.state == "finalized"
    assert phase_of(finalized, _at(READY_MS + ACTIVE_MS + GRACE_MS)) == "finalized"
    assert remaining_ms(finalized, _at(READY_MS + ACTIVE_MS + GRACE_MS)) == 0
    assert next_deadline(finalized) is None
    assert not is_accepting_totals(finalized, _at(READY_MS + ACTIVE_MS + GRACE_MS))


def test_catch_up_from_ready_to_finalized() -> None:
    ready = start_round(T0)
    late = advance_round(ready, _at(READY_MS + ACTIVE_MS + GRACE_MS + 5000))
    assert late.state == "finalized"
    assert late.finalized_at == _at(READY_MS + ACTIVE_MS + GRACE_MS)
    assert late.active_elapsed_ms == ACTIVE_MS


def test_pause_resume_freezes_ready_active_and_grace() -> None:
    # Pause during ready.
    ready = start_round(T0)
    paused_ready = pause_round(ready, _at(1000))
    assert paused_ready.state == "ready"
    assert paused_ready.paused_phase == "ready"
    assert paused_ready.paused_remaining_ms == READY_MS - 1000
    assert paused_ready.ready_ends_at is None
    assert next_deadline(paused_ready) is None
    # Time passing while paused does not advance the round.
    assert advance_round(paused_ready, _at(60_000)) == paused_ready
    assert remaining_ms(paused_ready, _at(60_000)) == READY_MS - 1000
    resumed_ready = resume_round(paused_ready, _at(10_000))
    assert resumed_ready.state == "ready"
    assert resumed_ready.paused_phase is None
    assert resumed_ready.ready_ends_at == _at(10_000 + READY_MS - 1000)

    # Pause during active: elapsed time is accumulated, paused time excluded.
    active = advance_round(ready, _at(READY_MS))
    paused_active = pause_round(active, _at(READY_MS + 5000))
    assert paused_active.paused_phase == "active"
    assert paused_active.paused_remaining_ms == ACTIVE_MS - 5000
    assert paused_active.active_elapsed_ms == 5000
    assert active_elapsed_ms(paused_active, _at(READY_MS + 50_000)) == 5000
    assert cap_for(paused_active, _at(READY_MS + 50_000)) == CAP_BASE + CAP_PER_SECOND * 5
    assert not is_accepting_totals(paused_active, _at(READY_MS + 6000))
    resumed_active = resume_round(paused_active, _at(READY_MS + 20_000))
    assert resumed_active.active_started_at == _at(READY_MS + 20_000)
    assert resumed_active.active_ends_at == _at(READY_MS + 20_000 + ACTIVE_MS - 5000)
    assert active_elapsed_ms(resumed_active, _at(READY_MS + 21_000)) == 6000
    assert cap_for(resumed_active, _at(READY_MS + 21_000)) == CAP_BASE + CAP_PER_SECOND * 6

    # Pause during grace.
    grace = advance_round(active, _at(READY_MS + ACTIVE_MS))
    paused_grace = pause_round(grace, _at(READY_MS + ACTIVE_MS + 400))
    assert paused_grace.paused_phase == "grace"
    assert paused_grace.paused_remaining_ms == GRACE_MS - 400
    assert not is_accepting_totals(paused_grace, _at(READY_MS + ACTIVE_MS + 500))
    resumed_grace = resume_round(paused_grace, _at(READY_MS + ACTIVE_MS + 10_000))
    assert resumed_grace.state == "active"
    assert resumed_grace.grace_ends_at == _at(READY_MS + ACTIVE_MS + 10_000 + GRACE_MS - 400)
    assert is_accepting_totals(resumed_grace, _at(READY_MS + ACTIVE_MS + 10_000))


def test_cap_grows_with_active_seconds_and_acceptance_window() -> None:
    active = advance_round(start_round(T0), _at(READY_MS))
    assert cap_for(active, _at(READY_MS)) == 20
    assert cap_for(active, _at(READY_MS + 999)) == 20
    assert cap_for(active, _at(READY_MS + 1000)) == 35
    assert cap_for(active, _at(READY_MS + 19_999)) == 20 + 15 * 19
    assert cap_for(active, _at(READY_MS + 20_000)) == 20 + 15 * 20
    assert cap_for(active, _at(READY_MS + 60_000)) == 20 + 15 * 20
    assert active_elapsed_ms(active, _at(READY_MS + 60_000)) == ACTIVE_MS


def test_ties_and_winner_and_side_choice_rules() -> None:
    assert winner_from_totals(0, 0) is None
    assert winner_from_totals(10, 10) is None
    assert winner_from_totals(11, 10) == 0
    assert winner_from_totals(10, 11) == 1

    finalized = finalize_round(start_round(T0), _at(1000), (7, 7))
    assert finalized.state == "finalized"
    assert finalized.winner_side is None
    assert finalized.final_total_0 == 7
    assert finalized.final_total_1 == 7
    assert finalized.finalized_at == _at(1000)

    open_round = BattleRound(state="open")
    assert side_choice_allowed(open_round, "live")
    assert side_choice_allowed(BattleRound(state="pending"), "live")
    assert not side_choice_allowed(open_round, "paused")
    assert not side_choice_allowed(open_round, "lobby")
    assert not side_choice_allowed(BattleRound(state="ready"), "live")
    assert not side_choice_allowed(BattleRound(state="active"), "live")
    assert not side_choice_allowed(BattleRound(state="finalized"), "live")


def test_round_row_roundtrip() -> None:
    round_ = pause_round(advance_round(start_round(T0), _at(READY_MS)), _at(READY_MS + 2500))
    values = round_to_values(round_)
    row = {"state": round_.state, **values}
    assert round_from_row(row) == round_
    assert round_from_row(row, state="active") == round_


# ---------------------------------------------------------------- API / DB


async def _battle_session_for_host(client: AsyncClient) -> tuple[str, str]:
    published = await create_published_experience(
        client, title="Battle night", blocks=[("emoji_battle", BATTLE_CONFIG)]
    )
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    block_id = session["blocks"][0]["id"]
    return session_id, block_id


async def _battle_session(client: AsyncClient) -> tuple[str, str]:
    await signup(client)
    return await _battle_session_for_host(client)


async def _control(client: AsyncClient, session_id: str, action: str) -> dict[str, Any]:
    response = await post_json(client, f"/api/v1/sessions/{session_id}/control", {"action": action})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def _round_row(app: FastAPI, session_id: str, block_id: str) -> dict[str, Any] | None:
    async def work(conn: Any) -> dict[str, Any] | None:
        result = await conn.execute(
            select(emoji_battle_rounds).where(
                emoji_battle_rounds.c.session_id == session_id,
                emoji_battle_rounds.c.block_id == block_id,
            )
        )
        row = result.mappings().one_or_none()
        return None if row is None else dict(row)

    return await read_tx(app.state.engine, work)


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
    coordinator = getattr(app.state, "battle_coordinator", None)
    if coordinator is not None:
        await coordinator.refresh_session(session_id)


async def test_battle_control_lifecycle_and_early_finalization(
    app: FastAPI, client: AsyncClient
) -> None:
    session_id, block_id = await _battle_session(client)

    # Arriving at the battle auto-opens it.
    state = await _control(client, session_id, "next")
    assert state["current_block_id"] == block_id
    assert state["blocks"][0]["state"] == "open"
    round_row = await _round_row(app, session_id, block_id)
    assert round_row is not None
    assert round_row["ready_ends_at"] is None

    # Host open on an open battle starts the 3-second get-ready phase.
    state = await _control(client, session_id, "open")
    assert state["blocks"][0]["state"] == "ready"
    round_row = await _round_row(app, session_id, block_id)
    assert round_row is not None
    assert round_row["ready_ends_at"] is not None

    assert_error(
        await post_json(client, f"/api/v1/sessions/{session_id}/control", {"action": "open"}),
        409,
        "already_started",
    )
    assert_error(
        await post_json(client, f"/api/v1/sessions/{session_id}/control", {"action": "close"}),
        409,
        "invalid_action",
    )

    # Early reveal finalizes immediately and is terminal.
    state = await _control(client, session_id, "reveal")
    assert state["blocks"][0]["state"] == "finalized"
    round_row = await _round_row(app, session_id, block_id)
    assert round_row is not None
    assert round_row["finalized_at"] is not None
    assert round_row["winner_side"] is None
    assert (round_row["final_total_0"], round_row["final_total_1"]) == (0, 0)
    assert_error(
        await post_json(client, f"/api/v1/sessions/{session_id}/control", {"action": "reveal"}),
        409,
        "already_revealed",
    )


async def test_battle_next_and_end_finalize_early(app: FastAPI, client: AsyncClient) -> None:
    await signup(client)
    published = await create_published_experience(
        client,
        title="Battle then content",
        blocks=[
            ("emoji_battle", BATTLE_CONFIG),
            ("content", {"title": "After", "body": "Done"}),
        ],
    )
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    battle_id = session["blocks"][0]["id"]

    await _control(client, session_id, "next")
    await _control(client, session_id, "open")
    state = await _control(client, session_id, "next")
    assert state["current_block_id"] == session["blocks"][1]["id"]
    assert state["blocks"][0]["state"] == "finalized"
    round_row = await _round_row(app, session_id, battle_id)
    assert round_row is not None
    assert round_row["finalized_at"] is not None

    # A second session ended while the battle is active finalizes it too.
    second = await launch_session(client, published["id"])
    second_id = second["session_id"]
    second_battle = second["blocks"][0]["id"]
    await _control(client, second_id, "next")
    await _control(client, second_id, "open")
    ended = await _control(client, second_id, "end")
    assert ended["status"] == "ended"
    assert ended["blocks"][0]["state"] == "finalized"
    assert await _block_state(app, second_id, second_battle) == "finalized"


async def test_battle_pause_resume_freezes_and_extends_deadlines(
    app: FastAPI, client: AsyncClient
) -> None:
    session_id, block_id = await _battle_session(client)
    await _control(client, session_id, "next")
    await _control(client, session_id, "open")

    before = await _round_row(app, session_id, block_id)
    assert before is not None
    original_ready_ends = before["ready_ends_at"]

    paused = await _control(client, session_id, "pause")
    assert paused["status"] == "paused"
    assert paused["blocks"][0]["state"] == "ready"
    paused_row = await _round_row(app, session_id, block_id)
    assert paused_row is not None
    assert paused_row["paused_phase"] == "ready"
    assert paused_row["paused_remaining_ms"] is not None
    assert paused_row["ready_ends_at"] is None

    # A paused session is not advanced by recovery or the scheduler.
    resumed = await _control(client, session_id, "resume")
    assert resumed["status"] == "live"
    resumed_row = await _round_row(app, session_id, block_id)
    assert resumed_row is not None
    assert resumed_row["paused_phase"] is None
    assert resumed_row["paused_remaining_ms"] is None
    assert resumed_row["ready_ends_at"] is not None
    assert resumed_row["ready_ends_at"] > original_ready_ends

    # Pause during active accumulates elapsed active time and excludes paused time.
    active_now = datetime.now(UTC)
    await _update_round(
        app,
        session_id,
        block_id,
        ready_ends_at=None,
        active_started_at=to_iso(active_now - timedelta(seconds=5)),
        active_ends_at=to_iso(active_now + timedelta(seconds=15)),
        active_elapsed_ms=0,
        grace_ends_at=None,
    )

    async def set_active(conn: Any) -> None:
        await conn.execute(
            update(session_blocks)
            .where(
                session_blocks.c.session_id == session_id,
                session_blocks.c.block_id == block_id,
            )
            .values(state="active")
        )

    await write_tx(app.state.engine, set_active, session_id=session_id)
    paused_active = await _control(client, session_id, "pause")
    assert paused_active["blocks"][0]["state"] == "active"
    active_row = await _round_row(app, session_id, block_id)
    assert active_row is not None
    assert active_row["paused_phase"] == "active"
    assert active_row["active_elapsed_ms"] > 0
    assert active_row["active_started_at"] is None
    assert active_row["active_ends_at"] is None
    await _control(client, session_id, "resume")
    resumed_active = await _round_row(app, session_id, block_id)
    assert resumed_active is not None
    assert resumed_active["paused_phase"] is None
    assert resumed_active["active_started_at"] is not None
    assert resumed_active["active_ends_at"] is not None


async def test_overdue_recovery_on_request_and_startup(app: FastAPI, client: AsyncClient) -> None:
    session_id, block_id = await _battle_session(client)
    await _control(client, session_id, "next")
    await _control(client, session_id, "open")

    now = datetime.now(UTC)
    ready_ends = now - timedelta(seconds=1)
    await _update_round(app, session_id, block_id, ready_ends_at=to_iso(ready_ends))
    detail = await client.get(f"/api/v1/sessions/{session_id}")
    assert detail.status_code == 200, detail.text
    assert detail.json()["blocks"][0]["state"] == "active"
    row = await _round_row(app, session_id, block_id)
    assert row is not None
    assert row["active_started_at"] == to_iso(ready_ends)
    assert row["active_ends_at"] == to_iso(ready_ends + timedelta(seconds=20))

    active_ends = now - timedelta(milliseconds=500)
    await _update_round(app, session_id, block_id, active_ends_at=to_iso(active_ends))
    detail = await client.get(f"/api/v1/sessions/{session_id}")
    assert detail.json()["blocks"][0]["state"] == "active"
    row = await _round_row(app, session_id, block_id)
    assert row is not None
    assert row["grace_ends_at"] == to_iso(active_ends + timedelta(seconds=1))

    grace_ends = now - timedelta(milliseconds=1)
    await _update_round(app, session_id, block_id, grace_ends_at=to_iso(grace_ends))
    detail = await client.get(f"/api/v1/sessions/{session_id}")
    assert detail.json()["blocks"][0]["state"] == "finalized"
    row = await _round_row(app, session_id, block_id)
    assert row is not None
    assert row["finalized_at"] == to_iso(grace_ends)
    assert row["winner_side"] is None

    # Startup recovery advances another overdue live battle.
    second_id, second_block = await _battle_session_for_host(client)
    await _control(client, second_id, "next")
    await _control(client, second_id, "open")
    await _update_round(app, second_id, second_block, ready_ends_at=to_iso(ready_ends))
    changed = await recover_overdue_battles(app.state.engine, now)
    assert second_id in changed
    assert await _block_state(app, second_id, second_block) == "active"


async def test_scheduler_injectable_clock_transitions_and_callback(
    app: FastAPI, client: AsyncClient
) -> None:
    session_id, block_id = await _battle_session(client)
    await _control(client, session_id, "next")
    await _control(client, session_id, "open")

    # Stop the app's real-clock scheduler so the fake clock is deterministic.
    await app.state.battle_scheduler.stop()

    now = [T0]
    changed: list[str] = []

    async def on_changed(changed_session_id: str) -> None:
        changed.append(changed_session_id)

    scheduler = BattleScheduler(
        app.state.engine,
        clock=lambda: now[0],
        on_changed=on_changed,
        max_sleep_seconds=0.05,
    )
    await scheduler.refresh(session_id)
    row = await _round_row(app, session_id, block_id)
    assert row is not None
    ready_ends = datetime.fromisoformat(str(row["ready_ends_at"]).replace("Z", "+00:00"))

    # Before the deadline nothing changes.
    now[0] = ready_ends - timedelta(milliseconds=1)
    assert await scheduler.tick() == []
    assert await _block_state(app, session_id, block_id) == "ready"

    # At the deadline: ready -> active.
    now[0] = ready_ends
    assert await scheduler.tick() == [session_id]
    assert await _block_state(app, session_id, block_id) == "active"
    assert changed == [session_id]

    # At active end: active -> grace (block state stays active).
    now[0] = ready_ends + timedelta(milliseconds=ACTIVE_MS)
    assert await scheduler.tick() == [session_id]
    row = await _round_row(app, session_id, block_id)
    assert row is not None
    assert row["grace_ends_at"] is not None
    assert await _block_state(app, session_id, block_id) == "active"

    # At grace end: finalized.
    now[0] = ready_ends + timedelta(milliseconds=ACTIVE_MS + GRACE_MS)
    assert await scheduler.tick() == [session_id]
    assert await _block_state(app, session_id, block_id) == "finalized"
    assert len(changed) == 3
