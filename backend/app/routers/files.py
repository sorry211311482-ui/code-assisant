"""File browse/read/search routes."""

from functools import cache
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from ..security.path_guard import RepoError
from ..services.file_browser import FileBrowserService
from ..services.repo_registry import RepoRegistry


class _FilesRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                error = RepoError("INVALID_ARGUMENT", "请求参数有误。", "请检查 query 参数。", 400)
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


router = APIRouter(prefix="/api/repos", tags=["files"], route_class=_FilesRoute)


@cache
def get_repo_registry() -> RepoRegistry:
    return RepoRegistry()


Registry = Annotated[RepoRegistry, Depends(get_repo_registry)]


def _service(registry: RepoRegistry) -> FileBrowserService:
    return FileBrowserService(registry)


@router.get("/{repo_id}/tree")
def get_tree(
    repo_id: str,
    registry: Registry,
    hide_glue: bool = Query(default=True),
    max_depth: int = Query(default=5, ge=1, le=20),
):
    return _service(registry).build_tree(repo_id, hide_glue=hide_glue, max_depth=max_depth)


@router.get("/{repo_id}/file")
def get_file(
    repo_id: str,
    registry: Registry,
    path: str = Query(..., min_length=1),
    start_line: int = Query(default=1, ge=1),
    end_line: int = Query(default=200, ge=1),
):
    return _service(registry).read_file_slice(repo_id, path, start_line=start_line, end_line=end_line)


@router.get("/{repo_id}/search")
def search_repo(
    repo_id: str,
    registry: Registry,
    q: str = Query(..., min_length=1),
    limit: int = Query(default=30, ge=1, le=200),
):
    return _service(registry).search(repo_id, q, limit=limit)
