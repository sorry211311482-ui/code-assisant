"""Public, stdlib-only entry point for F10 and the offline rule graders."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

from .policy import POLICY_EXIT, redact

_WORKER = Path(__file__).resolve().with_name("_worker.py")
_MAX_REQUEST = 256 * 1024


class SandboxError(Exception):
    """Safe for the orchestrator to translate into the backend error envelope."""

    def __init__(self, code: str, message: str, status_code: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


def _execute(payload: bytes, timeout: int) -> dict:
    with (
        tempfile.TemporaryDirectory(prefix="python_trace_") as workspace,
        subprocess.Popen(
            [sys.executable, "-I", "-B", "-S", str(_WORKER)],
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
            raise SandboxError("SANDBOX_TIMEOUT", "Python 片段执行超时。", 408) from None

    if process.returncode == POLICY_EXIT:
        raise SandboxError("SANDBOX_POLICY_VIOLATION", "片段包含未授权的操作。", 403)
    if process.returncode or not output:
        raise SandboxError("SANDBOX_POLICY_VIOLATION", "沙箱隔离或资源限制触发。", 403)
    result = json.loads(output)
    if "error" in result:
        raise SandboxError("INVALID_ARGUMENT", result["error"])
    return result


def run_python_trace(
    snippet: str,
    *,
    repo_id: str = "snippet",
    file_path: str = "snippet.py",
    entry_symbol: str | None = None,
    input_args: dict | list | None = None,
    start_line: int = 1,
    timeout_sec: int = 5,
    max_steps: int = 200,
) -> dict:
    """Trace a script or call an explicit entry with JSON kwargs/positional args.

    file_path is a display label only. No host source file is opened. Reaching
    the collection limit never disables the independent execution deadline.
    """
    if (
        not all(isinstance(s, str) and s.strip() for s in (snippet, repo_id, file_path))
        or (entry_symbol is not None and not isinstance(entry_symbol, str))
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
        raise SandboxError("INVALID_ARGUMENT", "请检查源码、入口、行号、步数与超时参数。")
    request = {
        "snippet": snippet,
        "entry_symbol": entry_symbol or "",
        "input_args": input_args if input_args is not None else {},
        "max_steps": min(max_steps, 200),
        "timeout_sec": timeout_sec,
    }
    try:
        payload = json.dumps(request, allow_nan=False).encode()
    except (TypeError, ValueError, RecursionError):
        raise SandboxError("INVALID_ARGUMENT", "请提供可序列化的 JSON 参数。") from None
    if len(payload) > _MAX_REQUEST:
        raise SandboxError("INVALID_ARGUMENT", "请缩短代码片段或输入参数。")

    start = time.monotonic()
    result = _execute(payload, timeout_sec)
    for step in result["steps"]:
        step["line"] += start_line - 1
    source = snippet.replace("\r\n", "\n").replace("\r", "\n").removesuffix("\n")
    return {
        "trace_id": f"st_{uuid.uuid4().hex}",
        "repo_id": redact(repo_id),
        "file_path": redact(file_path),
        "language": "python",
        "entry_symbol": entry_symbol or "",
        "mode": "real",
        "fallback_reason": None,
        "code_lines": [
            {"line": i, "text": redact(line)} for i, line in enumerate(source.split("\n"), start_line)
        ],
        "steps": result["steps"],
        "mocked_calls": result["mocked_calls"],
        "truncated": result["truncated"],
        "duration_ms": round((time.monotonic() - start) * 1000),
    }
