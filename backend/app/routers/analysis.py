"""Standalone analysis routes. Mount analysis.router alongside the guide router."""

import sqlite3
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from ..agent import DeepSeekClient
from ..agent.guide_loop import PROMPT_VERSION
from ..schemas.error import ErrorBody, ErrorEnvelope
from ..security.path_guard import RepoError
from ..services.analysis_service import (
    AnalysisService,
    DualDiffRequest,
    DualRepoDiff,
    MentalModelCard,
    MentalModelRequest,
)
from ..services.trace_store import TraceRecord, TraceStore
from .repos import Registry


class _AnalysisRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            start = monotonic()
            trace = TraceRecord(
                feature_id="F14",
                prompt_version=PROMPT_VERSION,
                outcome="fail",
                input={"operation": self.path.rsplit("/", 1)[-1]},
            )
            request.state.analysis_trace = trace
            error = None
            try:
                response = await handler(request)
            except RequestValidationError:
                error = RepoError(
                    "INVALID_ARGUMENT", "分析参数无效。", "请检查字段、类型和行号。", 400
                )
            except RepoError as exc:
                error = exc
            except (OSError, sqlite3.Error):
                error = RepoError(
                    "INTERNAL_ERROR", "无法读取分析数据。", "请检查挂载和数据目录。", 500
                )
            if error is None:
                trace.outcome = "pass"
                response.headers["X-Trace-Id"] = trace.trace_id
            else:
                trace.error = {"code": error.code, "message": error.message, "hint": error.hint}
                body = ErrorBody(trace_id=trace.trace_id, **trace.error)
                response = JSONResponse(
                    ErrorEnvelope(error=body).model_dump(), status_code=error.status_code
                )
            trace.latency_ms = int((monotonic() - start) * 1000)
            await run_in_threadpool(TraceStore().write, trace)
            return response

        return handle


router = APIRouter(prefix="/api/analysis", tags=["analysis"], route_class=_AnalysisRoute)


def get_deepseek_client() -> DeepSeekClient:
    return DeepSeekClient()


def get_analysis_service(
    request: Request,
    registry: Registry,
    client: Annotated[DeepSeekClient, Depends(get_deepseek_client)],
) -> AnalysisService:
    return AnalysisService(registry, client, request.state.analysis_trace)


Service = Annotated[AnalysisService, Depends(get_analysis_service)]


@router.post("/mental-model")
def mental_model(body: MentalModelRequest, service: Service) -> MentalModelCard:
    return service.mental_model(body)


@router.post("/dual-diff", response_model_exclude_none=True)
def dual_diff(body: DualDiffRequest, service: Service) -> DualRepoDiff:
    return service.dual_diff(body)
