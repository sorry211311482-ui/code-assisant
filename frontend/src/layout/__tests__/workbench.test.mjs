import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "../../..");

let viteServer;
let storeMod;
let layoutMod;
let topBarMod;
let leftSidebarMod;
let centerCanvasMod;
let rightGuideMod;
let appMod;
let fixturesMod;

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  fixturesMod = await viteServer.ssrLoadModule("/src/mocks/fixtures.ts");
  storeMod = await viteServer.ssrLoadModule("/src/state/workbenchStore.ts");
  layoutMod = await viteServer.ssrLoadModule("/src/layout/WorkbenchLayout.tsx");
  topBarMod = await viteServer.ssrLoadModule("/src/components/TopBar.tsx");
  leftSidebarMod = await viteServer.ssrLoadModule("/src/components/LeftSidebar.tsx");
  centerCanvasMod = await viteServer.ssrLoadModule("/src/components/CenterCanvas.tsx");
  rightGuideMod = await viteServer.ssrLoadModule("/src/components/RightGuidePanel.tsx");
  appMod = await viteServer.ssrLoadModule("/src/App.tsx");
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

describe("F17: Workbench store — dual-repo, model, tabs & state preservation", () => {
  it("defines all 5 center canvas tabs and default workbench state", () => {
    const tabIds = storeMod.CENTER_TABS.map((t) => t.id);
    assert.deepEqual(tabIds, [
      "architecture",
      "source_mental_model",
      "step_playback",
      "dual_diff",
      "patch_confirm",
    ]);

    const store = storeMod.createWorkbenchStore();
    const state = store.getState();
    assert.equal(state.selectedModel, "deepseek-chat");
    assert.equal(state.centerTab, "architecture");
    assert.equal(state.leftTab, "files");
    assert.equal(state.leftCollapsed, false);
    assert.equal(state.rightCollapsed, false);
    assert.equal(state.rightPanelWidth, 400);
    assert.equal(state.hideGlueFiles, true);
  });

  it("switches active reference/workspace repo and model cleanly", () => {
    const store = storeMod.createWorkbenchStore();
    store.getState().setRepos(fixturesMod.MOCK_REPOS);

    assert.equal(store.getState().referenceRepoId, "repo_ref_01");
    assert.equal(store.getState().workspaceRepoId, "repo_ws_01");
    assert.equal(storeMod.selectActiveRepoId(store.getState()), "repo_ref_01");

    store.getState().setActiveRepoRole("workspace");
    assert.equal(storeMod.selectActiveRepoId(store.getState()), "repo_ws_01");
    assert.equal(storeMod.selectActiveRepo(store.getState())?.role, "workspace");

    store.getState().setSelectedModel("deepseek-reasoner");
    assert.equal(store.getState().selectedModel, "deepseek-reasoner");
  });

  it("preserves file selection, cached slices, and sidebar state across center tab switches", () => {
    const store = storeMod.createWorkbenchStore();
    store.getState().setRepos(fixturesMod.MOCK_REPOS);

    store.getState().setActiveFile({
      repo_id: "repo_ref_01",
      path: "langgraph/pregel/loop.py",
      start_line: 15,
      end_line: 22,
      node_id: "pregel_loop",
    });
    store.getState().setCenterTab("source_mental_model");
    store.getState().setTabScrollTop("source_mental_model", 240);
    store.getState().setCenterTab("dual_diff");
    store.getState().setCenterTab("patch_confirm");
    store.getState().setCenterTab("step_playback");
    store.getState().setCenterTab("source_mental_model");

    const state = store.getState();
    assert.equal(state.centerTab, "source_mental_model");
    assert.equal(state.activeFile?.path, "langgraph/pregel/loop.py");
    assert.equal(state.activeFile?.start_line, 15);
    assert.equal(state.activeNodeId, "pregel_loop");
    assert.equal(state.tabScrollTops.source_mental_model, 240);
  });

  it("clamps right panel width and toggles sidebar collapse states", () => {
    const store = storeMod.createWorkbenchStore();
    store.getState().setRightPanelWidth(120);
    assert.equal(store.getState().rightPanelWidth, storeMod.MIN_RIGHT_PANEL_WIDTH);

    store.getState().setRightPanelWidth(999);
    assert.equal(store.getState().rightPanelWidth, storeMod.MAX_RIGHT_PANEL_WIDTH);

    store.getState().toggleLeftCollapsed();
    store.getState().toggleRightCollapsed();
    assert.equal(store.getState().leftCollapsed, true);
    assert.equal(store.getState().rightCollapsed, true);
  });
});

describe("F17: Three-column WorkbenchLayout & TopBar/LeftSidebar/CenterCanvas/RightGuidePanel", () => {
  it("renders three-column layout and respects collapsed states", () => {
    const expandedHtml = renderToStaticMarkup(
      React.createElement(layoutMod.WorkbenchLayout, {
        topBar: React.createElement("div", null, "TOP_SLOT"),
        leftSidebar: React.createElement("div", null, "LEFT_SLOT"),
        centerCanvas: React.createElement("div", null, "CENTER_SLOT"),
        rightPanel: React.createElement("div", null, "RIGHT_SLOT"),
        leftCollapsed: false,
        rightCollapsed: false,
        rightPanelWidth: 400,
      })
    );
    assert.match(expandedHtml, /data-testid="workbench-layout"/);
    assert.match(expandedHtml, /TOP_SLOT/);
    assert.match(expandedHtml, /LEFT_SLOT/);
    assert.match(expandedHtml, /CENTER_SLOT/);
    assert.match(expandedHtml, /RIGHT_SLOT/);
    assert.match(expandedHtml, /data-testid="right-resize-handle"/);

    const collapsedHtml = renderToStaticMarkup(
      React.createElement(layoutMod.WorkbenchLayout, {
        topBar: React.createElement("div", null, "TOP_SLOT"),
        leftSidebar: React.createElement("div", null, "LEFT_SLOT"),
        centerCanvas: React.createElement("div", null, "CENTER_SLOT"),
        rightPanel: React.createElement("div", null, "RIGHT_SLOT"),
        leftCollapsed: true,
        rightCollapsed: true,
        rightPanelWidth: 400,
      })
    );
    assert.doesNotMatch(collapsedHtml, /LEFT_SLOT/);
    assert.doesNotMatch(collapsedHtml, /RIGHT_SLOT/);
    assert.match(collapsedHtml, /CENTER_SLOT/);
  });

  it("renders TopBar with reference readonly badge, workspace confirm-write badge, model switcher, Mock/Live & IDE indicator", () => {
    const html = renderToStaticMarkup(
      React.createElement(topBarMod.TopBar, {
        repos: fixturesMod.MOCK_REPOS,
        referenceRepoId: "repo_ref_01",
        workspaceRepoId: "repo_ws_01",
        activeRepoRole: "reference",
        selectedModel: "deepseek-chat",
        dataSourceMode: "mock",
        apiBaseUrl: "http://127.0.0.1:8000",
        health: fixturesMod.MOCK_HEALTH,
        latestIdeContext: fixturesMod.MOCK_IDE_CONTEXT,
        ideJumpPreview: null,
        leftCollapsed: false,
        rightCollapsed: false,
        onSelectReferenceRepo: () => {},
        onSelectWorkspaceRepo: () => {},
        onSetActiveRepoRole: () => {},
        onSelectModel: () => {},
        onToggleDataSourceMode: () => {},
        onRefresh: () => {},
        onToggleLeft: () => {},
        onToggleRight: () => {},
      })
    );

    assert.match(html, /code-assisant/);
    assert.match(html, /data-testid="ref-repo-select"/);
    assert.match(html, /data-testid="ws-repo-select"/);
    assert.match(html, /只读/);
    assert.match(html, /确认写/);
    assert.match(html, /deepseek-chat/);
    assert.match(html, /deepseek-reasoner/);
    assert.match(html, /data-testid="mode-toggle-btn"/);
    assert.match(html, /Mock/);
    assert.match(html, /data-testid="ide-status-indicator"/);
    assert.match(html, /已连接/);
  });

  it("renders LeftSidebar file tree mode and learning memory mode with mastery filters", () => {
    const filesHtml = renderToStaticMarkup(
      React.createElement(leftSidebarMod.LeftSidebar, {
        activeRepo: fixturesMod.MOCK_REPOS[0],
        activeRepoRole: "reference",
        hasWorkspaceRepo: true,
        leftTab: "files",
        hideGlue: true,
        hiddenGlueCount: 14,
        searchQuery: "",
        searchResults: [],
        searching: false,
        fileTree: fixturesMod.MOCK_FILE_TREES.repo_ref_01.nodes,
        loadingTree: false,
        activeFilePath: "langgraph/pregel/loop.py",
        memories: fixturesMod.MOCK_LEARNING_MEMORIES.repo_ref_01,
        memoryFilter: "all",
        loadingMemories: false,
        onSwitchRepoRole: () => {},
        onTabChange: () => {},
        onToggleHideGlue: () => {},
        onSearchQueryChange: () => {},
        onSelectFile: () => {},
        onMemoryFilterChange: () => {},
        onSelectMemory: () => {},
      })
    );
    assert.match(filesHtml, /data-testid="left-tab-files"/);
    assert.match(filesHtml, /data-testid="left-tab-memory"/);
    assert.match(filesHtml, /loop\.py/);
    assert.match(filesHtml, /14/);

    const memoryHtml = renderToStaticMarkup(
      React.createElement(leftSidebarMod.LeftSidebar, {
        activeRepo: fixturesMod.MOCK_REPOS[0],
        activeRepoRole: "reference",
        hasWorkspaceRepo: true,
        leftTab: "memory",
        hideGlue: true,
        hiddenGlueCount: 14,
        searchQuery: "",
        searchResults: [],
        searching: false,
        fileTree: fixturesMod.MOCK_FILE_TREES.repo_ref_01.nodes,
        loadingTree: false,
        activeFilePath: "langgraph/pregel/loop.py",
        memories: fixturesMod.MOCK_LEARNING_MEMORIES.repo_ref_01,
        memoryFilter: "confused",
        loadingMemories: false,
        onSwitchRepoRole: () => {},
        onTabChange: () => {},
        onToggleHideGlue: () => {},
        onSearchQueryChange: () => {},
        onSelectFile: () => {},
        onMemoryFilterChange: () => {},
        onSelectMemory: () => {},
      })
    );
    assert.match(memoryHtml, /data-testid="memory-filter-confused"/);
    assert.match(memoryHtml, /PregelLoop/);
    assert.match(memoryHtml, /有困惑/);
  });

  it("renders CenterCanvas with all 5 tabs and honors F19-F23 custom slots", () => {
    const html = renderToStaticMarkup(
      React.createElement(centerCanvasMod.CenterCanvas, {
        activeTab: "architecture",
        activeRepo: fixturesMod.MOCK_REPOS[0],
        referenceRepo: fixturesMod.MOCK_REPOS[0],
        workspaceRepo: fixturesMod.MOCK_REPOS[1],
        activeFile: {
          repo_id: "repo_ref_01",
          path: "langgraph/pregel/loop.py",
          start_line: 8,
        },
        activeNodeId: "pregel_loop",
        fileSlice: {
          ...fixturesMod.MOCK_FILES.repo_ref_01["langgraph/pregel/loop.py"],
          start_line: 1,
          end_line: 24,
        },
        architectureMap: fixturesMod.MOCK_ARCHITECTURE_MAP,
        mentalModel: fixturesMod.MOCK_MENTAL_MODEL,
        stepTrace: fixturesMod.MOCK_STEP_TRACE_REAL,
        dualRepoDiff: fixturesMod.MOCK_DUAL_REPO_DIFF,
        patchProposal: fixturesMod.MOCK_PATCH_PROPOSAL,
        patchGuardError: null,
        patchConfirmResult: null,
        loadingTab: false,
        onTabChange: () => {},
        onSelectNode: () => {},
        onOpenSource: () => {},
        onRunStepTrace: () => {},
        onRequestPatchProposal: () => {},
        onTestReferenceWriteGuard: () => {},
        onConfirmPatch: () => {},
        onRejectPatch: () => {},
        onJumpIde: () => {},
        slots: {
          architecture: React.createElement("div", { "data-testid": "custom-f19-slot" }, "CUSTOM_F19_SLOT"),
        },
      })
    );

    assert.match(html, /骨架地图/);
    assert.match(html, /源码与心智模型/);
    assert.match(html, /步进回放/);
    assert.match(html, /双仓差异/);
    assert.match(html, /写入确认/);
    assert.match(html, /CUSTOM_F19_SLOT/);
  });

  it("renders RightGuidePanel with OpenUIRenderer, quick chips, and prompt composer", () => {
    const html = renderToStaticMarkup(
      React.createElement(rightGuideMod.RightGuidePanel, {
        selectedModel: "deepseek-reasoner",
        activeRepo: fixturesMod.MOCK_REPOS[0],
        activeFilePath: "langgraph/pregel/loop.py",
        sseEvents: [],
        openuiBuffer: fixturesMod.MOCK_OPENUI_LANG_SCRIPT,
        isStreaming: false,
        streamError: null,
        rendererErrors: [],
        actionLog: [],
        promptDraft: "",
        onPromptDraftChange: () => {},
        onSendPrompt: () => {},
        onStopStream: () => {},
        onOpenUIAction: () => {},
        onRendererErrors: () => {},
      })
    );

    assert.match(html, /data-testid="right-guide-panel"/);
    assert.match(html, /data-testid="openui-renderer-container"/);
    assert.match(html, /data-openui-component="WorkspaceResponse"/);
    assert.match(html, /deepseek-reasoner/);
    assert.match(html, /data-testid="guide-prompt-input"/);
    assert.match(html, /data-testid="guide-send-btn"/);
  });

  it("assembles the complete three-column workbench in App without crashing", () => {
    const html = renderToStaticMarkup(React.createElement(appMod.App));
    assert.match(html, /data-testid="workbench-layout"/);
    assert.match(html, /data-testid="topbar"/);
    assert.match(html, /data-testid="left-sidebar"/);
    assert.match(html, /data-testid="center-canvas"/);
    assert.match(html, /data-testid="right-guide-panel"/);
  });
});
