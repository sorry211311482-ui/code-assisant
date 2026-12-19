"""Wire models for the module overview and the separate explanation resource."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from .memory import Mastery

TargetKind = Literal["module", "symbol"]
Label = Annotated[str, Field(pattern=r"\S", max_length=256)]
PathText = Annotated[str, Field(pattern=r"\S", max_length=4096)]
TargetId = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,255}$")]
ShortText = Annotated[str, Field(pattern=r"\S", max_length=500)]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)


class ExplainRequest(_StrictModel):
    target_id: TargetId
    target_kind: TargetKind
    label: Label
    file_path: PathText
    start_line: int = Field(default=1, ge=1)
    scope_path: PathText | None = None
    upstream: list[Label] = Field(default_factory=list, max_length=20)
    downstream: list[Label] = Field(default_factory=list, max_length=20)
    force_refresh: bool = False


class ExplanationContent(_StrictModel):
    """Only these four fields can be authored by the model."""

    one_liner: ShortText
    why_exists: str = Field(pattern=r"\S", max_length=1600)
    key_concepts: list[ShortText] = Field(max_length=10)
    reading_order: list[ShortText] = Field(max_length=10)


class NodeExplanation(ExplanationContent):
    repo_id: str
    target_id: TargetId
    target_kind: TargetKind
    label: Label
    file_path: PathText
    content_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    model: str
    prompt_version: str
    updated_at: str
    cached: bool


class OverviewRequest(_StrictModel):
    hide_glue: bool = True
    max_modules: int = Field(default=20, ge=1, le=100)


class OverviewModule(_StrictModel):
    id: str
    label: str
    scope_path: str
    category: Literal["package", "app", "service", "lib", "crate", "directory"]
    language: Literal["python", "typescript", "javascript", "rust"]
    file_count: int = Field(ge=1)
    symbol_count: int = Field(ge=0)
    entry_file: str
    entry_line: int = Field(default=1, ge=1)
    summary_hint: str
    mastery: Mastery = "unread"
    cached_explanation: NodeExplanation | None = None


class OverviewEdge(_StrictModel):
    from_id: str
    to_id: str
    relation: Literal["depends_on"] = "depends_on"
    weight: int = Field(ge=1)


class ArchitectureOverview(_StrictModel):
    repo_id: str
    layout_kind: Literal["monorepo", "single"]
    modules: list[OverviewModule]
    edges: list[OverviewEdge]
    hidden_glue_count: int = Field(ge=0)
