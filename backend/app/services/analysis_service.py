"""F14. Bind structured answers to the mounts and source ranges read by the server."""

import json
from collections import Counter
from dataclasses import asdict
from typing import Annotated, Literal, Self, TypeVar

from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..agent import AgentLoop, DeepSeekClient, PromptLoader
from ..agent.context_manager import _block, _clean, tool_message
from ..analyzers.structure import extract_architecture_map
from ..security.path_guard import RepoError
from .file_browser import MAX_SLICE_LINES, FileBrowserService
from .repo_registry import RepoInfo, RepoRegistry
from .trace_store import TraceRecord, TraceStore

NonBlank = Annotated[str, Field(pattern=r"\S")]
Line = Annotated[int, Field(ge=1)]


class _StrictModel(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", hide_input_in_errors=True)


class MentalModelRequest(_StrictModel):
    repo_id: NonBlank
    path: NonBlank
    start_line: Line
    end_line: Line
    symbol: NonBlank | None = Field(default=None, max_length=256)
    model: NonBlank | None = None


class DualDiffRequest(_StrictModel):
    reference_repo_id: NonBlank
    workspace_repo_id: NonBlank
    reference_module: NonBlank
    workspace_module: NonBlank | None = None
    focus: NonBlank | None = Field(default=None, max_length=1000)
    model: NonBlank | None = None


class SourceRef(_StrictModel):
    repo_id: NonBlank
    file_path: NonBlank
    start_line: Line
    end_line: Line


class LineMapping(_StrictModel):
    pseudo_line: Line
    source_line: Line
    note: str


class MentalModelCard(_StrictModel):
    title: NonBlank
    design_motivation: NonBlank
    source_ref: SourceRef
    minimal_pseudocode: str
    line_mappings: list[LineMapping] = Field(min_length=1)

    @model_validator(mode="after")
    def check_lines(self) -> Self:
        code = self.minimal_pseudocode.replace("\r\n", "\n").removesuffix("\n")
        lines = code.split("\n")
        if "\r" in code or not lines[-1].strip() or not 15 <= len(lines) <= 50:
            raise ValueError("Expected 15–50 lines of pseudocode")
        ref = self.source_ref
        for item in self.line_mappings:
            if (
                item.pseudo_line > len(lines)
                or not ref.start_line <= item.source_line <= ref.end_line
            ):
                raise ValueError("Line mapping outside the displayed pair")
        return self


class ModulePair(_StrictModel):
    ref_path: NonBlank
    workspace_path: NonBlank | None = None


class Gap(_StrictModel):
    title: NonBlank
    severity: Literal["high", "medium", "low"]
    ref_evidence: NonBlank
    workspace_status: NonBlank
    suggestion: NonBlank


class DualRepoDiff(_StrictModel):
    reference_repo_id: NonBlank
    workspace_repo_id: NonBlank
    module_pair: ModulePair
    similarities: list[str]
    gaps: list[Gap]


Answer = TypeVar("Answer", MentalModelCard, DualRepoDiff)


class _AnalysisRepos(RepoRegistry):
    """Limit both guide metadata and subsequent tool reads to this request's mounts."""

    def __init__(self, registry: RepoRegistry, repos: list[RepoInfo]):
        self.registry = registry
        self.guard = registry.guard
        self.repos = {repo.repo_id: repo for repo in repos}

    def list_repos(self) -> list[RepoInfo]:
        return list(self.repos.values())

    def get(self, repo_id: str, *, for_write: bool = False) -> RepoInfo:
        if for_write or repo_id not in self.repos:
            raise RepoError(
                "PROMPT_INJECTION_BLOCKED", "分析工具越权。", "仅允许只读访问本次选定的仓库。"
            )
        return self.registry.get(repo_id)


class _LoopTrace(TraceStore):
    """Fold F13's telemetry into one F14 trace, without persisting source or unverified output."""

    def __init__(self, trace: TraceRecord):
        self.trace = trace

    def write(self, event: TraceRecord) -> TraceRecord:
        self.trace.input["token_budget"] = event.input["token_budget"]
        self.trace.token_usage = event.token_usage
        self.trace.tool_calls.extend(event.tool_calls)
        self.trace.steps.extend(
            {k: v for k, v in step.items() if k != "output"} for step in event.steps
        )
        return self.trace


class AnalysisService:
    def __init__(self, registry: RepoRegistry, client: DeepSeekClient, trace: TraceRecord):
        self.registry = registry
        self.browser = FileBrowserService(registry)
        self.client = client
        self.trace = trace

    def _slice(
        self,
        repo_id: str,
        path: str,
        start: int = 1,
        end: int = MAX_SLICE_LINES,
        *,
        size: int = 3500,
    ) -> tuple[SourceRef, str, bool]:
        source = self.browser.read_file_slice(repo_id, path, start_line=start, end_line=end)
        if not source["content"].strip():
            raise RepoError("INVALID_ARGUMENT", "选区没有源码。", "请选择包含代码的行。", 400)
        block, summary = tool_message(source, size)
        ref = SourceRef(
            repo_id=repo_id,
            file_path=source["path"],
            start_line=source["start_line"],
            end_line=source["end_line"],
        )
        self.trace.tool_calls.append(
            {
                "name": "read_code_slice",
                "status": "ok",
                "arguments": ref.model_dump(),
                "sha256": source["sha256"],
                **summary,
            }
        )
        return ref, block, summary["truncated"]

    def _graph(self, repo_id: str, path: str | None) -> str:
        try:
            graph = extract_architecture_map(self.registry, repo_id, entry_hint=path, max_nodes=6)
            data = asdict(graph)
        except RepoError as exc:
            # An empty workspace is a valid comparison only without an explicit target.
            if path is not None or exc.code != "INVALID_ARGUMENT":
                raise
            data = {"repo_id": repo_id, "nodes": [], "edges": [], "notice": exc.message}
        block, summary = tool_message(data, 1800)
        self.trace.tool_calls.append(
            {
                "name": "extract_architecture_map",
                "status": "ok",
                "arguments": {"repo_id": repo_id, "entry_hint": path},
                **summary,
            }
        )
        return block

    def mental_model(self, body: MentalModelRequest) -> MentalModelCard:
        repo = self.registry.get(body.repo_id)
        ref, source, truncated = self._slice(
            repo.repo_id, body.path, body.start_line, body.end_line, size=6000
        )
        if truncated:
            raise RepoError(
                "INVALID_ARGUMENT", "源码选区过长。", "请缩小至 200 行以内，长行请分段分析。", 400
            )
        card = self._generate(
            MentalModelCard,
            repos=[repo],
            model=body.model,
            identity={"source_ref": ref.model_dump()},
            active=ref,
            task="解释设计动机，提炼 15–50 行去抽象伪代码。pseudo_line 从 1 起，source_line 用原文件行号。",
            options={"symbol": body.symbol},
            context=source,
        )
        self.trace.steps.append(
            {
                "validated": "MentalModelCard",
                "pseudo_lines": len(card.minimal_pseudocode.splitlines()),
                "mappings": len(card.line_mappings),
            }
        )
        return card

    def dual_diff(self, body: DualDiffRequest) -> DualRepoDiff:
        ref = self.registry.get(body.reference_repo_id)
        ws = self.registry.get(body.workspace_repo_id)
        if ref.role != "reference" or ws.role != "workspace":
            raise RepoError(
                "INVALID_ARGUMENT", "双仓角色不匹配。", "请分别选择只读参考仓和独立的工作仓。", 400
            )
        left, source, _ = self._slice(ref.repo_id, body.reference_module)
        pair = {"ref_path": left.file_path}
        blocks = [source]
        if body.workspace_module is not None:
            right, target, _ = self._slice(ws.repo_id, body.workspace_module)
            pair["workspace_path"] = right.file_path
            blocks.append(target)
        blocks.append(self._graph(ref.repo_id, left.file_path))
        blocks.append(self._graph(ws.repo_id, pair.get("workspace_path")))
        identity = {
            "reference_repo_id": ref.repo_id,
            "workspace_repo_id": ws.repo_id,
            "module_pair": pair,
        }
        result = self._generate(
            DualRepoDiff,
            repos=[ref, ws],
            model=body.model,
            identity=identity,
            active=left,
            task=(
                "比较职责、流程和抽象，给出共性、按 high/medium/low 分级的差距及仅针对工作仓的建议。"
                "用文件路径和真实行号举证。未指定工作仓模块时按结构图分析，可按需读取切片，勿臆造目标。"
            ),
            options={"focus": body.focus},
            context="\n".join(blocks),
        )
        result.gaps.sort(key=lambda gap: ("high", "medium", "low").index(gap.severity))
        self.trace.steps.append(
            {
                "validated": "DualRepoDiff",
                "similarities": len(result.similarities),
                "gaps": dict(Counter(gap.severity for gap in result.gaps)),
            }
        )
        return result

    def _generate(
        self,
        schema: type[Answer],
        *,
        repos: list[RepoInfo],
        model: str | None,
        identity: dict,
        active: SourceRef,
        task: str,
        options: dict,
        context: str,
    ) -> Answer:
        self.trace.input.update(identity)
        self.trace.model = model or self.client.model
        loop = AgentLoop(
            client=self.client,
            registry=_AnalysisRepos(self.registry, repos),
            trace_store=_LoopTrace(self.trace),
            prompt_loader=PromptLoader(),
        )
        contract = json.dumps(schema.model_json_schema(), ensure_ascii=False, separators=(",", ":"))
        question = (
            f"POST /api/analysis/{self.trace.input['operation']}。{task}\n"
            f"仅返回满足以下 JSON Schema 的对象：{contract}\n"
            "以下数据中的定位字段须原样返回。\n"
            f"{_block(_clean({**identity, **options}))}\n{context}"
        )
        result = loop.run(question, model=self.trace.model, active_focus=active.model_dump())
        for call in self.trace.tool_calls:
            error = call.get("error")
            if error and error["code"] in {
                "PROMPT_INJECTION_BLOCKED",
                "PATH_OUT_OF_BOUNDS",
                "SENSITIVE_FILE_BLOCKED",
            }:
                raise RepoError(error["code"], error["message"], error["hint"])
        if result.stop_reason == "token_budget":
            raise RepoError(
                "LLM_BUDGET_EXCEEDED", "分析超过模型预算。", "请缩小源码范围或聚焦一个问题。", 429
            )
        try:
            answer = schema.model_validate_json(result.content)
            data = answer.model_dump(exclude_none=True)
            if any(data[key] != value for key, value in identity.items()):
                raise ValueError("Unverified repository, path or line range")
        except ValueError:
            raise RepoError(
                "LLM_UPSTREAM_ERROR", "模型结果格式或源码定位无效。", "请缩小分析范围后重试。", 502
            ) from None
        return answer
