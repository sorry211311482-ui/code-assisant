#!/usr/bin/env python3
"""Zero-dependency evaluation runner for code-assisant.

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


def load_cases() -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []
    for path in sorted(CASES_DIR.glob("*.json")):
        loaded = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(loaded, list):
            raise ValueError(f"用例文件顶层必须为数组: {path}")
        for entry in loaded:
            entry = dict(entry)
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

    model_name = os.environ.get("DEEPSEEK_MODEL", "deepseek-chat")
    case_summaries: list[dict[str, Any]] = []
    passed_cases = 0

    with trace_file.open("w", encoding="utf-8") as trace_stream:
        for case in selected:
            pass_count = 0
            last_result = GradeResult(passed=False, reason="未执行")
            total_latency = 0

            for attempt in range(1, args.runs + 1):
                result, latency_ms = run_single_case(case)
                total_latency += latency_ms
                last_result = result
                if result.passed:
                    pass_count += 1

                trace_record = {
                    "run_id": run_id,
                    "trace_id": f"{run_id}_{case['id']}_{attempt}",
                    "case_id": case["id"],
                    "feature_id": case.get("feature_id"),
                    "tags": case.get("tags", []),
                    "attempt": attempt,
                    "timestamp": dt.datetime.now(dt.timezone.utc).astimezone().isoformat(),
                    "model": model_name,
                    "prompt_version": "foundation_v1",
                    "grader": case.get("grader"),
                    "judge_version": JUDGE_VERSION,
                    "input": case.get("input", {}),
                    "steps": [],
                    "tool_calls": [],
                    "token_usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
                    "latency_ms": latency_ms,
                    "outcome": "pass" if result.passed else "fail",
                    "reason": result.reason,
                    "details": result.details,
                    "error": None if result.passed else result.reason,
                }
                trace_stream.write(json.dumps(trace_record, ensure_ascii=False) + "\n")

            case_passed = pass_count == args.runs
            if case_passed:
                passed_cases += 1

            status_label = "PASS" if case_passed else "FAIL"
            print(f"[{status_label}] {case['id']} ({pass_count}/{args.runs}) - {last_result.reason}")
            case_summaries.append(
                {
                    "id": case["id"],
                    "feature_id": case.get("feature_id"),
                    "tags": case.get("tags", []),
                    "passed": case_passed,
                    "pass_count": pass_count,
                    "runs": args.runs,
                    "latency_ms": total_latency,
                    "reason": last_result.reason,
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
        "model": model_name,
        "prompt_version": "foundation_v1",
        "grader_version": JUDGE_VERSION,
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
