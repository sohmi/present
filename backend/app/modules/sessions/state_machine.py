"""Pure session/block state machine shared by every control caller (PLAN.md §6).

``apply_action(session_state, blocks, action)`` is a pure function: it takes the
session's status/current block plus its block snapshots and returns a new
:class:`SessionSnapshot` (status + current block + block states) or raises
:class:`ActionError` with the API error code. It is independent of the DB layer
so it can be exhaustively unit-tested across every status × block type × block
state × action combination.

Rules implemented (PLAN.md §6):

* Session: ``lobby → live ⇄ paused → ended``.
* Block: ``pending → open → closed → revealed`` (display/poll) and
  ``pending → open → ready → active → finalized`` (emoji_battle).
* Display blocks (welcome/content) open automatically on arrival; ``revealed``
  is unreachable and ``open``/``close``/``reveal`` are rejected.
* Polls use all four states. A pending poll stays pending on arrival and needs
  the explicit host ``open`` action. ``open`` on a closed poll reopens it;
  revealed polls can never be reopened.
* Battles auto-open on arrival; ``open`` on an open battle starts the get-ready
  phase (``ready``). ``reveal``, leaving via next/previous, or ``end`` finalizes
  a battle early; ``close`` is rejected.
* Leave rule: an open block becomes closed when left via next/previous (a
  battle in open/ready/active becomes finalized); other states stay unchanged.
  Enter rule: a pending display block or pending battle opens on arrival; a
  pending poll stays pending; closed/revealed/finalized stay as they are.
* At most one block is open and an open block is always the current block.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any, Literal

SessionStatus = Literal["lobby", "live", "paused", "ended"]
BlockState = Literal["pending", "open", "closed", "revealed", "ready", "active", "finalized"]
SessionAction = Literal["next", "previous", "open", "close", "reveal", "pause", "resume", "end"]

SESSION_ACTIONS: tuple[str, ...] = (
    "next",
    "previous",
    "open",
    "close",
    "reveal",
    "pause",
    "resume",
    "end",
)
DISPLAY_BLOCK_TYPES = frozenset({"welcome", "content"})


@dataclass(frozen=True)
class BlockSnapshot:
    """The state-machine view of one session block."""

    id: str
    type: str
    position: int
    state: str


@dataclass(frozen=True)
class SessionState:
    """The state-machine input: session status and current block id."""

    status: str
    current_block_id: str | None


@dataclass(frozen=True)
class SessionSnapshot:
    """The new session state returned by :func:`apply_action`."""

    status: str
    current_block_id: str | None
    blocks: tuple[BlockSnapshot, ...]


class ActionError(Exception):
    """A rejected control action; maps directly to a 409 API error."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _invalid(message: str) -> ActionError:
    return ActionError("invalid_action", message)


def _ordered(blocks: Sequence[BlockSnapshot]) -> list[BlockSnapshot]:
    return sorted(blocks, key=lambda block: (block.position, block.id))


def _set_block_state(
    blocks: list[BlockSnapshot], block_id: str, new_state: str
) -> list[BlockSnapshot]:
    return [replace(block, state=new_state) if block.id == block_id else block for block in blocks]


def _current_block(state: SessionState, ordered: Sequence[BlockSnapshot]) -> BlockSnapshot:
    if state.current_block_id is None:
        raise _invalid("This session has no current block.")
    for block in ordered:
        if block.id == state.current_block_id:
            return block
    raise _invalid("The current block is missing from this session.")


def _enter_block(block: BlockSnapshot) -> BlockSnapshot:
    """Enter rule: pending display/battle opens; pending poll stays pending."""
    if block.state == "pending" and (
        block.type in DISPLAY_BLOCK_TYPES or block.type == "emoji_battle"
    ):
        return replace(block, state="open")
    return block


def _leave_block(block: BlockSnapshot) -> BlockSnapshot:
    """Leave rule: open poll closes; active battle finalizes; others unchanged."""
    if block.type == "emoji_battle":
        if block.state in {"open", "ready", "active"}:
            return replace(block, state="finalized")
        return block
    if block.state == "open":
        return replace(block, state="closed")
    return block


def _apply_next_previous(
    state: SessionState, ordered: list[BlockSnapshot], action: str
) -> SessionSnapshot:
    if state.status == "lobby":
        if action == "next":
            if not ordered:
                raise ActionError("no_next_block", "This session has no blocks.")
            target = _enter_block(ordered[0])
            lobby_blocks = [target if block.id == target.id else block for block in ordered]
            return SessionSnapshot(
                status="live",
                current_block_id=target.id,
                blocks=tuple(lobby_blocks),
            )
        raise _invalid("There is no current block in the lobby.")

    current = _current_block(state, ordered)
    current_index = next(index for index, block in enumerate(ordered) if block.id == current.id)
    if action == "next":
        if current_index >= len(ordered) - 1:
            raise ActionError("no_next_block", "There is no next block.")
        target_index = current_index + 1
    else:
        if current_index == 0:
            raise ActionError("no_previous_block", "There is no previous block.")
        target_index = current_index - 1

    left = _leave_block(current)
    target = _enter_block(ordered[target_index])
    blocks: list[BlockSnapshot] = []
    for index, block in enumerate(ordered):
        if index == current_index:
            blocks.append(left)
        elif index == target_index:
            blocks.append(target)
        else:
            blocks.append(block)
    return SessionSnapshot(
        status=state.status,
        current_block_id=target.id,
        blocks=tuple(blocks),
    )


def apply_action(
    session_state: SessionState, blocks: Sequence[BlockSnapshot], action: str
) -> SessionSnapshot:
    """Apply one host control action, returning the new state or raising ActionError."""
    if action not in SESSION_ACTIONS:
        raise _invalid("Unknown session action.")

    ordered = _ordered(blocks)

    if session_state.status == "ended":
        raise ActionError("session_ended", "This session has ended.")

    if action == "end":
        ended_blocks = list(ordered)
        if session_state.current_block_id is not None:
            for index, block in enumerate(ended_blocks):
                if (
                    block.id == session_state.current_block_id
                    and block.type == "emoji_battle"
                    and block.state in {"open", "ready", "active"}
                ):
                    ended_blocks[index] = replace(block, state="finalized")
        return SessionSnapshot(
            status="ended",
            current_block_id=session_state.current_block_id,
            blocks=tuple(ended_blocks),
        )

    if action == "pause":
        if session_state.status != "live":
            raise _invalid("Only a live session can be paused.")
        return SessionSnapshot(
            status="paused",
            current_block_id=session_state.current_block_id,
            blocks=tuple(ordered),
        )

    if action == "resume":
        if session_state.status != "paused":
            raise _invalid("Only a paused session can be resumed.")
        return SessionSnapshot(
            status="live",
            current_block_id=session_state.current_block_id,
            blocks=tuple(ordered),
        )

    if action in {"next", "previous"}:
        if session_state.status == "paused":
            raise _invalid("Resume the session before moving between blocks.")
        return _apply_next_previous(session_state, ordered, action)

    # Remaining actions are only valid with a current block in a live session.
    if session_state.status == "lobby":
        raise _invalid(f"Action '{action}' is not allowed in the lobby.")
    if session_state.status == "paused":
        raise _invalid("Resume the session before using block controls.")

    current = _current_block(session_state, ordered)
    is_poll = current.type == "poll"
    is_battle = current.type == "emoji_battle"

    if action == "open":
        if is_battle:
            if current.state == "pending":
                new_state = "open"
            elif current.state == "open":
                new_state = "ready"
            elif current.state in {"ready", "active"}:
                raise ActionError("already_started", "This battle has already started.")
            else:
                raise ActionError("battle_finalized", "This battle has already finished.")
            return SessionSnapshot(
                status=session_state.status,
                current_block_id=session_state.current_block_id,
                blocks=tuple(_set_block_state(ordered, current.id, new_state)),
            )
        if not is_poll:
            raise _invalid("Only a poll can be opened.")
        if current.state == "open":
            raise ActionError("already_open", "This poll is already open.")
        if current.state == "revealed":
            raise ActionError("cannot_reopen_revealed", "A revealed poll cannot be reopened.")
        # pending -> open (Open poll), closed -> open (Reopen poll)
        return SessionSnapshot(
            status=session_state.status,
            current_block_id=session_state.current_block_id,
            blocks=tuple(_set_block_state(ordered, current.id, "open")),
        )

    if action == "close":
        if not is_poll:
            raise _invalid("Only a poll can be closed.")
        if current.state == "pending":
            raise ActionError("block_not_open", "This poll is not open.")
        if current.state != "open":
            raise _invalid("Only an open poll can be closed.")
        return SessionSnapshot(
            status=session_state.status,
            current_block_id=session_state.current_block_id,
            blocks=tuple(_set_block_state(ordered, current.id, "closed")),
        )

    if action == "reveal":
        if is_battle:
            if current.state == "pending":
                raise ActionError("block_not_active", "This battle is not open.")
            if current.state == "finalized":
                raise ActionError("already_revealed", "This battle has already finished.")
            return SessionSnapshot(
                status=session_state.status,
                current_block_id=session_state.current_block_id,
                blocks=tuple(_set_block_state(ordered, current.id, "finalized")),
            )
        if not is_poll:
            raise _invalid("Only a poll can be revealed.")
        if current.state == "pending":
            raise ActionError("block_not_open", "This poll is not open.")
        if current.state == "revealed":
            raise ActionError("already_revealed", "This poll is already revealed.")
        # open or closed -> revealed (no close required)
        return SessionSnapshot(
            status=session_state.status,
            current_block_id=session_state.current_block_id,
            blocks=tuple(_set_block_state(ordered, current.id, "revealed")),
        )

    raise _invalid("Unknown session action.")


def state_from_rows(
    session_row: Any, block_rows: Sequence[Any]
) -> tuple[SessionState, list[BlockSnapshot]]:
    """Build the pure state-machine input from DB mapping rows."""
    state = SessionState(
        status=str(session_row["status"]),
        current_block_id=(
            None
            if session_row["current_block_id"] is None
            else str(session_row["current_block_id"])
        ),
    )
    blocks = [
        BlockSnapshot(
            id=str(row["block_id"]),
            type=str(row["type"]),
            position=int(row["position"]),
            state=str(row["state"]),
        )
        for row in block_rows
    ]
    return state, blocks
