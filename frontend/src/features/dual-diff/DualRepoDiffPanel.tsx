import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  Filter,
  GitCompare,
  Lock,
  PencilLine,
  ShieldAlert,
  Sparkles,
  Wrench,
} from "lucide-react";
import type { DualRepoDiffData } from "../../contracts/types";
import type { OpenUIAction } from "../../openui/actions";
import {
  buildJumpIdeAction,
  buildOpenDiffPairAction,
  buildOpenSourceAction,
  buildRequestPatchProposalAction,
  filterGapsBySeverity,
  normalizeDualRepoDiff,
  severityBadgeClass,
  severityLabel,
  severityShortLabel,
  sortGapsBySeverity,
  type NormalizedDiffGap,
  type SeverityFilter,
} from "./diffModel";

export interface DualRepoDiffPanelProps {
  data?: Partial<DualRepoDiffData> | null;
  isStreaming?: boolean;
  onAction?: (action: OpenUIAction) => void;
  /** 仅用于测试或外部预设严重度过滤条件 */
  initialSeverityFilter?: SeverityFilter;
  /** 仅用于测试或外部预设初始收起的差距 ID 列表 */
  initialCollapsedGapIds?: string[];
}

const FILTER_OPTIONS: ReadonlyArray<{ id: SeverityFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "high", label: "高危" },
  { id: "medium", label: "中度" },
  { id: "low", label: "轻度" },
];

export function DualRepoDiffPanel({
  data,
  isStreaming = false,
  onAction,
  initialSeverityFilter = "all",
  initialCollapsedGapIds = [],
}: DualRepoDiffPanelProps) {
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>(initialSeverityFilter);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(
    () => new Set(initialCollapsedGapIds)
  );
  const [proposedGapIds, setProposedGapIds] = useState<Set<string>>(() => new Set());

  const normalized = useMemo(() => normalizeDualRepoDiff(data), [data]);
  const sortedGaps = useMemo(() => sortGapsBySeverity(normalized.gaps), [normalized.gaps]);
  const visibleGaps = useMemo(
    () => filterGapsBySeverity(sortedGaps, severityFilter),
    [sortedGaps, severityFilter]
  );

  if (!data || typeof data !== "object") {
    return (
      <section data-openui-component="DualRepoDiff" className="wb-panel dual-diff">
        <span className="dual-diff__streaming-hint">正在流式生成双仓差异分析...</span>
      </section>
    );
  }

  const allVisibleCollapsed =
    visibleGaps.length > 0 && visibleGaps.every((gap) => collapsedIds.has(gap.id));

  const toggleGapExpanded = (gapId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(gapId)) {
        next.delete(gapId);
      } else {
        next.add(gapId);
      }
      return next;
    });
  };

  const toggleExpandAllVisible = () => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleCollapsed) {
        for (const gap of visibleGaps) {
          next.delete(gap.id);
        }
      } else {
        for (const gap of visibleGaps) {
          next.add(gap.id);
        }
      }
      return next;
    });
  };

  const handleOpenPair = () => {
    if (isStreaming || !normalized.refPath) return;
    onAction?.(buildOpenDiffPairAction(normalized.refPath, normalized.workspacePath));
  };

  const handleOpenSource = (
    repoId: string,
    filePath: string,
    startLine: number,
    role: "reference" | "workspace"
  ) => {
    if (isStreaming || !repoId || !filePath) return;
    onAction?.(buildOpenSourceAction(repoId, filePath, startLine, role));
  };

  const handleJumpIde = (repoId: string, filePath: string, line: number) => {
    if (isStreaming || !repoId || !filePath) return;
    onAction?.(buildJumpIdeAction(repoId, filePath, line));
  };

  const handleProposePatch = (gap: NormalizedDiffGap) => {
    if (
      isStreaming ||
      !gap.canProposePatch ||
      !normalized.workspaceRepoId ||
      !normalized.workspacePath ||
      normalized.isSameRepoWarning
    ) {
      return;
    }
    setProposedGapIds((prev) => {
      const next = new Set(prev);
      next.add(gap.id);
      return next;
    });
    onAction?.(
      buildRequestPatchProposalAction(
        normalized.workspaceRepoId,
        normalized.workspacePath,
        gap.suggestion,
        gap.title
      )
    );
  };

  return (
    <section
      data-openui-component="DualRepoDiff"
      data-severity-filter={severityFilter}
      className="wb-panel dual-diff"
    >
      {/* 顶部标题与双仓角色边界徽标 */}
      <div className="dual-diff__header">
        <div className="dual-diff__title-group">
          <strong className="dual-diff__title">
            <GitCompare size={14} color="var(--accent-primary)" />
            <span>双仓差异分析</span>
          </strong>
          <span className="dual-diff__subtitle">
            参考仓严格只读，改进补丁提案仅作用于我的项目
          </span>
        </div>

        <div className="dual-diff__repo-badges">
          <span
            data-testid="diff-ref-readonly-badge"
            data-repo-role="reference"
            data-readonly="true"
            className="wb-badge wb-badge--reference mono"
            title="参考仓受服务端只读门禁保护，禁止写入"
          >
            <Lock size={11} />
            参考仓 · 只读 {normalized.referenceRepoId || "reference"}
          </span>
          <span
            data-testid="diff-ws-writable-badge"
            data-repo-role="workspace"
            data-readonly="false"
            className="wb-badge wb-badge--workspace mono"
            title="我的项目允许经人工确认后应用补丁"
          >
            <PencilLine size={11} />
            我的项目 · 确认写 {normalized.workspaceRepoId || "workspace"}
          </span>
        </div>
      </div>

      {/* 同仓越权安全告警 */}
      {normalized.isSameRepoWarning && (
        <div data-testid="diff-same-repo-guard" className="dual-diff__guard-banner" role="alert">
          <ShieldAlert size={14} />
          <span>
            检测到目标工作仓 ID 与参考仓 ID 相同（
            <code className="mono">{normalized.referenceRepoId}</code>
            ），已禁用全部补丁提案入口以保护参考仓只读边界。
          </span>
        </div>
      )}

      {/* 双仓模块并排对照面板 */}
      <div data-testid="diff-side-by-side" className="dual-diff__pair-grid">
        {/* 左栏：参考仓（强制只读） */}
        <div
          data-testid="diff-pane-reference"
          data-repo-role="reference"
          data-readonly="true"
          className="dual-diff__pane dual-diff__pane--reference"
        >
          <div className="dual-diff__pane-head">
            <span className="dual-diff__pane-role dual-diff__pane-role--reference">
              <Lock size={12} />
              <span>参考仓模块</span>
            </span>
            <span
              data-testid="diff-pane-ref-readonly-pill"
              className="wb-badge wb-badge--reference"
            >
              <Lock size={10} />
              严格只读
            </span>
          </div>

          <div className="dual-diff__pane-path mono">
            {normalized.refPath || "等待参考仓模块路径..."}
          </div>

          <div className="dual-diff__pane-footer">
            <span className="dual-diff__pane-note">仅作架构与实现对照参考，不可写入</span>
            <div className="dual-diff__pane-actions">
              {normalized.referenceRepoId && normalized.refPath && (
                <>
                  <button
                    type="button"
                    data-testid="diff-open-ref-source-btn"
                    className="wb-btn dual-diff__mini-btn"
                    disabled={isStreaming}
                    onClick={() =>
                      handleOpenSource(
                        normalized.referenceRepoId,
                        normalized.refPath,
                        1,
                        "reference"
                      )
                    }
                  >
                    <Code2 size={11} />
                    查看源码
                  </button>
                  <button
                    type="button"
                    data-testid="diff-jump-ref-ide-btn"
                    className="wb-btn dual-diff__mini-btn"
                    disabled={isStreaming}
                    title="在 IDE 中打开参考仓文件"
                    onClick={() =>
                      handleJumpIde(normalized.referenceRepoId, normalized.refPath, 1)
                    }
                  >
                    <ExternalLink size={11} />
                    IDE
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* 右栏：我的项目（可确认写入） */}
        <div
          data-testid="diff-pane-workspace"
          data-repo-role="workspace"
          data-readonly="false"
          className="dual-diff__pane dual-diff__pane--workspace"
        >
          <div className="dual-diff__pane-head">
            <span className="dual-diff__pane-role dual-diff__pane-role--workspace">
              <PencilLine size={12} />
              <span>我的项目模块</span>
            </span>
            <span
              data-testid="diff-pane-ws-writable-pill"
              className="wb-badge wb-badge--workspace"
            >
              <PencilLine size={10} />
              可确认写入
            </span>
          </div>

          <div
            className={`dual-diff__pane-path mono${
              normalized.workspacePath ? "" : " dual-diff__pane-path--muted"
            }`}
          >
            {normalized.workspacePath ?? "（尚未映射我的项目模块）"}
          </div>

          <div className="dual-diff__pane-footer">
            <span className="dual-diff__pane-note">
              {normalized.workspacePath
                ? "补丁提案仅写入此工作区路径，落盘需二次确认"
                : "需先映射我的项目模块路径后才可生成补丁提案"}
            </span>
            <div className="dual-diff__pane-actions">
              {normalized.workspaceRepoId &&
                !normalized.isSameRepoWarning &&
                normalized.workspacePath && (
                  <>
                    <button
                      type="button"
                      data-testid="diff-open-ws-source-btn"
                      className="wb-btn dual-diff__mini-btn"
                      disabled={isStreaming}
                      onClick={() =>
                        handleOpenSource(
                          normalized.workspaceRepoId,
                          normalized.workspacePath!,
                          1,
                          "workspace"
                        )
                      }
                    >
                      <Code2 size={11} />
                      查看源码
                    </button>
                    <button
                      type="button"
                      data-testid="diff-jump-ws-ide-btn"
                      className="wb-btn dual-diff__mini-btn"
                      disabled={isStreaming}
                      title="在 IDE 中打开我的项目文件"
                      onClick={() =>
                        handleJumpIde(normalized.workspaceRepoId, normalized.workspacePath!, 1)
                      }
                    >
                      <ExternalLink size={11} />
                      IDE
                    </button>
                  </>
                )}
            </div>
          </div>
        </div>
      </div>

      {/* 并排对照快捷入口栏（保留 F18 diff-open-pair-btn 契约） */}
      {normalized.refPath && (
        <div className="dual-diff__pair-bar">
          <span className="dual-diff__pair-summary mono">
            <ArrowLeftRight size={12} color="var(--accent-primary)" />
            <span>
              {normalized.refPath} ⇄ {normalized.workspacePath ?? "（尚未映射我的项目模块）"}
            </span>
          </span>
          <button
            type="button"
            data-testid="diff-open-pair-btn"
            className="wb-btn dual-diff__mini-btn"
            disabled={isStreaming}
            onClick={handleOpenPair}
          >
            <GitCompare size={11} />
            打开双栏对照
          </button>
        </div>
      )}

      {/* 共同点区块 */}
      {normalized.similarities.length > 0 && (
        <div data-testid="diff-similarities-section" className="dual-diff__similarities">
          <div className="dual-diff__section-label">
            <CheckCircle2 size={12} color="var(--status-success)" />
            <span>共同点 ({normalized.similarities.length})</span>
          </div>
          <ul className="dual-diff__sim-list">
            {normalized.similarities.map((sim, idx) => (
              <li key={idx} className="dual-diff__sim-item">
                {sim}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 差距严重度筛选与展开控制栏 */}
      <div data-testid="diff-severity-filter-bar" className="dual-diff__filter-bar">
        <div className="dual-diff__filter-pills" role="group" aria-label="按差距严重度筛选">
          <span className="dual-diff__filter-prefix">
            <Filter size={11} />
            差距分级
          </span>
          {FILTER_OPTIONS.map((opt) => {
            const count = normalized.severityCounts[opt.id];
            const isActive = severityFilter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`diff-filter-${opt.id}`}
                data-severity-option={opt.id}
                aria-pressed={isActive}
                className={`dual-diff__filter-pill dual-diff__filter-pill--${opt.id}${
                  isActive ? " dual-diff__filter-pill--active" : ""
                }`}
                onClick={() => setSeverityFilter(opt.id)}
              >
                <span>{opt.label}</span>
                <span className="mono dual-diff__filter-count">{count}</span>
              </button>
            );
          })}
        </div>

        {visibleGaps.length > 0 && (
          <button
            type="button"
            data-testid="diff-toggle-expand-all"
            className="wb-btn dual-diff__mini-btn"
            onClick={toggleExpandAllVisible}
          >
            {allVisibleCollapsed ? "全部展开" : "全部折叠"}
          </button>
        )}
      </div>

      {/* 按严重度分级的差距清单 */}
      {normalized.gaps.length === 0 ? (
        <div className="dual-diff__empty-state">
          {isStreaming ? "正在流式分析模块差距..." : "暂未发现显著模块差距。"}
        </div>
      ) : visibleGaps.length === 0 ? (
        <div data-testid="diff-empty-filter" className="dual-diff__empty-state">
          <span>
            当前筛选（<strong>{severityFilter.toUpperCase()}</strong>）下暂无差距条目。
          </span>
          <button
            type="button"
            data-testid="diff-reset-filter-btn"
            className="wb-btn dual-diff__mini-btn"
            onClick={() => setSeverityFilter("all")}
          >
            显示全部 ({normalized.severityCounts.all})
          </button>
        </div>
      ) : (
        <div data-testid="diff-gaps-list" className="dual-diff__gaps">
          {visibleGaps.map((gap) => {
            const isExpanded = !collapsedIds.has(gap.id);
            const hasProposed = proposedGapIds.has(gap.id);

            return (
              <article
                key={gap.id}
                data-testid={`diff-gap-card-${gap.index}`}
                data-severity={gap.severity}
                data-expanded={isExpanded ? "true" : "false"}
                className={`dual-diff__gap-card dual-diff__gap-card--${gap.severity}`}
              >
                {/* 差距卡片头：折叠开关 + 严重度分级 + 补丁提案入口 */}
                <div className="dual-diff__gap-header">
                  <button
                    type="button"
                    data-testid={`diff-gap-toggle-${gap.index}`}
                    aria-expanded={isExpanded}
                    className="dual-diff__gap-toggle"
                    onClick={() => toggleGapExpanded(gap.id)}
                  >
                    <span className="dual-diff__chevron">
                      {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </span>
                    <span
                      data-testid={`diff-gap-severity-${gap.index}`}
                      className={`wb-badge ${severityBadgeClass(gap.severity)} mono`}
                    >
                      {severityShortLabel(gap.severity)} · {severityLabel(gap.severity)}
                    </span>
                    <strong className="dual-diff__gap-title">{gap.title}</strong>
                  </button>

                  <div className="dual-diff__gap-actions">
                    {hasProposed && (
                      <span
                        data-testid={`diff-gap-proposed-${gap.index}`}
                        className="wb-badge wb-badge--success"
                      >
                        已发起提案
                      </span>
                    )}
                    {gap.canProposePatch && normalized.workspacePath && (
                      <button
                        type="button"
                        data-testid={`diff-propose-patch-${gap.index}`}
                        data-target-repo={normalized.workspaceRepoId}
                        data-target-path={normalized.workspacePath}
                        className="wb-btn wb-btn--primary dual-diff__mini-btn"
                        disabled={isStreaming}
                        title={`仅针对我的项目 (${normalized.workspaceRepoId}) 的 ${normalized.workspacePath} 生成补丁提案`}
                        onClick={() => handleProposePatch(gap)}
                      >
                        <Wrench size={11} />
                        生成改进补丁提案
                      </button>
                    )}
                  </div>
                </div>

                {/* 展开的并排证据对照与改进建议 */}
                {isExpanded && (
                  <div
                    data-testid={`diff-gap-details-${gap.index}`}
                    className="dual-diff__gap-body"
                  >
                    <div className="dual-diff__evidence-grid">
                      {/* 参考仓证据（只读） */}
                      <div
                        data-testid={`diff-gap-ref-evidence-${gap.index}`}
                        className="dual-diff__evidence-box dual-diff__evidence-box--reference"
                      >
                        <div className="dual-diff__evidence-head">
                          <span className="dual-diff__evidence-label dual-diff__evidence-label--reference">
                            <Lock size={11} />
                            参考仓证据（只读）
                          </span>
                          {gap.canOpenRefSource && gap.refLocation && (
                            <button
                              type="button"
                              data-testid={`diff-gap-open-ref-${gap.index}`}
                              className="dual-diff__source-link mono"
                              disabled={isStreaming}
                              onClick={() =>
                                handleOpenSource(
                                  normalized.referenceRepoId,
                                  gap.refLocation!.filePath,
                                  gap.refLocation!.line,
                                  "reference"
                                )
                              }
                            >
                              <Code2 size={10} />
                              {gap.refLocation.filePath}:L{gap.refLocation.line}
                            </button>
                          )}
                        </div>
                        <p className="dual-diff__evidence-text">
                          {gap.ref_evidence || "（参考仓证据加载中...）"}
                        </p>
                      </div>

                      {/* 我的项目现状 */}
                      <div
                        data-testid={`diff-gap-ws-status-${gap.index}`}
                        className="dual-diff__evidence-box dual-diff__evidence-box--workspace"
                      >
                        <div className="dual-diff__evidence-head">
                          <span className="dual-diff__evidence-label dual-diff__evidence-label--workspace">
                            <PencilLine size={11} />
                            我的项目现状
                          </span>
                          {gap.canOpenWorkspaceSource && gap.workspaceLocation && (
                            <button
                              type="button"
                              data-testid={`diff-gap-open-ws-${gap.index}`}
                              className="dual-diff__source-link dual-diff__source-link--workspace mono"
                              disabled={isStreaming}
                              onClick={() =>
                                handleOpenSource(
                                  normalized.workspaceRepoId,
                                  gap.workspaceLocation!.filePath,
                                  gap.workspaceLocation!.line,
                                  "workspace"
                                )
                              }
                            >
                              <Code2 size={10} />
                              {gap.workspaceLocation.filePath}:L{gap.workspaceLocation.line}
                            </button>
                          )}
                        </div>
                        <p className="dual-diff__evidence-text">
                          {gap.workspace_status || "（我的项目现状加载中...）"}
                        </p>
                      </div>
                    </div>

                    {/* 改进建议 */}
                    {gap.suggestion && (
                      <div
                        data-testid={`diff-gap-suggestion-${gap.index}`}
                        className="dual-diff__suggestion"
                      >
                        <div className="dual-diff__suggestion-head">
                          <Sparkles size={11} color="var(--accent-primary)" />
                          <span>
                            改进建议
                            {normalized.workspacePath
                              ? `（仅作用于我的项目 ${normalized.workspacePath}）`
                              : "（仅限我的项目）"}
                          </span>
                        </div>
                        <p className="dual-diff__suggestion-text">{gap.suggestion}</p>
                        {!normalized.workspacePath && !normalized.isSameRepoWarning && (
                          <div className="dual-diff__unmapped-hint">
                            <AlertTriangle size={11} />
                            <span>尚未指定 workspace 目标文件路径，已暂缓补丁提案按钮。</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
