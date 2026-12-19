"""Two-phase, single-use workspace writes. The offline grader needs only stdlib."""

from __future__ import annotations

import os
import secrets
import sqlite3
import stat
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from datetime import datetime
from difflib import unified_diff
from hashlib import sha256
from io import StringIO
from pathlib import Path
from threading import Lock
from time import time
from uuid import uuid4
from weakref import finalize

from .path_guard import PathGuard, RepoError

TOKEN_TTL = 15 * 60


def _invalid(message: str) -> RepoError:
    return RepoError("INVALID_ARGUMENT", message, "请检查目标路径、文件内容与确认参数。", 400)


def _conflict() -> RepoError:
    return RepoError("FILE_CONFLICT", "目标文件已变化。", "请重新读取文件并生成提案。", 409)


def _unsafe() -> RepoError:
    return RepoError("PATH_OUT_OF_BOUNDS", "无法安全访问目标文件。", "请检查挂载目录和软链接。")


def _invalid_token() -> RepoError:
    return RepoError("CONFIRM_TOKEN_INVALID", "确认令牌无效或已失效。", "请重新生成提案。")


def _diff(path: str, original: bytes | None, new_content: str) -> str:
    try:
        before = (original or b"").decode("utf-8")
        new_content.encode("utf-8")
    except UnicodeError:
        raise _invalid("仅支持 UTF-8 文本文件。") from None
    if "\x00" in before or "\x00" in new_content or before == new_content:
        raise _invalid("请提供有实际变更的文本补丁。")

    lines = unified_diff(
        list(StringIO(before)),
        list(StringIO(new_content)),
        fromfile=f"a/{path}" if original is not None else "/dev/null",
        tofile=f"b/{path}",
    )
    # difflib does not separate adjacent changes to unterminated final lines.
    return "".join(
        line if line.endswith("\n") else line + "\n\\ No newline at end of file\n" for line in lines
    )


def _directory_id(info: os.stat_result) -> str:
    return f"{info.st_dev}:{info.st_ino}"


@contextmanager
def _parent(root: Path, root_id: str, target: Path, *, create: bool = False) -> Iterator[int]:
    """Walk the canonical path without following links swapped in after PathGuard."""
    if target == root or not target.is_relative_to(root):
        raise _unsafe()
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    directory = os.open(root, flags)
    try:
        if _directory_id(os.fstat(directory)) != root_id:
            raise _unsafe()
        for part in target.parent.relative_to(root).parts:
            if create:
                with suppress(FileExistsError):
                    os.mkdir(part, dir_fd=directory)
            child = os.open(part, flags, dir_fd=directory)
            os.close(directory)
            directory = child
        yield directory
    finally:
        os.close(directory)


def _read(directory: int, name: str) -> tuple[bytes | None, int]:
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    except FileNotFoundError:
        return None, 0o600
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise _unsafe()
        return source.read(), info.st_mode & 0o777


def _check_base(directory: int, name: str, patch: sqlite3.Row) -> int:
    current, mode = _read(directory, name)
    digest = sha256(current or b"").hexdigest()
    if (current is not None) != patch["existed"] or digest != patch["base_sha256"]:
        raise _conflict()
    return mode


def _apply(root: Path, patch: sqlite3.Row) -> str:
    target = PathGuard().resolve_path(root, patch["target_path"])
    if str(target) != patch["resolved_path"]:
        raise _conflict()
    content = patch["new_content"].encode("utf-8")
    with _parent(root, patch["root_id"], target, create=not patch["existed"]) as directory:
        _check_base(directory, target.name, patch)
        temp = f".patch-{secrets.token_hex(16)}.tmp"
        fd = os.open(temp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=directory)
        try:
            with os.fdopen(fd, "wb") as output:
                output.write(content)
                output.flush()
                os.fsync(fd)
                # Recheck after staging, immediately before the atomic rename.
                if PathGuard().resolve_path(root, patch["target_path"]) != target:
                    raise _conflict()
                if not os.path.samestat(os.fstat(directory), target.parent.stat()):
                    raise _unsafe()
                mode = _check_base(directory, target.name, patch)
                staged = os.stat(temp, dir_fd=directory, follow_symlinks=False)
                if not os.path.samestat(staged, os.fstat(fd)) or staged.st_nlink != 1:
                    raise _unsafe()
                if patch["expires_at"] <= time():
                    raise _invalid_token()
                os.fchmod(fd, mode)
            os.replace(temp, target.name, src_dir_fd=directory, dst_dir_fd=directory)
        except BaseException:
            with suppress(FileNotFoundError):
                os.unlink(temp, dir_fd=directory)
            raise
    return sha256(content).hexdigest()


class WriteGuard:
    """Use a private in-memory store standalone, or the mount DB and lookup in the service."""

    def __init__(
        self,
        db: sqlite3.Connection | None = None,
        *,
        workspace_root: Callable[[str], Path] | None = None,
    ):
        self._workspace_root = workspace_root
        self._lock = Lock()
        if db is None:
            db = sqlite3.connect(":memory:", check_same_thread=False)
            finalize(self, db.close)
        self._db = db
        self._db.row_factory = sqlite3.Row
        self._db.execute(
            """CREATE TABLE IF NOT EXISTS pending_patches (
                proposal_id TEXT PRIMARY KEY, token_hash BLOB NOT NULL, expires_at REAL NOT NULL,
                repo_id TEXT NOT NULL, root_path TEXT NOT NULL, root_id TEXT NOT NULL,
                target_path TEXT NOT NULL,
                resolved_path TEXT NOT NULL, existed INTEGER NOT NULL,
                base_sha256 TEXT NOT NULL, new_content TEXT NOT NULL
            )"""
        )

    def propose_patch(
        self,
        *,
        repo_id: str,
        repo_root: Path | str,
        repo_role: str,
        target_path: str,
        new_content: str,
        rationale: str,
        risk_summary: str | None = None,
    ) -> dict[str, str]:
        PathGuard.require_workspace(repo_role)
        target = PathGuard().resolve_path(repo_root, target_path)
        if (
            not repo_id.strip()
            or not target_path.strip()
            or not target_path.isprintable()
            or target_path.endswith("/")
        ):
            raise _invalid("请提供有效仓库和文件路径。")
        try:
            root = Path(repo_root).resolve(strict=True)
            root_id = _directory_id(root.stat())
        except (OSError, RuntimeError):
            raise _unsafe() from None
        try:
            with _parent(root, root_id, target) as directory:
                original, _ = _read(directory, target.name)
        except FileNotFoundError:
            original = None  # A new file may need a new parent, only created on approval.
        except OSError:
            raise _unsafe() from None
        diff = _diff(target_path, original, new_content)
        base_sha256 = sha256(original or b"").hexdigest()
        proposal_id = f"proposal_{uuid4().hex}"
        token = secrets.token_urlsafe(32)
        now = time()
        expires_at = now + TOKEN_TTL
        with self._lock, self._db:
            self._db.execute("DELETE FROM pending_patches WHERE expires_at <= ?", (now,))
            self._db.execute(
                """INSERT INTO pending_patches
                   (proposal_id, token_hash, expires_at, repo_id, root_path, root_id, target_path,
                    resolved_path, existed, base_sha256, new_content)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    proposal_id,
                    sha256(token.encode()).digest(),
                    expires_at,
                    repo_id,
                    str(root),
                    root_id,
                    target_path,
                    str(target),
                    original is not None,
                    base_sha256,
                    new_content,
                ),
            )
        return {
            "proposal_id": proposal_id,
            "repo_id": repo_id,
            "target_path": target_path,
            "confirm_token": token,
            "expires_at": datetime.fromtimestamp(expires_at).astimezone().isoformat(),
            "unified_diff": diff,
            "risk_summary": risk_summary if risk_summary is not None else rationale,
            "base_sha256": base_sha256,
        }

    def _consume(self, proposal_id: str, token: str) -> sqlite3.Row:
        # Commit redemption separately. A conflict, crash or failed replace must
        # never resurrect a valid approval, even if the original bytes return.
        with self._db:
            self._db.execute("BEGIN IMMEDIATE")
            patch = self._db.execute(
                "SELECT * FROM pending_patches WHERE proposal_id = ?", (proposal_id,)
            ).fetchone()
            if (
                patch is None
                or patch["expires_at"] <= time()
                or not secrets.compare_digest(patch["token_hash"], sha256(token.encode()).digest())
            ):
                raise _invalid_token()
            self._db.execute("DELETE FROM pending_patches WHERE proposal_id = ?", (proposal_id,))
            return patch

    def confirm_patch(
        self,
        *,
        proposal_id: str,
        confirm_token: str | None = None,
        confirmed_by_user: bool = False,
        trace_id: str | None = None,
    ) -> dict[str, str | bool]:
        if confirm_token is None or (isinstance(confirm_token, str) and not confirm_token.strip()):
            raise RepoError("CONFIRM_TOKEN_REQUIRED", "缺少确认令牌。", "请在补丁预览中确认。")
        if not isinstance(confirm_token, str) or not confirm_token.isascii():
            raise _invalid_token()
        if confirmed_by_user is not True:
            raise _invalid("必须由用户显式确认补丁。")
        with self._lock:
            patch = self._consume(proposal_id, confirm_token)
            with self._db:
                # Keep unmounts and other writers out during revalidation and replace.
                self._db.execute("BEGIN IMMEDIATE")
                root = Path(patch["root_path"])
                if self._workspace_root and self._workspace_root(patch["repo_id"]) != root:
                    raise _unsafe()
                try:
                    new_sha256 = _apply(root, patch)
                except (FileNotFoundError, IsADirectoryError, NotADirectoryError):
                    raise _conflict() from None
                except OSError:
                    raise RepoError(
                        "INTERNAL_ERROR", "补丁未能落盘。", "请检查目录权限和磁盘空间。", 500
                    ) from None
        return {
            "applied": True,
            "repo_id": patch["repo_id"],
            "target_path": patch["target_path"],
            "new_sha256": new_sha256,
            "trace_id": trace_id or f"tr_{uuid4().hex}",
        }
