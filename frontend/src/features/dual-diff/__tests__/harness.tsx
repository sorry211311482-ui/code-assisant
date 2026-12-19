import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@openuidev/react-ui";
import "@openuidev/react-ui/index.css";
import "../../../styles/tokens.css";
import "../../../styles/base.css";
import "../../../styles/workbench.css";
import type { DualRepoDiffData } from "../../../contracts/types";
import { MOCK_DUAL_REPO_DIFF } from "../../../mocks/fixtures";
import { codeGuideLibrary, OpenUIRenderer, type OpenUIAction } from "../../../openui";

const CONTRACT_DUAL_DIFF_FIXTURE: DualRepoDiffData = {
  reference_repo_id: "repo_ref_01",
  workspace_repo_id: "repo_workspace_01",
  module_pair: { ref_path: "engine/loop.py", workspace_path: "app/runner.py" },
  similarities: ["都按输入顺序逐个调用任务并收集结果。"],
  gaps: [
    {
      title: "任务入队后缺少类型检查",
      severity: "high",
      ref_evidence: "engine/loop.py:23 在调用前检查 callable(task)。",
      workspace_status: "app/runner.py:4 直接调用 task()，报错时看不到任务位置。",
      suggestion: "逐个检查任务是否可调用，错误信息包含任务下标。",
    },
    {
      title: "缺少同一轮的输入快照",
      severity: "medium",
      ref_evidence: "engine/loop.py:19 在循环外复制状态。",
      workspace_status: "任务闭包可能读到上一个任务对状态的修改。",
      suggestion: "为同一批任务提供相同的只读输入。",
    },
    {
      title: "空队列仍分配结果列表",
      severity: "low",
      ref_evidence: "engine/loop.py:15 对空队列直接返回。",
      workspace_status: "空输入也会执行初始化。",
      suggestion: "为没有待办任务的情况增加提前返回分支。",
    },
  ],
};

const UNMAPPED_DUAL_DIFF: DualRepoDiffData = {
  reference_repo_id: "repo_ref_01",
  workspace_repo_id: "repo_workspace_01",
  module_pair: { ref_path: "engine/loop.py", workspace_path: null },
  similarities: ["两者均面向任务调度。"],
  gaps: [
    {
      title: "我的项目尚未建立对应调度模块",
      severity: "high",
      ref_evidence: "engine/loop.py:15 定义了主调度入口。",
      workspace_status: "当前工作仓尚未映射目标文件。",
      suggestion: "先映射目标模块后再生成补丁提案。",
    },
  ],
};

const SAME_REPO_DUAL_DIFF: DualRepoDiffData = {
  reference_repo_id: "repo_ref_01",
  workspace_repo_id: "repo_ref_01",
  module_pair: { ref_path: "engine/loop.py", workspace_path: "engine/loop.py" },
  similarities: [],
  gaps: [
    {
      title: "异常同仓指向参考仓",
      severity: "high",
      ref_evidence: "engine/loop.py:10",
      workspace_status: "engine/loop.py:10",
      suggestion: "应被只读门禁阻止。",
    },
  ],
};

type ScenarioId = "contract" | "mock" | "unmapped" | "same-repo";

const SCENARIOS: Record<ScenarioId, { label: string; data: DualRepoDiffData }> = {
  contract: { label: "契约样例 (High/Medium/Low)", data: CONTRACT_DUAL_DIFF_FIXTURE },
  mock: { label: "工作台 Mock 样例 (0 Low)", data: MOCK_DUAL_REPO_DIFF },
  unmapped: { label: "未映射我的项目模块", data: UNMAPPED_DUAL_DIFF },
  "same-repo": { label: "同仓冲突门禁测试", data: SAME_REPO_DUAL_DIFF },
};

function makeOpenUIScript(title: string, payload: DualRepoDiffData): string {
  return [
    `root = WorkspaceResponse(${JSON.stringify(title)}, "F22 双仓差异分析端到端验证场景。", [diff1])`,
    `diff1 = DualRepoDiff(${JSON.stringify(payload)})`,
  ].join("\n");
}

function DualDiffHarnessApp() {
  const [scenario, setScenario] = useState<ScenarioId>("contract");
  const [narrowPane, setNarrowPane] = useState(false);
  const [actions, setActions] = useState<OpenUIAction[]>([]);

  const current = SCENARIOS[scenario];
  const script = makeOpenUIScript(current.label, current.data);

  return (
    <main
      style={{
        padding: 16,
        display: "grid",
        gap: 12,
        maxWidth: narrowPane ? 380 : 1200,
        margin: "0 auto",
      }}
      data-testid="f22-harness-root"
    >
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {(Object.keys(SCENARIOS) as ScenarioId[]).map((id) => (
          <button
            key={id}
            type="button"
            data-testid={`harness-scenario-${id}`}
            className={`wb-btn${scenario === id ? " wb-btn--primary" : ""}`}
            onClick={() => setScenario(id)}
          >
            {SCENARIOS[id].label}
          </button>
        ))}
        <button
          type="button"
          data-testid="harness-toggle-narrow"
          className={`wb-btn${narrowPane ? " wb-btn--warning" : ""}`}
          onClick={() => setNarrowPane((v) => !v)}
        >
          {narrowPane ? "切回宽屏容器" : "切换 380px 右栏窄容器"}
        </button>
        <button
          type="button"
          data-testid="harness-clear-log"
          className="wb-btn"
          onClick={() => setActions([])}
        >
          清空动作日志
        </button>
      </div>

      <div key={scenario} data-testid="harness-renderer-box">
        <OpenUIRenderer
          response={script}
          library={codeGuideLibrary}
          isStreaming={false}
          onAction={(act) => setActions((prev) => [...prev, act])}
        />
      </div>

      <section data-testid="harness-action-log" className="wb-panel" style={{ padding: 10, display: "grid", gap: 6 }}>
        <strong style={{ fontSize: 12 }}>onAction 记录 ({actions.length})</strong>
        {actions.map((act, idx) => (
          <div
            key={`${act.type}-${idx}`}
            data-testid={`harness-action-${idx}`}
            data-action-type={act.type}
            data-action-params={JSON.stringify(act.params)}
            className="mono"
            style={{ fontSize: 11, color: "var(--text-secondary)" }}
          >
            [{act.type}] {JSON.stringify(act.params)}
          </div>
        ))}
      </section>
    </main>
  );
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Missing #root");

createRoot(rootEl).render(
  <StrictMode>
    <ThemeProvider mode="dark">
      <DualDiffHarnessApp />
    </ThemeProvider>
  </StrictMode>
);
