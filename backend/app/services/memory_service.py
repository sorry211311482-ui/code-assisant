"""Service layer for learning memory (F06)."""

from __future__ import annotations

from pathlib import Path

from ..db.memory_db import MemoryDB
from .repo_registry import RepoError, RepoRegistry, _not_found


class MemoryService:
    def __init__(self, db_path: Path | str | None = None):
        self.db = MemoryDB(db_path)

    def _require_repo(self, registry: RepoRegistry, repo_id: str):
        try:
            return registry.get(repo_id)
        except RepoError:
            raise
        except Exception:
            raise _not_found()

    def list_memory(
        self,
        *,
        registry: RepoRegistry,
        repo_id: str,
        mastery: str | None = None,
        q: str | None = None,
    ) -> dict:
        self._require_repo(registry, repo_id)
        items = self.db.list_nodes(repo_id=repo_id, mastery=mastery, q=q)
        return {"repo_id": repo_id, "items": items}

    def upsert_node(
        self,
        *,
        registry: RepoRegistry,
        repo_id: str,
        node_id: str,
        module_title: str,
        one_liner: str,
        upstream: list[str],
        downstream: list[str],
        mastery: str,
        notes: str | None = None,
    ) -> dict:
        self._require_repo(registry, repo_id)
        return self.db.upsert_node(
            repo_id=repo_id,
            node_id=node_id,
            module_title=module_title,
            one_liner=one_liner,
            upstream=upstream,
            downstream=downstream,
            mastery=mastery,
            notes=notes,
        )

    def add_confusion(
        self,
        *,
        registry: RepoRegistry,
        repo_id: str,
        node_id: str,
        question: str,
        line_range: str | None = None,
        resolved: bool = False,
    ) -> dict:
        self._require_repo(registry, repo_id)
        node = self.db.get_node(repo_id=repo_id, node_id=node_id)
        if node is None:
            raise RepoError("NOT_FOUND", "Memory node not found.", "Create the node first via PUT /api/memory/{repo_id}/nodes/{node_id}.", 404)
        created = self.db.add_confusion(
            repo_id=repo_id,
            node_id=node_id,
            question=question,
            line_range=line_range,
            resolved=resolved,
        )
        if created is None:
            raise RepoError("NOT_FOUND", "Memory node not found.", "Create the node first.", 404)
        return created

    def patch_confusion(
        self,
        *,
        registry: RepoRegistry,
        repo_id: str,
        confusion_id: str,
        resolved: bool | None = None,
        answer: str | None = None,
    ) -> dict:
        self._require_repo(registry, repo_id)
        updated = self.db.patch_confusion(
            repo_id=repo_id, confusion_id=confusion_id, resolved=resolved, answer=answer
        )
        if updated is None:
            raise RepoError("NOT_FOUND", "Confusion not found.", "Check the confusion_id.", 404)
        return updated
