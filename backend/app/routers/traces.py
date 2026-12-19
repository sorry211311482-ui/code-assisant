"""Read-only lookup of a single redacted application trace."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from ..schemas.error import ErrorEnvelope
from ..services.trace_store import TraceRecord, TraceStore

router = APIRouter(prefix="/api/traces", tags=["traces"])


def get_trace_store() -> TraceStore:
    return TraceStore()


@router.get("/{trace_id}", responses={404: {"model": ErrorEnvelope}})
def get_trace(trace_id: str, store: Annotated[TraceStore, Depends(get_trace_store)]) -> TraceRecord:
    record = store.get(trace_id)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "TRACE_NOT_FOUND",
                "message": "未找到对应的运行记录。",
                "hint": "请检查 trace_id 和本地 Trace 目录。",
                "details": {},
            },
        )
    return record
