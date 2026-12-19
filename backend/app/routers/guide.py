"""Server-sent guide events. Do not echo input excerpts in validation errors."""

import json
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from ..agent import DeepSeekClient
from ..agent.openui_stream import PROMPT_VERSION, GuideRequest, guide_events
from ..schemas.error import ErrorBody, ErrorEnvelope
from ..services.memory_service import MemoryService
from ..services.trace_store import TraceStore
from .analysis import get_deepseek_client
from .memory import get_memory_service
from .repos import Registry
from .traces import get_trace_store


class _GuideRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                error = {"code": "INVALID_ARGUMENT", "message": "导读请求参数无效。"}
                trace = await run_in_threadpool(
                    get_trace_store().write,
                    {
                        "feature_id": "F15",
                        "prompt_version": PROMPT_VERSION,
                        "outcome": "fail",
                        "error": error,
                    },
                )
                body = ErrorBody(
                    trace_id=trace.trace_id, hint="请检查问题、文件路径及历史消息。", **error
                )
                return JSONResponse(ErrorEnvelope(error=body).model_dump(), status_code=400)

        return handle


router = APIRouter(prefix="/api/guide", tags=["guide"], route_class=_GuideRoute)


@router.post("/stream", response_class=StreamingResponse)
def stream(
    body: GuideRequest,
    registry: Registry,
    memory: Annotated[MemoryService, Depends(get_memory_service)],
    client: Annotated[DeepSeekClient, Depends(get_deepseek_client)],
    store: Annotated[TraceStore, Depends(get_trace_store)],
) -> StreamingResponse:
    def frames():
        for event, data in guide_events(body, registry, memory, client, store):
            yield f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        frames(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"}
    )
