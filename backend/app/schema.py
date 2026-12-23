"""SQLAlchemy Core table definitions for the tables that exist so far.

``alembic/env.py`` uses :data:`metadata` as ``target_metadata``. M1 owns
``users``, ``user_sessions`` and ``experiences``; M2 adds ``experience_blocks``.
Later milestones add their own tables and migrations.
"""

from __future__ import annotations

from sqlalchemy import (
    JSON,
    CheckConstraint,
    Column,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    String,
    Table,
    Text,
    UniqueConstraint,
)

metadata = MetaData()

users = Table(
    "users",
    metadata,
    Column("id", String(36), primary_key=True),
    Column("email", String(320), nullable=False, unique=True),
    Column("password_hash", Text, nullable=False),
    Column("display_name", String(80), nullable=False),
    Column("created_at", String(32), nullable=False),
)

user_sessions = Table(
    "user_sessions",
    metadata,
    Column("id", String(36), primary_key=True),
    Column("user_id", String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
    Column("token_hash", String(64), nullable=False, unique=True),
    Column("expires_at", String(32), nullable=False),
    Column("created_at", String(32), nullable=False),
    Column("last_seen_at", String(32), nullable=False),
)
Index("ix_user_sessions_user_id", user_sessions.c.user_id)

experiences = Table(
    "experiences",
    metadata,
    Column("id", String(36), primary_key=True),
    Column("owner_id", String(36), ForeignKey("users.id"), nullable=False),
    Column("title", String(120), nullable=False),
    Column("description", Text, nullable=False, server_default=""),
    Column("draft_version", Integer, nullable=False, server_default="1"),
    Column("published_snapshot", JSON(none_as_null=True), nullable=True),
    Column("published_revision", Integer, nullable=False, server_default="0"),
    Column("published_at", String(32), nullable=True),
    Column("deleted_at", String(32), nullable=True),
    Column("created_at", String(32), nullable=False),
    Column("updated_at", String(32), nullable=False),
)
Index(
    "ix_experiences_owner_active",
    experiences.c.owner_id,
    experiences.c.updated_at,
    sqlite_where=experiences.c.deleted_at.is_(None),
)

experience_blocks = Table(
    "experience_blocks",
    metadata,
    Column("id", String(36), primary_key=True),
    Column(
        "experience_id",
        String(36),
        ForeignKey("experiences.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("position", Integer, nullable=False),
    Column("type", String(16), nullable=False),
    Column("config", JSON(none_as_null=True), nullable=False),
    Column("created_at", String(32), nullable=False),
    Column("updated_at", String(32), nullable=False),
    UniqueConstraint(
        "experience_id",
        "position",
        name="uq_experience_blocks_experience_position",
    ),
    CheckConstraint(
        "type IN ('welcome', 'content', 'poll')",
        name="ck_experience_blocks_type",
    ),
)
Index(
    "ix_experience_blocks_experience_position",
    experience_blocks.c.experience_id,
    experience_blocks.c.position,
)
