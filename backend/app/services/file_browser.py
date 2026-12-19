"""Read-only file browsing, slicing and search for mounted repositories."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

from ..security.path_guard import RepoError, check_sensitive_path
from .repo_registry import RepoRegistry

NOISE_DIRS = {".git", "node_modules", "__pycache__", ".venv", ".pytest_cache", "dist", "build"}
MAX_SLICE_LINES = 200

LANG_BY_SUFFIX = {
    ".py": "python",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".js": "javascript",
    ".jsx": "javascript",
    ".json": "json",
    ".md": "markdown",
    ".yml": "yaml",
    ".yaml": "yaml",
    ".toml": "toml",
    ".sh": "shell",
    ".css": "css",
    ".html": "html",
}


def _lang_for(path: Path) -> str:
    return LANG_BY_SUFFIX.get(path.suffix.lower(), "text")


def _file_not_found() -> RepoError:
    return RepoError("FILE_NOT_FOUND", "文件不存在。", "请检查路径是否正确。", 404)


def _invalid_argument(message: str, hint: str) -> RepoError:
    return RepoError("INVALID_ARGUMENT", message, hint, 400)


class FileBrowserService:
    def __init__(self, registry: RepoRegistry):
        self.registry = registry

    def _repo_root(self, repo_id: str) -> Path:
        return self.registry.get(repo_id).root_path.resolve()

    def build_tree(self, repo_id: str, *, hide_glue: bool = True, max_depth: int = 5) -> dict[str, Any]:
        root = self._repo_root(repo_id)
        max_depth = max(1, min(int(max_depth), 20))
        hidden_glue = [0]
        nodes = self._walk_dir(
            root,
            root,
            depth=1,
            max_depth=max_depth,
            hide_glue=hide_glue,
            hidden_glue=hidden_glue,
        )
        return {"repo_id": repo_id, "hidden_glue_count": hidden_glue[0], "nodes": nodes}

    def _walk_dir(
        self,
        root: Path,
        current: Path,
        *,
        depth: int,
        max_depth: int,
        hide_glue: bool,
        hidden_glue: list[int],
    ) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        try:
            entries = sorted(current.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except OSError:
            return items
        for entry in entries:
            rel = entry.relative_to(root)
            # skip noise/sensitive
            if hide_glue and entry.is_dir() and entry.name in NOISE_DIRS:
                hidden_glue[0] += 1
                continue
            try:
                check_sensitive_path(rel)
            except RepoError:
                continue
            # do not follow symlink dirs that escape
            if entry.is_symlink():
                try:
                    resolved = entry.resolve(strict=True)
                    if not resolved.is_relative_to(root):
                        continue
                except OSError:
                    continue
            if entry.is_dir():
                children: list[dict[str, Any]] = []
                if depth < max_depth:
                    children = self._walk_dir(
                        root,
                        entry,
                        depth=depth + 1,
                        max_depth=max_depth,
                        hide_glue=hide_glue,
                        hidden_glue=hidden_glue,
                    )
                items.append(
                    {
                        "name": entry.name,
                        "path": rel.as_posix(),
                        "kind": "dir",
                        "type": "directory",
                        "children": children,
                    }
                )
            elif entry.is_file():
                is_glue_file = entry.name == "__init__.py" and entry.stat().st_size == 0
                if hide_glue and is_glue_file:
                    hidden_glue[0] += 1
                    continue
                items.append(
                    {
                        "name": entry.name,
                        "path": rel.as_posix(),
                        "kind": "file",
                        "type": "file",
                        "language": _lang_for(entry),
                        "is_glue": is_glue_file,
                    }
                )
        return items

    def read_file_slice(
        self,
        repo_id: str,
        path: str,
        *,
        start_line: int = 1,
        end_line: int = 200,
    ) -> dict[str, Any]:
        if not isinstance(path, str) or not path:
            raise _invalid_argument("path 参数无效。", "请提供仓库内相对路径。")
        if start_line < 1 or end_line < 1:
            raise _invalid_argument("行号参数无效。", "start_line 和 end_line 必须 >= 1。")
        if end_line < start_line:
            raise _invalid_argument("行号范围无效。", "end_line 必须大于等于 start_line。")

        resolved = self.registry.resolve_path(repo_id, path)
        if not resolved.exists() or not resolved.is_file():
            raise _file_not_found()

        text = resolved.read_text(encoding="utf-8", errors="replace")
        lines = text.splitlines()
        total_lines = len(lines)
        if start_line > max(total_lines, 1):
            raise _invalid_argument(
                "start_line 超出文件范围。",
                f"文件共有 {total_lines} 行，请使用 1 到 {max(total_lines, 1)} 之间的起始行。",
            )

        requested_end = min(end_line, total_lines)
        max_end = min(requested_end, start_line + MAX_SLICE_LINES - 1)
        truncated = max_end < end_line or (end_line - start_line + 1) > MAX_SLICE_LINES
        selected = lines[start_line - 1 : max_end]
        content = "\n".join(selected)
        sha256 = hashlib.sha256(text.encode("utf-8")).hexdigest()
        repo_root = self._repo_root(repo_id)
        rel_path = resolved.relative_to(repo_root).as_posix()

        result: dict[str, Any] = {
            "repo_id": repo_id,
            "path": rel_path,
            "language": _lang_for(resolved),
            "total_lines": total_lines,
            "start_line": start_line,
            "end_line": max_end,
            "sha256": sha256,
            "content": content,
        }
        if truncated:
            result["truncated"] = True
            result["truncation_hint"] = f"单次最多返回 {MAX_SLICE_LINES} 行；请使用 start_line={max_end + 1} 继续读取。"
        else:
            result["truncated"] = False
        return result

    def search(self, repo_id: str, query: str, *, limit: int = 30) -> dict[str, Any]:
        if not isinstance(query, str) or not query.strip():
            raise _invalid_argument("q 参数不能为空。", "请提供要检索的关键词。")
        q = query
        limit = max(1, min(int(limit), 200))
        root = self._repo_root(repo_id)
        matches: list[dict[str, Any]] = []
        for file_path in self._iter_search_files(root):
            if len(matches) >= limit:
                break
            rel = file_path.relative_to(root).as_posix()
            try:
                text = file_path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            for idx, line in enumerate(text.splitlines(), start=1):
                if q.lower() in line.lower():
                    snippet = line.strip()
                    if len(snippet) > 240:
                        snippet = snippet[:240] + "..."
                    matches.append({"path": rel, "line": idx, "snippet": snippet})
                    if len(matches) >= limit:
                        break
        return {"repo_id": repo_id, "query": q, "matches": matches}

    def _iter_search_files(self, root: Path) -> list[Path]:
        found: list[Path] = []
        stack = [root]
        while stack:
            current = stack.pop()
            try:
                entries = sorted(current.iterdir(), key=lambda p: p.name.lower())
            except OSError:
                continue
            for entry in entries:
                rel = entry.relative_to(root)
                if entry.is_dir():
                    if entry.name in NOISE_DIRS:
                        continue
                    try:
                        check_sensitive_path(rel)
                    except RepoError:
                        continue
                    if entry.is_symlink():
                        try:
                            resolved = entry.resolve(strict=True)
                            if not resolved.is_relative_to(root):
                                continue
                        except OSError:
                            continue
                    stack.append(entry)
                elif entry.is_file():
                    try:
                        check_sensitive_path(rel)
                    except RepoError:
                        continue
                    if entry.is_symlink():
                        try:
                            resolved = entry.resolve(strict=True)
                            if not resolved.is_relative_to(root):
                                continue
                        except OSError:
                            continue
                    found.append(entry)
        return sorted(found, key=lambda p: p.relative_to(root).as_posix().lower())
