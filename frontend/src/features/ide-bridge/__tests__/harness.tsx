import { StrictMode, useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../styles/tokens.css";
import "../../../styles/base.css";
import "../../../styles/workbench.css";
import "../ideBridge.css";
import { TopBar } from "../../../components/TopBar";
import type {
  IdeContextEvent,
  IdeContextLatestResponse,
  IdeJumpResponse,
} from "../../../contracts/types";
import { MOCK_HEALTH, MOCK_REPOS } from "../../../mocks/fixtures";
import { useWorkbenchStore, workbenchStore } from "../../../state/workbenchStore";
import { buildIdeJumpLocally, type JumpEditor } from "../ideBridgeUtils";

const VSCODE_PUSH_EVENT: IdeContextEvent = {
  event_id: "ide_evt_poll_vscode_101",
  editor: "vscode",
  repo_id: "repo_ref_01",
  relative_path: "langgraph/pregel/loop.py",
  file_path: "/workspace/repos/langgraph-reference/langgraph/pregel/loop.py",
  line: 15,
  end_line: 21,
  selection: "writes = []\nfor task in pending:\n    result = task.run(self.channels)",
  received_at: "2026-12-19T12:00:00+08:00",
};

const PYCHARM_PUSH_EVENT: IdeContextEvent = {
  event_id: "ide_evt_poll_pycharm_102",
  editor: "pycharm",
  repo_id: "repo_ws_01",
  relative_path: "src/runtime/scheduler.ts",
  file_path: "/workspace/repos/my-agent-runtime/src/runtime/scheduler.ts",
  line: 8,
  end_line: 14,
  selection: "async runAll(tasks: TaskNode[], state: Record<string, unknown>) {",
  received_at: "2026-12-19T12:05:00+08:00",
};

// 初始化共享工作台仓库列表，初始 IDE 上下文为空（○ 待连接）
workbenchStore.getState().setRepos(MOCK_REPOS);

function HarnessApp() {
  const repos = useWorkbenchStore((s) => s.repos);
  const referenceRepoId = useWorkbenchStore((s) => s.referenceRepoId);
  const workspaceRepoId = useWorkbenchStore((s) => s.workspaceRepoId);
  const activeRepoRole = useWorkbenchStore((s) => s.activeRepoRole);
  const selectedModel = useWorkbenchStore((s) => s.selectedModel);
  const latestIdeContext = useWorkbenchStore((s) => s.latestIdeContext);
  const ideJumpPreview = useWorkbenchStore((s) => s.ideJumpPreview);
  const activeFile = useWorkbenchStore((s) => s.activeFile);
  const centerTab = useWorkbenchStore((s) => s.centerTab);
  const leftCollapsed = useWorkbenchStore((s) => s.leftCollapsed);
  const rightCollapsed = useWorkbenchStore((s) => s.rightCollapsed);

  const serverEventRef = useRef<IdeContextEvent | null>(null);
  const [locatedLog, setLocatedLog] = useState<string[]>([]);
  const [guidePrompts, setGuidePrompts] = useState<string[]>([]);
  const [openedUris, setOpenedUris] = useState<string[]>([]);
  const [jumpCalls, setJumpCalls] = useState<string[]>([]);

  const fetchLatest = useCallback(async (): Promise<IdeContextLatestResponse> => {
    return { event: serverEventRef.current };
  }, []);

  const requestJump = useCallback(
    async (
      repoId: string,
      filePath: string,
      line: number,
      editor: JumpEditor
    ): Promise<IdeJumpResponse> => {
      setJumpCalls((prev) => [...prev, `${editor}:${repoId}:${filePath}:${line}`]);
      const repo = MOCK_REPOS.find((r) => r.repo_id === repoId) ?? MOCK_REPOS[0];
      return buildIdeJumpLocally(repo, filePath, line, editor);
    },
    []
  );

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg-canvas)", color: "var(--text-primary)" }}>
      <TopBar
        repos={repos}
        referenceRepoId={referenceRepoId}
        workspaceRepoId={workspaceRepoId}
        activeRepoRole={activeRepoRole}
        selectedModel={selectedModel}
        dataSourceMode="live"
        apiBaseUrl="http://127.0.0.1:8000"
        health={MOCK_HEALTH}
        latestIdeContext={latestIdeContext}
        ideJumpPreview={ideJumpPreview}
        leftCollapsed={leftCollapsed}
        rightCollapsed={rightCollapsed}
        enableIdePolling={true}
        idePollIntervalMs={300}
        onFetchLatestIdeContext={fetchLatest}
        onRequestIdeJump={requestJump}
        onOpenIdeUri={(uri) => setOpenedUris((prev) => [...prev, uri])}
        onSelectReferenceRepo={(id) => workbenchStore.getState().setReferenceRepoId(id)}
        onSelectWorkspaceRepo={(id) => workbenchStore.getState().setWorkspaceRepoId(id)}
        onSetActiveRepoRole={(role) => workbenchStore.getState().setActiveRepoRole(role)}
        onSelectModel={(m) => workbenchStore.getState().setSelectedModel(m)}
        onToggleDataSourceMode={() => {}}
        onRefresh={() => {}}
        onLocateIdeContext={(evt) => {
          setLocatedLog((prev) => [
            ...prev,
            `${evt.repo_id}:${evt.relative_path}:${evt.line}-${evt.end_line ?? ""}`,
          ]);
        }}
        onOpenGuideEntry={(_evt, prompt) => {
          setGuidePrompts((prev) => [...prev, prompt]);
        }}
        onToggleLeft={() => workbenchStore.getState().toggleLeftCollapsed()}
        onToggleRight={() => workbenchStore.getState().toggleRightCollapsed()}
      />

      <main style={{ maxWidth: 960, margin: "20px auto", padding: 16, display: "grid", gap: 14 }}>
        <section className="wb-panel" style={{ padding: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            data-testid="harness-enqueue-vscode"
            className="wb-btn wb-btn--primary"
            onClick={() => {
              serverEventRef.current = VSCODE_PUSH_EVENT;
            }}
          >
            模拟后端收到 VS Code 选区
          </button>
          <button
            type="button"
            data-testid="harness-enqueue-pycharm"
            className="wb-btn wb-btn--warning"
            onClick={() => {
              serverEventRef.current = PYCHARM_PUSH_EVENT;
            }}
          >
            模拟后端收到 PyCharm 选区
          </button>
          <button
            type="button"
            data-testid="harness-disable-autolocate"
            className="wb-btn"
            onClick={() => {
              workbenchStore.getState().setIdeAutoLocate(false);
              workbenchStore.getState().setCenterTab("architecture");
            }}
          >
            关闭自动定位并回骨架图
          </button>
        </section>

        <section
          data-testid="harness-state-panel"
          className="wb-panel mono"
          style={{ padding: 12, display: "grid", gap: 6, fontSize: 11.5 }}
        >
          <div data-testid="harness-center-tab">centerTab={centerTab}</div>
          <div data-testid="harness-active-role">activeRepoRole={activeRepoRole}</div>
          <div data-testid="harness-active-file">
            activeFile={activeFile ? JSON.stringify(activeFile) : "null"}
          </div>
          <div data-testid="harness-located-log">locatedLog={JSON.stringify(locatedLog)}</div>
          <div data-testid="harness-guide-prompts">guidePrompts={JSON.stringify(guidePrompts)}</div>
          <div data-testid="harness-opened-uris">openedUris={JSON.stringify(openedUris)}</div>
          <div data-testid="harness-jump-calls">jumpCalls={JSON.stringify(jumpCalls)}</div>
        </section>
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HarnessApp />
  </StrictMode>
);
