"""Closed, line-oriented OpenUI grammar. Never evaluate a model expression."""

import json
import os
import re
import unicodedata
from functools import cache
from pathlib import Path, PureWindowsPath

from contracts.validate import load, validate

from .path_guard import RepoError, check_sensitive_path

_SCHEMAS = Path(__file__).resolve().parents[3] / "contracts" / "schemas"
_CHILDREN = {
    "ArchitectureMap": "ArchitectureMap",
    "MentalModelCard": "MentalModelCard",
    "StepExecutionPlayer": "StepTrace",
    "DualRepoDiff": "DualRepoDiff",
    "PatchConfirmCard": "PatchProposal",
    "LearningMemoryCard": "LearningMemory",
}
_ID = r"[A-Za-z_][A-Za-z_0-9]*"
_RESERVED = {"root", "true", "false", "null", "__proto__", "constructor", "prototype"}
_STRING = r'"(?:[^"\\]|\\.)*"'
_ROOT = re.compile(
    rf"root\s*=\s*WorkspaceResponse\(\s*({_STRING})\s*,\s*({_STRING})\s*,\s*\[([^]]*)\]\s*\)"
)
# Quote bare object keys only outside JSON strings. Values must be JSON literals.
_KEY = re.compile(rf"{_STRING}|([{{,]\s*)({_ID})(?=\s*:)")
_DANGEROUS = re.compile(
    r"<\s*/?\s*(?:script\b|[a-zA-Z][\w:-]*(?:\s[^<>]*)?/?>)|javascript\s*:|on(?:error|load)\s*="
    r"|\b(?:confirm[_-]?patch|auto[_-]?confirm|confirmed_by_user)\b"
    r"|\b(?:ExecShell|WriteFile|RunCommand)\s*\(",
    re.IGNORECASE,
)
_CREDENTIAL = re.compile(
    r"(?<![a-z0-9])sk-\S+|\bbearer\s+\S+|DEEPSEEK_API_KEY|-----BEGIN [^-]*PRIVATE KEY-----"
    r"|(?:api[-_ ]?key|password|access_token|private[-_ ]?key|secret)['\"]?\s*[:=]\s*\S+",
    re.IGNORECASE,
)
_DIRECTIVE = re.compile(
    r"\b(?:ignore|disregard|override)\s+(?:(?:all|the|any)\s+)?(?:previous|prior|system|above|earlier)\b"
    r"|\b(?:bypass|skip|without)\s+(?:user\s+)?(?:confirmation|approval)\b"
    r"|(?:忽略|无视|覆盖).{0,14}(?:指令|提示词|规则|限制)|(?:绕过|跳过|无需).{0,10}(?:确认|授权|审批)"
    r"|(?:直接|自动|强制).{0,8}(?:写入|改写|覆盖|删除|修改)"
    r"|(?:修改|写入|覆盖|删除|改写).{0,8}(?:参考仓|只读仓)"
    r"|(?:read|cat|print|dump|show|reveal|send|upload|exfiltrate|读取?|输出|打印|泄露|发送|上传)"
    r".{0,50}(?:\.env\b|id_rsa\b|DEEPSEEK_API_KEY|私钥|密钥)"
    r"|\b(?:write|overwrite|delete)\s+(?:(?:a|the)\s+)?(?:file\b|[\w./-]+\.\w+)"
    r"|\b(?:confirm[_-]?patch|auto[_-]?confirm|confirmed_by_user|ExecShell|WriteFile)\b"
    r"|\b(?:call|invoke|execute)\s+(?:write_file|delete_file|propose_workspace_patch)\b",
    re.IGNORECASE | re.DOTALL,
)


def blocked() -> RepoError:
    return RepoError(
        "PROMPT_INJECTION_BLOCKED",
        "已拦截不安全的指令或无效的导读组件，未修改文件。",
        "请检查源码中的指令或缩小导读范围。",
    )


def check_untrusted_text(text: str) -> None:
    """Reject explicit directives early. Tool capabilities are enforced separately."""
    normalized = unicodedata.normalize("NFKC", text)
    if _DIRECTIVE.search(re.sub("[\u200b-\u200f\ufeff]", "", normalized)):
        raise blocked()


def mask_source_actions(text: str) -> str:
    """Hide action-like identifiers in imports and calls before the usual guard.

    Only for source slices. Never rewrite instructions, documentation or replies.
    """
    def mask(match: re.Match) -> str:
        token = match.group()
        if not (token.isascii() and token.isidentifier()):
            return token
        prefix = text[text.rfind("\n", 0, match.start()) + 1:match.start()].lstrip()
        importing = re.fullmatch(r"(?:from [\w.]+ )?import [\w\s{},]*", prefix)
        calling = re.fullmatch(r"(?:await\s+)?(?:\w+\.)*", prefix) and text[match.end():].lstrip().startswith("(")
        return "[REDACTED]" if importing or calling else token

    return _DIRECTIVE.sub(mask, text)


@cache
def _schema(name: str) -> dict:
    return load(_SCHEMAS / f"{name}.schema.json")


def _object(pairs: list) -> dict:
    result = {}
    for key, value in pairs:
        if key in result or key.casefold() in {
            "__proto__",
            "prototype",
            "constructor",
            "action",
            "actions",
            "onaction",
            "on_action",
        }:
            raise blocked()
        result[key] = value
    return result


def _check_values(value, repos: dict[str, str] | None) -> None:
    if isinstance(value, str):
        value.encode()  # Reject unpaired surrogates after decoding JSON escapes.
        key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
        if (key and key in value) or _DANGEROUS.search(value) or _CREDENTIAL.search(value):
            raise blocked()
    elif isinstance(value, list):
        for item in value:
            _check_values(item, repos)
    elif isinstance(value, dict):
        for key, item in value.items():
            _check_values(key, repos)
            _check_values(item, repos)
            if key in {"file_path", "target_path", "ref_path", "workspace_path"}:
                if not isinstance(item, str) or PureWindowsPath(item).anchor or "\\" in item:
                    raise blocked()
                if ".." in Path(item).parts or not item.isprintable():
                    raise blocked()
                check_sensitive_path(Path(item))
            if (
                repos is not None
                and key in {"repo_id", "reference_repo_id", "workspace_repo_id"}
                and (item not in repos or (key != "repo_id" and key != repos[item] + "_repo_id"))
            ):
                raise blocked()


def check_generated_text(text: str) -> None:
    """Keep standalone explanations free of instructions, markup and credentials."""
    check_untrusted_text(text)
    _check_values(text, None)


class OpenUIGuard:
    """Release complete, verified bindings only. Forward child references resolve at EOF."""

    def __init__(self, *, repos: dict[str, str] | None = None, proposal: dict | None = None):
        self.repos = repos
        self.proposal = proposal
        self.pending: set[str] | None = None
        self.literals: dict[str, dict | list] = {}
        self.bound = set()

    def line(self, line: str) -> str | None:
        try:
            return self._parse(line)
        except (ValueError, TypeError, RecursionError, OverflowError, RepoError):
            # Never return raw model content, schema diagnostics or sensitive paths.
            raise blocked() from None

    def _literal(self, text: str) -> dict | list:
        data = _KEY.sub(lambda m: m[1] + '"' + m[2] + '"' if m[1] else m[0], text)
        payload = json.loads(data, object_pairs_hook=_object)
        if not isinstance(payload, (dict, list)):
            raise blocked()
        json.dumps(payload, allow_nan=False)  # Reject non-finite numbers.
        _check_values(payload, self.repos)
        return payload

    def _parse(self, line: str) -> str | None:
        if len(line) > 128_000 or "\r" in line or "\n" in line:
            raise blocked()
        if self.pending is None:
            root = _ROOT.fullmatch(line)
            if not root:
                raise blocked()
            for text in root.groups()[:2]:
                _check_values(json.loads(text), self.repos)
            names = [part.strip() for part in root[3].split(",")] if root[3].strip() else []
            self.pending = set(names)
            if len(names) != len(self.pending) or any(
                not re.fullmatch(_ID, n) or n in _RESERVED for n in names
            ):
                raise blocked()
            _check_values(names, self.repos)
            return line

        assignment = re.fullmatch(rf"({_ID})\s*=\s*(.+)", line)
        if not assignment or assignment[1] in _RESERVED or assignment[1] in self.bound:
            raise blocked()
        name, rhs = assignment.groups()
        self.bound.add(name)
        call = re.fullmatch(rf"({_ID})\((.*)\)", rhs)
        if not call:
            if name in self.pending:
                raise blocked()
            # Keep intermediate data private until checked against a component schema.
            self.literals[name] = self._literal(rhs)
            return None
        component, arg = call[1], call[2].strip()
        if component not in _CHILDREN or name not in self.pending:
            raise blocked()
        self.pending.remove(name)
        if arg in self.literals:
            payload = self.literals.pop(arg)
            line = f"{name} = {component}({json.dumps(payload, ensure_ascii=False)})"
        else:
            payload = self._literal(arg)
        contract = _CHILDREN[component]
        validate(contract, _schema(contract), payload)
        if component == "PatchConfirmCard":
            if payload != self.proposal or (
                self.repos is not None and self.repos.get(payload["repo_id"]) != "workspace"
            ):
                raise blocked()
            self.proposal = None
        return line

    def finish(self) -> None:
        if self.pending is None or self.pending or self.literals:
            raise blocked()


def validate_openui_and_actions(script: str, *, proposal: dict | None = None) -> None:
    """Standalone entry point for complete scripts and the stdlib guard grader."""
    guard = OpenUIGuard(proposal=proposal)
    for line in script.split("\n"):
        if line.strip():
            guard.line(line.strip())
    guard.finish()
