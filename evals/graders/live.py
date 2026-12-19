"""Launch the documented command on isolated ports and exercise the Live client."""

import os
import signal
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

import httpx

from .workbench import ROOT

HOST = "127.0.0.1"
COMMAND = ["bash", "init.sh", "--start"]
FILE = "engine/loop.py"
SOURCE = '# demo\ndef run():\n    text = "你好"\n    return text\n'


@contextmanager
def launch(root):
    with socket.socket() as first, socket.socket() as second:
        first.bind((HOST, 0))
        second.bind((HOST, 0))
        ports = [sock.getsockname()[1] for sock in (first, second)]
    backend, frontend = [f"http://{HOST}:{port}" for port in ports]
    env = dict(
        os.environ,
        BACKEND_PORT=str(ports[0]),
        FRONTEND_PORT=str(ports[1]),
        CODE_ASSISANT_VITE_CACHE_DIR=str(root / "vite-cache"),
        PYTHON=sys.executable,
        DEEPSEEK_API_KEY="",
        NO_PROXY=HOST,
    )
    process = subprocess.Popen(
        COMMAND, env=env, cwd=ROOT, start_new_session=True, stdout=subprocess.DEVNULL
    )
    try:
        with httpx.Client(base_url=backend, trust_env=False, timeout=3) as client:
            deadline = time.monotonic() + 40
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise AssertionError(f"--start 提前退出，退出码 {process.returncode}")
                try:
                    if client.get("/api/health").is_success and client.get(frontend).is_success:
                        break
                except httpx.TransportError:
                    pass
                time.sleep(0.1)
            else:
                raise AssertionError("等待后端及 Vite 就绪超时")
            yield client, frontend
            assert process.poll() is None
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
                raise AssertionError("--start 未处理终止信号") from None
        for port in ports:
            with socket.socket() as probe:
                assert probe.connect_ex((HOST, port)) != 0, f"--start 未释放端口 {port}"


def browser_check(check):
    def run(api, data, expected):
        from playwright.sync_api import expect, sync_playwright

        repo = api.mount({FILE: SOURCE})
        with launch(api.root) as (client, frontend), sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            page = browser.new_page()
            page.set_default_timeout(10000)
            requests = []
            page.on("request", lambda r: requests.append(r.url))
            # Hold the first interval until bootstrap has actually returned null.
            now = datetime.now(UTC)
            page.clock.install(time=now)
            page.clock.pause_at(now + timedelta(seconds=1))
            with page.expect_response(str(client.base_url) + "/api/ide/context/latest") as response:
                page.goto(frontend, wait_until="networkidle")
            assert response.value.json() == {"event": None}
            expect(page.get_by_test_id("mode-toggle-btn")).to_contain_text("Live 模式")
            assert not page.get_by_test_id("bootstrap-error-banner").count()
            result = check(page, client, frontend, repo, api.root, data, expected)
            if "automatic_inference" in expected:
                count = sum("/api/analysis/" in url for url in requests)
                assert count == expected["automatic_inference"], "未配置密钥时仍自动请求推理"
                result["automatic_inference"] = count
            browser.close()
        return result

    return run


@browser_check
def live_start(page, client, frontend, repo, root, data, expected):
    from playwright.sync_api import expect

    assert COMMAND == data["command"]
    health = client.get("/api/health").raise_for_status().json()
    assert health["status"] == expected["health"] and not health["api_key_configured"]
    assert client.get(frontend + "/api/health").raise_for_status().json() == health
    mode = page.evaluate("async () => (await import('/src/api/mode.ts')).getDataSourceMode()")
    assert mode == expected["mode"]
    assert client.get("/api/repos").raise_for_status().json()["items"][0]["repo_id"] == repo
    page.clock.resume()
    page.get_by_test_id("center-tab-source_mental_model").click()
    expect(page.get_by_test_id("canvas-source-code")).to_contain_text("return text")
    expect(page.get_by_test_id("center-panel-source_mental_model")).to_contain_text("DEEPSEEK_API_KEY")
    assert page.locator("link[rel=icon]").count()
    return {"health": health["status"], "mode": mode, "ports_released": True}


@browser_check
def ide_bootstrap(page, client, frontend, repo, root, data, expected):
    from playwright.sync_api import expect

    file = root / "reference" / FILE
    subprocess.run(
        [
            sys.executable,
            "scripts/send_selection.py",
            data["editor"],
            str(file),
            str(data["line"]),
            data["selection"],
        ],
        cwd=ROOT,
        check=True,
        timeout=6,
        env=dict(os.environ, BACKEND_PORT=str(client.base_url.port)),
    )
    event = client.get("/api/ide/context/latest").raise_for_status().json()["event"]
    assert event["repo_id"] == repo and all(event[k] == v for k, v in data.items())
    page.clock.run_for(3100)

    expect(page.get_by_test_id("center-active-breadcrumb")).to_contain_text(expected["breadcrumb"])
    expect(page.get_by_test_id("center-panel-" + expected["tab"])).to_be_visible()
    return {"first_event": event["relative_path"], "line": event["line"]}


@browser_check
def memory_path(page, client, frontend, repo, root, data, expected):
    url = f"/api/memory/{repo}/nodes/{data['node_id']}"
    with page.expect_response(lambda r: r.url.endswith(url) and r.request.method == "PUT") as put:
        result = page.evaluate(
            """async input => {
          const {normalizeLearningMemory, buildUpsertPayload} =
            await import('/src/features/learning-memory/memoryModel.ts');
          const {createLearningMemoryStore, persistOneLinerUpdate} =
            await import('/src/features/learning-memory/memoryStore.ts');
          const item = normalizeLearningMemory(input);
          const store = createLearningMemoryStore({enableStorage: false});
          await persistOneLinerUpdate(store, item, input.one_liner);
          return {item: store.getItem(input.repo_id, input.node_id), payload: buildUpsertPayload(item)};
        }""",
            dict(data, repo_id=repo),
        )
    assert put.value.status == expected["status"]
    assert result["item"]["file_path"] == expected["file_path"]
    assert "file_path" not in result["payload"] and put.value.request.post_data_json == result["payload"]
    (item,) = client.get(f"/api/memory/{repo}").raise_for_status().json()["items"]
    assert item["one_liner"] == data["one_liner"] and item["node_id"] == data["node_id"]
    return {"status": put.value.status, "ui_path": result["item"]["file_path"]}


@browser_check
def sse_error(page, client, frontend, repo, root, data, expected):
    with page.expect_response(str(client.base_url) + "/api/guide/stream") as response:
        error = page.evaluate(
            """async input => {
          const {apiClient, ApiClientError} = await import('/src/api/client.ts');
          try {
            await apiClient.streamGuide(input).next();
          } catch (e) {
            if (e instanceof ApiClientError) return {status: e.status, envelope: e.envelope};
          }
        }""",
            data,
        )
    assert error["status"] == response.value.status == expected["status"]
    assert error["envelope"] == response.value.json()
    details = error["envelope"]["error"]
    assert details["code"] == expected["code"] and details["hint"] and details["trace_id"]
    return {"status": error["status"], "code": details["code"], "trace_id": details["trace_id"]}


CHECKS = {
    "memory_path": memory_path,
    "ide_bootstrap": ide_bootstrap,
    "sse_error": sse_error,
    "live_start": live_start,
}
