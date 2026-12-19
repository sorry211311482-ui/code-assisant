"""SQLite persistence for per-repo learning memory (F06)."""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator
from uuid import uuid4

from ..schemas.layered_map import NodeExplanation

DEFAULT_DB = Path(__file__).resolve().parents[2] / "data" / "memory.db"


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def resolve_db_path(db_path: Path | str | None = None) -> Path:
    if db_path is not None:
        return Path(db_path)
    env = os.environ.get("CODE_ASSISANT_MEMORY_DB")
    if env:
        return Path(env)
    return DEFAULT_DB


class MemoryDB:
    def __init__(self, db_path: Path | str | None = None):
        self.db_path = resolve_db_path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys = ON")
            yield db

    def _init_schema(self) -> None:
        with self._connect() as db:
            db.execute(
                """
                CREATE TABLE IF NOT EXISTS memory_nodes (
                    repo_id TEXT NOT NULL,
                    node_id TEXT NOT NULL,
                    module_title TEXT NOT NULL,
                    one_liner TEXT NOT NULL,
                    upstream_json TEXT NOT NULL,
                    downstream_json TEXT NOT NULL,
                    mastery TEXT NOT NULL CHECK (mastery IN ('unread', 'confused', 'mastered')),
                    notes TEXT,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (repo_id, node_id)
                )
                """
            )
            db.execute(
                """
                CREATE TABLE IF NOT EXISTS memory_confusions (
                    id TEXT PRIMARY KEY,
                    repo_id TEXT NOT NULL,
                    node_id TEXT NOT NULL,
                    question TEXT NOT NULL,
                    line_range TEXT,
                    resolved INTEGER NOT NULL DEFAULT 0,
                    answer TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id, node_id)
                        REFERENCES memory_nodes(repo_id, node_id)
                        ON DELETE CASCADE
                )
                """
            )
            db.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_memory_confusions_node
                ON memory_confusions(repo_id, node_id, created_at)
                """
            )
            # An explanation can exist before the user saves any learning notes.
            db.execute(
                """
                CREATE TABLE IF NOT EXISTS node_explanations (
                    repo_id TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    content_hash TEXT NOT NULL,
                    target_kind TEXT NOT NULL CHECK (target_kind IN ('module', 'symbol')),
                    label TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    one_liner TEXT NOT NULL,
                    why_exists TEXT NOT NULL,
                    key_concepts_json TEXT NOT NULL,
                    reading_order_json TEXT NOT NULL,
                    model TEXT NOT NULL,
                    prompt_version TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (repo_id, target_id)
                )
                """
            )

    def save_explanation(self, item: NodeExplanation) -> None:
        values = item.model_dump()
        values["key_concepts_json"] = json.dumps(item.key_concepts, ensure_ascii=False)
        values["reading_order_json"] = json.dumps(item.reading_order, ensure_ascii=False)
        with self._connect() as db:
            db.execute(
                """
                INSERT INTO node_explanations (
                    repo_id, target_id, content_hash, target_kind, label, file_path,
                    one_liner, why_exists, key_concepts_json, reading_order_json,
                    model, prompt_version, updated_at
                ) VALUES (
                    :repo_id, :target_id, :content_hash, :target_kind, :label, :file_path,
                    :one_liner, :why_exists, :key_concepts_json, :reading_order_json,
                    :model, :prompt_version, :updated_at
                )
                ON CONFLICT(repo_id, target_id) DO UPDATE SET
                    content_hash = excluded.content_hash, target_kind = excluded.target_kind,
                    label = excluded.label, file_path = excluded.file_path,
                    one_liner = excluded.one_liner, why_exists = excluded.why_exists,
                    key_concepts_json = excluded.key_concepts_json,
                    reading_order_json = excluded.reading_order_json,
                    model = excluded.model, prompt_version = excluded.prompt_version,
                    updated_at = excluded.updated_at
                """,
                values,
            )

    def explanations(self, repo_id: str, target_ids: list[str]) -> dict[str, NodeExplanation]:
        if not target_ids:
            return {}
        placeholders = ",".join("?" for _ in target_ids)
        with self._connect() as db:
            rows = db.execute(
                f"SELECT * FROM node_explanations WHERE repo_id = ? AND target_id IN ({placeholders})",
                (repo_id, *target_ids),
            )
            result = {}
            for row in rows:
                data = dict(row)
                data["key_concepts"] = json.loads(data.pop("key_concepts_json"))
                data["reading_order"] = json.loads(data.pop("reading_order_json"))
                result[row["target_id"]] = NodeExplanation(**data, cached=True)
            return result

    def mastery_by_id(self, repo_id: str) -> dict[str, str]:
        with self._connect() as db:
            return dict(db.execute("SELECT node_id, mastery FROM memory_nodes WHERE repo_id = ?", (repo_id,)))

    def upsert_node(
        self,
        *,
        repo_id: str,
        node_id: str,
        module_title: str,
        one_liner: str,
        upstream: list[str],
        downstream: list[str],
        mastery: str,
        notes: str | None = None,
    ) -> dict:
        now = _utc_now()
        with self._connect() as db:
            db.execute(
                """
                INSERT INTO memory_nodes
                    (repo_id, node_id, module_title, one_liner, upstream_json, downstream_json, mastery, notes, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(repo_id, node_id) DO UPDATE SET
                    module_title = excluded.module_title,
                    one_liner = excluded.one_liner,
                    upstream_json = excluded.upstream_json,
                    downstream_json = excluded.downstream_json,
                    mastery = excluded.mastery,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at
                """,
                (
                    repo_id,
                    node_id,
                    module_title,
                    one_liner,
                    json.dumps(upstream, ensure_ascii=False),
                    json.dumps(downstream, ensure_ascii=False),
                    mastery,
                    notes,
                    now,
                ),
            )
        return self.get_node(repo_id=repo_id, node_id=node_id)  # type: ignore[return-value]

    def get_node(self, *, repo_id: str, node_id: str) -> dict | None:
        with self._connect() as db:
            row = db.execute(
                "SELECT * FROM memory_nodes WHERE repo_id = ? AND node_id = ?",
                (repo_id, node_id),
            ).fetchone()
            if row is None:
                return None
            confusions = self._list_confusions(db, repo_id=repo_id, node_id=node_id)
            return self._row_to_node(row, confusions)

    def list_nodes(self, *, repo_id: str, mastery: str | None = None, q: str | None = None) -> list[dict]:
        clauses = ["repo_id = ?"]
        params: list[object] = [repo_id]
        if mastery:
            clauses.append("mastery = ?")
            params.append(mastery)
        if q:
            like = f"%{q.lower()}%"
            clauses.append(
                "(LOWER(node_id) LIKE ? OR LOWER(module_title) LIKE ? OR LOWER(one_liner) LIKE ?)"
            )
            params.extend([like, like, like])
        where = " AND ".join(clauses)
        with self._connect() as db:
            rows = db.execute(
                f"SELECT * FROM memory_nodes WHERE {where} ORDER BY updated_at DESC, node_id ASC",
                params,
            ).fetchall()
            items: list[dict] = []
            for row in rows:
                confusions = self._list_confusions(db, repo_id=repo_id, node_id=row["node_id"])
                items.append(self._row_to_node(row, confusions))
            return items

    def add_confusion(
        self,
        *,
        repo_id: str,
        node_id: str,
        question: str,
        line_range: str | None = None,
        resolved: bool = False,
        answer: str | None = None,
    ) -> dict | None:
        if self.get_node(repo_id=repo_id, node_id=node_id) is None:
            return None
        now = _utc_now()
        cid = f"q_{uuid4().hex[:10]}"
        with self._connect() as db:
            db.execute(
                """
                INSERT INTO memory_confusions
                    (id, repo_id, node_id, question, line_range, resolved, answer, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (cid, repo_id, node_id, question, line_range, 1 if resolved else 0, answer, now, now),
            )
            row = db.execute("SELECT * FROM memory_confusions WHERE id = ?", (cid,)).fetchone()
            return self._row_to_confusion(row) if row else None

    def patch_confusion(
        self,
        *,
        repo_id: str,
        confusion_id: str,
        resolved: bool | None = None,
        answer: str | None = None,
    ) -> dict | None:
        with self._connect() as db:
            row = db.execute(
                "SELECT * FROM memory_confusions WHERE id = ? AND repo_id = ?",
                (confusion_id, repo_id),
            ).fetchone()
            if row is None:
                return None
            new_resolved = row["resolved"] if resolved is None else (1 if resolved else 0)
            new_answer = row["answer"] if answer is None else answer
            now = _utc_now()
            db.execute(
                """
                UPDATE memory_confusions
                SET resolved = ?, answer = ?, updated_at = ?
                WHERE id = ? AND repo_id = ?
                """,
                (new_resolved, new_answer, now, confusion_id, repo_id),
            )
            row2 = db.execute(
                "SELECT * FROM memory_confusions WHERE id = ? AND repo_id = ?",
                (confusion_id, repo_id),
            ).fetchone()
            return self._row_to_confusion(row2) if row2 else None

    def _list_confusions(self, db: sqlite3.Connection, *, repo_id: str, node_id: str) -> list[dict]:
        rows = db.execute(
            """
            SELECT * FROM memory_confusions
            WHERE repo_id = ? AND node_id = ?
            ORDER BY created_at ASC, id ASC
            """,
            (repo_id, node_id),
        ).fetchall()
        return [self._row_to_confusion(r) for r in rows]

    @staticmethod
    def _row_to_node(row: sqlite3.Row, confusions: list[dict]) -> dict:
        return {
            "repo_id": row["repo_id"],
            "node_id": row["node_id"],
            "module_title": row["module_title"],
            "one_liner": row["one_liner"],
            "upstream": json.loads(row["upstream_json"]),
            "downstream": json.loads(row["downstream_json"]),
            "mastery": row["mastery"],
            "confusions": confusions,
        }

    @staticmethod
    def _row_to_confusion(row: sqlite3.Row) -> dict:
        item: dict = {
            "id": row["id"],
            "question": row["question"],
            "resolved": bool(row["resolved"]),
        }
        if row["answer"] is not None:
            item["answer"] = row["answer"]
        return item
