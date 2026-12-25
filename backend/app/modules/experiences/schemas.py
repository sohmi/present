"""Request and response schemas for experiences."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
BlockType = Literal["welcome", "content", "poll", "emoji_battle"]


class ExperienceCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Title
    description: Description = ""


class ExperienceUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Title | None = None
    description: Description | None = None

    @model_validator(mode="after")
    def _validate_changes(self) -> ExperienceUpdateIn:
        provided = self.model_fields_set
        if not provided:
            raise ValueError("Provide at least one of title or description.")
        for field_name in ("title", "description"):
            if field_name in provided and getattr(self, field_name) is None:
                raise ValueError(f"{field_name} cannot be null.")
        return self


class ExperienceSummaryOut(BaseModel):
    id: str
    title: str
    description: str
    draft_version: int
    published_revision: int
    published_at: str | None
    created_at: str
    updated_at: str


class BlockOut(BaseModel):
    id: str
    type: str
    position: int
    config: dict[str, Any]


class ExperienceDraftOut(ExperienceSummaryOut):
    blocks: list[BlockOut] = Field(default_factory=list)
    published_snapshot: dict[str, Any] | None = None


class ExperienceListOut(BaseModel):
    experiences: list[ExperienceSummaryOut]


class ExperienceDeletedOut(BaseModel):
    id: str
    deleted: bool = True


class BlockCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: BlockType
    config: dict[str, Any]


class BlockUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    config: dict[str, Any]


class BlockOrderIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    block_ids: list[str]
