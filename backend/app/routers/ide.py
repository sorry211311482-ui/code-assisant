"""IDE External Tool endpoints. Include ide.router directly in FastAPI."""

from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field

from ..schemas.error import ErrorBody, ErrorEnvelope
from ..security.path_guard import RepoError
from ..services.ide_bridge import (
    IdeBridgeService,
    IdeContextEvent,
    IdeEditor,
    IdeJump,
    JumpEditor,
)
from ..services.repo_registry import RepoRegistry
from .repos import get_repo_registry


class IdeContextRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    editor: IdeEditor
    file_path: str = Field(min_length=1)
    line: int = Field(ge=1)
    end_line: int | None = Field(default=None, ge=1)
    selection: str | None = None
    repo_id: str | None = Field(default=None, min_length=1)


class IdeContextAccepted(BaseModel):
    accepted: Literal[True] = True
    repo_id: str
    relative_path: str
    line: int
    end_line: int | None


class IdeContextLatest(BaseModel):
    event: IdeContextEvent | None


class _IdeRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                # Raw validation details can contain the selection or local paths.
                error = RepoError(
                    "INVALID_ARGUMENT", "IDE 参数有误。", "请检查编辑器、路径和行号。", 400
                )
            except RepoError as exc:
                error = exc
            body = ErrorBody(
                code=error.code,
                message=error.message,
                hint=error.hint,
                trace_id=getattr(request.state, "trace_id", None) or f"tr_{uuid4().hex}",
            )
            return JSONResponse(
                ErrorEnvelope(error=body).model_dump(), status_code=error.status_code
            )

        return handle


router = APIRouter(prefix="/api/ide", tags=["ide"], route_class=_IdeRoute)


def get_ide_service(
    registry: Annotated[RepoRegistry, Depends(get_repo_registry)],
) -> IdeBridgeService:
    return IdeBridgeService(registry)


Service = Annotated[IdeBridgeService, Depends(get_ide_service)]


@router.post("/context")
def post_context(request: Request, body: IdeContextRequest, service: Service) -> IdeContextAccepted:
    event = service.context_event(**body.model_dump())
    # Publish one immutable snapshot per application, only after validation succeeds.
    request.app.state.latest_ide_context = event
    return IdeContextAccepted(
        repo_id=event.repo_id,
        relative_path=event.relative_path,
        line=event.line,
        end_line=event.end_line,
    )


@router.get("/context/latest")
def get_latest_context(request: Request, service: Service) -> IdeContextLatest:
    event = getattr(request.app.state, "latest_ide_context", None)
    return IdeContextLatest(event=service.latest_context(event))


@router.get("/jump")
def get_jump(
    service: Service,
    repo_id: str = Query(..., min_length=1),
    path: str = Query(..., min_length=1),
    line: int = Query(default=1, ge=1),
    editor: JumpEditor = "vscode",
) -> IdeJump:
    return service.build_jump(repo_id=repo_id, path=path, line=line, editor=editor)
