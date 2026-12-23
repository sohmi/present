"""Request schemas for sessions and participant join."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints

SessionAction = Literal["next", "previous", "open", "close", "reveal", "pause", "resume", "end"]


class SessionCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    experience_id: str


class SessionControlIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: SessionAction


class JoinIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=12)]
    # Free-form so a rejoin with a valid same-session cookie can ignore it;
    # new identities are sanitized/validated in the participants service.
    display_name: str
