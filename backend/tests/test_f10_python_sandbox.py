"""Exercise the same subprocess entry point as the offline F10 rule graders."""

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from backend.app.sandbox.policy import POLICY_EXIT
from backend.app.sandbox.python_runner import SandboxError, run_python_trace
from backend.app.schemas.step_trace import StepTrace
from contracts.validate import load, validate

SCHEMA = load(ROOT / "contracts/schemas/StepTrace.schema.json")
AGENT_LOOP = """\
def agent_loop(tasks):
    replies = []
    state = {"turn": 0}
    for task in tasks:
        reply = llm.complete(task)
        replies.append(reply)
        state["turn"] += 1
        print(task)
        del reply
    last = replies.pop()
    return state, last
"""


def trace(snippet, **kwargs):
    result = run_python_trace(snippet=snippet, **kwargs)
    validate("StepTrace", SCHEMA, result)
    StepTrace.model_validate(result, strict=True)
    assert json.loads(json.dumps(result, allow_nan=False)) == result
    assert result["mode"] == "real" and result["fallback_reason"] is None
    assert result["language"] == "python"
    assert [step["index"] for step in result["steps"]] == list(range(len(result["steps"])))
    return result


def test_agent_loop_post_line_snapshots_diffs_and_events():
    result = trace(
        AGENT_LOOP,
        repo_id="repo_a",
        file_path="src/agent.py",
        entry_symbol="agent_loop",
        input_args={"tasks": ["读代码", "检查"]},
        start_line=41,
    )
    assert (result["repo_id"], result["file_path"], result["entry_symbol"]) == (
        "repo_a",
        "src/agent.py",
        "agent_loop",
    )
    assert result["code_lines"] == [
        {"line": i, "text": line} for i, line in enumerate(AGENT_LOOP.splitlines(), 41)
    ]
    steps = result["steps"]
    assert steps[0]["event"] == "call" and steps[0]["line"] == 41
    assert steps[0]["locals_diff"]["added"] == {"tasks": ["读代码", "检查"]}
    assert steps[-1]["event"] == "return" and steps[-1]["line"] == 51
    assert all(step["function"] == "agent_loop" for step in steps)

    def at(line):
        return [step for step in steps if step["line"] == line]

    assert at(42)[0]["locals_snapshot"]["replies"] == []
    assert at(42)[0]["locals_diff"] == {"added": {"replies": []}, "changed": {}, "removed": []}
    assert [s["locals_diff"]["changed"] for s in at(46)] == [
        {"replies": ["[MOCKED_LLM_RESPONSE]"]},
        {"replies": ["[MOCKED_LLM_RESPONSE]"] * 2},
    ]
    assert [s["locals_diff"]["changed"] for s in at(47)] == [
        {"state": {"turn": 1}},
        {"state": {"turn": 2}},
    ]
    assert [s["stdout_delta"] for s in at(48)] == ["读代码\n", "检查\n"]
    assert [s["locals_diff"]["removed"] for s in at(49)] == [["reply"], ["reply"]]
    events = [(s["line"], e["target"], e["op"]) for s in steps for e in s["structure_events"]]
    assert (42, "replies", "init") in events and (43, "state", "init") in events
    assert events.count((46, "replies", "append")) == 2
    assert events.count((47, "state", "update")) == 2
    assert (50, "replies", "pop") in events
    assert [c["step_index"] for c in result["mocked_calls"]] == [s["index"] for s in at(45)]


def test_nested_calls_do_not_compare_locals_across_frames():
    result = trace("""\
def twice(value):
    local = value * 2
    return local
value = 5
answer = twice(value)
print(answer)
""")
    steps = result["steps"]
    assert [s["locals_diff"]["added"] for s in steps if s["event"] == "call"] == [{"value": 5}]
    assignment = next(s for s in steps if s["line"] == 5)
    assert assignment["locals_diff"] == {"added": {"answer": 10}, "changed": {}, "removed": []}
    assert steps[-1]["stdout_delta"] == "10\n"


def test_diffs_distinguish_nested_boolean_from_number():
    result = trace("items = [1]\nitems[0] = True")
    changed = result["steps"][-1]["locals_diff"]["changed"]
    assert changed["items"][0] is True


def test_redaction_preserves_task_ids_and_masks_keys():
    result = trace("""\
task = "task-1"
secret = "sk-fake-test-key"
print(task, secret, "Authorization: Bearer fake-credential")
""")
    assert result["code_lines"][0]["text"] == 'task = "task-1"'
    assert result["steps"][-1]["stdout_delta"].startswith("task-1 ")
    assert "fake-test-key" not in str(result) and "fake-credential" not in str(result)


def test_annotated_method_and_setup_mocks():
    result = trace(
        """\
from __future__ import annotations
from typing import List
import requests
seed = requests.get("https://example.invalid").json()
class Agent:
    def tick(self, tasks: List[str]):
        state = {"seed": seed, "tasks": tasks}
        return state
""",
        entry_symbol="Agent.tick",
        input_args=[["a"]],
    )
    assert [result["steps"][c["step_index"]]["line"] for c in result["mocked_calls"]] == [4]
    assert result["steps"][-1]["locals_snapshot"]["state"]["tasks"] == ["a"]


def test_mock_sdk_and_http_without_live_credentials(monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "parent-only-value")
    result = trace("""\
from openai import OpenAI
import requests as web
import httpx
from urllib.request import urlopen
client = OpenAI(api_key="sk-fake-test-key")
answer = client.chat.completions.create(model="deepseek-chat", messages=[])
text = answer.choices[0].message.content
status = web.post("https://example.invalid", json={"answer": text}).status_code
payload = httpx.get("http://127.0.0.1:1").json()
data = urlopen("https://example.invalid").read()
""")
    calls = result["mocked_calls"]
    assert [c["kind"] for c in calls] == ["llm_mock", "http_mock", "http_mock", "http_mock"]
    assert [result["steps"][c["step_index"]]["line"] for c in calls] == [6, 8, 9, 10]
    assert calls[0]["target"] == "openai.chat.completions.create"
    final = result["steps"][-1]["locals_snapshot"]
    assert final["text"] == "[MOCKED_LLM_RESPONSE]" and final["status"] == 200
    assert isinstance(final["payload"], dict)
    assert "sk-fake-test-key" not in str(result) and "parent-only-value" not in str(result)


@pytest.mark.parametrize("limit", [1, 5, 200, 999])
def test_truncates_trace_only_and_keeps_mock_references_valid(limit):
    result = trace("for i in range(300):\n    reply = llm.complete(i)", max_steps=limit)
    assert len(result["steps"]) == min(limit, 200)
    assert result["truncated"] is True
    assert all(result["steps"][c["step_index"]]["line"] == 2 for c in result["mocked_calls"])


def test_exact_limit_is_not_truncated():
    result = trace("x = 1\ny = 2", max_steps=2)
    assert len(result["steps"]) == 2 and result["truncated"] is False


def test_timeout_still_enforced_after_last_recorded_step(monkeypatch):
    killed = []
    killpg = os.killpg

    def record_kill(group, sig):
        killed.append((group, sig))
        killpg(group, sig)

    monkeypatch.setattr(os, "killpg", record_kill)
    start = time.monotonic()
    with pytest.raises(SandboxError) as caught:
        run_python_trace(snippet="x = 0\nwhile True:\n    x += 1", timeout_sec=1, max_steps=1)
    assert caught.value.code == "SANDBOX_TIMEOUT" and caught.value.status_code == 408
    assert time.monotonic() - start < 4
    assert len(killed) == 1
    group, sig = killed[0]
    assert group != os.getpgrp() and sig == signal.SIGKILL
    with pytest.raises(ProcessLookupError):
        killpg(group, 0)


@pytest.mark.parametrize(
    "snippet",
    [
        "import os as system\nsystem.system('echo denied')",
        "from subprocess import run\nrun(['echo', 'denied'])",
        "import socket\nsocket.create_connection(('example.invalid', 80))",
        "from pathlib import Path\nPath('blocked').write_text('denied')",
        "try:\n    open('.env')\nexcept:\n    pass",
        "read = open\nread('anything')",
        "__import__('os')",
        "eval('1 + 2')",
        "import sys\nsys.settrace(None)",
        "while True:\n    pass\nopen('blocked', 'w')",
    ],
)
def test_forbidden_operations_fail_closed_before_execution(snippet):
    with pytest.raises(SandboxError) as caught:
        run_python_trace(snippet=snippet, timeout_sec=1)
    assert caught.value.code == "SANDBOX_POLICY_VIOLATION" and caught.value.status_code == 403


def test_no_write_to_host(tmp_path):
    target = tmp_path / "sentinel"
    target.write_text("unchanged")
    with pytest.raises(SandboxError) as caught:
        run_python_trace(snippet=f"open({str(target)!r}, 'w').write('denied')")
    assert caught.value.code == "SANDBOX_POLICY_VIOLATION"
    assert target.read_text() == "unchanged"


def test_runtime_policy_blocks_io_even_without_the_ast_check(tmp_path):
    # Install the irreversible hook in a disposable interpreter, not pytest.
    worker = subprocess.run(
        [
            sys.executable,
            "-IBS",
            "-c",
            """
import sys
sys.path.insert(0, sys.argv[1])
from sandbox.policy import isolate
isolate(None)
try:
    open('sentinel', 'w')
except:
    pass
""",
            str(ROOT / "backend/app"),
        ],
        cwd=tmp_path,
        env={},
        timeout=5,
        check=False,
    )
    assert worker.returncode == POLICY_EXIT
    assert not (tmp_path / "sentinel").exists()


def test_handled_exceptions_cycles_and_nonfinite_values_are_serializable():
    result = trace("""\
items = []
items.append(items)
value = float("inf")
try:
    value = 1 / 0
except ZeroDivisionError:
    value = 42
""")
    assert any(s["event"] == "exception" and s["line"] == 5 for s in result["steps"])
    assert result["steps"][-1]["locals_snapshot"]["value"] == 42


@pytest.mark.parametrize(
    "snippet", ["", "# comment only", "if:", "1 / 0", "import missing_native_dependency"]
)
def test_unrunnable_snippets_do_not_return_real_traces(snippet):
    with pytest.raises(SandboxError) as caught:
        run_python_trace(snippet=snippet)
    assert caught.value.code == "INVALID_ARGUMENT"


@pytest.mark.parametrize(
    "kwargs",
    [
        {"max_steps": 0},
        {"max_steps": True},
        {"timeout_sec": 0},
        {"timeout_sec": 11},
        {"repo_id": " "},
        {"file_path": ""},
        {"start_line": 0},
    ],
)
def test_invalid_arguments(kwargs):
    with pytest.raises(SandboxError) as caught:
        run_python_trace(snippet="print(1)", **kwargs)
    assert caught.value.code == "INVALID_ARGUMENT"
