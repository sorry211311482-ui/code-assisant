from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class CodeLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    line: int = Field(ge=1)
    text: str


class MockedCall(BaseModel):
    model_config = ConfigDict(extra="forbid")

    step_index: int = Field(ge=0)
    target: str
    kind: str
    args_summary: str
    mock_return: str


class LocalsDiff(BaseModel):
    model_config = ConfigDict(extra="forbid")

    added: dict[str, Any] = Field(default_factory=dict)
    changed: dict[str, Any] = Field(default_factory=dict)
    removed: list[str] = Field(default_factory=list)


class StructureEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target: str
    op: str
    summary: str


class StepTraceStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: int = Field(ge=0)
    line: int = Field(ge=1)
    function: str
    event: str
    locals_snapshot: dict[str, Any] = Field(default_factory=dict)
    locals_diff: LocalsDiff = Field(default_factory=LocalsDiff)
    structure_events: list[StructureEvent] = Field(default_factory=list)
    stdout_delta: str = ""
    explanation: str = ""


class StepTrace(BaseModel):
    model_config = ConfigDict(extra="forbid")

    trace_id: str
    repo_id: str
    file_path: str
    language: Literal["python", "typescript", "javascript"]
    entry_symbol: str | None = None
    mode: Literal["real", "simulated"]
    fallback_reason: str | None = None
    code_lines: list[CodeLine] = Field(default_factory=list)
    mocked_calls: list[MockedCall] = Field(default_factory=list)
    steps: list[StepTraceStep] = Field(default_factory=list)
    truncated: bool = False
    duration_ms: int = Field(ge=0, default=0)

    @model_validator(mode="after")
    def _validate_mode_reason(self) -> "StepTrace":
        if self.mode == "simulated":
            if not self.fallback_reason or not self.fallback_reason.strip():
                raise ValueError("fallback_reason is required when mode is simulated")
        else:
            # real mode: fallback_reason must be null
            if self.fallback_reason is not None:
                raise ValueError("fallback_reason must be null when mode is real")
        if len(self.steps) > 200:
            raise ValueError("steps length must be <= 200")
        return self
