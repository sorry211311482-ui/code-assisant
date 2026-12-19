"""Read-only architecture maps. Include architecture.router directly in FastAPI."""

from typing import Annotated, Any
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field

from ..analyzers.structure import ArchitectureMap, extract_architecture_map
from ..schemas.error import ErrorBody, ErrorEnvelope
from ..security.path_guard import RepoError
from ..services.repo_registry import RepoRegistry
from .repos import get_repo_registry

try:
    from .memory import get_memory_service
except ModuleNotFoundError as exc:
    # F05 can run on just the F03/F04 backend, before F06 is installed.
    if exc.name != f"{__package__}.memory":
        raise

    def get_memory_service():
        return None


class ArchitectureRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    entry_hint: str | None = None
    hide_glue: bool = True
    max_nodes: int = Field(default=16, ge=4, le=24)
    scope_path: str | None = None


class _ArchitectureRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                error = RepoError(
                    "INVALID_ARGUMENT",
                    "分析参数无效。",
                    "请检查 entry_hint、hide_glue 和 max_nodes（4 到 24）。",
                    400,
                )
            except RepoError as exc:
                error = exc
            body = ErrorBody(
                code=error.code,
                message=error.message,
                hint=error.hint,
                trace_id=getattr(request.state, "trace_id", None) or f"tr_{uuid4().hex}",
            )
            return JSONResponse(ErrorEnvelope(error=body).model_dump(), status_code=error.status_code)

        return handle


router = APIRouter(prefix="/api/repos", tags=["architecture"], route_class=_ArchitectureRoute)


@router.post("/{repo_id}/architecture-map")
def architecture_map(
    repo_id: str,
    registry: Annotated[RepoRegistry, Depends(get_repo_registry)],
    memory: Annotated[Any, Depends(get_memory_service)],
    body: ArchitectureRequest | None = None,
) -> ArchitectureMap:
    options = body or ArchitectureRequest()
    result = extract_architecture_map(registry, repo_id, **options.model_dump())
    if memory is not None:
        items = memory.list_memory(registry=registry, repo_id=repo_id)["items"]
        mastery = {item["node_id"]: item["mastery"] for item in items}
        for node in result.nodes:
            node.mastery = mastery.get(node.id, "unread")
    return result
