"""baseline

Revision ID: 0001_baseline
Revises:
Create Date: 2026-12-23

M0 establishes the migration pipeline only. Domain tables are added by the
milestones that own them (auth in M1, experiences/blocks in M2, sessions in M3,
responses in M4).
"""

from __future__ import annotations

from collections.abc import Sequence

# revision identifiers, used by Alembic.
revision: str = "0001_baseline"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    pass


def downgrade() -> None:
    """Downgrade schema."""
    pass
