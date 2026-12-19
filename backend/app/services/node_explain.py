"""A bounded, read-only model turn with a persistent per-node cache."""

import hashlib
import json
import re
from datetime import UTC, datetime
from threading import BoundedSemaphore, Lock
from weakref import WeakValueDictionary

from ..agent import DeepSeekClient, PromptLoader
from ..agent.context_manager import _block, _clip, redact
from ..analyzers.overview import module_metadata
from ..analyzers.structure import LAYERED_EXTENSIONS
from ..config import Settings
from ..db.memory_db import MemoryDB
from ..schemas.layered_map import ExplainRequest, ExplanationContent, NodeExplanation
from ..security.path_guard import RepoError
from ..security.prompt_guard import (
    check_generated_text,
    check_untrusted_text,
    mask_source_actions,
)
from .repo_registry import RepoRegistry
from .trace_store import TraceRecord

PROMPT_VERSION = "node_explain_v1"
_MAX_SOURCE = 4 * 1024 * 1024
_MAX_CONTEXT = 12_000
_MODEL_SLOTS = BoundedSemaphore(4)
_LOCKS_GUARD = Lock()
_NODE_LOCKS = WeakValueDictionary()
_PRIVATE = re.compile(r"""(?i)\b(?:authorization|(?:\w+_)?token|credential|passwd)['"]?\s*[:=].*""")


def _safe(text: str, limit: int) -> str:
    cleaned = _clip(_PRIVATE.sub("[REDACTED]", redact(text)), limit)
    check_untrusted_text(cleaned)
    return cleaned


def _context(registry: RepoRegistry, repo_id: str, body: ExplainRequest) -> tuple[str, str]:
    root = registry.get(repo_id).root_path
    guard = registry.guard
    scope = guard.resolve_scope(root, body.scope_path) if body.scope_path is not None else None
    path = guard.resolve_path(root, body.file_path)
    if path != root / body.file_path or (scope and not path.is_relative_to(scope)):
        raise RepoError("PATH_OUT_OF_BOUNDS", "入口超出作用域。", "请选择模块内的真实入口文件。")
    if not path.is_file():
        raise RepoError("FILE_NOT_FOUND", "没有找到入口文件。", "请重新读取地图。", 404)
    if path.suffix not in LAYERED_EXTENSIONS:
        raise RepoError("INVALID_ARGUMENT", "不支持此文件类型。", "请选择地图内的源码文件。", 400)
    raw = guard.read_regular(root, body.file_path, limit=_MAX_SOURCE + 1)
    if len(raw) > _MAX_SOURCE or b"\0" in raw:
        raise RepoError("INVALID_ARGUMENT", "文件过大或为二进制。", "请选择 4 MiB 以内的源码。", 400)

    metadata = {}
    if body.target_kind == "module":
        if scope is None:
            scope = path.parent
            if scope != root and scope.name == "src":
                scope = scope.parent
        metadata = module_metadata(root, scope.relative_to(root), guard)

    # Hash the whole entry so edits beyond the prompt window still invalidate.
    # Neither the key, model availability nor force_refresh affects offline hits.
    identity = [PROMPT_VERSION, body.model_dump(exclude={"force_refresh"}), metadata]
    digest = hashlib.sha256(json.dumps(identity, sort_keys=True).encode() + b"\0" + raw).hexdigest()
    # Redact before slicing so a private key cannot straddle the first line.
    lines = redact(raw.decode("utf-8-sig", errors="replace")).splitlines()
    start = body.start_line - 1
    if start >= len(lines):
        raise RepoError("INVALID_ARGUMENT", "起始行超出源码范围。", "请重新选择节点。", 400)
    context = {
        "target_kind": body.target_kind,
        "label": _safe(body.label, 512),
        "file_path": _safe(body.file_path, 1024),
        "start_line": body.start_line,
        "source": _safe(mask_source_actions("\n".join(lines[start : start + 120])[:6000]), 6000),
        "upstream": [_safe(label, 160) for label in body.upstream],
        "downstream": [_safe(label, 160) for label in body.downstream],
        **{k: _safe(v, 2000 if k == "readme" else 500) for k, v in metadata.items()},
    }
    # Escapes can expand the payload. Trim complete values, never cut JSON framing.
    block = _block(context)
    while len(block.encode()) > _MAX_CONTEXT:
        if context["upstream"] or context["downstream"]:
            max(context["upstream"], context["downstream"], key=len).pop()
        else:
            key = max(
                (k for k in context if isinstance(context[k], str)), key=lambda k: len(context[k])
            )
            context[key] = context[key][: len(context[key]) // 2]
        block = _block(context)
    return digest, block


def _answer(client: DeepSeekClient, context: str, trace: TraceRecord) -> ExplanationContent:
    if not Settings.from_env().deepseek_api_key_configured:
        raise RepoError(
            "LLM_NOT_CONFIGURED",
            "尚未配置 DeepSeek。",
            "请在后端配置环境变量 DEEPSEEK_API_KEY 后重试。",
            503,
        )
    prompt = PromptLoader().load(PROMPT_VERSION)
    if not _MODEL_SLOTS.acquire(blocking=False):
        raise RepoError("LLM_BUDGET_EXCEEDED", "同时生成的导读过多。", "请稍后再试。", 429)
    try:
        result = client.complete(
            [{"role": "system", "content": prompt.content}, {"role": "user", "content": context}],
            model=trace.model,
            response_format={"type": "json_object"},
            max_tokens=1200,
        )
    finally:
        _MODEL_SLOTS.release()
    trace.token_usage.update(result.usage)
    try:
        if result.finish_reason != "stop" or result.message.tool_calls or not result.message.content:
            raise ValueError
        answer = ExplanationContent.model_validate_json(result.message.content)
        for value in (answer.one_liner, answer.why_exists, *answer.key_concepts, *answer.reading_order):
            check_generated_text(value)
        return answer
    except (ValueError, RecursionError):
        raise RepoError(
            "LLM_UPSTREAM_ERROR", "模型未返回完整、有效的导读。", "请稍后重新生成。", 502
        ) from None


def explain_node(
    registry: RepoRegistry,
    repo_id: str,
    body: ExplainRequest,
    db: MemoryDB,
    client: DeepSeekClient,
    trace: TraceRecord,
) -> NodeExplanation:
    trace.model = client.model
    trace.prompt_version = PROMPT_VERSION
    trace.input = {
        "target_kind": body.target_kind,
        "force_refresh": body.force_refresh,
        "cached": False,
    }
    # A concurrent click must check the cache after the first write. Keep no
    # database transaction open while waiting for the model. Idle locks expire.
    with _LOCKS_GUARD:
        lock = _NODE_LOCKS.setdefault((repo_id, body.target_id), Lock())
    with lock:
        return _load_or_generate(registry, repo_id, body, db, client, trace)


def _load_or_generate(
    registry: RepoRegistry,
    repo_id: str,
    body: ExplainRequest,
    db: MemoryDB,
    client: DeepSeekClient,
    trace: TraceRecord,
) -> NodeExplanation:
    digest, context = _context(registry, repo_id, body)
    if not body.force_refresh:
        previous = db.explanations(repo_id, [body.target_id]).get(body.target_id)
        if previous and previous.content_hash == digest:
            trace.input["cached"] = True
            trace.model = previous.model
            return previous

    answer = _answer(client, context, trace)
    item = NodeExplanation(
        repo_id=repo_id,
        target_id=body.target_id,
        target_kind=body.target_kind,
        label=body.label,
        file_path=body.file_path,
        content_hash=digest,
        model=trace.model,
        prompt_version=PROMPT_VERSION,
        updated_at=datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
        cached=False,
        **answer.model_dump(),
    )
    db.save_explanation(item)
    return item
