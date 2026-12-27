"""M3 unit tests for pure host/public projection builders (PLAN.md §7)."""

from __future__ import annotations

from typing import Any

from app.modules.sessions.projections import (
    build_host_state,
    build_public_state,
    with_presence,
)

PUBLIC_URL = "http://localhost:5173"


def session_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "id": "sess-1",
        "experience_id": "exp-1",
        "experience_title": "Team Warmup",
        "published_revision": 2,
        "join_code": "K7M2QX",
        "status": "live",
        "revision": 5,
        "current_block_id": None,
        "created_at": "2026-01-01T00:00:00.000000Z",
        "started_at": "2026-01-01T00:01:00.000000Z",
        "ended_at": None,
    }
    row.update(overrides)
    return row


def block_row(
    block_id: str,
    block_type: str,
    position: int,
    state: str,
    config: dict[str, Any],
) -> dict[str, Any]:
    return {
        "session_id": "sess-1",
        "block_id": block_id,
        "position": position,
        "type": block_type,
        "state": state,
        "config": config,
    }


WELCOME = block_row("welcome-1", "welcome", 0, "open", {"title": "Hi", "body": "Welcome"})
POLL = block_row(
    "poll-1",
    "poll",
    1,
    "pending",
    {"question": "Pick one", "options": ["Red", "Blue", "Green"]},
)
CONTENT = block_row(
    "content-1",
    "content",
    2,
    "pending",
    {"title": "Next", "body": "Some content", "image_url": "https://example.com/a.png"},
)


def test_public_lobby_has_no_current_block() -> None:
    state = build_public_state(
        session_row(status="lobby", current_block_id=None),
        [WELCOME, POLL],
        public_app_url=PUBLIC_URL,
    )
    assert state["join_code"] == "K7M2QX"
    assert state["join_url"] == "http://localhost:5173/s/K7M2QX"
    assert state["participant_count"] == 0
    assert state["status"] == "lobby"
    assert state["revision"] == 5
    assert state["current_block"] is None
    assert state["submission_count"] is None
    assert state["distribution"] is None
    assert state["own_submission"] is None
    assert "blocks" not in state
    assert "participants" not in state
    assert "poll_stats" not in state


def test_public_projection_includes_only_aggregate_participant_count() -> None:
    state = build_public_state(
        session_row(status="lobby", current_block_id=None),
        [WELCOME, POLL],
        public_app_url=PUBLIC_URL,
        participant_count=3,
    )
    assert state["participant_count"] == 3
    assert isinstance(state["participant_count"], int)
    assert "participants" not in state
    assert "roster" not in state
    assert "Ada" not in str(state)


def test_public_display_block_includes_type_title_body_image_url_state() -> None:
    state = build_public_state(
        session_row(current_block_id="content-1"),
        [WELCOME, POLL, CONTENT],
        public_app_url=PUBLIC_URL,
    )
    current = state["current_block"]
    assert current["id"] == "content-1"
    assert current["type"] == "content"
    assert current["state"] == "pending"
    assert current["config"] == {
        "title": "Next",
        "body": "Some content",
        "image_url": "https://example.com/a.png",
    }
    assert state["submission_count"] is None
    assert state["distribution"] is None


def test_public_pending_poll_sends_question_only_and_no_options() -> None:
    state = build_public_state(
        session_row(current_block_id="poll-1"),
        [WELCOME, POLL, CONTENT],
        public_app_url=PUBLIC_URL,
        tallies={"poll-1": {"submission_count": 2, "counts": {"Red": 1, "Blue": 1}}},
    )
    current = state["current_block"]
    assert current["type"] == "poll"
    assert current["state"] == "pending"
    assert current["config"] == {"question": "Pick one"}
    assert "options" not in current["config"]
    assert state["submission_count"] is None
    assert state["distribution"] is None
    # Non-current pending blocks never appear anywhere in the public payload.
    assert "Hi" not in str(state)
    assert "Some content" not in str(state)


def test_public_open_and_closed_poll_have_options_but_no_distribution() -> None:
    for state_name in ("open", "closed"):
        poll = block_row(
            "poll-1",
            "poll",
            1,
            state_name,
            {"question": "Pick one", "options": ["Red", "Blue", "Green"]},
        )
        state = build_public_state(
            session_row(current_block_id="poll-1"),
            [WELCOME, poll, CONTENT],
            public_app_url=PUBLIC_URL,
            tallies={"poll-1": {"submission_count": 2, "counts": {"Red": 2}}},
        )
        current = state["current_block"]
        assert current["state"] == state_name
        assert current["config"]["options"] == ["Red", "Blue", "Green"]
        assert state["submission_count"] == 2
        assert state["distribution"] is None
        assert "tally" not in state
        assert "poll_stats" not in state


def test_public_revealed_poll_has_distribution_and_it_disappears_after_advance() -> None:
    revealed = block_row(
        "poll-1",
        "poll",
        1,
        "revealed",
        {"question": "Pick one", "options": ["Red", "Blue", "Green"]},
    )
    tallies = {"poll-1": {"submission_count": 3, "counts": {"Red": 2, "Blue": 1}}}
    state = build_public_state(
        session_row(current_block_id="poll-1"),
        [WELCOME, revealed, CONTENT],
        public_app_url=PUBLIC_URL,
        tallies=tallies,
    )
    assert state["distribution"] == {
        "counts": {"Red": 2, "Blue": 1, "Green": 0},
        "total": 3,
    }
    assert state["submission_count"] == 3
    assert "tallies" not in str({k: v for k, v in state.items() if k != "distribution"})

    advanced = build_public_state(
        session_row(current_block_id="content-1"),
        [WELCOME, revealed, CONTENT],
        public_app_url=PUBLIC_URL,
        tallies=tallies,
    )
    assert advanced["current_block"]["id"] == "content-1"
    assert advanced["distribution"] is None
    assert advanced["submission_count"] is None
    assert "Pick one" not in str(advanced)
    assert "Red" not in str(advanced)


def test_public_live_results_only_for_voter_snapshot() -> None:
    tallies = {"poll-1": {"submission_count": 3, "counts": {"Red": 2, "Blue": 1}}}
    expected = {"counts": {"Red": 2, "Blue": 1}, "total": 3}
    for state_name in ("open", "closed"):
        poll = block_row(
            "poll-1",
            "poll",
            1,
            state_name,
            {"question": "Pick one", "options": ["Red", "Blue"]},
        )
        shared = build_public_state(
            session_row(current_block_id="poll-1"),
            [poll],
            public_app_url=PUBLIC_URL,
            tallies=tallies,
        )
        assert shared["own_submission"] is None
        assert shared["distribution"] is None

        voter = build_public_state(
            session_row(current_block_id="poll-1"),
            [poll],
            public_app_url=PUBLIC_URL,
            tallies=tallies,
            own_submission={"answer": "Red"},
        )
        assert voter["own_submission"] == {"answer": "Red"}
        assert voter["distribution"] == expected


def test_host_projection_shows_all_blocks_roster_presence_and_tallies_at_any_state() -> None:
    participants = [
        {
            "id": "p-2",
            "display_name": "Bo",
            "joined_at": "2026-01-01T00:02:00.000000Z",
        },
        {
            "id": "p-1",
            "display_name": "Ada",
            "joined_at": "2026-01-01T00:01:00.000000Z",
        },
    ]
    tallies = {"poll-1": {"submission_count": 2, "counts": {"Red": 1, "Blue": 1}}}
    host = build_host_state(
        session_row(current_block_id="poll-1"),
        [WELCOME, POLL, CONTENT],
        participants,
        public_app_url=PUBLIC_URL,
        tallies=tallies,
    )
    assert host["join_code"] == "K7M2QX"
    assert host["join_url"] == "http://localhost:5173/s/K7M2QX"
    assert host["status"] == "live"
    assert host["revision"] == 5
    assert host["current_block_id"] == "poll-1"
    assert [block["id"] for block in host["blocks"]] == ["welcome-1", "poll-1", "content-1"]
    assert [block["state"] for block in host["blocks"]] == ["open", "pending", "pending"]
    assert host["participant_count"] == 2
    # Roster is ordered by joined_at even before presence is filled.
    assert [entry["display_name"] for entry in host["participants"]] == ["Ada", "Bo"]
    assert host["connected_count"] == 0
    assert all(entry["connected"] is False for entry in host["participants"])
    # Host sees tallies for a pending poll at any state.
    assert host["poll_stats"]["poll-1"] == {
        "submission_count": 2,
        "tally": {"counts": {"Red": 1, "Blue": 1, "Green": 0}, "total": 2},
    }
    # No public-only current block fields leak into the host shape unexpectedly.
    assert "current_block" not in host


def test_with_presence_counts_unique_roster_entries_and_returns_a_copy() -> None:
    host = build_host_state(
        session_row(),
        [WELCOME],
        [
            {"id": "p-1", "display_name": "Ada", "joined_at": "2026-01-01T00:01:00Z"},
            {"id": "p-2", "display_name": "Bo", "joined_at": "2026-01-01T00:02:00Z"},
            {"id": "p-3", "display_name": "Cy", "joined_at": "2026-01-01T00:03:00Z"},
        ],
        public_app_url=PUBLIC_URL,
    )
    decorated = with_presence(host, {"p-1", "p-3", "unknown-id"})
    assert decorated["connected_count"] == 2
    assert {entry["id"]: entry["connected"] for entry in decorated["participants"]} == {
        "p-1": True,
        "p-2": False,
        "p-3": True,
    }
    # The original snapshot was not mutated.
    assert host["connected_count"] == 0
    assert all(entry["connected"] is False for entry in host["participants"])
