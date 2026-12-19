from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


Mastery = Literal["unread", "confused", "mastered"]


class LearningMemoryUpsert(BaseModel):
    model_config = ConfigDict(extra="forbid")

    one_liner: str
    upstream: list[str] = Field(default_factory=list)
    downstream: list[str] = Field(default_factory=list)
    mastery: Mastery = "unread"
    notes: str | None = None


class LearningMemoryItem(LearningMemoryUpsert):
    repo_id: str
    node_id: str
    updated_at: str


class ConfusionNoteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str
    line_range: str | None = None
    resolved: bool = False


class ConfusionNote(ConfusionNoteCreate):
    id: str
    repo_id: str
    node_id: str
    answer: str | None = None
    created_at: str
    updated_at: str
