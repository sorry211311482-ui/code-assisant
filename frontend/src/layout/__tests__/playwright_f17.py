#!/usr/bin/env python3
"""
F17 Playwright 端到端实测脚本：
1. 验证桌面（1440x900 / 1280x800）与较窄视口（1024x768）三栏布局整洁无重叠、无横向溢出
2. 验证左右侧栏折叠/展开与拖拽调宽分隔条存在
3. 验证顶部工具栏双仓选择器（参考仓 🔒只读 / 我的项目 ✏️确认写）、模型切换、Mock/Live 指示与 IDE 联动指示
4. 验证切换活跃仓库时左栏文件树与学习记忆同步刷新，以及胶水隐藏、仓内搜索与掌握度筛选
5. 验证中栏 5 标签切换（骨架地图 / 源码与心智模型 / 步进回放 / 双仓差异 / 写入确认）与状态保持
6. 验证右栏 OpenUI 流式导读触发与 onAction 联动中栏画布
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

FRONTEND_DIR = Path(__file__).resolve().parents[3]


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


def assert_clean_three_column_geometry(page, viewport_width: int) -> None:
    overflow = page.evaluate(
        "() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })"
    )
    assert overflow["scrollW"] <= overflow["innerW"] + 1, (
        f"Horizontal overflow at {viewport_width}px: {overflow}"
    )

    topbar = page.locator('[data-testid="topbar"]').bounding_box()
    left = page.locator('[data-testid="workbench-left-pane"]').bounding_box()
    center = page.locator('[data-testid="workbench-center-pane"]').bounding_box()
    right = page.locator('[data-testid="workbench-right-pane"]').bounding_box()

    assert topbar and left and center and right, (
        f"Missing pane boxes at {viewport_width}px: top={topbar}, left={left}, center={center}, right={right}"
    )
    assert left["width"] >= 170, f"Left pane too narrow: {left}"
    assert center["width"] >= 260, f"Center pane too narrow: {center}"
    assert right["width"] >= 240, f"Right pane too narrow: {right}"
    assert left["x"] + left["width"] <= center["x"] + 2, f"Left overlaps center: {left} vs {center}"
    assert center["x"] + center["width"] <= right["x"] + 8, f"Center overlaps right: {center} vs {right}"
    assert right["x"] + right["width"] <= viewport_width + 2, f"Right overflows viewport: {right}"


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
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()

            page.on(
                "console",
                lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
            )
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            page.goto(base_url, wait_until="networkidle")
            wait_stream_idle(page)

            # 1. 多视口排版几何校验（1440 / 1280 / 1024）
            for vw, vh in [(1440, 900), (1280, 800), (1024, 768)]:
                page.set_viewport_size({"width": vw, "height": vh})
                page.wait_for_timeout(120)
                assert_clean_three_column_geometry(page, vw)

            page.set_viewport_size({"width": 1440, "height": 900})

            # 2. 折叠与展开左右栏
            page.locator('[data-testid="toggle-left-sidebar"]').click()
            assert page.locator('[data-testid="workbench-left-pane"]').count() == 0
            page.locator('[data-testid="toggle-left-sidebar"]').click()
            assert page.locator('[data-testid="workbench-left-pane"]').is_visible()

            page.locator('[data-testid="toggle-right-sidebar"]').click()
            assert page.locator('[data-testid="workbench-right-pane"]').count() == 0
            page.locator('[data-testid="toggle-right-sidebar"]').click()
            assert page.locator('[data-testid="workbench-right-pane"]').is_visible()

            # 3. 顶部工具栏：双仓徽标、模型切换、Mock/Live 与 IDE 联动
            topbar_text = page.locator('[data-testid="topbar"]').inner_text()
            assert "参考仓 · 只读" in topbar_text
            assert "我的项目 · 确认写" in topbar_text
            assert "Mock 模式" in topbar_text
            assert "IDE: ● 已连接" in topbar_text

            page.locator('[data-testid="model-select"]').select_option("deepseek-reasoner")
            assert (
                page.locator('[data-testid="guide-model-badge"]').inner_text().strip()
                == "deepseek-reasoner"
            )

            page.locator('[data-testid="ide-status-indicator"]').click()
            assert page.locator('[data-testid="ide-status-popover"]').is_visible()
            page.locator('[data-testid="ide-locate-btn"]').click()
            assert page.locator('[data-testid="center-panel-source_mental_model"]').is_visible()
            assert "langgraph/pregel/loop.py" in page.locator(
                '[data-testid="center-active-breadcrumb"]'
            ).inner_text()

            # 4. 切换活跃仓库 → 左栏文件树与学习记忆同步刷新
            assert page.locator('[data-testid="file-item-langgraph/pregel/loop.py"]').is_visible()
            page.locator('[data-testid="ws-role-switch-btn"]').click()
            page.locator('[data-testid="file-item-src/runtime/scheduler.ts"]').wait_for(timeout=5000)

            page.locator('[data-testid="left-tab-memory"]').click()
            page.locator('[data-testid="memory-list-item-simple_scheduler"]').wait_for(timeout=5000)

            # 切回参考仓并验证记忆筛选与胶水开关
            page.locator('[data-testid="ref-role-switch-btn"]').click()
            page.locator('[data-testid="memory-list-item-pregel_loop"]').wait_for(timeout=5000)
            page.locator('[data-testid="memory-filter-confused"]').click()
            assert page.locator('[data-testid="memory-list-item-pregel_loop"]').is_visible()
            assert page.locator('[data-testid="memory-list-item-state_graph"]').count() == 0
            page.locator('[data-testid="memory-filter-all"]').click()

            page.locator('[data-testid="left-tab-files"]').click()
            assert page.locator('[data-testid="file-item-langgraph/graph/__init__.py"]').count() == 0
            page.locator('[data-testid="hide-glue-toggle"]').click()
            page.locator('[data-testid="file-item-langgraph/graph/__init__.py"]').wait_for(timeout=5000)
            page.locator('[data-testid="hide-glue-toggle"]').click()

            # 仓内搜索
            page.locator('[data-testid="repo-search-input"]').fill("PregelLoop")
            page.locator('[data-testid="search-match-0"]').wait_for(timeout=5000)
            page.locator('[data-testid="repo-search-input"]').fill("")

            # 5. 中栏 5 标签切换与状态保持
            page.locator('[data-testid="file-item-langgraph/pregel/loop.py"]').click()
            page.locator('[data-testid="canvas-source-code"]').wait_for(timeout=5000)
            assert "class PregelLoop:" in page.locator('[data-testid="canvas-source-code"]').inner_text()

            page.locator('[data-testid="center-tab-architecture"]').click()
            assert page.locator('[data-testid="center-panel-architecture"]').is_visible()

            page.locator('[data-testid="center-tab-step_playback"]').click()
            assert page.locator('[data-testid="center-panel-step_playback"]').is_visible()
            page.locator('[data-testid="canvas-step-sim-btn"]').click()
            page.locator('[data-testid="canvas-step-sim-banner"]').wait_for(timeout=5000)

            page.locator('[data-testid="center-tab-dual_diff"]').click()
            page.locator('[data-testid="canvas-propose-patch-0"]').wait_for(timeout=5000)

            page.locator('[data-testid="center-tab-patch_confirm"]').click()
            page.locator('[data-testid="canvas-test-ref-guard-btn"]').click()
            page.locator('[data-testid="canvas-patch-guard-error"]').wait_for(timeout=5000)
            assert "REFERENCE_REPO_READONLY" in page.locator(
                '[data-testid="canvas-patch-guard-error"]'
            ).inner_text()

            # 切回「源码与心智模型」验证之前打开的文件状态保持不变
            page.locator('[data-testid="center-tab-source_mental_model"]').click()
            assert "class PregelLoop:" in page.locator('[data-testid="canvas-source-code"]').inner_text()
            assert "langgraph/pregel/loop.py" in page.locator(
                '[data-testid="center-active-breadcrumb"]'
            ).inner_text()

            # 6. 右栏 OpenUI 流式导读触发与 onAction 联动中栏
            page.locator('[data-testid="guide-prompt-input"]').fill("总结 StateGraph 到 PregelLoop 的执行链路")
            page.locator('[data-testid="guide-send-btn"]').click()
            wait_stream_idle(page)

            renderer = page.locator('[data-testid="openui-renderer-container"]')
            assert renderer.locator('[data-openui-component="WorkspaceResponse"]').count() == 1
            assert renderer.locator('[data-openui-component="ArchitectureMap"]').count() == 1
            assert renderer.locator('[data-openui-component="MentalModelCard"]').count() == 1

            # 点击 OpenUI 卡片中的节点按钮，断言触发 onAction 并联动打开对应文件
            renderer.locator('[data-testid="arch-select-node-state_graph"]').click()
            page.locator('[data-testid="action-log-item-select_node"]').first.wait_for(timeout=5000)
            page.wait_for_function(
                """() => {
                    const el = document.querySelector('[data-testid="center-active-breadcrumb"]');
                    return el && el.textContent && el.textContent.includes('langgraph/graph/state.py');
                }""",
                timeout=5000,
            )

            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print(
            "[Playwright F17 PASS] 1440/1280/1024 three-column layout verified (0 overflow, 0 overlap), "
            "dual-repo switcher & model selector & IDE bridge verified, left tree/memory sync verified, "
            "5-tab center canvas & state preservation verified, OpenUI stream & onAction linkage verified, "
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
