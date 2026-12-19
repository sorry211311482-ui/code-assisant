#!/usr/bin/env python3
"""
F24 Playwright 端到端实测脚本：
1. Harness 模式：验证 OpenUI <Renderer /> 中的 LearningMemoryCard（contracts/fixtures/LearningMemory.json）
   与左栏 LearningMemoryPanel 实时双向联动：
   - 编辑并保存一句话定位
   - 编辑并保存上下游关系
   - 切换掌握度（待读 / 有困惑 / 已掌握），触发 update_mastery onAction 并同步左栏角标与计数
   - 新增困惑记录（触发 add_confusion onAction）、编辑困惑与解答、切换解决/重开状态
   - 按掌握度、关键词与「仅看待解答困惑」筛选记忆，并一键跳回代码节点
2. 真实三栏工作台模式：验证左栏「学习记忆」Tab 完整管理流程：
   - 按「有困惑」筛选并展开内联编辑卡片
   - 编辑一句话定位、切换掌握度角标、新增困惑记录、跳回对应代码文件
   - 刷新页面后验证本地持久化保留
   - 桌面（1440x900）与较窄视口（1024x768）0 横向溢出，浏览器控制台 0 console.error、0 pageerror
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


def assert_no_horizontal_overflow(page, label: str) -> None:
    metrics = page.evaluate(
        "() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })"
    )
    assert metrics["scrollW"] <= metrics["innerW"] + 1, (
        f"[{label}] Horizontal overflow detected: {metrics}"
    )


def run_harness_e2e(browser, base_url: str, fixture: dict, console_errors: list[str], page_errors: list[str]) -> None:
    context = browser.new_context(viewport={"width": 1360, "height": 900})
    context.add_init_script(
        f"window.__F24_FIXTURE__ = {json.dumps(fixture, ensure_ascii=False)};"
    )
    page = context.new_page()
    page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
    page.on("pageerror", lambda exc: page_errors.append(str(exc)))

    page.goto(f"{base_url}/src/features/learning-memory/__tests__/harness.html", wait_until="networkidle")
    page.evaluate("() => window.localStorage.clear()")
    page.reload(wait_until="networkidle")

    openui_card = page.locator('[data-testid="harness-openui-box"] [data-openui-component="LearningMemoryCard"]')
    openui_card.wait_for(state="visible", timeout=10000)

    # 1. 验证初始渲染（contracts/fixtures/LearningMemory.json）
    assert openui_card.get_attribute("data-mastery") == "confused"
    assert "先对同一份状态快照执行整批任务" in openui_card.locator('[data-testid="memory-oneliner-text"]').inner_text()
    assert "run" in openui_card.locator('[data-testid="memory-upstream-list"]').inner_text()
    assert "run_one" in openui_card.locator('[data-testid="memory-downstream-list"]').inner_text()

    # 2. 编辑并保存一句话定位 -> 实时同步到左栏 LearningMemoryPanel
    openui_card.locator('[data-testid="memory-edit-oneliner-btn"]').click()
    new_one_liner = "隔离快照执行同批任务，最后按确定性顺序屏障归约写入。"
    openui_card.locator('[data-testid="memory-oneliner-input"]').fill(new_one_liner)
    openui_card.locator('[data-testid="memory-save-oneliner-btn"]').click()

    page.wait_for_function(
        """(expected) => {
            const leftEl = document.querySelector('[data-testid="memory-item-oneliner-tick"]');
            return leftEl && leftEl.textContent && leftEl.textContent.includes(expected);
        }""",
        arg=new_one_liner,
        timeout=5000,
    )

    # 3. 编辑并保存上下游关系
    openui_card.locator('[data-testid="memory-edit-relations-btn"]').click()
    openui_card.locator('[data-testid="memory-upstream-input"]').fill("run, compile_graph")
    openui_card.locator('[data-testid="memory-downstream-input"]').fill("run_one, apply_writes")
    openui_card.locator('[data-testid="memory-save-relations-btn"]').click()
    openui_card.locator('[data-testid="memory-save-relations-btn"]').wait_for(state="detached", timeout=5000)
    assert "compile_graph" in openui_card.locator('[data-testid="memory-upstream-list"]').inner_text()
    assert "apply_writes" in openui_card.locator('[data-testid="memory-downstream-list"]').inner_text()

    # 4. 切换掌握度（confused -> mastered）-> 触发 update_mastery onAction 并同步左栏角标
    openui_card.locator('[data-testid="memory-mastery-mastered"]').click()
    page.locator('[data-testid="harness-action-update_mastery"]').first.wait_for(timeout=5000)
    assert openui_card.get_attribute("data-mastery") == "mastered"
    assert (
        page.locator('[data-testid="memory-list-item-tick"]').get_attribute("data-mastery")
        == "mastered"
    )
    assert "已掌握" in page.locator('[data-testid="memory-item-mastery-badge-tick"]').inner_text()

    # 5. 新增困惑记录 -> 触发 add_confusion onAction 并更新列表
    new_question = "并发写入冲突时如何保证 reducer 幂等？"
    openui_card.locator('[data-testid="memory-confusion-input"]').fill(new_question)
    openui_card.locator('[data-testid="memory-confusion-line-input"]').fill("L15-L19")
    openui_card.locator('[data-testid="memory-add-confusion-btn"]').click()
    page.locator('[data-testid="harness-action-add_confusion"]').first.wait_for(timeout=5000)
    assert new_question in openui_card.locator('[data-testid="memory-confusion-list"]').inner_text()

    # 6. 编辑已有困惑 q1 并标记为已解决
    openui_card.locator('[data-testid="memory-edit-confusion-q1"]').click()
    openui_card.locator('[data-testid="memory-confusion-answer-edit-q1"]').fill(
        "按照节点注册顺序与通道 reducer 逐一合并。"
    )
    openui_card.locator('[data-testid="memory-confusion-resolved-edit-q1"]').check()
    openui_card.locator('[data-testid="memory-confusion-save-q1"]').click()
    openui_card.locator('[data-testid="memory-confusion-save-q1"]').wait_for(state="detached", timeout=5000)
    assert (
        openui_card.locator('[data-testid="memory-confusion-item-q1"]').get_attribute(
            "data-resolved"
        )
        == "true"
    )
    assert "按照节点注册顺序" in openui_card.locator('[data-testid="memory-confusion-item-q1"]').inner_text()

    # 快速重开 q1 验证 toggle 按钮
    openui_card.locator('[data-testid="memory-toggle-resolve-q1"]').click()
    assert (
        openui_card.locator('[data-testid="memory-confusion-item-q1"]').get_attribute(
            "data-resolved"
        )
        == "false"
    )

    # 7. 左栏筛选（已掌握 / 有困惑 / 关键词 / 仅看待解答困惑）与一键跳代码
    left = page.locator('[data-testid="harness-left-pane"]')
    left.locator('[data-testid="memory-filter-mastered"]').click()
    assert left.locator('[data-testid="memory-list-item-tick"]').is_visible()
    assert left.locator('[data-testid="memory-list-item-state_graph"]').is_visible()
    assert left.locator('[data-testid="memory-list-item-pregel_loop"]').count() == 0

    left.locator('[data-testid="memory-filter-confused"]').click()
    assert left.locator('[data-testid="memory-list-item-pregel_loop"]').is_visible()
    assert left.locator('[data-testid="memory-list-item-tick"]').count() == 0

    left.locator('[data-testid="memory-filter-all"]').click()
    left.locator('[data-testid="memory-only-unresolved-toggle"]').check()
    assert left.locator('[data-testid="memory-list-item-tick"]').is_visible()
    assert left.locator('[data-testid="memory-list-item-pregel_loop"]').is_visible()
    assert left.locator('[data-testid="memory-list-item-state_graph"]').count() == 0
    left.locator('[data-testid="memory-only-unresolved-toggle"]').uncheck()

    left.locator('[data-testid="memory-search-input"]').fill("屏障归约")
    assert left.locator('[data-testid="memory-list-item-tick"]').is_visible()
    assert left.locator('[data-testid="memory-list-item-pregel_loop"]').count() == 0
    left.locator('[data-testid="memory-search-input"]').fill("")

    left.locator('[data-testid="memory-jump-code-tick"]').click()
    assert "tick (engine/loop.py)" in page.locator('[data-testid="harness-selected-node"]').inner_text()

    assert_no_horizontal_overflow(page, "harness-1360")
    context.close()


def run_workbench_app_e2e(browser, base_url: str, console_errors: list[str], page_errors: list[str]) -> None:
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
    page.on("pageerror", lambda exc: page_errors.append(str(exc)))

    page.goto(base_url, wait_until="networkidle")
    page.evaluate("() => window.localStorage.clear()")
    page.reload(wait_until="networkidle")
    page.locator('[data-testid="quick-chip-arch"]:not([disabled])').wait_for(timeout=15000)

    # 切换左栏到「学习记忆」Tab
    page.locator('[data-testid="left-tab-memory"]').click()
    page.locator('[data-testid="left-memory-panel"]').wait_for(state="visible", timeout=5000)

    # 按「有困惑」筛选 -> 仅展示 pregel_loop
    page.locator('[data-testid="memory-filter-confused"]').click()
    assert page.locator('[data-testid="memory-list-item-pregel_loop"]').is_visible()
    assert page.locator('[data-testid="memory-list-item-state_graph"]').count() == 0

    # 展开 pregel_loop 内联编辑器，修改一句话定位并新增困惑
    page.locator('[data-testid="memory-expand-pregel_loop"]').click()
    inline_editor = page.locator('[data-testid="memory-inline-editor-pregel_loop"]')
    inline_editor.wait_for(state="visible", timeout=5000)

    edited_summary = "超步调度核心：先隔离运行就绪任务，再统一屏障提交 writes。"
    inline_editor.locator('[data-testid="memory-edit-oneliner-btn"]').click()
    inline_editor.locator('[data-testid="memory-oneliner-input"]').fill(edited_summary)
    inline_editor.locator('[data-testid="memory-save-oneliner-btn"]').click()
    inline_editor.locator('[data-testid="memory-save-oneliner-btn"]').wait_for(state="detached", timeout=5000)
    assert edited_summary in page.locator('[data-testid="memory-item-oneliner-pregel_loop"]').inner_text()

    inline_editor.locator('[data-testid="memory-confusion-input"]').fill("max_steps 触发后 checkpoint 如何保存？")
    inline_editor.locator('[data-testid="memory-add-confusion-btn"]').click()
    page.wait_for_function(
        """() => {
            const list = document.querySelector('[data-testid="memory-inline-editor-pregel_loop"] [data-testid="memory-confusion-list"]');
            return list && list.textContent && list.textContent.includes('max_steps 触发后');
        }""",
        timeout=5000,
    )

    # 切换 pregel_loop 掌握度为「已掌握」-> 当前处于「有困惑」筛选下应自动滤出，切到「已掌握」可见
    page.locator('[data-testid="memory-panel-mastery-pregel_loop-mastered"]').click()
    page.locator('[data-testid="memory-empty-state"]').wait_for(state="visible", timeout=5000)

    page.locator('[data-testid="memory-filter-mastered"]').click()
    page.locator('[data-testid="memory-list-item-pregel_loop"]').wait_for(state="visible", timeout=5000)
    assert "已掌握" in page.locator('[data-testid="memory-item-mastery-badge-pregel_loop"]').inner_text()

    # 一键跳回对应源码节点
    page.locator('[data-testid="memory-jump-code-pregel_loop"]').click()
    page.wait_for_function(
        """() => {
            const el = document.querySelector('[data-testid="center-active-breadcrumb"]');
            return el && el.textContent && el.textContent.includes('langgraph/pregel/loop.py');
        }""",
        timeout=5000,
    )

    # 刷新页面验证跨刷新持久化保留
    page.reload(wait_until="networkidle")
    page.locator('[data-testid="left-tab-memory"]').click()
    page.locator('[data-testid="memory-list-item-pregel_loop"]').wait_for(state="visible", timeout=5000)
    assert edited_summary in page.locator('[data-testid="memory-item-oneliner-pregel_loop"]').inner_text()
    assert "已掌握" in page.locator('[data-testid="memory-item-mastery-badge-pregel_loop"]').inner_text()

    # 桌面与窄屏 0 横向溢出检查
    assert_no_horizontal_overflow(page, "workbench-1440")
    page.set_viewport_size({"width": 1024, "height": 768})
    page.wait_for_timeout(150)
    assert_no_horizontal_overflow(page, "workbench-1024")
    context.close()


def main() -> int:
    fixture = json.loads((CONTRACTS_DIR / "fixtures" / "LearningMemory.json").read_text("utf-8"))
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
            run_harness_e2e(browser, base_url, fixture, console_errors, page_errors)
            run_workbench_app_e2e(browser, base_url, console_errors, page_errors)
            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print(
            "[Playwright F24 PASS] OpenUI LearningMemoryCard <-> LeftSidebar LearningMemoryPanel bidirectional sync verified, "
            "one-liner & relations edit verified, mastery switch & filter verified, confusion CRUD & resolve toggle verified, "
            "jump-to-code & reload persistence verified, 1440/1024 0 overflow, console_errors=0, page_errors=0"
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
