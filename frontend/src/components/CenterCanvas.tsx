import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  ExternalLink,
  GitCompare,
  Lock,
  Network,
  PencilLine,
  Play,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import type {
  ArchitectureMapData,
  DualRepoDiffData,
  ErrorEnvelope,
  FileSliceResponse,
  MasteryStatus,
  MentalModelCardData,
  PatchConfirmResponse,
  PatchProposal,
  RepoInfo,
  StepTrace,
} from "../contracts/types";
import {
  CENTER_TABS,
  type ActiveFileSelection,
  type CenterTabId,
} from "../state/workbenchStore";

/**
 * 为后续 F19–F23 预留的清晰插槽接口：
 * 传入任意 Tab 的自定义 ReactNode 后，中栏画布会自动挂载该专用交互视图。
 */
export interface CenterCanvasSlots {
  architecture?: ReactNode;
  source_mental_model?: ReactNode;
  step_playback?: ReactNode;
  dual_diff?: ReactNode;
  patch_confirm?: ReactNode;
}

export interface CenterCanvasProps {
  activeTab: CenterTabId;
  activeRepo: RepoInfo | null;
  referenceRepo: RepoInfo | null;
  workspaceRepo: RepoInfo | null;
  activeFile: ActiveFileSelection | null;
  activeNodeId: string | null;
  fileSlice: FileSliceResponse | null;
  architectureMap: ArchitectureMapData | null;
  mentalModel: MentalModelCardData | null;
  missingModelKey?: boolean;
  stepTrace: StepTrace | null;
  dualRepoDiff: DualRepoDiffData | null;
  patchProposal: PatchProposal | null;
  patchGuardError: ErrorEnvelope | null;
  patchConfirmResult: PatchConfirmResponse | null;
  loadingTab?: boolean;
  tabScrollTop?: number;
  onTabChange: (tab: CenterTabId) => void;
  onScrollTopChange?: (tab: CenterTabId, scrollTop: number) => void;
  onSelectNode: (nodeId: string, filePath: string, startLine: number) => void;
  onOpenSource: (repoId: string, filePath: string, startLine: number) => void;
  onRunStepTrace: (options?: { simulated?: boolean }) => void;
  onRequestPatchProposal: (targetPath: string, suggestion: string) => void;
  onTestReferenceWriteGuard: () => void;
  onConfirmPatch: (proposalId: string, confirmToken: string) => void;
  onRejectPatch: (proposalId: string) => void;
  onJumpIde: (repoId: string, filePath: string, line: number) => void;
  slots?: CenterCanvasSlots;
}

function tabIcon(tabId: CenterTabId) {
  switch (tabId) {
    case "architecture":
      return <Network size={13} />;
    case "source_mental_model":
      return <Code2 size={13} />;
    case "step_playback":
      return <Terminal size={13} />;
    case "dual_diff":
      return <GitCompare size={13} />;
    case "patch_confirm":
      return <ShieldAlert size={13} />;
  }
}

function masteryBadgeClass(mastery: MasteryStatus): string {
  if (mastery === "mastered") return "wb-badge--success";
  if (mastery === "confused") return "wb-badge--warning";
  return "wb-badge--muted";
}

function masteryLabel(mastery: MasteryStatus): string {
  if (mastery === "mastered") return "已掌握";
  if (mastery === "confused") return "有困惑";
  return "待读";
}

export function CenterCanvas({
  activeTab,
  activeRepo,
  referenceRepo,
  workspaceRepo,
  activeFile,
  activeNodeId,
  fileSlice,
  architectureMap,
  mentalModel,
  missingModelKey = false,
  stepTrace,
  dualRepoDiff,
  patchProposal,
  patchGuardError,
  patchConfirmResult,
  loadingTab = false,
  tabScrollTop = 0,
  onTabChange,
  onScrollTopChange,
  onSelectNode,
  onOpenSource,
  onRunStepTrace,
  onRequestPatchProposal,
  onTestReferenceWriteGuard,
  onConfirmPatch,
  onRejectPatch,
  onJumpIde,
  slots,
}: CenterCanvasProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [stepIdx, setStepIdx] = useState(0);

  useEffect(() => {
    setStepIdx(0);
  }, [stepTrace?.trace_id]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = tabScrollTop;
    }
  }, [activeTab, tabScrollTop]);

  const currentFileLines = fileSlice ? fileSlice.content.split("\n") : [];
  const boundedStepIdx =
    stepTrace && stepTrace.steps.length > 0
      ? Math.min(Math.max(0, stepIdx), stepTrace.steps.length - 1)
      : 0;
  const activeStep = stepTrace?.steps[boundedStepIdx] ?? null;

  return (
    <div data-testid="center-canvas" className="wb-center">
      {/* 中栏 5 标签导航条 */}
      <div className="wb-center__tabbar">
        <div
          data-testid="center-tab-bar"
          className="wb-center__tabs"
          role="tablist"
          aria-label="中栏多标签主画布"
        >
          {CENTER_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={`center-tab-${tab.id}`}
                className={`wb-center__tab${isActive ? " wb-center__tab--active" : ""}`}
                title={tab.description}
                onClick={() => onTabChange(tab.id)}
              >
                {tabIcon(tab.id)}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* 右侧活跃上下文面包屑 */}
        {activeFile && (
          <div
            data-testid="center-active-breadcrumb"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              flexShrink: 0,
              fontSize: 11,
            }}
          >
            <span
              className={`wb-badge ${
                activeRepo?.role === "workspace"
                  ? "wb-badge--workspace"
                  : "wb-badge--reference"
              }`}
              style={{ fontSize: 10, padding: "1px 6px" }}
            >
              {activeRepo?.role === "workspace" ? <PencilLine size={10} /> : <Lock size={10} />}
              {activeRepo?.role === "workspace" ? "我的项目" : "参考仓"}
            </span>
            <span className="mono" style={{ color: "var(--text-secondary)" }}>
              {activeFile.path}:L{activeFile.start_line}
            </span>
          </div>
        )}
      </div>

      {/* 中栏滚动内容区 */}
      <div
        ref={bodyRef}
        data-testid="center-canvas-body"
        className="wb-center__body"
        onScroll={(e) => {
          onScrollTopChange?.(activeTab, e.currentTarget.scrollTop);
        }}
      >
        {loadingTab && (
          <div
            style={{
              marginBottom: 10,
              fontSize: 11.5,
              color: "var(--accent-primary)",
            }}
          >
            正在同步契约视图数据...
          </div>
        )}

        {/* Tab 1: 骨架地图（F19 插槽） */}
        {activeTab === "architecture" && (
          <div data-testid="center-panel-architecture" style={{ display: "grid", gap: 12 }}>
            {slots?.architecture ?? (
              <>
                <div className="wb-panel" style={{ padding: 14, display: "grid", gap: 12 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <div>
                      <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14 }}>
                        <Network size={15} color="var(--accent-primary)" />
                        骨架主链路地图
                      </strong>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
                        当前仓库：{activeRepo?.name ?? architectureMap?.repo_id ?? "未选择"} · 点击核心节点联动打开源码与心智模型
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <span className="wb-badge wb-badge--muted">
                        核心节点：{architectureMap?.nodes.length ?? 0}
                      </span>
                      <span className="wb-badge wb-badge--muted">
                        已隐藏胶水文件：{architectureMap?.hidden_glue_count ?? 0}
                      </span>
                    </div>
                  </div>

                  {architectureMap ? (
                    <>
                      <div style={{ display: "grid", gap: 8 }}>
                        {architectureMap.nodes.map((node) => {
                          const isSelected = activeNodeId === node.id;
                          return (
                            <div
                              key={node.id}
                              data-testid={`canvas-arch-node-${node.id}`}
                              style={{
                                padding: "10px 12px",
                                borderRadius: "var(--radius-sm)",
                                background: isSelected
                                  ? "var(--accent-primary-bg)"
                                  : "var(--bg-surface)",
                                border: `1px solid ${
                                  isSelected
                                    ? "rgba(56, 189, 248, 0.45)"
                                    : "var(--border-subtle)"
                                }`,
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                gap: 10,
                                flexWrap: "wrap",
                              }}
                            >
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                  <button
                                    type="button"
                                    data-testid={`canvas-open-node-${node.id}`}
                                    className="wb-btn wb-btn--primary"
                                    style={{ padding: "3px 9px", fontWeight: 600 }}
                                    onClick={() =>
                                      onSelectNode(node.id, node.file_path, node.start_line)
                                    }
                                  >
                                    {node.label}
                                  </button>
                                  <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                                    {node.file_path}:L{node.start_line}
                                  </span>
                                  <span className={`wb-badge ${masteryBadgeClass(node.mastery)}`}>
                                    {masteryLabel(node.mastery)}
                                  </span>
                                </div>
                                <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 5 }}>
                                  {node.role_summary}
                                </div>
                              </div>

                              <button
                                type="button"
                                className="wb-btn"
                                style={{ padding: "4px 8px", fontSize: 11 }}
                                onClick={() =>
                                  onJumpIde(architectureMap.repo_id, node.file_path, node.start_line)
                                }
                              >
                                <ExternalLink size={12} />
                                IDE 跳转
                              </button>
                            </div>
                          );
                        })}
                      </div>

                      <div
                        style={{
                          display: "flex",
                          gap: 6,
                          flexWrap: "wrap",
                          paddingTop: 8,
                          borderTop: "1px solid var(--border-subtle)",
                        }}
                      >
                        {architectureMap.edges.map((edge, idx) => (
                          <span
                            key={`${edge.from_id}-${edge.to_id}-${idx}`}
                            className="wb-badge wb-badge--muted mono"
                          >
                            {edge.from_id}
                            <ArrowRight size={10} />
                            {edge.to_id} ({edge.relation})
                          </span>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                      {activeRepo
                        ? "正在加载骨架地图..."
                        : "请先在顶部工具栏点击「挂载」添加本地仓库，即可生成骨架主链路地图。"}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Tab 2: 源码与心智模型（F20 插槽） */}
        {activeTab === "source_mental_model" && (
          <div data-testid="center-panel-source_mental_model" style={{ display: "grid", gap: 12 }}>
            {slots?.source_mental_model ?? (
              <div className="wb-dual-grid">
                {/* 左半栏：源码切片阅读器 */}
                <section className="wb-panel" style={{ padding: 12, display: "grid", gap: 10 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <Code2 size={14} color="var(--accent-primary)" />
                      <strong className="mono" style={{ fontSize: 12.5 }}>
                        {fileSlice?.path ?? activeFile?.path ?? "未选择源码文件"}
                      </strong>
                      {activeRepo && (
                        <span
                          className={`wb-badge ${
                            activeRepo.role === "reference"
                              ? "wb-badge--reference"
                              : "wb-badge--workspace"
                          }`}
                        >
                          {activeRepo.role === "reference" ? <Lock size={10} /> : <PencilLine size={10} />}
                          {activeRepo.role === "reference" ? "只读" : "确认写"}
                        </span>
                      )}
                    </div>

                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        data-testid="canvas-run-trace-btn"
                        className="wb-btn wb-btn--primary"
                        style={{ padding: "3px 8px", fontSize: 11 }}
                        onClick={() => onRunStepTrace({ simulated: false })}
                      >
                        <Play size={11} />
                        步进运行
                      </button>
                      {activeFile && (
                        <button
                          type="button"
                          className="wb-btn"
                          style={{ padding: "3px 8px", fontSize: 11 }}
                          onClick={() =>
                            onJumpIde(activeFile.repo_id, activeFile.path, activeFile.start_line)
                          }
                        >
                          <ExternalLink size={11} />
                          IDE
                        </button>
                      )}
                    </div>
                  </div>

                  {fileSlice ? (
                    <pre
                      data-testid="canvas-source-code"
                      className="wb-code-block"
                      style={{ maxHeight: 420, padding: 8 }}
                    >
                      {currentFileLines.map((lineText, idx) => {
                        const lineNo = fileSlice.start_line + idx;
                        const isTarget = activeFile?.start_line === lineNo;
                        return (
                          <div
                            key={lineNo}
                            style={{
                              display: "flex",
                              gap: 10,
                              padding: "0 4px",
                              background: isTarget ? "var(--accent-primary-bg)" : "transparent",
                              borderLeft: isTarget
                                ? "2px solid var(--accent-primary)"
                                : "2px solid transparent",
                            }}
                          >
                            <span
                              style={{
                                width: 32,
                                textAlign: "right",
                                color: isTarget ? "var(--accent-primary)" : "var(--text-muted)",
                                userSelect: "none",
                                flexShrink: 0,
                              }}
                            >
                              {lineNo}
                            </span>
                            <span style={{ whiteSpace: "pre" }}>{lineText || " "}</span>
                          </div>
                        );
                      })}
                    </pre>
                  ) : (
                    <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                      请从左栏文件树或骨架地图选择一个文件查看源码切片。
                    </div>
                  )}
                </section>

                {/* 右半栏：极简心智模型对照 */}
                <section className="wb-panel" style={{ padding: 12, display: "grid", gap: 10 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                      <BookOpen size={14} color="var(--accent-primary)" />
                      {mentalModel?.title ?? "15–50 行极简心智模型"}
                    </strong>
                    {mentalModel && (
                      <span className="wb-badge wb-badge--reference mono">
                        {mentalModel.source_ref.file_path} L{mentalModel.source_ref.start_line}-L
                        {mentalModel.source_ref.end_line}
                      </span>
                    )}
                  </div>

                  {mentalModel ? (
                    <>
                      <div
                        style={{
                          padding: "8px 10px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          fontSize: 12,
                          color: "var(--text-secondary)",
                        }}
                      >
                        <strong style={{ color: "var(--text-primary)" }}>设计动机：</strong>
                        {mentalModel.design_motivation}
                      </div>

                      <pre className="wb-code-block" style={{ maxHeight: 260 }}>
                        {mentalModel.minimal_pseudocode}
                      </pre>

                      <div style={{ display: "grid", gap: 5 }}>
                        {mentalModel.line_mappings.map((m, idx) => (
                          <button
                            key={`${m.pseudo_line}-${m.source_line}-${idx}`}
                            type="button"
                            className="wb-tree-row"
                            style={{
                              padding: "5px 8px",
                              background: "var(--bg-surface)",
                              borderColor: "var(--border-subtle)",
                            }}
                            onClick={() =>
                              onOpenSource(
                                mentalModel.source_ref.repo_id,
                                mentalModel.source_ref.file_path,
                                m.source_line
                              )
                            }
                          >
                            <span className="wb-badge mono">
                              P{m.pseudo_line} → L{m.source_line}
                            </span>
                            <span style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                              {m.note}
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                      {missingModelKey
                        ? "要生成极简心智模型，请在启动终端设置 DEEPSEEK_API_KEY，重启工作台后刷新页面。"
                        : loadingTab
                          ? "正在加载极简心智模型..."
                          : "暂无极简心智模型，请选择有源码的文件或检查模型服务后重试。"}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}

        {/* Tab 3: 步进回放（F21 插槽） */}
        {activeTab === "step_playback" && (
          <div data-testid="center-panel-step_playback" style={{ display: "grid", gap: 12 }}>
            {slots?.step_playback ?? (
              <section className="wb-panel" style={{ padding: 14, display: "grid", gap: 12 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14 }}>
                    <Terminal size={15} color="var(--accent-primary)" />
                    步进式可视化执行回放
                    {stepTrace && <span className="mono">· {stepTrace.entry_symbol}</span>}
                  </strong>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      data-testid="canvas-step-real-btn"
                      className={`wb-btn ${stepTrace?.mode === "real" ? "wb-btn--primary" : ""}`}
                      style={{ padding: "4px 8px", fontSize: 11 }}
                      onClick={() => onRunStepTrace({ simulated: false })}
                    >
                      <ShieldCheck size={12} />
                      沙箱真实执行
                    </button>
                    <button
                      type="button"
                      data-testid="canvas-step-sim-btn"
                      className={`wb-btn ${stepTrace?.mode === "simulated" ? "wb-btn--warning" : ""}`}
                      style={{ padding: "4px 8px", fontSize: 11 }}
                      onClick={() => onRunStepTrace({ simulated: true })}
                    >
                      <AlertTriangle size={12} />
                      模拟推演示例
                    </button>
                  </div>
                </div>

                {stepTrace ? (
                  <>
                    {stepTrace.mode === "simulated" ? (
                      <div
                        data-testid="canvas-step-sim-banner"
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
                        {stepTrace.fallback_reason}
                      </div>
                    ) : (
                      <div
                        style={{
                          padding: "6px 10px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--status-success-bg)",
                          border: "1px solid rgba(16, 185, 129, 0.35)",
                          color: "#6ee7b7",
                          fontSize: 12,
                        }}
                      >
                        沙箱真实执行（已自动 Mock 外部 LLM / 网络调用 · 耗时 {stepTrace.duration_ms}ms）
                      </div>
                    )}

                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="wb-btn"
                        disabled={boundedStepIdx <= 0}
                        onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                      >
                        <ChevronLeft size={13} />
                        上一步
                      </button>
                      <span className="mono" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                        Step {boundedStepIdx + 1} / {stepTrace.steps.length}
                      </span>
                      <button
                        type="button"
                        className="wb-btn"
                        disabled={boundedStepIdx >= stepTrace.steps.length - 1}
                        onClick={() =>
                          setStepIdx((i) => Math.min(stepTrace.steps.length - 1, i + 1))
                        }
                      >
                        下一步
                        <ChevronRight size={13} />
                      </button>
                    </div>

                    <div className="wb-dual-grid">
                      <pre className="wb-code-block" style={{ maxHeight: 280 }}>
                        {stepTrace.code_lines
                          .map((cl) => {
                            const marker = cl.line === activeStep?.line ? "▶ " : "  ";
                            return `${marker}${String(cl.line).padStart(3, " ")} | ${cl.text}`;
                          })
                          .join("\n")}
                      </pre>

                      <div style={{ display: "grid", gap: 8 }}>
                        {activeStep && (
                          <div
                            style={{
                              padding: 10,
                              borderRadius: "var(--radius-sm)",
                              background: "var(--bg-surface)",
                              border: "1px solid var(--border-subtle)",
                              display: "grid",
                              gap: 6,
                              fontSize: 12,
                            }}
                          >
                            <div>
                              <strong className="mono">L{activeStep.line}</strong> ·{" "}
                              {activeStep.explanation}
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                              locals_snapshot: {JSON.stringify(activeStep.locals_snapshot)}
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: "#fde68a" }}>
                              locals_diff: {JSON.stringify(activeStep.locals_diff)}
                            </div>
                          </div>
                        )}
                        {stepTrace.mocked_calls.length > 0 && (
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {stepTrace.mocked_calls.map((mc, i) => (
                              <span key={i} className="wb-badge wb-badge--reference mono">
                                Mock({mc.kind}): {mc.target}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    点击上方按钮加载沙箱步进轨迹或模拟推演样例。
                  </div>
                )}
              </section>
            )}
          </div>
        )}

        {/* Tab 4: 双仓差异（F22 插槽） */}
        {activeTab === "dual_diff" && (
          <div data-testid="center-panel-dual_diff" style={{ display: "grid", gap: 12 }}>
            {slots?.dual_diff ?? (
              <section className="wb-panel" style={{ padding: 14, display: "grid", gap: 12 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14 }}>
                    <GitCompare size={15} color="var(--accent-primary)" />
                    双仓模块深度差异对照
                  </strong>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <span className="wb-badge wb-badge--reference">
                      <Lock size={11} />
                      参考仓：{referenceRepo?.name ?? dualRepoDiff?.reference_repo_id ?? "未挂载"}
                    </span>
                    <span className="wb-badge wb-badge--workspace">
                      <PencilLine size={11} />
                      我的项目：{workspaceRepo?.name ?? dualRepoDiff?.workspace_repo_id ?? "未挂载"}
                    </span>
                  </div>
                </div>

                {dualRepoDiff ? (
                  <>
                    <div
                      className="mono"
                      style={{
                        padding: "8px 10px",
                        borderRadius: "var(--radius-sm)",
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        fontSize: 12,
                      }}
                    >
                      {dualRepoDiff.module_pair.ref_path} ⇄{" "}
                      {dualRepoDiff.module_pair.workspace_path ?? "（待映射我的项目模块）"}
                    </div>

                    <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                      <strong style={{ color: "var(--text-primary)" }}>共同点：</strong>
                      {dualRepoDiff.similarities.join("；")}
                    </div>

                    <div style={{ display: "grid", gap: 8 }}>
                      {dualRepoDiff.gaps.map((gap, idx) => (
                        <div
                          key={`${gap.title}-${idx}`}
                          style={{
                            padding: "10px 12px",
                            borderRadius: "var(--radius-sm)",
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                            display: "grid",
                            gap: 5,
                          }}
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
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span
                                className={`wb-badge mono ${
                                  gap.severity === "high"
                                    ? "wb-badge--danger"
                                    : gap.severity === "medium"
                                      ? "wb-badge--warning"
                                      : "wb-badge--muted"
                                }`}
                              >
                                {gap.severity.toUpperCase()}
                              </span>
                              <strong style={{ fontSize: 12.5 }}>{gap.title}</strong>
                            </div>
                            <button
                              type="button"
                              data-testid={`canvas-propose-patch-${idx}`}
                              className="wb-btn wb-btn--primary"
                              style={{ padding: "3px 8px", fontSize: 11 }}
                              onClick={() =>
                                onRequestPatchProposal(
                                  dualRepoDiff.module_pair.workspace_path ??
                                    "src/runtime/scheduler.ts",
                                  gap.suggestion
                                )
                              }
                            >
                              <Wrench size={11} />
                              生成我的项目补丁提案
                            </button>
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                            参考仓证据：{gap.ref_evidence}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                            我的项目现状：{gap.workspace_status}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--text-primary)" }}>
                            改进建议：{gap.suggestion}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    正在加载双仓差异分析...
                  </div>
                )}
              </section>
            )}
          </div>
        )}

        {/* Tab 5: 写入确认（F23 插槽） */}
        {activeTab === "patch_confirm" && (
          <div data-testid="center-panel-patch_confirm" style={{ display: "grid", gap: 12 }}>
            {slots?.patch_confirm ?? (
              <section className="wb-panel" style={{ padding: 14, display: "grid", gap: 12 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14 }}>
                    <ShieldAlert size={15} color="var(--status-warning)" />
                    高风险写入确认门禁（WriteGuard）
                  </strong>
                  <button
                    type="button"
                    data-testid="canvas-test-ref-guard-btn"
                    className="wb-btn wb-btn--danger"
                    style={{ padding: "4px 8px", fontSize: 11 }}
                    onClick={onTestReferenceWriteGuard}
                  >
                    <Lock size={11} />
                    测试参考仓只读拦截
                  </button>
                </div>

                {patchGuardError && (
                  <div
                    data-testid="canvas-patch-guard-error"
                    style={{
                      padding: 10,
                      borderRadius: "var(--radius-sm)",
                      background: "var(--status-danger-bg)",
                      border: "1px solid var(--status-danger-border)",
                      color: "#fecaca",
                      fontSize: 12,
                    }}
                  >
                    <div className="mono" style={{ fontWeight: 700 }}>
                      {patchGuardError.error.code}
                    </div>
                    <div>{patchGuardError.error.message}</div>
                    <div style={{ color: "var(--text-secondary)", marginTop: 4 }}>
                      {patchGuardError.error.hint}
                    </div>
                  </div>
                )}

                {patchConfirmResult && (
                  <div
                    data-testid="canvas-patch-applied-banner"
                    style={{
                      padding: 10,
                      borderRadius: "var(--radius-sm)",
                      background: "var(--status-success-bg)",
                      border: "1px solid rgba(16, 185, 129, 0.4)",
                      color: "#6ee7b7",
                      fontSize: 12,
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <CheckCircle2 size={14} />
                    <span>
                      已原子落盘至 <code className="mono">{patchConfirmResult.target_path}</code>
                      （sha256: {patchConfirmResult.new_sha256.slice(0, 8)}）
                    </span>
                  </div>
                )}

                {patchProposal ? (
                  <div style={{ display: "grid", gap: 10 }}>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                      <span className="wb-badge wb-badge--workspace mono">
                        <PencilLine size={10} />
                        {patchProposal.repo_id}
                      </span>
                      <span className="wb-badge wb-badge--muted mono">
                        {patchProposal.target_path}
                      </span>
                      <span className="wb-badge wb-badge--warning mono">
                        base:{patchProposal.base_sha256.slice(0, 8)}
                      </span>
                    </div>

                    <div
                      style={{
                        padding: "8px 10px",
                        borderRadius: "var(--radius-sm)",
                        background: "var(--status-warning-bg)",
                        border: "1px solid var(--status-warning-border)",
                        color: "#fde68a",
                        fontSize: 12,
                      }}
                    >
                      <strong>风险摘要：</strong>
                      {patchProposal.risk_summary}
                    </div>

                    <pre className="wb-code-block" style={{ maxHeight: 260, padding: 8 }}>
                      {patchProposal.unified_diff.split("\n").map((line, idx) => {
                        const isAdd = line.startsWith("+") && !line.startsWith("+++");
                        const isDel = line.startsWith("-") && !line.startsWith("---");
                        const isHunk = line.startsWith("@@");
                        return (
                          <div
                            key={idx}
                            style={{
                              padding: "0 4px",
                              background: isAdd
                                ? "var(--diff-add-bg)"
                                : isDel
                                  ? "var(--diff-del-bg)"
                                  : isHunk
                                    ? "var(--diff-hunk-bg)"
                                    : "transparent",
                              color: isAdd
                                ? "var(--diff-add-text)"
                                : isDel
                                  ? "var(--diff-del-text)"
                                  : isHunk
                                    ? "var(--diff-hunk-text)"
                                    : "var(--text-primary)",
                            }}
                          >
                            {line || " "}
                          </div>
                        );
                      })}
                    </pre>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        data-testid="canvas-patch-reject-btn"
                        className="wb-btn"
                        onClick={() => onRejectPatch(patchProposal.proposal_id)}
                      >
                        <X size={13} />
                        取消提案
                      </button>
                      <button
                        type="button"
                        data-testid="canvas-patch-confirm-btn"
                        className="wb-btn wb-btn--warning"
                        onClick={() =>
                          onConfirmPatch(patchProposal.proposal_id, patchProposal.confirm_token)
                        }
                      >
                        <Check size={13} />
                        确认写入 {patchProposal.target_path}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    当前无待确认补丁提案。可在「双仓差异」标签中点击某条改进建议生成我的项目补丁提案。
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
