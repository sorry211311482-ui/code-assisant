"""Collect post-line state without retaining a reference to a user object."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from itertools import islice

from .policy import redact

_MAX_TEXT = 1024


def _snapshot(values: dict) -> dict:
    # Bound both wide and deeply nested containers, including cyclic aliases.
    remaining = 8192

    def freeze(value, depth=0):
        nonlocal remaining
        remaining -= 16
        if remaining < 0 or depth > 5:
            return "…"
        kind = type(value)
        if value is None or kind is bool:
            return value
        if kind is int:
            return value if value.bit_length() < 256 else "<int>"
        if kind is float:
            return value if math.isfinite(value) else str(value)
        if kind is str:
            text = redact(value[:_MAX_TEXT])
            remaining -= len(text)
            return text + ("…" if len(value) > _MAX_TEXT else "")
        if kind in (list, tuple):
            items = []
            for item in value:
                if len(items) >= 64 or remaining <= 0:
                    items.append("…")
                    break
                items.append(freeze(item, depth + 1))
            return items
        if issubclass(kind, dict):
            result = {}
            for key, item in dict.items(value):
                if len(result) >= 64 or remaining <= 0:
                    result["…"] = "…"
                    break
                if type(key) not in (str, int, float, bool, type(None)):
                    continue
                if type(key) is int and key.bit_length() >= 256:
                    continue
                name = redact(str(key)[:128])
                remaining -= len(name)
                result[name] = freeze(item, depth + 1)
            return result
        # Never run a user-defined repr/iterator to generate the snapshot.
        return f"<{kind.__name__}>"

    return freeze({k: v for k, v in islice(values.items(), 128) if not k.startswith("__")})


def _diff(previous: dict, current: dict) -> tuple[dict, list]:
    added = {k: v for k, v in current.items() if k not in previous}
    # JSON also distinguishes nested True from 1, unlike Python equality.
    changed = {k: v for k, v in current.items() if k in previous and json.dumps(v) != json.dumps(previous[k])}
    removed = [k for k in previous if k not in current]
    events = []
    for key, value in {**added, **changed}.items():
        if not isinstance(value, (list, dict)):
            continue
        old = previous.get(key)
        if type(old) is not type(value):
            op, summary = "init", f"初始化，共 {len(value)} 项"
        else:
            op = "update"
            if len(value) < len(old):
                op = "pop"
            elif isinstance(value, list) and len(value) > len(old) and value[: len(old)] == old:
                op = "append"
            summary = f"元素数量 {len(old)} → {len(value)}" if len(old) != len(value) else "更新元素"
        events.append({"target": key, "op": op, "summary": summary})
    return {"added": added, "changed": changed, "removed": removed}, events


@dataclass
class _Frame:
    previous: dict = field(default_factory=dict)
    line: int | None = None
    stdout: str = ""
    calls: list = field(default_factory=list)


class PythonTracer:
    def __init__(self, limit: int):
        self.limit = limit
        self.setup = False
        self.steps = []
        self.mocked_calls = []
        self.truncated = False
        self._stack: list[_Frame] = []

    def print(self, *values, sep=" ", end="\n", flush=False):
        if self._stack and not self.truncated:
            state = self._stack[-1]
            if len(state.stdout) < _MAX_TEXT:
                state.stdout = (state.stdout + sep.join(map(str, values)) + end)[:_MAX_TEXT]

    def record(self, target, kind, summary, result):
        if self._stack and not self.truncated:
            calls = self._stack[-1].calls
            if len(calls) < 200:
                calls.append({"target": target, "kind": kind, "args_summary": summary, "mock_return": result})

    def __call__(self, frame, event, arg):
        if self.truncated or frame.f_code.co_filename != "<snippet>":
            return None

        # CPython emits "line" BEFORE the statement. Commit that line at the
        # next event of this frame, after any nested calls have finished.
        if event == "call":
            self._stack.append(_Frame())
            if frame.f_code.co_name != "<module>":
                self._commit(frame, frame.f_lineno, "call")
        else:
            state = self._stack[-1]
            if state.line is not None:
                module_end = event == "return" and frame.f_code.co_name == "<module>"
                completed = "line" if module_end else event
                self._commit(frame, state.line, completed)
            state.line = frame.f_lineno if event == "line" else None
            if event == "return":
                self._stack.pop()
        return self

    def _commit(self, frame, line, event):
        state = self._stack[-1]
        # When an entry is requested, ignore its declarations, but never hide
        # network stubs or printed output executed during module initialization.
        if self.setup and not state.calls and not state.stdout:
            return
        if len(self.steps) >= self.limit:
            self.truncated = True
            return
        snapshot = _snapshot(frame.f_locals)
        diff, structures = _diff(state.previous, snapshot)
        index = len(self.steps)
        self.mocked_calls.extend(dict(c, step_index=index) for c in state.calls)
        action = {"call": "进入函数", "return": "返回调用方", "exception": "触发异常"}.get(event, "执行语句")
        names = [*diff["added"], *diff["changed"], *diff["removed"]]
        self.steps.append(
            {
                "index": index,
                "line": line,
                "function": frame.f_code.co_name,
                "event": event,
                "locals_snapshot": snapshot,
                "locals_diff": diff,
                "structure_events": structures,
                "stdout_delta": redact(state.stdout),
                "explanation": f"{action}，变量变化为 {', '.join(names)}。" if names else f"{action}。",
            }
        )
        state.previous = snapshot
        state.stdout = ""
        state.calls.clear()
