from __future__ import annotations

import uuid
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.schemas.error import ErrorBody, ErrorEnvelope


def new_trace_id() -> str:
    return f"tr_{uuid.uuid4().hex[:12]}"


def error_response(
    *,
    status_code: int,
    code: str,
    message: str,
    hint: str,
    trace_id: str | None = None,
    details: dict[str, Any] | None = None,
) -> JSONResponse:
    envelope = ErrorEnvelope(
        error=ErrorBody(
            code=code,
            message=message,
            hint=hint,
            trace_id=trace_id or new_trace_id(),
            details=details or {},
        )
    )
    return JSONResponse(status_code=status_code, content=envelope.model_dump())


def _status_to_code(status_code: int) -> str:
    if status_code == 400:
        return "INVALID_ARGUMENT"
    if status_code == 404:
        return "NOT_FOUND"
    if status_code == 403:
        return "FORBIDDEN"
    if status_code == 409:
        return "CONFLICT"
    if status_code >= 500:
        return "INTERNAL_ERROR"
    return "HTTP_ERROR"


def _http_exception_response(exc: HTTPException | StarletteHTTPException) -> JSONResponse:
    detail = exc.detail
    if isinstance(detail, dict) and "error" in detail:
        return JSONResponse(status_code=exc.status_code, content=detail)
    if isinstance(detail, dict):
        code = str(detail.get("code") or _status_to_code(exc.status_code))
        message = str(detail.get("message") or "Request failed.")
        hint = str(detail.get("hint") or "See details for more information.")
        raw_details = detail.get("details")
        details = raw_details if isinstance(raw_details, dict) else {"detail": detail}
        return error_response(
            status_code=exc.status_code,
            code=code,
            message=message,
            hint=hint,
            details=details,
        )
    message = str(detail) if detail else "Request failed."
    code = _status_to_code(exc.status_code)
    hint = "Check the request and try again."
    if exc.status_code == 404:
        hint = "Confirm the path exists and the resource ID is correct."
    return error_response(status_code=exc.status_code, code=code, message=message, hint=hint)


def install_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(RequestValidationError)
    async def _validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:  # noqa: ARG001
        details = {"errors": exc.errors()[:20]}
        return error_response(
            status_code=400,
            code="INVALID_ARGUMENT",
            message="Request validation failed.",
            hint="Check required fields, types, and value ranges, then retry.",
            details=details,
        )

    @app.exception_handler(StarletteHTTPException)
    async def _starlette_http_exception_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:  # noqa: ARG001
        return _http_exception_response(exc)

    @app.exception_handler(HTTPException)
    async def _http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:  # noqa: ARG001
        return _http_exception_response(exc)

    @app.exception_handler(Exception)
    async def _unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:  # noqa: ARG001
        return error_response(
            status_code=500,
            code="INTERNAL_ERROR",
            message="Internal server error.",
            hint="Check server logs with the trace_id.",
            details={"type": type(exc).__name__},
        )
