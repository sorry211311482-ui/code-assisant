"""Repository path policy. This module also runs in the stdlib-only evaluator."""

from __future__ import annotations

import os
from pathlib import Path, PureWindowsPath
from stat import S_ISLNK, S_ISREG


class RepoError(Exception):
    """A public, path-free error that callers can translate to an API response."""

    def __init__(self, code: str, message: str, hint: str, status_code: int = 403):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.hint = hint
        self.status_code = status_code


def _out_of_bounds() -> RepoError:
    return RepoError(
        "PATH_OUT_OF_BOUNDS",
        "路径越出挂载范围或无法安全解析。",
        "请使用已挂载仓库内的相对路径，并检查软链接。",
    )


def check_sensitive_path(path: Path) -> None:
    for part in path.parts:
        name = part.casefold()
        if (
            name in {".git", ".ssh", ".env", ".envrc", ".netrc", ".npmrc", ".pypirc"}
            or name.startswith((".env.", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "id_xmss"))
            or name.endswith((".pem", ".key", ".p8", ".p12", ".pfx", ".ppk"))
            or "credentials" in name
            or "secret" in name
        ):
            raise RepoError(
                "SENSITIVE_FILE_BLOCKED",
                "禁止访问敏感文件或目录。",
                "请选择不含密钥或凭据的源码文件。",
            )


class PathGuard:
    def resolve_scope(self, repo_root: Path, scope_path: str) -> Path:
        """A subtree must be an actual directory, never a link to a wider scope."""
        resolved = self.resolve_path(repo_root, scope_path)
        if resolved != repo_root / scope_path:
            raise _out_of_bounds()
        if not resolved.is_dir():
            raise RepoError("INVALID_ARGUMENT", "作用域不是目录。", "请选择仓库内已有的源码目录。", 400)
        return resolved

    @staticmethod
    def require_workspace(role: str) -> None:
        """Check proposal eligibility only. WriteGuard owns confirmation and I/O."""
        if role != "workspace":
            raise RepoError(
                "REFERENCE_REPO_READONLY",
                "参考仓为严格只读，禁止写入。",
                "请选择与参考仓不重叠的 workspace 仓库。",
            )

    @staticmethod
    def _relative(path: Path | str) -> Path:
        if not isinstance(path, (Path, str)):
            raise _out_of_bounds()
        raw = str(path)
        relative = Path(raw)
        if (
            not raw
            or "\x00" in raw
            or "\\" in raw
            or relative.is_absolute()
            or PureWindowsPath(raw).anchor
            or ".." in relative.parts
        ):
            raise _out_of_bounds()
        check_sensitive_path(relative)
        return relative

    def read_regular(self, repo_root: Path, path: Path | str, *, limit: int = -1) -> bytes:
        """Read below a validated mount. Pin directories and reject links at open time."""
        relative = self._relative(path)
        if not repo_root.is_absolute() or repo_root == repo_root.parent or not relative.name:
            raise _out_of_bounds()
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        directory = os.open(repo_root, flags)
        try:
            for part in relative.parent.parts:
                child = os.open(part, flags, dir_fd=directory)
                os.close(directory)
                directory = child
            fd = os.open(relative.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        finally:
            os.close(directory)
        with os.fdopen(fd, "rb") as stream:
            if not S_ISREG(os.fstat(fd).st_mode):
                raise _out_of_bounds()
            return stream.read(limit)

    def resolve_path(self, repo_root: Path | str, path: Path | str) -> Path:
        """Return a canonical in-repo path, including prospective new files."""
        if not repo_root or not isinstance(repo_root, (Path, str)):
            raise _out_of_bounds()
        relative = self._relative(path)

        try:
            root = Path(repo_root).resolve(strict=True)
            if root == root.parent or not root.is_dir():
                raise _out_of_bounds()
            # Check directory links before descending, even if a later link
            # would lead back into the repository.
            current = root
            for index, part in enumerate(relative.parts):
                current /= part
                try:
                    mode = current.lstat().st_mode
                except FileNotFoundError:
                    current = current.joinpath(*relative.parts[index + 1 :])
                    break
                if S_ISLNK(mode):
                    current = current.resolve(strict=True)
                    self._check_target(root, current)
            resolved = current.resolve()
        except (OSError, RuntimeError, ValueError):
            # Broken links, link cycles and inaccessible paths fail closed.
            raise _out_of_bounds() from None

        self._check_target(root, resolved)
        return resolved

    @staticmethod
    def _check_target(root: Path, resolved: Path) -> None:
        if not resolved.is_relative_to(root):
            raise _out_of_bounds()
        check_sensitive_path(resolved.relative_to(root))
