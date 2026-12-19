import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../styles/tokens.css";
import "../../../styles/base.css";
import "../../../styles/workbench.css";
import type { LearningMemoryItem } from "../../../contracts/types";
import { MOCK_LEARNING_MEMORIES } from "../../../mocks/fixtures";
import { OpenUIRenderer, codeGuideLibrary, type OpenUIAction } from "../../../openui";
import type { MemoryFilterValue } from "../../../state/workbenchStore";
import { LearningMemoryPanel } from "../LearningMemoryPanel";
import { learningMemoryStore } from "../memoryStore";

declare global {
  interface Window {
    __F24_FIXTURE__?: LearningMemoryItem;
  }
}

const FALLBACK_TICK_MEMORY: LearningMemoryItem = {
  repo_id: "repo_ref_01",
  node_id: "tick",
  module_title: "tick",
  file_path: "engine/loop.py",
  one_liner: "先对同一份状态快照执行整批任务，再统一合并结果。",
  upstream: ["run"],
  downstream: ["run_one"],
  mastery: "confused",
  confusions: [
    {
      id: "q1",
      question: "两个任务更新同一个键时，合并顺序由谁决定？",
      resolved: false,
    },
    {
      id: "q2",
      question: "为什么不在循环里直接提交结果？",
      resolved: true,
      answer: "这样后面的任务仍能读到本轮开始时的快照。",
    },
  ],
};

function HarnessApp() {
  const tickMemory = useMemo<LearningMemoryItem>(
    () => ({
      file_path: "engine/loop.py",
      ...(window.__F24_FIXTURE__ ?? FALLBACK_TICK_MEMORY),
    }),
    []
  );

  const initialMemories = useMemo<LearningMemoryItem[]>(
    () => [tickMemory, ...MOCK_LEARNING_MEMORIES.repo_ref_01],
    [tickMemory]
  );

  const [memoryFilter, setMemoryFilter] = useState<MemoryFilterValue>("all");
  const [selectedNode, setSelectedNode] = useState<LearningMemoryItem | null>(null);
  const [actions, setActions] = useState<OpenUIAction[]>([]);

  const openuiScript = useMemo(
    () =>
      [
        `root = WorkspaceResponse("F24 外置学习记忆联动验收", "右栏 OpenUI LearningMemoryCard 与左栏 LearningMemoryPanel 实时双向同步。", [mem1])`,
        `mem1 = LearningMemoryCard(${JSON.stringify(tickMemory)})`,
      ].join("\n"),
    [tickMemory]
  );

  const handleAction = (act: OpenUIAction) => {
    setActions((prev) => [act, ...prev]);
  };

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "270px minmax(0, 1fr)",
        height: "100vh",
        background: "var(--bg-canvas)",
      }}
    >
      <aside
        data-testid="harness-left-pane"
        style={{
          borderRight: "1px solid var(--border-subtle)",
          background: "var(--bg-panel)",
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        <LearningMemoryPanel
          repoId="repo_ref_01"
          memories={initialMemories}
          memoryFilter={memoryFilter}
          loadingMemories={false}
          activeNodeId={selectedNode?.node_id ?? null}
          onMemoryFilterChange={setMemoryFilter}
          onSelectMemory={setSelectedNode}
          store={learningMemoryStore}
        />
      </aside>

      <main
        data-testid="harness-right-pane"
        style={{
          padding: 16,
          overflowY: "auto",
          display: "grid",
          gap: 14,
          alignContent: "start",
        }}
      >
        <div
          data-testid="harness-selected-node"
          className="wb-panel mono"
          style={{ padding: "8px 12px", fontSize: 12 }}
        >
          Selected code target:{" "}
          {selectedNode
            ? `${selectedNode.node_id} (${selectedNode.file_path ?? "no-file"})`
            : "none"}
        </div>

        <div data-testid="harness-openui-box">
          <OpenUIRenderer
            response={openuiScript}
            library={codeGuideLibrary}
            isStreaming={false}
            onAction={handleAction}
          />
        </div>

        <section data-testid="harness-action-log" className="wb-panel" style={{ padding: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
            Captured OpenUI onAction events ({actions.length})
          </div>
          <div style={{ display: "grid", gap: 4 }}>
            {actions.map((act, idx) => (
              <div
                key={`${act.type}-${idx}`}
                data-testid={`harness-action-${act.type}`}
                className="mono"
                style={{ fontSize: 11 }}
              >
                {act.type}: {JSON.stringify(act.params)}
              </div>
            ))}
          </div>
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
