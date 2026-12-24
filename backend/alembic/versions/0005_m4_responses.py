"""M4 poll responses

Revision ID: 0005_m4_responses
Revises: 0004_m3_sessions
Create Date: 2026-12-24

Creates ``responses`` from PLAN.md §5: one response per participant per poll
(``uq_responses_participant_block``), idempotency keys scoped to the participant
(``uq_responses_participant_idempotency``) and a composite foreign key to the
session's copied block snapshot (``session_blocks``).
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0005_m4_responses"
down_revision: str | Sequence[str] | None = "0004_m3_sessions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the M4 responses table and indexes."""
    op.create_table(
        "responses",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("session_id", sa.String(length=36), nullable=False),
        sa.Column("block_id", sa.String(length=36), nullable=False),
        sa.Column("participant_id", sa.String(length=36), nullable=False),
        sa.Column("answer", sa.JSON(none_as_null=True), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(
            ["session_id", "block_id"],
            ["session_blocks.session_id", "session_blocks.block_id"],
            name="fk_responses_session_block",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(["participant_id"], ["participants.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "participant_id",
            "block_id",
            name="uq_responses_participant_block",
        ),
        sa.UniqueConstraint(
            "participant_id",
            "idempotency_key",
            name="uq_responses_participant_idempotency",
        ),
    )
    op.create_index(
        "ix_responses_session_block",
        "responses",
        ["session_id", "block_id"],
        unique=False,
    )


def downgrade() -> None:
    """Drop the M4 responses table and index."""
    op.drop_index("ix_responses_session_block", table_name="responses")
    op.drop_table("responses")
