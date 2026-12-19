"""One bounded, read-only guide session per run. No cross-request conversation state."""

import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from time import monotonic

from ..security.path_guard import RepoError
from ..services.memory_service import MemoryService
from ..services.repo_registry import RepoRegistry
from ..services.trace_store import TraceRecord, TraceStore
from .context_manager import (
    OUTPUT_RESERVE,
    TOOL_BUDGET,
    conversation,
    guide_metadata,
    pack,
    redact,
    system_message,
    tool_message,
)
from .deepseek_client import AssistantMessage, Completion, DeepSeekClient
from .prompt_loader import PromptLoader
from .tools import GuideTools

PROMPT_VERSION = "code_guide_v1"
MAX_ROUNDS = 6


@dataclass
class AgentResult:
    content: str
    stop_reason: str
    trace_id: str
    model: str
    prompt_version: str
    token_usage: dict[str, int]
    rounds: int
    proposal: dict | None = field(default=None, repr=False)


def _usage(response: Completion, reserved_input: int, max_tokens: int) -> tuple[dict[str, int], bool]:
    counts = response.usage
    prompt = counts.get("prompt_tokens", 0)
    completion = counts.get("completion_tokens", 0)
    total = counts.get("total_tokens", 0)
    estimated = not total and (not prompt or "completion_tokens" not in counts)
    if estimated:
        # A provider without metering must not reset the budget each turn.
        prompt = prompt or reserved_input
        completion = completion or max_tokens
    return {
        "prompt_tokens": prompt,
        "completion_tokens": completion,
        "total_tokens": max(total, prompt + completion),
    }, estimated


def _finish(trace: TraceRecord, reason: str, rounds: int, text: str = "", proposal=None) -> AgentResult:
    if reason == "token_budget":
        trace.error = {"code": "LLM_BUDGET_EXCEEDED"}
    if reason in {"max_rounds", "token_budget"}:
        trace.outcome = "stopped"
        explanation = "已达轮数上限" if reason == "max_rounds" else "本次 token 预算不足"
        if not text:
            evidence = [
                item["summary"] + ("（节选）" if item["truncated"] else "")
                for item in trace.tool_calls
                if item["status"] == "ok"
            ]
            if evidence:
                text = "已查阅 " + "、".join(dict.fromkeys(evidence)) + "。"
            text += f"{explanation}，已停止导读。未读部分尚未验证。"
    else:
        trace.outcome = "pass"
    text = redact(text)
    trace.steps.append({"stop_reason": reason, "output": text})
    return AgentResult(
        text,
        reason,
        trace.trace_id,
        trace.model,
        trace.prompt_version,
        trace.token_usage,
        rounds,
        proposal,
    )


def _dispatch(
    message: AssistantMessage,
    tools: GuideTools,
    trace: TraceRecord,
    turn: int,
) -> tuple[list[dict], dict | None]:
    calls = message.tool_calls or []
    assistant = {"role": "assistant", "content": redact(message.content or ""), "tool_calls": []}
    if message.reasoning_content is not None:
        assistant["reasoning_content"] = redact(message.reasoning_content)
    exchange = [assistant]
    for call in calls:
        start = monotonic()
        result = tools.execute(call)
        args = {
            k: redact(v) if isinstance(v, str) else v
            for k, v in result.arguments.items()
            if k not in {"new_content", "rationale"}
        }
        error = result.data.get("error")
        if error and error["code"] in {"PATH_OUT_OF_BOUNDS", "SENSITIVE_FILE_BLOCKED"}:
            args = {}
        name = redact(call.function.name)
        call_id = redact(call.id)
        entry = {
            "round": turn,
            "id": call_id,
            "name": name,
            "arguments": args,
            "status": "error" if error else "ok",
            "error": error,
            "latency_ms": int((monotonic() - start) * 1000),
        }
        trace.tool_calls.append(entry)
        if call.function.name == "propose_workspace_patch" and not error:
            # The token goes only to the caller. Never replay the proposal to the model.
            return [], result.data
        content, summary = tool_message(result.data, TOOL_BUDGET // len(calls))
        entry.update(summary)
        assistant["tool_calls"].append(
            {
                "type": "function",
                "id": call_id,
                "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)},
            }
        )
        exchange.append({"role": "tool", "tool_call_id": call_id, "content": content})
    return exchange, None


class AgentLoop:
    """Set proposal_repo_id only for an explicit human request targeting a workspace."""

    def __init__(
        self,
        *,
        client: DeepSeekClient | None = None,
        registry: RepoRegistry | None = None,
        memory: MemoryService | None = None,
        trace_store: TraceStore | None = None,
        prompt_loader: PromptLoader | None = None,
    ):
        self.client = client or DeepSeekClient()
        self.registry = registry or RepoRegistry()
        self.memory = memory or MemoryService()
        self.trace_store = trace_store or TraceStore()
        self.prompt_loader = prompt_loader or PromptLoader()

    def run(
        self,
        question: str,
        *,
        model: str | None = None,
        active_focus: dict | None = None,
        history: Sequence[dict] = (),
        token_budget: int | None = None,
        proposal_repo_id: str | None = None,
        case_id: str | None = None,
    ) -> AgentResult:
        start = monotonic()
        model = model or self.client.model
        budget = (
            token_budget
            if token_budget is not None
            else (32_000 if model == "deepseek-reasoner" else 24_000)
        )
        trace = TraceRecord(
            feature_id="F13",
            case_id=case_id,
            model=model,
            prompt_version=PROMPT_VERSION,
            input={"question": redact(question), "token_budget": budget},
            outcome="fail",
        )
        try:
            prompt = self.prompt_loader.load(PROMPT_VERSION)
            tools = GuideTools(self.registry, self.memory, proposal_repo_id)
            definitions = tools.definitions()
            metadata = guide_metadata(self.registry, self.memory, active_focus or {})
            dialog = conversation(question, history)
            exchanges = []
            for turn in range(1, MAX_ROUNDS + 1):
                remaining = budget - trace.token_usage["total_tokens"]
                available = definitions if turn < MAX_ROUNDS else []
                system = system_message(prompt, metadata, remaining, MAX_ROUNDS - turn, proposal_repo_id)
                messages, reserved = pack([system, *dialog], exchanges, available, remaining)
                max_tokens = min(OUTPUT_RESERVE, remaining - reserved)
                if max_tokens <= 0:
                    return _finish(trace, "token_budget", turn - 1)
                sent = monotonic()
                response = self.client.complete(
                    messages, model=model, tools=available, max_tokens=max_tokens
                )
                message = response.message
                usage, estimated = _usage(response, reserved, max_tokens)
                for key, count in usage.items():
                    trace.token_usage[key] += count
                trace.steps.append(
                    {
                        "round": turn,
                        "finish_reason": response.finish_reason,
                        "token_usage": usage,
                        "usage_estimated": estimated,
                        "latency_ms": int((monotonic() - sent) * 1000),
                        "reasoning_chars": len(message.reasoning_content or ""),
                    }
                )
                text = (message.content or "") if not message.tool_calls else ""
                if usage["total_tokens"] >= remaining or response.finish_reason == "length":
                    return _finish(trace, "token_budget", turn, text)
                if turn == MAX_ROUNDS:
                    return _finish(trace, "max_rounds", turn, text)
                if not message.tool_calls:
                    return _finish(trace, "completed", turn, text)
                exchange, proposal = _dispatch(message, tools, trace, turn)
                if proposal is not None:
                    return _finish(
                        trace, "confirmation_required", turn, "补丁提案待用户确认。", proposal
                    )
                exchanges.append(exchange)
        except RepoError as exc:
            trace.error = {"code": exc.code, "message": exc.message, "hint": exc.hint}
            exc.trace_id = trace.trace_id
            raise
        except Exception:
            trace.error = {"code": "INTERNAL_ERROR"}
            raise
        finally:
            trace.latency_ms = int((monotonic() - start) * 1000)
            self.trace_store.write(trace)
