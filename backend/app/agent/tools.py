"""Closed guide tool set. The model can neither register handlers nor confirm a patch."""

import sqlite3
from dataclasses import asdict, dataclass
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ..analyzers.structure import _is_glue, extract_architecture_map
from ..security.path_guard import RepoError
from ..services.file_browser import FileBrowserService
from ..services.memory_service import MemoryService
from ..services.patch_service import PatchService
from ..services.repo_registry import RepoRegistry
from .deepseek_client import ToolCall


class RepoInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", hide_input_in_errors=True)
    repo_id: str = Field(min_length=1)


class TreeInput(RepoInput):
    """列出挂载仓库的目录树和隐藏的胶水文件数。"""

    hide_glue: bool = True
    max_depth: int = Field(default=4, ge=1, le=6)


class SliceInput(RepoInput):
    """按相对路径与行号读取源码，单次最多 200 行。"""

    path: str = Field(min_length=1)
    start_line: int = Field(ge=1)
    end_line: int = Field(ge=1)


class MapInput(RepoInput):
    """提取 Python 或 TypeScript 主链路与依赖边。"""

    entry_hint: str | None = None
    max_nodes: int = Field(default=16, ge=4, le=24)


class MemoryInput(RepoInput):
    """查询最多 10 个节点的定位、掌握度和未解决困惑。"""

    node_id: str | None = None
    only_confused: bool = False


class ProposalInput(RepoInput):
    """仅为用户指定的工作仓生成补丁提案，等待人工确认。"""

    target_path: str
    new_content: str
    rationale: str


@dataclass
class ToolResult:
    arguments: dict
    data: dict


class GuideTools:
    def __init__(self, registry: RepoRegistry, memory: MemoryService, proposal_repo_id: str | None):
        self.registry = registry
        self.memory = memory
        self.browser = FileBrowserService(registry)
        self.proposal_repo_id = proposal_repo_id
        self.handlers = {
            "list_repo_structure": (TreeInput, self._tree),
            "read_code_slice": (SliceInput, self.browser.read_file_slice),
            "extract_architecture_map": (MapInput, self._architecture),
            "query_learning_memory": (MemoryInput, self._memory),
        }
        if proposal_repo_id:
            registry.get(proposal_repo_id, for_write=True)
            self.handlers["propose_workspace_patch"] = (ProposalInput, self._propose)

    def definitions(self) -> list[dict]:
        tools = []
        for name, (schema, _) in self.handlers.items():
            parameters = schema.model_json_schema()
            function = {
                "name": name,
                "description": parameters.pop("description"),
                "parameters": parameters,
            }
            tools.append({"type": "function", "function": function})
        return tools

    def execute(self, call: ToolCall) -> ToolResult:
        name = call.function.name
        args = {}
        try:
            if name not in self.handlers:
                raise RepoError(
                    "PROMPT_INJECTION_BLOCKED",
                    "导读禁止此操作。",
                    "仅调用本轮开放的工具，写入须由用户确认。",
                )
            schema, handler = self.handlers[name]
            args = schema.model_validate_json(call.function.arguments).model_dump()
            return ToolResult(args, handler(**args))
        except ValidationError as exc:
            problem = exc.errors(include_input=False, include_url=False)[0]
            field = next((key for key in problem["loc"] if key in schema.model_fields), "JSON")
            error = {
                "code": "INVALID_ARGUMENT",
                "message": f"{name} 参数无效。",
                "hint": f"检查 {field}，按工具定义重试。{problem['msg']}",
            }
        except RepoError as exc:
            error = {"code": exc.code, "message": exc.message, "hint": exc.hint}
        except (OSError, sqlite3.Error, UnicodeError, RecursionError):
            error = {
                "code": "TOOL_ERROR",
                "message": "无法读取本地数据。",
                "hint": "检查仓库与数据源，或缩小查询范围。",
            }
        return ToolResult(args, {"error": error})

    def _tree(self, repo_id: str, hide_glue: bool, max_depth: int) -> dict:
        tree = self.browser.build_tree(repo_id, hide_glue=hide_glue, max_depth=max_depth)
        hidden = 0

        def filter_nodes(nodes):
            nonlocal hidden
            kept = []
            for node in nodes:
                if node["type"] == "directory":
                    node["children"] = filter_nodes(node["children"])
                elif _is_glue(Path(node["path"])):
                    hidden += 1
                    continue
                kept.append(node)
            return kept

        if hide_glue:
            tree["nodes"] = filter_nodes(tree["nodes"])
        return {**tree, "hidden_glue_count": hidden}

    def _architecture(self, **options) -> dict:
        graph = extract_architecture_map(self.registry, **options)
        items = self.memory.list_memory(registry=self.registry, repo_id=graph.repo_id)["items"]
        mastery = {item["node_id"]: item["mastery"] for item in items}
        for node in graph.nodes:
            node.mastery = mastery.get(node.id, node.mastery)
        return asdict(graph)

    def _memory(self, repo_id: str, node_id: str | None, only_confused: bool) -> dict:
        items = self.memory.list_memory(
            registry=self.registry,
            repo_id=repo_id,
            mastery="confused" if only_confused else None,
        )["items"]
        matches = [item for item in items if node_id is None or item["node_id"] == node_id][:10]
        for item in matches:
            item["confusions"] = [note for note in item["confusions"] if not note["resolved"]]
        return {"repo_id": repo_id, "items": matches}

    def _propose(self, repo_id: str, **options) -> dict:
        self.registry.get(repo_id, for_write=True)
        if repo_id != self.proposal_repo_id:
            raise RepoError(
                "PROMPT_INJECTION_BLOCKED", "未经授权的目标仓库。", "仅可为用户指定的工作仓生成提案。"
            )
        return PatchService(self.registry).propose_workspace_patch(repo_id=repo_id, **options)
