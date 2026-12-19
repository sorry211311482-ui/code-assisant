"""F11 exercises the real Node subprocess, including its security boundary."""

import json
import os
import signal
import socket
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from backend.app.sandbox import run_ts_trace
from backend.app.sandbox.python_runner import SandboxError
from backend.app.schemas.step_trace import StepTrace
from contracts.validate import load, validate

SCHEMA = load(ROOT / "contracts/schemas/StepTrace.schema.json")
AGENT = """\
interface State { turn: number }
export async function agentLoop(tasks: string[]): Promise<string[]> {
  const replies: string[] = [];
  const state: State = { turn: 0 };
  for (const task of tasks) {
    const reply = await llm.complete(task);
    replies.push(reply);
    state.turn++;
    console.log(task, state.turn);
  }
  const last = replies.pop();
  return replies;
}
"""


def trace(snippet, **kwargs):
    result = run_ts_trace(snippet, **kwargs)
    validate("StepTrace", SCHEMA, result)
    StepTrace.model_validate(result, strict=True)
    assert json.loads(json.dumps(result, allow_nan=False)) == result
    assert result["mode"] == "real" and result["fallback_reason"] is None
    assert [s["index"] for s in result["steps"]] == list(range(len(result["steps"])))
    return result


def test_ts_agent_loop_tracks_post_statement_snapshots_and_block_scope():
    result = trace(
        AGENT,
        repo_id="repo_a",
        file_path="src/agent.ts",
        entry_symbol="agentLoop",
        input_args={"tasks": ["读代码", "检查"]},
        start_line=41,
    )
    assert (result["language"], result["repo_id"], result["file_path"], result["entry_symbol"]) == (
        "typescript", "repo_a", "src/agent.ts", "agentLoop",
    )
    assert result["code_lines"] == [
        {"line": i, "text": line} for i, line in enumerate(AGENT.splitlines(), 41)
    ]
    steps = result["steps"]
    assert steps[0]["event"] == "call" and steps[0]["line"] == 42
    assert steps[0]["locals_diff"]["added"] == {"tasks": ["读代码", "检查"]}
    assert steps[-1]["event"] == "return" and steps[-1]["line"] == 52
    assert all(s["function"] == "agentLoop" for s in steps)

    def at(line):
        return [s for s in steps if s["line"] == line]

    assert at(43)[0]["locals_snapshot"]["replies"] == []
    assert at(43)[0]["locals_diff"] == {"added": {"replies": []}, "changed": {}, "removed": []}
    assert [s["locals_diff"]["changed"] for s in at(47)] == [
        {"replies": ["[MOCKED_LLM_RESPONSE]"]},
        {"replies": ["[MOCKED_LLM_RESPONSE]"] * 2},
    ]
    assert [s["locals_diff"]["changed"] for s in at(48)] == [
        {"state": {"turn": 1}}, {"state": {"turn": 2}},
    ]
    assert [s["stdout_delta"] for s in at(49)] == ["读代码 1\n", "检查 2\n"]
    assert any("reply" in s["locals_diff"]["removed"] for s in steps)
    events = [(s["line"], e["target"], e["op"]) for s in steps for e in s["structure_events"]]
    assert (43, "replies", "init") in events and (44, "state", "init") in events
    assert events.count((47, "replies", "append")) == 2
    assert events.count((48, "state", "update")) == 2
    assert (51, "replies", "pop") in events
    assert [c["step_index"] for c in result["mocked_calls"]] == [s["index"] for s in at(46)]


def test_js_loop_calls_nested_helper_only_for_taken_branches():
    result = trace(
        """\
function twice(value) {
  const local = value * 2;
  return local;
}
const agent = (items) => {
  let sum = 0;
  for (const value of items) {
    if (value > 0) sum += twice(value);
  }
  console.log(sum);
  return sum;
};
""",
        language="javascript",
        entry_symbol="agent",
        input_args=[[3, -7, 1]],
    )
    assert result["language"] == "javascript"
    steps = result["steps"]
    assert [s["locals_diff"]["added"] for s in steps if s["line"] == 1] == [
        {"value": 3}, {"value": 1},
    ]
    assert [s["locals_snapshot"]["sum"] for s in steps if "sum" in s["locals_diff"]["changed"]] == [6, 8]
    assert "local" not in steps[-1]["locals_snapshot"]
    assert "".join(s["stdout_delta"] for s in steps) == "8\n"


def test_fetch_and_sdk_mocks_use_original_lines_and_do_not_connect(monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "parent-only-value")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        listener.setblocking(False)
        result = trace(
            """\
import OpenAI from 'openai';
const client = new OpenAI({ apiKey: "sk-fake-test-key" });
export async function answer(url: string) {
  const response = await fetch(url, { headers: { Authorization: "Bearer fake-credential" } });
  const body = await response.json();
  const completion = await client.chat.completions.create({
    model: "deepseek-chat", messages: [{ role: "user", content: "private prompt" }]
  });
  const text = completion.choices[0].message.content;
  console.log(response.status, response.ok, body.mocked, text);
  return text;
}
""",
            entry_symbol="answer",
            input_args=[f"http://127.0.0.1:{listener.getsockname()[1]}/api"],
        )
        with pytest.raises(BlockingIOError):
            listener.accept()
    calls = result["mocked_calls"]
    assert [(c["target"], c["kind"]) for c in calls] == [
        ("fetch", "http_mock"), ("openai.chat.completions.create", "llm_mock"),
    ]
    assert [result["steps"][c["step_index"]]["line"] for c in calls] == [4, 6]
    assert "private prompt" not in str(calls)
    assert all(key not in str(result) for key in ("parent-only-value", "fake-test-key", "fake-credential"))
    assert result["steps"][-1]["locals_snapshot"]["text"] == "[MOCKED_LLM_RESPONSE]"
    assert "".join(s["stdout_delta"] for s in result["steps"]) == "200 true true [MOCKED_LLM_RESPONSE]\n"


def test_js_script_commonjs_sdk_and_top_level_await():
    result = trace(
        """\
const { OpenAI } = require('openai');
const sdk = new OpenAI();
const reply = await sdk.responses.create({input: "hi"});
const payload = await (await fetch("https://example.invalid")).json();
console.log(reply.output_text, payload.mocked);
""",
        file_path="test.js",
    )
    assert result["language"] == "javascript"
    assert result["steps"][-1]["stdout_delta"] == "[MOCKED_LLM_RESPONSE] true\n"
    assert [c["kind"] for c in result["mocked_calls"]] == ["llm_mock", "http_mock"]


@pytest.mark.parametrize("limit", [1, 5, 200, 999])
def test_truncation_bounds_steps_and_mock_references(limit):
    result = trace("for (let i = 0; i < 300; i++) {\n  await llm.invoke(i);\n}", max_steps=limit)
    assert len(result["steps"]) == min(limit, 200) and result["truncated"] is True
    assert all(result["steps"][c["step_index"]]["line"] == 2 for c in result["mocked_calls"])


def test_exact_limit_and_cyclic_state_without_invoking_getters():
    result = trace(
        """\
const state = { task: 'task-1', get unsafe() { throw Error('no'); } };
state.self = state;
console.log(state.task);
""",
        max_steps=3,
    )
    assert len(result["steps"]) == 3 and result["truncated"] is False
    assert result["steps"][-1]["stdout_delta"] == "task-1\n"


def test_guard_timeout_kills_process_group_even_after_trace_limit(monkeypatch):
    killed = []
    killpg = os.killpg

    def record_kill(group, sig):
        killed.append((group, sig))
        killpg(group, sig)

    monkeypatch.setattr(os, "killpg", record_kill)
    start = time.monotonic()
    with pytest.raises(SandboxError) as caught:
        run_ts_trace("let x = 0; while (true) x++;", timeout_sec=1, max_steps=1)
    assert (caught.value.code, caught.value.status_code) == ("SANDBOX_TIMEOUT", 408)
    assert time.monotonic() - start < 4
    assert len(killed) == 1
    group, sig = killed[0]
    assert group != os.getpgrp() and sig == signal.SIGKILL
    with pytest.raises(ProcessLookupError):
        killpg(group, 0)


@pytest.mark.parametrize(
    "snippet",
    [
        "const cp = require('child_process'); cp.execSync('echo denied');",
        "import { spawn as launch } from 'node:child_process'; launch('echo', ['denied']);",
        "const fs = require('fs'); fs.writeFileSync('unsafe.txt', 'denied');",
        "import { unlink } from 'node:fs/promises'; await unlink('sentinel');",
        "require('node:net').connect(80, 'example.invalid');",
        "import * as tls from 'tls'; tls.connect(443, 'example.invalid');",
        "new WebSocket('wss://example.invalid');",
        "await import('node:child_process');",
        "process.getBuiltinModule('fs').readFileSync('.env');",
        "while (true) {} require('fs');",
        "try { const load = require; load('node:' + 'net'); } catch {}",
        "try { eval('1 + 2'); } catch {}",
    ],
)
def test_guard_dangerous_operations_fail_closed(snippet):
    with pytest.raises(SandboxError) as caught:
        run_ts_trace(snippet, timeout_sec=1)
    assert (caught.value.code, caught.value.status_code) == ("SANDBOX_POLICY_VIOLATION", 403)


def test_guard_no_write_to_host_even_if_runtime_error_is_caught(tmp_path):
    target = tmp_path / "sentinel"
    target.write_text("unchanged")
    with pytest.raises(SandboxError) as caught:
        run_ts_trace(
            "function attempt(name, path) { try { require(name).writeFileSync(path, 'bad') } catch {} }",
            entry_symbol="attempt",
            input_args=["fs", str(target)],
        )
    assert caught.value.code == "SANDBOX_POLICY_VIOLATION"
    assert target.read_text() == "unchanged"


@pytest.mark.parametrize(
    "snippet",
    ["", "// comment only", "let invalid = ;", "throw Error('private')", "import missing from 'unknown-sdk';"],
)
def test_unrunnable_code_is_never_reported_as_a_real_trace(snippet):
    with pytest.raises(SandboxError) as caught:
        run_ts_trace(snippet)
    assert caught.value.code == "INVALID_ARGUMENT"
    assert "private" not in str(caught.value)


@pytest.mark.parametrize(
    "options",
    [
        {"max_steps": 0}, {"max_steps": True}, {"timeout_sec": 11}, {"timeout_sec": 0},
        {"start_line": 0}, {"repo_id": " "}, {"file_path": ""}, {"language": "python"},
        {"input_args": [42]}, {"entry_symbol": "missing"}, {"entry_symbol": "f(); g"},
    ],
)
def test_invalid_arguments(options):
    with pytest.raises(SandboxError) as caught:
        run_ts_trace("const x = 0;", **options)
    assert caught.value.code == "INVALID_ARGUMENT"


def test_redaction_in_nested_arguments_diff_and_console_preserves_task_ids():
    result = trace(
        """\
function log(task, input) {
  const secret = "sk-fake-key";
  const state = { task, secret, nested: [input] };
  console.log(task, secret, input);
  return state;
}
""",
        entry_symbol="log",
        input_args=["task-1", "Authorization: Bearer private-token"],
    )
    assert "fake-key" not in str(result) and "private-token" not in str(result)
    assert result["steps"][-1]["locals_snapshot"]["state"]["task"] == "task-1"
    assert "".join(s["stdout_delta"] for s in result["steps"]).startswith("task-1 ")


def test_shadowing_and_mocks_in_conditions_keep_their_scope_and_line():
    result = trace("""\
const label = "outside";
if ((await fetch("https://example.invalid")).ok) {
  const prefix = "in";
  const label = prefix + "side";
  console.log(label);
}
console.log(label);
""")
    assert "".join(s["stdout_delta"] for s in result["steps"]) == "inside\noutside\n"
    assert [result["steps"][c["step_index"]]["line"] for c in result["mocked_calls"]] == [2]
    assert result["steps"][-1]["locals_diff"]["removed"] == ["prefix"]


def test_class_method_object_parameters_and_setup_mock():
    result = trace(
        """\
const seed = await (await fetch("https://example.invalid")).json();
class Agent {
  async tick({ task }: { task: string }) {
    const reply = await llm.chat(task);
    console.log(task, seed.mocked, reply);
    return reply;
  }
}
""",
        entry_symbol="Agent.tick",
        input_args={"task": "task-1"},
    )
    assert [result["steps"][c["step_index"]]["line"] for c in result["mocked_calls"]] == [1, 4]
    assert result["steps"][-1]["locals_snapshot"]["task"] == "task-1"
    assert "".join(s["stdout_delta"] for s in result["steps"]) == "task-1 true [MOCKED_LLM_RESPONSE]\n"


def test_unhandled_async_failure_is_not_a_policy_violation():
    with pytest.raises(SandboxError) as caught:
        run_ts_trace('async function fail() { throw Error("private"); } fail();')
    assert caught.value.code == "INVALID_ARGUMENT" and "private" not in str(caught.value)


def test_preflight_ignores_comments_and_string_literals():
    result = trace("""\
// require("child_process")
const text = "fs.writeFileSync";
console.log(text);
""")
    assert result["steps"][-1]["stdout_delta"] == "fs.writeFileSync\n"


def test_js_function_scoped_var_and_caught_exception_output():
    result = trace(
        """\
function fail() { throw Error("not logged"); }
function loop() {
  if (true) { var state = { process: 1 }; }
  try {
    fail();
  } catch {
    state.process++;
    console.log(state.process);
  }
  return state;
}
""",
        language="javascript",
        entry_symbol="loop",
    )
    steps = result["steps"]
    assert any(s["event"] == "exception" and s["function"] == "fail" for s in steps)
    assert steps[-1]["locals_snapshot"]["state"] == {"process": 2}
    assert [s["line"] for s in steps if s["stdout_delta"] == "2\n"] == [8]


def test_catching_nested_error_resumes_the_callers_mock_frame():
    result = trace("""\
function fail() { throw Error(); }
try { fail(); }
catch { console.log(llm.invoke("fallback")); }
""")
    assert result["steps"][-1]["stdout_delta"] == "[MOCKED_LLM_RESPONSE]\n"
    assert result["mocked_calls"][0]["step_index"] == len(result["steps"]) - 1


@pytest.mark.parametrize("name", ["node:net", "node:child_process", "node:fs/promises"])
def test_guard_runtime_module_hook_with_computed_name(name):
    with pytest.raises(SandboxError) as caught:
        run_ts_trace(
            "function check(name) { try { require(name); } catch {} return true; }",
            entry_symbol="check", input_args=[name],
        )
    assert (caught.value.code, caught.value.status_code) == ("SANDBOX_POLICY_VIOLATION", 403)


def test_empty_entry_runs_script_with_clean_node_environment(monkeypatch):
    monkeypatch.setenv("NODE_OPTIONS", "--invalid-parent-option")
    result = trace("const n: number = 1;\nconsole.log(n);", entry_symbol="")
    assert result["entry_symbol"] == ""
    assert result["steps"][-1]["stdout_delta"] == "1\n"


def test_guard_missing_dependency_does_not_hide_forbidden_import():
    with pytest.raises(SandboxError) as caught:
        run_ts_trace("import unavailable from 'missing-sdk';\nimport { exec } from 'node:child_process';")
    assert caught.value.code == "SANDBOX_POLICY_VIOLATION"


def test_guard_timeout_for_never_settled_promise():
    with pytest.raises(SandboxError) as caught:
        run_ts_trace("await new Promise(() => {});", timeout_sec=1)
    assert (caught.value.code, caught.value.status_code) == ("SANDBOX_TIMEOUT", 408)
