"""Tap-speed cache tests: state updates, grace window and restart restoration."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from app.core.time import to_iso
from app.db import write_tx
from app.modules.emoji_battle import coordinator as coordinator_module
from app.modules.emoji_battle.coordinator import BattleCoordinator
from app.schema import emoji_battle_rounds, session_blocks
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import update

from tests.helpers import (
    assert_error,
    create_published_experience,
    launch_session,
    post_json,
    signup,
)

BATTLE_CONFIG = {"title": "Fire vs Water", "emojis": ["\U0001f525", "\U0001f4a7"]}


async def _control(host: AsyncClient, session_id: str, action: str) -> dict[str, Any]:
    response = await post_json(host, f"/api/v1/sessions/{session_id}/control", {"action": action})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def _join(client_factory: Any, code: str, display_name: str) -> tuple[AsyncClient, str]:
    participant = await client_factory()
    joined = await post_json(
        participant, "/api/v1/join", {"code": code, "display_name": display_name}
    )
    assert joined.status_code == 200, joined.text
    return participant, str(joined.json()["participant"]["id"])


async def _side(client: AsyncClient, block_id: str, side: int) -> Any:
    return await post_json(
        client,
        "/api/v1/participant/emoji-battle/side",
        {"block_id": block_id, "side": side},
    )


async def _total(client: AsyncClient, block_id: str, total: int) -> Any:
    return await post_json(
        client,
        "/api/v1/participant/emoji-battle/total",
        {"block_id": block_id, "total": total},
    )


async def _make_active(
    app: FastAPI,
    session_id: str,
    block_id: str,
    *,
    elapsed_seconds: float = 5.0,
    remaining_seconds: float = 15.0,
) -> None:
    now = datetime.now(UTC)

    async def work(conn: Any) -> None:
        await conn.execute(
            update(emoji_battle_rounds)
            .where(
                emoji_battle_rounds.c.session_id == session_id,
                emoji_battle_rounds.c.block_id == block_id,
            )
            .values(
                ready_ends_at=None,
                active_started_at=to_iso(now - timedelta(seconds=elapsed_seconds)),
                active_ends_at=to_iso(now + timedelta(seconds=remaining_seconds)),
                grace_ends_at=None,
                active_elapsed_ms=0,
                paused_phase=None,
                paused_remaining_ms=None,
            )
        )
        await conn.execute(
            update(session_blocks)
            .where(
                session_blocks.c.session_id == session_id,
                session_blocks.c.block_id == block_id,
            )
            .values(state="active")
        )

    await write_tx(app.state.engine, work, session_id=session_id)
    await app.state.battle_coordinator.refresh_session(session_id)


async def _open_active_battle(
    app: FastAPI,
    client: AsyncClient,
    client_factory: Any,
    *,
    elapsed_seconds: float = 5.0,
    remaining_seconds: float = 15.0,
) -> tuple[AsyncClient, str, str]:
    await signup(client)
    published = await create_published_experience(
        client, title="Battle cache", blocks=[("emoji_battle", BATTLE_CONFIG)]
    )
    session = await launch_session(client, published["id"])
    session_id = str(session["session_id"])
    block_id = str(session["blocks"][0]["id"])
    ada, _ = await _join(client_factory, str(session["join_code"]), "Ada")
    await _control(client, session_id, "next")
    assert (await _side(ada, block_id, 0)).status_code == 200
    await _control(client, session_id, "open")
    await _make_active(
        app,
        session_id,
        block_id,
        elapsed_seconds=elapsed_seconds,
        remaining_seconds=remaining_seconds,
    )
    return ada, session_id, block_id


async def test_cached_pause_and_end_reject_taps_without_db_reads(
    app: FastAPI,
    client: AsyncClient,
    client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ada, session_id, block_id = await _open_active_battle(app, client, client_factory)
    assert (await _total(ada, block_id, 25)).json()["accepted_total"] == 25

    async def fail_read(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("tap hot path must not read the database")

    monkeypatch.setattr(coordinator_module, "read_tx", fail_read)

    await _control(client, session_id, "pause")
    assert_error(await _total(ada, block_id, 30), 409, "session_paused")

    await _control(client, session_id, "resume")
    assert (await _total(ada, block_id, 30)).json()["accepted_total"] == 30

    await _control(client, session_id, "end")
    assert_error(await _total(ada, block_id, 40), 409, "session_ended")


async def test_cached_grace_window_counts_taps_without_db_reads(
    app: FastAPI,
    client: AsyncClient,
    client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ada, _session_id, block_id = await _open_active_battle(
        app,
        client,
        client_factory,
        elapsed_seconds=20.05,
        remaining_seconds=-0.05,
    )

    async def fail_read(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("tap hot path must not read the database")

    monkeypatch.setattr(coordinator_module, "read_tx", fail_read)

    in_grace = await _total(ada, block_id, 100)
    assert in_grace.status_code == 200, in_grace.text
    body = in_grace.json()
    assert body["accepted_total"] == 100
    assert body["phase"] == "grace"
    assert 0 < int(body["remaining_ms"]) <= 1000

    higher = await _total(ada, block_id, 120)
    assert higher.status_code == 200, higher.text
    assert higher.json()["accepted_total"] == 120
    assert higher.json()["phase"] == "grace"


async def test_cached_auth_rejects_replaced_and_expired_cookie(
    app: FastAPI,
    client: AsyncClient,
    client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ada, _session_id, block_id = await _open_active_battle(app, client, client_factory)
    assert (await _total(ada, block_id, 25)).json()["accepted_total"] == 25
    token = ada.cookies.get("iep_participant")
    assert token is not None

    # Replacing the browser cookie must not fall back to Ada's cached identity.
    ada.cookies.set("iep_participant", "replaced-participant-token")
    assert_error(await _total(ada, block_id, 30), 401, "unauthenticated")

    # The original token is still served from cache without a DB read.
    ada.cookies.set("iep_participant", token)

    async def fail_read(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("cached auth hit must not read the database")

    monkeypatch.setattr(coordinator_module, "read_tx", fail_read)
    assert (await _total(ada, block_id, 30)).json()["accepted_total"] == 30

    # Expiry is checked against cached joined_at on every cache hit.
    future = datetime.now(UTC) + timedelta(hours=13)
    monkeypatch.setattr(coordinator_module, "utc_now", lambda: future)
    assert_error(await _total(ada, block_id, 35), 401, "unauthenticated")


async def test_restart_restores_round_side_and_total_cache(
    app: FastAPI,
    client: AsyncClient,
    client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await signup(client)
    published = await create_published_experience(
        client, title="Battle restart cache", blocks=[("emoji_battle", BATTLE_CONFIG)]
    )
    session = await launch_session(client, published["id"])
    session_id = str(session["session_id"])
    block_id = str(session["blocks"][0]["id"])
    code = str(session["join_code"])

    ada, _ = await _join(client_factory, code, "Ada")
    await _control(client, session_id, "next")
    assert (await _side(ada, block_id, 0)).status_code == 200
    await _control(client, session_id, "open")
    await _make_active(app, session_id, block_id)

    coordinator = app.state.battle_coordinator
    assert (await _total(ada, block_id, 25)).json()["accepted_total"] == 25
    assert await coordinator.flush_once() == [session_id]
    token = ada.cookies.get("iep_participant")
    assert token is not None

    restarted = BattleCoordinator(
        app.state.engine,
        public_app_url=app.state.settings.public_app_url,
    )
    await restarted.start()
    try:

        async def fail_loader(*_args: Any, **_kwargs: Any) -> Any:
            raise AssertionError("restored cache should serve taps without a DB reload")

        monkeypatch.setattr(coordinator_module, "_load_cache_snapshot", fail_loader)
        monkeypatch.setattr(coordinator_module, "read_tx", fail_loader)

        lower = await restarted.submit_total(
            cookie_token=token,
            block_id=block_id,
            total=5,
        )
        assert lower["accepted_total"] == 25
        assert lower["side"] == 0
        assert lower["phase"] == "active"
        assert 0 < int(lower["remaining_ms"]) <= 15_000

        higher = await restarted.submit_total(
            cookie_token=token,
            block_id=block_id,
            total=40,
        )
        assert higher["accepted_total"] == 40
        assert higher["side"] == 0
    finally:
        await restarted.stop()
