"""Pure host/public projection builders (PLAN.md §7).

Every payload is a complete, authoritative snapshot. Host and public payloads
are built from rows read inside the same transaction as the revision bump; the
in-process WebSocket registry only contributes presence (connected count and
roster connected flags), which the sender applies immediately before sending.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any


def join_url(public_app_url: str, join_code: str) -> str:
    return f"{public_app_url.rstrip('/')}/s/{join_code}"


def _config(row: Any) -> dict[str, Any]:
    raw = row["config"]
    return dict(raw) if isinstance(raw, Mapping) else {}


def _poll_options(block: Any) -> list[str]:
    config = _config(block)
    raw_options = config.get("options")
    if not isinstance(raw_options, list):
        return []
    return [str(option) for option in raw_options]


def _option_counts(options: Sequence[str], raw_counts: Any | None) -> dict[str, int]:
    counts: dict[str, int] = {}
    source = raw_counts or {}
    for option in options:
        value = source.get(option, 0)
        counts[option] = int(value) if isinstance(value, (int, float)) else 0
    return counts


def _poll_tally(block: Any, tallies: Mapping[str, Any], block_id: str) -> dict[str, Any]:
    entry = tallies.get(block_id) or {}
    counts = _option_counts(_poll_options(block), entry.get("counts"))
    raw_submission_count = entry.get("submission_count", sum(counts.values()))
    submission_count = int(raw_submission_count) if isinstance(raw_submission_count, int) else 0
    return {
        "submission_count": submission_count,
        "tally": {"counts": counts, "total": sum(counts.values())},
    }


def build_host_state(
    session_row: Any,
    block_rows: Sequence[Any],
    participant_rows: Sequence[Any],
    *,
    public_app_url: str,
    tallies: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Build the private host projection.

    Presence fields (``connected_count`` and each roster entry's ``connected``)
    are placeholders here; :func:`with_presence` fills them from the in-process
    registry immediately before a send (or for a REST response).
    """
    session_id = str(session_row["id"])
    join_code = str(session_row["join_code"])
    tally_source: Mapping[str, Any] = tallies or {}
    blocks: list[dict[str, Any]] = []
    poll_stats: dict[str, dict[str, Any]] = {}
    for row in sorted(block_rows, key=lambda item: (int(item["position"]), str(item["block_id"]))):
        block_id = str(row["block_id"])
        block_type = str(row["type"])
        blocks.append(
            {
                "id": block_id,
                "position": int(row["position"]),
                "type": block_type,
                "state": str(row["state"]),
                "config": _config(row),
            }
        )
        if block_type == "poll":
            poll_stats[block_id] = _poll_tally(row, tally_source, block_id)

    participants = [
        {
            "id": str(row["id"]),
            "display_name": str(row["display_name"]),
            "joined_at": str(row["joined_at"]),
            "connected": False,
        }
        for row in sorted(
            participant_rows, key=lambda item: (str(item["joined_at"]), str(item["id"]))
        )
    ]
    return {
        "session_id": session_id,
        "experience_id": str(session_row["experience_id"]),
        "experience_title": str(session_row["experience_title"]),
        "published_revision": int(session_row["published_revision"]),
        "join_code": join_code,
        "join_url": join_url(public_app_url, join_code),
        "status": str(session_row["status"]),
        "revision": int(session_row["revision"]),
        "current_block_id": (
            None
            if session_row["current_block_id"] is None
            else str(session_row["current_block_id"])
        ),
        "blocks": blocks,
        "participant_count": len(participants),
        "connected_count": 0,
        "participants": participants,
        "poll_stats": poll_stats,
    }


def with_presence(host_state: Any, connected_participant_ids: Iterable[str]) -> dict[str, Any]:
    """Return a copy of ``host_state`` with presence filled from the registry."""
    connected_ids = set(connected_participant_ids)
    state = dict(host_state)
    roster: list[dict[str, Any]] = []
    connected_count = 0
    for entry in host_state.get("participants", []):
        participant = dict(entry)
        is_connected = str(participant.get("id")) in connected_ids
        participant["connected"] = is_connected
        if is_connected:
            connected_count += 1
        roster.append(participant)
    state["participants"] = roster
    state["connected_count"] = connected_count
    return state


def _public_current_block(
    block: Any,
    *,
    tally: Any | None,
    show_results: bool = False,
) -> tuple[dict[str, Any], int | None, dict[str, Any] | None]:
    """Return ``(current_block, submission_count, distribution)`` for one block.

    ``show_results`` is true only for a participant-specific snapshot whose
    viewer has already submitted their own response for this poll. Shared
    public snapshots and Present never pass it, so they only see results when
    the poll state is ``revealed``.
    """
    block_type = str(block["type"])
    block_state = str(block["state"])
    config = _config(block)
    base: dict[str, Any] = {
        "id": str(block["block_id"]),
        "type": block_type,
        "position": int(block["position"]),
        "state": block_state,
    }
    if block_type != "poll":
        base["config"] = config
        return base, None, None

    entry = tally or {}
    raw_counts = entry.get("counts")
    counts = _option_counts(
        [str(option) for option in config.get("options", [])]
        if isinstance(config.get("options"), list)
        else [],
        raw_counts if isinstance(raw_counts, Mapping) else None,
    )
    total = sum(counts.values())

    if block_state == "pending":
        # Current pending poll: type and question only; options are never sent.
        base["config"] = {"question": str(config.get("question", ""))}
        return base, None, None

    base["config"] = config
    if block_state == "revealed" or show_results:
        distribution = {"counts": counts, "total": total}
        return base, total, distribution
    # open / closed for a non-voter or Present
    return base, total, None


def build_public_state(
    session_row: Any,
    block_rows: Sequence[Any],
    *,
    public_app_url: str,
    tallies: Mapping[str, Any] | None = None,
    own_submission: Any | None = None,
) -> dict[str, Any]:
    """Build the public projection.

    Only the current block's public fields are included. Non-current pending
    blocks are absent; unrevealed tallies (and any roster/other participants)
    never appear in the shared snapshot (``own_submission=None``). A
    participant-specific caller passes that viewer's ``own_submission``, which
    enables live distribution for a voter even before the host reveals.
    """
    current_block_id = (
        None if session_row["current_block_id"] is None else str(session_row["current_block_id"])
    )
    current_row: Any | None = None
    if current_block_id is not None:
        for row in block_rows:
            if str(row["block_id"]) == current_block_id:
                current_row = row
                break

    current_block: dict[str, Any] | None = None
    submission_count: int | None = None
    distribution: dict[str, Any] | None = None
    if current_row is not None:
        tally_source: Mapping[str, Any] = tallies or {}
        current_block, submission_count, distribution = _public_current_block(
            current_row,
            tally=tally_source.get(str(current_row["block_id"])),
            show_results=own_submission is not None,
        )

    join_code = str(session_row["join_code"])
    return {
        "session_id": str(session_row["id"]),
        "experience_title": str(session_row["experience_title"]),
        "join_code": join_code,
        "join_url": join_url(public_app_url, join_code),
        "status": str(session_row["status"]),
        "revision": int(session_row["revision"]),
        "current_block_id": current_block_id,
        "current_block": current_block,
        "submission_count": submission_count,
        "distribution": distribution,
        "own_submission": own_submission,
    }


def with_participant_submission(
    public_state: Mapping[str, Any],
    host_state: Mapping[str, Any],
    own_submission: Any | None,
) -> dict[str, Any]:
    """Overlay one participant's own submission and, if they voted, live results.

    Applied only to an identified participant's snapshot. Non-voters, Present
    sockets and the shared public broadcast keep the shared projection, which
    never carries an unrevealed distribution.
    """
    merged = dict(public_state)
    merged["own_submission"] = own_submission
    if own_submission is None or merged.get("distribution") is not None:
        return merged
    current = merged.get("current_block")
    if not isinstance(current, Mapping) or current.get("type") != "poll":
        return merged
    if current.get("state") == "pending":
        return merged
    poll_stats = host_state.get("poll_stats")
    stats = (
        poll_stats.get(str(merged.get("current_block_id")))
        if isinstance(poll_stats, Mapping)
        else None
    )
    tally = stats.get("tally") if isinstance(stats, Mapping) else None
    if not isinstance(tally, Mapping):
        return merged
    raw_counts = tally.get("counts")
    total = tally.get("total")
    if not isinstance(raw_counts, Mapping) or not isinstance(total, int):
        return merged
    counts = {str(option): int(value) for option, value in raw_counts.items()}
    merged["distribution"] = {"counts": counts, "total": total}
    return merged


def build_session_summary(session_row: Any, *, public_app_url: str) -> dict[str, Any]:
    """Shape one row for ``GET /sessions`` (never joins the experience table)."""
    join_code = str(session_row["join_code"])
    return {
        "id": str(session_row["id"]),
        "experience_id": str(session_row["experience_id"]),
        "experience_title": str(session_row["experience_title"]),
        "published_revision": int(session_row["published_revision"]),
        "status": str(session_row["status"]),
        "join_code": join_code,
        "join_url": join_url(public_app_url, join_code),
        "current_block_id": (
            None
            if session_row["current_block_id"] is None
            else str(session_row["current_block_id"])
        ),
        "revision": int(session_row["revision"]),
        "created_at": str(session_row["created_at"]),
        "started_at": None if session_row["started_at"] is None else str(session_row["started_at"]),
        "ended_at": None if session_row["ended_at"] is None else str(session_row["ended_at"]),
    }
