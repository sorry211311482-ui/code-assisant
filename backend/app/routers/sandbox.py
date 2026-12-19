"""Standalone F12 router. F15 includes this router in the main application."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from ..agent import DeepSeekClient
from ..sandbox.orchestrator import TraceRequest, run_step_trace
from ..schemas.error import ErrorBody, ErrorEnvelope
from ..schemas.step_trace import StepTrace
from ..security.path_guard import RepoError
from ..services.repo_registry import RepoRegistry
from ..services.trace_store import TraceStore
from .repos import get_repo_registry
from .traces import get_trace_store


class _SandboxRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                # FastAPI validation can include the complete untrusted body.
                error = RepoError(
                    "INVALID_ARGUMENT", "步进参数无效。", "请检查语言、片段或仓库路径、行号及执行上限。", 400
                )
                record = await run_in_threadpool(
                    get_trace_store().write,
                    {"feature_id": "F12", "outcome": "fail", "error": {"code": error.code}},
                )
                trace_id = record.trace_id
            except RepoError as exc:
                error = exc
                trace_id = exc.trace_id
            body = ErrorBody(code=error.code, message=error.message, hint=error.hint, trace_id=trace_id)
            return JSONResponse(ErrorEnvelope(error=body).model_dump(), status_code=error.status_code)

        return handle


router = APIRouter(prefix="/api/sandbox", tags=["sandbox"], route_class=_SandboxRoute)


def get_deepseek_client() -> DeepSeekClient:
    return DeepSeekClient()


@router.post("/trace")
def trace(
    body: TraceRequest,
    response: Response,
    registry: Annotated[RepoRegistry, Depends(get_repo_registry)],
    client: Annotated[DeepSeekClient, Depends(get_deepseek_client)],
    store: Annotated[TraceStore, Depends(get_trace_store)],
) -> StepTrace:
    result = run_step_trace(body, registry=registry, client=client, trace_store=store)
    # StepTrace's closed schema uses real/simulated and fallback_reason.
    response.headers["X-Execution-Mode"] = "sandbox" if result.mode == "real" else "simulated"
    if result.mode == "simulated":
        response.headers["X-Simulation-Notice"] = "Simulated playback. Not a real execution."
    return result
