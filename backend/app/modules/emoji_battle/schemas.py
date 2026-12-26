"""Request schemas for participant emoji_battle side/total endpoints (PLAN.md §15)."""

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StringConstraints

BlockId = Annotated[str, StringConstraints(min_length=1, max_length=36)]


class BattleSideIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    block_id: BlockId
    side: Annotated[StrictInt, Field(ge=0, le=1)]


class BattleTotalIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    block_id: BlockId
    total: Annotated[StrictInt, Field(ge=0)]
