"""Owner-scoped experience and block routes under ``/api/v1``."""

from __future__ import annotations

from fastapi import APIRouter, Request
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.auth.service import SESSION_COOKIE
from app.modules.experiences import service
from app.modules.experiences.schemas import (
    BlockCreateIn,
    BlockOrderIn,
    BlockUpdateIn,
    ExperienceCreateIn,
    ExperienceDeletedOut,
    ExperienceDraftOut,
    ExperienceListOut,
    ExperienceSummaryOut,
    ExperienceUpdateIn,
)

router = APIRouter(prefix="/experiences", tags=["experiences"])
blocks_router = APIRouter(prefix="/blocks", tags=["experiences"])


def _engine(request: Request) -> AsyncEngine:
    engine: AsyncEngine = request.app.state.engine
    return engine


def _token(request: Request) -> str | None:
    return request.cookies.get(SESSION_COOKIE)


@router.get("", response_model=ExperienceListOut)
async def list_experiences(request: Request) -> ExperienceListOut:
    items = await service.list_experiences(_engine(request), _token(request))
    return ExperienceListOut(experiences=[ExperienceSummaryOut(**item) for item in items])


@router.post("", status_code=201, response_model=ExperienceDraftOut)
async def create_experience(payload: ExperienceCreateIn, request: Request) -> ExperienceDraftOut:
    draft = await service.create_experience(
        _engine(request),
        _token(request),
        title=payload.title,
        description=payload.description,
    )
    return ExperienceDraftOut(**draft)


@router.get("/{experience_id}", response_model=ExperienceDraftOut)
async def get_experience(experience_id: str, request: Request) -> ExperienceDraftOut:
    draft = await service.get_experience(_engine(request), _token(request), experience_id)
    return ExperienceDraftOut(**draft)


@router.patch("/{experience_id}", response_model=ExperienceDraftOut)
async def update_experience(
    experience_id: str, payload: ExperienceUpdateIn, request: Request
) -> ExperienceDraftOut:
    changes = payload.model_dump(include=set(payload.model_fields_set))
    draft = await service.update_experience(
        _engine(request),
        _token(request),
        experience_id,
        if_match=request.headers.get("if-match"),
        changes=changes,
    )
    return ExperienceDraftOut(**draft)


@router.delete("/{experience_id}", response_model=ExperienceDeletedOut)
async def delete_experience(experience_id: str, request: Request) -> ExperienceDeletedOut:
    await service.delete_experience(_engine(request), _token(request), experience_id)
    return ExperienceDeletedOut(id=experience_id, deleted=True)


@router.post("/{experience_id}/duplicate", status_code=201, response_model=ExperienceDraftOut)
async def duplicate_experience(experience_id: str, request: Request) -> ExperienceDraftOut:
    draft = await service.duplicate_experience(_engine(request), _token(request), experience_id)
    return ExperienceDraftOut(**draft)


@router.post("/{experience_id}/blocks", status_code=201, response_model=ExperienceDraftOut)
async def add_block(
    experience_id: str, payload: BlockCreateIn, request: Request
) -> ExperienceDraftOut:
    draft = await service.add_block(
        _engine(request),
        _token(request),
        experience_id,
        if_match=request.headers.get("if-match"),
        block_type=payload.type,
        config=payload.config,
    )
    return ExperienceDraftOut(**draft)


@router.put("/{experience_id}/blocks/order", response_model=ExperienceDraftOut)
async def reorder_blocks(
    experience_id: str, payload: BlockOrderIn, request: Request
) -> ExperienceDraftOut:
    draft = await service.reorder_blocks(
        _engine(request),
        _token(request),
        experience_id,
        if_match=request.headers.get("if-match"),
        block_ids=payload.block_ids,
    )
    return ExperienceDraftOut(**draft)


@router.post("/{experience_id}/publish", response_model=ExperienceDraftOut)
async def publish_experience(experience_id: str, request: Request) -> ExperienceDraftOut:
    draft = await service.publish_experience(
        _engine(request),
        _token(request),
        experience_id,
        if_match=request.headers.get("if-match"),
    )
    return ExperienceDraftOut(**draft)


@blocks_router.patch("/{block_id}", response_model=ExperienceDraftOut)
async def update_block(
    block_id: str, payload: BlockUpdateIn, request: Request
) -> ExperienceDraftOut:
    draft = await service.update_block(
        _engine(request),
        _token(request),
        block_id,
        if_match=request.headers.get("if-match"),
        config=payload.config,
    )
    return ExperienceDraftOut(**draft)


@blocks_router.delete("/{block_id}", response_model=ExperienceDraftOut)
async def delete_block(block_id: str, request: Request) -> ExperienceDraftOut:
    draft = await service.delete_block(
        _engine(request),
        _token(request),
        block_id,
        if_match=request.headers.get("if-match"),
    )
    return ExperienceDraftOut(**draft)
