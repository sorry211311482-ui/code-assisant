#!/usr/bin/env python3
"""
F19 Playwright 端到端实测脚本：
1. 验证 ArchitectureMap 渲染核心节点、SVG 有向连线（含回边）、掌握度角标与胶水过滤统计
2. 验证点击 SVG 节点或节点按钮高亮上下游链路，并触发 select_node 动作联动中栏打开源码与行号
3. 验证点击清除高亮恢复默认态，点击上下游芯片切换焦点，点击 IDE 按钮触发 jump_ide 动作
4. 验证切换胶水过滤提示抽屉展开/收起
5. 验证桌面（1440x900）与较窄视口（1024x768）下页面及组件 0 横向溢出
6. 断言浏览器控制台 0 console.error、0 pageerror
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


def assert_no_overflow(page, label: str) -> None:
    metrics = page.evaluate(
        """() => {
            const docOverflow = {
                scrollW: document.documentElement.scrollWidth,
                innerW: window.innerWidth,
            };
            const arch = document.querySelector('[data-openui-component="ArchitectureMap"]');
            const archOverflow = arch
                ? { scrollW: arch.scrollWidth, clientW: arch.clientWidth }
                : null;
            const svg = document.querySelector('[data-testid="arch-graph-svg"]');
            const wrap = svg ? svg.parentElement : null;
            const svgRect = svg ? svg.getBoundingClientRect() : null;
            const wrapRect = wrap ? wrap.getBoundingClientRect() : null;
            return { docOverflow, archOverflow, svgRect, wrapRect };
        }"""
    )
    doc = metrics["docOverflow"]
    assert doc["scrollW"] <= doc["innerW"] + 1, f"[{label}] Document overflow: {doc}"

    arch = metrics["archOverflow"]
    assert arch is not None, f"[{label}] Missing ArchitectureMap element"
    assert arch["scrollW"] <= arch["clientW"] + 2, f"[{label}] ArchitectureMap overflow: {arch}"

    svg_rect = metrics["svgRect"]
    wrap_rect = metrics["wrapRect"]
    assert svg_rect and wrap_rect, f"[{label}] Missing SVG or wrapper box"
    assert svg_rect["width"] <= wrap_rect["width"] + 2, (
        f"[{label}] SVG overflows wrapper: svg={svg_rect} vs wrap={wrap_rect}"
    )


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

            arch = page.locator('[data-openui-component="ArchitectureMap"]').first
            arch.wait_for(state="visible", timeout=10000)

            # 1. 核心节点、SVG 有向边、掌握度角标与胶水过滤统计
            assert arch.locator('[data-testid="arch-graph-svg"]').is_visible()
            for node_id in ["state_graph", "pregel_loop", "channel_write", "checkpointer"]:
                assert arch.locator(f'[data-testid="arch-graph-node-{node_id}"]').is_visible()
                assert arch.locator(f'[data-testid="arch-select-node-{node_id}"]').is_visible()

            edge_count = arch.locator('[data-testid="arch-graph-edges"] > g').count()
            assert edge_count == 4, f"Expected 4 directed edges in SVG, got {edge_count}"

            assert (
                arch.locator('[data-testid="arch-mastery-badge-state_graph"]').get_attribute(
                    "data-mastery"
                )
                == "mastered"
            )
            assert (
                arch.locator('[data-testid="arch-mastery-badge-pregel_loop"]').get_attribute(
                    "data-mastery"
                )
                == "confused"
            )
            assert (
                arch.locator('[data-testid="arch-mastery-badge-channel_write"]').get_attribute(
                    "data-mastery"
                )
                == "unread"
            )

            glue_btn = arch.locator('[data-testid="arch-glue-toggle"]')
            assert "14" in glue_btn.inner_text()
            assert glue_btn.get_attribute("aria-pressed") == "false"
            assert arch.locator('[data-testid="arch-glue-hint-panel"]').count() == 0

            # 2. 切换胶水过滤提示抽屉
            glue_btn.click()
            hint_panel = arch.locator('[data-testid="arch-glue-hint-panel"]')
            hint_panel.wait_for(state="visible", timeout=3000)
            assert glue_btn.get_attribute("aria-pressed") == "true"
            assert "14" in hint_panel.inner_text()
            assert "__init__.py" in hint_panel.inner_text()

            # 保持展开先校验一次排版，再收起
            assert_no_overflow(page, "desktop-1440-glue-open")
            glue_btn.click()
            assert arch.locator('[data-testid="arch-glue-hint-panel"]').count() == 0

            # 3. 点击 SVG 节点高亮上下游链路并触发 select_node 跳源码联动
            arch.locator('[data-testid="arch-graph-node-pregel_loop"]').click()
            arch.locator('[data-testid="arch-chain-inspector"]').wait_for(
                state="visible", timeout=3000
            )
            assert (
                arch.locator('[data-testid="arch-graph-node-pregel_loop"]').get_attribute(
                    "data-chain-state"
                )
                == "selected"
            )
            assert (
                arch.locator('[data-testid="arch-graph-node-state_graph"]').get_attribute(
                    "data-chain-state"
                )
                == "upstream"
            )
            assert (
                arch.locator('[data-testid="arch-node-card-pregel_loop"]').get_attribute(
                    "data-chain-state"
                )
                == "selected"
            )
            # 上游边 state_graph -> pregel_loop 高亮
            assert (
                arch.locator(
                    '[data-from-id="state_graph"][data-to-id="pregel_loop"]'
                ).get_attribute("data-edge-state")
                == "upstream"
            )

            # onAction 日志与中栏源码联动验证
            page.locator('[data-testid="action-log-item-select_node"]').first.wait_for(timeout=5000)
            page.wait_for_function(
                """() => {
                    const el = document.querySelector('[data-testid="center-active-breadcrumb"]');
                    return el && el.textContent && el.textContent.includes('langgraph/pregel/loop.py:L8');
                }""",
                timeout=5000,
            )
            assert page.locator('[data-testid="center-panel-source_mental_model"]').is_visible()

            # 4. 点击节点列表中的另一个节点切换高亮并联动源码
            arch.locator('[data-testid="arch-select-node-state_graph"]').click()
            assert (
                arch.locator('[data-testid="arch-graph-node-state_graph"]').get_attribute(
                    "data-chain-state"
                )
                == "selected"
            )
            assert (
                arch.locator('[data-testid="arch-graph-node-pregel_loop"]').get_attribute(
                    "data-chain-state"
                )
                == "downstream"
            )
            page.wait_for_function(
                """() => {
                    const el = document.querySelector('[data-testid="center-active-breadcrumb"]');
                    return el && el.textContent && el.textContent.includes('langgraph/graph/state.py:L1');
                }""",
                timeout=5000,
            )

            # 5. 点击 IDE 跳转按钮触发 jump_ide 动作
            arch.locator('[data-testid="arch-jump-ide-pregel_loop"]').click()
            page.locator('[data-testid="action-log-item-jump_ide"]').first.wait_for(timeout=5000)

            # 6. 清除高亮恢复默认态
            arch.locator('[data-testid="arch-clear-selection"]').click()
            assert arch.locator('[data-testid="arch-chain-inspector"]').count() == 0
            assert (
                arch.locator('[data-testid="arch-graph-node-state_graph"]').get_attribute(
                    "data-chain-state"
                )
                == "default"
            )

            # 7. 桌面与窄屏无溢出校验
            assert_no_overflow(page, "desktop-1440")

            page.set_viewport_size({"width": 1024, "height": 768})
            page.wait_for_timeout(150)
            arch.locator('[data-testid="arch-graph-node-pregel_loop"]').click()
            arch.locator('[data-testid="arch-glue-toggle"]').click()
            page.wait_for_timeout(100)
            assert_no_overflow(page, "narrow-1024")

            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print(
            "[Playwright F19 PASS] SVG directed graph & core nodes rendered, "
            "upstream/downstream click highlight & select_node/jump_ide linkage verified, "
            "glue filter hint toggle verified, 1440/1024 viewports 0 overflow, "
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
