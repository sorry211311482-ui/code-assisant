from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class PatchProposal(BaseModel):
    model_config = ConfigDict(extra="forbid")

    proposal_id: str
    repo_id: str
    target_path: str
    unified_diff: str
    confirm_token: str
    expires_at: str
    risk_summary: str
    base_sha256: str
    rationale: str


class PatchConfirmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    proposal_id: str
    confirm_token: str
    confirmed_by_user: bool = Field(default=False)
