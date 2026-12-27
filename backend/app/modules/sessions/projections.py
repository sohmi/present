"""Pure host/public projection builders (PLAN.md §7).

Every payload is a complete, authoritative snapshot. Host and public payloads
are built from rows read inside the same transaction as the revision bump; the
in-process WebSocket registry only contributes presence (connected count and
roster connected flags), which the sender applies immediately before sending.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime
from typing import Any

from app.core.time import utc_now
from app.modules.emoji_battle.lifecycle import (
    BattleRound,
    phase_of,
    remaining_ms,
    round_from_row,
)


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


def _emojis(config: Mapping[str, Any]) -> list[str]:
    raw = config.get("emojis")
    if not isinstance(raw, list):
        return []
    return [str(item) for item in raw]


def _battle_snapshot(
    block: Any,
    *,
    round_row: Mapping[str, Any] | None,
    participant_rows: Sequence[Any],
    overlay: Mapping[str, int] | None,
    now: datetime,
    include_participants: bool = False,
    viewer_participant_id: str | None = None,
) -> dict[str, Any]:
    """Project current emoji_battle fields, overlaying in-memory totals.

    Public callers get aggregate live scores, phase, server time left, the final
    result once finalized, and—only when ``viewer_participant_id`` is given—
    that participant's own side/total. The host additionally gets per-participant
    rows; other participants' rows never enter public or participant payloads.
    """
    config = _config(block)
    block_state = str(block["state"])
    round_ = (
        round_from_row(round_row, state=block_state)
        if round_row is not None
        else BattleRound(state=block_state)
    )
    phase = phase_of(round_, now)
    finalized = block_state == "finalized"
    # Finalized snapshots are frozen from the round/persisted rows; in-memory
    # live totals are only overlaid while the battle is still running.
    overlay_source: Mapping[str, int] = {} if finalized else (overlay or {})
    counts = [0, 0]
    live_totals = [0, 0]
    battle_rows: list[dict[str, Any]] = []
    own_side: int | None = None
    own_total = 0
    for item in participant_rows:
        participant_id = str(item["participant_id"])
        side = int(item["side"])
        persisted_total = int(item["total"])
        overlay_value = overlay_source.get(participant_id)
        total = (
            max(persisted_total, int(overlay_value))
            if overlay_value is not None
            else persisted_total
        )
        if side in (0, 1):
            counts[side] += 1
            live_totals[side] += total
        battle_rows.append(
            {
                "participant_id": participant_id,
                "display_name": str(item.get("display_name", "")),
                "side": side,
                "total": total,
            }
        )
        if viewer_participant_id is not None and participant_id == viewer_participant_id:
            own_side = side
            own_total = total

    if finalized:
        totals = [
            max(0, int(round_.final_total_0)),
            max(0, int(round_.final_total_1)),
        ]
    else:
        totals = live_totals

    fields: dict[str, Any] = {
        "title": str(config.get("title", "")),
        "emojis": _emojis(config),
        "state": block_state,
        "phase": phase,
        "remaining_ms": remaining_ms(round_, now),
        "totals": totals,
        "participant_counts": counts,
    }
    if finalized:
        fields["winner_side"] = round_.winner_side
    if viewer_participant_id is not None:
        fields["own_side"] = own_side
        fields["own_total"] = own_total
    if include_participants:
        fields["participants"] = battle_rows
    return fields


def build_host_state(
    session_row: Any,
    block_rows: Sequence[Any],
    participant_rows: Sequence[Any],
    *,
    public_app_url: str,
    tallies: Mapping[str, Any] | None = None,
    battle_round: Mapping[str, Any] | None = None,
    battle_participants: Sequence[Any] | None = None,
    battle_overlay: Mapping[str, int] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Build the private host projection.

    Presence fields (``connected_count`` and each roster entry's ``connected``)
    are placeholders here; :func:`with_presence` fills them from the in-process
    registry immediately before a send (or for a REST response).
    """
    session_id = str(session_row["id"])
    join_code = str(session_row["join_code"])
    tally_source: Mapping[str, Any] = tallies or {}
    moment = now or utc_now()
    current_block_id = (
        None if session_row["current_block_id"] is None else str(session_row["current_block_id"])
    )
    battle_rows = battle_participants or []
    blocks: list[dict[str, Any]] = []
    poll_stats: dict[str, dict[str, Any]] = {}
    for row in sorted(block_rows, key=lambda item: (int(item["position"]), str(item["block_id"]))):
        block_id = str(row["block_id"])
        block_type = str(row["type"])
        block_entry: dict[str, Any] = {
            "id": block_id,
            "position": int(row["position"]),
            "type": block_type,
            "state": str(row["state"]),
            "config": _config(row),
        }
        if block_type == "emoji_battle" and block_id == current_block_id:
            block_entry.update(
                _battle_snapshot(
                    row,
                    round_row=battle_round,
                    participant_rows=battle_rows,
                    overlay=battle_overlay,
                    now=moment,
                    include_participants=True,
                )
            )
        blocks.append(block_entry)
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
    battle_round: Mapping[str, Any] | None = None,
    battle_participants: Sequence[Any] | None = None,
    battle_overlay: Mapping[str, int] | None = None,
    viewer_participant_id: str | None = None,
    now: datetime | None = None,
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
    if block_type == "emoji_battle":
        base["config"] = config
        base.update(
            _battle_snapshot(
                block,
                round_row=battle_round,
                participant_rows=battle_participants or [],
                overlay=battle_overlay,
                now=now or utc_now(),
                viewer_participant_id=viewer_participant_id,
            )
        )
        return base, None, None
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
    battle_round: Mapping[str, Any] | None = None,
    battle_participants: Sequence[Any] | None = None,
    battle_overlay: Mapping[str, int] | None = None,
    viewer_participant_id: str | None = None,
    participant_count: int = 0,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Build the public projection.

    Only the current block's public fields are included. Non-current pending
    blocks are absent; unrevealed tallies (and any roster/other participants)
    never appear in the shared snapshot (``own_submission=None``). The public
    payload carries only the aggregate ``participant_count`` (never names or a
    roster). A participant-specific caller passes that viewer's
    ``own_submission`` (and ``viewer_participant_id`` for a battle), which
    enables live distribution for a voter and the viewer's own battle
    side/total.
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

    moment = now or utc_now()
    current_block: dict[str, Any] | None = None
    submission_count: int | None = None
    distribution: dict[str, Any] | None = None
    if current_row is not None:
        tally_source: Mapping[str, Any] = tallies or {}
        current_block, submission_count, distribution = _public_current_block(
            current_row,
            tally=tally_source.get(str(current_row["block_id"])),
            show_results=own_submission is not None,
            battle_round=battle_round,
            battle_participants=battle_participants,
            battle_overlay=battle_overlay,
            viewer_participant_id=viewer_participant_id,
            now=moment,
        )

    join_code = str(session_row["join_code"])
    return {
        "session_id": str(session_row["id"]),
        "experience_title": str(session_row["experience_title"]),
        "join_code": join_code,
        "join_url": join_url(public_app_url, join_code),
        "participant_count": max(0, int(participant_count)),
        "status": str(session_row["status"]),
        "revision": int(session_row["revision"]),
        "current_block_id": current_block_id,
        "current_block": current_block,
        "submission_count": submission_count,
        "distribution": distribution,
        "own_submission": own_submission,
    }


def _own_battle_fields(
    host_state: Mapping[str, Any],
    *,
    block_id: str | None,
    participant_id: str,
) -> tuple[int | None, int]:
    """Read one participant's (side, total) from the host-only current battle rows."""
    blocks = host_state.get("blocks")
    if block_id is None or not isinstance(blocks, Sequence) or isinstance(blocks, (str, bytes)):
        return None, 0
    for block in blocks:
        if not isinstance(block, Mapping) or str(block.get("id")) != block_id:
            continue
        if block.get("type") != "emoji_battle":
            return None, 0
        rows = block.get("participants")
        if not isinstance(rows, Sequence) or isinstance(rows, (str, bytes)):
            return None, 0
        for row in rows:
            if isinstance(row, Mapping) and str(row.get("participant_id")) == participant_id:
                return int(row["side"]), int(row["total"])
        return None, 0
    return None, 0


def with_participant_submission(
    public_state: Mapping[str, Any],
    host_state: Mapping[str, Any],
    own_submission: Any | None,
    *,
    participant_id: str | None = None,
) -> dict[str, Any]:
    """Overlay one participant's own submission/battle fields and live poll results.

    Applied only to an identified participant's snapshot. Non-voters, Present
    sockets and the shared public broadcast keep the shared projection, which
    never carries an unrevealed distribution or another participant's own
    battle side/total.
    """
    merged = dict(public_state)
    merged["own_submission"] = own_submission
    current = merged.get("current_block")
    if isinstance(current, Mapping) and current.get("type") == "emoji_battle":
        battle_current = dict(current)
        if participant_id is not None:
            current_block_id = merged.get("current_block_id")
            side, total = _own_battle_fields(
                host_state,
                block_id=None if current_block_id is None else str(current_block_id),
                participant_id=participant_id,
            )
            battle_current["own_side"] = side
            battle_current["own_total"] = total
        merged["current_block"] = battle_current
    if own_submission is None or merged.get("distribution") is not None:
        return merged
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
    tally_total = tally.get("total")
    if not isinstance(raw_counts, Mapping) or not isinstance(tally_total, int):
        return merged
    counts = {str(option): int(value) for option, value in raw_counts.items()}
    merged["distribution"] = {"counts": counts, "total": tally_total}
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
