"""Pure emoji_battle timer and lifecycle rules (PLAN.md §15).

All functions are deterministic and take an explicit ``now`` so they can be
unit-tested without sleeping. Timestamps are timezone-aware UTC datetimes; the
DB row helpers convert to/from the fixed-width ISO strings used elsewhere.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any

from app.core.time import to_iso

READY_MS = 3_000
ACTIVE_MS = 20_000
GRACE_MS = 1_000
CAP_BASE = 20
CAP_PER_SECOND = 15

BATTLE_STATES = frozenset({"pending", "open", "ready", "active", "finalized"})
PAUSED_PHASES = frozenset({"ready", "active", "grace"})


@dataclass(frozen=True)
class BattleRound:
    """Pure view of one ``emoji_battle_rounds`` row."""

    state: str = "pending"
    ready_ends_at: datetime | None = None
    active_started_at: datetime | None = None
    active_ends_at: datetime | None = None
    grace_ends_at: datetime | None = None
    active_elapsed_ms: int = 0
    paused_phase: str | None = None
    paused_remaining_ms: int | None = None
    finalized_at: datetime | None = None
    winner_side: int | None = None
    final_total_0: int = 0
    final_total_1: int = 0


def parse_ts(value: Any) -> datetime | None:
    """Parse a stored UTC ISO timestamp (or pass through a datetime)."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.astimezone(UTC) if value.tzinfo is not None else value.replace(tzinfo=UTC)
    text = str(value)
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    parsed = datetime.fromisoformat(text)
    return parsed.astimezone(UTC) if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _int_or_zero(value: Any) -> int:
    return 0 if value is None else int(value)


def round_from_row(row: Any, *, state: str | None = None) -> BattleRound:
    """Build a :class:`BattleRound` from a DB mapping row.

    The block state lives on ``session_blocks.state``; callers pass it as
    ``state`` (or include a ``state`` key in the mapping).
    """
    state_value = state if state is not None else row.get("state")
    raw_paused_phase = row.get("paused_phase")
    raw_paused_remaining = row.get("paused_remaining_ms")
    raw_winner = row.get("winner_side")
    return BattleRound(
        state=str(state_value or "pending"),
        ready_ends_at=parse_ts(row.get("ready_ends_at")),
        active_started_at=parse_ts(row.get("active_started_at")),
        active_ends_at=parse_ts(row.get("active_ends_at")),
        grace_ends_at=parse_ts(row.get("grace_ends_at")),
        active_elapsed_ms=_int_or_zero(row.get("active_elapsed_ms")),
        paused_phase=None if raw_paused_phase is None else str(raw_paused_phase),
        paused_remaining_ms=(None if raw_paused_remaining is None else int(raw_paused_remaining)),
        finalized_at=parse_ts(row.get("finalized_at")),
        winner_side=None if raw_winner is None else int(raw_winner),
        final_total_0=_int_or_zero(row.get("final_total_0")),
        final_total_1=_int_or_zero(row.get("final_total_1")),
    )


def round_to_values(round_: BattleRound) -> dict[str, Any]:
    """Convert a :class:`BattleRound` to DB column values."""
    return {
        "ready_ends_at": None if round_.ready_ends_at is None else to_iso(round_.ready_ends_at),
        "active_started_at": (
            None if round_.active_started_at is None else to_iso(round_.active_started_at)
        ),
        "active_ends_at": (
            None if round_.active_ends_at is None else to_iso(round_.active_ends_at)
        ),
        "grace_ends_at": (None if round_.grace_ends_at is None else to_iso(round_.grace_ends_at)),
        "active_elapsed_ms": round_.active_elapsed_ms,
        "paused_phase": round_.paused_phase,
        "paused_remaining_ms": round_.paused_remaining_ms,
        "finalized_at": None if round_.finalized_at is None else to_iso(round_.finalized_at),
        "winner_side": round_.winner_side,
        "final_total_0": round_.final_total_0,
        "final_total_1": round_.final_total_1,
    }


def initial_round(state: str = "open") -> BattleRound:
    """Round row for a battle that is current but not started yet."""
    return BattleRound(state=state)


def start_round(now: datetime) -> BattleRound:
    """Start the 3-second get-ready phase."""
    return BattleRound(state="ready", ready_ends_at=now + timedelta(milliseconds=READY_MS))


def _ms_until(deadline: datetime | None, now: datetime) -> int:
    if deadline is None:
        return 0
    delta = (deadline - now).total_seconds() * 1000.0
    return max(0, int(delta))


def phase_of(round_: BattleRound, now: datetime) -> str:
    """Return the projection phase: pending/open/ready/active/grace/finalized."""
    if round_.state != "active":
        return round_.state
    if round_.paused_phase is not None:
        return round_.paused_phase
    if round_.grace_ends_at is not None:
        return "grace"
    return "active"


def remaining_ms(round_: BattleRound, now: datetime) -> int | None:
    """Server-authoritative remaining time for the current phase."""
    if round_.state in {"pending", "open"}:
        return None
    if round_.state == "finalized":
        return 0
    if round_.paused_phase is not None:
        return max(0, int(round_.paused_remaining_ms or 0))
    if round_.state == "ready":
        return _ms_until(round_.ready_ends_at, now)
    if round_.state == "active":
        if round_.grace_ends_at is not None:
            return _ms_until(round_.grace_ends_at, now)
        return _ms_until(round_.active_ends_at, now)
    return 0


def active_elapsed_ms(round_: BattleRound, now: datetime) -> int:
    """Elapsed active tapping time, excluding paused time, capped at 20 s."""
    if round_.state in {"pending", "open", "ready"}:
        return 0
    if round_.state == "finalized" or round_.grace_ends_at is not None:
        return min(ACTIVE_MS, max(round_.active_elapsed_ms, ACTIVE_MS))
    elapsed = round_.active_elapsed_ms
    if round_.active_started_at is not None and round_.paused_phase is None:
        elapsed += max(0, int((now - round_.active_started_at).total_seconds() * 1000.0))
    return min(ACTIVE_MS, max(0, elapsed))


def cap_for(round_: BattleRound, now: datetime) -> int:
    """Maximum accepted running total: 20 + 15 * elapsed active seconds."""
    return CAP_BASE + CAP_PER_SECOND * (active_elapsed_ms(round_, now) // 1000)


def is_accepting_totals(round_: BattleRound, now: datetime) -> bool:
    """Totals are accepted during the active round and the 1-second grace window."""
    if round_.state != "active" or round_.paused_phase is not None:
        return False
    if round_.grace_ends_at is not None:
        return now < round_.grace_ends_at
    return round_.active_ends_at is not None and now < round_.active_ends_at


def side_choice_allowed(round_: BattleRound, session_status: str) -> bool:
    """Side choice is allowed while the current battle is pending/open and live."""
    return session_status == "live" and round_.state in {"pending", "open"}


def winner_from_totals(total_0: int, total_1: int) -> int | None:
    """Higher side wins; equal totals (including 0-0) have no single winner."""
    if total_0 > total_1:
        return 0
    if total_1 > total_0:
        return 1
    return None


def advance_round(round_: BattleRound, now: datetime) -> BattleRound:
    """Apply every automatic transition due at ``now`` (catch-up safe)."""
    current = round_
    if current.paused_phase is not None:
        return current

    if current.state == "ready":
        if current.ready_ends_at is None or now < current.ready_ends_at:
            return current
        started_at = current.ready_ends_at
        current = replace(
            current,
            state="active",
            active_started_at=started_at,
            active_ends_at=started_at + timedelta(milliseconds=ACTIVE_MS),
            active_elapsed_ms=0,
            grace_ends_at=None,
        )

    if current.state == "active":
        if current.grace_ends_at is None:
            if current.active_ends_at is None or now < current.active_ends_at:
                return current
            current = replace(
                current,
                grace_ends_at=current.active_ends_at + timedelta(milliseconds=GRACE_MS),
                active_elapsed_ms=ACTIVE_MS,
            )
        if current.grace_ends_at is not None and now >= current.grace_ends_at:
            current = replace(
                current,
                state="finalized",
                finalized_at=current.grace_ends_at,
                active_elapsed_ms=ACTIVE_MS,
            )
    return current


def pause_round(round_: BattleRound, now: datetime) -> BattleRound:
    """Freeze the current phase's remaining time."""
    if round_.paused_phase is not None or round_.state not in {"ready", "active"}:
        return round_
    phase = phase_of(round_, now)
    if phase not in PAUSED_PHASES:
        return round_
    remaining = remaining_ms(round_, now) or 0
    elapsed = round_.active_elapsed_ms
    if phase == "active" and round_.active_started_at is not None:
        elapsed = min(
            ACTIVE_MS,
            elapsed + max(0, int((now - round_.active_started_at).total_seconds() * 1000.0)),
        )
    return replace(
        round_,
        ready_ends_at=None,
        active_started_at=None,
        active_ends_at=None,
        grace_ends_at=None,
        active_elapsed_ms=elapsed,
        paused_phase=phase,
        paused_remaining_ms=remaining,
    )


def resume_round(round_: BattleRound, now: datetime) -> BattleRound:
    """Extend the paused phase's deadline by the paused duration."""
    if round_.paused_phase is None:
        return round_
    phase = round_.paused_phase
    remaining = max(0, int(round_.paused_remaining_ms or 0))
    deadline = now + timedelta(milliseconds=remaining)
    if phase == "ready":
        return replace(
            round_,
            state="ready",
            ready_ends_at=deadline,
            paused_phase=None,
            paused_remaining_ms=None,
        )
    if phase == "active":
        return replace(
            round_,
            state="active",
            active_started_at=now,
            active_ends_at=deadline,
            grace_ends_at=None,
            paused_phase=None,
            paused_remaining_ms=None,
        )
    # grace
    return replace(
        round_,
        state="active",
        active_started_at=None,
        active_ends_at=now,
        grace_ends_at=deadline,
        active_elapsed_ms=ACTIVE_MS,
        paused_phase=None,
        paused_remaining_ms=None,
    )


def finalize_round(
    round_: BattleRound,
    now: datetime,
    totals: tuple[int, int],
) -> BattleRound:
    """Freeze the final totals and winner (ties yield no winner)."""
    total_0 = max(0, int(totals[0]))
    total_1 = max(0, int(totals[1]))
    return replace(
        round_,
        state="finalized",
        ready_ends_at=None,
        active_started_at=None,
        active_ends_at=None,
        grace_ends_at=None,
        paused_phase=None,
        paused_remaining_ms=None,
        finalized_at=now,
        winner_side=winner_from_totals(total_0, total_1),
        final_total_0=total_0,
        final_total_1=total_1,
    )


def next_deadline(round_: BattleRound) -> datetime | None:
    """Next automatic transition time, or None when paused/finalized/open."""
    if round_.paused_phase is not None:
        return None
    if round_.state == "ready":
        return round_.ready_ends_at
    if round_.state == "active":
        if round_.grace_ends_at is not None:
            return round_.grace_ends_at
        return round_.active_ends_at
    return None
