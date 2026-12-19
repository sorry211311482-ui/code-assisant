"""A lexical pass for static ES imports/exports and top-level TS/TSX declarations."""

import re
from collections.abc import Iterator
from pathlib import Path

from .symbols import Module, Symbol

_TOKEN = re.compile(
    r"""(?P<skip>\s+|//[^\n]*|/\*.*?(?:\*/|\Z))"""
    r"""|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`"""
    r"""|[\w$]+|=>|\S""",
    re.DOTALL,
)
_DECLARATIONS = {
    "import",
    "export",
    "function",
    "class",
    "const",
    "let",
    "var",
    "type",
    "interface",
    "enum",
}
_MODIFIERS = {"export", "default", "async", "abstract", "declare"}


def _statements(text: str) -> Iterator[tuple[int, list[str]]]:
    """Keep literal contents opaque and retain the line of the first token."""
    tokens: list[str] = []
    depth = 0
    line = start = 1
    for match in _TOKEN.finditer(text):
        token = match.group()
        if match.lastgroup:
            line += token.count("\n")
            continue
        begins_declaration = (
            token in _DECLARATIONS
            and not all(t in _MODIFIERS for t in tokens)
            and not (token == "type" and tokens == ["import"])
        )
        if depth == 0 and tokens and (token == ";" or begins_declaration):
            yield start, tokens
            tokens = []
        if not tokens:
            start = line
        if token != ";" or depth:
            tokens.append(token)
        if token in ("{", "[", "("):
            depth += 1
        elif token in ("}", "]", ")"):
            depth = max(0, depth - 1)
        # End an import at its specifier even without a trailing semicolon.
        if (
            depth == 0
            and token[0] in ("'", '"')
            and (tokens[:1] == ["import"] or tokens[:1] == ["export"] and tokens[-2] == "from")
        ):
            yield start, tokens
            tokens = []
        line += token.count("\n")
    if tokens:
        yield start, tokens


def _bindings(module: Module, tokens: list[str]) -> None:
    """Normalize default, namespace and named imports, including barrel exports."""
    if len(tokens) == 1 and tokens[0][0] in ("'", '"'):
        spec = tokens[0][1:-1]
        module.imports[spec] = (spec, "")
        return
    spec = ""
    if "from" in tokens:
        pos = tokens.index("from")
        if pos + 1 >= len(tokens) or tokens[pos + 1][0] not in ("'", '"'):
            return
        spec = tokens[pos + 1][1:-1]
        tokens = tokens[:pos]
    if not tokens or tokens[0] == "type":
        return
    if tokens[0] not in ("*", "{"):
        module.imports[tokens[0]] = (spec, "default")
        tokens = tokens[2:]
    if tokens == ["*"]:
        module.star_exports.append(spec)
    elif tokens[:2] == ["*", "as"] and len(tokens) >= 3:
        module.imports[tokens[2]] = (spec, "")
    elif tokens and tokens[0] == "{":
        part = []
        for token in tokens[1:]:
            if token in (",", "}"):
                if part and part[0] != "type":
                    if spec:
                        module.imports[part[-1]] = (spec, part[0])
                    else:
                        module.exports[part[-1]] = part[0]
                part = []
            else:
                part.append(token)


def _is_call(tokens: list[str], end: int) -> bool:
    # foo<T>(...) and foo(...) both call foo.
    if end < len(tokens) and tokens[end] == "<":
        depth = 1
        end += 1
        while depth and end < len(tokens):
            depth += (tokens[end] == "<") - (tokens[end] == ">")
            end += 1
    return end < len(tokens) and tokens[end] == "("


def _symbol(name: str, line: int, kind: str, tokens: list[str]) -> Symbol:
    symbol = Symbol(name, line, kind)
    for i, token in enumerate(tokens):
        if token[0] in "'\"`" or (i and tokens[i - 1] == "."):
            continue
        if not (token[0].isalpha() or token[0] in "_$"):
            continue
        symbol.references.add(token)
        end = i + 1
        while end + 1 < len(tokens) and tokens[end] == ".":
            end += 2
        if _is_call(tokens, end):
            symbol.calls.add("".join(tokens[i:end]))
    return symbol


def parse_typescript(path: Path, text: str) -> Module:
    module = Module()
    script = []
    for line, tokens in _statements(text):
        if tokens[0] == "import" or tokens[:2] in (["export", "{"], ["export", "*"]):
            if tokens[0] == "import" and len(tokens) == 2:
                script.append((line, []))  # side-effect-only import
            _bindings(module, tokens[1:])
            continue
        if tokens[0] == "declare":
            continue
        exported = tokens[0] == "export"
        default = tokens[:2] == ["export", "default"]
        while tokens and tokens[0] in _MODIFIERS:
            tokens = tokens[1:]
        if not tokens or tokens[0] in {"type", "interface"}:
            continue
        kind = tokens[0]
        if default and len(tokens) == 1:
            module.exports["default"] = tokens[0]
        elif default and kind not in {"class", "function"}:
            module.symbols[path.stem] = _symbol(path.stem, line, "默认导出", tokens)
            module.exports["default"] = path.stem
        elif len(tokens) > 1 and (
            kind in {"function", "class", "enum"}
            or kind in {"const", "let", "var"}
            and (exported or "=>" in tokens)
        ):
            if kind == "function" and tokens[1] == "*" and len(tokens) > 2:
                tokens.pop(1)
            name = tokens[1]
            if name in {"(", "{"}:
                name = path.stem
            label = "类" if kind == "class" else "函数" if kind == "function" or "=>" in tokens else "导出"
            module.symbols[name] = _symbol(name, line, label, tokens[2:])
            if default:
                module.exports["default"] = name
        else:
            script.append((line, tokens))
    if not module.symbols:
        if script:
            body = [t for _, tokens in script for t in tokens]
            start = next((line for line, tokens in script if tokens), script[0][0])
            module.symbols[path.stem] = _symbol(path.stem, start, "模块", body)
        else:
            module.glue = True
    return module
