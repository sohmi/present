"""Request schemas for participant response submission (PLAN.md §8)."""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, StringConstraints


class ResponseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    block_id: Annotated[str, StringConstraints(min_length=1, max_length=36)]
    # ``Any`` on purpose: wrong answer shapes must reach the exact-order state
    # checks and return 422 ``invalid_answer`` rather than a shape error.
    answer: Any
    idempotency_key: Annotated[str, StringConstraints(min_length=1, max_length=128)]
