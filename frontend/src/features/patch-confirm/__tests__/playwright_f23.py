#!/usr/bin/env python3
"""
F23 PatchConfirmCard Playwright 端到端实测脚本：
1. 验证 Unified Diff 增删行着色（新增绿/删除红/hunk 蓝）与风险等级、影响文件摘要展示
2. 验证未勾选二次确认框前「确认写入 <target_path>」按钮禁用且禁止提交；勾选后显式确认触发 confirm_patch 动作与 confirmed_by_user=true，展示原子落盘成功态与 IDE 跳转按钮
3. 验证点击「取消/放弃提案」进入取消态，触发 reject_patch 且绝不调用 confirm 接口
4. 验证参考仓（role=reference）展示 🔒 只读拦截提示且隐藏写入确认按钮
5. 验证 TOKEN_EXPIRED（倒计时过期）、403 CONFIRM_TOKEN_INVALID 与 409 FILE_CONFLICT（SHA-256 变更）错误回显及重试引导按钮
6. 验证通过 OpenUIRenderer（codeGuideLibrary）渲染 PatchConfirmCard 并经动作总线派发 confirm_patch，控制台 0 console.error、0 pageerror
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
    patch_fixture = json.loads((CONTRACTS_DIR / "fixtures" / "PatchProposal.json").read_text("utf-8"))

    port = pick_free_port()
    base_url = f"http://127.0.0.1:{port}/src/features/patch-confirm/__tests__/harness.html"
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
            context = browser.new_context(viewport={"width": 1280, "height": 900})
            context.add_init_script(
                f"window.__F23_FIXTURE__ = {json.dumps(patch_fixture, ensure_ascii=False)};"
            )
            page = context.new_page()

            page.on(
                "console",
                lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
            )
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            page.goto(base_url, wait_until="networkidle")

            card = page.locator('[data-openui-component="PatchConfirmCard"]')
            card.wait_for(timeout=10000)

            # 1. Unified Diff 增删着色 + 风险摘要 + 未勾选前禁用确认
            assert "app/runner.py" in page.locator('[data-testid="patch-target-path"]').inner_text()
            assert page.locator('[data-testid="patch-risk-level"]').get_attribute("data-risk-level") == "high"
            impact_text = page.locator('[data-testid="patch-impact-summary"]').inner_text()
            assert "+3" in impact_text and "-1" in impact_text

            add_line = page.locator('[data-diff-line-type="add"]').first
            del_line = page.locator('[data-diff-line-type="del"]').first
            hunk_line = page.locator('[data-diff-line-type="hunk"]').first
            assert add_line.is_visible() and del_line.is_visible() and hunk_line.is_visible()

            add_bg = add_line.evaluate("el => window.getComputedStyle(el).backgroundColor")
            del_bg = del_line.evaluate("el => window.getComputedStyle(el).backgroundColor")
            assert "16, 185, 129" in add_bg, f"Expected green add diff bg, got: {add_bg}"
            assert "239, 68, 68" in del_bg, f"Expected red del diff bg, got: {del_bg}"

            confirm_btn = page.locator('[data-testid="patch-confirm-btn"]')
            assert "确认写入 app/runner.py" in confirm_btn.inner_text()
            assert confirm_btn.is_disabled(), "Confirm button MUST be disabled before checkbox ack"
            assert page.locator('[data-testid="patch-gate-hint"]').is_visible()

            # 勾选二次确认框 → 启用并提交 confirm_patch
            page.locator('[data-testid="patch-ack-checkbox"]').check()
            assert confirm_btn.is_enabled()
            confirm_btn.click()

            page.locator('[data-testid="patch-applied-banner"]').wait_for(timeout=5000)
            applied_text = page.locator('[data-testid="patch-applied-banner"]').inner_text()
            assert "1234abcd" in applied_text
            assert "app/runner.py" in applied_text

            confirm_calls_text = page.locator('[data-testid="harness-confirm-calls"]').inner_text()
            assert '"confirmed_by_user":true' in confirm_calls_text
            assert '"proposal_id":"prop_f23_active_01"' in confirm_calls_text
            assert '"confirm_token":"cfm_f23_active_token_01"' in confirm_calls_text

            page.locator('[data-testid="harness-action-confirm_patch"]').first.wait_for(timeout=3000)
            page.locator('[data-testid="patch-jump-ide-btn"]').click()
            page.locator('[data-testid="harness-action-jump_ide"]').first.wait_for(timeout=3000)

            # 2. 拒绝/取消提案（不触发落盘）
            page.locator('[data-testid="harness-scenario-active_reject"]').click()
            page.locator('[data-testid="patch-reject-btn"]').click()
            page.locator('[data-testid="patch-rejected-banner"]').wait_for(timeout=3000)
            assert "未修改任何本地文件" in page.locator('[data-testid="patch-rejected-banner"]').inner_text()
            assert page.locator('[data-testid="harness-confirm-calls"]').inner_text() == "confirmCalls=[]"
            page.locator('[data-testid="harness-action-reject_patch"]').first.wait_for(timeout=3000)

            # 3. 参考仓严格只读阻断
            page.locator('[data-testid="harness-scenario-reference_readonly"]').click()
            assert page.locator('[data-testid="patch-reference-readonly-badge"]').is_visible()
            ref_banner = page.locator('[data-testid="patch-reference-readonly-banner"]')
            assert ref_banner.is_visible()
            assert "REFERENCE_REPO_READONLY" in ref_banner.inner_text()
            assert page.locator('[data-testid="patch-confirm-btn"]').count() == 0
            assert page.locator('[data-testid="patch-ack-checkbox"]').count() == 0

            # 4a. 本地 Token 倒计时已过期（TOKEN_EXPIRED）
            page.locator('[data-testid="harness-scenario-local_expired"]').click()
            err_banner = page.locator('[data-testid="patch-error-banner"]')
            assert err_banner.is_visible()
            assert err_banner.get_attribute("data-error-kind") == "token_expired"
            assert "TOKEN_EXPIRED" in err_banner.inner_text()
            assert page.locator('[data-testid="patch-confirm-btn"]').is_disabled()
            page.locator('[data-testid="patch-retry-propose-btn"]').click()
            page.locator('[data-testid="harness-action-request_patch_proposal"]').first.wait_for(timeout=3000)

            # 4b. 服务端返回 403 CONFIRM_TOKEN_INVALID
            page.locator('[data-testid="harness-scenario-server_token_invalid"]').click()
            page.locator('[data-testid="patch-ack-checkbox"]').check()
            page.locator('[data-testid="patch-confirm-btn"]').click()
            page.locator('[data-testid="patch-error-banner"]').wait_for(timeout=5000)
            assert (
                page.locator('[data-testid="patch-error-banner"]').get_attribute("data-error-kind")
                == "token_expired"
            )
            assert "CONFIRM_TOKEN_INVALID" in page.locator('[data-testid="patch-error-banner"]').inner_text()
            assert "tr_f23_token_invalid" in page.locator('[data-testid="patch-error-banner"]').inner_text()
            assert page.locator('[data-testid="patch-confirm-btn"]').is_disabled()

            # 5. 服务端返回 409 FILE_CONFLICT（SHA-256 变更）
            page.locator('[data-testid="harness-scenario-server_file_conflict"]').click()
            page.locator('[data-testid="patch-ack-checkbox"]').check()
            page.locator('[data-testid="patch-confirm-btn"]').click()
            page.locator('[data-testid="patch-error-banner"]').wait_for(timeout=5000)
            conflict_banner = page.locator('[data-testid="patch-error-banner"]')
            assert conflict_banner.get_attribute("data-error-kind") == "file_conflict"
            conflict_text = conflict_banner.inner_text()
            assert "409" in conflict_text and "FILE_CONFLICT" in conflict_text and "SHA-256" in conflict_text
            assert "999999999999" in conflict_text
            assert page.locator('[data-testid="patch-confirm-btn"]').is_disabled()

            page.locator('[data-testid="patch-reload-propose-btn"]').click()
            page.locator('[data-testid="harness-action-request_patch_proposal"]').first.wait_for(timeout=3000)
            page.locator('[data-testid="patch-open-source-btn"]').click()
            page.locator('[data-testid="harness-action-open_source"]').first.wait_for(timeout=3000)

            # 6. OpenUIRenderer 集成验收
            page.locator('[data-testid="harness-scenario-openui_renderer"]').click()
            openui_box = page.locator('[data-testid="harness-openui-box"]')
            assert openui_box.locator('[data-openui-component="PatchConfirmCard"]').count() == 1
            assert openui_box.locator('[data-testid="patch-confirm-btn"]').is_disabled()
            openui_box.locator('[data-testid="patch-ack-checkbox"]').check()
            openui_box.locator('[data-testid="patch-confirm-btn"]').click()
            openui_box.locator('[data-testid="patch-submitted-banner"]').wait_for(timeout=3000)
            page.locator('[data-testid="harness-action-confirm_patch"]').first.wait_for(timeout=3000)

            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print(
            "[Playwright F23 PASS] Unified Diff green/red coloring, risk & impact summary, "
            "2-step checkbox confirmation gate & confirm_patch, reject/cancel without write, "
            "reference repo readonly block, TOKEN_EXPIRED / CONFIRM_TOKEN_INVALID & 409 FILE_CONFLICT recovery, "
            "and OpenUIRenderer integration verified; console_errors=0, page_errors=0"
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
