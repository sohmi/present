"""M3 live sessions + realtime state machine

Revision ID: 0004_m3_sessions
Revises: 0003_m2_editor_publish
Create Date: 2026-12-23

Creates ``sessions``, ``session_blocks`` and ``participants`` from PLAN.md §5:
a partial unique index on ``sessions.join_code`` where ``status != 'ended'``
(so ended sessions keep their code and a later session may reuse it), copied
snapshot blocks with all states pending, and participant identities with a
case-insensitive per-session display-name uniqueness constraint.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0004_m3_sessions"
down_revision: str | Sequence[str] | None = "0003_m2_editor_publish"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the M3 sessions, session_blocks and participants tables."""
    op.create_table(
        "sessions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("experience_id", sa.String(length=36), nullable=False),
        sa.Column("host_id", sa.String(length=36), nullable=False),
        sa.Column("experience_title", sa.String(length=120), nullable=False),
        sa.Column("published_revision", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="lobby"),
        sa.Column("join_code", sa.String(length=6), nullable=False),
        sa.Column("current_block_id", sa.String(length=36), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.String(length=32), nullable=False),
        sa.Column("started_at", sa.String(length=32), nullable=True),
        sa.Column("ended_at", sa.String(length=32), nullable=True),
        sa.CheckConstraint(
            "status IN ('lobby', 'live', 'paused', 'ended')",
            name="ck_sessions_status",
        ),
        sa.ForeignKeyConstraint(["experience_id"], ["experiences.id"]),
        sa.ForeignKeyConstraint(["host_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_sessions_host_status", "sessions", ["host_id", "status"], unique=False)
    op.create_index(
        "ix_sessions_experience_status",
        "sessions",
        ["experience_id", "status"],
        unique=False,
    )
    op.create_index(
        "uq_sessions_join_code_active",
        "sessions",
        ["join_code"],
        unique=True,
        sqlite_where=sa.text("status != 'ended'"),
    )

    op.create_table(
        "session_blocks",
        sa.Column("session_id", sa.String(length=36), nullable=False),
        sa.Column("block_id", sa.String(length=36), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("type", sa.String(length=16), nullable=False),
        sa.Column("config", sa.JSON(none_as_null=True), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False, server_default="pending"),
        sa.CheckConstraint(
            "type IN ('welcome', 'content', 'poll')",
            name="ck_session_blocks_type",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'open', 'closed', 'revealed')",
            name="ck_session_blocks_state",
        ),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("session_id", "block_id"),
        sa.UniqueConstraint(
            "session_id",
            "position",
            name="uq_session_blocks_session_position",
        ),
    )

    op.create_table(
        "participants",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("session_id", sa.String(length=36), nullable=False),
        sa.Column("display_name", sa.String(length=30), nullable=False),
        sa.Column("display_name_normalized", sa.String(length=64), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("joined_at", sa.String(length=32), nullable=False),
        sa.Column("last_seen_at", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash"),
        sa.UniqueConstraint(
            "session_id",
            "display_name_normalized",
            name="uq_participants_session_display_name",
        ),
    )
    op.create_index("ix_participants_session_id", "participants", ["session_id"], unique=False)


def downgrade() -> None:
    """Drop the M3 tables and indexes."""
    op.drop_index("ix_participants_session_id", table_name="participants")
    op.drop_table("participants")
    op.drop_table("session_blocks")
    op.drop_index("uq_sessions_join_code_active", table_name="sessions")
    op.drop_index("ix_sessions_experience_status", table_name="sessions")
    op.drop_index("ix_sessions_host_status", table_name="sessions")
    op.drop_table("sessions")
