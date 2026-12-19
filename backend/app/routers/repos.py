"""Mount management. Include this router directly in the FastAPI app."""

from functools import cache
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict

from ..security.path_guard import RepoError
from ..services.repo_registry import LanguageHint, RepoInfo, RepoRegistry, RepoRole


class MountRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    root_path: str
    role: RepoRole
    language_hint: LanguageHint | None = None


class _RepoRoute(APIRoute):
    """Map errors locally so this router can run independently of the app."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                error = RepoError(
                    "INVALID_ARGUMENT", "挂载参数有误。", "请检查名称、目录、角色和语言。", 400
                )
            except RepoError as exc:
                error = exc
            return JSONResponse(
                status_code=error.status_code,
                content={
                    "error": {
                        "code": error.code,
                        "message": error.message,
                        "hint": error.hint,
                        "trace_id": getattr(request.state, "trace_id", None) or f"tr_{uuid4().hex}",
                        "details": {},
                    }
                },
            )

        return handle


router = APIRouter(prefix="/api/repos", tags=["repos"], route_class=_RepoRoute)


@cache
def get_repo_registry() -> RepoRegistry:
    return RepoRegistry()


Registry = Annotated[RepoRegistry, Depends(get_repo_registry)]


@router.get("")
def list_repos(registry: Registry) -> dict[str, list[RepoInfo]]:
    return {"items": registry.list_repos()}


@router.post("/mount", status_code=201)
def mount_repo(body: MountRequest, registry: Registry) -> RepoInfo:
    return registry.mount(**body.model_dump())


@router.delete("/{repo_id}")
def unmount_repo(repo_id: str, registry: Registry) -> dict[str, str | bool]:
    registry.unmount(repo_id)
    return {"removed": True, "repo_id": repo_id}
