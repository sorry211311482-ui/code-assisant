import { useMemo, type FormEvent, type ReactNode } from "react";
import type { OpenUIError } from "@openuidev/react-lang";
import {
  CheckCircle2,
  Play,
  Send,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import type {
  GuideStreamEvent,
  RepoInfo,
  SseErrorEvent,
  SseToolEvent,
} from "../contracts/types";
import {
  codeGuideLibrary,
  OpenUIRenderer,
  probeOpenUIRuntime,
  type OpenUIAction,
  type OpenUIActionRejection,
} from "../openui";
import type { ModelId } from "../state/workbenchStore";

export interface QuickPromptChip {
  id: string;
  label: string;
  question: string;
}

export const DEFAULT_QUICK_PROMPTS: readonly QuickPromptChip[] = [
  {
    id: "arch",
    label: "拆解主链路",
    question: "拆解当前仓库核心骨架主链路与关键节点上下游关系",
  },
  {
    id: "mental",
    label: "生成极简心智模型",
    question: "为当前源码生成 15–50 行去抽象极简心智模型与行映射",
  },
  {
    id: "diff",
    label: "双仓差异对比",
    question: "对比参考仓与我的项目核心调度器差距并给出改进建议",
  },
  {
    id: "step",
    label: "步进执行导读",
    question: "逐步拆解当前函数的状态变更与关键数据结构演进",
  },
] as const;

export interface RightGuidePanelProps {
  selectedModel: ModelId;
  activeRepo: RepoInfo | null;
  activeFilePath: string | null;
  sseEvents: GuideStreamEvent[];
  openuiBuffer: string;
  isStreaming: boolean;
  streamError: SseErrorEvent["data"] | null;
  rendererErrors: OpenUIError[];
  actionLog: OpenUIAction[];
  promptDraft: string;
  onPromptDraftChange: (value: string) => void;
  onSendPrompt: (question: string) => void;
  onStopStream: () => void;
  onClearActionLog?: () => void;
  onOpenUIAction: (action: OpenUIAction) => void;
  onOpenUIActionRejected?: (rejection: OpenUIActionRejection) => void;
  onRendererErrors: (errors: OpenUIError[]) => void;
  headerActionsSlot?: ReactNode;
  footerExtraSlot?: ReactNode;
}

export function RightGuidePanel({
  selectedModel,
  activeRepo,
  activeFilePath,
  sseEvents,
  openuiBuffer,
  isStreaming,
  streamError,
  rendererErrors,
  actionLog,
  promptDraft,
  onPromptDraftChange,
  onSendPrompt,
  onStopStream,
  onClearActionLog,
  onOpenUIAction,
  onOpenUIActionRejected,
  onRendererErrors,
  headerActionsSlot,
  footerExtraSlot,
}: RightGuidePanelProps) {
  const openuiProbe = useMemo(() => probeOpenUIRuntime(), []);

  const toolEvents = useMemo<Array<SseToolEvent["data"]>>(
    () =>
      sseEvents
        .filter((e): e is SseToolEvent => e.event === "tool_event")
        .map((e) => e.data),
    [sseEvents]
  );

  const deltaCount = useMemo(
    () => sseEvents.filter((e) => e.event === "openui_delta").length,
    [sseEvents]
  );

  const doneEvent = useMemo(
    () => sseEvents.find((e) => e.event === "done"),
    [sseEvents]
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = promptDraft.trim();
    if (!trimmed || isStreaming) return;
    onSendPrompt(trimmed);
  };

  return (
    <div data-testid="right-guide-panel" className="wb-guide">
      {/* 右栏标题栏 */}
      <div className="wb-guide__header">
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <Sparkles size={14} color="var(--accent-primary)" />
          <strong style={{ fontSize: 13 }}>AI 导读 · OpenUI 流</strong>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span
            data-testid="guide-model-badge"
            className="wb-badge wb-badge--reference mono"
            style={{ fontSize: 10.5 }}
          >
            {selectedModel}
          </span>
          <span
            data-testid="openui-probe-badge"
            className="wb-badge wb-badge--success mono"
            style={{ fontSize: 10.5 }}
            title={`已注册白名单组件: ${openuiProbe.registeredComponents.join(", ")}`}
          >
            <CheckCircle2 size={10} />
            OpenUI {openuiProbe.registeredComponents.length}/7
          </span>
          {headerActionsSlot}
        </div>
      </div>

      {/* 流式渲染主滚动区 */}
      <div className="wb-guide__stream">
        {/* 流状态摘要条 */}
        <div
          data-testid="guide-stream-status"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 6,
            flexWrap: "wrap",
            padding: "6px 8px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-code)",
            border: "1px solid var(--border-subtle)",
            fontSize: 11,
          }}
        >
          <span style={{ color: "var(--text-secondary)" }}>
            上下文：{activeRepo?.name ?? "未选仓库"}
            {activeFilePath ? ` · ${activeFilePath}` : ""}
          </span>
          <div style={{ display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap" }}>
            {isStreaming && (
              <span className="wb-badge wb-badge--warning mono">流式生成中...</span>
            )}
            {deltaCount > 0 && (
              <span className="wb-badge wb-badge--muted mono">chunks × {deltaCount}</span>
            )}
            {doneEvent && doneEvent.event === "done" && (
              <span className="wb-badge wb-badge--success mono">
                {doneEvent.data.token_usage.total_tokens} tok
              </span>
            )}
          </div>
        </div>

        {rendererErrors.length > 0 && (
          <div
            data-testid="openui-parser-error-count"
            className="mono"
            style={{ fontSize: 11, color: "var(--status-warning)" }}
          >
            onError 捕获 {rendererErrors.length} 条 OpenUI 诊断事件
          </div>
        )}

        {/* F18 <OpenUIRenderer /> 核心流式渲染容器 */}
        <div
          data-testid="openui-renderer-container"
          style={{
            padding: 10,
            borderRadius: "var(--radius-md)",
            background: "var(--bg-canvas)",
            border: "1px solid var(--border-default)",
            minHeight: 180,
          }}
        >
          <OpenUIRenderer
            response={openuiBuffer}
            library={codeGuideLibrary}
            isStreaming={isStreaming}
            streamError={streamError}
            toolEvents={toolEvents}
            onAction={onOpenUIAction}
            onActionRejected={onOpenUIActionRejected}
            onError={onRendererErrors}
            emptyPlaceholder="点击下方快捷提问芯片或输入问题，触发 DeepSeek + OpenUI Lang 流式导读。"
          />
        </div>

        {/* 动作总线回执日志 */}
        <div
          data-testid="openui-action-log"
          style={{
            padding: "8px 10px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-code)",
            border: "1px solid var(--border-subtle)",
            display: "grid",
            gap: 5,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--text-secondary)" }}>
              onAction 联动日志
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="wb-badge wb-badge--muted mono" style={{ fontSize: 10 }}>
                {actionLog.length}
              </span>
              {actionLog.length > 0 && onClearActionLog && (
                <button
                  type="button"
                  className="wb-icon-btn"
                  style={{ padding: "2px 5px" }}
                  onClick={onClearActionLog}
                  title="清空联动日志"
                >
                  <Trash2 size={11} />
                </button>
              )}
            </div>
          </div>

          {actionLog.length === 0 ? (
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              点击 OpenUI 卡片中的节点定位、步进运行、IDE 跳转等按钮将联动中栏画布并记录于此。
            </span>
          ) : (
            <div style={{ display: "grid", gap: 4, maxHeight: 110, overflowY: "auto" }}>
              {actionLog.map((act, idx) => (
                <div
                  key={`${act.type}-${act.timestamp}-${idx}`}
                  data-testid={`action-log-item-${act.type}`}
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    padding: "3px 6px",
                    borderRadius: 4,
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={JSON.stringify(act.params)}
                >
                  <span style={{ color: "var(--accent-primary)", fontWeight: 700 }}>{act.type}</span>{" "}
                  {act.humanFriendlyMessage ?? JSON.stringify(act.params)}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 底部提问区 + 快捷芯片 */}
      <div className="wb-guide__composer">
        <div className="wb-chip-row">
          {DEFAULT_QUICK_PROMPTS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              data-testid={`quick-chip-${chip.id}`}
              className="wb-chip"
              disabled={isStreaming}
              onClick={() => onSendPrompt(chip.question)}
            >
              <Play size={9} style={{ marginRight: 3, verticalAlign: "middle" }} />
              {chip.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", gap: 6 }}>
          <input
            type="text"
            data-testid="guide-prompt-input"
            className="wb-input"
            placeholder="针对当前仓库或源码提问（回车触发 OpenUI 导读）..."
            value={promptDraft}
            onChange={(e) => onPromptDraftChange(e.target.value)}
          />
          {isStreaming ? (
            <button
              type="button"
              data-testid="guide-stop-btn"
              className="wb-btn wb-btn--danger"
              style={{ flexShrink: 0 }}
              onClick={onStopStream}
            >
              <Square size={12} />
              停止
            </button>
          ) : (
            <button
              type="submit"
              data-testid="guide-send-btn"
              className="wb-btn wb-btn--primary"
              style={{ flexShrink: 0 }}
              disabled={!promptDraft.trim()}
            >
              <Send size={12} />
              发送
            </button>
          )}
        </form>

        {footerExtraSlot}
      </div>
    </div>
  );
}
