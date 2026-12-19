"""Resolve static bindings strictly against an in-memory index, never via sys.path or Node."""

import posixpath

from .symbols import Module

Key = tuple[str, str]  # repository-relative file, symbol
Edges = dict[tuple[Key, Key], str]
TS_EXTENSIONS = (".ts", ".tsx", ".mts", ".cts")
JS_EXTENSIONS = (".js", ".jsx", ".mjs", ".cjs")


def _source(files: dict[str, Module], path: str, spec: str, member: str, scope: str | None) -> Key | None:
    parent = posixpath.dirname(path)
    if path.endswith(".py"):
        level = len(spec) - len(spec.lstrip("."))
        tail = spec[level:].replace(".", "/")
        if level:
            parts = parent.split("/") if parent else []
            if level > len(parts) + 1:
                return None
            roots = ["/".join(parts[: len(parts) + 1 - level])]
        else:
            roots = ["", "src"]
            if scope:
                roots.extend([scope, posixpath.join(scope, "src")])
        for root in roots:
            base = posixpath.join(root, tail).rstrip("/")
            # 'from . import worker' may bind a submodule rather than a symbol.
            for stem, name in [(posixpath.join(base, member), ""), (base, member)]:
                for candidate in (stem + ".py", posixpath.join(stem, "__init__.py")):
                    if candidate in files:
                        return candidate, name
    elif spec.startswith(("./", "../")):
        base = posixpath.normpath(posixpath.join(parent, spec))
        if base.endswith(JS_EXTENSIONS):
            if scope and base in files:
                return base, member
            base = posixpath.splitext(base)[0]
        extensions = TS_EXTENSIONS + JS_EXTENSIONS if scope else TS_EXTENSIONS
        for stem in (base, posixpath.join(base, "index")):
            for ext in ("", *extensions):
                if stem + ext in files and (stem + ext).endswith(extensions):
                    return stem + ext, member
    return None


def _resolve(files: dict[str, Module], path: str, reference: str, scope: str | None) -> Key | None:
    """Follow named re-exports and namespace bindings, including cyclic barrels."""
    pending = [(path, reference)]
    seen: set[Key] = set()
    found: set[Key] = set()
    while pending:
        path, reference = pending.pop()
        if (path, reference) in seen:
            continue
        seen.add((path, reference))
        module = files[path]
        reference = module.exports.get(reference, reference)
        if not reference and len(module.symbols) == 1:
            reference = next(iter(module.symbols))
        if reference in module.symbols:
            found.add((path, reference))
            continue
        alias, attr = reference, ""
        if alias not in module.imports and "." in reference:
            alias, _, attr = reference.partition(".")
            if alias not in module.imports:  # import package.module
                alias, _, attr = reference.rpartition(".")
        if alias in module.imports:
            source = _source(files, path, *module.imports[alias], scope)
            if source:
                pending.append((source[0], source[1] or attr))
        elif reference != "default":
            for spec in module.star_exports:
                if source := _source(files, path, spec, reference, scope):
                    pending.append(source)
    # Do not guess when two wildcard exports offer the same name.
    return found.pop() if len(found) == 1 else None


def dependencies(files: dict[str, Module], scope: str | None = None) -> Edges:
    edges: Edges = {}
    for path, module in files.items():
        if not module.symbols:
            continue
        for owner, handler in module.decorators:
            if owner in module.symbols and owner != handler:
                edges[(path, owner), (path, handler)] = "decorates"
        unused = set(module.imports)
        for symbol in module.symbols.values():
            origin = (path, symbol.name)
            for call in symbol.calls:
                unused.discard(call.rpartition(".")[0] or call)
                target = _resolve(files, path, call, scope)
                if target and target != origin:
                    edges[origin, target] = "calls"
            for ref in symbol.references & module.imports.keys():
                unused.discard(ref)
                # A namespace call above already identifies the exact member.
                if any(call.startswith(ref + ".") for call in symbol.calls):
                    continue
                target = _resolve(files, path, ref, scope)
                if target and target != origin:
                    edges.setdefault((origin, target), "imports")
        # Keep import dependencies even for entry scripts with no direct calls.
        entry = (path, next(iter(module.symbols)))
        for ref in unused:
            target = _resolve(files, path, ref, scope)
            if target and entry != target:
                edges.setdefault((entry, target), "imports")
    return edges
