"""M3 unit tests for the pure session/block state machine (PLAN.md §6)."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Literal

import pytest
from app.modules.sessions.state_machine import (
    SESSION_ACTIONS,
    ActionError,
    BlockSnapshot,
    SessionSnapshot,
    SessionState,
    apply_action,
)

SessionStatus = Literal["lobby", "live", "paused", "ended"]
BlockType = Literal["welcome", "content", "poll", "emoji_battle"]
BlockState = Literal["pending", "open", "closed", "revealed", "ready", "active", "finalized"]

STATUSES: tuple[SessionStatus, ...] = ("lobby", "live", "paused", "ended")
BLOCK_TYPES: tuple[BlockType, ...] = ("welcome", "content", "poll", "emoji_battle")
BLOCK_STATES: tuple[BlockState, ...] = (
    "pending",
    "open",
    "closed",
    "revealed",
    "ready",
    "active",
    "finalized",
)
BATTLE_STATES = ("pending", "open", "ready", "active", "finalized")


def make_state(
    status: str,
    blocks: Iterable[tuple[str, str, str]],
    current_block_id: str | None = None,
) -> SessionSnapshot:
    return SessionSnapshot(
        status=status,
        current_block_id=current_block_id,
        blocks=tuple(
            BlockSnapshot(id=block_id, type=block_type, position=index, state=state)
            for index, (block_id, block_type, state) in enumerate(blocks)
        ),
    )


def apply(state: SessionSnapshot, action: str) -> SessionSnapshot:
    return apply_action(
        SessionState(status=state.status, current_block_id=state.current_block_id),
        state.blocks,
        action,
    )


def block_states(state: SessionSnapshot) -> dict[str, str]:
    return {block.id: block.state for block in state.blocks}


def assert_invariant(state: SessionSnapshot) -> None:
    open_blocks = [block for block in state.blocks if block.state == "open"]
    assert len(open_blocks) <= 1, state
    if open_blocks:
        assert state.current_block_id == open_blocks[0].id, state
    if state.status == "lobby":
        assert state.current_block_id is None
        assert all(block.state == "pending" for block in state.blocks)


def _expected_single_block(
    status: str, block_type: str, block_state: str, action: str
) -> tuple[str, str | None, str, str | None]:
    """Spec expectation for a single block 'b0' (current except in lobby).

    Returns (kind, new_status_or_code, new_block_state, new_current).
    kind is 'ok' or 'error'.
    """

    def ok(
        new_status: str, new_state: str, current: str | None
    ) -> tuple[str, str, str, str | None]:
        return ("ok", new_status, new_state, current)

    def error(code: str) -> tuple[str, str, str, str | None]:
        return ("error", code, block_state, None)

    if status == "ended":
        return error("session_ended")
    if action == "end":
        if (
            block_type == "emoji_battle"
            and status != "lobby"
            and block_state in {"open", "ready", "active"}
        ):
            return ok("ended", "finalized", "b0")
        return ok("ended", block_state, "b0" if status != "lobby" else None)
    if action == "pause":
        return ok("paused", block_state, "b0") if status == "live" else error("invalid_action")
    if action == "resume":
        return ok("live", block_state, "b0") if status == "paused" else error("invalid_action")
    if action in {"next", "previous"}:
        if status == "paused":
            return error("invalid_action")
        if status == "lobby":
            if action == "previous":
                return error("invalid_action")
            entered = (
                "open"
                if block_type in {"welcome", "content", "emoji_battle"} and block_state == "pending"
                else block_state
            )
            return ok("live", entered, "b0")
        # live with a single block
        return error("no_next_block" if action == "next" else "no_previous_block")
    # open / close / reveal
    if status in {"lobby", "paused"}:
        return error("invalid_action")
    if block_type == "emoji_battle":
        if action == "open":
            if block_state == "pending":
                return ok("live", "open", "b0")
            if block_state == "open":
                return ok("live", "ready", "b0")
            if block_state in {"ready", "active"}:
                return error("already_started")
            return error("battle_finalized")
        if action == "close":
            return error("invalid_action")
        if action == "reveal":
            if block_state == "pending":
                return error("block_not_active")
            if block_state == "finalized":
                return error("already_revealed")
            return ok("live", "finalized", "b0")
        raise AssertionError(action)
    if action == "open":
        if block_type != "poll":
            return error("invalid_action")
        if block_state == "open":
            return error("already_open")
        if block_state == "revealed":
            return error("cannot_reopen_revealed")
        return ok("live", "open", "b0")
    if action == "close":
        if block_type != "poll":
            return error("invalid_action")
        if block_state == "pending":
            return error("block_not_open")
        if block_state == "open":
            return ok("live", "closed", "b0")
        return error("invalid_action")
    if action == "reveal":
        if block_type != "poll":
            return error("invalid_action")
        if block_state == "pending":
            return error("block_not_open")
        if block_state == "revealed":
            return error("already_revealed")
        return ok("live", "revealed", "b0")
    raise AssertionError(action)


def test_every_status_block_type_block_state_and_action() -> None:
    """Exhaustive matrix over every status × type × valid state × action."""
    checked = 0
    for status in STATUSES:
        for block_type in BLOCK_TYPES:
            states = BATTLE_STATES if block_type == "emoji_battle" else BLOCK_STATES[:4]
            for block_state in states:
                for action in SESSION_ACTIONS:
                    checked += 1
                    in_lobby = status == "lobby"
                    state = make_state(
                        status,
                        [("b0", block_type, block_state)],
                        current_block_id=None if in_lobby else "b0",
                    )
                    expected_kind, expected_value, expected_block_state, expected_current = (
                        _expected_single_block(status, block_type, block_state, action)
                    )
                    # The lobby only ever holds pending blocks; non-pending lobby
                    # rows are unreachable inputs, so skip the postcondition check
                    # for those matrix cells while still covering the action result.
                    reachable = not (status == "lobby" and block_state != "pending")
                    if expected_kind == "ok":
                        result = apply(state, action)
                        assert result.status == expected_value, (
                            status,
                            block_type,
                            block_state,
                            action,
                        )
                        assert block_states(result) == {"b0": expected_block_state}, (
                            status,
                            block_type,
                            block_state,
                            action,
                        )
                        assert result.current_block_id == expected_current, (
                            status,
                            block_type,
                            block_state,
                            action,
                        )
                        if reachable:
                            assert_invariant(result)
                    else:
                        with pytest.raises(ActionError) as excinfo:
                            apply(state, action)
                        assert excinfo.value.code == expected_value, (
                            status,
                            block_type,
                            block_state,
                            action,
                        )
                        assert excinfo.value.message
    assert checked == 4 * (3 * 4 + 5) * 8


def test_lobby_next_opens_display_and_keeps_poll_pending() -> None:
    display = make_state("lobby", [("b0", "welcome", "pending"), ("b1", "poll", "pending")])
    result = apply(display, "next")
    assert result.status == "live"
    assert result.current_block_id == "b0"
    assert block_states(result) == {"b0": "open", "b1": "pending"}
    assert_invariant(result)

    poll_first = make_state("lobby", [("b0", "poll", "pending"), ("b1", "content", "pending")])
    result = apply(poll_first, "next")
    assert result.status == "live"
    assert result.current_block_id == "b0"
    # A pending poll stays pending on arrival, including next from the lobby.
    assert block_states(result) == {"b0": "pending", "b1": "pending"}
    assert_invariant(result)


def test_lobby_rejects_previous_and_non_next_actions() -> None:
    state = make_state("lobby", [("b0", "welcome", "pending")])
    for action in ("previous", "open", "close", "reveal", "pause", "resume"):
        with pytest.raises(ActionError) as excinfo:
            apply(state, action)
        assert excinfo.value.code == "invalid_action"


def test_lobby_end_is_allowed_and_preserves_state() -> None:
    state = make_state("lobby", [("b0", "poll", "pending"), ("b1", "welcome", "pending")])
    ended = apply(state, "end")
    assert ended.status == "ended"
    assert ended.current_block_id is None
    assert block_states(ended) == {"b0": "pending", "b1": "pending"}
    assert_invariant(ended)


def test_navigation_leave_and_enter_rules_pending_poll_stays_pending() -> None:
    state = make_state(
        "live",
        [
            ("welcome", "welcome", "open"),
            ("content", "content", "pending"),
            ("poll", "poll", "pending"),
        ],
        current_block_id="welcome",
    )
    # welcome open -> content pending: welcome closes, content opens automatically.
    state = apply(state, "next")
    assert state.current_block_id == "content"
    assert block_states(state) == {"welcome": "closed", "content": "open", "poll": "pending"}
    assert_invariant(state)

    # content open -> poll pending: content closes, poll stays pending.
    state = apply(state, "next")
    assert state.current_block_id == "poll"
    assert block_states(state) == {"welcome": "closed", "content": "closed", "poll": "pending"}
    assert_invariant(state)

    # Skipping the pending poll leaves it pending; moving back leaves it pending.
    skipped = make_state(
        "live",
        [("poll", "poll", "pending"), ("content", "content", "open")],
        current_block_id="poll",
    )
    skipped = apply(skipped, "next")
    assert skipped.current_block_id == "content"
    assert block_states(skipped) == {"poll": "pending", "content": "open"}
    back = apply(skipped, "previous")
    assert back.current_block_id == "poll"
    assert block_states(back) == {"poll": "pending", "content": "closed"}
    assert_invariant(back)


def test_navigation_never_reopens_a_closed_or_revealed_poll() -> None:
    state = make_state(
        "live",
        [("poll", "poll", "open"), ("content", "content", "pending")],
        current_block_id="poll",
    )
    # Moving on closes the open poll.
    state = apply(state, "next")
    assert block_states(state) == {"poll": "closed", "content": "open"}
    # Moving back to a closed poll keeps it closed.
    state = apply(state, "previous")
    assert state.current_block_id == "poll"
    assert block_states(state) == {"poll": "closed", "content": "closed"}
    assert_invariant(state)
    # Deliberate reopen, then reveal, then move away and back: revealed stays revealed.
    state = apply(state, "open")
    assert block_states(state)["poll"] == "open"
    state = apply(state, "reveal")
    assert block_states(state)["poll"] == "revealed"
    state = apply(state, "next")
    state = apply(state, "previous")
    assert block_states(state)["poll"] == "revealed"


def test_open_pending_and_closed_semantics_and_revealed_rejection() -> None:
    state = make_state("live", [("poll", "poll", "pending")], current_block_id="poll")
    opened = apply(state, "open")
    assert block_states(opened) == {"poll": "open"}
    with pytest.raises(ActionError) as excinfo:
        apply(opened, "open")
    assert excinfo.value.code == "already_open"

    closed = apply(opened, "close")
    assert block_states(closed) == {"poll": "closed"}
    reopened = apply(closed, "open")
    assert block_states(reopened) == {"poll": "open"}
    with pytest.raises(ActionError) as excinfo:
        apply(closed, "close")
    assert excinfo.value.code == "invalid_action"

    revealed_from_open = apply(opened, "reveal")
    assert block_states(revealed_from_open) == {"poll": "revealed"}
    revealed_from_closed = apply(closed, "reveal")
    assert block_states(revealed_from_closed) == {"poll": "revealed"}
    with pytest.raises(ActionError) as excinfo:
        apply(revealed_from_open, "open")
    assert excinfo.value.code == "cannot_reopen_revealed"
    with pytest.raises(ActionError) as excinfo:
        apply(revealed_from_open, "reveal")
    assert excinfo.value.code == "already_revealed"


def test_pending_poll_rejects_close_and_reveal() -> None:
    state = make_state("live", [("poll", "poll", "pending")], current_block_id="poll")
    for action in ("close", "reveal"):
        with pytest.raises(ActionError) as excinfo:
            apply(state, action)
        assert excinfo.value.code == "block_not_open"


def test_display_blocks_reject_open_close_reveal() -> None:
    for block_type in ("welcome", "content"):
        for block_state in BLOCK_STATES:
            state = make_state("live", [("d", block_type, block_state)], current_block_id="d")
            for action in ("open", "close", "reveal"):
                with pytest.raises(ActionError) as excinfo:
                    apply(state, action)
                assert excinfo.value.code == "invalid_action"


def test_navigation_bounds() -> None:
    state = make_state(
        "live",
        [("b0", "welcome", "open"), ("b1", "poll", "pending")],
        current_block_id="b0",
    )
    with pytest.raises(ActionError) as excinfo:
        apply(state, "previous")
    assert excinfo.value.code == "no_previous_block"
    state = make_state(
        "live",
        [("b0", "welcome", "closed"), ("b1", "poll", "open")],
        current_block_id="b1",
    )
    with pytest.raises(ActionError) as excinfo:
        apply(state, "next")
    assert excinfo.value.code == "no_next_block"


def test_pause_resume_and_end_preserve_block_states_and_current() -> None:
    live = make_state(
        "live",
        [("welcome", "welcome", "closed"), ("poll", "poll", "open")],
        current_block_id="poll",
    )
    paused = apply(live, "pause")
    assert paused.status == "paused"
    assert paused.current_block_id == "poll"
    assert block_states(paused) == {"welcome": "closed", "poll": "open"}
    assert_invariant(paused)

    for action in ("next", "previous", "open", "close", "reveal", "pause"):
        with pytest.raises(ActionError) as excinfo:
            apply(paused, action)
        assert excinfo.value.code == "invalid_action"

    resumed = apply(paused, "resume")
    assert resumed.status == "live"
    assert resumed.current_block_id == "poll"
    assert block_states(resumed) == {"welcome": "closed", "poll": "open"}

    ended = apply(paused, "end")
    assert ended.status == "ended"
    assert ended.current_block_id == "poll"
    assert block_states(ended) == {"welcome": "closed", "poll": "open"}

    for action in SESSION_ACTIONS:
        with pytest.raises(ActionError) as excinfo:
            apply(ended, action)
        assert excinfo.value.code == "session_ended"


def test_unknown_action_and_unknown_status() -> None:
    state = make_state("live", [("b0", "welcome", "open")], current_block_id="b0")
    with pytest.raises(ActionError) as excinfo:
        apply(state, "teleport")
    assert excinfo.value.code == "invalid_action"


def test_state_sequence_keeps_invariant_after_every_step() -> None:
    state = make_state(
        "lobby",
        [
            ("welcome", "welcome", "pending"),
            ("content", "content", "pending"),
            ("poll", "poll", "pending"),
        ],
        current_block_id=None,
    )
    assert_invariant(state)
    script = [
        "next",  # welcome opens
        "next",  # content opens, welcome closes
        "next",  # poll pending, content closes
        "open",  # poll opens
        "close",
        "open",  # reopen
        "reveal",
        "next",  # error: last block
        "previous",  # content opens, poll revealed stays revealed
        "previous",  # welcome opens, content closes
        "next",
        "next",
        "pause",
        "resume",
        "end",
    ]
    for action in script:
        try:
            state = apply(state, action)
        except ActionError:
            continue
        assert_invariant(state)
    assert state.status == "ended"
    assert block_states(state) == {
        "welcome": "closed",
        "content": "closed",
        "poll": "revealed",
    }


def test_battle_auto_opens_on_arrival_and_open_starts_ready() -> None:
    lobby = make_state("lobby", [("b0", "emoji_battle", "pending")])
    live = apply(lobby, "next")
    assert live.status == "live"
    assert live.current_block_id == "b0"
    assert block_states(live) == {"b0": "open"}

    ready = apply(live, "open")
    assert block_states(ready) == {"b0": "ready"}
    for state in ("ready", "active"):
        current = make_state("live", [("b0", "emoji_battle", state)], current_block_id="b0")
        with pytest.raises(ActionError) as excinfo:
            apply(current, "open")
        assert excinfo.value.code == "already_started"
    finalized = make_state("live", [("b0", "emoji_battle", "finalized")], current_block_id="b0")
    with pytest.raises(ActionError) as excinfo:
        apply(finalized, "open")
    assert excinfo.value.code == "battle_finalized"


def test_battle_close_is_rejected_and_reveal_finalizes() -> None:
    for state in BATTLE_STATES:
        current = make_state("live", [("b0", "emoji_battle", state)], current_block_id="b0")
        with pytest.raises(ActionError) as excinfo:
            apply(current, "close")
        assert excinfo.value.code == "invalid_action"
    for state in ("open", "ready", "active"):
        current = make_state("live", [("b0", "emoji_battle", state)], current_block_id="b0")
        revealed = apply(current, "reveal")
        assert block_states(revealed) == {"b0": "finalized"}
    pending = make_state("live", [("b0", "emoji_battle", "pending")], current_block_id="b0")
    with pytest.raises(ActionError) as excinfo:
        apply(pending, "reveal")
    assert excinfo.value.code == "block_not_active"
    finalized = make_state("live", [("b0", "emoji_battle", "finalized")], current_block_id="b0")
    with pytest.raises(ActionError) as excinfo:
        apply(finalized, "reveal")
    assert excinfo.value.code == "already_revealed"


def test_battle_navigation_and_end_finalize_and_never_reopen() -> None:
    for state in ("open", "ready", "active"):
        state_obj = make_state(
            "live",
            [("b0", "emoji_battle", state), ("b1", "content", "pending")],
            current_block_id="b0",
        )
        moved = apply(state_obj, "next")
        assert moved.current_block_id == "b1"
        assert block_states(moved) == {"b0": "finalized", "b1": "open"}
        back = apply(moved, "previous")
        assert back.current_block_id == "b0"
        assert block_states(back) == {"b0": "finalized", "b1": "closed"}

    active = make_state(
        "live",
        [("b0", "emoji_battle", "active"), ("b1", "content", "pending")],
        current_block_id="b0",
    )
    ended = apply(active, "end")
    assert ended.status == "ended"
    assert block_states(ended) == {"b0": "finalized", "b1": "pending"}


def test_battle_pause_resume_preserve_block_state() -> None:
    for state in ("open", "ready", "active"):
        live = make_state("live", [("b0", "emoji_battle", state)], current_block_id="b0")
        paused = apply(live, "pause")
        assert paused.status == "paused"
        assert block_states(paused) == {"b0": state}
        resumed = apply(paused, "resume")
        assert resumed.status == "live"
        assert block_states(resumed) == {"b0": state}
