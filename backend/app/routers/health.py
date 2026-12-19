from __future__ import annotations

from fastapi import APIRouter, Request

from app.config import Settings
from app.schemas.health import HealthResponse

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health", response_model=HealthResponse)
def health(request: Request) -> HealthResponse:
    settings = getattr(request.app.state, "settings", None)
    if not isinstance(settings, Settings):
        settings = Settings.from_env()
        request.app.state.settings = settings
    return HealthResponse(
        status="ok",
        version=request.app.state.version,
        default_model=settings.deepseek_model,
        base_url=settings.deepseek_base_url,
        api_key_configured=settings.deepseek_api_key_configured,
        db_ready=settings.db_ready,
    )
