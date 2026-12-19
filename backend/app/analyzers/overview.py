"""Aggregate source imports by directory, independently of F05's symbol budget."""

import ast
import hashlib
import json
import os
import posixpath
import re
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

from ..agent.context_manager import redact
from ..schemas.layered_map import ArchitectureOverview, OverviewEdge, OverviewModule
from ..security.path_guard import PathGuard, RepoError, check_sensitive_path
from ..services.repo_registry import RepoRegistry
from .dependencies import JS_EXTENSIONS, TS_EXTENSIONS
from .structure import AUXILIARY_DIRS, LAYERED_NOISE, _is_glue, rust_declarations

_GROUPS = {
    "packages": "package",
    "apps": "app",
    "services": "service",
    "libs": "lib",
    "crates": "crate",
}
_LANG = {
    ".py": "python",
    ".rs": "rust",
    **dict.fromkeys(TS_EXTENSIONS, "typescript"),
    **dict.fromkeys(JS_EXTENSIONS, "javascript"),
}
_ENTRIES = ("index", "__main__", "main", "app", "cli", "lib", "__init__")


@dataclass
class _Source:
    path: Path
    symbols: int
    imports: set[str]


def _optional_text(root: Path, relative: Path, guard: PathGuard) -> str:
    """Metadata is optional. Do not follow even in-tree links or read special files."""
    try:
        return guard.read_regular(root, relative, limit=64 * 1024).decode("utf-8-sig", errors="ignore")
    except (RepoError, OSError):
        return ""


def module_metadata(root: Path, scope: Path, guard: PathGuard) -> dict[str, str]:
    """Whitelist package fields. Scripts and other manifest data never enter the prompt."""
    readme = _optional_text(root, scope / "README.md", guard)
    raw = _optional_text(root, scope / "package.json", guard)
    try:
        package = json.loads(raw) if raw else {}
    except (ValueError, RecursionError):
        package = {}
    result = {"readme": readme}
    for key in ("name", "description"):
        if isinstance(package, dict) and isinstance(package.get(key), str):
            result[key] = package[key].encode(errors="replace").decode().strip()
    return result


def _summary(scope: str, readme: str, metadata: dict[str, str], entry: Path) -> str:
    # Match an exact package link in a Markdown table or list.
    link = re.compile(r"\]\((?:\./)?" + re.escape(scope) + r"/?\)")
    for line in readme.splitlines():
        if match := link.search(line):
            text = line[match.end() :].strip(" \t*|—–:-").split("|")[0].strip()
            if text:
                return redact(text)[:300]
    if description := metadata.get("description"):
        return redact(description)[:300]
    for line in metadata["readme"].splitlines():
        line = line.strip()
        if line and not line.startswith(("#", "!", "<", "[!", "|", "\x60", "---", ">")):
            return redact(line)[:300]
    return f"从 {entry} 开始阅读。"


def _python(path: Path, text: str) -> _Source | None:
    tree = ast.parse(text)
    imports = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imports.update(alias.name.replace(".", "/") for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            prefix = (node.module or "").replace(".", "/")
            if node.level:
                prefix = posixpath.join(path.parent.as_posix(), "../" * (node.level - 1), prefix)
            for alias in node.names:
                imports.add(posixpath.normpath(posixpath.join(prefix, alias.name)))
                if prefix:
                    imports.add(posixpath.normpath(prefix))
    count = sum(isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) for n in tree.body)
    if path.name == "__init__.py" and not count and not imports:
        return None
    return _Source(path, count, imports)


# Skip opaque literals and comments in the same pass. Unlike L2, the overview
# does not need expression tokens, call sites or individual imported bindings.
_JS_FACTS = re.compile(
    r"""//[^\n]*|/\*[\s\S]*?(?:\*/|\Z)"""
    r"""|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|\x60(?:[^\x60\\]|\\.)*\x60"""
    r"""|\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"](?P<spec>[^'"\n]+)['"]"""
    r"""|^(?:export\s+)?(?:default\s+)?(?:async\s+|abstract\s+)?"""
    r"""(?P<decl>class|function|enum|interface|type|const|let|var)\b""",
    re.MULTILINE,
)


def _javascript(path: Path, text: str) -> _Source:
    imports = set()
    count = 0
    for match in _JS_FACTS.finditer(text):
        if match.lastgroup == "spec":
            imports.add(match["spec"])
        elif match.lastgroup == "decl":
            count += 1
    return _Source(path, count, imports)


def _scan(root: Path, guard: PathGuard, hide_glue: bool) -> tuple[list[_Source], int]:
    sources = []
    hidden = 0
    for directory, dirs, names in os.walk(root):
        parent = Path(directory).relative_to(root)
        for name in dirs.copy():
            try:
                check_sensitive_path(parent / name)
                if name in LAYERED_NOISE:
                    hidden += 1
                    dirs.remove(name)
                elif (root / parent / name).is_symlink():
                    dirs.remove(name)
            except RepoError:
                dirs.remove(name)
        auxiliary = bool(AUXILIARY_DIRS.intersection(parent.parts))
        for name in names:
            rel = parent / name
            if hide_glue and (_is_glue(rel) or (auxiliary and rel.suffix in _LANG)):
                hidden += 1
                continue
            if rel.suffix not in _LANG:
                continue
            try:
                text = guard.read_regular(root, rel).decode("utf-8-sig")
                source = None
                if text.strip():
                    if rel.suffix == ".rs":
                        source = _Source(rel, len(rust_declarations(rel, text).symbols), set())
                    else:
                        parse = _python if rel.suffix == ".py" else _javascript
                        source = parse(rel, text)
                if source:
                    sources.append(source)
                else:
                    hidden += 1
            except (OSError, RepoError, UnicodeError, SyntaxError, RecursionError):
                continue
    return sources, hidden if hide_glue else 0


def _entry_rank(source: _Source):
    path = source.path
    return (
        path.stem not in _ENTRIES,
        len(path.parts),
        _ENTRIES.index(path.stem) if path.stem in _ENTRIES else len(_ENTRIES),
        path.parent.name != "src",
        path.as_posix(),
    )


def _links(groups: dict[str, list[_Source]], metadata: dict, root: Path) -> Counter:
    # All resolution happens in this index. No import can trigger a filesystem read.
    index = {}
    packages = {}
    for scope, files in groups.items():
        if name := metadata[scope].get("name"):
            packages[name] = scope if name not in packages else None
        for source in files:
            path = source.path
            index[path.as_posix()] = scope
            index[path.with_suffix("").as_posix()] = scope
            for parent in path.parents:
                if parent.as_posix() == ".":
                    break
                index[parent.as_posix()] = scope
                if parent.as_posix() == scope:
                    break

    def resolve(path: Path, spec: str) -> str | None:
        if path.suffix == ".py":
            return (
                index.get(spec)
                or index.get("src/" + spec)
                or index.get(spec.removeprefix(root.name + "/"))
            )
        if spec.startswith(("./", "../")):
            target = posixpath.normpath(posixpath.join(path.parent.as_posix(), spec))
            if target.endswith(JS_EXTENSIONS):
                target = posixpath.splitext(target)[0]
            return index.get(target)
        parts = spec.split("/")
        return packages.get("/".join(parts[:2]) if spec.startswith("@") else parts[0])

    edges = Counter()
    for scope, files in groups.items():
        for source in files:
            targets = {resolve(source.path, spec) for spec in source.imports}
            for target in targets - {None, scope}:
                edges[scope, target] += 1
    return edges


def extract_architecture_overview(
    registry: RepoRegistry, repo_id: str, *, hide_glue: bool = True, max_modules: int = 20
) -> ArchitectureOverview:
    root = registry.get(repo_id).root_path
    sources, hidden = _scan(root, registry.guard, hide_glue)
    groups = defaultdict(list)
    for source in sources:
        parts = source.path.parts
        if len(parts) >= 3 and parts[0] in _GROUPS:
            groups["/".join(parts[:2])].append(source)
    mono = bool(groups)
    if not mono:
        for source in sources:
            if len(source.path.parts) > 1:
                groups[source.path.parts[0]].append(source)
        if not groups and sources:
            groups["."] = sources

    metadata = {key: module_metadata(root, Path(key), registry.guard) for key in groups}
    readme = _optional_text(root, Path("README.md"), registry.guard)
    links = _links(groups, metadata, root)
    degree = Counter(scope for pair in links for scope in pair)
    ordered = sorted(groups, key=lambda k: (-degree[k], -len(groups[k]), k))[:max_modules]
    ids = {key: "mod_" + hashlib.sha256(key.encode()).hexdigest()[:24] for key in ordered}
    modules = []
    for key in ordered:
        files = groups[key]
        entry = min(files, key=_entry_rank).path
        languages = Counter(_LANG[s.path.suffix] for s in files)
        modules.append(
            OverviewModule(
                id=ids[key],
                label=key if key != "." else root.name,
                scope_path=key,
                category=_GROUPS[key.split("/")[0]] if mono else "directory",
                language=min(languages, key=lambda lang: (-languages[lang], lang)),
                file_count=len(files),
                symbol_count=sum(s.symbols for s in files),
                entry_file=entry.as_posix(),
                summary_hint=_summary(key, readme, metadata[key], entry),
            )
        )
    edges = [
        OverviewEdge(from_id=ids[a], to_id=ids[b], weight=weight)
        for (a, b), weight in sorted(links.items())
        if a in ids and b in ids
    ]
    return ArchitectureOverview(
        repo_id=repo_id,
        layout_kind="monorepo" if mono else "single",
        modules=modules,
        edges=edges,
        hidden_glue_count=hidden,
    )
