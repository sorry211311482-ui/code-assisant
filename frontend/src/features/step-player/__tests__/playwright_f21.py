#!/usr/bin/env python3
"""
F21 StepExecutionPlayer Playwright 端到端实测脚本：
1. 加载真实契约样例 contracts/fixtures/StepTrace.json（mode=real）与 StepTrace.simulated.json（mode=simulated）
2. 验证逐步点击（下一步/上一步/重置）、时间轴拖拽与节点点击、自动播放（2x 倍速）与暂停、以及 ←/→/Space/Home 键盘快捷键
3. 验证当前行高亮、变量 Diff（新增绿/变更橙色高亮含 before→after/移除/未变）、作用域快照对比、Mock 调用卡片激活态
4. 验证调用栈深度随嵌套 call/exception 实时更新、数据结构队列元素展示与截断/异常警示横幅
5. 验证 OpenUIRenderer 集成与 onAction（jump_ide / ask_about_step）正常分发，浏览器控制台 0 console.error、0 pageerror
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
CONTRACTS_DIR = FRONTEND_DIR.parent / "contracts"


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


def main() -> int:
    step_real = json.loads((CONTRACTS_DIR / "fixtures" / "StepTrace.json").read_text("utf-8"))
    step_sim = json.loads(
        (CONTRACTS_DIR / "fixtures" / "StepTrace.simulated.json").read_text("utf-8")
    )

    port = pick_free_port()
    base_url = f"http://127.0.0.1:{port}/src/features/step-player/__tests__/harness.html"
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
            context = browser.new_context(viewport={"width": 1360, "height": 960})
            context.add_init_script(
                f"window.__F21_FIXTURES__ = {json.dumps({'real': step_real, 'simulated': step_sim}, ensure_ascii=False)};"
            )
            page = context.new_page()

            page.on(
                "console",
                lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
            )
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            page.goto(base_url, wait_until="networkidle")

            player = page.locator('[data-openui-component="StepExecutionPlayer"]')
            player.wait_for(timeout=10000)

            # 1. Real mode (contracts/fixtures/StepTrace.json)
            assert player.get_attribute("data-step-mode") == "real"
            assert page.locator('[data-testid="step-real-banner"]').is_visible()
            assert page.locator('[data-testid="step-simulated-banner"]').count() == 0
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 1 / 5"
            assert page.locator('[data-line="3"][data-active-line="true"]').is_visible()

            # Step 2 (index 1, L4): replies added + queue initialized
            page.locator('[data-testid="step-next-btn"]').click()
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 2 / 5"
            assert page.locator('[data-line="4"][data-active-line="true"]').is_visible()
            assert page.locator('[data-diff-var="replies"][data-diff-kind="added"]').is_visible()
            assert page.locator('[data-testid="step-queue-replies"]').is_visible()

            # Step 3 (index 2, L5): Mock card llm.complete highlighted as active
            page.locator('[data-testid="step-next-btn"]').click()
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 3 / 5"
            assert page.locator('[data-line="5"][data-active-line="true"]').is_visible()
            assert (
                page.locator('[data-testid="step-mock-card-0"]').get_attribute("data-mock-active")
                == "true"
            )

            # Step 4 (index 3, L6): replies changed with orange highlight + before->after + queue updated
            page.locator('[data-testid="step-next-btn"]').click()
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 4 / 5"
            assert page.locator('[data-line="6"][data-active-line="true"]').is_visible()

            changed_row = page.locator('[data-diff-var="replies"][data-diff-kind="changed"]')
            assert changed_row.is_visible()
            changed_text = changed_row.inner_text()
            assert "[]" in changed_text and "MOCKED_LLM_RESPONSE" in changed_text
            # Verify computed orange/amber highlight styling
            changed_bg = changed_row.evaluate(
                "el => window.getComputedStyle(el).backgroundColor"
            )
            assert "249, 115, 22" in changed_bg, f"Expected orange highlight bg, got: {changed_bg}"

            assert page.locator('[data-diff-var="prompt"][data-diff-kind="unchanged"]').is_visible()
            assert "len=1" in page.locator('[data-testid="step-queue-replies"]').inner_text()

            # Snapshot compare with previous step
            page.locator('[data-testid="step-compare-snapshot-btn"]').click()
            assert "上步: []" in page.locator('[data-testid="step-locals-snapshot"]').inner_text()

            # Prev button
            page.locator('[data-testid="step-prev-btn"]').click()
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 3 / 5"

            # Timeline slider jump to Step 5 (index 4, L7 return)
            slider = page.locator('[data-testid="step-timeline-slider"]')
            slider.fill("4")
            slider.dispatch_event("input")
            slider.dispatch_event("change")
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 5 / 5"
            assert page.locator('[data-line="7"][data-active-line="true"]').is_visible()
            assert (
                page.locator('[data-testid="step-stack-frame-0"]').get_attribute("data-frame-status")
                == "return"
            )

            # Step dot jump
            page.locator('[data-testid="step-dot-1"]').click()
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 2 / 5"

            # Auto-play at 2x speed + manual pause + auto-stop at end
            page.locator('[data-testid="step-reset-btn"]').click()
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 1 / 5"
            page.locator('[data-testid="step-speed-2x"]').click()
            page.locator('[data-testid="step-play-btn"]').click()
            assert player.get_attribute("data-playing") == "true"
            page.wait_for_timeout(600)
            mid_counter = page.locator('[data-testid="step-counter"]').inner_text().strip()
            assert mid_counter != "Step 1 / 5", f"Expected auto-play to advance, stayed at {mid_counter}"

            # Pause and ensure it stays frozen
            page.locator('[data-testid="step-play-btn"]').click()
            assert player.get_attribute("data-playing") == "false"
            paused_counter = page.locator('[data-testid="step-counter"]').inner_text().strip()
            page.wait_for_timeout(550)
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == paused_counter

            # Resume until end -> auto-pauses at Step 5 / 5
            page.locator('[data-testid="step-play-btn"]').click()
            page.wait_for_function(
                """() => {
                    const el = document.querySelector('[data-openui-component="StepExecutionPlayer"]');
                    const counter = document.querySelector('[data-testid="step-counter"]');
                    return el && el.getAttribute('data-playing') === 'false' && counter && counter.textContent.trim() === 'Step 5 / 5';
                }""",
                timeout=6000,
            )

            # Keyboard shortcuts: ← / → / Home / Space
            player.focus()
            page.keyboard.press("ArrowLeft")
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 4 / 5"
            page.keyboard.press("ArrowRight")
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 5 / 5"
            page.keyboard.press("Home")
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 1 / 5"
            page.keyboard.press("Space")
            assert player.get_attribute("data-playing") == "true"
            page.keyboard.press("Space")
            assert player.get_attribute("data-playing") == "false"

            # Actions: jump_ide & ask_about_step
            page.locator('[data-testid="step-jump-ide-btn"]').click()
            page.locator('[data-testid="harness-action-jump_ide"]').first.wait_for(timeout=3000)
            assert "engine/worker.py" in page.locator('[data-testid="harness-action-jump_ide"]').first.inner_text()

            page.locator('[data-testid="step-ask-btn"]').click()
            page.locator('[data-testid="harness-action-ask_about_step"]').first.wait_for(timeout=3000)
            assert "st_python_01" in page.locator('[data-testid="harness-action-ask_about_step"]').first.inner_text()

            # 2. Simulated mode (contracts/fixtures/StepTrace.simulated.json)
            page.locator('[data-testid="harness-mode-simulated"]').click()
            assert player.get_attribute("data-step-mode") == "simulated"
            sim_banner = page.locator('[data-testid="step-simulated-banner"]')
            assert sim_banner.is_visible()
            assert page.locator('[data-testid="step-real-banner"]').count() == 0
            assert "模拟推演（非真实运行）" in sim_banner.inner_text()
            assert "沙箱缺少项目使用的原生数据库驱动" in sim_banner.inner_text()
            # Jump to mocked step via Mock card button
            page.locator('[data-testid="step-mock-card-0"] button').click()
            assert page.locator('[data-testid="step-counter"]').inner_text().strip() == "Step 2 / 6"
            assert page.locator('[data-line="11"][data-active-line="true"]').is_visible()
            # Jump to step 4 (stdout_delta: "1\n")
            page.locator('[data-testid="step-dot-4"]').click()
            assert page.locator('[data-testid="step-stdout-panel"]').is_visible()
            assert "1" in page.locator('[data-testid="step-stdout-panel"]').inner_text()

            # 3. Truncated + Exception + Nested Call Stack mode
            page.locator('[data-testid="harness-mode-trunc-exc"]').click()
            assert page.locator('[data-testid="step-truncated-banner"]').is_visible()
            assert page.locator('[data-testid="step-stack-frame-0"]').is_visible()
            assert page.locator('[data-testid="step-stack-frame-1"]').count() == 0

            # Jump to step 2 (nested call process_item + queue pop + temp_flag removed)
            page.locator('[data-testid="step-dot-2"]').click()
            assert page.locator('[data-testid="step-stack-frame-1"]').is_visible()
            assert "process_item()" in page.locator('[data-testid="step-stack-frame-1"]').inner_text()
            assert page.locator('[data-diff-var="temp_flag"][data-diff-kind="removed"]').is_visible()
            assert page.locator('[data-diff-var="queue"][data-diff-kind="changed"]').is_visible()

            # Jump to step 3 (exception)
            page.locator('[data-testid="step-dot-3"]').click()
            assert page.locator('[data-testid="step-exception-banner"]').is_visible()
            assert "ValueError" in page.locator('[data-testid="step-exception-banner"]').inner_text()
            assert (
                page.locator('[data-testid="step-stack-frame-1"]').get_attribute("data-frame-status")
                == "exception"
            )

            # 4. OpenUIRenderer mode (renders both real & simulated via OpenUI codeGuideLibrary)
            page.locator('[data-testid="harness-mode-openui"]').click()
            box = page.locator('[data-testid="harness-openui-box"]')
            assert box.locator('[data-step-mode="real"]').count() == 1
            assert box.locator('[data-step-mode="simulated"]').count() == 1

            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print(
            "[Playwright F21 PASS] StepTrace.json (real) & StepTrace.simulated.json (simulated banner) verified, "
            "step/timeline/autoplay/pause/keyboard verified, orange variable diff & call stack & queue & mock cards verified, "
            "truncated & exception & OpenUIRenderer integration verified, console_errors=0, page_errors=0"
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
