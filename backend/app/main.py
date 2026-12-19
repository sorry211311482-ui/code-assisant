from __future__ import annotations

import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field

# The original health and error modules import app.* even when launched from
# the repository root as backend.app.main:app.
if __package__ == "backend.app":
    sys.modules.setdefault("app", sys.modules[__package__])
elif __package__ == "app":
    # Make shared contracts importable when launched from backend/ as app.main.
    root = str(Path(__file__).resolve().parents[2])
    if root not in sys.path:
        sys.path.append(root)

from app.config import Settings

from .errors import install_exception_handlers
from .routers import (
    analysis,
    architecture,
    files,
    guide,
    health,
    ide,
    layered_map,
    memory,
    patches,
    repos,
    sandbox,
    traces,
)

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
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            "http://127.0.0.1:4173",
            "http://localhost:4173",
        ],
        allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$",
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["X-Trace-Id", "X-Execution-Mode", "X-Simulation-Notice"],
    )
    app.include_router(health.router)
    app.include_router(repos.router)
    app.include_router(files.router)
    app.include_router(architecture.router)
    app.include_router(layered_map.router)
    app.include_router(memory.router)
    app.include_router(patches.router)
    app.include_router(ide.router)
    app.include_router(traces.router)
    app.include_router(sandbox.router)
    app.include_router(analysis.router)
    app.include_router(guide.router)

    @app.post("/api/_validation_probe")
    def _validation_probe(payload: _ValidationProbe) -> dict[str, int]:
        return {"limit": payload.limit}

    return app


app = create_app()
