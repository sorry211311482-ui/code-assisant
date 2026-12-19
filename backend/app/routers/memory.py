"""Learning memory REST routes (F06)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from ..schemas.memory import ConfusionNoteCreate, ConfusionNotePatch, LearningMemoryUpsert
from ..services.memory_service import MemoryService
from ..services.repo_registry import RepoError, RepoRegistry
from .repos import get_repo_registry

router = APIRouter(prefix="/api/memory", tags=["memory"])

_DEFAULT_SERVICE = MemoryService()


def get_memory_service() -> MemoryService:
    return _DEFAULT_SERVICE


def _http_error(exc: RepoError):
    from fastapi import HTTPException

    return HTTPException(
        status_code=exc.status_code,
        detail={"code": exc.code, "message": exc.message, "hint": exc.hint, "details": {}},
    )


@router.get("/{repo_id}")
def list_memory(
    repo_id: str,
    mastery: str | None = Query(default=None),
    q: str | None = Query(default=None),
    registry: RepoRegistry = Depends(get_repo_registry),
    service: MemoryService = Depends(get_memory_service),
) -> dict:
    try:
        return service.list_memory(registry=registry, repo_id=repo_id, mastery=mastery, q=q)
    except RepoError as exc:
        raise _http_error(exc) from exc


@router.put("/{repo_id}/nodes/{node_id}")
def upsert_node(
    repo_id: str,
    node_id: str,
    payload: LearningMemoryUpsert,
    registry: RepoRegistry = Depends(get_repo_registry),
    service: MemoryService = Depends(get_memory_service),
) -> dict:
    try:
        module_title = payload.module_title if payload.module_title else node_id
        return service.upsert_node(
            registry=registry,
            repo_id=repo_id,
            node_id=node_id,
            module_title=module_title,
            one_liner=payload.one_liner,
            upstream=payload.upstream,
            downstream=payload.downstream,
            mastery=payload.mastery,
            notes=payload.notes,
        )
    except RepoError as exc:
        raise _http_error(exc) from exc


@router.post("/{repo_id}/nodes/{node_id}/confusions")
def add_confusion(
    repo_id: str,
    node_id: str,
    payload: ConfusionNoteCreate,
    registry: RepoRegistry = Depends(get_repo_registry),
    service: MemoryService = Depends(get_memory_service),
) -> dict:
    try:
        return service.add_confusion(
            registry=registry,
            repo_id=repo_id,
            node_id=node_id,
            question=payload.question,
            line_range=payload.line_range,
            resolved=payload.resolved,
        )
    except RepoError as exc:
        raise _http_error(exc) from exc


@router.patch("/{repo_id}/confusions/{confusion_id}")
def patch_confusion(
    repo_id: str,
    confusion_id: str,
    payload: ConfusionNotePatch,
    registry: RepoRegistry = Depends(get_repo_registry),
    service: MemoryService = Depends(get_memory_service),
) -> dict:
    try:
        return service.patch_confusion(
            registry=registry,
            repo_id=repo_id,
            confusion_id=confusion_id,
            resolved=payload.resolved,
            answer=payload.answer,
        )
    except RepoError as exc:
        raise _http_error(exc) from exc
