#!/usr/bin/env python3
"""
F25 IDE 轻联动前端交互 Playwright 端到端实测脚本：
1. 完整工作台（/）验证：
   - 顶部 IDE 状态指示器（IDE: ● 已连接）与增强弹层（选区同步 / 精确跳转 / 配置指南）
   - 一键生成并复制 VS Code（vscode://file/... & code -g ...）与 PyCharm（pycharm://open?... & charm --line ...）精确行号跳转指令，真实校验剪贴板内容
   - 配置指南展示 PyCharm External Tool 与 VS Code tasks.json 示例并支持一键复制
   - 实时接收新 IDE 选区上下文事件后弹出定位提示 Toast，并自动切换仓库、打开中栏目标文件与高亮目标行号，点击进入导读入口展开右栏
2. 独立轮询联调 Harness 验证：
   - 初始 ○ 待连接 → 轮询拉取到 VS Code 新选区 → 状态自动更新为 ● 已连接 + Toast + 自动定位（含 start_line / end_line）
   - 关闭自动定位 → 轮询拉取到 PyCharm 新选区 → 不抢占当前 Tab，展示「待手动定位」Toast，手动点击定位后精确跳转
   - 验证打开精确 URI 回调与进入导读入口生成上下文 Prompt
3. 断言全流程 0 console.error、0 pageerror、0 横向溢出
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

FRONTEND_DIR = Path(__file__).resolve().parents[4]


def pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def wait_for_server(url: str, timeout_sec: float = 20.0) -> None:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Vite dev server did not become ready at {url} within {timeout_sec}s")


def wait_stream_idle(page) -> None:
    page.locator('[data-testid="quick-chip-arch"]:not([disabled])').wait_for(timeout=15000)


def main() -> int:
    port = pick_free_port()
    base_url = f"http://127.0.0.1:{port}"
    harness_url = f"{base_url}/src/features/ide-bridge/__tests__/harness.html"

    proc = subprocess.Popen(
        ["npx", "vite", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
        cwd=str(FRONTEND_DIR),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env={**os.environ, "BROWSER": "none"},
    )

    console_errors: list[str] = []
    page_errors: list[str] = []

    try:
        wait_for_server(base_url)

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(
                viewport={"width": 1440, "height": 900},
                permissions=["clipboard-read", "clipboard-write"],
            )
            page = context.new_page()

            page.on(
                "console",
                lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
            )
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            # =================================================================
            # Part 1: 完整工作台（/）IDE 跳转、一键复制、配置指南与实时推送定位
            # =================================================================
            page.goto(base_url, wait_until="networkidle")
            wait_stream_idle(page)

            indicator = page.locator('[data-testid="ide-status-indicator"]')
            assert "IDE: ● 已连接" in indicator.inner_text()

            # 打开 IDE 弹层并切到「精确跳转」Tab
            indicator.click()
            page.locator('[data-testid="ide-status-popover"]').wait_for(timeout=5000)
            page.locator('[data-testid="ide-popover-tab-jump"]').click()
            page.locator('[data-testid="ide-jump-actions"]').wait_for(timeout=5000)

            # 1a. 验证 VS Code 精确行号 URI 与 code -g 命令 + 一键复制
            page.locator('[data-testid="ide-jump-line-input"]').fill("19")
            page.wait_for_function(
                """() => {
                    const el = document.querySelector('[data-testid="ide-jump-cli-text"]');
                    return el && el.textContent && el.textContent.includes(':19"');
                }""",
                timeout=5000,
            )
            vscode_cli = page.locator('[data-testid="ide-jump-cli-text"]').inner_text()
            vscode_uri = page.locator('[data-testid="ide-jump-uri-text"]').inner_text()
            assert vscode_cli.startswith('code -g "') and ":19" in vscode_cli, vscode_cli
            assert vscode_uri.startswith("vscode://file/") and ":19:1" in vscode_uri, vscode_uri

            page.locator('[data-testid="ide-copy-cli-btn"]').click()
            page.locator('[data-testid="ide-copy-feedback"]').wait_for(timeout=3000)
            copied_vscode_cli = page.evaluate("() => navigator.clipboard.readText()")
            assert copied_vscode_cli == vscode_cli, f"Clipboard mismatch: {copied_vscode_cli} != {vscode_cli}"

            # 1b. 切换至 PyCharm，验证 pycharm:// URI 与 charm --line 命令 + 一键复制
            page.locator('[data-testid="ide-editor-pycharm"]').click()
            page.wait_for_function(
                """() => {
                    const el = document.querySelector('[data-testid="ide-jump-cli-text"]');
                    return el && el.textContent && el.textContent.startsWith('charm --line 19 ');
                }""",
                timeout=5000,
            )
            pycharm_cli = page.locator('[data-testid="ide-jump-cli-text"]').inner_text()
            pycharm_uri = page.locator('[data-testid="ide-jump-uri-text"]').inner_text()
            assert pycharm_cli.startswith("charm --line 19 "), pycharm_cli
            assert pycharm_uri.startswith("pycharm://open?file=") and "&line=19" in pycharm_uri, pycharm_uri

            page.locator('[data-testid="ide-copy-cli-btn"]').click()
            copied_pycharm_cli = page.evaluate("() => navigator.clipboard.readText()")
            assert copied_pycharm_cli == pycharm_cli, f"Clipboard mismatch: {copied_pycharm_cli} != {pycharm_cli}"

            # 1c. 切到「配置指南」Tab 验证 PyCharm External Tool 与 VS Code tasks.json
            page.locator('[data-testid="ide-popover-tab-setup"]').click()
            page.locator('[data-testid="ide-setup-panel-pycharm"]').wait_for(timeout=3000)
            pycharm_args = page.locator('[data-testid="ide-setup-pycharm-args"]').inner_text()
            assert "/api/ide/context" in pycharm_args and "$FilePath$" in pycharm_args and "$LineNumber$" in pycharm_args

            page.locator('[data-testid="ide-setup-copy-btn"]').click()
            copied_setup_pycharm = page.evaluate("() => navigator.clipboard.readText()")
            assert "$FilePath$" in copied_setup_pycharm

            page.locator('[data-testid="ide-setup-tab-vscode"]').click()
            page.locator('[data-testid="ide-setup-panel-vscode"]').wait_for(timeout=3000)
            vscode_json_text = page.locator('[data-testid="ide-setup-vscode-json"]').inner_text()
            parsed_tasks = json.loads(vscode_json_text)
            assert parsed_tasks["version"] == "2.0.0"
            assert "${lineNumber}" in vscode_json_text

            page.locator('[data-testid="ide-popover-close-btn"]').click()
            assert page.locator('[data-testid="ide-status-popover"]').count() == 0

            # 1d. 模拟实时收到 IDE 新选区事件（切换到 workspace 仓 src/runtime/scheduler.ts L8-L14）
            page.evaluate(
                """() => {
                    window.dispatchEvent(new CustomEvent('code-assisant:ide-context', {
                        detail: {
                            event_id: 'ide_evt_e2e_live_999',
                            editor: 'pycharm',
                            repo_id: 'repo_ws_01',
                            relative_path: 'src/runtime/scheduler.ts',
                            file_path: '/workspace/repos/my-agent-runtime/src/runtime/scheduler.ts',
                            line: 8,
                            end_line: 14,
                            selection: 'async runAll(tasks: TaskNode[], state: Record<string, unknown>) {',
                            received_at: new Date().toISOString()
                        }
                    }));
                }"""
            )

            toast = page.locator('[data-testid="ide-context-toast"]')
            toast.wait_for(timeout=5000)
            assert toast.get_attribute("data-auto-located") == "true"
            assert "src/runtime/scheduler.ts:L8-L14" in page.locator('[data-testid="ide-toast-location"]').inner_text()
            assert "已自动定位" in page.locator('[data-testid="ide-toast-status-badge"]').inner_text()

            # 校验中栏自动定位到目标文件与行号
            page.locator('[data-testid="center-panel-source_mental_model"]').wait_for(timeout=5000)
            page.wait_for_function(
                """() => {
                    const bc = document.querySelector('[data-testid="center-active-breadcrumb"]');
                    const code = document.querySelector('[data-testid="canvas-source-code"]');
                    return bc && bc.textContent && bc.textContent.includes('src/runtime/scheduler.ts:L8')
                        && code && code.textContent && code.textContent.includes('SimpleScheduler');
                }""",
                timeout=5000,
            )

            # 点击 Toast 的「进入导读入口」确认右栏保持可见且关闭 Toast
            page.locator('[data-testid="ide-toast-guide-btn"]').click()
            assert page.locator('[data-testid="ide-context-toast"]').count() == 0
            assert page.locator('[data-testid="right-guide-panel"]').is_visible()

            overflow = page.evaluate(
                "() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })"
            )
            assert overflow["scrollW"] <= overflow["innerW"] + 1, f"Horizontal overflow: {overflow}"

            # =================================================================
            # Part 2: 独立轮询联调 Harness 验证（待连接 -> 轮询自动连接/定位 & 手动定位）
            # =================================================================
            page.goto(harness_url, wait_until="networkidle")

            harness_indicator = page.locator('[data-testid="ide-status-indicator"]')
            assert "IDE: ○ 待连接" in harness_indicator.inner_text()
            assert harness_indicator.get_attribute("data-ide-status") == "idle"

            # 2a. 后端入队 VS Code 选区 → 轮询自动发现并更新状态、自动定位与弹 Toast
            page.locator('[data-testid="harness-enqueue-vscode"]').click()
            page.wait_for_function(
                """() => {
                    const ind = document.querySelector('[data-testid="ide-status-indicator"]');
                    return ind && ind.textContent && ind.textContent.includes('IDE: ● 已连接');
                }""",
                timeout=5000,
            )
            assert page.locator('[data-testid="ide-context-toast"]').is_visible()
            assert page.locator('[data-testid="harness-center-tab"]').inner_text() == "centerTab=source_mental_model"
            active_file_text = page.locator('[data-testid="harness-active-file"]').inner_text()
            assert '"path":"langgraph/pregel/loop.py"' in active_file_text
            assert '"start_line":15' in active_file_text
            assert '"end_line":21' in active_file_text

            # 点击导读入口 → 验证生成上下文导读 Prompt
            page.locator('[data-testid="ide-toast-guide-btn"]').click()
            prompts_text = page.locator('[data-testid="harness-guide-prompts"]').inner_text()
            assert "langgraph/pregel/loop.py" in prompts_text and "L15-L21" in prompts_text

            # 2b. 关闭自动定位 → 后端入队 PyCharm 选区 → 不抢占 Tab，待手动点击定位
            page.locator('[data-testid="harness-disable-autolocate"]').click()
            assert page.locator('[data-testid="harness-center-tab"]').inner_text() == "centerTab=architecture"
            page.locator('[data-testid="harness-enqueue-pycharm"]').click()

            toast2 = page.locator('[data-testid="ide-context-toast"]')
            toast2.wait_for(timeout=5000)
            assert toast2.get_attribute("data-auto-located") == "false"
            assert "待手动定位" in page.locator('[data-testid="ide-toast-status-badge"]').inner_text()
            assert page.locator('[data-testid="harness-center-tab"]').inner_text() == "centerTab=architecture"

            page.locator('[data-testid="ide-toast-locate-btn"]').click()
            assert page.locator('[data-testid="harness-center-tab"]').inner_text() == "centerTab=source_mental_model"
            assert page.locator('[data-testid="harness-active-role"]').inner_text() == "activeRepoRole=workspace"
            active_file_text2 = page.locator('[data-testid="harness-active-file"]').inner_text()
            assert '"path":"src/runtime/scheduler.ts"' in active_file_text2
            assert '"start_line":8' in active_file_text2
            assert '"end_line":14' in active_file_text2

            # 2c. 打开弹层验证 URI 触发回调（VS Code & PyCharm）
            harness_indicator.click()
            page.locator('[data-testid="ide-popover-tab-jump"]').click()
            page.locator('[data-testid="ide-open-uri-btn"]').click()
            page.locator('[data-testid="ide-editor-pycharm"]').click()
            page.wait_for_function(
                """() => {
                    const el = document.querySelector('[data-testid="ide-jump-uri-text"]');
                    return el && el.textContent && el.textContent.startsWith('pycharm://open?');
                }""",
                timeout=5000,
            )
            page.locator('[data-testid="ide-open-uri-btn"]').click()
            uris_text = page.locator('[data-testid="harness-opened-uris"]').inner_text()
            assert "vscode://file/" in uris_text and "pycharm://open?" in uris_text

            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print(
            "[Playwright F25 PASS] VS Code & PyCharm exact-line URI/CLI generation & clipboard copy verified, "
            "PyCharm External Tool & VS Code tasks.json setup guides verified, "
            "real-time & polled IDE context auto-locate + manual locate + guide entry + status indicator verified, "
            "console_errors=0, page_errors=0, overflow=0"
        )
        return 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
