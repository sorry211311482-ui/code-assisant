"""Defense in depth for the Python teaching subset. Install only in the child."""

from __future__ import annotations

import ast
import builtins
import os
import re
import sys

POLICY_EXIT = 77
_SECRET = re.compile(r"(?i)\bsk-[\w.-]+|(?:authorization:\s*)?\bbearer\s+[\w./+=-]+|DEEPSEEK_API_KEY")
# fmt: off
_FORBIDDEN = {
    "__import__", "breakpoint", "compile", "delattr", "dir", "eval", "exec",
    "getattr", "globals", "hasattr", "help", "input", "locals", "open", "setattr", "vars",
    "os", "pathlib", "shutil", "socket", "subprocess", "sys",
}
_BUILTINS = (
    "abs", "all", "any", "bool", "bytes", "callable", "chr", "dict", "divmod", "enumerate",
    "filter", "float", "frozenset", "int", "isinstance", "issubclass", "iter", "len", "list",
    "map", "max", "min", "next", "ord", "pow", "range", "repr", "reversed", "round", "set",
    "slice", "sorted", "str", "sum", "tuple", "zip", "staticmethod", "classmethod", "property",
    "Exception", "ArithmeticError", "AssertionError", "IndexError", "KeyError", "LookupError",
    "NameError", "RuntimeError", "StopIteration", "TypeError", "ValueError", "ZeroDivisionError",
    "__build_class__",
)
_DENIED_EVENTS = {
    "open", "import", "compile", "code.__new__", "function.__new__",
    "sys._getframe", "sys.addaudithook", "builtins.input",
}
# fmt: on


def redact(text: str) -> str:
    return _SECRET.sub("[REDACTED]", text)


def _forbidden_attribute(name: str) -> bool:
    return name.startswith(("_", "f_", "tb_", "gi_", "cr_", "ag_")) or name in {
        "format",
        "format_map",
        "mro",
    }


def checked_code(source: str, modules: dict):
    """Check the whole tree, including aliases, nested and unreachable code."""
    tree = ast.parse(source, filename="<snippet>")
    if not tree.body:
        raise ValueError
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if isinstance(node, ast.ImportFrom):
                if node.level or any(_forbidden_attribute(a.name) or a.name == "*" for a in node.names):
                    raise SystemExit(POLICY_EXIT)
                names = [node.module]
            else:
                names = [a.name for a in node.names]
            for name in names:
                root = name.split(".")[0]
                if name not in modules and (root in sys.stdlib_module_names or root.startswith("_")):
                    raise SystemExit(POLICY_EXIT)
        if isinstance(node, ast.Name) and (
            node.id in _FORBIDDEN or (node.id.startswith("__") and node.id != "__name__")
        ):
            raise SystemExit(POLICY_EXIT)
        if isinstance(node, ast.Attribute) and _forbidden_attribute(node.attr):
            raise SystemExit(POLICY_EXIT)
        if isinstance(node, ast.MatchClass) and any(map(_forbidden_attribute, node.kwd_attrs)):
            raise SystemExit(POLICY_EXIT)
        if isinstance(node, ast.ClassDef) and (node.bases or node.keywords):
            raise SystemExit(POLICY_EXIT)
    return compile(tree, "<snippet>", "exec", dont_inherit=True)


def restricted_builtins(modules: dict, print_fn) -> dict:
    def import_stub(name, globals=None, locals=None, fromlist=(), level=0):
        # Never delegate to Python's package loader, even for installed SDKs.
        if level or name not in modules:
            raise ModuleNotFoundError(name)
        return modules[name if fromlist else name.split(".")[0]]

    return {
        **{name: getattr(builtins, name) for name in _BUILTINS},
        "__import__": import_stub,
        "print": print_fn,
        "llm": modules["llm"],
    }


def set_limits(timeout: int) -> None:
    import resource

    limits = [
        (resource.RLIMIT_CORE, 0),
        (resource.RLIMIT_FSIZE, 0),
        (resource.RLIMIT_CPU, timeout + 1),
        (resource.RLIMIT_NOFILE, 32),
    ]
    if sys.platform == "linux":
        limits.append((resource.RLIMIT_AS, 256 << 20))
    for kind, cap in limits:
        _, hard = resource.getrlimit(kind)
        limit = cap if hard == resource.RLIM_INFINITY else min(cap, hard)
        resource.setrlimit(kind, (limit, limit))


def isolate(code) -> None:
    # All trusted imports and compilation precede lockdown. On macOS deny even
    # reads at the OS boundary, leaving only the inherited stdio descriptors.
    if sys.platform == "darwin":
        import ctypes

        sandbox = ctypes.CDLL("/usr/lib/libsandbox.dylib")
        if sandbox.sandbox_init(b"(version 1)(deny default)", 0, None):
            raise SystemExit(POLICY_EXIT)

    def audit(event, args):
        if (
            event in _DENIED_EVENTS
            or event.startswith(("os.", "socket.", "subprocess.", "ctypes.", "resource.", "pty."))
            or (event == "exec" and args[0] is not code)
        ):
            # A bare except in a snippet must not turn a violation into success.
            os._exit(POLICY_EXIT)

    sys.addaudithook(audit)
