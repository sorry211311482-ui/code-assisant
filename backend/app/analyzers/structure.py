"""Build bounded, deterministic architecture maps from a guarded repository scan."""

import hashlib
import os
import re
from collections import defaultdict, deque
from dataclasses import dataclass
from pathlib import Path

from ..schemas.memory import Mastery
from ..security.path_guard import PathGuard, RepoError, check_sensitive_path
from ..services.file_browser import NOISE_DIRS
from ..services.repo_registry import RepoRegistry
from .dependencies import JS_EXTENSIONS, TS_EXTENSIONS, Edges, Key, dependencies
from .python_ast import parse_python
from .symbols import Module, Symbol
from .ts_analyzer import parse_typescript

_CONFIG = re.compile(
    r"(?:pyproject\.toml|setup\.(?:cfg|py)|tox\.ini|pytest\.ini|ruff\.toml|mypy\.ini|"
    r"\.editorconfig|\.flake8|\.?(?:prettier|eslint|babel)rc(?:\..*)?|"
    r"(?:ts|js)config(?:\..*)?\.json|package\.json|makefile|"
    r"(?:build|config|.*\.config)(?:\.[\w-]+)*\.(?:py|[cm]?[jt]s|sh|json))"
)
_TEST = re.compile(r"(?:test_.*|.*_test|tests?|conftest|.*\.(?:spec|test))\.(?:py|[cm]?[jt]sx?)")
AUXILIARY_DIRS = {"test", "tests", "__tests__", "fixtures", "__fixtures__", "examples", "bench", "benchmarks"}
LAYERED_NOISE = NOISE_DIRS | {"coverage", "vendor", ".next", ".cache", "target"}
LAYERED_EXTENSIONS = (".py", *TS_EXTENSIONS, *JS_EXTENSIONS, ".rs")
_RUST_DECLARATION = re.compile(
    r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait)\s+(\w+)"
)


def rust_declarations(path: Path, text: str) -> Module:
    """Plain-text jump targets for crates. Never infer calls from text matches."""
    module = Module()
    for line, source in enumerate(text.splitlines(), 1):
        if match := _RUST_DECLARATION.match(source):
            name = match[1]
            module.symbols[name] = Symbol(name, line, "文本声明")
    if text.strip() and not module.symbols:
        module.symbols[path.stem] = Symbol(path.stem, 1, "源码文件")
    return module


@dataclass
class ArchitectureNode:
    id: str
    label: str
    role_summary: str
    file_path: str
    start_line: int
    is_core: bool
    mastery: Mastery = "unread"


@dataclass
class ArchitectureEdge:
    from_id: str
    to_id: str
    relation: str


@dataclass
class ArchitectureMap:
    repo_id: str
    nodes: list[ArchitectureNode]
    edges: list[ArchitectureEdge]
    hidden_glue_count: int


def _is_glue(path: Path) -> bool:
    name = path.name.lower()
    return bool(
        name.endswith((".pyi", ".d.ts", ".d.mts", ".d.cts"))
        or _CONFIG.fullmatch(name)
        or _TEST.fullmatch(name)
        or (
            path.suffix in (".py", *TS_EXTENSIONS)
            and {"tests", "test", "__tests__"}.intersection(path.parts[:-1])
        )
    )


def _scan(root: Path, guard: PathGuard, hide_glue: bool, scope: Path | None = None) -> dict[str, Module]:
    files = {}
    supported = False
    extensions = LAYERED_EXTENSIONS if scope else (".py", *TS_EXTENSIONS)
    noise = LAYERED_NOISE if scope else NOISE_DIRS
    parsers = {".py": parse_python, ".rs": rust_declarations}
    for folder, dirs, names in os.walk(scope or root):
        parent = Path(folder).relative_to(root)
        for name in dirs.copy():
            try:
                check_sensitive_path(parent / name)
            except RepoError:
                dirs.remove(name)
                continue
            if name in noise or (Path(folder) / name).is_symlink():
                dirs.remove(name)
        for name in names:
            rel = parent / name
            source = rel.suffix in extensions
            glue = _is_glue(rel) or bool(
                scope and source and AUXILIARY_DIRS.intersection(Path(folder).relative_to(scope).parts)
            )
            if not source and not glue:
                continue
            try:
                if (root / rel).is_symlink():
                    continue
                path = guard.resolve_path(root, rel)
                if not path.is_file():
                    continue
                supported |= source
                if glue:
                    module = Module(glue=True)
                else:
                    parser = parsers.get(rel.suffix, parse_typescript)
                    if scope:
                        text = guard.read_regular(root, rel).decode("utf-8-sig")
                    else:
                        text = path.read_text(encoding="utf-8-sig")
                    module = parser(rel, text)
                # Empty files have no valid jump target even with filtering off.
                if module.glue and not hide_glue and path.stat().st_size:
                    module.symbols[name] = Symbol(name, 1, "辅助文件")
                files[rel.as_posix()] = module
            except (RepoError, OSError, SyntaxError, UnicodeError, RecursionError):
                # A broken or inaccessible source must not hide the rest of the graph.
                continue
    if not supported:
        raise RepoError(
            "INVALID_ARGUMENT", "未找到支持的源码。", "请选择含 Python 或 TypeScript 源码的仓库。", 400
        )
    return files


def _select(files: dict[str, Module], links: Edges, hint: str | None, limit: int) -> list[Key]:
    downstream = defaultdict(set)
    upstream = defaultdict(set)
    for start, end in links:
        downstream[start].add(end)
        upstream[end].add(start)

    def rank(key: Key):
        path, name = key
        module = files[path]
        stem = Path(path).stem
        entry = stem in ("main", "__main__", "index") or name in ("main", "run")
        degree = len(downstream[key]) + len(upstream[key])
        return (
            module.glue,
            hint not in (path, name, stem),
            not entry,
            not degree,
            name.startswith("_"),
            -degree,
            path,
            module.symbols[name].line,
            name,
        )

    # Traverse dependencies first, then callers. Start another component only
    # when the current chain is exhausted, preserving order across scans.
    selected = []
    seen = set()
    candidates = [(path, name) for path, mod in files.items() for name in mod.symbols]
    for seed in sorted(candidates, key=rank):
        queue = deque([seed])
        while queue:
            key = queue.popleft()
            if key in seen:
                continue
            seen.add(key)
            selected.append(key)
            if len(selected) >= limit:
                return selected
            queue.extend(sorted(downstream[key] - seen, key=rank))
            queue.extend(sorted(upstream[key] - seen, key=rank))
    return selected


def extract_architecture_map(
    registry: RepoRegistry,
    repo_id: str,
    *,
    entry_hint: str | None = None,
    hide_glue: bool = True,
    max_nodes: int = 16,
    scope_path: str | None = None,
) -> ArchitectureMap:
    root = registry.get(repo_id).root_path
    scope = registry.guard.resolve_scope(root, scope_path) if scope_path is not None else None
    if entry_hint:
        registry.guard.resolve_path(root, entry_hint)
        entry_hint = Path(entry_hint).as_posix()
    files = _scan(root, registry.guard, hide_glue, scope)
    if scope and not entry_hint:
        # A barrel index may only re-export the public class in src/<package>.ts.
        matches = [p for p, m in files.items() if m.symbols and Path(p).stem == scope.name]
        entry_hint = min(matches, key=lambda p: (p.count("/"), p), default=None)
    links = dependencies(files, scope.relative_to(root).as_posix() if scope else None)
    selected = _select(files, links, entry_hint, max_nodes)
    nodes = {}
    for path, name in selected:
        module = files[path]
        symbol = module.symbols[name]
        # Node IDs survive line edits and are safe as single REST path segments.
        node_id = hashlib.sha256(f"{path}\0{name}".encode()).hexdigest()[:24]
        language = "Python" if path.endswith(".py") else "TypeScript"
        if scope and path.endswith(JS_EXTENSIONS):
            language = "JavaScript"
        if scope and path.endswith(".rs"):
            language = "Rust"
        summary = symbol.kind if module.glue else f"{Path(path).name} 中的 {language} {symbol.kind}"
        for relation, verb in (("calls", "调用"), ("decorates", "装饰"), ("imports", "依赖")):
            targets = [key[1] for key in selected if links.get(((path, name), key)) == relation]
            if targets:
                summary += "，" + verb + "、".join(dict.fromkeys(targets[:3]))
                break
        nodes[path, name] = ArchitectureNode(node_id, name, summary, path, symbol.line, not module.glue)
    edges = [
        ArchitectureEdge(nodes[a].id, nodes[b].id, links[a, b])
        for a in selected
        for b in selected
        if (a, b) in links
    ]
    hidden = sum(module.glue for module in files.values()) if hide_glue else 0
    return ArchitectureMap(repo_id, list(nodes.values()), edges, hidden)
