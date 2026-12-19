#!/usr/bin/env python3
"""
F20 Playwright 端到端实测脚本：
1. 验证 MentalModelCard 左源码右极简心智模型双栏对照清晰渲染（并排几何无重叠、0 横向溢出）
2. 验证源码与极简伪代码双栏均具备等宽字体、精确行号与语法着色令牌
3. 验证设计动机注解卡片默认展开、支持折叠/展开切换
4. 验证悬停/点击映射行双向高亮联动（伪代码→源码、源码→伪代码、映射清单→双栏联动、取消固定）
5. 验证源码选区聚焦切换与双栏/上下布局切换
6. 验证查看源码（open_source）、IDE 跳转（jump_ide）与步进运行（run_step_trace -> 切换至 StepExecutionPlayer）动作联动
7. 断言浏览器控制台 0 console.error、0 pageerror
"""

from __future__ import annotations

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

            card = page.locator('[data-openui-component="MentalModelCard"]').first
            card.wait_for(timeout=10000)
            card.scroll_into_view_if_needed()

            # 1. 验证双栏并排几何布局与 0 横向溢出
            dual_pane = card.locator('[data-testid="mental-dual-pane"]')
            assert dual_pane.get_attribute("data-layout") == "dual"

            source_pane = card.locator('[data-testid="mental-source-pane"]')
            pseudo_pane = card.locator('[data-testid="mental-pseudo-pane"]')
            source_box = source_pane.bounding_box()
            pseudo_box = pseudo_pane.bounding_box()
            assert source_box and pseudo_box, f"Missing dual pane boxes: {source_box}, {pseudo_box}"
            assert source_box["x"] + source_box["width"] <= pseudo_box["x"] + 2, (
                f"Source and pseudo panes overlap or are not side-by-side: {source_box} vs {pseudo_box}"
            )

            overflow = page.evaluate(
                "() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })"
            )
            assert overflow["scrollW"] <= overflow["innerW"] + 1, (
                f"Horizontal overflow detected: {overflow}"
            )

            # 2. 验证等宽字体、行号与语法着色令牌
            source_font = card.locator('[data-testid="mental-source-code"]').evaluate(
                "el => getComputedStyle(el).fontFamily"
            )
            pseudo_font = card.locator('[data-testid="mental-pseudo-code"]').evaluate(
                "el => getComputedStyle(el).fontFamily"
            )
            assert any(k in source_font.lower() for k in ("mono", "menlo", "consolas", "courier")), (
                f"Expected monospace font in source pane, got: {source_font}"
            )
            assert any(k in pseudo_font.lower() for k in ("mono", "menlo", "consolas", "courier")), (
                f"Expected monospace font in pseudo pane, got: {pseudo_font}"
            )

            assert source_pane.locator(".mm-tok--keyword").count() >= 3
            assert pseudo_pane.locator(".mm-tok--keyword").count() >= 3
            assert pseudo_pane.locator(".mm-tok--comment").count() >= 1
            assert card.locator('[data-testid="source-line-8"]').is_visible()
            assert card.locator('[data-testid="pseudo-line-7"]').is_visible()

            # 3. 验证设计动机注解卡片折叠与展开
            motivation_card = card.locator('[data-testid="mental-motivation-card"]')
            assert motivation_card.get_attribute("data-expanded") == "true"
            assert card.locator('[data-testid="mental-motivation-body"]').is_visible()
            assert "同步屏障" in card.locator('[data-testid="mental-motivation-body"]').inner_text()

            card.locator('[data-testid="mental-motivation-toggle"]').click()
            assert motivation_card.get_attribute("data-expanded") == "false"
            assert card.locator('[data-testid="mental-motivation-preview"]').is_visible()

            card.locator('[data-testid="mental-motivation-toggle"]').click()
            assert motivation_card.get_attribute("data-expanded") == "true"
            assert card.locator('[data-testid="mental-motivation-body"]').is_visible()

            # 4. 验证双向行映射联动：悬停与点击（伪代码 -> 源码，源码 -> 伪代码，映射清单）
            pseudo_line_7 = card.locator('[data-testid="pseudo-line-7"]')
            source_line_10 = card.locator('[data-testid="source-line-10"]')
            pseudo_line_7.hover()
            assert pseudo_line_7.get_attribute("data-highlighted") == "true"
            assert source_line_10.get_attribute("data-highlighted") == "true"
            banner_text = card.locator('[data-testid="mental-active-mapping-banner"]').inner_text()
            assert "P7" in banner_text and "L10" in banner_text

            # 点击固定 P7 -> L10
            pseudo_line_7.click()
            page.mouse.move(10, 10)
            assert pseudo_line_7.get_attribute("data-pinned") == "true"
            assert source_line_10.get_attribute("data-pinned") == "true"

            # 反向点击源码 L19 -> 高亮固定伪代码 P16
            source_line_19 = card.locator('[data-testid="source-line-19"]')
            pseudo_line_16 = card.locator('[data-testid="pseudo-line-16"]')
            source_line_19.click()
            assert source_line_19.get_attribute("data-highlighted") == "true"
            assert source_line_19.get_attribute("data-pinned") == "true"
            assert pseudo_line_16.get_attribute("data-highlighted") == "true"
            assert pseudo_line_16.get_attribute("data-pinned") == "true"
            banner_text = card.locator('[data-testid="mental-active-mapping-banner"]').inner_text()
            assert "P16" in banner_text and "L19" in banner_text

            # 点击映射清单项 P19 -> L20
            card.locator('[data-testid="mental-mapping-item-3"]').click()
            assert card.locator('[data-testid="pseudo-line-19"]').get_attribute("data-pinned") == "true"
            assert card.locator('[data-testid="source-line-20"]').get_attribute("data-pinned") == "true"

            # 取消固定
            card.locator('[data-testid="mental-clear-pin-btn"]').click()
            assert card.locator('[data-testid="mental-active-mapping-banner"]').count() == 0

            # 5. 验证选区聚焦过滤与双栏/上下布局切换
            card.locator('[data-testid="mental-source-focus-toggle"]').click()
            assert card.locator('[data-testid="source-line-1"]').count() == 0
            assert card.locator('[data-testid="source-line-8"]').is_visible()
            card.locator('[data-testid="mental-source-focus-toggle"]').click()
            assert card.locator('[data-testid="source-line-1"]').count() == 1

            card.locator('[data-testid="mental-layout-toggle"]').click()
            assert dual_pane.get_attribute("data-layout") == "stacked"
            card.locator('[data-testid="mental-layout-toggle"]').click()
            assert dual_pane.get_attribute("data-layout") == "dual"

            # 6. 验证查看源码、IDE 跳转与步进运行动作联动
            card.locator('[data-testid="mental-open-source-btn"]').click()
            page.locator('[data-testid="action-log-item-open_source"]').first.wait_for(timeout=5000)
            assert page.locator('[data-testid="center-panel-source_mental_model"]').is_visible()

            card.locator('[data-testid="mental-jump-ide-btn"]').click()
            page.locator('[data-testid="action-log-item-jump_ide"]').first.wait_for(timeout=5000)

            card.locator('[data-testid="mental-run-trace-btn"]').click()
            page.locator('[data-testid="action-log-item-run_step_trace"]').first.wait_for(timeout=5000)
            page.locator('[data-testid="center-panel-step_playback"]').wait_for(timeout=5000)

            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print(
            "[Playwright F20 PASS] Dual-pane source+pseudocode layout verified (0 overlap, 0 overflow), "
            "monospace syntax highlighting & line numbers verified, design motivation expand/collapse verified, "
            "bidirectional line mapping highlight (pseudo<->source & mapping list) verified, "
            "open_source / jump_ide / run_step_trace actions verified, console_errors=0, page_errors=0"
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
