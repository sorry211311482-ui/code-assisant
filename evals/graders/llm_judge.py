"""LLM-as-a-Judge interface for open-ended core/regression evaluations.

Only used when deterministic rule grading cannot verify semantic quality
(e.g., mental model clarity or architectural explanation fidelity).
Never hardcodes API keys; reads DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL from env.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Any

from .rule_grader import GradeResult

JUDGE_VERSION = "llm_judge_v1"

DEFAULT_RUBRIC_PROMPT = """你是一位严格的代码理解质量评审员。
请根据提供的评分标准（rubric）与待评输出，仅输出严格 JSON：
{"passed": true | false, "score": 0..5, "reason": "一句话说明扣分或通过理由"}
不得输出 JSON 之外的任何文本。"""


def grade_with_llm(
    rubric: str,
    candidate_output: str,
    model: str | None = None,
) -> GradeResult:
    api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if not api_key:
        return GradeResult(
            passed=False,
            reason="NOT_CONFIGURED: 缺少环境变量 DEEPSEEK_API_KEY，无法执行 LLM Judge 评分",
            details={"judge_version": JUDGE_VERSION},
        )

    base_url = os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com").rstrip("/")
    chosen_model = model or os.environ.get("DEEPSEEK_MODEL", "deepseek-chat")
    payload = {
        "model": chosen_model,
        "temperature": 0,
        "messages": [
            {"role": "system", "content": DEFAULT_RUBRIC_PROMPT},
            {"role": "user", "content": f"## Rubric\n{rubric}\n\n## Output\n{candidate_output}"},
        ],
    }

    req = urllib.request.Request(
        f"{base_url}/v1/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        content = body["choices"][0]["message"]["content"]
        verdict = json.loads(content)
        return GradeResult(
            passed=bool(verdict.get("passed", False)),
            reason=str(verdict.get("reason", "")),
            details={
                "judge_version": JUDGE_VERSION,
                "model": chosen_model,
                "score": verdict.get("score"),
            },
        )
    except (urllib.error.URLError, KeyError, json.JSONDecodeError, TimeoutError) as exc:
        return GradeResult(
            passed=False,
            reason=f"LLM Judge 调用或解析失败: {exc}",
            details={"judge_version": JUDGE_VERSION, "model": chosen_model},
        )
