"""Real execution first. Only an isolated runner can authorize a simulation."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path, PureWindowsPath
from runpy import run_path
from time import monotonic
from typing import Literal
from uuid import uuid4

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, JsonValue, model_validator

from ..agent import DeepSeekClient, PromptLoader
from ..agent.context_manager import OUTPUT_RESERVE, _block, pack, redact
from ..schemas.step_trace import StepTrace
from ..security.path_guard import RepoError, check_sensitive_path
from ..services.file_browser import MAX_SLICE_LINES, FileBrowserService
from ..services.repo_registry import RepoRegistry
from ..services.trace_store import TraceRecord, TraceStore
from .python_runner import SandboxError, run_python_trace
from .ts_runner import _INSTRUMENT, _node_command, run_ts_trace

# The shared validator also checks step/line and mock/step references. Resolve
# it relative to this application even when uvicorn starts inside backend/.
_CONTRACTS = Path(__file__).resolve().parents[3] / "contracts"
_validate = run_path(str(_CONTRACTS / "validate.py"))["validate"]
_SCHEMA = json.loads((_CONTRACTS / "schemas/StepTrace.schema.json").read_text(encoding="utf-8"))
_EXTENSIONS = {"python": "py", "typescript": "ts", "javascript": "js"}
_CREDENTIAL = re.compile(r"api[-_ ]?key|authorization|password|private[-_ ]?key|secret|token$", re.I)
SIMULATION_NOTICE = "模拟推演（非真实运行）"
PROMPT_VERSION = "step_trace_sim_v1"


class TraceRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", hide_input_in_errors=True)

    language: Literal["python", "typescript", "javascript"] | None = None
    repo_id: str | None = Field(default=None, pattern=r"\S")
    file_path: str | None = Field(default=None, validation_alias=AliasChoices("path", "file_path"), pattern=r"\S")
    snippet: str | None = Field(default=None, pattern=r"\S")
    start_line: int = Field(default=1, ge=1)
    end_line: int | None = Field(default=None, ge=1)
    entry_symbol: str | None = None
    input_args: dict[str, JsonValue] | list[JsonValue] | None = None
    timeout_sec: int = Field(default=5, ge=1, le=10)
    max_steps: int = Field(default=200, ge=1, le=200)
    allow_sim_fallback: bool = True
    force_simulated: bool = False
    model: str | None = Field(default=None, pattern=r"\S")

    @model_validator(mode="after")
    def check_source(self) -> TraceRequest:
        if self.snippet is None and not (self.repo_id and self.file_path):
            raise ValueError("Provide a snippet or a mounted repository path")
        if self.snippet is not None and not self.language:
            raise ValueError("A standalone snippet requires its language")
        if self.end_line is not None and not 0 <= self.end_line - self.start_line < MAX_SLICE_LINES:
            raise ValueError("Invalid line range")
        if self.input_args and not self.entry_symbol:
            raise ValueError("Arguments require an entry point")
        if self.force_simulated and not self.allow_sim_fallback:
            raise ValueError("Conflicting simulation options")
        return self


def _source(request: TraceRequest, registry: RepoRegistry) -> tuple[str, str, str]:
    if request.snippet is None:
        selection = FileBrowserService(registry).read_file_slice(
            request.repo_id, request.file_path, start_line=request.start_line,
            end_line=request.end_line or request.start_line + MAX_SLICE_LINES - 1,
        )
        language = request.language or selection["language"]
        if language not in _EXTENSIONS:
            raise RepoError("INVALID_ARGUMENT", "不支持此文件语言。", "请选择 Python 或 TS/JS 文件。", 400)
        return selection["content"], selection["path"], language

    # An inline snippet never causes the server to open its display label.
    path = request.file_path or f"snippet.{_EXTENSIONS[request.language]}"
    if request.file_path and request.repo_id and request.repo_id != "snippet":
        registry.resolve_path(request.repo_id, path)
    else:
        label = Path(path)
        check_sensitive_path(label)
        if label.is_absolute() or PureWindowsPath(path).anchor or ".." in label.parts or "\\" in path or "\0" in path:
            raise RepoError("PATH_OUT_OF_BOUNDS", "片段路径无效。", "请使用相对路径。")
    return request.snippet, path, request.language


# F11 deliberately collapses invalid syntax, missing packages and runtime
# exceptions into one public error. Reuse its compiler on that path only.
# The probe parses the instrumented code as data and never executes it.
_TS_DIAGNOSTIC = """
import { readFileSync } from "node:fs";
import acorn from "internal/deps/acorn/acorn/dist/acorn";
import walk from "internal/deps/acorn/acorn-walk/dist/walk";
const { instrument } = await import(process.argv[1]);
const request = JSON.parse(readFileSync(0, "utf8"));
try {
  const code = instrument(request);
  const tree = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" });
  const names = new Set([...Object.getOwnPropertyNames(globalThis), "__st", "arguments",
                         "require", "llm", "OpenAI", "fetch"]);
  const reads = new Set();
  walk.simple(tree, {
    VariablePattern: node => names.add(node.name),
    Identifier: node => reads.add(node.name),
  });
  if ([...reads].some(name => !names.has(name))) process.stdout.write("context");
} catch (error) {
  if (error instanceof SyntaxError && error.message === "Unavailable dependency") {
    process.stdout.write("dependency");
  }
}
"""


def _ts_reason(request: TraceRequest, source: str) -> str | None:
    node = shutil.which("node")
    if not node:
        return None
    payload = {"snippet": source, "language": request.language, "entry_symbol": request.entry_symbol}
    try:
        # Retain F11's permission, network, memory and process restrictions.
        # Replace only the worker script and its exit-code argument.
        command = _node_command(node)[:-2]
        with tempfile.TemporaryDirectory(prefix="ts_diagnostic_") as cwd:
            check = subprocess.run(
                [*command, "--input-type=module", "-e", _TS_DIAGNOSTIC, _INSTRUMENT.as_uri()],
                input=json.dumps(payload).encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                env={}, cwd=cwd, timeout=request.timeout_sec, check=True,
            )
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    return {
        b"dependency": "沙箱无法加载片段所需的外部模块。",
        b"context": "片段依赖沙箱中未提供的外部对象或函数。",
    }.get(check.stdout)


def _fallback_reason(error: SandboxError, request: TraceRequest, source: str) -> str | None:
    # Never send policy denials, timeouts, request errors or infrastructure
    # failures to the model. F10 exposes the exception type but no user data.
    if error.code != "INVALID_ARGUMENT" or error.status_code != 400:
        return None
    if request.language == "python":
        if re.search(r"（(?:ModuleNotFoundError|ImportError)）", error.message):
            return "沙箱缺少片段所需的外部依赖。"
        if re.search(r"（(?:NameError|AttributeError)）", error.message):
            return "片段依赖当前沙箱中未提供的名称或对象。"
    elif error.message.startswith("片段无法独立运行"):
        return _ts_reason(request, source)
    return None


def _clean_args(value: JsonValue) -> JsonValue:
    if isinstance(value, dict):
        return {
            redact(key): "[REDACTED]" if _CREDENTIAL.search(key) else _clean_args(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_clean_args(item) for item in value]
    return redact(value) if isinstance(value, str) else value


def _validated(data: dict) -> StepTrace:
    _validate("StepTrace", _SCHEMA, data)
    return StepTrace.model_validate(data, strict=True)


def _simulate(
    request: TraceRequest, source: str, path: str, reason: str, client: DeepSeekClient, trace: TraceRecord,
) -> StepTrace:
    source = source.replace("\r\n", "\n").replace("\r", "\n")
    if request.language != "python":
        source = source.replace("\u2028", "\n").replace("\u2029", "\n")
    lines = redact(source).removesuffix("\n").split("\n")
    if len(lines) > MAX_SLICE_LINES or len(source) > 6000:
        raise RepoError("INVALID_ARGUMENT", "模拟所需源码过长。", "请缩小到 200 行、6000 字符以内。", 400)
    # Bind all provenance and source coordinates to the request, never to
    # the model's copy, even if the source tries to override the prompt.
    metadata = {
        "trace_id": trace.trace_id,
        "repo_id": redact(request.repo_id or "snippet"),
        "file_path": redact(path),
        "language": request.language,
        "entry_symbol": redact(request.entry_symbol or ""),
        "mode": "simulated",
        "fallback_reason": f"{SIMULATION_NOTICE}。{reason}",
        "code_lines": [{"line": n, "text": text} for n, text in enumerate(lines, request.start_line)],
    }
    prompt = PromptLoader().load(PROMPT_VERSION)
    payload = {**metadata, "input_args": _clean_args(request.input_args), "max_steps": request.max_steps}
    messages = [
        {"role": "system", "content": prompt.content},
        {"role": "user", "content": _block(payload)},
    ]
    trace.prompt_version = prompt.version
    trace.model = request.model or client.model
    budget = 32_000 if trace.model == "deepseek-reasoner" else 24_000
    _, reserved = pack(messages, [], [], budget)
    if reserved + OUTPUT_RESERVE > budget:
        raise RepoError(
            "LLM_BUDGET_EXCEEDED", "模拟上下文超出模型预算。", "请缩小源码切片或输入参数。", 429
        )
    call = {"name": "step_trace_sim", "status": "error"}
    trace.tool_calls.append(call)
    result = client.complete(
        messages, model=trace.model, response_format={"type": "json_object"}, max_tokens=OUTPUT_RESERVE,
    )
    trace.token_usage.update(result.usage)
    call["reasoning_chars"] = len(result.message.reasoning_content or "")
    try:
        if result.finish_reason != "stop" or result.message.tool_calls:
            raise ValueError("Incomplete simulation")
        data = json.loads(result.message.content or "")
        if not isinstance(data, dict):
            raise ValueError("Expected a StepTrace")
        data.update(metadata, duration_ms=0)
        json.dumps(data, allow_nan=False, ensure_ascii=False).encode()
        playback = _validated(data)
    except (ValueError, TypeError, RecursionError):
        raise RepoError(
            "LLM_UPSTREAM_ERROR", "模型未返回有效的步进推演。", "请缩小片段或稍后重试。", 502
        ) from None
    if len(playback.steps) > request.max_steps:
        playback.truncated = True
        playback.steps = playback.steps[:request.max_steps]
        kept = {step.index for step in playback.steps}
        playback.mocked_calls = [c for c in playback.mocked_calls if c.step_index in kept]
    call["status"] = "ok"
    return playback


def run_step_trace(
    request: TraceRequest, *, registry: RepoRegistry, client: DeepSeekClient, trace_store: TraceStore,
) -> StepTrace:
    """One audit record per run, sharing the trace ID returned on success or refusal."""
    start = monotonic()
    trace = TraceRecord(
        trace_id=f"st_{uuid4().hex}", feature_id="F12", outcome="fail",
        input=request.model_dump(exclude={"snippet", "input_args", "file_path", "model"}),
    )
    try:
        source, path, language = _source(request, registry)
        request = request.model_copy(update={"language": language})
        trace.input.update(file_path=path, language=language)
        runner = run_python_trace if request.language == "python" else run_ts_trace
        options = request.model_dump(include={"entry_symbol", "input_args", "timeout_sec", "max_steps", "start_line"})
        if request.language != "python":
            options["language"] = request.language
        call = {"name": runner.__name__, "status": "error"}
        trace.tool_calls.append(call)
        try:
            raw = runner(source, repo_id=request.repo_id or "snippet", file_path=path, **options)
        except SandboxError as exc:
            call["code"] = exc.code
            reason = _fallback_reason(exc, request, source) if request.allow_sim_fallback else None
            if not reason:
                raise RepoError(
                    exc.code, exc.message, "请检查入口与输入，缩小片段并移除不允许的操作。", exc.status_code
                ) from None
        else:
            call["status"] = "ok"
            reason = "用户显式请求模拟推演。" if request.force_simulated else None

        if reason:
            result = _simulate(request, source, path, reason, client, trace)
        else:
            result = _validated(raw)
            trace.trace_id = result.trace_id
        summary = {"mode": result.mode, "step_count": len(result.steps), "truncated": result.truncated}
        if result.mode == "simulated":
            summary.update(simulation_notice=SIMULATION_NOTICE, fallback_reason=result.fallback_reason)
        trace.steps.append(summary)
        trace.outcome = "pass"
        return result
    except RepoError as exc:
        trace.error = {"code": exc.code}
        exc.trace_id = trace.trace_id
        raise
    except Exception:
        trace.error = {"code": "INTERNAL_ERROR"}
        raise
    finally:
        trace.latency_ms = int((monotonic() - start) * 1000)
        trace_store.write(trace)
