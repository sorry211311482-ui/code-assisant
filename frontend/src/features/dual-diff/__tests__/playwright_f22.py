#!/usr/bin/env python3
"""
F22 Playwright 端到端实测脚本：
1. 验证主工作台页面正常加载且 0 console.error / 0 pageerror
2. 在 OpenUIRenderer 中通过 codeGuideLibrary 真实流式注册渲染 DualRepoDiff：
   - 验证参考仓（🔒 只读角标）与我的项目（可确认写入）并排对照面板布局及无写按钮保护
   - 验证共同点与按 high / medium / low 分级的差距清单
   - 验证严重度过滤（all / high / medium / low）、空过滤重置与单条/全部展开折叠
   - 验证点击「生成改进补丁提案」触发 request_patch_proposal 动作且目标仅指向 workspace 仓库
   - 验证点击参考仓/我的项目源码证据与双栏对照/IDE 按钮触发 open_source / open_diff_pair / jump_ide 动作
   - 验证未映射工作仓路径与同仓冲突门禁（禁用补丁提案入口）
3. 验证桌面宽屏（1440x900）、窄桌面（1024x768）与 380px 右栏窄容器下 0 横向溢出
4. 断言控制台 0 console.error、0 pageerror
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


def assert_no_overflow(page, label: str) -> None:
    metrics = page.evaluate(
        """() => {
            const doc = {
                scrollW: document.documentElement.scrollWidth,
                innerW: window.innerWidth,
            };
            const diff = document.querySelector('[data-openui-component="DualRepoDiff"]');
            const diffBox = diff ? { scrollW: diff.scrollWidth, clientW: diff.clientWidth } : null;
            return { doc, diffBox };
        }"""
    )
    assert metrics["doc"]["scrollW"] <= metrics["doc"]["innerW"] + 1, (
        f"[{label}] Document horizontal overflow: {metrics['doc']}"
    )
    assert metrics["diffBox"] is not None, f"[{label}] Missing DualRepoDiff root"
    assert metrics["diffBox"]["scrollW"] <= metrics["diffBox"]["clientW"] + 2, (
        f"[{label}] DualRepoDiff horizontal overflow: {metrics['diffBox']}"
    )


def main() -> int:
    port = pick_free_port()
    base_url = f"http://127.0.0.1:{port}"
    harness_url = f"{base_url}/src/features/dual-diff/__tests__/harness.html"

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
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()

            page.on(
                "console",
                lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
            )
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            # 0. 主工作台页面无回归、0 报错
            page.goto(base_url, wait_until="networkidle")
            page.locator('[data-testid="center-tab-dual_diff"]').click()
            page.locator('[data-testid="center-panel-dual_diff"]').wait_for(
                state="visible", timeout=10000
            )

            # 1. 加载 F22 OpenUIRenderer 端到端测试页（契约样例）
            page.goto(harness_url, wait_until="networkidle")
            diff = page.locator('[data-openui-component="DualRepoDiff"]').first
            diff.wait_for(state="visible", timeout=10000)

            # 2. 参考仓只读角标 vs 我的项目可确认写角标 + 并排对照校验
            ref_badge = diff.locator('[data-testid="diff-ref-readonly-badge"]')
            ws_badge = diff.locator('[data-testid="diff-ws-writable-badge"]')
            assert ref_badge.is_visible()
            assert ref_badge.get_attribute("data-readonly") == "true"
            assert "只读" in ref_badge.inner_text()
            assert ws_badge.is_visible()
            assert ws_badge.get_attribute("data-readonly") == "false"
            assert "我的项目" in ws_badge.inner_text()

            ref_pane = diff.locator('[data-testid="diff-pane-reference"]')
            ws_pane = diff.locator('[data-testid="diff-pane-workspace"]')
            assert ref_pane.is_visible() and ws_pane.is_visible()
            assert "严格只读" in ref_pane.inner_text()
            # 参考仓面板内绝无补丁写入按钮
            assert ref_pane.locator('[data-testid^="diff-propose-patch-"]').count() == 0

            # 桌面宽屏下双栏并排（左右排列）
            ref_box = ref_pane.bounding_box()
            ws_box = ws_pane.bounding_box()
            assert ref_box and ws_box
            assert ws_box["x"] >= ref_box["x"] + ref_box["width"] - 2, (
                f"Expected side-by-side panes on 1440px, got ref={ref_box}, ws={ws_box}"
            )
            assert abs(ref_box["y"] - ws_box["y"]) < 8, (
                f"Expected aligned side-by-side row, got ref={ref_box}, ws={ws_box}"
            )

            # 3. 共同点与严重度分级筛选
            assert "都按输入顺序逐个调用任务并收集结果" in diff.locator(
                '[data-testid="diff-similarities-section"]'
            ).inner_text()
            assert diff.locator('[data-testid^="diff-gap-card-"]').count() == 3

            diff.locator('[data-testid="diff-filter-high"]').click()
            assert diff.locator('[data-testid="diff-filter-high"]').get_attribute("aria-pressed") == "true"
            assert diff.locator('[data-testid^="diff-gap-card-"]').count() == 1
            assert diff.locator('[data-testid="diff-gap-card-0"]').is_visible()

            diff.locator('[data-testid="diff-filter-medium"]').click()
            assert diff.locator('[data-testid^="diff-gap-card-"]').count() == 1
            assert diff.locator('[data-testid="diff-gap-card-1"]').is_visible()

            diff.locator('[data-testid="diff-filter-low"]').click()
            assert diff.locator('[data-testid^="diff-gap-card-"]').count() == 1
            assert diff.locator('[data-testid="diff-gap-card-2"]').is_visible()

            diff.locator('[data-testid="diff-filter-all"]').click()
            assert diff.locator('[data-testid^="diff-gap-card-"]').count() == 3

            # 4. 单条折叠/展开与全部折叠/展开
            toggle0 = diff.locator('[data-testid="diff-gap-toggle-0"]')
            assert toggle0.get_attribute("aria-expanded") == "true"
            assert diff.locator('[data-testid="diff-gap-details-0"]').is_visible()
            toggle0.click()
            assert toggle0.get_attribute("aria-expanded") == "false"
            assert diff.locator('[data-testid="diff-gap-details-0"]').count() == 0
            toggle0.click()
            assert toggle0.get_attribute("aria-expanded") == "true"
            assert diff.locator('[data-testid="diff-gap-details-0"]').is_visible()

            diff.locator('[data-testid="diff-toggle-expand-all"]').click()
            assert diff.locator('[data-testid^="diff-gap-details-"]').count() == 0
            diff.locator('[data-testid="diff-toggle-expand-all"]').click()
            assert diff.locator('[data-testid^="diff-gap-details-"]').count() == 3

            # 5. 点击「生成改进补丁提案」触发 onAction，且目标严格仅指向 workspace 仓库
            diff.locator('[data-testid="diff-propose-patch-0"]').click()
            action0 = page.locator('[data-testid="harness-action-0"]')
            action0.wait_for(state="visible", timeout=3000)
            assert action0.get_attribute("data-action-type") == "request_patch_proposal"
            patch_params = json.loads(action0.get_attribute("data-action-params") or "{}")
            assert patch_params["workspace_repo_id"] == "repo_workspace_01"
            assert patch_params["workspace_repo_id"] != "repo_ref_01"
            assert patch_params["target_path"] == "app/runner.py"
            assert "可调用" in patch_params["suggestion"]
            assert diff.locator('[data-testid="diff-gap-proposed-0"]').is_visible()

            # 6. 点击源码证据跳转、双栏对照与 IDE 跳转触发对应 onAction
            diff.locator('[data-testid="diff-gap-open-ref-0"]').click()
            action1 = page.locator('[data-testid="harness-action-1"]')
            action1.wait_for(state="visible", timeout=3000)
            assert action1.get_attribute("data-action-type") == "open_source"
            assert json.loads(action1.get_attribute("data-action-params") or "{}") == {
                "repo_id": "repo_ref_01",
                "file_path": "engine/loop.py",
                "start_line": 23,
            }

            diff.locator('[data-testid="diff-gap-open-ws-0"]').click()
            action2 = page.locator('[data-testid="harness-action-2"]')
            action2.wait_for(state="visible", timeout=3000)
            assert action2.get_attribute("data-action-type") == "open_source"
            assert json.loads(action2.get_attribute("data-action-params") or "{}") == {
                "repo_id": "repo_workspace_01",
                "file_path": "app/runner.py",
                "start_line": 4,
            }

            diff.locator('[data-testid="diff-open-pair-btn"]').click()
            action3 = page.locator('[data-testid="harness-action-3"]')
            action3.wait_for(state="visible", timeout=3000)
            assert action3.get_attribute("data-action-type") == "open_diff_pair"
            assert json.loads(action3.get_attribute("data-action-params") or "{}") == {
                "ref_path": "engine/loop.py",
                "workspace_path": "app/runner.py",
            }

            diff.locator('[data-testid="diff-jump-ref-ide-btn"]').click()
            action4 = page.locator('[data-testid="harness-action-4"]')
            action4.wait_for(state="visible", timeout=3000)
            assert action4.get_attribute("data-action-type") == "jump_ide"

            assert_no_overflow(page, "desktop-1440-contract")

            # 7. 切换到工作台 Mock 样例验证空筛选状态与一键重置
            page.locator('[data-testid="harness-scenario-mock"]').click()
            diff.locator('[data-testid="diff-filter-low"]').click()
            diff.locator('[data-testid="diff-empty-filter"]').wait_for(state="visible", timeout=3000)
            diff.locator('[data-testid="diff-reset-filter-btn"]').click()
            assert diff.locator('[data-testid^="diff-gap-card-"]').count() == 3

            # 8. 切换到未映射工作仓与同仓冲突门禁场景，验证禁止生成补丁按钮
            page.locator('[data-testid="harness-scenario-unmapped"]').click()
            assert diff.locator('[data-testid^="diff-propose-patch-"]').count() == 0

            page.locator('[data-testid="harness-scenario-same-repo"]').click()
            diff.locator('[data-testid="diff-same-repo-guard"]').wait_for(
                state="visible", timeout=3000
            )
            assert diff.locator('[data-testid^="diff-propose-patch-"]').count() == 0

            # 9. 切回契约样例验证 380px 右栏窄容器与 1024px 视口下 0 横向溢出
            page.locator('[data-testid="harness-scenario-contract"]').click()
            page.locator('[data-testid="harness-toggle-narrow"]').click()
            page.wait_for_timeout(120)
            assert_no_overflow(page, "narrow-380px-sidebar")

            page.set_viewport_size({"width": 1024, "height": 768})
            page.locator('[data-testid="harness-toggle-narrow"]').click()
            page.wait_for_timeout(120)
            assert_no_overflow(page, "narrow-1024-viewport")

            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print(
            "[Playwright F22 PASS] Side-by-side reference(readonly) vs workspace panes verified, "
            "high/medium/low severity filter & expand/collapse verified, "
            "request_patch_proposal (workspace-only) & open_source/open_diff_pair/jump_ide onAction verified, "
            "same-repo/unmapped guards verified, 1440/1024/380px 0 overflow, "
            "console_errors=0, page_errors=0"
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
