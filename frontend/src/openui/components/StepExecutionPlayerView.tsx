import { useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  MessageSquare,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { CodeLine, MockedCall, TraceStep } from "../../contracts/types";
import type { StepExecutionPlayerViewProps } from "./types";

export function StepExecutionPlayerView({
  data,
  isStreaming,
  onAction,
}: StepExecutionPlayerViewProps) {
  const [stepIdx, setStepIdx] = useState(0);

  if (!data || typeof data !== "object") {
    return (
      <div
        data-openui-component="StepExecutionPlayer"
        className="wb-panel"
        style={{ padding: 12 }}
      >
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
          正在流式加载步进执行轨迹...
        </span>
      </div>
    );
  }

  const traceId = typeof data.trace_id === "string" ? data.trace_id : "";
  const repoId = typeof data.repo_id === "string" ? data.repo_id : "";
  const filePath = typeof data.file_path === "string" ? data.file_path : "";
  const entrySymbol = typeof data.entry_symbol === "string" ? data.entry_symbol : "execution";
  const isSimulated = data.mode === "simulated";
  const fallbackReason =
    typeof data.fallback_reason === "string" ? data.fallback_reason : "";

  const codeLines: Array<Partial<CodeLine>> = Array.isArray(data.code_lines)
    ? (data.code_lines as unknown[]).filter(
        (c): c is Partial<CodeLine> => Boolean(c && typeof c === "object")
      )
    : [];
  const steps: Array<Partial<TraceStep>> = Array.isArray(data.steps)
    ? (data.steps as unknown[]).filter(
        (s): s is Partial<TraceStep> => Boolean(s && typeof s === "object")
      )
    : [];
  const mockedCalls: Array<Partial<MockedCall>> = Array.isArray(data.mocked_calls)
    ? (data.mocked_calls as unknown[]).filter(
        (m): m is Partial<MockedCall> => Boolean(m && typeof m === "object")
      )
    : [];

  const boundedIdx = steps.length > 0 ? Math.min(Math.max(0, stepIdx), steps.length - 1) : 0;
  const activeStep = steps[boundedIdx];
  const activeLine =
    typeof activeStep?.line === "number" && activeStep.line >= 1 ? activeStep.line : 1;
  const activeStepNumber =
    typeof activeStep?.index === "number" && activeStep.index >= 0
      ? activeStep.index
      : boundedIdx;

  return (
    <section
      data-openui-component="StepExecutionPlayer"
      data-step-mode={isSimulated ? "simulated" : "real"}
      className="wb-panel"
      style={{ padding: 12, display: "grid", gap: 10 }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <Terminal size={14} color="var(--accent-primary)" />
          步进执行播放器 · <span className="mono">{entrySymbol}</span>
        </strong>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          {isSimulated ? (
            <span className="wb-badge wb-badge--warning">
              <AlertTriangle size={11} />
              模拟推演（非真实运行）
            </span>
          ) : (
            <span className="wb-badge wb-badge--success">
              <ShieldCheck size={11} />
              沙箱真实执行
            </span>
          )}
          {data.truncated && (
            <span className="wb-badge wb-badge--warning">已达 200 步上限</span>
          )}
        </div>
      </div>

      {isSimulated && (
        <div
          data-testid="step-simulated-banner"
          style={{
            padding: "8px 10px",
            borderRadius: "var(--radius-sm)",
            background: "var(--status-warning-bg)",
            border: "1px solid var(--status-warning-border)",
            color: "#fde68a",
            fontSize: 12,
          }}
        >
          <strong>模拟推演（非真实运行）：</strong>
          {fallbackReason || "环境不可单跑，已降级为结构化模拟推演。"}
        </div>
      )}

      {/* 简易控制条（F21 将进一步完善自动播放、倍速与时间轴） */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button
            type="button"
            className="wb-btn"
            style={{ padding: "3px 8px", fontSize: 11 }}
            disabled={boundedIdx <= 0}
            onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
          >
            <ChevronLeft size={12} />
            上一步
          </button>
          <span className="mono" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
            Step {steps.length > 0 ? boundedIdx + 1 : 0} / {steps.length}
          </span>
          <button
            type="button"
            className="wb-btn"
            style={{ padding: "3px 8px", fontSize: 11 }}
            disabled={boundedIdx >= steps.length - 1}
            onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
          >
            下一步
            <ChevronRight size={12} />
          </button>
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            data-testid="step-jump-ide-btn"
            className="wb-btn"
            style={{ padding: "3px 8px", fontSize: 11 }}
            disabled={isStreaming || !repoId || !filePath}
            onClick={() => {
              if (!repoId || !filePath) return;
              onAction?.({
                type: "jump_ide",
                params: {
                  repo_id: repoId,
                  file_path: filePath,
                  line: activeLine,
                },
                humanFriendlyMessage: `跳转到 ${filePath}:${activeLine}`,
                timestamp: new Date().toISOString(),
              });
            }}
          >
            <ExternalLink size={12} />
            IDE 跳转
          </button>
          <button
            type="button"
            data-testid="step-ask-btn"
            className="wb-btn wb-btn--primary"
            style={{ padding: "3px 8px", fontSize: 11 }}
            disabled={isStreaming || !traceId}
            onClick={() => {
              if (!traceId) return;
              onAction?.({
                type: "ask_about_step",
                params: {
                  trace_id: traceId,
                  step_index: activeStepNumber,
                },
                humanFriendlyMessage: `追问第 ${activeStepNumber} 步执行细节`,
                timestamp: new Date().toISOString(),
              });
            }}
          >
            <MessageSquare size={12} />
            追问此步
          </button>
        </div>
      </div>

      {codeLines.length > 0 && (
        <pre className="wb-code-block" style={{ maxHeight: 160 }}>
          {codeLines
            .map((cl, idx) => {
              const lineNo = typeof cl.line === "number" ? cl.line : idx + 1;
              const prefix = lineNo === activeLine ? "▶ " : "  ";
              return `${prefix}${String(lineNo).padStart(3, " ")} | ${typeof cl.text === "string" ? cl.text : ""}`;
            })
            .join("\n")}
        </pre>
      )}

      {activeStep && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            fontSize: 12,
            display: "grid",
            gap: 4,
          }}
        >
          <div style={{ color: "var(--text-primary)" }}>
            <strong className="mono">L{activeLine}</strong> ·{" "}
            {typeof activeStep.explanation === "string" ? activeStep.explanation : "执行中"}
          </div>
          {activeStep.locals_snapshot && typeof activeStep.locals_snapshot === "object" && (
            <div className="mono" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
              locals: {JSON.stringify(activeStep.locals_snapshot)}
            </div>
          )}
        </div>
      )}

      {mockedCalls.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {mockedCalls.map((call, idx) => (
            <span key={`${call.target ?? idx}-${idx}`} className="wb-badge wb-badge--reference mono">
              Mock({call.kind ?? "io"}): {call.target ?? "external"}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
