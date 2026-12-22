"""Request and response schemas for experiences."""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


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


class ExperienceDraftOut(ExperienceSummaryOut):
    blocks: list[dict[str, Any]] = Field(default_factory=list)


class ExperienceListOut(BaseModel):
    experiences: list[ExperienceSummaryOut]


class ExperienceDeletedOut(BaseModel):
    id: str
    deleted: bool = True
