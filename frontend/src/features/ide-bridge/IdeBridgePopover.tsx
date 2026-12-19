import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Compass,
  ExternalLink,
  History,
  Link2,
  Lock,
  PencilLine,
  Radio,
  RefreshCw,
  Wrench,
  X,
} from "lucide-react";
import type {
  IdeContextEvent,
  IdeJumpResponse,
  RepoInfo,
} from "../../contracts/types";
import type { ActiveFileSelection } from "../../state/workbenchStore";
import { IdeJumpActions } from "./IdeJumpActions";
import { IdeSetupGuide } from "./IdeSetupGuide";
import {
  formatEditorLabel,
  formatIdeLineRange,
  sanitizeLineNumber,
  type IdeBridgeConnectionState,
  type JumpEditor,
} from "./ideBridgeUtils";

export type IdePopoverTab = "context" | "jump" | "setup";

export interface IdeBridgePopoverProps {
  apiBaseUrl: string;
  repos: RepoInfo[];
  activeFile: ActiveFileSelection | null;
  latestIdeContext: IdeContextEvent | null;
  ideJumpPreview: IdeJumpResponse | null;
  bridgeStatus: IdeBridgeConnectionState;
  pollingEnabled: boolean;
  autoLocate: boolean;
  pollingError: string | null;
  polling?: boolean;
  contextHistory: IdeContextEvent[];
  initialTab?: IdePopoverTab;
  requestJump?: (
    repoId: string,
    filePath: string,
    line: number,
    editor: JumpEditor
  ) => Promise<IdeJumpResponse>;
  onJumpGenerated?: (jump: IdeJumpResponse) => void;
  onOpenUri?: (uri: string, jump: IdeJumpResponse) => void;
  onClose: () => void;
  onLocateContext: (evt: IdeContextEvent) => void;
  onOpenGuideEntry: (evt: IdeContextEvent) => void;
  onTogglePolling: () => void;
  onToggleAutoLocate: () => void;
  onPollNow: () => void;
}

export function IdeBridgePopover({
  apiBaseUrl,
  repos,
  activeFile,
  latestIdeContext,
  ideJumpPreview,
  bridgeStatus,
  pollingEnabled,
  autoLocate,
  pollingError,
  polling = false,
  contextHistory,
  initialTab = "context",
  requestJump,
  onJumpGenerated,
  onOpenUri,
  onClose,
  onLocateContext,
  onOpenGuideEntry,
  onTogglePolling,
  onToggleAutoLocate,
  onPollNow,
}: IdeBridgePopoverProps) {
  const [tab, setTab] = useState<IdePopoverTab>(initialTab);

  // 为「精确跳转」Tab 计算默认目标（优先当前中栏文件，其次最新 IDE 选区，最后首个已挂载仓默认文件）
  const defaultTarget = useMemo(() => {
    if (activeFile) {
      return {
        repo_id: activeFile.repo_id,
        file_path: activeFile.path,
        line: sanitizeLineNumber(activeFile.start_line),
        end_line: activeFile.end_line ?? null,
      };
    }
    if (latestIdeContext) {
      return {
        repo_id: latestIdeContext.repo_id,
        file_path: latestIdeContext.relative_path,
        line: sanitizeLineNumber(latestIdeContext.line),
        end_line: latestIdeContext.end_line ?? null,
      };
    }
    const fallbackRepo = repos[0];
    return {
      repo_id: fallbackRepo?.repo_id ?? "repo_ref_01",
      file_path:
        fallbackRepo?.role === "workspace"
          ? "src/runtime/scheduler.ts"
          : "langgraph/pregel/loop.py",
      line: 1,
      end_line: null,
    };
  }, [activeFile, latestIdeContext, repos]);

  const [jumpLineInput, setJumpLineInput] = useState<string>(String(defaultTarget.line));

  useEffect(() => {
    setJumpLineInput(String(defaultTarget.line));
  }, [defaultTarget.repo_id, defaultTarget.file_path, defaultTarget.line]);

  const targetRepo = useMemo(
    () => repos.find((r) => r.repo_id === defaultTarget.repo_id) ?? null,
    [defaultTarget.repo_id, repos]
  );

  const latestContextRepo = useMemo(
    () =>
      latestIdeContext
        ? repos.find((r) => r.repo_id === latestIdeContext.repo_id) ?? null
        : null,
    [latestIdeContext, repos]
  );

  const parsedJumpLine = sanitizeLineNumber(Number.parseInt(jumpLineInput, 10));

  const statusBadge =
    bridgeStatus === "error"
      ? { className: "wb-badge--danger", text: "轮询异常" }
      : latestIdeContext || bridgeStatus === "connected"
        ? { className: "wb-badge--success", text: "● 已连接" }
        : { className: "wb-badge--muted", text: "○ 待连接" };

  return (
    <div
      data-testid="ide-status-popover"
      data-bridge-status={bridgeStatus}
      className="ide-popover"
    >
      {/* 头部状态与关闭按钮 */}
      <div className="ide-popover__header">
        <div className="ide-popover__title-group">
          <Link2 size={14} color="var(--accent-primary)" />
          <strong style={{ fontSize: 12.5 }}>IDE 轻联动（VS Code / PyCharm）</strong>
          <span
            data-testid="ide-popover-status-badge"
            className={`wb-badge ${statusBadge.className}`}
            style={{ fontSize: 10.5 }}
          >
            {statusBadge.text}
          </span>
        </div>
        <button
          type="button"
          data-testid="ide-popover-close-btn"
          className="wb-icon-btn"
          onClick={onClose}
          aria-label="关闭 IDE 状态面板"
        >
          <X size={12} />
        </button>
      </div>

      {/* 三段式标签：选区上下文 / 精确跳转 / 配置指南 */}
      <div className="ide-popover__tabs" role="tablist" aria-label="IDE 联动功能切换">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "context"}
          data-testid="ide-popover-tab-context"
          className={`ide-popover__tab${tab === "context" ? " ide-popover__tab--active" : ""}`}
          onClick={() => setTab("context")}
        >
          <Radio size={12} />
          <span>选区同步</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "jump"}
          data-testid="ide-popover-tab-jump"
          className={`ide-popover__tab${tab === "jump" ? " ide-popover__tab--active" : ""}`}
          onClick={() => setTab("jump")}
        >
          <ExternalLink size={12} />
          <span>精确跳转</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "setup"}
          data-testid="ide-popover-tab-setup"
          className={`ide-popover__tab${tab === "setup" ? " ide-popover__tab--active" : ""}`}
          onClick={() => setTab("setup")}
        >
          <Wrench size={12} />
          <span>配置指南</span>
        </button>
      </div>

      {/* Tab 1: 选区上下文同步 */}
      {tab === "context" && (
        <div data-testid="ide-popover-panel-context" style={{ display: "grid", gap: 8 }}>
          <div className="ide-controls-row">
            <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                data-testid="ide-polling-toggle"
                aria-pressed={pollingEnabled}
                className={`ide-toggle-chip${pollingEnabled ? " ide-toggle-chip--on" : ""}`}
                onClick={onTogglePolling}
              >
                <Radio size={11} />
                <span>轮询：{pollingEnabled ? "开启" : "暂停"}</span>
              </button>
              <button
                type="button"
                data-testid="ide-autolocate-toggle"
                aria-pressed={autoLocate}
                className={`ide-toggle-chip${autoLocate ? " ide-toggle-chip--on" : ""}`}
                onClick={onToggleAutoLocate}
              >
                <Compass size={11} />
                <span>自动定位：{autoLocate ? "开启" : "关闭"}</span>
              </button>
            </div>
            <button
              type="button"
              data-testid="ide-poll-now-btn"
              className="wb-icon-btn"
              disabled={polling}
              onClick={onPollNow}
              title="立即请求 GET /api/ide/context/latest"
            >
              <RefreshCw size={11} />
              <span>{polling ? "拉取中" : "立即拉取"}</span>
            </button>
          </div>

          {pollingError && (
            <div
              data-testid="ide-polling-error"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 8px",
                borderRadius: "var(--radius-xs)",
                background: "var(--status-danger-bg)",
                border: "1px solid var(--status-danger-border)",
                color: "#fca5a5",
                fontSize: 11.5,
              }}
            >
              <AlertTriangle size={12} />
              <span>轮询失败：{pollingError}</span>
            </div>
          )}

          {latestIdeContext ? (
            <div data-testid="ide-latest-context-card" className="ide-card">
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <span className="wb-badge wb-badge--success mono">
                  {formatEditorLabel(latestIdeContext.editor)}
                </span>
                {latestContextRepo && (
                  <span
                    className={`wb-badge ${
                      latestContextRepo.role === "workspace"
                        ? "wb-badge--workspace"
                        : "wb-badge--reference"
                    }`}
                  >
                    {latestContextRepo.role === "workspace" ? (
                      <PencilLine size={10} />
                    ) : (
                      <Lock size={10} />
                    )}
                    {latestContextRepo.name}
                  </span>
                )}
                <span
                  data-testid="ide-latest-location"
                  className="mono"
                  style={{ color: "var(--text-primary)", fontSize: 11.5 }}
                >
                  {latestIdeContext.relative_path}:
                  {formatIdeLineRange(latestIdeContext.line, latestIdeContext.end_line)}
                </span>
              </div>

              {latestIdeContext.selection && (
                <pre
                  data-testid="ide-latest-selection"
                  className="wb-code-block"
                  style={{ maxHeight: 110, padding: 8, fontSize: 11, margin: 0 }}
                >
                  {latestIdeContext.selection}
                </pre>
              )}

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  data-testid="ide-locate-btn"
                  className="wb-btn wb-btn--primary"
                  style={{ flex: 1, justifyContent: "center" }}
                  onClick={() => {
                    onLocateContext(latestIdeContext);
                    onClose();
                  }}
                >
                  <Compass size={12} />
                  在中栏源码视图定位此选区
                </button>
                <button
                  type="button"
                  data-testid="ide-guide-entry-btn"
                  className="wb-btn"
                  onClick={() => {
                    onOpenGuideEntry(latestIdeContext);
                    onClose();
                  }}
                >
                  <BookOpen size={12} />
                  打开导读入口
                </button>
              </div>
            </div>
          ) : (
            <div className="ide-card" style={{ fontSize: 12, color: "var(--text-muted)" }}>
              尚未收到 IDE 选区上下文。请切换到「配置指南」配置 PyCharm External Tool 或 VS Code
              任务，在 IDE 中选中代码后调用 <code className="mono">POST /api/ide/context</code>。
            </div>
          )}

          {contextHistory.length > 1 && (
            <div style={{ display: "grid", gap: 5 }}>
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 11,
                  color: "var(--text-muted)",
                }}
              >
                <History size={11} />
                <span>最近收到的选区历史（{contextHistory.length}）</span>
              </div>
              <div className="ide-history-list">
                {contextHistory.slice(0, 5).map((item) => (
                  <button
                    key={item.event_id}
                    type="button"
                    data-testid={`ide-history-item-${item.event_id}`}
                    className="ide-history-item"
                    onClick={() => {
                      onLocateContext(item);
                      onClose();
                    }}
                  >
                    <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                      {item.relative_path}:{formatIdeLineRange(item.line, item.end_line)}
                    </span>
                    <span className="wb-badge wb-badge--muted" style={{ fontSize: 10 }}>
                      {formatEditorLabel(item.editor)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {ideJumpPreview && (
            <div
              style={{
                paddingTop: 8,
                borderTop: "1px solid var(--border-subtle)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 6,
                fontSize: 11,
                color: "var(--text-secondary)",
              }}
            >
              <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                最近跳转（{ideJumpPreview.editor}）：{ideJumpPreview.cli_command}
              </span>
              <button
                type="button"
                className="wb-btn"
                style={{ padding: "2px 7px", fontSize: 10.5, flexShrink: 0 }}
                onClick={() => setTab("jump")}
              >
                复制/切换
              </button>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: 精确行号跳转 URI & CLI 复制 */}
      {tab === "jump" && (
        <div data-testid="ide-popover-panel-jump" style={{ display: "grid", gap: 8 }}>
          <div className="ide-controls-row">
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: 11, color: "var(--text-secondary)", flexShrink: 0 }}>
                目标文件
              </span>
              <span
                className="mono"
                style={{
                  fontSize: 11.5,
                  color: "var(--text-primary)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={defaultTarget.file_path}
              >
                {defaultTarget.file_path}
              </span>
            </div>
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 11,
                color: "var(--text-secondary)",
                flexShrink: 0,
              }}
            >
              <span>行号</span>
              <input
                type="number"
                min={1}
                data-testid="ide-jump-line-input"
                aria-label="精确跳转行号"
                className="wb-input mono"
                style={{ width: 68, padding: "2px 6px", fontSize: 11.5 }}
                value={jumpLineInput}
                onChange={(e) => setJumpLineInput(e.target.value)}
              />
            </label>
          </div>

          <IdeJumpActions
            repoId={defaultTarget.repo_id}
            repoRootPath={targetRepo?.root_path}
            filePath={defaultTarget.file_path}
            line={parsedJumpLine}
            endLine={defaultTarget.end_line}
            initialEditor={ideJumpPreview?.editor ?? "vscode"}
            initialJump={ideJumpPreview}
            requestJump={requestJump}
            onJumpGenerated={onJumpGenerated}
            onOpenUri={onOpenUri}
          />
        </div>
      )}

      {/* Tab 3: PyCharm External Tool / VS Code 任务配置指南 */}
      {tab === "setup" && (
        <div data-testid="ide-popover-panel-setup">
          <IdeSetupGuide apiBaseUrl={apiBaseUrl} />
        </div>
      )}
    </div>
  );
}
