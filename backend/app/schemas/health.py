from __future__ import annotations

from pydantic import BaseModel


class HealthResponse(BaseModel):
    status: str
    version: str
    default_model: str
    base_url: str
    api_key_configured: bool
    db_ready: bool
