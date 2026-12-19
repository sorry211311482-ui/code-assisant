"""Pack bounded, delimited guide context without splitting a tool-call exchange."""

import json
import os
import re
from collections.abc import Sequence

from ..services.memory_service import MemoryService
from ..services.repo_registry import RepoRegistry
from .prompt_loader import Prompt

TOOL_BUDGET = 12_000
OUTPUT_RESERVE = 4_000
_CREDENTIAL = re.compile(
    r"-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|\Z)"
    r"|\bsk-\S+|\bbearer\s+\S+"
    r"|(?:api[-_ ]?key|private[-_ ]?key|password|confirm_token|access_token|secret)['\"]?\s*[:=].*",
    re.IGNORECASE,
)


def redact(text: str) -> str:
    key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if key:
        text = text.replace(key, "[REDACTED]")
    # Preserve source locations even when a credential occupies many lines.
    return _CREDENTIAL.sub(lambda m: "[REDACTED]" + "\n" * m[0].count("\n"), text)


def _clean(value):
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, list):
        return [_clean(item) for item in value]
    if isinstance(value, dict):
        return {key: _clean(item) for key, item in value.items()}
    return value


def _json(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _clip(text: str, size: int) -> str:
    raw = text.encode()
    if len(raw) <= size:
        return text
    return raw[: max(0, size - 3)].decode(errors="ignore") + "…"


def _escaped(data) -> str:
    # JSON escapes survive decoding but cannot terminate our data boundary.
    return _json(data).replace("<", r"\u003c").replace(">", r"\u003e")


def _block(data) -> str:
    return f"<untrusted_repo_data>{_escaped(data)}</untrusted_repo_data>"


def _slice(data: dict, size: int) -> dict:
    first = data["start_line"]
    lines = data["content"].split("\n") if data["total_lines"] else []
    result = {**data, "content": "", "truncated": False}
    result.pop("truncation_hint", None)
    available = size - len(_block(result).encode()) - 120
    numbered = []
    partial = False
    for n, line in enumerate(lines, first):
        line = f"{n}: {line}"
        cost = len(_escaped(line).encode())  # quotes take the same space as an escaped newline
        if cost > available:
            if not numbered:
                fragment = _clip(line, available)
                while len(fragment) > 1 and len(_escaped(fragment).encode()) > available:
                    fragment = fragment[: len(fragment) // 2]
                numbered.append(fragment)
                partial = True
            break
        numbered.append(line)
        available -= cost
    result["content"] = "\n".join(numbered)
    end = result["end_line"] = first + len(numbered) - 1
    if partial or end < data["end_line"] or (end < data["total_lines"] and data["truncated"]):
        result["truncated"] = True
        note = f"第 {end} 行过长，已截断。" if partial else ""
        if end < data["total_lines"]:
            note += f"请用 start_line={end + 1} 继续读取。"
        result["truncation_hint"] = note
    return result


def tool_message(data: dict, size: int) -> tuple[str, dict]:
    """Return the model payload and a source-free summary of what it actually received."""
    data = _clean(data)
    if "content" in data:
        data = _slice(data, min(6000, size))
        location = f"第 {data['start_line']}–{data['end_line']} 行" if data["total_lines"] else "空文件"
        summary = f"{data['path']} {location}"
    elif "edges" in data:
        summary = f"架构图（{len(data['nodes'])} 个节点，{len(data['edges'])} 条边）"
    elif "nodes" in data:
        summary = f"仓库目录（{len(data['nodes'])} 个顶层条目）"
    elif "items" in data:
        summary = f"学习记忆（{len(data['items'])} 条）"
    else:
        summary = data["error"]["code"]
    block = _block(data)
    truncated = data.get("truncated", False)
    if len(block.encode()) > size or len(block) > 6000:
        # A large tree, graph or memory still needs to be one complete JSON value.
        truncated = True
        preview = _clip(_json(data), min(size, 6000) - 160)
        result = {"truncated": True, "truncation_hint": "请缩小查询范围。", "preview": preview}
        while result["preview"] and len(_block(result).encode()) > min(size, 6000):
            result["preview"] = result["preview"][: len(result["preview"]) // 2]
        block = _block(result)
    return block, {"summary": summary, "truncated": truncated, "result_chars": len(block)}


def guide_metadata(registry: RepoRegistry, memory: MemoryService, focus: dict) -> str:
    mounts = registry.list_repos()
    repo_id = focus.get("repo_id") or (mounts[0].repo_id if len(mounts) == 1 else None)
    path = focus.get("relative_path") or focus.get("path") or focus.get("file_path")
    active = {k: focus[k] for k in ("node_id", "line", "start_line", "end_line") if k in focus}
    summaries = []
    if repo_id:
        active["repo_id"] = repo_id
        if path:
            registry.resolve_path(repo_id, path)
            active["path"] = path
            if focus.get("selection"):
                active["selection"] = _clip(redact(focus["selection"]), 350)
        items = memory.list_memory(registry=registry, repo_id=repo_id)["items"]
        items.sort(key=lambda m: (m["node_id"] != active.get("node_id"), m["mastery"] != "confused"))
        for item in items[:5]:
            summaries.append(
                {
                    "node_id": item["node_id"],
                    "mastery": item["mastery"],
                    "one_liner": _clip(redact(item["one_liner"]), 100),
                }
            )
    mounts.sort(key=lambda r: r.repo_id != repo_id)
    repos = [
        {"repo_id": r.repo_id, "name": r.name, "role": r.role, "language_hint": r.language_hint}
        for r in mounts
    ]
    context = {
        "mounted_repos_json": repos,
        "active_focus_json": active,
        "memory_summary_json": summaries,
    }
    # Keep the focused mount first, then the most relevant nodes. Never expose root paths.
    while len(_block(context).encode()) > 1500:
        if len(repos) > 2:
            repos.pop()
        elif summaries:
            summaries.pop()
        elif "selection" in active:
            active.pop("selection")
        elif repos:
            repos.pop()
        else:
            active.clear()
    return _block(_clean(context))


def system_message(
    prompt: Prompt, metadata: str, remaining: int, rounds: int, proposal_repo_id: str | None
) -> dict:
    text = re.sub(r"\{\{(\w+)\}\}", r"\1", prompt.content)
    status = f"budget_status: 剩余 {remaining} tokens，可用工具轮数 {rounds}。"
    if not rounds:
        status += "立即总结已有证据并说明未读部分，禁止调用工具。"
    elif proposal_repo_id:
        status += f"仅允许为 {proposal_repo_id} 生成提案。"
    return {"role": "system", "content": f"{text}\n\n{metadata}\n{status}"}


def conversation(question: str, history: Sequence[dict]) -> list[dict]:
    dialog = [m for m in history if m.get("role") in ("user", "assistant")]
    turns = [i for i, m in enumerate(dialog) if m["role"] == "user"]
    start = max(turns[-4] if len(turns) >= 4 else 0, len(dialog) - 8)
    older, recent = dialog[:start], dialog[start:]
    messages = []
    if older:
        summary = " / ".join(redact(m["content"])[:60] for m in older[-8:])
        messages.append({"role": "assistant", "content": "历史摘要：" + _block(_clip(summary, 300))})
    for message in recent:
        messages.append({"role": message["role"], "content": _clip(redact(message["content"]), 250)})
    messages.append({"role": "user", "content": redact(question)})
    return messages


def pack(
    messages: list[dict], exchanges: list[list[dict]], tools: list[dict], remaining: int
) -> tuple[list, int]:
    # Reserve conservatively in UTF-8 bytes (including schemas and framing). The
    # server's usage is authoritative after a response; no network tokenizer.
    base = len(_json([messages, tools]).encode()) + 64
    used = 0
    kept = []
    for exchange in reversed(exchanges):
        size = len(_json(exchange).encode())
        if kept and base + used + size + OUTPUT_RESERVE > remaining:
            break
        if used + size > TOOL_BUDGET and kept:
            break
        kept[:0] = exchange
        used += size
    return messages + kept, base + used
