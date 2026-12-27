"""M3 API tests for participant join/rejoin rules, cookies and public projection."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from app.core.security import hash_token
from app.core.time import to_iso, utc_now
from app.db import read_tx, write_tx
from app.modules.participants import service as participants_service
from app.schema import participants, sessions
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import select, update

from tests.helpers import (
    CONTENT_CONFIG,
    POLL_CONFIG,
    WELCOME_CONFIG,
    assert_error,
    create_published_experience,
    launch_session,
    post_json,
    signup,
)


def _cookie_header(response: Any, name: str = "iep_participant") -> str | None:
    for header in response.headers.get_list("set-cookie"):
        if header.startswith(f"{name}="):
            return header
    return None


def _cookie_value(response: Any, name: str = "iep_participant") -> str | None:
    header = _cookie_header(response, name)
    if header is None:
        return None
    return header.split(";", 1)[0].split("=", 1)[1]


async def _participant_rows(app: FastAPI, session_id: str) -> list[dict[str, Any]]:
    async def work(conn: Any) -> list[dict[str, Any]]:
        result = await conn.execute(
            select(participants)
            .where(participants.c.session_id == session_id)
            .order_by(participants.c.joined_at.asc(), participants.c.id.asc())
        )
        return [dict(row) for row in result.mappings().all()]

    return await read_tx(app.state.engine, work)


async def _session_row(app: FastAPI, session_id: str) -> dict[str, Any]:
    async def work(conn: Any) -> dict[str, Any]:
        result = await conn.execute(select(sessions).where(sessions.c.id == session_id))
        return dict(result.mappings().one())

    return await read_tx(app.state.engine, work)


async def test_join_new_identity_cookie_state_and_name_sanitization(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    participant = await client_factory()

    response = await post_json(
        participant,
        "/api/v1/join",
        {"code": f"  {session['join_code'].lower()}  ", "display_name": " \tAda\x00 Lovelace  "},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["participant"]["display_name"] == "Ada Lovelace"
    assert body["participant"]["id"]
    assert body["participant"]["joined_at"]
    state = body["state"]
    assert state["session_id"] == session["session_id"]
    assert state["experience_title"] == "Team Warmup"
    assert state["join_code"] == session["join_code"]
    assert state["join_url"] == session["join_url"]
    assert state["participant_count"] == 1
    assert "participants" not in state
    assert "Ada Lovelace" not in str(state)
    assert state["status"] == "lobby"
    assert state["revision"] == 1
    assert state["current_block_id"] is None
    assert state["current_block"] is None
    assert state["own_submission"] is None
    assert state["submission_count"] is None
    assert state["distribution"] is None

    cookie_header = _cookie_header(response)
    assert cookie_header is not None
    lowered = cookie_header.lower()
    assert "httponly" in lowered
    assert "samesite=lax" in lowered
    assert "path=/" in lowered
    assert "max-age=43200" in lowered
    assert "secure" not in lowered
    raw_token = _cookie_value(response)
    assert raw_token is not None and len(raw_token) >= 40

    # The database stores only the token hash, never the raw cookie token.
    rows = await _participant_rows(app, session["session_id"])
    assert len(rows) == 1
    assert rows[0]["token_hash"] == hash_token(raw_token)
    assert rows[0]["display_name"] == "Ada Lovelace"
    assert rows[0]["display_name_normalized"] == "ada lovelace"

    host_view = (await client.get(f"/api/v1/sessions/{session['session_id']}")).json()
    assert host_view["revision"] == 1
    assert host_view["participant_count"] == 1
    assert host_view["connected_count"] == 0
    assert host_view["participants"] == [
        {
            "id": body["participant"]["id"],
            "display_name": "Ada Lovelace",
            "joined_at": body["participant"]["joined_at"],
            "connected": False,
        }
    ]


async def test_join_display_name_validation_and_case_insensitive_uniqueness(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    code = session["join_code"]
    session_id = session["session_id"]

    for bad_name in ("", "   ", "\x00\x01\t", "x" * 31):
        bad_client = await client_factory()
        response = await post_json(
            bad_client, "/api/v1/join", {"code": code, "display_name": bad_name}
        )
        error = assert_error(response, 422, "validation_error")
        assert error["details"]["errors"][0]["loc"] == ["body", "display_name"]
        assert _cookie_header(response) is None

    assert await _participant_rows(app, session_id) == []
    assert (await _session_row(app, session_id))["revision"] == 0

    first = await client_factory()
    created = await post_json(first, "/api/v1/join", {"code": code, "display_name": "A\x00da"})
    assert created.status_code == 200, created.text
    assert created.json()["participant"]["display_name"] == "Ada"

    duplicate = await client_factory()
    taken = await post_json(duplicate, "/api/v1/join", {"code": code, "display_name": "  aDa  "})
    assert_error(taken, 409, "name_taken")
    assert _cookie_header(taken) is None
    assert len(await _participant_rows(app, session_id)) == 1
    # Failed joins do not bump the revision.
    assert (await _session_row(app, session_id))["revision"] == 1

    # Casefold matching catches ß/SS equivalence as well.
    sharp_s = await post_json(
        await client_factory(), "/api/v1/join", {"code": code, "display_name": "Straße"}
    )
    assert sharp_s.status_code == 200, sharp_s.text
    upper = await post_json(
        await client_factory(), "/api/v1/join", {"code": code, "display_name": "STRASSE"}
    )
    assert_error(upper, 409, "name_taken")

    # A 30-character name is accepted; the same name is fine in another session.
    thirty = "N" * 30
    ok = await post_json(
        await client_factory(), "/api/v1/join", {"code": code, "display_name": thirty}
    )
    assert ok.status_code == 200, ok.text
    other_session = await launch_session(client, published["id"])
    other_ok = await post_json(
        await client_factory(),
        "/api/v1/join",
        {"code": other_session["join_code"], "display_name": "ADA"},
    )
    assert other_ok.status_code == 200, other_ok.text


async def test_rejoin_with_cookie_returns_same_participant_and_ignores_name(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    code = session["join_code"]
    session_id = session["session_id"]
    participant = await client_factory()

    first = await post_json(participant, "/api/v1/join", {"code": code, "display_name": "Ada"})
    assert first.status_code == 200, first.text
    original_id = first.json()["participant"]["id"]
    original_cookie = _cookie_value(first)
    assert original_cookie is not None

    # Submitted display_name is ignored (even empty) and the identity is reused.
    rejoin = await post_json(participant, "/api/v1/join", {"code": code, "display_name": ""})
    assert rejoin.status_code == 200, rejoin.text
    body = rejoin.json()
    assert body["participant"]["id"] == original_id
    assert body["participant"]["display_name"] == "Ada"
    assert body["state"]["revision"] == 2
    # Rejoin does not set a new cookie.
    assert _cookie_header(rejoin) is None
    assert participant.cookies.get("iep_participant") == original_cookie

    rows = await _participant_rows(app, session_id)
    assert len(rows) == 1
    assert rows[0]["id"] == original_id
    assert rows[0]["display_name"] == "Ada"

    me = await participant.get("/api/v1/participant/me")
    assert me.status_code == 200, me.text
    assert me.json()["participant"]["id"] == original_id
    assert me.json()["state"]["revision"] == 2
    # Read-only recovery never bumps the revision.
    assert (await _session_row(app, session_id))["revision"] == 2

    host_view = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert host_view["participant_count"] == 1
    assert host_view["revision"] == 2


async def test_cookie_from_other_session_creates_new_identity_and_overwrites_cookie(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session_a = await launch_session(client, published["id"])
    session_b = await launch_session(client, published["id"])
    code_a = session_a["join_code"]
    code_b = session_b["join_code"]
    participant = await client_factory()

    joined_a = await post_json(participant, "/api/v1/join", {"code": code_a, "display_name": "Ada"})
    assert joined_a.status_code == 200, joined_a.text
    id_a = joined_a.json()["participant"]["id"]
    token_a = _cookie_value(joined_a)
    assert token_a is not None

    joined_b = await post_json(participant, "/api/v1/join", {"code": code_b, "display_name": "Ada"})
    assert joined_b.status_code == 200, joined_b.text
    id_b = joined_b.json()["participant"]["id"]
    assert id_b != id_a
    assert joined_b.json()["state"]["session_id"] == session_b["session_id"]
    token_b = _cookie_value(joined_b)
    assert token_b is not None and token_b != token_a
    assert participant.cookies.get("iep_participant") == token_b

    rows_a = await _participant_rows(app, session_a["session_id"])
    rows_b = await _participant_rows(app, session_b["session_id"])
    assert [row["id"] for row in rows_a] == [id_a]
    assert [row["id"] for row in rows_b] == [id_b]
    assert rows_a[0]["token_hash"] == hash_token(token_a)
    assert rows_b[0]["token_hash"] == hash_token(token_b)

    me = await participant.get("/api/v1/participant/me")
    assert me.status_code == 200
    assert me.json()["participant"]["id"] == id_b
    assert me.json()["state"]["session_id"] == session_b["session_id"]

    # A cookie for B is not a rejoin cookie for A: joining A again attempts a new identity.
    same_name_in_a = await post_json(
        participant, "/api/v1/join", {"code": code_a, "display_name": "Ada"}
    )
    assert_error(same_name_in_a, 409, "name_taken")
    new_name_in_a = await post_json(
        participant, "/api/v1/join", {"code": code_a, "display_name": "Grace"}
    )
    assert new_name_in_a.status_code == 200, new_name_in_a.text
    assert new_name_in_a.json()["participant"]["id"] not in {id_a, id_b}
    rows_a = await _participant_rows(app, session_a["session_id"])
    assert len(rows_a) == 2
    assert {row["display_name"] for row in rows_a} == {"Ada", "Grace"}


async def test_invalid_or_expired_cookie_recovers_through_join_but_me_returns_401(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    code = session["join_code"]
    session_id = session["session_id"]

    anonymous = await client_factory()
    unauthorized = await anonymous.get("/api/v1/participant/me")
    assert_error(unauthorized, 401, "unauthenticated")

    garbage = await client_factory()
    garbage.cookies.set("iep_participant", "not-a-real-token")
    assert_error(await garbage.get("/api/v1/participant/me"), 401, "unauthenticated")
    joined = await post_json(garbage, "/api/v1/join", {"code": code, "display_name": "Ada"})
    assert joined.status_code == 200, joined.text
    raw_cookie = _cookie_value(joined)
    assert raw_cookie and raw_cookie != "not-a-real-token"

    # Age the participant beyond the 12 h server-side expiry.
    old_joined_at = to_iso(utc_now() - timedelta(hours=13))

    async def age_participant(conn: Any) -> None:
        await conn.execute(
            update(participants)
            .where(participants.c.session_id == session_id)
            .values(joined_at=old_joined_at)
        )

    await write_tx(app.state.engine, age_participant)

    expired_client = await client_factory()
    expired_client.cookies.set("iep_participant", raw_cookie)
    assert_error(await expired_client.get("/api/v1/participant/me"), 401, "unauthenticated")
    rejoin = await post_json(
        expired_client, "/api/v1/join", {"code": code, "display_name": "New Name"}
    )
    assert rejoin.status_code == 200, rejoin.text
    assert rejoin.json()["participant"]["display_name"] == "New Name"
    assert _cookie_value(rejoin) not in (None, raw_cookie)
    assert len(await _participant_rows(app, session_id)) == 2


async def test_ended_session_join_precedence_and_me_recovery(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])
    session_id = session["session_id"]
    code = session["join_code"]
    participant = await client_factory()

    joined = await post_json(participant, "/api/v1/join", {"code": code, "display_name": "Ada"})
    assert joined.status_code == 200, joined.text
    me_before = (await participant.get("/api/v1/participant/me")).json()

    # Advance to the live welcome block, then end the session.
    started = await post_json(client, f"/api/v1/sessions/{session_id}/control", {"action": "next"})
    assert started.status_code == 200
    ended = await post_json(client, f"/api/v1/sessions/{session_id}/control", {"action": "end"})
    assert ended.status_code == 200
    revision_after_end = ended.json()["revision"]
    before_rows = await _participant_rows(app, session_id)

    # Valid cookie for this ended session still gets 409 session_ended from /join.
    blocked = await post_json(
        participant, "/api/v1/join", {"code": code, "display_name": "Changed Name"}
    )
    assert_error(blocked, 409, "session_ended")
    assert _cookie_header(blocked) is None
    after_rows = await _participant_rows(app, session_id)
    assert after_rows == before_rows
    assert (await _session_row(app, session_id))["revision"] == revision_after_end

    # A fresh visitor also gets 409 session_ended and no cookie.
    fresh = await client_factory()
    fresh_blocked = await post_json(
        fresh, "/api/v1/join", {"code": code, "display_name": "Newcomer"}
    )
    assert_error(fresh_blocked, 409, "session_ended")
    assert _cookie_header(fresh_blocked) is None
    assert _cookie_value(fresh_blocked) is None

    # Existing participant can still recover the ended state through /participant/me.
    me = await participant.get("/api/v1/participant/me")
    assert me.status_code == 200, me.text
    body = me.json()
    assert body["participant"] == me_before["participant"]
    assert body["state"]["status"] == "ended"
    assert body["state"]["revision"] == revision_after_end
    assert body["state"]["current_block"]["type"] == "welcome"
    assert body["state"]["current_block"]["state"] == "open"
    assert body["state"]["current_block"]["config"] == {
        "title": "Welcome",
        "body": "Hello there",
    }
    assert body["state"]["distribution"] is None
    assert body["state"]["own_submission"] is None


async def test_join_code_resolution_prefers_active_then_latest_ended(
    app: FastAPI, client: AsyncClient, client_factory: Any
) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session_a = await launch_session(client, published["id"])
    session_b = await launch_session(client, published["id"])
    session_c = await launch_session(client, published["id"])
    code = "AAAAAA"

    async def set_code(session_id: str, join_code: str) -> None:
        async def work(conn: Any) -> None:
            await conn.execute(
                update(sessions).where(sessions.c.id == session_id).values(join_code=join_code)
            )

        await write_tx(app.state.engine, work)

    async def end(session_id: str) -> None:
        response = await post_json(
            client, f"/api/v1/sessions/{session_id}/control", {"action": "end"}
        )
        assert response.status_code == 200, response.text

    async def set_ended_at(session_id: str, value: str) -> None:
        async def work(conn: Any) -> None:
            await conn.execute(
                update(sessions).where(sessions.c.id == session_id).values(ended_at=value)
            )

        await write_tx(app.state.engine, work)

    # A ended earlier with the reused code, B ended later, C active with the same code.
    await set_code(session_a["session_id"], code)
    await end(session_a["session_id"])
    await set_code(session_b["session_id"], code)
    await end(session_b["session_id"])
    await set_ended_at(session_a["session_id"], "2026-01-01T00:00:00.000000Z")
    await set_ended_at(session_b["session_id"], "2026-01-02T00:00:00.000000Z")
    await set_code(session_c["session_id"], code)

    joiner = await client_factory()
    joined = await post_json(joiner, "/api/v1/join", {"code": "aaaaaa", "display_name": "Ada"})
    assert joined.status_code == 200, joined.text
    assert joined.json()["state"]["session_id"] == session_c["session_id"]

    # The partial unique index forbids a second non-ended session with the same code.
    session_d = await launch_session(client, published["id"])

    async def collide(conn: Any) -> None:
        await conn.execute(
            update(sessions).where(sessions.c.id == session_d["session_id"]).values(join_code=code)
        )

    try:
        await write_tx(app.state.engine, collide)
    except Exception as exc:  # IntegrityError bubbles out of write_tx
        assert "unique" in str(exc).lower() or "constraint" in str(exc).lower()
    else:
        raise AssertionError("active join-code uniqueness was not enforced")

    # With no active session, lookup picks the most recently ended one.
    await end(session_c["session_id"])
    await set_ended_at(session_c["session_id"], "2026-01-01T12:00:00.000000Z")
    await set_ended_at(session_a["session_id"], "2026-01-01T00:00:00.000000Z")
    await set_ended_at(session_b["session_id"], "2026-01-03T00:00:00.000000Z")

    async def resolve(conn: Any) -> str | None:
        row = await participants_service._resolve_code_session(conn, code)
        return None if row is None else str(row["id"])

    resolved_id = await read_tx(app.state.engine, resolve)
    assert resolved_id == session_b["session_id"]

    ended_join = await post_json(
        await client_factory(), "/api/v1/join", {"code": code, "display_name": "Late"}
    )
    assert_error(ended_join, 409, "session_ended")


async def test_public_projection_follows_host_and_pending_poll_hides_options(
    client: AsyncClient, client_factory: Any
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
    participant = await client_factory()
    joined = await post_json(
        participant, "/api/v1/join", {"code": session["join_code"], "display_name": "Ada"}
    )
    assert joined.status_code == 200, joined.text
    assert joined.json()["state"]["current_block"] is None
    assert "Which colour" not in joined.text

    async def act(action: str) -> dict[str, Any]:
        response = await post_json(
            client, f"/api/v1/sessions/{session_id}/control", {"action": action}
        )
        assert response.status_code == 200, response.text
        return response.json()

    async def me_state() -> dict[str, Any]:
        response = await participant.get("/api/v1/participant/me")
        assert response.status_code == 200, response.text
        return response.json()["state"]

    await act("next")  # welcome opens for everyone
    welcome_state = await me_state()
    assert welcome_state["status"] == "live"
    assert welcome_state["current_block"]["type"] == "welcome"
    assert welcome_state["current_block"]["state"] == "open"
    assert welcome_state["current_block"]["config"] == {
        "title": "Welcome",
        "body": "Hello there",
    }
    assert welcome_state["current_block_id"] == welcome_state["current_block"]["id"]
    assert welcome_state["revision"] == 2
    assert "blocks" not in welcome_state
    assert "participants" not in welcome_state
    assert "poll_stats" not in welcome_state
    assert "Which colour" not in str(welcome_state)

    await act("next")  # poll becomes current but stays pending
    pending = await me_state()
    assert pending["current_block"]["type"] == "poll"
    assert pending["current_block"]["state"] == "pending"
    assert pending["current_block"]["config"] == {"question": "Which colour?"}
    assert "options" not in pending["current_block"]["config"]
    assert "Coral" not in str(pending)
    assert pending["submission_count"] is None
    assert pending["distribution"] is None
    assert pending["own_submission"] is None

    host_pending = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert host_pending["blocks"][1]["state"] == "pending"
    assert host_pending["poll_stats"][pending["current_block"]["id"]] == {
        "submission_count": 0,
        "tally": {"counts": {"Coral": 0, "Green": 0, "Blue": 0}, "total": 0},
    }

    await act("open")
    opened = await me_state()
    assert opened["current_block"]["state"] == "open"
    assert opened["current_block"]["config"] == {
        "question": "Which colour?",
        "options": ["Coral", "Green", "Blue"],
    }
    assert opened["submission_count"] == 0
    assert opened["distribution"] is None
    assert opened["own_submission"] is None

    await act("reveal")
    revealed = await me_state()
    assert revealed["current_block"]["state"] == "revealed"
    assert revealed["submission_count"] == 0
    assert revealed["distribution"] == {
        "counts": {"Coral": 0, "Green": 0, "Blue": 0},
        "total": 0,
    }
    assert revealed["own_submission"] is None

    await act("next")  # advancing hides the revealed poll and its results
    advanced = await me_state()
    assert advanced["current_block"]["type"] == "content"
    assert advanced["current_block"]["config"] == {
        "title": "Agenda",
        "body": "What we will do",
        "image_url": None,
    }
    assert advanced["distribution"] is None
    assert advanced["submission_count"] is None
    assert "Which colour" not in str(advanced)
    assert "Coral" not in str(advanced)

    # Host projection retains past poll tallies after advancing.
    host_after = (await client.get(f"/api/v1/sessions/{session_id}")).json()
    assert host_after["poll_stats"][revealed["current_block"]["id"]]["submission_count"] == 0
    assert host_after["blocks"][1]["state"] == "revealed"


async def test_join_errors_csrf_body_validation_and_unknown_code(client: AsyncClient) -> None:
    await signup(client)
    published = await create_published_experience(client)
    session = await launch_session(client, published["id"])

    missing_csrf = await client.post(
        "/api/v1/join",
        json={"code": session["join_code"], "display_name": "Ada"},
    )
    assert_error(missing_csrf, 403, "csrf_failed")

    unknown = await post_json(client, "/api/v1/join", {"code": "ZZZZZZ", "display_name": "Ada"})
    assert_error(unknown, 404, "not_found")

    missing_name = await post_json(client, "/api/v1/join", {"code": session["join_code"]})
    assert_error(missing_name, 422, "validation_error")

    blank_code = await post_json(client, "/api/v1/join", {"code": "   ", "display_name": "Ada"})
    assert_error(blank_code, 422, "validation_error")

    extra_field = await post_json(
        client,
        "/api/v1/join",
        {"code": session["join_code"], "display_name": "Ada", "session_id": "ignored"},
    )
    assert_error(extra_field, 422, "validation_error")
