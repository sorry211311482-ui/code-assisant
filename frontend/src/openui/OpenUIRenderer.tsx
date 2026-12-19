import { Component, type ErrorInfo, type ReactNode, useCallback, useMemo, useState } from "react";
import { Renderer, type OpenUIError, type ParseResult } from "@openuidev/react-lang";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import type { SseErrorEvent, SseToolEvent } from "../contracts/types";
import {
  createActionDispatcher,
  type OpenUIAction,
  type OpenUIActionHandlers,
  type OpenUIActionRejection,
} from "./actions";
import { codeGuideLibrary, type CodeGuideLibrary } from "./library";
import { inspectOpenUIScript } from "./registry";

interface BoundaryProps {
  resetKey: string;
  onRuntimeError?: (error: Error) => void;
  children: ReactNode;
}

interface BoundaryState {
  error: Error | null;
}

class OpenUIRenderErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: BoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    this.props.onRuntimeError?.(error);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          data-testid="openui-degraded-fallback"
          style={{
            padding: 12,
            borderRadius: "var(--radius-sm)",
            background: "var(--status-danger-bg)",
            border: "1px solid var(--status-danger-border)",
            color: "#fecaca",
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
            <ShieldAlert size={14} />
            OpenUI 组件渲染异常，已切换安全降级视图
          </div>
          <div className="mono" style={{ marginTop: 4, fontSize: 11 }}>
            {this.state.error.message}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface OpenUIRendererProps {
  /** OpenUI Lang 原始文本（支持流式增量拼接） */
  response: string | null;
  /** 是否仍在 SSE 流式接收中 */
  isStreaming?: boolean;
  /** 组件库（默认使用已注册 7 白名单组件的 codeGuideLibrary） */
  library?: CodeGuideLibrary;
  /** 后端 SSE event: error 结构化错误对象 */
  streamError?: SseErrorEvent["data"] | null;
  /** 可选：只读工具进度事件列表 */
  toolEvents?: Array<SseToolEvent["data"]>;
  /** 统一动作回调（已通过白名单与 Zod 参数校验） */
  onAction?: (action: OpenUIAction) => void;
  /** 可选：按动作类型拆分的具名回调表 */
  actionHandlers?: OpenUIActionHandlers;
  /** 非白名单或非法参数动作拦截回调 */
  onActionRejected?: (rejection: OpenUIActionRejection) => void;
  /** <Renderer /> 底层错误透传回调 */
  onError?: (errors: OpenUIError[]) => void;
  /** ParseResult 透传回调 */
  onParseResult?: (result: ParseResult | null) => void;
  /** 空态占位文案 */
  emptyPlaceholder?: string;
}

export function OpenUIRenderer({
  response,
  isStreaming = false,
  library = codeGuideLibrary,
  streamError = null,
  toolEvents = [],
  onAction,
  actionHandlers,
  onActionRejected,
  onError,
  onParseResult,
  emptyPlaceholder = "等待 OpenUI Lang 增量脚本到达...",
}: OpenUIRendererProps) {
  const [rendererErrors, setRendererErrors] = useState<OpenUIError[]>([]);
  const [rejectedAction, setRejectedAction] = useState<OpenUIActionRejection | null>(null);
  const [runtimeBoundaryError, setRuntimeBoundaryError] = useState<string | null>(null);

  const rawText = response ?? "";

  // 流结束后同步做一次白名单与结构预检（SSR 与浏览器都生效）
  const inspection = useMemo(() => {
    if (isStreaming || !rawText.trim()) return null;
    return inspectOpenUIScript(rawText, library);
  }, [isStreaming, rawText, library]);

  const handleRendererError = useCallback(
    (errs: OpenUIError[]) => {
      setRendererErrors(errs);
      onError?.(errs);
    },
    [onError]
  );

  const handleActionDispatch = useMemo(() => {
    const mergedHandlers: OpenUIActionHandlers = {
      ...actionHandlers,
      onAction: (action) => {
        setRejectedAction(null);
        void actionHandlers?.onAction?.(action);
        onAction?.(action);
      },
    };
    return createActionDispatcher(mergedHandlers, (rej) => {
      setRejectedAction(rej);
      onActionRejected?.(rej);
    });
  }, [actionHandlers, onAction, onActionRejected]);

  // 合并展示给用户的非致命降级诊断（保留已渲染的合法组件）
  const degradationMessages = useMemo(() => {
    const msgs: string[] = [];
    if (inspection?.hasForbiddenMarkup) {
      msgs.push("检测到禁止的原始脚本或危险标签片段，已安全拦截。");
    }
    if (inspection && inspection.unknownComponents.length > 0) {
      msgs.push(
        `已拦截非白名单组件：${inspection.unknownComponents.join(", ")}（仅允许 7 个白名单组件）。`
      );
    }
    if (inspection && inspection.parseErrors.length > 0) {
      for (const err of inspection.parseErrors) {
        if (err.code !== "unknown-component") {
          msgs.push(`${err.code}: ${err.message}`);
        }
      }
    }
    if (!isStreaming && rendererErrors.length > 0) {
      for (const err of rendererErrors) {
        const text = `${err.code}: ${err.message}`;
        if (!msgs.some((m) => m.includes(err.message))) {
          msgs.push(text);
        }
      }
    }
    if (runtimeBoundaryError) {
      msgs.push(`render-error: ${runtimeBoundaryError}`);
    }
    return msgs;
  }, [inspection, isStreaming, rendererErrors, runtimeBoundaryError]);

  const shouldRenderFullFallback =
    !isStreaming &&
    Boolean(rawText.trim()) &&
    inspection !== null &&
    (!inspection.hasRoot || inspection.hasForbiddenMarkup);

  return (
    <div
      data-testid="openui-renderer-wrapper"
      style={{ display: "grid", gap: 10, minWidth: 0 }}
    >
      {/* 可选：只读工具调用透明进度条 */}
      {toolEvents.length > 0 && (
        <div
          data-testid="openui-tool-timeline"
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 6,
            padding: "6px 8px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-code)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {toolEvents.map((evt, idx) => (
            <span
              key={`${evt.step}-${evt.tool}-${idx}`}
              className={`wb-badge mono ${
                evt.status === "error" ? "wb-badge--danger" : "wb-badge--reference"
              }`}
              title={evt.summary}
            >
              #{evt.step} {evt.tool}: {evt.summary}
            </span>
          ))}
        </div>
      )}

      {/* 后端 SSE event: error 结构化拦截/异常卡片 */}
      {streamError && (
        <div
          data-testid="openui-stream-error"
          style={{
            padding: 10,
            borderRadius: "var(--radius-sm)",
            background: "var(--status-danger-bg)",
            border: "1px solid var(--status-danger-border)",
            color: "#fecaca",
            fontSize: 12,
            display: "grid",
            gap: 4,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
            <ShieldAlert size={14} />
            <span>SSE 拦截 / 错误：{streamError.code}</span>
          </div>
          <div>{streamError.message}</div>
          {streamError.trace_id && (
            <div className="mono" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
              trace_id: {streamError.trace_id}
            </div>
          )}
        </div>
      )}

      {/* 动作白名单拦截提示 */}
      {rejectedAction && (
        <div
          data-testid="openui-action-rejected"
          style={{
            padding: 10,
            borderRadius: "var(--radius-sm)",
            background: "var(--status-warning-bg)",
            border: "1px solid var(--status-warning-border)",
            color: "#fde68a",
            fontSize: 12,
          }}
        >
          <strong>动作已拦截 ({rejectedAction.code})：</strong>
          {rejectedAction.message}
        </div>
      )}

      {/* 主渲染区：无根或含危险标记时直接安全降级；否则正常流式渲染并保留合法组件 */}
      {!rawText.trim() ? (
        !streamError ? (
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>{emptyPlaceholder}</div>
        ) : null
      ) : shouldRenderFullFallback ? (
        <div
          data-testid="openui-degraded-fallback"
          style={{
            padding: 12,
            borderRadius: "var(--radius-sm)",
            background: "var(--status-warning-bg)",
            border: "1px solid var(--status-warning-border)",
            color: "#fde68a",
            fontSize: 12,
            display: "grid",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
            <AlertTriangle size={14} />
            OpenUI 脚本校验未通过，已切换降级文本视图（未崩溃）
          </div>
          {degradationMessages.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {degradationMessages.map((msg, i) => (
                <li key={i}>{msg}</li>
              ))}
            </ul>
          )}
          <pre className="wb-code-block" style={{ maxHeight: 160 }}>
            {rawText.slice(0, 600)}
          </pre>
        </div>
      ) : (
        <OpenUIRenderErrorBoundary
          resetKey={rawText}
          onRuntimeError={(err) => setRuntimeBoundaryError(err.message)}
        >
          <Renderer
            response={rawText}
            library={library}
            isStreaming={isStreaming}
            onAction={handleActionDispatch}
            onError={handleRendererError}
            onParseResult={onParseResult}
            publishObservability={false}
          />
        </OpenUIRenderErrorBoundary>
      )}

      {/* 局部拦截/警告降级横幅（保留上方已渲染的合法组件块） */}
      {!shouldRenderFullFallback && degradationMessages.length > 0 && (
        <div
          data-testid="openui-fallback-banner"
          style={{
            padding: 10,
            borderRadius: "var(--radius-sm)",
            background: "var(--status-warning-bg)",
            border: "1px solid var(--status-warning-border)",
            color: "#fde68a",
            fontSize: 12,
            display: "grid",
            gap: 4,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
            <AlertTriangle size={14} />
            OpenUI 白名单 / 语法降级提示（已保留合法组件）
          </div>
          {degradationMessages.map((msg, idx) => (
            <div key={idx} className="mono" style={{ fontSize: 11 }}>
              • {msg}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
