"""Version-independent endpoints alongside the closed ArchitectureMap contract."""

import sqlite3
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute

from ..agent import DeepSeekClient
from ..analyzers.overview import extract_architecture_overview
from ..errors import error_response
from ..schemas.layered_map import (
    ArchitectureOverview,
    ExplainRequest,
    NodeExplanation,
    OverviewRequest,
    TargetId,
)
from ..security.path_guard import RepoError
from ..services.memory_service import MemoryService
from ..services.node_explain import explain_node
from ..services.trace_store import TraceRecord, TraceStore
from .analysis import get_deepseek_client
from .memory import get_memory_service
from .repos import Registry
from .traces import get_trace_store


class _LayeredRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                error = RepoError(
                    "INVALID_ARGUMENT", "地图或导读参数无效。", "请检查字段、类型和范围。", 400
                )
            except RepoError as exc:
                error = exc
            except (OSError, sqlite3.Error):
                error = RepoError("INTERNAL_ERROR", "本地数据访问失败。", "请检查挂载和数据目录。", 500)
            return error_response(
                status_code=error.status_code,
                code=error.code,
                message=error.message,
                hint=error.hint,
                trace_id=getattr(request.state, "trace_id", None),
            )

        return handle


router = APIRouter(prefix="/api/repos", tags=["architecture"], route_class=_LayeredRoute)
Memory = Annotated[MemoryService, Depends(get_memory_service)]


@router.post("/{repo_id}/architecture-overview")
def architecture_overview(
    repo_id: str,
    registry: Registry,
    memory: Memory,
    body: OverviewRequest | None = None,
) -> ArchitectureOverview:
    options = body or OverviewRequest()
    result = extract_architecture_overview(registry, repo_id, **options.model_dump())
    mastery = memory.db.mastery_by_id(repo_id)
    cached = memory.db.explanations(repo_id, [m.id for m in result.modules])
    for module in result.modules:
        module.mastery = mastery.get(module.id, "unread")
        item = cached.get(module.id)
        if item and item.target_kind == "module":
            module.cached_explanation = item
    return result


@router.get("/{repo_id}/explain/{target_id}")
def get_explanation(repo_id: str, target_id: TargetId, memory: Memory) -> NodeExplanation:
    item = memory.db.explanations(repo_id, [target_id]).get(target_id)
    if item is None:
        raise RepoError("EXPLANATION_NOT_FOUND", "尚无缓存导读。", "请先为该节点生成导读。", 404)
    return item


@router.post("/{repo_id}/explain")
def explain(
    repo_id: str,
    body: ExplainRequest,
    request: Request,
    response: Response,
    registry: Registry,
    memory: Memory,
    client: Annotated[DeepSeekClient, Depends(get_deepseek_client)],
    store: Annotated[TraceStore, Depends(get_trace_store)],
) -> NodeExplanation:
    start = monotonic()
    trace = TraceRecord(feature_id="F28", outcome="fail")
    request.state.trace_id = trace.trace_id
    try:
        item = explain_node(registry, repo_id, body, memory.db, client, trace)
        trace.outcome = "pass"
        response.headers["X-Trace-Id"] = trace.trace_id
        return item
    except RepoError as error:
        trace.error = {"code": error.code}
        raise
    finally:
        trace.latency_ms = int((monotonic() - start) * 1000)
        store.write(trace)
