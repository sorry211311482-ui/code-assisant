import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "../../../..");

const SAMPLE_REPO_REF = {
  repo_id: "repo_ref_01",
  name: "LangGraph (参考仓)",
  root_path: "/workspace/repos/langgraph-reference",
  role: "reference",
  language_hint: "python",
  mounted_at: "2026-12-19T09:00:00+08:00",
  file_count: 148,
};

const SAMPLE_REPO_WS = {
  repo_id: "repo_ws_01",
  name: "MyAgentRuntime (我的项目)",
  root_path: "/workspace/repos/my-agent-runtime",
  role: "workspace",
  language_hint: "typescript",
  mounted_at: "2026-12-19T09:05:00+08:00",
  file_count: 42,
};

const INITIAL_IDE_EVENT = {
  event_id: "ide_evt_initial_001",
  editor: "vscode",
  repo_id: "repo_ref_01",
  relative_path: "langgraph/pregel/loop.py",
  file_path: "/workspace/repos/langgraph-reference/langgraph/pregel/loop.py",
  line: 15,
  end_line: 21,
  selection: "writes = []\nfor task in pending:\n    result = task.run(self.channels)",
  received_at: "2026-12-19T09:40:00+08:00",
};

const NEW_PYCHARM_IDE_EVENT = {
  event_id: "ide_evt_pycharm_002",
  editor: "pycharm",
  repo_id: "repo_ws_01",
  relative_path: "src/runtime/scheduler.ts",
  file_path: "/workspace/repos/my-agent-runtime/src/runtime/scheduler.ts",
  line: 8,
  end_line: 14,
  selection: "async runAll(tasks: TaskNode[], state: Record<string, unknown>) {\n  for (const task of tasks) {",
  received_at: "2026-12-19T10:15:00+08:00",
};

let viteServer;
let utilsMod;
let jumpActionsMod;
let setupGuideMod;
let toastMod;
let popoverMod;
let storeMod;
let topBarMod;

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  storeMod = await viteServer.ssrLoadModule("/src/state/workbenchStore.ts");
  topBarMod = await viteServer.ssrLoadModule("/src/components/TopBar.tsx");
  utilsMod = await viteServer.ssrLoadModule("/src/features/ide-bridge/ideBridgeUtils.ts");
  jumpActionsMod = await viteServer.ssrLoadModule("/src/features/ide-bridge/IdeJumpActions.tsx");
  setupGuideMod = await viteServer.ssrLoadModule("/src/features/ide-bridge/IdeSetupGuide.tsx");
  toastMod = await viteServer.ssrLoadModule("/src/features/ide-bridge/IdeContextToast.tsx");
  popoverMod = await viteServer.ssrLoadModule("/src/features/ide-bridge/IdeBridgePopover.tsx");
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

describe("F25: IDE jump URI & CLI command generation and path validation", () => {
  it("builds exact VS Code URI (vscode://file/...) and CLI (code -g ...)", () => {
    const res = utilsMod.buildIdeJumpLocally(
      SAMPLE_REPO_REF,
      "langgraph/pregel/loop.py",
      42,
      "vscode"
    );
    assert.equal(res.editor, "vscode");
    assert.equal(
      res.uri,
      "vscode://file/workspace/repos/langgraph-reference/langgraph/pregel/loop.py:42:1"
    );
    assert.equal(
      res.cli_command,
      'code -g "/workspace/repos/langgraph-reference/langgraph/pregel/loop.py:42"'
    );
  });

  it("builds exact PyCharm URI (pycharm://open?...) and CLI (charm --line ...)", () => {
    const res = utilsMod.buildIdeJumpLocally(
      { root_path: "/Users/dev/my project/" },
      "src/runtime/scheduler.ts",
      18,
      "pycharm"
    );
    assert.equal(res.editor, "pycharm");
    assert.equal(
      res.uri,
      `pycharm://open?file=${encodeURIComponent("/Users/dev/my project/src/runtime/scheduler.ts")}&line=18`
    );
    assert.equal(
      res.cli_command,
      'charm --line 18 "/Users/dev/my project/src/runtime/scheduler.ts"'
    );
  });

  it("sanitizes invalid line numbers and blocks path traversal / sensitive files", () => {
    assert.equal(utilsMod.sanitizeLineNumber(0), 1);
    assert.equal(utilsMod.sanitizeLineNumber(-10), 1);
    assert.equal(utilsMod.sanitizeLineNumber(12.9), 12);
    assert.equal(utilsMod.sanitizeLineNumber(Number.NaN), 1);

    const traversal = utilsMod.validateRelativeFilePath("../../etc/passwd");
    assert.equal(traversal.valid, false);
    assert.equal(traversal.code, "PATH_OUT_OF_BOUNDS");

    const abs = utilsMod.validateRelativeFilePath("/etc/hosts");
    assert.equal(abs.valid, false);
    assert.equal(abs.code, "PATH_OUT_OF_BOUNDS");

    const envFile = utilsMod.validateRelativeFilePath(".env.local");
    assert.equal(envFile.valid, false);
    assert.equal(envFile.code, "SENSITIVE_FILE_BLOCKED");

    const keyFile = utilsMod.validateRelativeFilePath("certs/server.pem");
    assert.equal(keyFile.valid, false);
    assert.equal(keyFile.code, "SENSITIVE_FILE_BLOCKED");

    const safe = utilsMod.validateRelativeFilePath("langgraph/pregel/loop.py");
    assert.equal(safe.valid, true);
  });

  it("generates copyable PyCharm External Tool & VS Code tasks.json setup configs", () => {
    const pycharm = utilsMod.buildPyCharmExternalToolConfig("http://127.0.0.1:8000");
    assert.equal(pycharm.program, "curl");
    assert.match(pycharm.arguments, /http:\/\/127\.0\.0\.1:8000\/api\/ide\/context/);
    assert.match(pycharm.arguments, /\$FilePath\$/);
    assert.match(pycharm.arguments, /\$LineNumber\$/);
    assert.match(pycharm.arguments, /\$SelectedText\$/);
    assert.equal(pycharm.workingDirectory, "$ProjectFileDir$");
    assert.ok(pycharm.steps.length >= 3);

    const vscode = utilsMod.buildVsCodeTaskConfig("http://127.0.0.1:8000/");
    assert.equal(vscode.fileName, ".vscode/tasks.json");
    const parsed = JSON.parse(vscode.json);
    assert.equal(parsed.version, "2.0.0");
    assert.ok(Array.isArray(parsed.tasks) && parsed.tasks.length >= 1);
    assert.match(vscode.json, /http:\/\/127\.0\.0\.1:8000\/api\/ide\/context/);
    assert.match(vscode.json, /\$\{file\}/);
    assert.match(vscode.json, /\$\{lineNumber\}/);
    assert.match(vscode.json, /\$\{selectedText\}/);
  });

  it("fingerprints IDE context events and builds contextual guide prompts", () => {
    const fp1 = utilsMod.getIdeContextFingerprint(INITIAL_IDE_EVENT);
    assert.equal(fp1, "ide_evt_initial_001");
    assert.equal(utilsMod.isNewIdeContextEvent(INITIAL_IDE_EVENT, fp1), false);
    assert.equal(utilsMod.isNewIdeContextEvent(NEW_PYCHARM_IDE_EVENT, fp1), true);

    const prompt = utilsMod.buildGuidePromptFromIdeContext(
      NEW_PYCHARM_IDE_EVENT,
      SAMPLE_REPO_WS.name
    );
    assert.match(prompt, /src\/runtime\/scheduler\.ts/);
    assert.match(prompt, /L8-L14/);
    assert.match(prompt, /runAll/);
  });
});

describe("F25: WorkbenchStore IDE polling, deduplication & auto-locate actions", () => {
  it("records initial IDE context baseline without hijacking active tab", () => {
    const store = storeMod.createWorkbenchStore();
    store.getState().setRepos([SAMPLE_REPO_REF, SAMPLE_REPO_WS]);

    assert.equal(store.getState().idePollingEnabled, true);
    assert.equal(store.getState().ideAutoLocate, true);
    assert.equal(store.getState().ideBridgeStatus, "idle");

    const accepted = store.getState().receiveIdeContextEvent(INITIAL_IDE_EVENT, {
      isInitial: true,
    });
    assert.equal(accepted, true);

    const state = store.getState();
    assert.equal(state.ideBridgeStatus, "connected");
    assert.equal(state.latestIdeContext?.event_id, INITIAL_IDE_EVENT.event_id);
    assert.equal(state.lastSeenIdeEventId, INITIAL_IDE_EVENT.event_id);
    assert.equal(state.ideContextToast, null);
    assert.equal(state.centerTab, "architecture");
  });

  it("auto-locates target repo, file, line range & shows toast when a new IDE context arrives", () => {
    const store = storeMod.createWorkbenchStore();
    store.getState().setRepos([SAMPLE_REPO_REF, SAMPLE_REPO_WS]);
    store.getState().receiveIdeContextEvent(INITIAL_IDE_EVENT, { isInitial: true });

    const accepted = store.getState().receiveIdeContextEvent(NEW_PYCHARM_IDE_EVENT);
    assert.equal(accepted, true);

    const state = store.getState();
    assert.equal(state.latestIdeContext?.event_id, NEW_PYCHARM_IDE_EVENT.event_id);
    assert.equal(state.activeRepoRole, "workspace");
    assert.equal(state.workspaceRepoId, "repo_ws_01");
    assert.equal(state.centerTab, "source_mental_model");
    assert.equal(state.activeFile?.repo_id, "repo_ws_01");
    assert.equal(state.activeFile?.path, "src/runtime/scheduler.ts");
    assert.equal(state.activeFile?.start_line, 8);
    assert.equal(state.activeFile?.end_line, 14);
    assert.equal(state.ideContextToast?.event.event_id, NEW_PYCHARM_IDE_EVENT.event_id);
    assert.equal(state.ideContextToast?.autoLocated, true);
    assert.equal(state.ideContextHistory.length, 2);

    // Duplicate event must be ignored and must not re-open dismissed toast
    store.getState().dismissIdeContextToast();
    assert.equal(store.getState().ideContextToast, null);
    const dupAccepted = store.getState().receiveIdeContextEvent(NEW_PYCHARM_IDE_EVENT);
    assert.equal(dupAccepted, false);
    assert.equal(store.getState().ideContextToast, null);
  });

  it("respects ideAutoLocate=false and allows manual applyIdeContextLocation", () => {
    const store = storeMod.createWorkbenchStore();
    store.getState().setRepos([SAMPLE_REPO_REF, SAMPLE_REPO_WS]);
    store.getState().setIdeAutoLocate(false);

    const accepted = store.getState().receiveIdeContextEvent(NEW_PYCHARM_IDE_EVENT);
    assert.equal(accepted, true);

    let state = store.getState();
    assert.equal(state.centerTab, "architecture");
    assert.equal(state.activeFile, null);
    assert.equal(state.ideContextToast?.autoLocated, false);

    store.getState().applyIdeContextLocation(NEW_PYCHARM_IDE_EVENT);
    state = store.getState();
    assert.equal(state.centerTab, "source_mental_model");
    assert.equal(state.activeRepoRole, "workspace");
    assert.equal(state.activeFile?.path, "src/runtime/scheduler.ts");
    assert.equal(state.activeFile?.start_line, 8);
    assert.equal(state.activeFile?.end_line, 14);
  });

  it("toggles polling and tracks polling error states cleanly", () => {
    const store = storeMod.createWorkbenchStore();
    store.getState().toggleIdePolling();
    assert.equal(store.getState().idePollingEnabled, false);
    store.getState().toggleIdePolling();
    assert.equal(store.getState().idePollingEnabled, true);

    store.getState().setIdeBridgeStatus("error", "无法连接 /api/ide/context/latest");
    assert.equal(store.getState().ideBridgeStatus, "error");
    assert.equal(store.getState().idePollingError, "无法连接 /api/ide/context/latest");
  });
});

describe("F25: IDE bridge UI components (SSR markup assertions)", () => {
  it("renders IdeJumpActions with VS Code & PyCharm toggles, URI link, and CLI copy button", () => {
    const vscodeJump = utilsMod.buildIdeJumpLocally(
      SAMPLE_REPO_REF,
      "langgraph/pregel/loop.py",
      15,
      "vscode"
    );
    const html = renderToStaticMarkup(
      React.createElement(jumpActionsMod.IdeJumpActions, {
        repoId: "repo_ref_01",
        repoRootPath: SAMPLE_REPO_REF.root_path,
        filePath: "langgraph/pregel/loop.py",
        line: 15,
        initialEditor: "vscode",
        initialJump: vscodeJump,
      })
    );
    assert.match(html, /data-testid="ide-editor-vscode"/);
    assert.match(html, /data-testid="ide-editor-pycharm"/);
    assert.match(html, /data-testid="ide-open-uri-btn"/);
    assert.match(html, /data-testid="ide-copy-uri-btn"/);
    assert.match(html, /data-testid="ide-copy-cli-btn"/);
    assert.match(html, /vscode:\/\/file\/workspace\/repos\/langgraph-reference\/langgraph\/pregel\/loop\.py:15:1/);
    assert.match(html, /code -g/);
  });

  it("renders IdeSetupGuide for both PyCharm External Tool and VS Code tasks.json", () => {
    const pycharmHtml = renderToStaticMarkup(
      React.createElement(setupGuideMod.IdeSetupGuide, {
        apiBaseUrl: "http://127.0.0.1:8000",
        initialTab: "pycharm",
      })
    );
    assert.match(pycharmHtml, /data-testid="ide-setup-tab-pycharm"/);
    assert.match(pycharmHtml, /data-testid="ide-setup-tab-vscode"/);
    assert.match(pycharmHtml, /External Tool/);
    assert.match(pycharmHtml, /\$FilePath\$/);
    assert.match(pycharmHtml, /\$LineNumber\$/);
    assert.match(pycharmHtml, /data-testid="ide-setup-copy-btn"/);

    const vscodeHtml = renderToStaticMarkup(
      React.createElement(setupGuideMod.IdeSetupGuide, {
        apiBaseUrl: "http://127.0.0.1:8000",
        initialTab: "vscode",
      })
    );
    assert.match(vscodeHtml, /\.vscode\/tasks\.json/);
    assert.match(vscodeHtml, /\$\{lineNumber\}/);
    assert.match(vscodeHtml, /\/api\/ide\/context/);
  });

  it("renders IdeContextToast with file path, line range, selection preview, locate & guide buttons", () => {
    const html = renderToStaticMarkup(
      React.createElement(toastMod.IdeContextToast, {
        event: NEW_PYCHARM_IDE_EVENT,
        repo: SAMPLE_REPO_WS,
        autoLocated: true,
        onLocate: () => {},
        onOpenGuide: () => {},
        onDismiss: () => {},
      })
    );
    assert.match(html, /data-testid="ide-context-toast"/);
    assert.match(html, /PyCharm/);
    assert.match(html, /src\/runtime\/scheduler\.ts/);
    assert.match(html, /L8-L14/);
    assert.match(html, /已自动定位/);
    assert.match(html, /data-testid="ide-toast-locate-btn"/);
    assert.match(html, /data-testid="ide-toast-guide-btn"/);
    assert.match(html, /data-testid="ide-toast-dismiss-btn"/);
  });

  it("renders IdeBridgePopover with context/jump/setup tabs and preserves ide-locate-btn", () => {
    const html = renderToStaticMarkup(
      React.createElement(popoverMod.IdeBridgePopover, {
        apiBaseUrl: "http://127.0.0.1:8000",
        repos: [SAMPLE_REPO_REF, SAMPLE_REPO_WS],
        activeFile: {
          repo_id: "repo_ref_01",
          path: "langgraph/pregel/loop.py",
          start_line: 15,
          end_line: 21,
        },
        latestIdeContext: INITIAL_IDE_EVENT,
        ideJumpPreview: null,
        bridgeStatus: "connected",
        pollingEnabled: true,
        autoLocate: true,
        pollingError: null,
        contextHistory: [INITIAL_IDE_EVENT],
        onClose: () => {},
        onLocateContext: () => {},
        onOpenGuideEntry: () => {},
        onTogglePolling: () => {},
        onToggleAutoLocate: () => {},
        onPollNow: () => {},
      })
    );
    assert.match(html, /data-testid="ide-status-popover"/);
    assert.match(html, /data-testid="ide-popover-tab-context"/);
    assert.match(html, /data-testid="ide-popover-tab-jump"/);
    assert.match(html, /data-testid="ide-popover-tab-setup"/);
    assert.match(html, /data-testid="ide-locate-btn"/);
    assert.match(html, /data-testid="ide-guide-entry-btn"/);
    assert.match(html, /data-testid="ide-polling-toggle"/);
    assert.match(html, /data-testid="ide-autolocate-toggle"/);
  });

  it("keeps TopBar IDE status indicator compatible with F17 connected/idle states", () => {
    const connectedHtml = renderToStaticMarkup(
      React.createElement(topBarMod.TopBar, {
        repos: [SAMPLE_REPO_REF, SAMPLE_REPO_WS],
        referenceRepoId: "repo_ref_01",
        workspaceRepoId: "repo_ws_01",
        activeRepoRole: "reference",
        selectedModel: "deepseek-chat",
        dataSourceMode: "mock",
        apiBaseUrl: "http://127.0.0.1:8000",
        health: null,
        latestIdeContext: INITIAL_IDE_EVENT,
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
    assert.match(connectedHtml, /data-testid="ide-status-indicator"/);
    assert.match(connectedHtml, /IDE: ● 已连接/);

    const idleHtml = renderToStaticMarkup(
      React.createElement(topBarMod.TopBar, {
        repos: [SAMPLE_REPO_REF, SAMPLE_REPO_WS],
        referenceRepoId: "repo_ref_01",
        workspaceRepoId: "repo_ws_01",
        activeRepoRole: "reference",
        selectedModel: "deepseek-chat",
        dataSourceMode: "mock",
        apiBaseUrl: "http://127.0.0.1:8000",
        health: null,
        latestIdeContext: null,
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
    assert.match(idleHtml, /IDE: ○ 待连接/);
  });
});
