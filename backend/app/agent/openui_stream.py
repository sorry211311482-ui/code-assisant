"""F15: stream the guide loop through the same tool, budget and trace boundaries as F13."""

import json
import re
import sqlite3
from collections.abc import Generator, Iterator
from contextlib import closing
from time import monotonic
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from ..security.path_guard import RepoError
from ..security.prompt_guard import (
    OpenUIGuard,
    blocked,
    check_untrusted_text,
    validate_openui_and_actions,
)
from ..services.memory_service import MemoryService
from ..services.repo_registry import RepoInfo, RepoRegistry
from ..services.trace_store import TraceRecord, TraceStore
from .context_manager import (
    OUTPUT_RESERVE,
    conversation,
    guide_metadata,
    pack,
    redact,
    system_message,
)
from .deepseek_client import AssistantMessage, Completion, DeepSeekClient
from .guide_loop import MAX_ROUNDS, _dispatch, _usage
from .prompt_loader import PromptLoader
from .tools import GuideTools, ProposalInput

PROMPT_VERSION = "openui_system_v1"
Event = tuple[str, dict]
NonBlank = Annotated[str, Field(pattern=r"\S")]
_PROPOSAL_REQUEST = re.compile(
    r"^(?:请|帮我|请帮我)?(?:(?:为|给|在|针对)?(?:我的项目|工作仓|workspace)的?)?\s*"
    r"(?:生成|提出|创建)(?:一个)?补丁"
    r"|^(?:please\s+)?(?:generate|create|propose)\s+(?:a\s+)?(?:workspace\s+)?patch\b",
    re.IGNORECASE,
)


class HistoryMessage(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    role: Literal["user", "assistant"]
    content: str


class GuideRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    question: NonBlank
    reference_repo_id: NonBlank | None = None
    workspace_repo_id: NonBlank | None = None
    active_file: NonBlank | None = None
    active_node_id: NonBlank | None = None
    model: NonBlank | None = None
    history: list[HistoryMessage] = Field(default_factory=list)


def _budget_error() -> RepoError:
    return RepoError("LLM_BUDGET_EXCEEDED", "导读已达到预算上限。", "请缩小导读范围。", 429)


class _SelectedRepos(RepoRegistry):
    """Apply the request's scope to both context collection and subsequent tool calls."""

    def __init__(self, registry: RepoRegistry, body: GuideRequest):
        self.registry = registry
        self.db_path = registry.db_path
        self.guard = registry.guard
        self.selected = {}
        for role, repo_id in (
            ("reference", body.reference_repo_id),
            ("workspace", body.workspace_repo_id),
        ):
            if repo_id:
                repo = registry.get(repo_id)
                if repo.role != role:
                    raise RepoError(
                        "INVALID_ARGUMENT", "所选仓库角色不匹配。", "请检查仓库角色。", 400
                    )
                self.selected[repo_id] = repo

    def get(self, repo_id: str, *, for_write: bool = False) -> RepoInfo:
        if repo_id not in self.selected:
            raise blocked()
        return self.registry.get(repo_id, for_write=for_write)

    def list_repos(self) -> list[RepoInfo]:
        return list(self.selected.values())


def _merge_calls(calls: dict, fragments: list) -> None:
    for fragment in fragments:
        index = fragment["index"]
        if type(index) is not int or index < 0 or fragment.get("type", "function") != "function":
            raise blocked()
        call = calls.setdefault(
            index, {"type": "function", "function": {"name": "", "arguments": ""}}
        )
        if fragment.get("id"):
            if "id" in call and call["id"] != fragment["id"]:
                raise blocked()
            call["id"] = fragment["id"]
        function = fragment.get("function") or {}
        for field in ("name", "arguments"):
            if function.get(field) is not None:
                call["function"][field] += function[field]


def _read_turn(chunks: Iterator[dict], roles: dict[str, str]) -> Generator[Event, None, Completion]:
    """Yield validated lines as they arrive. Return the metered tool turn or final stop."""
    guard = OpenUIGuard(repos=roles)
    pending = ""
    calls = {}
    reasoning = ""
    counts = {}
    finish = None
    size = 0
    for chunk in chunks:
        usage = chunk.get("usage")
        if usage is not None:
            if not isinstance(usage, dict):
                raise ValueError("Invalid usage")
            for key in ("prompt_tokens", "completion_tokens", "total_tokens"):
                if key in usage:
                    if type(usage[key]) is not int or usage[key] < 0:
                        raise ValueError("Invalid usage")
                    counts[key] = usage[key]
        if not chunk["choices"]:
            continue
        (choice,) = chunk["choices"]
        if finish or choice.get("index", 0) != 0:
            raise ValueError("Unexpected completion")
        finish = choice.get("finish_reason")
        delta = choice["delta"]
        size += len(json.dumps(delta, ensure_ascii=False))
        if size > 512_000:
            raise _budget_error()
        if delta.get("role", "assistant") != "assistant" or any(
            field not in {"role", "content", "reasoning_content", "tool_calls"}
            and value is not None
            for field, value in delta.items()
        ):
            raise blocked()
        reasoning += delta.get("reasoning_content") or ""
        if delta.get("tool_calls"):
            if guard.pending is not None or pending.strip():
                raise blocked()
            _merge_calls(calls, delta["tool_calls"])
        text = delta.get("content") or ""
        if calls and text.strip():
            raise blocked()
        pending += text
        if "\n" in text:
            lines = pending.split("\n")
            pending = lines.pop()
            for line in lines:
                if line.strip() and (safe := guard.line(line.strip())):
                    yield "openui_delta", {"delta": safe + "\n"}

    if finish == "stop" and not calls:
        tail = guard.line(pending.strip()) if pending.strip() else None
        guard.finish()
        if tail:
            yield "openui_delta", {"delta": tail + "\n"}
    elif finish == "tool_calls" and calls:
        if len({c["id"] for c in calls.values()}) != len(calls):
            raise blocked()
    elif finish != "length":
        raise ValueError("Missing or inconsistent finish reason")
    return Completion(
        message=AssistantMessage(
            role="assistant",
            tool_calls=list(calls.values()) or None,
            reasoning_content=reasoning or None,
        ),
        finish_reason=finish,
        usage=counts,
    )


def _tools(
    message: AssistantMessage,
    tools: GuideTools,
    trace: TraceRecord,
    turn: int,
    active_file: str | None,
) -> Generator[Event, None, tuple[list[dict], dict | None]]:
    """F13 can retry failed tools. For a UI stream, privilege violations are terminal."""
    calls = message.tool_calls or []
    for call in calls:
        if call.function.name == "propose_workspace_patch" and tools.proposal_repo_id:
            args = ProposalInput.model_validate_json(call.function.arguments)
            if len(calls) != 1 or args.target_path != active_file:
                raise blocked()
    start = len(trace.tool_calls)
    exchange, proposal = _dispatch(message, tools, trace, turn)
    for item in exchange[1:]:
        check_untrusted_text(item["content"])
    for step, entry in enumerate(trace.tool_calls[start:], start + 1):
        error = entry["error"]
        if error:
            if error["code"] in {
                "PATH_OUT_OF_BOUNDS",
                "SENSITIVE_FILE_BLOCKED",
                "PROMPT_INJECTION_BLOCKED",
                "REFERENCE_REPO_READONLY",
            }:
                raise blocked()
            if error["code"] not in {"INVALID_ARGUMENT", "REPO_NOT_FOUND", "FILE_NOT_FOUND"}:
                raise ValueError("Tool unavailable")
            raise RepoError(error["code"], error["message"], error["hint"], 400)
        yield (
            "tool_event",
            {
                "step": step,
                "tool": entry["name"],
                "status": entry["status"],
                "summary": entry.get("summary", "补丁已生成，等待用户确认。"),
            },
        )
    return exchange, proposal


def _focus_context(
    body: GuideRequest, tools: GuideTools, trace: TraceRecord
) -> Generator[Event, None, str]:
    repos = tools.registry
    selected_ids = [repo.repo_id for repo in repos.list_repos()]
    if tools.proposal_repo_id:
        selected_ids = [tools.proposal_repo_id]
    focus = {"node_id": body.active_node_id} if body.active_node_id else {}
    repo_id = selected_ids[0] if selected_ids else None
    if body.active_file:
        if not repo_id:
            raise RepoError("INVALID_ARGUMENT", "未指定源码所在的仓库。", "请选择仓库。", 400)
        # The frontend supplies a relative path, with no separate active-repo field.
        for selected in selected_ids:
            if repos.resolve_path(selected, body.active_file).is_file():
                repo_id = selected
                break
        focus["path"] = body.active_file
    context = ""
    if repo_id:
        focus["repo_id"] = repo_id
        if body.active_file:
            name = "read_code_slice"
            args = {"repo_id": repo_id, "path": body.active_file, "start_line": 1, "end_line": 200}
        else:
            name = "query_learning_memory"
            args = focus
        initial = AssistantMessage(
            role="assistant",
            tool_calls=[
                {
                    "id": "focus",
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(args)},
                }
            ],
        )
        exchange, _ = yield from _tools(initial, tools, trace, 0, body.active_file)
        context = exchange[1]["content"]
    metadata = guide_metadata(repos, tools.memory, focus)
    check_untrusted_text(metadata)
    return metadata + "\n" + context


def _generate(
    body: GuideRequest,
    registry: RepoRegistry,
    memory: MemoryService,
    client: DeepSeekClient,
    trace: TraceRecord,
) -> Generator[Event, None, str]:
    check_untrusted_text(body.question)
    for message in body.history:
        check_untrusted_text(message.content)
    repos = _SelectedRepos(registry, body)
    roles = {repo.repo_id: repo.role for repo in repos.list_repos()}
    proposal_repo = None
    if body.active_file and body.workspace_repo_id:
        request = body.question.strip().replace(f" {body.active_file} ", " ", 1)
        if _PROPOSAL_REQUEST.match(request):
            proposal_repo = body.workspace_repo_id
    tools = GuideTools(repos, memory, proposal_repo)
    context = yield from _focus_context(body, tools, trace)
    prompt = PromptLoader().load(PROMPT_VERSION)
    dialog = conversation(body.question, [item.model_dump() for item in body.history])
    budget = 32_000 if trace.model == "deepseek-reasoner" else 24_000
    trace.input["token_budget"] = budget
    exchanges = []
    for turn in range(1, MAX_ROUNDS + 1):
        remaining = budget - trace.token_usage["total_tokens"]
        definitions = tools.definitions() if roles and turn < MAX_ROUNDS else []
        system = system_message(prompt, context, remaining, MAX_ROUNDS - turn, proposal_repo)
        messages, reserved = pack([system, *dialog], exchanges, definitions, remaining)
        limit = min(OUTPUT_RESERVE, remaining - reserved)
        if limit <= 0:
            raise _budget_error()
        started = monotonic()
        with closing(
            client.stream(messages, model=trace.model, tools=definitions, max_tokens=limit)
        ) as chunks:
            response = yield from _read_turn(chunks, roles)
        usage, estimated = _usage(response, reserved, limit)
        # F01 requires the total to equal the two components, even for total-only providers.
        if usage["total_tokens"] != usage["prompt_tokens"] + usage["completion_tokens"]:
            usage["prompt_tokens"] = usage["total_tokens"] - usage["completion_tokens"]
            estimated = True
        for key, count in usage.items():
            trace.token_usage[key] += count
        trace.steps.append(
            {
                "round": turn,
                "finish_reason": response.finish_reason,
                "token_usage": usage,
                "usage_estimated": estimated,
                "latency_ms": int((monotonic() - started) * 1000),
                "reasoning_chars": len(response.message.reasoning_content or ""),
            }
        )
        if usage["total_tokens"] >= remaining or response.finish_reason == "length":
            raise _budget_error()
        if not response.message.tool_calls:
            return "completed"
        if turn == MAX_ROUNDS:
            raise _budget_error()
        exchange, proposal = yield from _tools(
            response.message, tools, trace, turn, body.active_file
        )
        if proposal:
            # The model never sees or generates the token. Only the F07 UI can confirm.
            script = (
                'root = WorkspaceResponse("工作仓补丁", "请核对差异并手动确认，尚未写入文件。", [patch])\n'
                f"patch = PatchConfirmCard({json.dumps(proposal, ensure_ascii=False)})\n"
            )
            validate_openui_and_actions(script, proposal=proposal)
            for line in script.splitlines(keepends=True):
                yield "openui_delta", {"delta": line}
            return "confirmation_required"
        exchanges.append(exchange)


def guide_events(
    body: GuideRequest,
    registry: RepoRegistry,
    memory: MemoryService,
    client: DeepSeekClient,
    store: TraceStore,
) -> Iterator[Event]:
    start = monotonic()
    trace = TraceRecord(
        feature_id="F15",
        model=redact(body.model or client.model),
        prompt_version=PROMPT_VERSION,
        input={"question": redact(body.question)},
        outcome="fail",
    )
    try:
        yield (
            "meta",
            {"trace_id": trace.trace_id, "model": trace.model, "prompt_version": PROMPT_VERSION},
        )
        reason = yield from _generate(body, registry, memory, client, trace)
        trace.outcome = "pass"
    except RepoError as exc:
        trace.error = {"code": exc.code, "message": exc.message}
    except (
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        RecursionError,
        OSError,
        sqlite3.Error,
    ):
        trace.error = {
            "code": "LLM_UPSTREAM_ERROR",
            "message": "无法完成导读，请检查模型或数据源后重试。",
        }
    finally:
        trace.latency_ms = int((monotonic() - start) * 1000)
        store.write(trace)
    if trace.error:
        yield "error", {"trace_id": trace.trace_id, **trace.error}
    else:
        yield (
            "done",
            {
                "trace_id": trace.trace_id,
                "finish_reason": reason,
                "token_usage": trace.token_usage,
                "latency_ms": trace.latency_ms,
            },
        )
