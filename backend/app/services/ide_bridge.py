"""Validate IDE selections and build editor links without launching any process."""

from __future__ import annotations

import shlex
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal
from urllib.parse import quote
from uuid import uuid4

from ..security.path_guard import RepoError
from .repo_registry import RepoRegistry

JumpEditor = Literal["vscode", "pycharm"]
IdeEditor = Literal[JumpEditor, "other"]


@dataclass(frozen=True)
class IdeContextEvent:
    event_id: str
    editor: IdeEditor
    repo_id: str
    relative_path: str
    file_path: str
    line: int
    end_line: int | None
    selection: str | None
    received_at: datetime


@dataclass(frozen=True)
class IdeJump:
    editor: JumpEditor
    uri: str
    cli_command: str


class IdeBridgeService:
    def __init__(self, registry: RepoRegistry):
        self.registry = registry

    def _file(self, repo_id: str, path: str | Path) -> Path:
        # Recheck the mount identity and apply PathGuard, including symlink checks.
        target = self.registry.resolve_path(repo_id, path)
        if not target.is_file():
            raise RepoError("FILE_NOT_FOUND", "文件不存在。", "请选择仓库中已有的文件。", 404)
        return target

    def context_event(
        self,
        *,
        editor: IdeEditor,
        file_path: str,
        line: int,
        end_line: int | None = None,
        selection: str | None = None,
        repo_id: str | None = None,
    ) -> IdeContextEvent:
        if end_line is not None and end_line < line:
            raise RepoError("INVALID_ARGUMENT", "选区行号无效。", "end_line 不能小于 line。", 400)

        path = Path(file_path)
        mounts = self.registry.list_repos()
        if path.is_absolute():
            # Match the original spelling. Resolving first would hide '..', sensitive
            # aliases and links that leave one mount and enter another.
            repo = max(
                (mount for mount in mounts if path.is_relative_to(mount.root_path)),
                key=lambda mount: len(mount.root_path.parts),
                default=None,
            )
        else:
            # A relative path alone cannot identify the editor's active repository.
            repo = next((mount for mount in mounts if mount.repo_id == repo_id), None)
        if repo is None or (repo_id is not None and repo_id != repo.repo_id):
            raise RepoError(
                "PATH_OUT_OF_BOUNDS", "路径不属于指定的挂载仓库。", "请使用已挂载仓库内的文件路径。"
            )

        relative = path.relative_to(repo.root_path) if path.is_absolute() else path
        target = self._file(repo.repo_id, relative)
        return IdeContextEvent(
            event_id=f"ide_evt_{uuid4().hex}",
            editor=editor,
            repo_id=repo.repo_id,
            relative_path=target.relative_to(repo.root_path).as_posix(),
            file_path=str(target),
            line=line,
            end_line=end_line,
            selection=selection,
            received_at=datetime.now(UTC),
        )

    def latest_context(self, event: IdeContextEvent | None) -> IdeContextEvent | None:
        if event is None:
            return None
        # A file may have been removed, redirected or unmounted since the POST.
        try:
            target = self._file(event.repo_id, event.relative_path)
        except RepoError:
            return None
        return event if str(target) == event.file_path else None

    def build_jump(self, *, repo_id: str, path: str, line: int, editor: JumpEditor) -> IdeJump:
        target = str(self._file(repo_id, path))
        encoded = quote(target)
        if editor == "vscode":
            uri = f"vscode://file{encoded}:{line}"
            argv = ["code", "-g", f"{target}:{line}"]
        else:
            uri = f"pycharm://open?file={encoded}&line={line}"
            argv = ["charm", "--line", str(line), target]
        return IdeJump(editor=editor, uri=uri, cli_command=shlex.join(argv))
