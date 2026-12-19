import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "../../../..");
const contractsRoot = path.resolve(frontendRoot, "../contracts");

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(contractsRoot, relPath), "utf8"));
}

const PATCH_FIXTURE = readJson("fixtures/PatchProposal.json");
const ACTIVE_NOW_MS = Date.parse("2026-12-19T17:05:00+08:00"); // 10 min before PATCH_FIXTURE.expires_at
const EXPIRED_NOW_MS = Date.parse("2026-12-19T17:20:00+08:00"); // 5 min after PATCH_FIXTURE.expires_at

const MULTI_HUNK_LOW_RISK_PROPOSAL = {
  proposal_id: "proposal_low_01",
  repo_id: "repo_ws_01",
  target_path: "docs/notes.md",
  confirm_token: "cfm_valid_low_01",
  expires_at: "2026-12-19T17:15:00+08:00",
  base_sha256: "1111111111111111111111111111111111111111111111111111111111111111",
  risk_summary: "补充开发笔记说明文字，不涉及运行时逻辑。",
  unified_diff: [
    "--- a/docs/notes.md",
    "+++ b/docs/notes.md",
    "@@ -1,3 +1,4 @@",
    " # Notes",
    " ",
    " Initial doc.",
    "+Added clarification note.",
  ].join("\n"),
};

const REFERENCE_REPO_PROPOSAL = {
  ...PATCH_FIXTURE,
  proposal_id: "proposal_ref_blocked_01",
  repo_id: "repo_ref_01",
  target_path: "langgraph/pregel/loop.py",
};

let viteServer;
let utilsMod;
let cardMod;
let viewMod;

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  utilsMod = await viteServer.ssrLoadModule("/src/features/patch-confirm/patchUtils.ts");
  cardMod = await viteServer.ssrLoadModule("/src/features/patch-confirm/PatchConfirmCard.tsx");
  viewMod = await viteServer.ssrLoadModule("/src/openui/components/PatchConfirmCardView.tsx");
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

describe("F23: Unified Diff parser, risk analyzer & submission gate logic", () => {
  it("parses unified diff additions, deletions, hunks, affected files & dual line numbers", () => {
    const parsed = utilsMod.parseUnifiedDiff(PATCH_FIXTURE.unified_diff, PATCH_FIXTURE.target_path);

    assert.equal(parsed.stats.additions, 3);
    assert.equal(parsed.stats.deletions, 1);
    assert.equal(parsed.stats.hunkCount, 1);
    assert.deepEqual(parsed.stats.affectedFiles, ["app/runner.py"]);
    assert.equal(parsed.stats.isNewFile, false);
    assert.equal(parsed.stats.isDeleteFile, false);

    const addLines = parsed.lines.filter((l) => l.type === "add");
    const delLines = parsed.lines.filter((l) => l.type === "del");
    const hunkLines = parsed.lines.filter((l) => l.type === "hunk");

    assert.equal(addLines.length, 3);
    assert.equal(delLines.length, 1);
    assert.equal(hunkLines.length, 1);
    assert.equal(delLines[0].oldLine, 3);
    assert.equal(delLines[0].newLine, null);
    assert.equal(addLines[0].oldLine, null);
    assert.equal(addLines[0].newLine, 3);
    assert.equal(addLines[2].newLine, 5);
  });

  it("assesses risk level and impact summary accurately", () => {
    const highDiff = utilsMod.parseUnifiedDiff(PATCH_FIXTURE.unified_diff, PATCH_FIXTURE.target_path);
    const highRisk = utilsMod.assessPatchRisk({
      targetPath: PATCH_FIXTURE.target_path,
      riskSummary: PATCH_FIXTURE.risk_summary,
      diff: highDiff,
    });
    assert.equal(highRisk.level, "high");
    assert.deepEqual(highRisk.affectedFiles, ["app/runner.py"]);
    assert.ok(highRisk.reasons.length >= 1);

    const lowDiff = utilsMod.parseUnifiedDiff(
      MULTI_HUNK_LOW_RISK_PROPOSAL.unified_diff,
      MULTI_HUNK_LOW_RISK_PROPOSAL.target_path
    );
    const lowRisk = utilsMod.assessPatchRisk({
      targetPath: MULTI_HUNK_LOW_RISK_PROPOSAL.target_path,
      riskSummary: MULTI_HUNK_LOW_RISK_PROPOSAL.risk_summary,
      diff: lowDiff,
    });
    assert.equal(lowRisk.level, "low");
    assert.deepEqual(lowRisk.affectedFiles, ["docs/notes.md"]);
  });

  it("blocks confirmation until explicit checkbox acknowledgement and enforces guards", () => {
    const normalized = utilsMod.normalizePatchProposal(PATCH_FIXTURE);

    // Unchecked -> blocked
    const uncheckedGate = utilsMod.evaluatePatchGate({
      proposal: normalized,
      isStreaming: false,
      isReferenceRepo: false,
      isExpired: false,
      acknowledged: false,
      status: "pending",
      classifiedError: null,
    });
    assert.equal(uncheckedGate.canConfirm, false);
    assert.equal(uncheckedGate.blockReason, "CONFIRMATION_REQUIRED");
    assert.equal(uncheckedGate.canReject, true);

    // Checked -> allowed
    const checkedGate = utilsMod.evaluatePatchGate({
      proposal: normalized,
      isStreaming: false,
      isReferenceRepo: false,
      isExpired: false,
      acknowledged: true,
      status: "pending",
      classifiedError: null,
    });
    assert.equal(checkedGate.canConfirm, true);
    assert.equal(checkedGate.blockReason, null);

    // Reference repo -> blocked even if acknowledged
    const refGate = utilsMod.evaluatePatchGate({
      proposal: normalized,
      isStreaming: false,
      isReferenceRepo: true,
      isExpired: false,
      acknowledged: true,
      status: "pending",
      classifiedError: null,
    });
    assert.equal(refGate.canConfirm, false);
    assert.equal(refGate.blockReason, "REFERENCE_REPO_READONLY");

    // Expired -> blocked even if acknowledged
    const expiredGate = utilsMod.evaluatePatchGate({
      proposal: normalized,
      isStreaming: false,
      isReferenceRepo: false,
      isExpired: true,
      acknowledged: true,
      status: "pending",
      classifiedError: null,
    });
    assert.equal(expiredGate.canConfirm, false);
    assert.equal(expiredGate.blockReason, "TOKEN_EXPIRED");

    // Submitting -> blocked (prevents double-submit of single-use token)
    const submittingGate = utilsMod.evaluatePatchGate({
      proposal: normalized,
      isStreaming: false,
      isReferenceRepo: false,
      isExpired: false,
      acknowledged: true,
      status: "submitting",
      classifiedError: null,
    });
    assert.equal(submittingGate.canConfirm, false);
  });

  it("computes token countdown and classifies TOKEN_EXPIRED, CONFIRM_TOKEN_INVALID, FILE_CONFLICT & REFERENCE_REPO_READONLY", () => {
    const active = utilsMod.computeTokenExpiry(PATCH_FIXTURE.expires_at, ACTIVE_NOW_MS);
    assert.equal(active.valid, true);
    assert.equal(active.expired, false);
    assert.equal(active.formatted, "10:00");

    const expired = utilsMod.computeTokenExpiry(PATCH_FIXTURE.expires_at, EXPIRED_NOW_MS);
    assert.equal(expired.valid, true);
    assert.equal(expired.expired, true);

    const tokenErr = utilsMod.classifyPatchError({
      error: {
        code: "TOKEN_EXPIRED",
        message: "确认令牌已过期",
        hint: "请重新生成补丁提案",
        trace_id: "tr_exp_01",
      },
    });
    assert.equal(tokenErr.kind, "token_expired");
    assert.equal(tokenErr.canRegenerate, true);

    const invalidTokenErr = utilsMod.classifyPatchError({
      error: {
        code: "CONFIRM_TOKEN_INVALID",
        message: "确认令牌无效或已使用",
        hint: "请重新生成提案",
        trace_id: "tr_inv_01",
      },
    });
    assert.equal(invalidTokenErr.kind, "token_expired");
    assert.equal(invalidTokenErr.canRegenerate, true);

    const conflictErr = utilsMod.classifyPatchError({
      error: {
        code: "FILE_CONFLICT",
        message: "目标文件 SHA-256 已变化",
        hint: "请重新读取最新文件并生成 Diff",
        trace_id: "tr_409_01",
      },
    });
    assert.equal(conflictErr.kind, "file_conflict");
    assert.equal(conflictErr.httpStatus, 409);
    assert.equal(conflictErr.canRegenerate, true);
    assert.equal(conflictErr.canOpenSource, true);

    const refErr = utilsMod.classifyPatchError({
      error: {
        code: "REFERENCE_REPO_READONLY",
        message: "参考仓严格只读",
        hint: "仅允许写入 workspace 仓库",
        trace_id: "tr_ref_01",
      },
    });
    assert.equal(refErr.kind, "reference_readonly");
    assert.equal(refErr.canRegenerate, false);
  });
});

describe("F23: PatchConfirmCard UI rendering contracts", () => {
  it("renders colored unified diff, risk level, impact summary, countdown & disabled confirm button before checkbox ack", () => {
    const html = renderToStaticMarkup(
      React.createElement(cardMod.PatchConfirmCard, {
        data: PATCH_FIXTURE,
        nowMs: ACTIVE_NOW_MS,
      })
    );

    assert.match(html, /data-openui-component="PatchConfirmCard"/);
    assert.match(html, /data-testid="patch-target-path"/);
    assert.match(html, /app\/runner\.py/);
    assert.match(html, /data-testid="patch-risk-level"/);
    assert.match(html, /data-risk-level="high"/);
    assert.match(html, /data-testid="patch-impact-summary"/);
    assert.match(html, /\+3/);
    assert.match(html, /-1/);
    assert.match(html, /不可调用的任务将触发带下标的 TypeError/);
    assert.match(html, /data-testid="patch-expiry-countdown"/);
    assert.match(html, /10:00/);

    // Unified Diff colored lines
    assert.match(html, /data-testid="patch-diff-preview"/);
    assert.match(html, /data-diff-line-type="add"/);
    assert.match(html, /data-diff-line-type="del"/);
    assert.match(html, /data-diff-line-type="hunk"/);
    assert.match(html, /data-diff-line-type="context"/);

    // Explicit 2-step confirmation checkbox present & confirm button disabled initially
    assert.match(html, /data-testid="patch-ack-checkbox"/);
    assert.match(
      html,
      /<button[^>]*data-testid="patch-confirm-btn"[^>]*disabled|<button[^>]*disabled[^>]*data-testid="patch-confirm-btn"/
    );
    assert.match(html, /确认写入 app\/runner\.py/);
    assert.match(html, /data-testid="patch-reject-btn"/);
  });

  it("renders reference repo readonly warning and forbids write confirmation", () => {
    const html = renderToStaticMarkup(
      React.createElement(cardMod.PatchConfirmCard, {
        data: REFERENCE_REPO_PROPOSAL,
        repoRole: "reference",
        nowMs: ACTIVE_NOW_MS,
      })
    );

    assert.match(html, /data-testid="patch-reference-readonly-badge"/);
    assert.match(html, /参考仓 · 严格只读/);
    assert.match(html, /data-testid="patch-reference-readonly-banner"/);
    assert.match(html, /REFERENCE_REPO_READONLY/);
    assert.doesNotMatch(html, /data-testid="patch-ack-checkbox"/);
    assert.doesNotMatch(html, /data-testid="patch-confirm-btn"/);
  });

  it("auto-detects reference repo by repo_id prefix even without explicit repoRole prop", () => {
    const html = renderToStaticMarkup(
      React.createElement(viewMod.PatchConfirmCardView, {
        data: REFERENCE_REPO_PROPOSAL,
      })
    );

    assert.match(html, /data-testid="patch-reference-readonly-banner"/);
    assert.doesNotMatch(html, /data-testid="patch-confirm-btn"/);
  });

  it("renders TOKEN_EXPIRED error feedback & regenerate guidance when proposal expires", () => {
    const html = renderToStaticMarkup(
      React.createElement(cardMod.PatchConfirmCard, {
        data: PATCH_FIXTURE,
        nowMs: EXPIRED_NOW_MS,
      })
    );

    assert.match(html, /data-testid="patch-error-banner"/);
    assert.match(html, /data-error-kind="token_expired"/);
    assert.match(html, /TOKEN_EXPIRED|CONFIRM_TOKEN_INVALID/);
    assert.match(html, /data-testid="patch-retry-propose-btn"/);
    assert.match(html, /重新生成 Diff 提案/);
    assert.match(
      html,
      /<button[^>]*data-testid="patch-confirm-btn"[^>]*disabled|<button[^>]*disabled[^>]*data-testid="patch-confirm-btn"/
    );
  });

  it("renders 409 FILE_CONFLICT SHA-256 mismatch banner with reload-and-regenerate recovery actions", () => {
    const html = renderToStaticMarkup(
      React.createElement(cardMod.PatchConfirmCard, {
        data: PATCH_FIXTURE,
        nowMs: ACTIVE_NOW_MS,
        externalError: {
          error: {
            code: "FILE_CONFLICT",
            message: "目标文件自预览后已被外部修改（SHA-256 哈希不一致）。",
            hint: "请重新读取最新文件并重新生成 Unified Diff 提案。",
            trace_id: "tr_conflict_409",
            details: {
              expected_sha256: PATCH_FIXTURE.base_sha256,
              current_sha256: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
            },
          },
        },
      })
    );

    assert.match(html, /data-testid="patch-error-banner"/);
    assert.match(html, /data-error-kind="file_conflict"/);
    assert.match(html, /FILE_CONFLICT/);
    assert.match(html, /409/);
    assert.match(html, /SHA-256/);
    assert.match(html, /tr_conflict_409/);
    assert.match(html, /data-testid="patch-reload-propose-btn"/);
    assert.match(html, /重新读取最新文件并生成 Diff/);
    assert.match(html, /data-testid="patch-open-source-btn"/);
  });

  it("renders applied success state and rejected cancelled state clearly", () => {
    const appliedHtml = renderToStaticMarkup(
      React.createElement(cardMod.PatchConfirmCard, {
        data: PATCH_FIXTURE,
        nowMs: ACTIVE_NOW_MS,
        confirmResult: {
          applied: true,
          repo_id: PATCH_FIXTURE.repo_id,
          target_path: PATCH_FIXTURE.target_path,
          new_sha256: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
          trace_id: "tr_applied_01",
        },
      })
    );
    assert.match(appliedHtml, /data-testid="patch-applied-banner"/);
    assert.match(appliedHtml, /abcdef01/);
    assert.match(appliedHtml, /data-testid="patch-jump-ide-btn"/);

    const rejectedHtml = renderToStaticMarkup(
      React.createElement(cardMod.PatchConfirmCard, {
        data: PATCH_FIXTURE,
        nowMs: ACTIVE_NOW_MS,
        initialStatus: "rejected",
      })
    );
    assert.match(rejectedHtml, /data-testid="patch-rejected-banner"/);
    assert.match(rejectedHtml, /未修改/);
  });

  it("defends against incomplete streaming props without throwing", () => {
    const partials = [
      undefined,
      null,
      {},
      { target_path: "a.ts", unified_diff: null },
      { proposal_id: "p1", expires_at: "not-a-valid-date", base_sha256: 12345 },
      { unified_diff: "@@ -1,2 +1,2\n-old\n+new", risk_summary: null },
    ];
    for (const payload of partials) {
      assert.doesNotThrow(() => {
        const html = renderToStaticMarkup(
          React.createElement(viewMod.PatchConfirmCardView, {
            data: payload,
            isStreaming: true,
          })
        );
        assert.equal(typeof html, "string");
      });
    }
  });
});
