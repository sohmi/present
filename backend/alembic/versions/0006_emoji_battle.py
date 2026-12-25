"""Post-M4 emoji_battle schema

Revision ID: 0006_emoji_battle
Revises: 0005_m4_responses
Create Date: 2026-12-25

Adds the ``emoji_battle`` block type and its ``ready``/``active``/``finalized``
session-block states, plus one round row per battle block (timing and final
result) and one row per participant per battle holding the locked side and the
highest accepted running total. There is no batch table.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0006_emoji_battle"
down_revision: str | Sequence[str] | None = "0005_m4_responses"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Extend block type/state checks and create the emoji_battle tables."""
    with op.batch_alter_table("experience_blocks", recreate="always") as batch_op:
        batch_op.drop_constraint("ck_experience_blocks_type", type_="check")
        batch_op.create_check_constraint(
            "ck_experience_blocks_type",
            "type IN ('welcome', 'content', 'poll', 'emoji_battle')",
        )

    with op.batch_alter_table("session_blocks", recreate="always") as batch_op:
        batch_op.drop_constraint("ck_session_blocks_type", type_="check")
        batch_op.create_check_constraint(
            "ck_session_blocks_type",
            "type IN ('welcome', 'content', 'poll', 'emoji_battle')",
        )
        batch_op.drop_constraint("ck_session_blocks_state", type_="check")
        batch_op.create_check_constraint(
            "ck_session_blocks_state",
            "state IN ('pending', 'open', 'closed', 'revealed', 'ready', 'active', 'finalized')",
        )

    op.create_table(
        "emoji_battle_rounds",
        sa.Column("session_id", sa.String(length=36), nullable=False),
        sa.Column("block_id", sa.String(length=36), nullable=False),
        sa.Column("ready_ends_at", sa.String(length=32), nullable=True),
        sa.Column("active_started_at", sa.String(length=32), nullable=True),
        sa.Column("active_ends_at", sa.String(length=32), nullable=True),
        sa.Column("grace_ends_at", sa.String(length=32), nullable=True),
        sa.Column("active_elapsed_ms", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("paused_phase", sa.String(length=16), nullable=True),
        sa.Column("paused_remaining_ms", sa.Integer(), nullable=True),
        sa.Column("finalized_at", sa.String(length=32), nullable=True),
        sa.Column("winner_side", sa.Integer(), nullable=True),
        sa.Column("final_total_0", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("final_total_1", sa.Integer(), nullable=False, server_default="0"),
        sa.CheckConstraint(
            "winner_side IS NULL OR winner_side IN (0, 1)",
            name="ck_emoji_battle_rounds_winner_side",
        ),
        sa.CheckConstraint(
            "paused_phase IS NULL OR paused_phase IN ('ready', 'active', 'grace')",
            name="ck_emoji_battle_rounds_paused_phase",
        ),
        sa.CheckConstraint(
            "active_elapsed_ms >= 0",
            name="ck_emoji_battle_rounds_active_elapsed",
        ),
        sa.CheckConstraint(
            "paused_remaining_ms IS NULL OR paused_remaining_ms >= 0",
            name="ck_emoji_battle_rounds_paused_remaining",
        ),
        sa.CheckConstraint(
            "final_total_0 >= 0 AND final_total_1 >= 0",
            name="ck_emoji_battle_rounds_final_totals",
        ),
        sa.ForeignKeyConstraint(
            ["session_id", "block_id"],
            ["session_blocks.session_id", "session_blocks.block_id"],
            name="fk_emoji_battle_rounds_session_block",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("session_id", "block_id"),
    )

    op.create_table(
        "emoji_battle_participants",
        sa.Column("session_id", sa.String(length=36), nullable=False),
        sa.Column("block_id", sa.String(length=36), nullable=False),
        sa.Column("participant_id", sa.String(length=36), nullable=False),
        sa.Column("side", sa.Integer(), nullable=False),
        sa.Column("total", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("updated_at", sa.String(length=32), nullable=False),
        sa.CheckConstraint(
            "side IN (0, 1)",
            name="ck_emoji_battle_participants_side",
        ),
        sa.CheckConstraint(
            "total >= 0",
            name="ck_emoji_battle_participants_total",
        ),
        sa.ForeignKeyConstraint(
            ["session_id", "block_id"],
            ["session_blocks.session_id", "session_blocks.block_id"],
            name="fk_emoji_battle_participants_session_block",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["participant_id"],
            ["participants.id"],
            name="fk_emoji_battle_participants_participant",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("session_id", "block_id", "participant_id"),
    )


def downgrade() -> None:
    """Drop the emoji_battle tables and restore the pre-battle checks."""
    op.drop_table("emoji_battle_participants")
    op.drop_table("emoji_battle_rounds")

    with op.batch_alter_table("session_blocks", recreate="always") as batch_op:
        batch_op.drop_constraint("ck_session_blocks_type", type_="check")
        batch_op.create_check_constraint(
            "ck_session_blocks_type",
            "type IN ('welcome', 'content', 'poll')",
        )
        batch_op.drop_constraint("ck_session_blocks_state", type_="check")
        batch_op.create_check_constraint(
            "ck_session_blocks_state",
            "state IN ('pending', 'open', 'closed', 'revealed')",
        )

    with op.batch_alter_table("experience_blocks", recreate="always") as batch_op:
        batch_op.drop_constraint("ck_experience_blocks_type", type_="check")
        batch_op.create_check_constraint(
            "ck_experience_blocks_type",
            "type IN ('welcome', 'content', 'poll')",
        )
