from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


Mastery = Literal["unread", "confused", "mastered"]


class LearningMemoryUpsert(BaseModel):
    model_config = ConfigDict(extra="forbid")

    module_title: str = ""
    one_liner: str
    upstream: list[str] = Field(default_factory=list)
    downstream: list[str] = Field(default_factory=list)
    mastery: Mastery = "unread"
    notes: str | None = None


class ConfusionNoteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str
    line_range: str | None = None
    resolved: bool = False


class ConfusionNotePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    resolved: bool | None = None
    answer: str | None = None


class ConfusionNoteOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    question: str
    resolved: bool
    answer: str | None = None


class LearningMemoryOut(BaseModel):
    """Contract-shaped learning memory node (matches LearningMemory.schema.json)."""

    model_config = ConfigDict(extra="forbid")

    repo_id: str
    node_id: str
    module_title: str
    one_liner: str
    upstream: list[str] = Field(default_factory=list)
    downstream: list[str] = Field(default_factory=list)
    mastery: Mastery
    confusions: list[ConfusionNoteOut] = Field(default_factory=list)


class LearningMemoryListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    repo_id: str
    items: list[LearningMemoryOut]
