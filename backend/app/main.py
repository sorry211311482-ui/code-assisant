from __future__ import annotations

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field

from app.config import Settings
from app.errors import install_exception_handlers
from app.routers.files import router as files_router
from app.routers.health import router as health_router
from app.routers.memory import router as memory_router
from app.routers.repos import router as repos_router

APP_VERSION = "0.1.0"


class _ValidationProbe(BaseModel):
    """Internal-only schema used by F02 tests to trigger validation errors."""

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(ge=1, le=200)


def create_app() -> FastAPI:
    app = FastAPI(title="code-assisant-backend", version=APP_VERSION)
    app.state.version = APP_VERSION
    app.state.settings = Settings.from_env()

    install_exception_handlers(app)
    app.include_router(health_router)
    app.include_router(repos_router)
    app.include_router(files_router)
    app.include_router(memory_router)

    @app.post("/api/_validation_probe")
    def _validation_probe(payload: _ValidationProbe) -> dict[str, int]:
        return {"limit": payload.limit}

    return app


app = create_app()
