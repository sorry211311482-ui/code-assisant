import { useCallback, useState, type FormEvent, type ReactNode } from "react";
import {
  Cpu,
  FolderPlus,
  Link2,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  PencilLine,
  RefreshCw,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type { DataSourceMode } from "../api";
import type {
  HealthResponse,
  IdeContextEvent,
  IdeContextLatestResponse,
  IdeJumpResponse,
  MountRepoRequest,
  RepoInfo,
  RepoLanguageHint,
  RepoRole,
} from "../contracts/types";
import {
  IdeBridgePopover,
  IdeContextToast,
  buildGuidePromptFromIdeContext,
  copyTextToClipboard,
  useIdeContextPolling,
  type JumpEditor,
} from "../features/ide-bridge";
import "../features/ide-bridge/ideBridge.css";
import {
  AVAILABLE_MODELS,
  useWorkbenchStore,
  workbenchStore,
  type ModelId,
} from "../state/workbenchStore";

export interface TopBarProps {
  repos: RepoInfo[];
  referenceRepoId: string | null;
  workspaceRepoId: string | null;
  activeRepoRole: RepoRole;
  selectedModel: ModelId;
  dataSourceMode: DataSourceMode;
  apiBaseUrl: string;
  health: HealthResponse | null;
  latestIdeContext: IdeContextEvent | null;
  ideJumpPreview: IdeJumpResponse | null;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  loadingBootstrap?: boolean;
  bootstrapCompleted?: boolean;
  onSelectReferenceRepo: (repoId: string) => void;
  onSelectWorkspaceRepo: (repoId: string) => void;
  onSetActiveRepoRole: (role: RepoRole) => void;
  onMountRepo?: (req: MountRepoRequest) => Promise<void> | void;
  onSelectModel: (model: ModelId) => void;
  onToggleDataSourceMode: () => void;
  onRefresh: () => void;
  onLocateIdeContext?: (evt: IdeContextEvent) => void;
  onOpenGuideEntry?: (evt: IdeContextEvent, prompt: string) => void;
  onFetchLatestIdeContext?: () => Promise<IdeContextLatestResponse>;
  onRequestIdeJump?: (
    repoId: string,
    filePath: string,
    line: number,
    editor: JumpEditor
  ) => Promise<IdeJumpResponse>;
  onOpenIdeUri?: (uri: string, jump: IdeJumpResponse) => void;
  enableIdePolling?: boolean;
  idePollIntervalMs?: number;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  extraSlot?: ReactNode;
}

export function TopBar({
  repos,
  referenceRepoId,
  workspaceRepoId,
  activeRepoRole,
  selectedModel,
  dataSourceMode,
  apiBaseUrl,
  health,
  latestIdeContext,
  ideJumpPreview,
  leftCollapsed,
  rightCollapsed,
  loadingBootstrap = false,
  bootstrapCompleted = false,
  onSelectReferenceRepo,
  onSelectWorkspaceRepo,
  onSetActiveRepoRole,
  onMountRepo,
  onSelectModel,
  onToggleDataSourceMode,
  onRefresh,
  onLocateIdeContext,
  onOpenGuideEntry,
  onFetchLatestIdeContext,
  onRequestIdeJump,
  onOpenIdeUri,
  enableIdePolling = true,
  idePollIntervalMs = 1500,
  onToggleLeft,
  onToggleRight,
  extraSlot,
}: TopBarProps) {
  const [mountOpen, setMountOpen] = useState(false);
  const [ideOpen, setIdeOpen] = useState(false);
  const [mountName, setMountName] = useState("");
  const [mountPath, setMountPath] = useState("");
  const [mountRole, setMountRole] = useState<RepoRole>("reference");
  const [mountLang, setMountLang] = useState<RepoLanguageHint>("python");
  const [mountError, setMountError] = useState<string | null>(null);
  const [mounting, setMounting] = useState(false);

  const activeFile = useWorkbenchStore((s) => s.activeFile);
  const ideBridgeStatus = useWorkbenchStore((s) => s.ideBridgeStatus);
  const idePollingEnabled = useWorkbenchStore((s) => s.idePollingEnabled);
  const ideAutoLocate = useWorkbenchStore((s) => s.ideAutoLocate);
  const idePollingError = useWorkbenchStore((s) => s.idePollingError);
  const ideContextToast = useWorkbenchStore((s) => s.ideContextToast);
  const ideContextHistory = useWorkbenchStore((s) => s.ideContextHistory);

  const receiveIdeContextEvent = useWorkbenchStore((s) => s.receiveIdeContextEvent);
  const applyIdeContextLocation = useWorkbenchStore((s) => s.applyIdeContextLocation);
  const dismissIdeContextToast = useWorkbenchStore((s) => s.dismissIdeContextToast);
  const toggleIdePolling = useWorkbenchStore((s) => s.toggleIdePolling);
  const toggleIdeAutoLocate = useWorkbenchStore((s) => s.toggleIdeAutoLocate);
  const setIdeBridgeStatus = useWorkbenchStore((s) => s.setIdeBridgeStatus);
  const setIdeJumpPreview = useWorkbenchStore((s) => s.setIdeJumpPreview);
  const setRightCollapsed = useWorkbenchStore((s) => s.setRightCollapsed);
  const setIdeGuidePrompt = useWorkbenchStore((s) => s.setIdeGuidePrompt);

  const locateContextEvent = useCallback(
    (evt: IdeContextEvent) => {
      onLocateIdeContext?.(evt);
      applyIdeContextLocation(evt);
    },
    [applyIdeContextLocation, onLocateIdeContext]
  );

  const handleOpenGuideForContext = useCallback(
    (evt: IdeContextEvent) => {
      locateContextEvent(evt);
      setRightCollapsed(false);
      const matchedRepo = repos.find((r) => r.repo_id === evt.repo_id);
      const prompt = buildGuidePromptFromIdeContext(evt, matchedRepo?.name);
      setIdeGuidePrompt(prompt);
      if (onOpenGuideEntry) {
        onOpenGuideEntry(evt, prompt);
      } else {
        void copyTextToClipboard(prompt);
      }
      dismissIdeContextToast();
    },
    [
      dismissIdeContextToast,
      locateContextEvent,
      onOpenGuideEntry,
      repos,
      setIdeGuidePrompt,
      setRightCollapsed,
    ]
  );

  const { polling, pollNow } = useIdeContextPolling({
    enabled: enableIdePolling && idePollingEnabled,
    intervalMs: idePollIntervalMs,
    initialEvent: latestIdeContext,
    bootstrapCompleted,
    fetchLatest: onFetchLatestIdeContext,
    onNewEvent: (evt, isInitial) => {
      const isNew = receiveIdeContextEvent(evt, { isInitial });
      if (isNew && !isInitial && workbenchStore.getState().ideAutoLocate) {
        onLocateIdeContext?.(evt);
        applyIdeContextLocation(evt);
      }
    },
    onPollSuccess: (evt) => {
      if (evt) {
        setIdeBridgeStatus("connected", null);
      } else if (!latestIdeContext) {
        setIdeBridgeStatus("idle", null);
      }
    },
    onPollError: (message) => {
      setIdeBridgeStatus("error", message);
    },
  });

  const refRepos = repos.filter((r) => r.role === "reference");
  const wsRepos = repos.filter((r) => r.role === "workspace");
  const isMock = dataSourceMode === "mock";
  const ideConnected = Boolean(latestIdeContext);
  const effectiveBridgeStatus =
    ideBridgeStatus === "error"
      ? "error"
      : ideConnected
        ? "connected"
        : ideBridgeStatus;
  const toastRepo = ideContextToast
    ? repos.find((r) => r.repo_id === ideContextToast.event.repo_id) ?? null
    : null;

  const handleMountSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onMountRepo) return;
    if (!mountName.trim() || !mountPath.trim()) {
      setMountError("请填写仓库名称与本地路径。");
      return;
    }
    setMounting(true);
    setMountError(null);
    try {
      await onMountRepo({
        name: mountName.trim(),
        root_path: mountPath.trim(),
        role: mountRole,
        language_hint: mountLang,
      });
      setMountName("");
      setMountPath("");
      setMountOpen(false);
    } catch (err) {
      setMountError(err instanceof Error ? err.message : String(err));
    } finally {
      setMounting(false);
    }
  };

  return (
    <header data-testid="topbar" className="wb-topbar">
      {/* 左侧：品牌、折叠按钮与双仓选择器 */}
      <div className="wb-topbar__section">
        <button
          type="button"
          data-testid="toggle-left-sidebar"
          className={`wb-icon-btn${!leftCollapsed ? " wb-icon-btn--active" : ""}`}
          onClick={onToggleLeft}
          title={leftCollapsed ? "展开左栏（文件树与记忆）" : "折叠左栏（文件树与记忆）"}
          aria-label={leftCollapsed ? "展开左栏" : "折叠左栏"}
        >
          {leftCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
        </button>

        <div className="wb-brand">
          <Cpu size={16} color="var(--accent-primary)" />
          <span className="wb-brand__title">code-assisant</span>
        </div>

        {/* 参考仓（严格只读）选择器 */}
        <div
          data-testid="ref-repo-group"
          className={`wb-repo-pill wb-repo-pill--reference${
            activeRepoRole === "reference" ? " wb-repo-pill--active" : ""
          }`}
        >
          <button
            type="button"
            data-testid="ref-role-switch-btn"
            className="wb-repo-role-btn wb-repo-role-btn--reference"
            onClick={() => onSetActiveRepoRole("reference")}
            title="切换左栏与画布聚焦到参考仓（严格只读）"
          >
            <Lock size={11} />
            <span>参考仓 · 只读</span>
          </button>
          <select
            data-testid="ref-repo-select"
            aria-label="选择参考仓（只读）"
            className="wb-select"
            value={referenceRepoId ?? ""}
            onChange={(e) => {
              if (e.target.value) onSelectReferenceRepo(e.target.value);
            }}
          >
            {refRepos.length === 0 ? (
              <option value="">未挂载参考仓</option>
            ) : (
              refRepos.map((repo) => (
                <option key={repo.repo_id} value={repo.repo_id}>
                  {repo.name}
                </option>
              ))
            )}
          </select>
        </div>

        {/* 我的项目（确认写入）选择器 */}
        <div
          data-testid="ws-repo-group"
          className={`wb-repo-pill wb-repo-pill--workspace${
            activeRepoRole === "workspace" ? " wb-repo-pill--active" : ""
          }`}
        >
          <button
            type="button"
            data-testid="ws-role-switch-btn"
            className="wb-repo-role-btn wb-repo-role-btn--workspace"
            onClick={() => onSetActiveRepoRole("workspace")}
            title="切换左栏与画布聚焦到我的项目（确认写入）"
          >
            <PencilLine size={11} />
            <span>我的项目 · 确认写</span>
          </button>
          <select
            data-testid="ws-repo-select"
            aria-label="选择我的项目（确认写入）"
            className="wb-select"
            value={workspaceRepoId ?? ""}
            onChange={(e) => {
              if (e.target.value) onSelectWorkspaceRepo(e.target.value);
            }}
          >
            {wsRepos.length === 0 ? (
              <option value="">未挂载项目</option>
            ) : (
              wsRepos.map((repo) => (
                <option key={repo.repo_id} value={repo.repo_id}>
                  {repo.name}
                </option>
              ))
            )}
          </select>
        </div>

        {onMountRepo && (
          <button
            type="button"
            data-testid="mount-repo-btn"
            className="wb-icon-btn"
            onClick={() => {
              setMountOpen((v) => !v);
              setIdeOpen(false);
            }}
            title="挂载新的参考仓或我的项目"
          >
            <FolderPlus size={13} />
            <span>挂载</span>
          </button>
        )}
      </div>

      {/* 右侧：模型切换、Mock/Live、IDE 联动指示与右栏折叠 */}
      <div className="wb-topbar__section">
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            fontSize: 11,
            color: "var(--text-secondary)",
          }}
        >
          <span>模型</span>
          <select
            data-testid="model-select"
            aria-label="选择推理模型"
            className="wb-select mono"
            value={selectedModel}
            onChange={(e) => onSelectModel(e.target.value as ModelId)}
          >
            {AVAILABLE_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          data-testid="mode-toggle-btn"
          className={`wb-btn ${isMock ? "wb-btn--warning" : "wb-btn--primary"}`}
          style={{ padding: "4px 9px", fontSize: 11.5 }}
          onClick={onToggleDataSourceMode}
          title={
            isMock
              ? "当前使用本地契约 Mock 数据；点击切换 Live 模式"
              : `当前连接本地后端 ${apiBaseUrl}；点击切回 Mock 模式`
          }
        >
          {isMock ? <WifiOff size={13} /> : <Wifi size={13} />}
          <span>{isMock ? "Mock 模式" : "Live 模式"}</span>
          {!isMock && (
            <span
              className="mono"
              style={{
                fontSize: 10,
                opacity: 0.85,
              }}
            >
              {health?.status === "ok" ? "●" : "○"}
            </span>
          )}
        </button>

        <button
          type="button"
          data-testid="ide-status-indicator"
          data-ide-status={effectiveBridgeStatus}
          data-has-toast={ideContextToast ? "true" : "false"}
          className={`wb-badge ${
            effectiveBridgeStatus === "error" && !ideConnected
              ? "wb-badge--danger"
              : ideConnected
                ? "wb-badge--success"
                : "wb-badge--muted"
          }`}
          style={{ cursor: "pointer" }}
          onClick={() => {
            setIdeOpen((v) => !v);
            setMountOpen(false);
          }}
          title={
            latestIdeContext
              ? `最新 IDE 选区: ${latestIdeContext.editor} · ${latestIdeContext.relative_path}:${latestIdeContext.line}（轮询${idePollingEnabled ? "已开启" : "已暂停"}）`
              : "等待 VS Code / PyCharm External Tool 上下文推送（点击打开配置指南与精确跳转）"
          }
        >
          <Link2 size={11} />
          <span>IDE: {ideConnected ? "● 已连接" : "○ 待连接"}</span>
        </button>

        <button
          type="button"
          data-testid="refresh-workbench-btn"
          className="wb-icon-btn"
          onClick={onRefresh}
          disabled={loadingBootstrap}
          title="刷新仓库、健康状态与 IDE 上下文"
          aria-label="刷新工作台状态"
        >
          <RefreshCw size={13} />
        </button>

        {extraSlot}

        <button
          type="button"
          data-testid="toggle-right-sidebar"
          className={`wb-icon-btn${!rightCollapsed ? " wb-icon-btn--active" : ""}`}
          onClick={onToggleRight}
          title={rightCollapsed ? "展开右栏（AI 导读与 OpenUI 流）" : "折叠右栏（AI 导读与 OpenUI 流）"}
          aria-label={rightCollapsed ? "展开右栏" : "折叠右栏"}
        >
          {rightCollapsed ? <PanelRightOpen size={14} /> : <PanelRightClose size={14} />}
        </button>
      </div>

      {/* 挂载仓库 Popover */}
      {mountOpen && onMountRepo && (
        <form
          data-testid="mount-repo-popover"
          className="wb-popover"
          onSubmit={(e) => void handleMountSubmit(e)}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 12.5 }}>挂载本地仓库</strong>
            <button
              type="button"
              className="wb-icon-btn"
              onClick={() => setMountOpen(false)}
              aria-label="关闭挂载窗口"
            >
              <X size={12} />
            </button>
          </div>
          <input
            type="text"
            className="wb-input"
            placeholder="仓库名称，如 FastAPI-Ref"
            value={mountName}
            onChange={(e) => setMountName(e.target.value)}
          />
          <input
            type="text"
            className="wb-input mono"
            placeholder="本地绝对路径，如 /Users/dev/repos/fastapi"
            value={mountPath}
            onChange={(e) => setMountPath(e.target.value)}
          />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            <select
              className="wb-select"
              style={{ maxWidth: "none" }}
              value={mountRole}
              onChange={(e) => setMountRole(e.target.value as RepoRole)}
            >
              <option value="reference">参考仓（严格只读）</option>
              <option value="workspace">我的项目（确认写入）</option>
            </select>
            <select
              className="wb-select"
              style={{ maxWidth: "none" }}
              value={mountLang}
              onChange={(e) => setMountLang(e.target.value as RepoLanguageHint)}
            >
              <option value="python">Python</option>
              <option value="typescript">TypeScript</option>
              <option value="mixed">Mixed</option>
            </select>
          </div>
          {mountError && (
            <div style={{ color: "#fca5a5", fontSize: 11.5 }}>{mountError}</div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
            <button type="button" className="wb-btn" onClick={() => setMountOpen(false)}>
              取消
            </button>
            <button type="submit" className="wb-btn wb-btn--primary" disabled={mounting}>
              {mounting ? "挂载中..." : "确认挂载"}
            </button>
          </div>
        </form>
      )}

      {/* IDE 联动状态、精确跳转与配置指南 Popover（F25） */}
      {ideOpen && (
        <IdeBridgePopover
          apiBaseUrl={apiBaseUrl}
          repos={repos}
          activeFile={activeFile}
          latestIdeContext={latestIdeContext}
          ideJumpPreview={ideJumpPreview}
          bridgeStatus={effectiveBridgeStatus}
          pollingEnabled={idePollingEnabled}
          autoLocate={ideAutoLocate}
          pollingError={idePollingError}
          polling={polling}
          contextHistory={
            ideContextHistory.length > 0
              ? ideContextHistory
              : latestIdeContext
                ? [latestIdeContext]
                : []
          }
          requestJump={onRequestIdeJump}
          onJumpGenerated={setIdeJumpPreview}
          onOpenUri={onOpenIdeUri}
          onClose={() => setIdeOpen(false)}
          onLocateContext={locateContextEvent}
          onOpenGuideEntry={handleOpenGuideForContext}
          onTogglePolling={toggleIdePolling}
          onToggleAutoLocate={toggleIdeAutoLocate}
          onPollNow={() => void pollNow()}
        />
      )}

      {/* IDE 新选区实时到达浮动定位提示（F25） */}
      {ideContextToast && (
        <IdeContextToast
          event={ideContextToast.event}
          repo={toastRepo}
          autoLocated={ideContextToast.autoLocated}
          onLocate={(evt) => {
            locateContextEvent(evt);
            dismissIdeContextToast();
          }}
          onOpenGuide={handleOpenGuideForContext}
          onDismiss={dismissIdeContextToast}
        />
      )}
    </header>
  );
}
