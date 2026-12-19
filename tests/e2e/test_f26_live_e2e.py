"""F26 End-to-End Live Integration Test (Real FastAPI + Real Vite VITE_USE_MOCK=false + Playwright).

Verifies all 9 live user journeys against real local repositories, real SQLite persistence,
real Python sandbox + automatic simulated fallback, real WriteGuard disk write & readonly block,
real IDE context sync & jump commands, real OpenUI SSE streaming, CORS & Vite /api proxy,
and redacted JSONL traces — using a deterministic local OpenAI/DeepSeek-compatible fake upstream.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[2]
FRONTEND_DIR = REPO_ROOT / "frontend"
FAKE_API_KEY = "sk-e2e-local-fake-key-do-not-leak"


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _wait_http_ok(url: str, timeout_sec: float = 25.0) -> None:
    deadline = time.time() + timeout_sec
    last_err: Exception | None = None
    while time.time() < deadline:
        try:
            with _LOCAL_OPENER.open(url, timeout=1.5) as resp:
                if 200 <= resp.status < 300:
                    return
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            time.sleep(0.2)
    raise RuntimeError(f"Service did not become ready at {url} within {timeout_sec}s: {last_err}")


def _http_json(
    url: str,
    *,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req_headers = {"Accept": "application/json", **(headers or {})}
    if data is not None:
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with _LOCAL_OPENER.open(req, timeout=10.0) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def _extract_json_blocks(text: str) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []
    for match in re.finditer(r"<untrusted_repo_data>\s*(\{.*?\})\s*</untrusted_repo_data>", text, re.S):
        try:
            parsed = json.loads(match.group(1))
            if isinstance(parsed, dict):
                blocks.append(parsed)
        except json.JSONDecodeError:
            continue
    return blocks


def _build_mental_model_response(user_text: str) -> dict[str, Any]:
    blocks = _extract_json_blocks(user_text)
    source_ref = {"repo_id": "repo_unknown", "file_path": "engine/pipeline.py", "start_line": 1, "end_line": 10}
    for block in blocks:
        if isinstance(block.get("source_ref"), dict):
            source_ref = block["source_ref"]
            break

    start_line = int(source_ref["start_line"])
    end_line = int(source_ref["end_line"])
    mid_line = min(end_line, start_line + max(0, (end_line - start_line) // 2))
    pseudocode_lines = [
        "def mental_pipeline(items):",
        "    # 1. 初始化状态缓冲区与计数",
        "    staged = []",
        "    total = 0",
        "    # 2. 遍历输入批次并执行核心变换",
        "    for item in items:",
        "        value = normalize(item)",
        "        if value <= 0:",
        "            continue",
        "        staged.append(value)",
        "        total += value",
        "    # 3. 汇总统计并返回不可变结果快照",
        "    summary = {",
        "        'count': len(staged),",
        "        'total': total,",
        "        'items': staged,",
        "    }",
        "    return summary",
    ]
    return {
        "title": f"{source_ref['file_path']} 极简心智模型",
        "design_motivation": "将批处理变换与状态汇总解耦，避免在循环中产生隐式副作用。",
        "source_ref": source_ref,
        "minimal_pseudocode": "\n".join(pseudocode_lines),
        "line_mappings": [
            {"pseudo_line": 1, "source_line": start_line, "note": "入口函数与参数接收"},
            {"pseudo_line": 6, "source_line": mid_line, "note": "核心循环处理与状态累积"},
            {"pseudo_line": 18, "source_line": end_line, "note": "返回汇总结果快照"},
        ],
    }


def _build_dual_diff_response(user_text: str) -> dict[str, Any]:
    blocks = _extract_json_blocks(user_text)
    identity: dict[str, Any] = {}
    for block in blocks:
        if "reference_repo_id" in block and "workspace_repo_id" in block:
            identity = block
            break

    ref_id = identity.get("reference_repo_id", "repo_ref")
    ws_id = identity.get("workspace_repo_id", "repo_ws")
    module_pair = identity.get(
        "module_pair",
        {"ref_path": "engine/pipeline.py", "workspace_path": "app/scheduler.py"},
    )
    return {
        "reference_repo_id": ref_id,
        "workspace_repo_id": ws_id,
        "module_pair": module_pair,
        "similarities": [
            "两仓均采用显式批处理循环处理输入任务并产出汇总状态。",
            "均将核心执行逻辑与辅助函数分离，便于独立测试。",
        ],
        "gaps": [
            {
                "title": "缺少最大步数上限与暂存屏障保护",
                "severity": "high",
                "ref_evidence": f"{module_pair['ref_path']}:L1-L15 通过显式上限控制循环迭代",
                "workspace_status": f"{module_pair.get('workspace_path') or 'app/scheduler.py'} 尚未对最大步数做硬停限制",
                "suggestion": "在工作仓调度循环中增加 MAX_STEPS 步数硬停与结果暂存校验",
            },
            {
                "title": "缺少结构化摘要指标输出",
                "severity": "medium",
                "ref_evidence": f"{module_pair['ref_path']} 返回 count 与 total 统计字段",
                "workspace_status": "当前仅返回原始列表",
                "suggestion": "补充统计字段以支持观测与步进调试",
            },
        ],
    }


def _build_simulated_trace_response(user_text: str) -> dict[str, Any]:
    blocks = _extract_json_blocks(user_text)
    payload: dict[str, Any] = blocks[0] if blocks else {}
    code_lines = payload.get("code_lines") or [{"line": 1, "text": "import external_pg_driver"}]
    first_line = int(code_lines[0]["line"])
    last_line = int(code_lines[-1]["line"])
    mid_line = int(code_lines[len(code_lines) // 2]["line"])
    return {
        "trace_id": payload.get("trace_id", "st_sim_fake"),
        "repo_id": payload.get("repo_id", "repo_ref"),
        "file_path": payload.get("file_path", "engine/external_store.py"),
        "language": payload.get("language", "python"),
        "entry_symbol": payload.get("entry_symbol", "load_records"),
        "mode": "simulated",
        "fallback_reason": payload.get("fallback_reason", "模拟推演（非真实运行）。沙箱缺少外部数据库驱动。"),
        "code_lines": code_lines,
        "mocked_calls": [
            {
                "step_index": 1,
                "target": "external_pg_driver.connect",
                "kind": "io_mock",
                "args_summary": "dsn='postgres://local/demo'",
                "mock_return": "{'rows': [{'id': 1}]}",
            }
        ],
        "steps": [
            {
                "index": 0,
                "line": first_line,
                "function": "load_records",
                "event": "call",
                "locals_snapshot": {"dsn": "postgres://local/demo"},
                "locals_diff": {"added": {"dsn": "'postgres://local/demo'"}, "changed": {}, "removed": []},
                "structure_events": [{"target": "dsn", "op": "init", "summary": "初始化数据库连接串"}],
                "stdout_delta": "",
                "explanation": "进入 load_records，准备连接外部数据库（模拟推演）",
            },
            {
                "index": 1,
                "line": mid_line,
                "function": "load_records",
                "event": "line",
                "locals_snapshot": {"dsn": "postgres://local/demo", "rows": [{"id": 1}]},
                "locals_diff": {"added": {"rows": "[{'id': 1}]"}, "changed": {}, "removed": []},
                "structure_events": [{"target": "rows", "op": "append", "summary": "模拟返回 1 条记录"}],
                "stdout_delta": "",
                "explanation": "因沙箱缺少 external_pg_driver，按契约推演查询返回结果",
            },
            {
                "index": 2,
                "line": last_line,
                "function": "load_records",
                "event": "return",
                "locals_snapshot": {"rows": [{"id": 1}]},
                "locals_diff": {"added": {}, "changed": {}, "removed": []},
                "structure_events": [],
                "stdout_delta": "",
                "explanation": "返回模拟查询结果集",
            },
        ],
        "truncated": False,
        "duration_ms": 0,
    }


def _build_openui_script(system_text: str) -> list[str]:
    repo_match = re.search(r'"repo_id"\s*:\s*"([^"]+)"', system_text)
    repo_id = repo_match.group(1) if repo_match else "repo_ref_fallback"
    path_match = re.search(r'"path"\s*:\s*"([^"]+\.py)"', system_text)
    file_path = path_match.group(1) if path_match else "engine/pipeline.py"

    arch_payload = {
        "repo_id": repo_id,
        "nodes": [
            {
                "id": "engine_pipeline",
                "label": "run_pipeline",
                "role_summary": "核心数据批处理与状态累积主链路",
                "file_path": file_path,
                "start_line": 1,
                "mastery": "unread",
                "is_core": True,
            }
        ],
        "edges": [],
        "hidden_glue_count": 1,
    }
    pseudocode = "\n".join(
        [
            "def run_pipeline(items):",
            "    total = 0",
            "    accepted = []",
            "    for item in items:",
            "        if item <= 0:",
            "            continue",
            "        scaled = item * 2",
            "        accepted.append(scaled)",
            "        total += scaled",
            "    summary = {",
            "        'accepted': accepted,",
            "        'count': len(accepted),",
            "        'total': total,",
            "        'status': 'done',",
            "    }",
            "    return summary",
        ]
    )
    mental_payload = {
        "title": "Live OpenUI 流式极简心智模型",
        "design_motivation": "通过纯函数批处理与不可变返回结构隔离副作用。",
        "source_ref": {
            "repo_id": repo_id,
            "file_path": file_path,
            "start_line": 1,
            "end_line": 10,
        },
        "minimal_pseudocode": pseudocode,
        "line_mappings": [
            {"pseudo_line": 1, "source_line": 1, "note": "函数入口定义"},
            {"pseudo_line": 4, "source_line": 4, "note": "核心迭代与过滤"},
        ],
    }
    return [
        'root = WorkspaceResponse("Live 实时导读视图", "已通过真实 FastAPI SSE 与本地兼容上游完成 OpenUI 流式生成。", [map1, model1])\n',
        f"map1 = ArchitectureMap({json.dumps(arch_payload, ensure_ascii=False)})\n",
        f"model1 = MentalModelCard({json.dumps(mental_payload, ensure_ascii=False)})\n",
    ]


class _FakeDeepSeekServer:
    """Local OpenAI/DeepSeek-compatible HTTP server for deterministic E2E testing."""

    def __init__(self) -> None:
        self.port = _pick_free_port()
        self.requests_seen: list[dict[str, Any]] = []
        self.auth_headers_seen: list[str] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_POST(self) -> None:  # noqa: N802
                if self.path.rstrip("/") != "/chat/completions":
                    self.send_response(404)
                    self.end_headers()
                    return
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length).decode("utf-8")
                body = json.loads(raw)
                outer.requests_seen.append(body)
                outer.auth_headers_seen.append(self.headers.get("Authorization", ""))

                messages = body.get("messages") or []
                system_text = "\n".join(m.get("content", "") for m in messages if m.get("role") == "system")
                user_text = "\n".join(m.get("content", "") for m in messages if m.get("role") == "user")
                is_stream = bool(body.get("stream"))

                if is_stream:
                    lines = _build_openui_script(system_text)
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                    self.send_header("Cache-Control", "no-cache")
                    self.end_headers()
                    for idx, chunk_text in enumerate(lines):
                        frame = {
                            "id": f"chatcmpl-fake-{idx}",
                            "object": "chat.completion.chunk",
                            "choices": [
                                {
                                    "index": 0,
                                    "delta": {"role": "assistant", "content": chunk_text},
                                    "finish_reason": None,
                                }
                            ],
                        }
                        self.wfile.write(f"data: {json.dumps(frame, ensure_ascii=False)}\n\n".encode("utf-8"))
                        self.wfile.flush()
                    end_frame = {
                        "id": "chatcmpl-fake-done",
                        "object": "chat.completion.chunk",
                        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                        "usage": {"prompt_tokens": 120, "completion_tokens": 90, "total_tokens": 210},
                    }
                    self.wfile.write(f"data: {json.dumps(end_frame, ensure_ascii=False)}\n\n".encode("utf-8"))
                    self.wfile.write(b"data: [DONE]\n\n")
                    self.wfile.flush()
                    return

                if "POST /api/analysis/mental-model" in user_text:
                    content_obj = _build_mental_model_response(user_text)
                elif "POST /api/analysis/dual-diff" in user_text:
                    content_obj = _build_dual_diff_response(user_text)
                else:
                    content_obj = _build_simulated_trace_response(user_text)

                response_payload = {
                    "id": "chatcmpl-fake-sync",
                    "object": "chat.completion",
                    "choices": [
                        {
                            "index": 0,
                            "message": {
                                "role": "assistant",
                                "content": json.dumps(content_obj, ensure_ascii=False),
                            },
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {"prompt_tokens": 150, "completion_tokens": 110, "total_tokens": 260},
                }
                encoded = json.dumps(response_payload, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

        self._httpd = ThreadingHTTPServer(("127.0.0.1", self.port), Handler)
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()


def _create_sample_repos(base_dir: Path) -> tuple[Path, Path]:
    ref_repo = base_dir / "ref_engine"
    (ref_repo / "engine").mkdir(parents=True)
    (ref_repo / "engine" / "__init__.py").write_text("", encoding="utf-8")
    (ref_repo / "engine" / "pipeline.py").write_text(
        """MAX_STEPS = 8


def run_pipeline(items=None):
    data = items if items is not None else [1, 2, 3]
    staged = []
    total = 0
    for idx, value in enumerate(data):
        if idx >= MAX_STEPS:
            break
        scaled = value * 2
        staged.append(scaled)
        total += scaled
    return {"count": len(staged), "total": total, "items": staged}


result = run_pipeline([2, 4, 6])
""",
        encoding="utf-8",
    )
    (ref_repo / "engine" / "runner.py").write_text(
        """from engine.pipeline import run_pipeline


def execute_batch(values):
    summary = run_pipeline(values)
    summary["status"] = "ok"
    return summary
""",
        encoding="utf-8",
    )
    (ref_repo / "engine" / "external_store.py").write_text(
        """import external_pg_driver


def load_records(dsn="postgres://local/demo"):
    conn = external_pg_driver.connect(dsn)
    return conn.query("SELECT * FROM checkpoints")
""",
        encoding="utf-8",
    )

    ws_repo = base_dir / "my_agent_app"
    (ws_repo / "app").mkdir(parents=True)
    (ws_repo / "app" / "__init__.py").write_text("", encoding="utf-8")
    (ws_repo / "app" / "helpers.py").write_text(
        """def normalize_task(name):
    return name.strip().lower()
""",
        encoding="utf-8",
    )
    (ws_repo / "app" / "scheduler.py").write_text(
        """from app.helpers import normalize_task


def run_tasks(tasks):
    done = []
    for task in tasks:
        done.append(normalize_task(task))
    return done
""",
        encoding="utf-8",
    )
    return ref_repo, ws_repo


def _terminate_process(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def test_f26_full_stack_live_e2e_all_9_journeys(tmp_path: Path) -> None:
    ref_repo, ws_repo = _create_sample_repos(tmp_path)
    db_path = tmp_path / "runtime" / "data" / "code_assisant.db"
    memory_db_path = tmp_path / "runtime" / "data" / "memory.db"
    trace_dir = tmp_path / "runtime" / "traces"

    fake_llm = _FakeDeepSeekServer()
    fake_llm.start()

    backend_port = _pick_free_port()
    frontend_port = _pick_free_port()
    backend_url = f"http://127.0.0.1:{backend_port}"
    frontend_url = f"http://127.0.0.1:{frontend_port}"

    backend_env = {
        **os.environ,
        "DEEPSEEK_API_KEY": FAKE_API_KEY,
        "DEEPSEEK_BASE_URL": fake_llm.base_url,
        "DEEPSEEK_MODEL": "deepseek-chat",
        "CODE_ASSISANT_DB_PATH": str(db_path),
        "CODE_ASSISANT_MEMORY_DB": str(memory_db_path),
        "CODE_ASSISANT_TRACE_DIR": str(trace_dir),
        "NO_PROXY": "127.0.0.1,localhost",
    }
    backend_proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "backend.app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(backend_port),
        ],
        cwd=str(REPO_ROOT),
        env=backend_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    frontend_env = {
        **os.environ,
        "CODE_ASSISANT_VITE_CACHE_DIR": str(tmp_path / "vite-cache"),
        "BROWSER": "none",
        "VITE_USE_MOCK": "false",
        "VITE_API_BASE_URL": backend_url,
    }
    frontend_proc = subprocess.Popen(
        [
            "npx",
            "vite",
            "--host",
            "127.0.0.1",
            "--port",
            str(frontend_port),
            "--strictPort",
        ],
        cwd=str(FRONTEND_DIR),
        env=frontend_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    console_errors: list[str] = []
    page_errors: list[str] = []
    unexpected_http_errors: list[str] = []
    allow_expected_403_readonly = {"active": False}

    try:
        _wait_http_ok(f"{backend_url}/api/health")
        _wait_http_ok(frontend_url)

        # Verify Vite /api proxy works cleanly alongside CORS
        proxy_status, proxy_health = _http_json(f"{frontend_url}/api/health")
        assert proxy_status == 200
        assert proxy_health["status"] == "ok"
        assert proxy_health["api_key_configured"] is True

        # Verify CORS preflight allows local Vite origin
        cors_req = urllib.request.Request(
            f"{backend_url}/api/sandbox/trace",
            method="OPTIONS",
            headers={
                "Origin": frontend_url,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        with _LOCAL_OPENER.open(cors_req, timeout=5.0) as cors_resp:
            assert cors_resp.status in (200, 204)
            assert cors_resp.headers.get("access-control-allow-origin") in (frontend_url, "*")

        ref_pipeline_before = (ref_repo / "engine" / "pipeline.py").read_bytes()
        ws_files_before = {
            rel: (ws_repo / rel).read_text(encoding="utf-8")
            for rel in ("app/helpers.py", "app/scheduler.py")
        }

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(
                viewport={"width": 1440, "height": 900},
                permissions=["clipboard-read", "clipboard-write"],
            )
            page = context.new_page()

            def on_console(msg: Any) -> None:
                if msg.type != "error":
                    return
                # Browser logs a network 403 error message during the intentional readonly guard test
                if allow_expected_403_readonly["active"] and "403" in msg.text:
                    return
                console_errors.append(msg.text)

            def on_response(resp: Any) -> None:
                if resp.status >= 400:
                    if (
                        allow_expected_403_readonly["active"]
                        and resp.status == 403
                        and "/api/patches/propose" in resp.url
                    ):
                        return
                    unexpected_http_errors.append(f"{resp.status} {resp.request.method} {resp.url}")

            page.on("console", on_console)
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))
            page.on("response", on_response)

            page.goto(frontend_url, wait_until="networkidle")

            # Confirm Live mode is active (Mock completely off)
            mode_btn = page.locator('[data-testid="mode-toggle-btn"]')
            mode_btn.wait_for(timeout=10000)
            assert "Live 模式" in mode_btn.inner_text()
            assert "●" in mode_btn.inner_text()

            # ------------------------------------------------------------------
            # Journey 1: Mount reference (readonly) & workspace repos + file tree + source slice
            # ------------------------------------------------------------------
            page.locator('[data-testid="mount-repo-btn"]').click()
            mount_form = page.locator('[data-testid="mount-repo-popover"]')
            mount_form.wait_for(timeout=5000)
            mount_form.locator('input[placeholder*="仓库名称"]').fill("RefEngine")
            mount_form.locator('input[placeholder*="本地绝对路径"]').fill(str(ref_repo))
            mount_form.locator("select").nth(0).select_option("reference")
            mount_form.locator("select").nth(1).select_option("python")
            mount_form.locator('button[type="submit"]').click()
            mount_form.wait_for(state="hidden", timeout=8000)

            page.locator('[data-testid="mount-repo-btn"]').click()
            mount_form.wait_for(timeout=5000)
            mount_form.locator('input[placeholder*="仓库名称"]').fill("MyAgentApp")
            mount_form.locator('input[placeholder*="本地绝对路径"]').fill(str(ws_repo))
            mount_form.locator("select").nth(0).select_option("workspace")
            mount_form.locator("select").nth(1).select_option("python")
            mount_form.locator('button[type="submit"]').click()
            mount_form.wait_for(state="hidden", timeout=8000)

            assert "RefEngine" in page.locator('[data-testid="ref-repo-select"]').inner_text()
            assert "MyAgentApp" in page.locator('[data-testid="ws-repo-select"]').inner_text()

            # Switch to reference repo and verify file tree + source slice
            page.locator('[data-testid="ref-role-switch-btn"]').click()
            page.locator('[data-testid="file-dir-engine"]').wait_for(timeout=8000)
            page.locator('[data-testid="file-item-engine/pipeline.py"]').wait_for(timeout=8000)
            page.locator('[data-testid="file-item-engine/pipeline.py"]').click()
            page.locator('[data-testid="canvas-source-code"]').wait_for(timeout=8000)
            assert "def run_pipeline" in page.locator('[data-testid="canvas-source-code"]').inner_text()

            # ------------------------------------------------------------------
            # Journey 2: Real ArchitectureMap + click node linkage
            # ------------------------------------------------------------------
            page.locator('[data-testid="center-tab-architecture"]').click()
            page.locator('[data-testid="center-panel-architecture"]').wait_for(timeout=8000)
            arch_buttons = page.locator('[data-testid^="canvas-open-node-"]')
            arch_buttons.first.wait_for(timeout=10000)
            assert arch_buttons.count() >= 2, "Expected at least 2 real AST nodes in RefEngine"
            arch_buttons.first.click()
            page.locator('[data-testid="center-panel-source_mental_model"]').wait_for(timeout=8000)

            # ------------------------------------------------------------------
            # Journey 3: Source + Mental Model side-by-side (via real /api/analysis/mental-model)
            # ------------------------------------------------------------------
            page.locator('[data-testid="file-item-engine/pipeline.py"]').click()
            page.wait_for_function(
                """() => {
                    const panel = document.querySelector('[data-testid="center-panel-source_mental_model"]');
                    return panel && panel.textContent && panel.textContent.includes('极简心智模型') && panel.textContent.includes('def mental_pipeline');
                }""",
                timeout=10000,
            )
            mental_panel_text = page.locator('[data-testid="center-panel-source_mental_model"]').inner_text()
            assert "设计动机" in mental_panel_text
            assert "def mental_pipeline" in mental_panel_text

            # ------------------------------------------------------------------
            # Journey 4: StepExecutionPlayer — real Python sandbox + auto simulated fallback
            # ------------------------------------------------------------------
            page.locator('[data-testid="canvas-run-trace-btn"]').click()
            page.locator('[data-testid="center-panel-step_playback"]').wait_for(timeout=10000)
            page.wait_for_function(
                """() => {
                    const panel = document.querySelector('[data-testid="center-panel-step_playback"]');
                    return panel && panel.textContent && panel.textContent.includes('沙箱真实执行') && panel.textContent.includes('Step 1 /');
                }""",
                timeout=12000,
            )
            step_panel = page.locator('[data-testid="center-panel-step_playback"]')
            assert "沙箱真实执行" in step_panel.inner_text()
            assert page.locator('[data-testid="canvas-step-sim-banner"]').count() == 0

            # Now open non-runnable external_store.py and run step trace -> must auto-fallback to simulated!
            page.locator('[data-testid="file-item-engine/external_store.py"]').click()
            page.locator('[data-testid="canvas-source-code"]').wait_for(timeout=8000)
            page.locator('[data-testid="canvas-run-trace-btn"]').click()
            sim_banner = page.locator('[data-testid="canvas-step-sim-banner"]')
            sim_banner.wait_for(timeout=12000)
            assert "模拟推演（非真实运行）" in sim_banner.inner_text()

            # ------------------------------------------------------------------
            # Journey 5: Dual-Repo Diff (real /api/analysis/dual-diff)
            # ------------------------------------------------------------------
            page.locator('[data-testid="center-tab-dual_diff"]').click()
            propose_btn = page.locator('[data-testid="canvas-propose-patch-0"]')
            propose_btn.wait_for(timeout=12000)
            diff_text = page.locator('[data-testid="center-panel-dual_diff"]').inner_text()
            assert "RefEngine" in diff_text
            assert "MyAgentApp" in diff_text
            assert "MAX_STEPS" in diff_text

            # ------------------------------------------------------------------
            # Journey 6: WriteGuard — workspace diff -> confirm -> real disk updated;
            #            reference repo write -> 403 REFERENCE_REPO_READONLY
            # ------------------------------------------------------------------
            propose_btn.click()
            confirm_btn = page.locator('[data-testid="canvas-patch-confirm-btn"]')
            confirm_btn.wait_for(timeout=10000)
            confirm_label = confirm_btn.inner_text()
            target_match = re.search(r"确认写入\s+(\S+)", confirm_label)
            assert target_match, f"Expected target path in confirm button: {confirm_label}"
            ws_target_rel = target_match.group(1)

            # Before explicit confirmation, disk file must NOT be modified
            assert (ws_repo / ws_target_rel).read_text(encoding="utf-8") == ws_files_before[ws_target_rel]

            # Confirm write -> real disk file updated
            confirm_btn.click()
            applied_banner = page.locator('[data-testid="canvas-patch-applied-banner"]')
            applied_banner.wait_for(timeout=10000)
            assert "已原子落盘" in applied_banner.inner_text()
            assert ws_target_rel in applied_banner.inner_text()

            ws_target_after = (ws_repo / ws_target_rel).read_text(encoding="utf-8")
            assert ws_target_after != ws_files_before[ws_target_rel]
            assert "MAX_STEPS" in ws_target_after

            # Attempt write to reference repo -> hard blocked by server with 403 REFERENCE_REPO_READONLY
            allow_expected_403_readonly["active"] = True
            try:
                page.locator('[data-testid="canvas-test-ref-guard-btn"]').click()
                guard_err = page.locator('[data-testid="canvas-patch-guard-error"]')
                guard_err.wait_for(timeout=8000)
                assert "REFERENCE_REPO_READONLY" in guard_err.inner_text()
            finally:
                allow_expected_403_readonly["active"] = False
            assert (ref_repo / "engine" / "pipeline.py").read_bytes() == ref_pipeline_before

            # ------------------------------------------------------------------
            # Journey 7: External Learning Memory CRUD -> reload -> restored from real SQLite
            # ------------------------------------------------------------------
            page.locator('[data-testid="ref-role-switch-btn"]').click()
            page.locator('[data-testid="left-tab-memory"]').click()
            page.locator('[data-testid="memory-new-node-btn"]').click()
            page.locator('[data-testid="memory-new-node-id"]').fill("pipeline_core")
            page.locator('[data-testid="memory-new-node-title"]').fill("Pipeline Core")
            page.locator('[data-testid="memory-new-node-oneliner"]').fill("初始一句话定位")
            page.locator('[data-testid="memory-new-node-mastery"]').select_option("confused")
            page.locator('[data-testid="memory-new-node-submit"]').click()

            mem_item = page.locator('[data-testid="memory-list-item-pipeline_core"]')
            mem_item.wait_for(timeout=8000)

            # Edit one-liner via inline card editor
            editor = page.locator('[data-testid="memory-inline-editor-pipeline_core"]')
            editor.wait_for(timeout=5000)
            editor.locator('[data-testid="memory-edit-oneliner-btn"]').click()
            editor.locator('[data-testid="memory-oneliner-input"]').fill("批处理主链路：过滤并累加输入数据")
            editor.locator('[data-testid="memory-save-oneliner-btn"]').click()

            # Switch mastery to mastered
            page.locator('[data-testid="memory-panel-mastery-pipeline_core-mastered"]').click()

            # Add confusion note
            editor.locator('[data-testid="memory-confusion-input"]').fill("超过 MAX_STEPS 时是否需要告警？")
            editor.locator('[data-testid="memory-add-confusion-btn"]').click()
            page.wait_for_function(
                """() => {
                    const el = document.querySelector('[data-testid="memory-inline-editor-pipeline_core"]');
                    return el && el.textContent && el.textContent.includes('超过 MAX_STEPS 时是否需要告警');
                }""",
                timeout=8000,
            )

            # Clear localStorage memory cache so reload MUST prove recovery from SQLite!
            page.evaluate("() => window.localStorage.removeItem('code-assisant:f24-learning-memory:v1')")
            page.reload(wait_until="networkidle")

            page.locator('[data-testid="left-tab-memory"]').click()
            restored_item = page.locator('[data-testid="memory-list-item-pipeline_core"]')
            restored_item.wait_for(timeout=10000)
            assert "批处理主链路：过滤并累加输入数据" in restored_item.inner_text()
            assert restored_item.get_attribute("data-mastery") == "mastered"
            page.locator('[data-testid="memory-expand-pipeline_core"]').click()
            restored_editor = page.locator('[data-testid="memory-inline-editor-pipeline_core"]')
            restored_editor.wait_for(timeout=5000)
            assert "超过 MAX_STEPS 时是否需要告警？" in restored_editor.inner_text()

            # ------------------------------------------------------------------
            # Journey 8: IDE Bridge — POST /api/ide/context -> auto-locate + VS Code / PyCharm jump CLI
            # ------------------------------------------------------------------
            ide_status, ide_resp = _http_json(
                f"{backend_url}/api/ide/context",
                method="POST",
                payload={
                    "editor": "vscode",
                    "file_path": str(ref_repo / "engine" / "runner.py"),
                    "line": 5,
                    "end_line": 7,
                    "selection": "summary = run_pipeline(values)",
                },
            )
            assert ide_status == 200 and ide_resp["accepted"] is True

            # Wait for automatic polling to detect the new IDE context and auto-locate
            page.wait_for_function(
                """() => {
                    const bc = document.querySelector('[data-testid="center-active-breadcrumb"]');
                    return bc && bc.textContent && bc.textContent.includes('engine/runner.py:L5');
                }""",
                timeout=12000,
            )
            assert page.locator('[data-testid="center-panel-source_mental_model"]').is_visible()

            # Open IDE Popover -> Jump tab -> verify VS Code & PyCharm commands + copy
            page.locator('[data-testid="ide-status-indicator"]').click()
            page.locator('[data-testid="ide-popover-tab-jump"]').click()
            cli_text = page.locator('[data-testid="ide-jump-cli-text"]')
            cli_text.wait_for(timeout=8000)
            assert "code -g" in cli_text.inner_text()
            assert "engine/runner.py:5" in cli_text.inner_text()
            page.locator('[data-testid="ide-copy-cli-btn"]').click()
            page.locator('[data-testid="ide-copy-feedback"]').wait_for(timeout=5000)

            page.locator('[data-testid="ide-editor-pycharm"]').click()
            page.wait_for_function(
                """() => {
                    const el = document.querySelector('[data-testid="ide-jump-cli-text"]');
                    return el && el.textContent && el.textContent.includes('charm --line 5');
                }""",
                timeout=8000,
            )
            assert "charm --line 5" in cli_text.inner_text()
            page.locator('[data-testid="ide-copy-cli-btn"]').click()
            page.locator('[data-testid="ide-popover-close-btn"]').click()

            # ------------------------------------------------------------------
            # Journey 9: Real OpenUI Streaming Guide (POST /api/guide/stream SSE)
            # ------------------------------------------------------------------
            page.locator('[data-testid="guide-prompt-input"]').fill("拆解 RefEngine 核心执行链路")
            page.locator('[data-testid="guide-send-btn"]').click()

            renderer = page.locator('[data-testid="openui-renderer-container"]')
            renderer.locator('[data-openui-component="WorkspaceResponse"]').wait_for(timeout=12000)
            renderer.locator('[data-openui-component="ArchitectureMap"]').wait_for(timeout=12000)
            renderer.locator('[data-openui-component="MentalModelCard"]').wait_for(timeout=12000)
            # Wait for stream completion (send button / chips re-enabled)
            page.locator('[data-testid="quick-chip-arch"]:not([disabled])').wait_for(timeout=12000)
            assert page.locator('[data-testid="openui-stream-error"]').count() == 0
            assert page.locator('[data-testid="openui-degraded-fallback"]').count() == 0
            assert page.locator('[data-testid="openui-parser-error-count"]').count() == 0
            assert "Live 实时导读视图" in renderer.inner_text()

            browser.close()

        # Verify zero browser errors and zero unexpected 4xx/5xx responses
        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        assert not unexpected_http_errors, f"Unexpected 4xx/5xx responses: {unexpected_http_errors}"

        # Verify fake upstream received standard Bearer auth header (seamlessly switchable to real DeepSeek)
        assert fake_llm.requests_seen, "Expected real backend to call OpenAI/DeepSeek-compatible upstream"
        assert all(h == f"Bearer {FAKE_API_KEY}" for h in fake_llm.auth_headers_seen)

        # Verify JSONL traces exist for key operations and NEVER leak API key
        trace_files = list(trace_dir.glob("*.jsonl"))
        assert trace_files, f"Expected JSONL trace files in {trace_dir}"
        all_trace_text = "\n".join(f.read_text(encoding="utf-8") for f in trace_files)
        assert FAKE_API_KEY not in all_trace_text
        feature_ids = {
            json.loads(line).get("feature_id")
            for line in all_trace_text.splitlines()
            if line.strip()
        }
        for expected_fid in ("F07", "F12", "F14", "F15"):
            assert expected_fid in feature_ids, f"Missing {expected_fid} trace in {feature_ids}"

        # Confirm workspace file sha256 matches disk and reference repo remained untouched
        assert hashlib.sha256((ref_repo / "engine" / "pipeline.py").read_bytes()).hexdigest() == (
            hashlib.sha256(ref_pipeline_before).hexdigest()
        )
    finally:
        _terminate_process(frontend_proc)
        _terminate_process(backend_proc)
        fake_llm.stop()
