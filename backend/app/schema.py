"""SQLAlchemy Core table definitions for the tables that exist so far.

``alembic/env.py`` uses :data:`metadata` as ``target_metadata``. M1 owns
``users``, ``user_sessions`` and ``experiences``; M2 adds ``experience_blocks``;
M3 adds ``sessions``, ``session_blocks`` and ``participants``; M4 adds
``responses``. Later milestones add their own tables and migrations.
"""

from __future__ import annotations

from sqlalchemy import (
    JSON,
    CheckConstraint,
    Column,
    ForeignKey,
    ForeignKeyConstraint,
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
        "type IN ('welcome', 'content', 'poll', 'emoji_battle')",
        name="ck_experience_blocks_type",
    ),
)
Index(
    "ix_experience_blocks_experience_position",
    experience_blocks.c.experience_id,
    experience_blocks.c.position,
)

sessions = Table(
    "sessions",
    metadata,
    Column("id", String(36), primary_key=True),
    Column("experience_id", String(36), ForeignKey("experiences.id"), nullable=False),
    Column("host_id", String(36), ForeignKey("users.id"), nullable=False),
    Column("experience_title", String(120), nullable=False),
    Column("published_revision", Integer, nullable=False),
    Column("status", String(16), nullable=False, server_default="lobby"),
    Column("join_code", String(6), nullable=False),
    Column("current_block_id", String(36), nullable=True),
    Column("revision", Integer, nullable=False, server_default="0"),
    Column("created_at", String(32), nullable=False),
    Column("started_at", String(32), nullable=True),
    Column("ended_at", String(32), nullable=True),
    CheckConstraint(
        "status IN ('lobby', 'live', 'paused', 'ended')",
        name="ck_sessions_status",
    ),
)
Index("ix_sessions_host_status", sessions.c.host_id, sessions.c.status)
Index("ix_sessions_experience_status", sessions.c.experience_id, sessions.c.status)
Index(
    "uq_sessions_join_code_active",
    sessions.c.join_code,
    unique=True,
    sqlite_where=sessions.c.status != "ended",
)

session_blocks = Table(
    "session_blocks",
    metadata,
    Column(
        "session_id",
        String(36),
        ForeignKey("sessions.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column("block_id", String(36), primary_key=True),
    Column("position", Integer, nullable=False),
    Column("type", String(16), nullable=False),
    Column("config", JSON(none_as_null=True), nullable=False),
    Column("state", String(16), nullable=False, server_default="pending"),
    CheckConstraint(
        "type IN ('welcome', 'content', 'poll', 'emoji_battle')",
        name="ck_session_blocks_type",
    ),
    CheckConstraint(
        "state IN ('pending', 'open', 'closed', 'revealed', 'ready', 'active', 'finalized')",
        name="ck_session_blocks_state",
    ),
    UniqueConstraint(
        "session_id",
        "position",
        name="uq_session_blocks_session_position",
    ),
)

participants = Table(
    "participants",
    metadata,
    Column("id", String(36), primary_key=True),
    Column(
        "session_id",
        String(36),
        ForeignKey("sessions.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("display_name", String(30), nullable=False),
    Column("display_name_normalized", String(64), nullable=False),
    Column("token_hash", String(64), nullable=False, unique=True),
    Column("joined_at", String(32), nullable=False),
    Column("last_seen_at", String(32), nullable=False),
    UniqueConstraint(
        "session_id",
        "display_name_normalized",
        name="uq_participants_session_display_name",
    ),
)
Index("ix_participants_session_id", participants.c.session_id)

responses = Table(
    "responses",
    metadata,
    Column("id", String(36), primary_key=True),
    Column("session_id", String(36), nullable=False),
    Column("block_id", String(36), nullable=False),
    Column(
        "participant_id",
        String(36),
        ForeignKey("participants.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("answer", JSON(none_as_null=True), nullable=False),
    Column("idempotency_key", String(128), nullable=False),
    Column("request_hash", String(64), nullable=False),
    Column("created_at", String(32), nullable=False),
    ForeignKeyConstraint(
        ["session_id", "block_id"],
        ["session_blocks.session_id", "session_blocks.block_id"],
        ondelete="CASCADE",
        name="fk_responses_session_block",
    ),
    UniqueConstraint(
        "participant_id",
        "block_id",
        name="uq_responses_participant_block",
    ),
    UniqueConstraint(
        "participant_id",
        "idempotency_key",
        name="uq_responses_participant_idempotency",
    ),
)
Index(
    "ix_responses_session_block",
    responses.c.session_id,
    responses.c.block_id,
)

emoji_battle_rounds = Table(
    "emoji_battle_rounds",
    metadata,
    Column("session_id", String(36), primary_key=True),
    Column("block_id", String(36), primary_key=True),
    Column("ready_ends_at", String(32), nullable=True),
    Column("active_started_at", String(32), nullable=True),
    Column("active_ends_at", String(32), nullable=True),
    Column("grace_ends_at", String(32), nullable=True),
    Column("active_elapsed_ms", Integer, nullable=False, server_default="0"),
    Column("paused_phase", String(16), nullable=True),
    Column("paused_remaining_ms", Integer, nullable=True),
    Column("finalized_at", String(32), nullable=True),
    Column("winner_side", Integer, nullable=True),
    Column("final_total_0", Integer, nullable=False, server_default="0"),
    Column("final_total_1", Integer, nullable=False, server_default="0"),
    ForeignKeyConstraint(
        ["session_id", "block_id"],
        ["session_blocks.session_id", "session_blocks.block_id"],
        ondelete="CASCADE",
        name="fk_emoji_battle_rounds_session_block",
    ),
    CheckConstraint(
        "winner_side IS NULL OR winner_side IN (0, 1)",
        name="ck_emoji_battle_rounds_winner_side",
    ),
    CheckConstraint(
        "paused_phase IS NULL OR paused_phase IN ('ready', 'active', 'grace')",
        name="ck_emoji_battle_rounds_paused_phase",
    ),
    CheckConstraint(
        "active_elapsed_ms >= 0",
        name="ck_emoji_battle_rounds_active_elapsed",
    ),
    CheckConstraint(
        "paused_remaining_ms IS NULL OR paused_remaining_ms >= 0",
        name="ck_emoji_battle_rounds_paused_remaining",
    ),
    CheckConstraint(
        "final_total_0 >= 0 AND final_total_1 >= 0",
        name="ck_emoji_battle_rounds_final_totals",
    ),
)

emoji_battle_participants = Table(
    "emoji_battle_participants",
    metadata,
    Column("session_id", String(36), primary_key=True),
    Column("block_id", String(36), primary_key=True),
    Column("participant_id", String(36), primary_key=True),
    Column("side", Integer, nullable=False),
    Column("total", Integer, nullable=False, server_default="0"),
    Column("updated_at", String(32), nullable=False),
    ForeignKeyConstraint(
        ["session_id", "block_id"],
        ["session_blocks.session_id", "session_blocks.block_id"],
        ondelete="CASCADE",
        name="fk_emoji_battle_participants_session_block",
    ),
    ForeignKeyConstraint(
        ["participant_id"],
        ["participants.id"],
        ondelete="CASCADE",
        name="fk_emoji_battle_participants_participant",
    ),
    CheckConstraint(
        "side IN (0, 1)",
        name="ck_emoji_battle_participants_side",
    ),
    CheckConstraint(
        "total >= 0",
        name="ck_emoji_battle_participants_total",
    ),
)
