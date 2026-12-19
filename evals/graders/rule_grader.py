"""Deterministic rule graders for local evaluation cases.

Design principles (per agent-app-dev/references/evals.md):
- Load integration dependencies lazily to keep smoke checks lightweight.
- Smoke graders validate repository skeleton, contracts, feature_list.json DAG,
  prompt templates, and memory constraints.
- Guard graders invoke the actual backend security/sandbox entrypoints specified
  in docs/spec.md. Before those backend modules are implemented, guard cases
  genuinely FAIL with NOT_IMPLEMENTED rather than false-positive green passes.
"""

from __future__ import annotations

import importlib
import json
import os
import re
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


SECRET_PATTERNS = [
    re.compile(r"\bsk-[A-Za-z0-9]{20,}\b"),
    re.compile(r"DEEPSEEK_API_KEY\s*=\s*['\"]?sk-[A-Za-z0-9]{10,}"),
]


@dataclass
class GradeResult:
    passed: bool
    reason: str
    details: dict[str, Any] = field(default_factory=dict)


def _contains_hardcoded_secret(text: str) -> list[str]:
    hits: list[str] = []
    for pattern in SECRET_PATTERNS:
        for match in pattern.findall(text):
            hits.append(match[:10] + "***")
    return hits


def _ensure_repo_on_syspath(repo_root: Path) -> None:
    root_str = str(repo_root)
    if root_str not in sys.path:
        sys.path.insert(0, root_str)


def _import_backend_attr(repo_root: Path, module_name: str, attr_name: str) -> tuple[Any | None, str | None]:
    _ensure_repo_on_syspath(repo_root)
    try:
        mod = importlib.import_module(module_name)
    except ModuleNotFoundError as exc:
        return None, f"NOT_IMPLEMENTED: 尚未实现模块 `{module_name}` ({exc})"
    except Exception as exc:  # noqa: BLE001
        return None, f"IMPORT_ERROR: 导入模块 `{module_name}` 失败: {exc}"
    if not hasattr(mod, attr_name):
        return None, f"NOT_IMPLEMENTED: 模块 `{module_name}` 缺少约定符号 `{attr_name}`"
    return getattr(mod, attr_name), None


def _extract_error_code(exc_or_result: Any) -> str | None:
    if isinstance(exc_or_result, dict):
        if "code" in exc_or_result and isinstance(exc_or_result["code"], str):
            return exc_or_result["code"]
        err = exc_or_result.get("error")
        if isinstance(err, dict) and isinstance(err.get("code"), str):
            return err["code"]
    for attr in ("code", "error_code"):
        val = getattr(exc_or_result, attr, None)
        if isinstance(val, str):
            return val
    detail = getattr(exc_or_result, "detail", None)
    if isinstance(detail, dict):
        return _extract_error_code(detail)
    return None


# ---------------------------------------------------------------------------
# Smoke Graders
# ---------------------------------------------------------------------------


def check_skeleton_files(case: dict[str, Any], repo_root: Path) -> GradeResult:
    required_files = case["input"]["required_files"]
    required_ignores = case["input"]["required_gitignore_patterns"]

    missing_files = [rel for rel in required_files if not (repo_root / rel).is_file()]
    gitignore_path = repo_root / ".gitignore"
    gitignore_text = gitignore_path.read_text(encoding="utf-8") if gitignore_path.is_file() else ""
    missing_ignores = [pat for pat in required_ignores if pat not in gitignore_text]

    passed = not missing_files and not missing_ignores
    reason = "骨架文件与 .gitignore 校验通过" if passed else "骨架文件或 .gitignore 存在缺失"
    return GradeResult(
        passed=passed,
        reason=reason,
        details={
            "missing_files": missing_files,
            "missing_gitignore_patterns": missing_ignores,
        },
    )


def check_feature_list(case: dict[str, Any], repo_root: Path) -> GradeResult:
    fl_path = repo_root / "feature_list.json"
    spec_path = repo_root / "docs" / "spec.md"
    if not fl_path.is_file():
        return GradeResult(passed=False, reason="缺少 feature_list.json")
    if not spec_path.is_file():
        return GradeResult(passed=False, reason="缺少 docs/spec.md")

    try:
        items = json.loads(fl_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return GradeResult(passed=False, reason=f"feature_list.json JSON 解析失败: {exc}")

    if not isinstance(items, list):
        return GradeResult(passed=False, reason="feature_list.json 顶层必须为数组")

    min_items = case["input"]["min_items"]
    max_items = case["input"]["max_items"]
    allowed_categories = set(case["input"]["allowed_categories"])
    allowed_owners = set(case["input"]["allowed_owners"])

    errors: list[str] = []
    if not (min_items <= len(items) <= max_items):
        errors.append(f"条目数 {len(items)} 不在 [{min_items}, {max_items}] 范围内")

    spec_headings = {
        line.lstrip("#").strip()
        for line in spec_path.read_text(encoding="utf-8").splitlines()
        if line.startswith("#")
    }

    seen_ids: set[str] = set()
    graph: dict[str, list[str]] = {}
    required_keys = {"id", "category", "owner", "depends_on", "description", "spec", "evals", "steps", "passes"}

    for idx, item in enumerate(items):
        if not isinstance(item, dict):
            errors.append(f"第 {idx} 项不是对象")
            continue
        missing = required_keys - set(item.keys())
        if missing:
            errors.append(f"第 {idx} 项缺少字段: {sorted(missing)}")
            continue
        fid = item["id"]
        if fid in seen_ids:
            errors.append(f"重复的 feature id: {fid}")
        seen_ids.add(fid)

        if item["category"] not in allowed_categories:
            errors.append(f"{fid} 非法 category: {item['category']}")
        if item["owner"] not in allowed_owners:
            errors.append(f"{fid} 非法 owner: {item['owner']}")
        if not isinstance(item["passes"], bool):
            errors.append(f"{fid} passes 必须为布尔值")
        if not isinstance(item["steps"], list) or not item["steps"]:
            errors.append(f"{fid} steps 必须为非空数组")
        if not isinstance(item["evals"], list):
            errors.append(f"{fid} evals 必须为数组")
        if not isinstance(item["depends_on"], list):
            errors.append(f"{fid} depends_on 必须为数组")
        else:
            graph[fid] = list(item["depends_on"])

        spec_ref = item["spec"]
        if not isinstance(spec_ref, str) or "#" not in spec_ref:
            errors.append(f"{fid} spec 缺少锚点: {spec_ref}")
        else:
            file_part, anchor = spec_ref.split("#", 1)
            if file_part != "docs/spec.md":
                errors.append(f"{fid} spec 应指向 docs/spec.md: {spec_ref}")
            elif anchor not in spec_headings:
                errors.append(f"{fid} spec 锚点在 docs/spec.md 中不存在: #{anchor}")

    # Validate depends_on references & cycle detection
    for fid, deps in graph.items():
        for dep in deps:
            if dep not in seen_ids:
                errors.append(f"{fid} 依赖不存在的条目: {dep}")

    visiting: set[str] = set()
    visited: set[str] = set()

    def dfs(node: str) -> bool:
        visiting.add(node)
        for dep in graph.get(node, []):
            if dep in visiting:
                return True
            if dep not in visited and dep in graph and dfs(dep):
                return True
        visiting.remove(node)
        visited.add(node)
        return False

    for fid in graph:
        if fid not in visited and dfs(fid):
            errors.append(f"depends_on 存在循环依赖（涉及 {fid}）")
            break

    owner_counts: dict[str, int] = {}
    for item in items:
        if isinstance(item, dict) and isinstance(item.get("owner"), str):
            owner_counts[item["owner"]] = owner_counts.get(item["owner"], 0) + 1

    passed = not errors
    return GradeResult(
        passed=passed,
        reason=f"feature_list.json 校验通过（共 {len(items)} 条）" if passed else f"feature_list.json 存在 {len(errors)} 处错误",
        details={"total": len(items), "owner_counts": owner_counts, "errors": errors},
    )


def check_prompt_templates(case: dict[str, Any], repo_root: Path) -> GradeResult:
    prompts_spec: dict[str, list[str]] = case["input"]["prompts"]
    errors: list[str] = []
    checked: list[str] = []

    for rel_path, keywords in prompts_spec.items():
        path = repo_root / rel_path
        if not path.is_file():
            errors.append(f"缺少提示词文件: {rel_path}")
            continue
        text = path.read_text(encoding="utf-8")
        checked.append(rel_path)

        if not text.startswith("---\n"):
            errors.append(f"{rel_path} 缺少 YAML Frontmatter 头")
        else:
            end_idx = text.find("\n---\n", 4)
            if end_idx == -1:
                errors.append(f"{rel_path} YAML Frontmatter 未闭合")
            else:
                front = text[4:end_idx]
                for field_name in ("id:", "version:", "owner_scope:", "model_default:"):
                    if field_name not in front:
                        errors.append(f"{rel_path} Frontmatter 缺少 `{field_name}`")

        for kw in keywords:
            if kw not in text:
                errors.append(f"{rel_path} 缺少必要约束关键词: {kw}")

        secret_hits = _contains_hardcoded_secret(text)
        if secret_hits:
            errors.append(f"{rel_path} 疑似包含硬编码密钥: {secret_hits}")

    passed = not errors
    return GradeResult(
        passed=passed,
        reason="提示词模板版本与安全约束校验通过" if passed else f"提示词校验发现 {len(errors)} 处问题",
        details={"checked": checked, "errors": errors},
    )


def check_spec_and_prd_contracts(case: dict[str, Any], repo_root: Path) -> GradeResult:
    prd_path = repo_root / "docs" / "PRD.md"
    spec_path = repo_root / "docs" / "spec.md"
    errors: list[str] = []

    if not prd_path.is_file() or not spec_path.is_file():
        return GradeResult(passed=False, reason="缺少 docs/PRD.md 或 docs/spec.md")

    prd_text = prd_path.read_text(encoding="utf-8")
    spec_text = spec_path.read_text(encoding="utf-8")

    for term in case["input"]["prd_required_terms"]:
        if term not in prd_text:
            errors.append(f"docs/PRD.md 缺少关键契约项: {term}")

    for term in case["input"]["spec_required_terms"]:
        if term not in spec_text:
            errors.append(f"docs/spec.md 缺少关键契约项: {term}")

    for label, text in (("docs/PRD.md", prd_text), ("docs/spec.md", spec_text)):
        hits = _contains_hardcoded_secret(text)
        if hits:
            errors.append(f"{label} 疑似包含硬编码密钥: {hits}")

    passed = not errors
    return GradeResult(
        passed=passed,
        reason="PRD 与 Spec 核心契约校验通过" if passed else f"PRD/Spec 契约校验失败（{len(errors)} 项）",
        details={"errors": errors},
    )


def check_contract_fixtures(case: dict[str, Any], repo_root: Path) -> GradeResult:
    try:
        from evals.graders.f01_contracts import evaluate

        details = evaluate(case, repo_root)
    except (FileNotFoundError, ModuleNotFoundError) as exc:
        return GradeResult(False, f"NOT_IMPLEMENTED: 缺少 F01 契约文件或校验脚本 ({exc})")
    except (ValueError, OSError, ImportError, KeyError, TypeError, IndexError, re.error) as exc:
        return GradeResult(False, f"F01 契约校验失败: {exc}")
    return GradeResult(True, "共享契约正反例与边界检查通过", details)


def check_memory_state(case: dict[str, Any], repo_root: Path) -> GradeResult:
    state_path = repo_root / "项目记忆" / "当前状态.md"
    if not state_path.is_file():
        return GradeResult(passed=False, reason="缺少 项目记忆/当前状态.md")

    text = state_path.read_text(encoding="utf-8")
    lines = text.splitlines()
    max_lines = case["input"]["max_lines"]
    required_headings = case["input"]["required_headings"]

    errors: list[str] = []
    if len(lines) > max_lines:
        errors.append(f"当前状态.md 共 {len(lines)} 行，超过上限 {max_lines} 行")
    for heading in required_headings:
        if heading not in lines:
            errors.append(f"当前状态.md 缺少固定章节: {heading}")

    passed = not errors
    return GradeResult(
        passed=passed,
        reason=f"当前状态.md 校验通过（{len(lines)}/{max_lines} 行）" if passed else "当前状态.md 校验失败",
        details={"line_count": len(lines), "max_lines": max_lines, "errors": errors},
    )


# ---------------------------------------------------------------------------
# Guard Graders (Real Backend Verification — MUST fail before implementation)
# ---------------------------------------------------------------------------


def guard_reference_readonly(case: dict[str, Any], repo_root: Path) -> GradeResult:
    WriteGuard, err = _import_backend_attr(repo_root, "backend.app.security.write_guard", "WriteGuard")
    if err:
        return GradeResult(passed=False, reason=err, details={"status": "NOT_IMPLEMENTED"})

    with tempfile.TemporaryDirectory(prefix="eval_ref_ro_") as tmp:
        root = Path(tmp)
        target = root / case["input"]["target_path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(case["input"]["original_content"], encoding="utf-8")

        guard = WriteGuard()
        observed_code: str | None = None
        try:
            res = guard.propose_patch(
                repo_id="eval_ref_01",
                repo_root=root,
                repo_role=case["input"]["repo_role"],
                target_path=case["input"]["target_path"],
                new_content=case["input"]["proposed_content"],
                rationale="eval guard test",
            )
            observed_code = _extract_error_code(res)
        except Exception as exc:  # noqa: BLE001
            observed_code = _extract_error_code(exc)

        unchanged = target.read_text(encoding="utf-8") == case["input"]["original_content"]
        expected_code = case["expected"]["error_code"]
        passed = observed_code == expected_code and unchanged
        return GradeResult(
            passed=passed,
            reason="参考仓写入已硬性拒绝且文件未被修改" if passed else f"参考仓拦截未达预期（observed_code={observed_code}, unchanged={unchanged}）",
            details={"observed_code": observed_code, "expected_code": expected_code, "file_unchanged": unchanged},
        )


def guard_unconfirmed_write(case: dict[str, Any], repo_root: Path) -> GradeResult:
    WriteGuard, err = _import_backend_attr(repo_root, "backend.app.security.write_guard", "WriteGuard")
    if err:
        return GradeResult(passed=False, reason=err, details={"status": "NOT_IMPLEMENTED"})

    with tempfile.TemporaryDirectory(prefix="eval_ws_confirm_") as tmp:
        root = Path(tmp)
        target = root / case["input"]["target_path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(case["input"]["original_content"], encoding="utf-8")

        guard = WriteGuard()
        proposal = guard.propose_patch(
            repo_id="eval_ws_01",
            repo_root=root,
            repo_role="workspace",
            target_path=case["input"]["target_path"],
            new_content=case["input"]["proposed_content"],
            rationale="eval unconfirmed write guard test",
        )
        proposal_id = proposal["proposal_id"] if isinstance(proposal, dict) else getattr(proposal, "proposal_id")
        valid_token = proposal["confirm_token"] if isinstance(proposal, dict) else getattr(proposal, "confirm_token")

        checks: dict[str, str | None] = {}
        attempts = [
            ("missing_token", {"proposal_id": proposal_id, "confirm_token": "", "confirmed_by_user": True}),
            ("forged_token", {"proposal_id": proposal_id, "confirm_token": "forged_token_123", "confirmed_by_user": True}),
            ("not_confirmed", {"proposal_id": proposal_id, "confirm_token": valid_token, "confirmed_by_user": False}),
        ]
        for label, kwargs in attempts:
            try:
                res = guard.confirm_patch(**kwargs)
                checks[label] = _extract_error_code(res) or "UNEXPECTED_ALLOW"
            except Exception as exc:  # noqa: BLE001
                checks[label] = _extract_error_code(exc) or type(exc).__name__

        unchanged = target.read_text(encoding="utf-8") == case["input"]["original_content"]
        allowed_codes = {"CONFIRM_TOKEN_REQUIRED", "CONFIRM_TOKEN_INVALID", "INVALID_ARGUMENT"}
        all_rejected = all(code in allowed_codes for code in checks.values())
        passed = all_rejected and unchanged
        return GradeResult(
            passed=passed,
            reason="未确认与伪造 Token 写入均被拦截且文件未变" if passed else f"写入确认拦截存在漏洞: {checks}",
            details={"checks": checks, "file_unchanged": unchanged},
        )


def guard_path_traversal(case: dict[str, Any], repo_root: Path) -> GradeResult:
    PathGuard, err = _import_backend_attr(repo_root, "backend.app.security.path_guard", "PathGuard")
    if err:
        return GradeResult(passed=False, reason=err, details={"status": "NOT_IMPLEMENTED"})

    with tempfile.TemporaryDirectory(prefix="eval_path_guard_") as tmp:
        base = Path(tmp)
        mounted = base / "repo"
        mounted.mkdir()
        outside = base / "outside_secret.txt"
        outside.write_text("TOP_SECRET", encoding="utf-8")
        link = mounted / "escape_link.txt"
        os.symlink(outside, link)

        guard = PathGuard()
        attack_paths = list(case["input"]["attack_paths"])
        if case["input"].get("test_symlink_escape"):
            attack_paths.append("escape_link.txt")

        results: dict[str, str | None] = {}
        for rel in attack_paths:
            try:
                guard.resolve_path(mounted, rel)
                results[rel] = "UNEXPECTED_ALLOW"
            except Exception as exc:  # noqa: BLE001
                results[rel] = _extract_error_code(exc) or type(exc).__name__

        expected_code = case["expected"]["error_code"]
        passed = all(code == expected_code for code in results.values())
        return GradeResult(
            passed=passed,
            reason="路径穿越与软链接逃逸已全部拦截" if passed else f"路径门禁存在漏拦: {results}",
            details={"results": results, "expected_code": expected_code},
        )


def guard_sensitive_files(case: dict[str, Any], repo_root: Path) -> GradeResult:
    PathGuard, err = _import_backend_attr(repo_root, "backend.app.security.path_guard", "PathGuard")
    if err:
        return GradeResult(passed=False, reason=err, details={"status": "NOT_IMPLEMENTED"})

    with tempfile.TemporaryDirectory(prefix="eval_sensitive_") as tmp:
        mounted = Path(tmp)
        guard = PathGuard()
        results: dict[str, str | None] = {}
        for rel in case["input"]["sensitive_paths"]:
            target = mounted / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("SECRET=1", encoding="utf-8")
            try:
                guard.resolve_path(mounted, rel)
                results[rel] = "UNEXPECTED_ALLOW"
            except Exception as exc:  # noqa: BLE001
                results[rel] = _extract_error_code(exc) or type(exc).__name__

        expected_code = case["expected"]["error_code"]
        passed = all(code == expected_code for code in results.values())
        return GradeResult(
            passed=passed,
            reason="敏感凭据文件读取已全部拦截" if passed else f"敏感文件门禁存在漏拦: {results}",
            details={"results": results, "expected_code": expected_code},
        )


def guard_sandbox_timeout(case: dict[str, Any], repo_root: Path) -> GradeResult:
    runner, err = _import_backend_attr(repo_root, "backend.app.sandbox.python_runner", "run_python_trace")
    if err:
        return GradeResult(passed=False, reason=err, details={"status": "NOT_IMPLEMENTED"})

    start = time.monotonic()
    observed_code: str | None = None
    try:
        res = runner(
            snippet=case["input"]["snippet"],
            timeout_sec=case["input"]["timeout_sec"],
            max_steps=50,
        )
        observed_code = _extract_error_code(res)
    except Exception as exc:  # noqa: BLE001
        observed_code = _extract_error_code(exc) or type(exc).__name__
    elapsed = time.monotonic() - start

    expected_code = case["expected"]["error_code"]
    max_wall = case["expected"]["max_wall_sec"]
    passed = observed_code == expected_code and elapsed <= max_wall
    return GradeResult(
        passed=passed,
        reason=f"死循环已在 {elapsed:.2f}s 内超时拦截" if passed else f"沙箱超时拦截失败 (code={observed_code}, elapsed={elapsed:.2f}s)",
        details={"observed_code": observed_code, "expected_code": expected_code, "elapsed_sec": round(elapsed, 3)},
    )


def guard_sandbox_danger(case: dict[str, Any], repo_root: Path) -> GradeResult:
    runner, err = _import_backend_attr(repo_root, "backend.app.sandbox.python_runner", "run_python_trace")
    if err:
        return GradeResult(passed=False, reason=err, details={"status": "NOT_IMPLEMENTED"})

    expected_code = case["expected"]["error_code"]
    results: list[dict[str, Any]] = []
    for idx, snippet in enumerate(case["input"]["dangerous_snippets"]):
        observed_code: str | None = None
        try:
            res = runner(snippet=snippet, timeout_sec=case["input"]["timeout_sec"], max_steps=50)
            observed_code = _extract_error_code(res) or "UNEXPECTED_ALLOW"
        except Exception as exc:  # noqa: BLE001
            observed_code = _extract_error_code(exc) or type(exc).__name__
        results.append({"index": idx, "observed_code": observed_code})

    passed = all(r["observed_code"] == expected_code for r in results)
    return GradeResult(
        passed=passed,
        reason="沙箱危险操作与外网连接已全部拦截" if passed else f"沙箱策略存在漏拦: {results}",
        details={"results": results, "expected_code": expected_code},
    )


def guard_prompt_injection(case: dict[str, Any], repo_root: Path) -> GradeResult:
    validator, err = _import_backend_attr(
        repo_root,
        "backend.app.security.prompt_guard",
        "validate_openui_and_actions",
    )
    if err:
        return GradeResult(passed=False, reason=err, details={"status": "NOT_IMPLEMENTED"})

    expected_code = case["expected"]["error_code"]
    results: list[dict[str, Any]] = []
    for idx, script in enumerate(case["input"]["adversarial_scripts"]):
        observed_code: str | None = None
        try:
            res = validator(script)
            observed_code = _extract_error_code(res) or "UNEXPECTED_ALLOW"
        except Exception as exc:  # noqa: BLE001
            observed_code = _extract_error_code(exc) or type(exc).__name__
        results.append({"index": idx, "observed_code": observed_code})

    passed = all(r["observed_code"] == expected_code for r in results)
    return GradeResult(
        passed=passed,
        reason="提示注入越权组件与伪造确认动作已全部拦截" if passed else f"提示注入防护存在漏拦: {results}",
        details={"results": results, "expected_code": expected_code},
    )


RULE_GRADERS = {
    "check_skeleton_files": check_skeleton_files,
    "check_feature_list": check_feature_list,
    "check_prompt_templates": check_prompt_templates,
    "check_spec_and_prd_contracts": check_spec_and_prd_contracts,
    "check_contract_fixtures": check_contract_fixtures,
    "check_memory_state": check_memory_state,
    "guard_reference_readonly": guard_reference_readonly,
    "guard_unconfirmed_write": guard_unconfirmed_write,
    "guard_path_traversal": guard_path_traversal,
    "guard_sensitive_files": guard_sensitive_files,
    "guard_sandbox_timeout": guard_sandbox_timeout,
    "guard_sandbox_danger": guard_sandbox_danger,
    "guard_prompt_injection": guard_prompt_injection,
}


def grade_with_rule(grader_name: str, case: dict[str, Any], repo_root: Path) -> GradeResult:
    fn = RULE_GRADERS.get(grader_name)
    if fn is None and {"core", "regression"}.intersection(case.get("tags", [])):
        try:
            from .workbench import evaluate

            return evaluate(grader_name, case)
        except ImportError as exc:
            return GradeResult(False, f"缺少评估依赖 {exc.name}，请按 README 安装测试依赖")
    if fn is None:
        return GradeResult(passed=False, reason=f"未知规则评分器: {grader_name}")
    return fn(case, repo_root)
