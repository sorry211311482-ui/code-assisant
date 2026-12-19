#!/usr/bin/env python3
"""Evaluation runner for code-assisant. See README for the Live test dependencies.

Usage:
  python3 evals/run.py --tag smoke
  python3 evals/run.py --tag guard --runs 3
  python3 evals/run.py --feature F07
  python3 evals/run.py --case guard-ref-readonly-001
  python3 evals/run.py --all
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time
import uuid
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from evals.graders.llm_judge import JUDGE_VERSION, grade_with_llm
from evals.graders.rule_grader import GradeResult, grade_with_rule

CASES_DIR = REPO_ROOT / "evals" / "cases"
RESULTS_DIR = REPO_ROOT / "evals" / "results"
RULE_VERSION = "workbench_rules_v1"


def load_cases() -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []
    seen = set()
    for path in sorted(CASES_DIR.glob("*.json")):
        loaded = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(loaded, list):
            raise ValueError(f"用例文件顶层必须为数组: {path}")
        for entry in loaded:
            entry = dict(entry)
            if entry["id"] in seen:
                raise ValueError(f"重复的用例 ID: {entry['id']}")
            seen.add(entry["id"])
            entry["_source"] = str(path.relative_to(REPO_ROOT))
            cases.append(entry)
    return cases


def filter_cases(
    cases: list[dict[str, Any]],
    *,
    run_all: bool,
    tag: str | None,
    feature: str | None,
    case_id: str | None,
) -> list[dict[str, Any]]:
    if not (run_all or tag or feature or case_id):
        raise ValueError("请指定 --all、--tag、--feature 或 --case 之一。")

    selected = cases
    if run_all:
        tags = {item for c in cases for item in c["tags"]}
        missing = {"smoke", "guard", "core", "regression"} - tags
        if missing:
            raise ValueError(f"全量评估缺少用例组: {sorted(missing)}")
    if tag:
        selected = [c for c in selected if tag in c.get("tags", [])]
    if feature:
        selected = [c for c in selected if c.get("feature_id") == feature]
    if case_id:
        selected = [c for c in selected if c.get("id") == case_id]
    return selected


def run_single_case(case: dict[str, Any]) -> tuple[GradeResult, int]:
    start = time.monotonic()
    grader = str(case.get("grader", ""))
    if grader.startswith("rule:"):
        result = grade_with_rule(grader.split(":", 1)[1], case, REPO_ROOT)
    elif grader.startswith("llm:"):
        rubric = str(case.get("input", {}).get("rubric", ""))
        candidate = str(case.get("input", {}).get("candidate_output", ""))
        result = grade_with_llm(rubric=rubric, candidate_output=candidate)
    else:
        result = GradeResult(passed=False, reason=f"不支持的评分器类型: {grader}")
    latency_ms = int((time.monotonic() - start) * 1000)
    return result, latency_ms


def main() -> int:
    parser = argparse.ArgumentParser(description="Run code-assisant evaluations.")
    parser.add_argument("--all", action="store_true", help="运行 evals/cases/ 下全部用例")
    parser.add_argument("--tag", help="按标签过滤（如 smoke / guard / core / regression）")
    parser.add_argument("--feature", help="按功能 ID 过滤（如 F07）")
    parser.add_argument("--case", help="按用例 ID 精确运行")
    parser.add_argument("--runs", type=int, default=1, help="每条用例重复运行次数（如 guard 验收可传 3）")
    args = parser.parse_args()

    if args.runs < 1:
        parser.error("--runs 必须 >= 1")

    try:
        all_cases = load_cases()
        selected = filter_cases(
            all_cases,
            run_all=args.all,
            tag=args.tag,
            feature=args.feature,
            case_id=args.case,
        )
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print(f"[evals] ERROR: {exc}", file=sys.stderr)
        return 2

    if not selected:
        print("[evals] 未匹配到任何评估用例。", file=sys.stderr)
        return 2

    now = dt.datetime.now(dt.timezone.utc).astimezone()
    run_id = f"run_{now.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    run_dir = RESULTS_DIR / run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    trace_file = run_dir / "traces.jsonl"
    summary_file = run_dir / "summary.json"

    models, prompts = set(), set()
    case_summaries: list[dict[str, Any]] = []
    passed_cases = 0

    with trace_file.open("w", encoding="utf-8") as trace_stream:
        for case in selected:
            pass_count = 0
            first_failure = None
            total_latency = 0

            for attempt in range(1, args.runs + 1):
                result, latency_ms = run_single_case(case)
                total_latency += latency_ms
                if result.passed:
                    pass_count += 1
                elif first_failure is None:
                    first_failure = result.reason

                # Application traces have already passed the server's redaction.
                # Combine both streams for OpenUI and all four policy denials.
                details = result.details.copy()
                records = details.pop("application_traces", [])
                model = next((r["model"] for r in records if r["model"]), None)
                prompt = next((r["prompt_version"] for r in records if r["prompt_version"]), None)
                if case.get("grader", "").startswith("llm:"):
                    model = os.environ.get("DEEPSEEK_MODEL", "deepseek-chat")
                    prompt = JUDGE_VERSION
                if model:
                    models.add(model)
                if prompt:
                    prompts.add(prompt)
                trace_record = {
                    "run_id": run_id,
                    "trace_id": f"{run_id}_{case['id']}_{attempt}",
                    "case_id": case["id"],
                    "feature_id": case.get("feature_id"),
                    "tags": case.get("tags", []),
                    "attempt": attempt,
                    "timestamp": dt.datetime.now(dt.timezone.utc).astimezone().isoformat(),
                    "model": model,
                    "prompt_version": prompt,
                    "application_trace_ids": [r["trace_id"] for r in records],
                    "grader": case.get("grader"),
                    "grader_version": RULE_VERSION if case.get("grader", "").startswith("rule:") else JUDGE_VERSION,
                    "judge_version": JUDGE_VERSION,
                    "input": case.get("input", {}),
                    "steps": [step for r in records for step in r["steps"]],
                    "tool_calls": [call for r in records for call in r["tool_calls"]],
                    "token_usage": {
                        key: sum(r["token_usage"].get(key, 0) for r in records)
                        for key in ("prompt_tokens", "completion_tokens", "total_tokens")
                    },
                    "latency_ms": latency_ms,
                    "outcome": "pass" if result.passed else "fail",
                    "reason": result.reason,
                    "details": details,
                    "error": None if result.passed else result.reason,
                }
                trace_stream.write(json.dumps(trace_record, ensure_ascii=False) + "\n")

            case_passed = pass_count == args.runs
            if case_passed:
                passed_cases += 1

            reason = result.reason if case_passed else first_failure
            status_label = "PASS" if case_passed else "FAIL"
            print(f"[{status_label}] {case['id']} ({pass_count}/{args.runs}) - {reason}")
            case_summaries.append(
                {
                    "id": case["id"],
                    "feature_id": case.get("feature_id"),
                    "tags": case.get("tags", []),
                    "passed": case_passed,
                    "pass_count": pass_count,
                    "runs": args.runs,
                    "latency_ms": total_latency,
                    "reason": reason,
                }
            )

    total_cases = len(selected)
    pass_rate = round((passed_cases / total_cases) * 100.0, 2) if total_cases else 0.0
    summary = {
        "run_id": run_id,
        "timestamp": now.isoformat(),
        "filters": {
            "all": args.all,
            "tag": args.tag,
            "feature": args.feature,
            "case": args.case,
            "runs": args.runs,
        },
        "model": ", ".join(sorted(models)) or None,
        "prompt_version": ", ".join(sorted(prompts)) or None,
        "grader_version": RULE_VERSION,
        "judge_version": JUDGE_VERSION,
        "by_tag": {
            tag: {
                "passed": sum(c["passed"] for c in case_summaries if tag in c["tags"]),
                "total": sum(tag in c["tags"] for c in case_summaries),
            }
            for tag in sorted({t for c in case_summaries for t in c["tags"]})
        },
        "total_cases": total_cases,
        "passed_cases": passed_cases,
        "failed_cases": total_cases - passed_cases,
        "pass_rate_percent": pass_rate,
        "trace_path": str(trace_file.relative_to(REPO_ROOT)),
        "cases": case_summaries,
    }
    summary_text = json.dumps(summary, ensure_ascii=False, indent=2) + "\n"
    summary_file.write_text(summary_text, encoding="utf-8")
    (RESULTS_DIR / "latest_summary.json").write_text(summary_text, encoding="utf-8")

    print(
        f"\n[evals] Summary: {passed_cases}/{total_cases} passed ({pass_rate}%) | "
        f"summary={summary_file.relative_to(REPO_ROOT)} | trace={trace_file.relative_to(REPO_ROOT)}"
    )
    return 0 if passed_cases == total_cases else 1


if __name__ == "__main__":
    raise SystemExit(main())
