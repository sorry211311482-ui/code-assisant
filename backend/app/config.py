from __future__ import annotations

import os
from dataclasses import dataclass


def _read_env(name: str, default: str) -> str:
    value = os.environ.get(name)
    if value is None:
        return default
    value = value.strip()
    return value if value else default


@dataclass(frozen=True, slots=True)
class Settings:
    deepseek_base_url: str
    deepseek_model: str
    deepseek_api_key_configured: bool
    db_ready: bool = True

    @classmethod
    def from_env(cls) -> "Settings":
        # Only read the key to determine configuration status; never store/return it.
        api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
        return cls(
            deepseek_base_url=_read_env("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
            deepseek_model=_read_env("DEEPSEEK_MODEL", "deepseek-chat"),
            deepseek_api_key_configured=bool(api_key),
            db_ready=True,
        )
