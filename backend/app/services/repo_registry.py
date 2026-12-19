"""SQLite-backed repository mounts shared by the file and proposal services."""

from __future__ import annotations

import os
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, get_args
from uuid import uuid4

from ..security.path_guard import PathGuard, RepoError, check_sensitive_path

RepoRole = Literal["reference", "workspace"]
LanguageHint = Literal["python", "typescript", "mixed"]
DEFAULT_DB = Path(__file__).resolve().parents[3] / "data" / "code_assisant.db"


@dataclass(frozen=True)
class RepoInfo:
    repo_id: str
    name: str
    root_path: Path
    role: RepoRole
    language_hint: LanguageHint | None

    @classmethod
    def from_row(cls, row: sqlite3.Row) -> RepoInfo:
        return cls(
            row["repo_id"], row["name"], Path(row["root_path"]), row["role"], row["language_hint"]
        )


def _not_found() -> RepoError:
    return RepoError("REPO_NOT_FOUND", "仓库未挂载。", "请先查看已挂载的仓库列表。", 404)


def _directory_id(root: Path) -> str:
    stat = root.stat()
    return f"{stat.st_dev}:{stat.st_ino}"


def _overlap(first: Path, second: Path) -> bool:
    # Canonical path spelling can still differ on case-insensitive volumes.
    if len(first.parts) > len(second.parts):
        first, second = second, first
    prefix = Path(*second.parts[: len(first.parts)])
    try:
        return first == prefix or first.samefile(prefix)
    except FileNotFoundError:
        # A stale mount can still be listed and removed.
        return False


def _mount_root(path: Path | str) -> tuple[Path, str]:
    invalid = RepoError(
        "INVALID_ARGUMENT", "挂载目录无效。", "请提供已存在且可访问的本地项目绝对路径。", 400
    )
    try:
        requested = Path(path)
        if not requested.is_absolute() or ".." in requested.parts:
            raise invalid
        root = requested.resolve(strict=True)
        if root == root.parent or not root.is_dir() or not os.access(root, os.R_OK | os.X_OK):
            raise invalid
        check_sensitive_path(requested)
        check_sensitive_path(root)
        return root, _directory_id(root)
    except (OSError, RuntimeError, TypeError, ValueError):
        raise invalid from None


class RepoRegistry:
    def __init__(self, db_path: Path | str | None = None):
        self.db_path = Path(
            db_path or os.environ.get("CODE_ASSISANT_DB_PATH") or DEFAULT_DB
        )
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.guard = PathGuard()
        with self._connect() as db:
            db.execute(
                """CREATE TABLE IF NOT EXISTS mounted_repos (
                    repo_id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    root_path TEXT NOT NULL UNIQUE,
                    directory_id TEXT NOT NULL UNIQUE,
                    role TEXT NOT NULL CHECK (role IN ('reference', 'workspace')),
                    language_hint TEXT
                )"""
            )

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    def mount(
        self,
        *,
        name: str,
        root_path: Path | str,
        role: RepoRole,
        language_hint: LanguageHint | None = None,
    ) -> RepoInfo:
        if (
            not isinstance(name, str)
            or not name.strip()
            or role not in get_args(RepoRole)
            or (language_hint is not None and language_hint not in get_args(LanguageHint))
        ):
            raise RepoError("INVALID_ARGUMENT", "仓库信息无效。", "请检查名称、角色和语言。", 400)

        root, directory_id = _mount_root(root_path)
        with self._connect() as db:
            # Serialize overlap checks and inserts across concurrent requests.
            db.execute("BEGIN IMMEDIATE")
            for row in db.execute("SELECT * FROM mounted_repos"):
                other = Path(row["root_path"])
                same = root == other or directory_id == row["directory_id"]
                if role != row["role"] and (same or _overlap(root, other)):
                    raise RepoError(
                        "REFERENCE_REPO_READONLY",
                        "参考仓和工作仓的目录不能重叠。",
                        "请为两个角色选择相互独立的目录。",
                    )
                if same:
                    raise RepoError("INVALID_ARGUMENT", "仓库已挂载。", "请先卸载原仓库。", 400)
            repo = RepoInfo(f"repo_{uuid4().hex}", name.strip(), root, role, language_hint)
            db.execute(
                """INSERT INTO mounted_repos
                   (repo_id, name, root_path, directory_id, role, language_hint)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (repo.repo_id, repo.name, str(root), directory_id, role, language_hint),
            )
            return repo

    def list_repos(self) -> list[RepoInfo]:
        with self._connect() as db:
            return [
                RepoInfo.from_row(row)
                for row in db.execute("SELECT * FROM mounted_repos ORDER BY rowid")
            ]

    def get(self, repo_id: str, *, for_write: bool = False) -> RepoInfo:
        with self._connect() as db:
            row = db.execute("SELECT * FROM mounted_repos WHERE repo_id = ?", (repo_id,)).fetchone()
        if row is None:
            raise _not_found()
        repo = RepoInfo.from_row(row)
        if for_write:
            self.guard.require_workspace(repo.role)
        # A moved/replaced mount must not silently grant access to another tree.
        try:
            root = repo.root_path.resolve(strict=True)
            if root == repo.root_path and _directory_id(root) == row["directory_id"]:
                return repo
        except (OSError, RuntimeError):
            pass
        raise RepoError("PATH_OUT_OF_BOUNDS", "挂载目录已失效。", "请检查目录并重新挂载。")

    def resolve_path(self, repo_id: str, path: Path | str, *, for_write: bool = False) -> Path:
        """Validate a read or a proposed write. This does not authorize writing."""
        repo = self.get(repo_id, for_write=for_write)
        return self.guard.resolve_path(repo.root_path, path)

    def unmount(self, repo_id: str) -> None:
        with self._connect() as db:
            if not db.execute("DELETE FROM mounted_repos WHERE repo_id = ?", (repo_id,)).rowcount:
                raise _not_found()
