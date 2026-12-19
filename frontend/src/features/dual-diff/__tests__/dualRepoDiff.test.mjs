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

function readFixture(relPath) {
  return JSON.parse(fs.readFileSync(path.join(contractsRoot, relPath), "utf8"));
}

let viteServer;
let diffModelMod;
let diffPanelMod;
let diffViewMod;
let actionsMod;
let fixturesMod;

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  actionsMod = await viteServer.ssrLoadModule("/src/openui/actions.ts");
  fixturesMod = await viteServer.ssrLoadModule("/src/mocks/fixtures.ts");
  diffViewMod = await viteServer.ssrLoadModule("/src/openui/components/DualRepoDiffView.tsx");
  diffModelMod = await viteServer.ssrLoadModule("/src/features/dual-diff/diffModel.ts");
  diffPanelMod = await viteServer.ssrLoadModule("/src/features/dual-diff/DualRepoDiffPanel.tsx");
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

describe("F22: DualRepoDiff data model, severity grading & readonly safety guard", () => {
  it("normalizes contracts/fixtures/DualRepoDiff.json with severity counts and evidence locations", () => {
    const fixture = readFixture("fixtures/DualRepoDiff.json");
    const model = diffModelMod.normalizeDualRepoDiff(fixture);

    assert.equal(model.referenceRepoId, "repo_ref_01");
    assert.equal(model.workspaceRepoId, "repo_workspace_01");
    assert.equal(model.refPath, "engine/loop.py");
    assert.equal(model.workspacePath, "app/runner.py");
    assert.equal(model.isSameRepoWarning, false);
    assert.equal(model.similarities.length, 1);
    assert.equal(model.gaps.length, 3);
    assert.deepEqual(model.severityCounts, {
      all: 3,
      high: 1,
      medium: 1,
      low: 1,
    });

    // Evidence location parsing for colon format (engine/loop.py:23 & app/runner.py:4)
    assert.deepEqual(model.gaps[0].refLocation, {
      filePath: "engine/loop.py",
      line: 23,
      rawRef: "engine/loop.py:23",
    });
    assert.deepEqual(model.gaps[0].workspaceLocation, {
      filePath: "app/runner.py",
      line: 4,
      rawRef: "app/runner.py:4",
    });
    assert.equal(model.gaps[0].canOpenRefSource, true);
    assert.equal(model.gaps[0].canOpenWorkspaceSource, true);
    assert.equal(model.gaps[0].canProposePatch, true);
  });

  it("parses L-prefixed evidence locations from MOCK_DUAL_REPO_DIFF", () => {
    const model = diffModelMod.normalizeDualRepoDiff(fixturesMod.MOCK_DUAL_REPO_DIFF);

    assert.equal(model.gaps[0].refLocation?.filePath, "langgraph/pregel/loop.py");
    assert.equal(model.gaps[0].refLocation?.line, 15);
    assert.equal(model.gaps[0].workspaceLocation?.filePath, "src/runtime/scheduler.ts");
    assert.equal(model.gaps[0].workspaceLocation?.line, 11);

    // Gap 1 has "langgraph/pregel/loop.py L5 & L22" and "src/runtime/scheduler.ts 未限制最大步数..."
    assert.equal(model.gaps[1].refLocation?.line, 5);
    assert.equal(model.gaps[1].workspaceLocation?.filePath, "src/runtime/scheduler.ts");
    assert.equal(model.gaps[1].workspaceLocation?.line, 1);
  });

  it("filters and sorts gaps by high / medium / low severity accurately", () => {
    const fixture = readFixture("fixtures/DualRepoDiff.json");
    const model = diffModelMod.normalizeDualRepoDiff(fixture);

    assert.equal(diffModelMod.filterGapsBySeverity(model.gaps, "all").length, 3);
    assert.deepEqual(
      diffModelMod.filterGapsBySeverity(model.gaps, "high").map((g) => g.severity),
      ["high"]
    );
    assert.deepEqual(
      diffModelMod.filterGapsBySeverity(model.gaps, "medium").map((g) => g.severity),
      ["medium"]
    );
    assert.deepEqual(
      diffModelMod.filterGapsBySeverity(model.gaps, "low").map((g) => g.severity),
      ["low"]
    );

    const unsorted = [model.gaps[2], model.gaps[0], model.gaps[1]];
    assert.deepEqual(
      diffModelMod.sortGapsBySeverity(unsorted).map((g) => g.severity),
      ["high", "medium", "low"]
    );
  });

  it("blocks patch proposals when workspace_path is missing or workspace_repo_id collides with reference_repo_id", () => {
    const unmapped = diffModelMod.normalizeDualRepoDiff({
      reference_repo_id: "repo_ref_01",
      workspace_repo_id: "repo_ws_01",
      module_pair: { ref_path: "engine/loop.py", workspace_path: null },
      similarities: [],
      gaps: [
        {
          title: "缺少对应模块",
          severity: "high",
          ref_evidence: "engine/loop.py:10",
          workspace_status: "尚未创建对应模块",
          suggestion: "新增调度器模块",
        },
      ],
    });
    assert.equal(unmapped.workspacePath, null);
    assert.equal(unmapped.gaps[0].canProposePatch, false);

    const sameRepo = diffModelMod.normalizeDualRepoDiff({
      reference_repo_id: "repo_ref_01",
      workspace_repo_id: "repo_ref_01",
      module_pair: { ref_path: "engine/loop.py", workspace_path: "engine/loop.py" },
      similarities: [],
      gaps: [
        {
          title: "非法指向参考仓",
          severity: "high",
          ref_evidence: "engine/loop.py:10",
          workspace_status: "engine/loop.py:10",
          suggestion: "不得修改参考仓",
        },
      ],
    });
    assert.equal(sameRepo.isSameRepoWarning, true);
    assert.equal(sameRepo.gaps[0].canProposePatch, false);
  });
});

describe("F22: DualRepoDiffView rendering, side-by-side comparison, severity filters & onAction", () => {
  it("renders side-by-side reference (readonly) vs workspace panes, similarities and graded gaps", () => {
    const fixture = readFixture("fixtures/DualRepoDiff.json");
    const html = renderToStaticMarkup(
      React.createElement(diffViewMod.DualRepoDiffView, {
        data: fixture,
        isStreaming: false,
      })
    );

    assert.match(html, /data-openui-component="DualRepoDiff"/);

    // Clear readonly badge for reference repo & confirm-write badge for workspace repo
    assert.match(html, /data-testid="diff-ref-readonly-badge"[^>]*data-readonly="true"/);
    assert.match(html, /只读/);
    assert.match(html, /data-testid="diff-ws-writable-badge"[^>]*data-readonly="false"/);
    assert.match(html, /我的项目/);

    // Side-by-side panes
    assert.match(html, /data-testid="diff-side-by-side"/);
    assert.match(html, /data-testid="diff-pane-reference"/);
    assert.match(html, /data-testid="diff-pane-workspace"/);
    assert.match(html, /engine\/loop\.py/);
    assert.match(html, /app\/runner\.py/);
    assert.match(html, /data-testid="diff-open-pair-btn"/);

    // Similarities
    assert.match(html, /data-testid="diff-similarities-section"/);
    assert.match(html, /都按输入顺序逐个调用任务并收集结果/);

    // Severity filter bar
    assert.match(html, /data-testid="diff-severity-filter-bar"/);
    assert.match(html, /data-testid="diff-filter-all"/);
    assert.match(html, /data-testid="diff-filter-high"/);
    assert.match(html, /data-testid="diff-filter-medium"/);
    assert.match(html, /data-testid="diff-filter-low"/);

    // Graded gaps + patch proposal & source jump entry points
    assert.match(html, /data-testid="diff-gap-card-0"[^>]*data-severity="high"/);
    assert.match(html, /data-testid="diff-gap-card-1"[^>]*data-severity="medium"/);
    assert.match(html, /data-testid="diff-gap-card-2"[^>]*data-severity="low"/);
    assert.match(html, /data-testid="diff-propose-patch-0"[^>]*data-target-repo="repo_workspace_01"/);
    assert.match(html, /data-testid="diff-gap-open-ref-0"/);
    assert.match(html, /data-testid="diff-gap-open-ws-0"/);
  });

  it("supports filtering by severity and collapsing/expanding gap detail drawers", () => {
    const fixture = readFixture("fixtures/DualRepoDiff.json");

    // Filter to high only
    const highOnlyHtml = renderToStaticMarkup(
      React.createElement(diffPanelMod.DualRepoDiffPanel, {
        data: fixture,
        isStreaming: false,
        initialSeverityFilter: "high",
      })
    );
    assert.match(highOnlyHtml, /data-testid="diff-gap-card-0"/);
    assert.doesNotMatch(highOnlyHtml, /data-testid="diff-gap-card-1"/);
    assert.doesNotMatch(highOnlyHtml, /data-testid="diff-gap-card-2"/);

    // Collapse gap-0 while keeping gap-1 expanded
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(diffPanelMod.DualRepoDiffPanel, {
        data: fixture,
        isStreaming: false,
        initialCollapsedGapIds: ["gap-0"],
      })
    );
    assert.match(collapsedHtml, /data-testid="diff-gap-toggle-0"[^>]*aria-expanded="false"/);
    assert.doesNotMatch(collapsedHtml, /data-testid="diff-gap-details-0"/);
    assert.match(collapsedHtml, /data-testid="diff-gap-toggle-1"[^>]*aria-expanded="true"/);
    assert.match(collapsedHtml, /data-testid="diff-gap-details-1"/);

    // Empty filter state on MOCK_DUAL_REPO_DIFF (which has 0 low gaps)
    const emptyLowHtml = renderToStaticMarkup(
      React.createElement(diffPanelMod.DualRepoDiffPanel, {
        data: fixturesMod.MOCK_DUAL_REPO_DIFF,
        isStreaming: false,
        initialSeverityFilter: "low",
      })
    );
    assert.match(emptyLowHtml, /data-testid="diff-empty-filter"/);
    assert.match(emptyLowHtml, /data-testid="diff-reset-filter-btn"/);
  });

  it("builds spec-compliant request_patch_proposal, open_diff_pair, open_source and jump_ide actions", () => {
    const fixture = readFixture("fixtures/DualRepoDiff.json");
    const model = diffModelMod.normalizeDualRepoDiff(fixture);
    const firstGap = model.gaps[0];

    const patchAction = diffModelMod.buildRequestPatchProposalAction(
      model.workspaceRepoId,
      model.workspacePath,
      firstGap.suggestion,
      firstGap.title
    );
    const parsedPatch = actionsMod.parseOpenUIActionEvent(patchAction);
    assert.equal(parsedPatch.ok, true, `request_patch_proposal failed: ${JSON.stringify(parsedPatch)}`);
    assert.deepEqual(parsedPatch.action.params, {
      workspace_repo_id: "repo_workspace_01",
      target_path: "app/runner.py",
      suggestion: "逐个检查任务是否可调用，错误信息包含任务下标。",
    });
    assert.notEqual(parsedPatch.action.params.workspace_repo_id, model.referenceRepoId);

    const pairAction = diffModelMod.buildOpenDiffPairAction(model.refPath, model.workspacePath);
    const parsedPair = actionsMod.parseOpenUIActionEvent(pairAction);
    assert.equal(parsedPair.ok, true, `open_diff_pair failed: ${JSON.stringify(parsedPair)}`);
    assert.deepEqual(parsedPair.action.params, {
      ref_path: "engine/loop.py",
      workspace_path: "app/runner.py",
    });

    const refSourceAction = diffModelMod.buildOpenSourceAction(
      model.referenceRepoId,
      firstGap.refLocation.filePath,
      firstGap.refLocation.line,
      "reference"
    );
    const parsedRefSource = actionsMod.parseOpenUIActionEvent(refSourceAction);
    assert.equal(parsedRefSource.ok, true, `open_source (ref) failed: ${JSON.stringify(parsedRefSource)}`);
    assert.deepEqual(parsedRefSource.action.params, {
      repo_id: "repo_ref_01",
      file_path: "engine/loop.py",
      start_line: 23,
    });

    const wsSourceAction = diffModelMod.buildOpenSourceAction(
      model.workspaceRepoId,
      firstGap.workspaceLocation.filePath,
      firstGap.workspaceLocation.line,
      "workspace"
    );
    const parsedWsSource = actionsMod.parseOpenUIActionEvent(wsSourceAction);
    assert.equal(parsedWsSource.ok, true, `open_source (ws) failed: ${JSON.stringify(parsedWsSource)}`);
    assert.deepEqual(parsedWsSource.action.params, {
      repo_id: "repo_workspace_01",
      file_path: "app/runner.py",
      start_line: 4,
    });

    const ideAction = diffModelMod.buildJumpIdeAction(
      model.referenceRepoId,
      firstGap.refLocation.filePath,
      firstGap.refLocation.line
    );
    const parsedIde = actionsMod.parseOpenUIActionEvent(ideAction);
    assert.equal(parsedIde.ok, true, `jump_ide failed: ${JSON.stringify(parsedIde)}`);
  });

  it("defends against incomplete or malformed streaming nested props without throwing", () => {
    const partialInputs = [
      undefined,
      null,
      {},
      { reference_repo_id: "repo_ref_01" },
      { module_pair: null, similarities: [null, 123, "有效共同点"], gaps: [null, {}] },
      {
        reference_repo_id: "repo_ref_01",
        workspace_repo_id: "repo_ws_01",
        module_pair: { ref_path: "engine/loop.py" },
        gaps: [{ title: "流式半截差异", severity: "unknown_level", ref_evidence: null }],
      },
      {
        reference_repo_id: "repo_ref_01",
        workspace_repo_id: "repo_ref_01",
        module_pair: { ref_path: "engine/loop.py", workspace_path: "engine/loop.py" },
        gaps: [
          {
            title: "同仓冲突测试",
            severity: "high",
            ref_evidence: "engine/loop.py:1",
            workspace_status: "engine/loop.py:1",
            suggestion: "不应生成补丁按钮",
          },
        ],
      },
    ];

    for (const payload of partialInputs) {
      assert.doesNotThrow(() => {
        const html = renderToStaticMarkup(
          React.createElement(diffViewMod.DualRepoDiffView, {
            data: payload,
            isStreaming: true,
          })
        );
        assert.match(html, /data-openui-component="DualRepoDiff"/);
      }, `Crashed on partial payload: ${JSON.stringify(payload)}`);
    }

    // Confirm same-repo payload never renders a patch proposal button
    const sameRepoHtml = renderToStaticMarkup(
      React.createElement(diffViewMod.DualRepoDiffView, {
        data: partialInputs[partialInputs.length - 1],
        isStreaming: false,
      })
    );
    assert.doesNotMatch(sameRepoHtml, /data-testid="diff-propose-patch-0"/);
    assert.match(sameRepoHtml, /data-testid="diff-same-repo-guard"/);
  });
});
