"""Milestone hooks for behaviour whose tables arrive in later milestones.

M1 owns only ``users``, ``user_sessions`` and ``experiences``. Two M1
operations depend on tables created later:

* ``POST /experiences/{id}/duplicate`` must copy draft blocks.
  ``experience_blocks`` arrives in M2, so :func:`copy_draft_blocks` is a no-op
  in M1. M2 replaces the body with the block-copy query and adds block-copy
  tests.
* ``DELETE /experiences/{id}`` must return 409 ``active_session_exists`` while
  a ``lobby``, ``live`` or ``paused`` session references the experience.
  ``sessions`` arrives in M3, so :func:`assert_no_active_sessions` allows the
  delete in M1. M3 replaces the body with the active-session query (raising
  ``AppError(409, "active_session_exists", ...)``) and adds blocked/allowed
  tests.

Both hooks run inside the caller's ``write_tx`` transaction and receive its
connection, so the later implementations need no route changes.
"""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncConnection


async def copy_draft_blocks(
    conn: AsyncConnection,
    source_experience_id: str,
    target_experience_id: str,
) -> None:
    """Copy ``source`` draft blocks into ``target`` (no-op until M2)."""
    return None


async def assert_no_active_sessions(conn: AsyncConnection, experience_id: str) -> None:
    """Reject deletion while active sessions exist (always allowed until M3)."""
    return None
