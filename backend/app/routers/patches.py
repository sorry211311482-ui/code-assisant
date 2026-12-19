"""Include patches.router directly. Only this HTTP boundary exposes confirmation."""

from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict

from ..schemas.error import ErrorBody, ErrorEnvelope
from ..security.path_guard import RepoError
from ..services.patch_service import PatchService
from .repos import Registry


class ProposeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    repo_id: str
    target_path: str
    new_content: str
    rationale: str
    risk_summary: str | None = None


class ConfirmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    proposal_id: str
    confirm_token: str | None = None  # Missing tokens must reach the guard for a 403.
    confirmed_by_user: bool = False


class PatchProposal(BaseModel):
    """Frozen F01 wire format. Rationale is input-only."""

    model_config = ConfigDict(extra="forbid")

    proposal_id: str
    repo_id: str
    target_path: str
    confirm_token: str
    expires_at: str
    unified_diff: str
    risk_summary: str
    base_sha256: str


class AppliedPatch(BaseModel):
    applied: Literal[True]
    repo_id: str
    target_path: str
    new_sha256: str
    trace_id: str


class _PatchRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                # Pydantic validation details may include a token or source code.
                error = RepoError("INVALID_ARGUMENT", "补丁参数有误。", "请检查字段与类型。", 400)
            except RepoError as exc:
                error = exc
            body = ErrorBody(
                code=error.code,
                message=error.message,
                hint=error.hint,
                trace_id=getattr(error, "trace_id", None) or f"tr_{uuid4().hex}",
            )
            return JSONResponse(ErrorEnvelope(error=body).model_dump(), status_code=error.status_code)

        return handle


router = APIRouter(prefix="/api/patches", tags=["patches"], route_class=_PatchRoute)


def get_patch_service(registry: Registry) -> PatchService:
    return PatchService(registry)


Service = Annotated[PatchService, Depends(get_patch_service)]


@router.post("/propose", response_model=PatchProposal)
def propose_patch(body: ProposeRequest, service: Service):
    return service.propose_workspace_patch(**body.model_dump())


@router.post("/confirm", response_model=AppliedPatch)
def confirm_patch(body: ConfirmRequest, service: Service):
    return service.confirm_patch(**body.model_dump())
