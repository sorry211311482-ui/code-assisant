"""Run a single TS/JS teaching snippet in a disposable, offline Node process."""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from functools import lru_cache
from pathlib import Path

from .policy import POLICY_EXIT, redact
from .python_runner import _MAX_REQUEST, SandboxError
from .python_tracer import _diff

_WORKER = Path(__file__).resolve().with_name("ts_worker.mjs")
_INSTRUMENT = _WORKER.with_name("ts_instrument.mjs")
_SYMBOL = re.compile(r"[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)?", re.ASCII)


@lru_cache(maxsize=4)
def _node_command(node: str) -> list[str]:
    # Resolve version-manager shims before enforcing the no-fork profile.
    with tempfile.TemporaryDirectory(prefix="node_probe_") as cwd:
        expression = 'JSON.stringify([process.execPath, process.allowedNodeEnvironmentFlags.has("--permission")])'
        probe = subprocess.run(
            [node, "-p", expression],
            env={},
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=True,
            timeout=3,
        )
    executable, stable = json.loads(probe.stdout)
    command = []
    if sys.platform == "darwin":
        command = [
            "/usr/bin/sandbox-exec",
            "-p",
            "(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)",
        ]
    return [
        *command,
        executable,
        "--permission" if stable else "--experimental-permission",
        f"--allow-fs-read={_WORKER}",
        f"--allow-fs-read={_INSTRUMENT}",
        "--expose-internals",  # Node's bundled Acorn, only in the trusted compiler
        "--no-addons",
        "--disable-proto=throw",
        "--disallow-code-generation-from-strings",
        "--max-old-space-size=96",
        str(_WORKER),
        str(POLICY_EXIT),
    ]


def _execute(payload: bytes, timeout: int) -> dict:
    node = shutil.which("node")
    if not node:
        raise SandboxError("INVALID_ARGUMENT", "未找到 Node.js 运行环境。")
    try:
        command = _node_command(node)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise SandboxError("INVALID_ARGUMENT", "无法启动 Node.js 运行环境。") from None

    with (
        tempfile.TemporaryDirectory(prefix="node_trace_") as workspace,
        subprocess.Popen(
            command,
            cwd=workspace,
            env={},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        ) as process,
    ):
        try:
            output, _ = process.communicate(payload, timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            raise SandboxError("SANDBOX_TIMEOUT", "Node 片段执行超时。", 408) from None

    if process.returncode == POLICY_EXIT:
        raise SandboxError("SANDBOX_POLICY_VIOLATION", "片段包含未授权的操作。", 403)
    if process.returncode or not output:
        raise SandboxError("SANDBOX_POLICY_VIOLATION", "沙箱隔离或资源限制触发。", 403)
    result = json.loads(output)
    if "error" in result or not result["steps"]:
        raise SandboxError("INVALID_ARGUMENT", "片段无法独立运行，请检查语法、依赖、入口和参数。")
    return result


def _redact_values(value):
    if isinstance(value, dict):
        return {redact(key): _redact_values(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_redact_values(item) for item in value]
    return redact(value) if isinstance(value, str) else value


def _format_steps(steps: list[dict], start_line: int) -> None:
    previous = {}
    actions = {"call": "进入函数", "return": "返回调用方", "exception": "触发异常"}
    for index, step in enumerate(steps):
        frame = step.pop("frame")
        snapshot = _redact_values(step["locals_snapshot"])
        diff, structures = _diff(previous.get(frame, {}), snapshot)
        previous[frame] = snapshot
        names = [*diff["added"], *diff["changed"], *diff["removed"]]
        action = actions.get(step["event"], "执行语句")
        step.update(
            index=index,
            line=step["line"] + start_line - 1,
            function=redact(step["function"]),
            stdout_delta=redact(step["stdout_delta"]),
            locals_snapshot=snapshot,
            locals_diff=diff,
            structure_events=structures,
            explanation=f"{action}，变量变化为 {', '.join(names)}。" if names else f"{action}。",
        )


def run_ts_trace(
    snippet: str,
    *,
    repo_id: str = "snippet",
    file_path: str = "snippet.ts",
    language: str | None = None,
    entry_symbol: str | None = None,
    input_args: dict | list | None = None,
    start_line: int = 1,
    timeout_sec: int = 5,
    max_steps: int = 200,
) -> dict:
    """Trace a script or function. file_path is a label, never a source to load.

    Lists are positional arguments. A dict maps parameter names to values
    or supplies one object argument. Type annotations use Node's native
    stripTypeScriptTypes API. No project dependencies are loaded.
    """
    if (
        not all(isinstance(s, str) and s.strip() for s in (snippet, repo_id, file_path))
        or language not in (None, "typescript", "javascript")
        or (entry_symbol is not None and not isinstance(entry_symbol, str))
        or (entry_symbol and not _SYMBOL.fullmatch(entry_symbol))
        or type(start_line) is not int
        or start_line < 1
        or type(timeout_sec) is not int
        or not 1 <= timeout_sec <= 10
        or type(max_steps) is not int
        or max_steps < 1
        or (input_args is not None and not isinstance(input_args, (dict, list)))
        or (input_args and not entry_symbol)
        or len(snippet) > _MAX_REQUEST
    ):
        raise SandboxError("INVALID_ARGUMENT", "请检查源码、语言、入口、行号、步数与超时参数。")
    if language is None:
        language = "javascript" if file_path.lower().endswith((".js", ".cjs", ".mjs")) else "typescript"
    source = snippet.replace("\r\n", "\n").replace("\r", "\n").replace("\u2028", "\n").replace("\u2029", "\n")
    request = {
        "snippet": source,
        "language": language,
        "entry_symbol": entry_symbol or "",
        "input_args": input_args if input_args is not None else [],
        "max_steps": min(max_steps, 200),
    }
    try:
        payload = json.dumps(request, allow_nan=False).encode()
    except (TypeError, ValueError, RecursionError):
        raise SandboxError("INVALID_ARGUMENT", "请提供可序列化的 JSON 参数。") from None
    if len(payload) > _MAX_REQUEST:
        raise SandboxError("INVALID_ARGUMENT", "请缩短代码片段或输入参数。")

    start = time.monotonic()
    result = _execute(payload, timeout_sec)
    _format_steps(result["steps"], start_line)
    return {
        "trace_id": f"st_{uuid.uuid4().hex}",
        "repo_id": redact(repo_id),
        "file_path": redact(file_path),
        "language": language,
        "entry_symbol": redact(entry_symbol or ""),
        "mode": "real",
        "fallback_reason": None,
        "code_lines": [
            {"line": i, "text": redact(line)}
            for i, line in enumerate(source.removesuffix("\n").split("\n"), start_line)
        ],
        "steps": result["steps"],
        "mocked_calls": result["mocked_calls"],
        "truncated": result["truncated"],
        "duration_ms": round((time.monotonic() - start) * 1000),
    }
