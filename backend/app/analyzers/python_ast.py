"""Collect top-level definitions, local imports and qualified calls without importing Python."""

import ast
from pathlib import Path

from .symbols import Module, Symbol


def _name(expr: ast.expr) -> str:
    parts = []
    while isinstance(expr, ast.Attribute):
        parts.append(expr.attr)
        expr = expr.value
    if isinstance(expr, ast.Name):
        return ".".join([expr.id, *reversed(parts)])
    return ""


def _references(symbol: Symbol, tree: ast.AST) -> None:
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            if name := _name(node.func):
                symbol.calls.add(name)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            symbol.references.add(node.id)


def parse_python(path: Path, text: str) -> Module:
    tree = ast.parse(text)
    module = Module()
    statements = []
    for node in tree.body:
        if isinstance(node, ast.Import):
            for alias in node.names:
                module.imports[alias.asname or alias.name] = (alias.name, "")
        elif isinstance(node, ast.ImportFrom):
            spec = "." * node.level + (node.module or "")
            for alias in node.names:
                if alias.name == "*":
                    module.star_exports.append(spec)
                else:
                    module.imports[alias.asname or alias.name] = (spec, alias.name)
        elif isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            kind = "类" if isinstance(node, ast.ClassDef) else "函数"
            symbol = Symbol(node.name, node.lineno, kind)
            _references(symbol, node)
            module.symbols[node.name] = symbol
            for decorator in node.decorator_list:
                func = decorator.func if isinstance(decorator, ast.Call) else decorator
                if isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name):
                    module.decorators.append((func.value.id, node.name))
        elif (
            isinstance(node, ast.Assign)
            and len(node.targets) == 1
            and isinstance(node.targets[0], ast.Name)
            and isinstance(node.value, ast.Call)
        ):
            name = node.targets[0].id
            symbol = Symbol(name, node.lineno, "对象")
            _references(symbol, node.value)
            module.symbols[name] = symbol
        elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
            continue  # a docstring, not an entry point
        elif not isinstance(node, ast.Pass):
            statements.append(node)

    if not module.symbols:
        # Keep executable scripts, but leave import-only __init__ files as
        # transparent forwarding tables for callers outside this package.
        if not statements and (path.name == "__init__.py" or not module.imports):
            module.glue = True
        else:
            line = (statements or tree.body)[0].lineno
            symbol = Symbol(path.stem, line, "模块")
            for stmt in statements:
                _references(symbol, stmt)
            module.symbols[symbol.name] = symbol
    return module
