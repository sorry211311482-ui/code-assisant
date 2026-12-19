import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../styles/tokens.css";
import "../../../styles/base.css";
import "../../../styles/workbench.css";
import type { StepTrace } from "../../../contracts/types";
import { MOCK_STEP_TRACE_REAL, MOCK_STEP_TRACE_SIMULATED } from "../../../mocks/fixtures";
import { OpenUIRenderer, codeGuideLibrary, type OpenUIAction } from "../../../openui";
import { StepExecutionPlayerView } from "../../../openui/components/StepExecutionPlayerView";

declare global {
  interface Window {
    __F21_FIXTURES__?: {
      real: StepTrace;
      simulated: StepTrace;
      truncatedException: StepTrace;
    };
  }
}

const DEFAULT_TRUNCATED_EXCEPTION: StepTrace = {
  trace_id: "st_trunc_exc_e2e",
  repo_id: "repo_ref_01",
  file_path: "engine/runner.py",
  language: "python",
  entry_symbol: "execute_batch",
  mode: "real",
  fallback_reason: null,
  code_lines: [
    { line: 10, text: "def execute_batch(items):" },
    { line: 11, text: "    queue = list(items)" },
    { line: 12, text: "    result = process_item(queue.pop(0))" },
    { line: 13, text: "    return result" },
    { line: 20, text: "def process_item(item):" },
    { line: 21, text: "    raise ValueError('empty payload')" },
  ],
  mocked_calls: [
    {
      step_index: 1,
      target: "http.post",
      kind: "http_mock",
      args_summary: "url='https://api.example.com/run'",
      mock_return: '{"status": 200}',
    },
  ],
  steps: [
    {
      index: 0,
      line: 10,
      function: "execute_batch",
      event: "call",
      locals_snapshot: { items: ["a", "b"] },
      locals_diff: { added: { items: "['a', 'b']" }, changed: {}, removed: [] },
      structure_events: [],
      stdout_delta: "",
      explanation: "进入批处理入口函数",
    },
    {
      index: 1,
      line: 11,
      function: "execute_batch",
      event: "line",
      locals_snapshot: { items: ["a", "b"], queue: ["a", "b"], temp_flag: true },
      locals_diff: {
        added: { queue: "['a', 'b']", temp_flag: "true" },
        changed: {},
        removed: [],
      },
      structure_events: [{ target: "queue", op: "init", summary: "初始化队列长度 2" }],
      stdout_delta: "queued 2 items\n",
      explanation: "复制输入到执行队列",
    },
    {
      index: 2,
      line: 20,
      function: "process_item",
      event: "call",
      locals_snapshot: { items: ["a", "b"], queue: ["b"], item: "a" },
      locals_diff: {
        added: { item: "'a'" },
        changed: { queue: { before: "['a', 'b']", after: "['b']" } },
        removed: ["temp_flag"],
      },
      structure_events: [{ target: "queue", op: "pop", summary: "出队元素 'a'" }],
      stdout_delta: "",
      explanation: "调用子函数处理队头元素",
    },
    {
      index: 3,
      line: 21,
      function: "process_item",
      event: "exception",
      locals_snapshot: { item: "a", error: "ValueError: empty payload" },
      locals_diff: {
        added: { error: "'ValueError: empty payload'" },
        changed: {},
        removed: [],
      },
      structure_events: [],
      stdout_delta: "ERROR: empty payload\n",
      explanation: "载荷校验失败并抛出 ValueError",
    },
  ],
  truncated: true,
  duration_ms: 48,
};

type ModeKey = "real" | "simulated" | "truncatedException" | "openui";

function HarnessApp() {
  const fixtures = {
    real: window.__F21_FIXTURES__?.real ?? MOCK_STEP_TRACE_REAL,
    simulated: window.__F21_FIXTURES__?.simulated ?? MOCK_STEP_TRACE_SIMULATED,
    truncatedException:
      window.__F21_FIXTURES__?.truncatedException ?? DEFAULT_TRUNCATED_EXCEPTION,
  };

  const [modeKey, setModeKey] = useState<ModeKey>("real");
  const [actions, setActions] = useState<OpenUIAction[]>([]);

  const openuiScript = [
    `root = WorkspaceResponse("OpenUI 步进播放器验收", "通过 OpenUIRenderer 同时渲染实跑与模拟推演。", [p1, p2])`,
    `p1 = StepExecutionPlayer(${JSON.stringify(fixtures.real)})`,
    `p2 = StepExecutionPlayer(${JSON.stringify(fixtures.simulated)})`,
  ].join("\n");

  const handleAction = (act: OpenUIAction) => {
    setActions((prev) => [act, ...prev]);
  };

  return (
    <main style={{ maxWidth: 1120, margin: "0 auto", padding: 18, display: "grid", gap: 14 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button
          type="button"
          data-testid="harness-mode-real"
          className={`wb-btn ${modeKey === "real" ? "wb-btn--primary" : ""}`}
          onClick={() => setModeKey("real")}
        >
          StepTrace.json (Real)
        </button>
        <button
          type="button"
          data-testid="harness-mode-simulated"
          className={`wb-btn ${modeKey === "simulated" ? "wb-btn--warning" : ""}`}
          onClick={() => setModeKey("simulated")}
        >
          StepTrace.simulated.json (Simulated)
        </button>
        <button
          type="button"
          data-testid="harness-mode-trunc-exc"
          className={`wb-btn ${modeKey === "truncatedException" ? "wb-btn--danger" : ""}`}
          onClick={() => setModeKey("truncatedException")}
        >
          Truncated + Exception + Nested Stack
        </button>
        <button
          type="button"
          data-testid="harness-mode-openui"
          className={`wb-btn ${modeKey === "openui" ? "wb-btn--primary" : ""}`}
          onClick={() => setModeKey("openui")}
        >
          OpenUIRenderer Mode
        </button>
      </div>

      {modeKey === "openui" ? (
        <div data-testid="harness-openui-box">
          <OpenUIRenderer
            response={openuiScript}
            library={codeGuideLibrary}
            isStreaming={false}
            onAction={handleAction}
          />
        </div>
      ) : (
        <StepExecutionPlayerView
          data={fixtures[modeKey]}
          isStreaming={false}
          onAction={handleAction}
        />
      )}

      <section data-testid="harness-action-log" className="wb-panel" style={{ padding: 10 }}>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
          Captured onAction events ({actions.length})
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
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HarnessApp />
  </StrictMode>
);
