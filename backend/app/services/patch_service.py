"""Patch operations on server-side mounts. Only the proposal is an agent tool."""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import stat
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path
from time import monotonic
from uuid import uuid4

from ..security.path_guard import RepoError
from ..security.write_guard import WriteGuard
from .repo_registry import RepoRegistry


class PatchService:
    def __init__(self, registry: RepoRegistry):
        self.registry = registry

    def _workspace_root(self, repo_id: str) -> Path:
        return self.registry.get(repo_id, for_write=True).root_path

    def propose_workspace_patch(
        self,
        *,
        repo_id: str,
        target_path: str,
        new_content: str,
        rationale: str,
        risk_summary: str | None = None,
    ) -> dict[str, str]:
        with self._operation("propose_workspace_patch") as (db, _):
            repo = self.registry.get(repo_id, for_write=True)
            return WriteGuard(db).propose_patch(
                repo_id=repo.repo_id,
                repo_root=repo.root_path,
                repo_role=repo.role,
                target_path=target_path,
                new_content=new_content,
                rationale=rationale,
                risk_summary=risk_summary,
            )

    def confirm_patch(
        self,
        *,
        proposal_id: str,
        confirm_token: str | None = None,
        confirmed_by_user: bool = False,
    ) -> dict[str, str | bool]:
        with self._operation("confirm_patch") as (db, trace_id):
            guard = WriteGuard(db, workspace_root=self._workspace_root)
            return guard.confirm_patch(
                proposal_id=proposal_id,
                confirm_token=confirm_token,
                confirmed_by_user=confirmed_by_user,
                trace_id=trace_id,
            )

    @contextmanager
    def _operation(self, action: str) -> Iterator[tuple[sqlite3.Connection, str]]:
        trace_id = f"tr_{uuid4().hex}"
        start = monotonic()
        try:
            with closing(sqlite3.connect(self.registry.db_path)) as db:
                yield db, trace_id
        except RepoError as exc:
            error = exc
        except sqlite3.Error:
            error = RepoError("INTERNAL_ERROR", "无法处理补丁提案。", "请检查本地数据库。", 500)
        else:
            self._audit(action, trace_id, start, None)
            return
        error.trace_id = trace_id
        self._audit(action, trace_id, start, error.code)
        raise error

    def _audit(self, action: str, trace_id: str, start: float, code: str | None) -> None:
        # Log only generated IDs, fixed actions and error codes. Never log request data.
        now = datetime.now().astimezone()
        record = {
            "run_id": trace_id,
            "trace_id": trace_id,
            "case_id": None,
            "feature_id": "F07",
            "timestamp": now.isoformat(),
            "model": None,
            "prompt_version": None,
            "input": {},
            "steps": [action],
            "tool_calls": [],
            "token_usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
            "latency_ms": int((monotonic() - start) * 1000),
            "outcome": "fail" if code else "pass",
            "error": code,
        }
        data = self.registry.db_path.parent
        traces = (data.parent if data.name == "data" else data) / "traces"
        line = json.dumps(record) + "\n"
        try:
            # A rejected request must not append to a linked repository file.
            traces.mkdir(exist_ok=True)
            directory = os.open(traces, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                flags = os.O_APPEND | os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                fd = os.open(f"{now.date()}.jsonl", flags, 0o600, dir_fd=directory)
            finally:
                os.close(directory)
            with os.fdopen(fd, "a", encoding="utf-8") as stream:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    raise OSError("Unsafe trace file")
                stream.write(line)
        except OSError:
            # Do not report an already-applied patch as retryable.
            logging.getLogger(__name__).error("Patch trace fallback %s", line)
