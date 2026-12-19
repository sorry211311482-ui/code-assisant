#!/usr/bin/env python3
"""
F18 Playwright 端到端实测脚本：
1. 验证全部 7 个白名单组件流式渲染（WorkspaceResponse + 6 业务组件含 real/simulated 步进播放器）
2. 验证全部 11 个 onAction 交互动作经 @openuidev/react-lang <Renderer /> 统一动作总线正确触发
3. 验证 contracts/fixtures/OpenUIStreamEvents.json 与 OpenUIStreamEvents.error.json 流式回放
4. 验证非白名单组件（ShellExec）安全拦截降级与损坏脚本兜底
5. 断言浏览器控制台 0 console.error、0 pageerror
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

FRONTEND_DIR = Path(__file__).resolve().parents[3]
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


def wait_stream_idle(page) -> None:
    page.locator('[data-testid="replay-all7-btn"]:not([disabled])').wait_for(timeout=15000)


def main() -> int:
    # 先核验磁盘契约文件存在
    stream_fixture = json.loads(
        (CONTRACTS_DIR / "fixtures" / "OpenUIStreamEvents.json").read_text("utf-8")
    )
    error_fixture = json.loads(
        (CONTRACTS_DIR / "fixtures" / "OpenUIStreamEvents.error.json").read_text("utf-8")
    )
    assert any(e["event"] == "openui_delta" for e in stream_fixture)
    assert any(
        e["event"] == "error" and e["data"]["code"] == "PROMPT_INJECTION_BLOCKED"
        for e in error_fixture
    )

    port = pick_free_port()
    base_url = f"http://127.0.0.1:{port}"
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
            context = browser.new_context(viewport={"width": 1440, "height": 960})
            page = context.new_page()

            page.on(
                "console",
                lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
            )
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            page.goto(base_url, wait_until="networkidle")
            wait_stream_idle(page)

            # 1. 验证 7/7 注册状态徽标
            probe_text = page.locator('[data-testid="openui-probe-badge"]').inner_text()
            assert "7/7" in probe_text, f"Expected 7/7 registry badge, got: {probe_text}"

            # 2. 流式回放全部 7 个白名单组件
            page.locator('[data-testid="replay-all7-btn"]').click()
            wait_stream_idle(page)

            for comp in [
                "WorkspaceResponse",
                "ArchitectureMap",
                "MentalModelCard",
                "StepExecutionPlayer",
                "DualRepoDiff",
                "PatchConfirmCard",
                "LearningMemoryCard",
            ]:
                count = page.locator(f'[data-openui-component="{comp}"]').count()
                assert count >= 1, f"Expected component {comp} to render, got count={count}"

            assert page.locator('[data-step-mode="real"]').count() == 1
            assert page.locator('[data-step-mode="simulated"]').count() == 1
            assert page.locator('[data-testid="step-simulated-banner"]').is_visible()

            # 3. 逐个触发全部 11 个 onAction 动作并验证动作总线日志
            page.locator('[data-testid="arch-select-node-state_graph"]').click()
            page.locator('[data-testid="action-log-item-select_node"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="arch-jump-ide-state_graph"]').click()
            page.locator('[data-testid="action-log-item-jump_ide"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="mental-open-source-btn"]').click()
            page.locator('[data-testid="action-log-item-open_source"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="mental-run-trace-btn"]').click()
            page.locator('[data-testid="action-log-item-run_step_trace"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="step-ask-btn"]').first.click()
            page.locator('[data-testid="action-log-item-ask_about_step"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="diff-open-pair-btn"]').click()
            page.locator('[data-testid="action-log-item-open_diff_pair"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="diff-propose-patch-0"]').click()
            page.locator('[data-testid="action-log-item-request_patch_proposal"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="patch-confirm-btn"]').click()
            page.locator('[data-testid="action-log-item-confirm_patch"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="patch-reject-btn"]').click()
            page.locator('[data-testid="action-log-item-reject_patch"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="memory-mastery-mastered"]').click()
            page.locator('[data-testid="action-log-item-update_mastery"]').first.wait_for(timeout=3000)

            page.locator('[data-testid="memory-confusion-input"]').fill("同步屏障是否阻塞慢节点？")
            page.locator('[data-testid="memory-add-confusion-btn"]').click()
            page.locator('[data-testid="action-log-item-add_confusion"]').first.wait_for(timeout=3000)

            # 4. 流式回放 contracts/fixtures/OpenUIStreamEvents.json
            page.locator('[data-testid="replay-fixture-stream-btn"]').click()
            wait_stream_idle(page)
            renderer_text = page.locator('[data-testid="openui-renderer-container"]').inner_text()
            assert "回顾任务调度" in renderer_text
            assert "两个任务更新同一个键时，合并顺序由谁决定？" in renderer_text
            assert page.locator('[data-openui-component="LearningMemoryCard"]').count() == 1

            # 5. 回放 contracts/fixtures/OpenUIStreamEvents.error.json
            page.locator('[data-testid="replay-fixture-error-btn"]').click()
            wait_stream_idle(page)
            err_text = page.locator('[data-testid="openui-stream-error"]').inner_text()
            assert "PROMPT_INJECTION_BLOCKED" in err_text
            assert "tr_guide_02" in err_text

            # 6. 非法/未注册组件拦截降级（合法组件保留 + ShellExec 拦截提示）
            page.locator('[data-testid="inject-unknown-component-btn"]').click()
            wait_stream_idle(page)
            assert page.locator('[data-openui-component="ArchitectureMap"]').count() == 1
            fallback_text = page.locator('[data-testid="openui-fallback-banner"]').inner_text()
            assert "ShellExec" in fallback_text
            container_text = page.locator('[data-testid="openui-renderer-container"]').inner_text()
            assert "rm -rf" not in container_text

            # 7. 损坏脚本全量降级兜底
            page.locator('[data-testid="inject-broken-script-btn"]').click()
            wait_stream_idle(page)
            assert page.locator('[data-testid="openui-degraded-fallback"]').is_visible()

            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print(
            "[Playwright F18 PASS] 7/7 whitelisted components streamed, "
            "11/11 onAction events dispatched, OpenUIStreamEvents.json & .error.json verified, "
            "unknown/broken fallback verified, console_errors=0, page_errors=0"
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
