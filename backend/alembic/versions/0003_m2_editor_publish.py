"""M2 editor + publish

Revision ID: 0003_m2_editor_publish
Revises: 0002_m1_auth_experiences
Create Date: 2026-12-23

Creates ``experience_blocks`` with the always-enforced
``UNIQUE (experience_id, position)`` constraint from PLAN.md §5. Snapshot
storage already lives on ``experiences.published_snapshot`` from M1.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0003_m2_editor_publish"
down_revision: str | Sequence[str] | None = "0002_m1_auth_experiences"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the M2 experience_blocks table and indexes."""
    op.create_table(
        "experience_blocks",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("experience_id", sa.String(length=36), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("type", sa.String(length=16), nullable=False),
        sa.Column("config", sa.JSON(none_as_null=True), nullable=False),
        sa.Column("created_at", sa.String(length=32), nullable=False),
        sa.Column("updated_at", sa.String(length=32), nullable=False),
        sa.CheckConstraint(
            "type IN ('welcome', 'content', 'poll')",
            name="ck_experience_blocks_type",
        ),
        sa.ForeignKeyConstraint(["experience_id"], ["experiences.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "experience_id",
            "position",
            name="uq_experience_blocks_experience_position",
        ),
    )
    op.create_index(
        "ix_experience_blocks_experience_position",
        "experience_blocks",
        ["experience_id", "position"],
        unique=False,
    )


def downgrade() -> None:
    """Drop the M2 experience_blocks table and indexes."""
    op.drop_index("ix_experience_blocks_experience_position", table_name="experience_blocks")
    op.drop_table("experience_blocks")
