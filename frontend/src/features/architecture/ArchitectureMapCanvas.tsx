import { useId, useMemo, useState } from "react";
import {
  ArrowRight,
  Code2,
  ExternalLink,
  Eye,
  EyeOff,
  Filter,
  GitBranch,
  Network,
  RotateCcw,
} from "lucide-react";
import type { ArchitectureMapData } from "../../contracts/types";
import type { OpenUIAction } from "../../openui/actions";
import {
  buildJumpIdeAction,
  buildSelectNodeAction,
  computeDagLayout,
  computeNodeChainHighlight,
  filterVisibleGraph,
  masteryBadgeClass,
  masteryLabel,
  normalizeArchitectureMap,
  type ChainHighlightState,
  type NormalizedArchNode,
} from "./graphModel";

export interface ArchitectureMapCanvasProps {
  data?: Partial<ArchitectureMapData> | null;
  isStreaming?: boolean;
  onAction?: (action: OpenUIAction) => void;
  /** 仅用于测试或外部预设初始高亮节点 */
  initialSelectedNodeId?: string | null;
  /** 仅用于测试或外部预设展开胶水过滤提示 */
  initialShowGlueHint?: boolean;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

function chainStateBadgeLabel(state: ChainHighlightState): string | null {
  switch (state) {
    case "selected":
      return "当前焦点";
    case "upstream":
      return "上游依赖";
    case "downstream":
      return "下游流向";
    case "both":
      return "环路上下游";
    default:
      return null;
  }
}

export function ArchitectureMapCanvas({
  data,
  isStreaming = false,
  onAction,
  initialSelectedNodeId = null,
  initialShowGlueHint = false,
}: ArchitectureMapCanvasProps) {
  const rawMarkerId = useId();
  const markerPrefix = useMemo(() => `arch-arrow-${rawMarkerId.replace(/[^a-zA-Z0-9_-]/g, "")}`, [rawMarkerId]);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialSelectedNodeId);
  const [showGlueHint, setShowGlueHint] = useState<boolean>(initialShowGlueHint);
  const [hideNonCoreNodes, setHideNonCoreNodes] = useState<boolean>(true);

  const normalized = useMemo(() => normalizeArchitectureMap(data), [data]);
  const visibleGraph = useMemo(
    () => filterVisibleGraph(normalized, hideNonCoreNodes),
    [normalized, hideNonCoreNodes]
  );
  const layout = useMemo(
    () => computeDagLayout(visibleGraph.nodes, visibleGraph.edges),
    [visibleGraph.nodes, visibleGraph.edges]
  );
  const chain = useMemo(
    () => computeNodeChainHighlight(visibleGraph.nodes, visibleGraph.edges, selectedNodeId),
    [visibleGraph.nodes, visibleGraph.edges, selectedNodeId]
  );

  const nodeById = useMemo(
    () => new Map<string, NormalizedArchNode>(visibleGraph.nodes.map((n) => [n.id, n])),
    [visibleGraph.nodes]
  );

  if (!data || typeof data !== "object") {
    return (
      <section data-openui-component="ArchitectureMap" className="wb-panel arch-map">
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
          正在流式加载骨架主链路地图...
        </span>
      </section>
    );
  }

  const selectedNode = chain.selectedId ? nodeById.get(chain.selectedId) ?? null : null;

  const handleSelectAndJump = (node: NormalizedArchNode) => {
    setSelectedNodeId(node.id);
    if (!isStreaming && node.canSelect) {
      onAction?.(buildSelectNodeAction(node));
    }
  };

  const handleJumpIde = (node: NormalizedArchNode) => {
    if (!isStreaming && node.canJump) {
      onAction?.(buildJumpIdeAction(normalized.repoId, node));
    }
  };

  const handleToggleGlueHint = () => {
    setShowGlueHint((prev) => !prev);
  };

  const markerForState = (state: ChainHighlightState): string => {
    switch (state) {
      case "upstream":
        return `url(#${markerPrefix}-upstream)`;
      case "downstream":
        return `url(#${markerPrefix}-downstream)`;
      case "both":
        return `url(#${markerPrefix}-both)`;
      case "dimmed":
        return `url(#${markerPrefix}-dimmed)`;
      default:
        return `url(#${markerPrefix}-default)`;
    }
  };

  return (
    <section
      data-openui-component="ArchitectureMap"
      data-selected-node={chain.selectedId ?? ""}
      className="wb-panel arch-map"
    >
      {/* 头部标题与统计 */}
      <div className="arch-map__header">
        <div className="arch-map__title-group">
          <strong className="arch-map__title">
            <Network size={14} color="var(--accent-primary)" />
            <span>骨架主链路地图</span>
            {normalized.repoId && (
              <span className="mono arch-map__repo-id">({normalized.repoId})</span>
            )}
          </strong>
          <span className="arch-map__subtitle">
            点击任一节点高亮上下游有向链路并联动打开源码
          </span>
        </div>

        <div className="arch-map__stats">
          <span data-testid="arch-core-count" className="wb-badge wb-badge--muted">
            核心节点: {visibleGraph.nodes.length}
          </span>
          <button
            type="button"
            data-testid="arch-glue-toggle"
            aria-pressed={showGlueHint}
            data-glue-expanded={showGlueHint ? "true" : "false"}
            className={`arch-map__glue-toggle${showGlueHint ? " arch-map__glue-toggle--active" : ""}`}
            onClick={handleToggleGlueHint}
            title="查看或切换胶水文件过滤提示"
          >
            <Filter size={11} />
            <span>已隐藏胶水文件: {visibleGraph.totalHiddenGlueCount}</span>
          </button>
        </div>
      </div>

      {/* 掌握度状态图例汇总条 */}
      <div data-testid="arch-mastery-summary" className="arch-map__mastery-bar">
        <div className="arch-map__mastery-legend">
          <span className="arch-map__legend-item">
            <span className="arch-map__dot arch-map__dot--mastered" />
            已掌握 {normalized.masteryCounts.mastered}
          </span>
          <span className="arch-map__legend-item">
            <span className="arch-map__dot arch-map__dot--confused" />
            有困惑 {normalized.masteryCounts.confused}
          </span>
          <span className="arch-map__legend-item">
            <span className="arch-map__dot arch-map__dot--unread" />
            待读 {normalized.masteryCounts.unread}
          </span>
        </div>

        {chain.selectedId && (
          <button
            type="button"
            data-testid="arch-clear-selection"
            className="wb-btn"
            style={{ padding: "2px 7px", fontSize: 11 }}
            onClick={() => setSelectedNodeId(null)}
          >
            <RotateCcw size={11} />
            清除高亮
          </button>
        )}
      </div>

      {/* 胶水过滤提示抽屉 */}
      {showGlueHint && (
        <div data-testid="arch-glue-hint-panel" className="arch-map__glue-panel">
          <div className="arch-map__glue-panel-header">
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12 }}>
              <Filter size={12} color="var(--accent-primary)" />
              胶水过滤已生效（共隐藏 {visibleGraph.totalHiddenGlueCount} 项噪声）
            </strong>
            {normalized.nonCoreNodeCount > 0 && (
              <button
                type="button"
                data-testid="arch-toggle-noncore-btn"
                className="wb-btn"
                style={{ padding: "2px 8px", fontSize: 11 }}
                onClick={() => setHideNonCoreNodes((prev) => !prev)}
              >
                {hideNonCoreNodes ? <Eye size={11} /> : <EyeOff size={11} />}
                {hideNonCoreNodes
                  ? `显示 ${normalized.nonCoreNodeCount} 个辅助节点`
                  : "仅看核心主链路"}
              </button>
            )}
          </div>
          <div>
            自动屏蔽空 <span className="mono">__init__.py</span>、类型转发、构建脚本与格式化配置，保留{" "}
            <strong style={{ color: "var(--text-primary)" }}>{normalized.coreNodeCount}</strong> 个核心模块节点与{" "}
            <strong style={{ color: "var(--text-primary)" }}>{visibleGraph.edges.length}</strong> 条上下游有向依赖。
          </div>
          <div className="arch-map__glue-tags">
            <span className="wb-badge wb-badge--muted mono">__init__.py</span>
            <span className="wb-badge wb-badge--muted mono">re-exports</span>
            <span className="wb-badge wb-badge--muted mono">build / lint config</span>
          </div>
        </div>
      )}

      {/* 主体：SVG 有向骨架图 */}
      {visibleGraph.nodes.length === 0 ? (
        <div style={{ color: "var(--text-muted)", fontSize: 12, padding: "8px 2px" }}>
          {isStreaming ? "正在接收主链路节点..." : "暂无核心节点"}
        </div>
      ) : (
        <>
          <div className="arch-map__canvas-wrap">
            <svg
              data-testid="arch-graph-svg"
              className="arch-map__svg"
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              role="img"
              aria-label={`骨架主链路有向图，包含 ${layout.nodes.length} 个核心节点与 ${layout.edges.length} 条有向连线`}
            >
              <defs>
                {(
                  [
                    ["default", "#64748b"],
                    ["upstream", "#38bdf8"],
                    ["downstream", "#34d399"],
                    ["both", "#f59e0b"],
                    ["dimmed", "#2c384e"],
                  ] as const
                ).map(([kind, fillColor]) => (
                  <marker
                    key={kind}
                    id={`${markerPrefix}-${kind}`}
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="6.5"
                    markerHeight="6.5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={fillColor} />
                  </marker>
                ))}
              </defs>

              {/* 有向连线层 */}
              <g data-testid="arch-graph-edges">
                {layout.edges.map((edge) => {
                  const edgeState = chain.getEdgeState(edge.id);
                  const stateClass = edgeState !== "default" ? ` arch-map__edge-path--${edgeState}` : "";
                  const labelText = edge.relation ? truncateText(edge.relation, 18) : "";
                  const pillWidth = Math.max(48, labelText.length * 6.8 + 14);

                  return (
                    <g
                      key={edge.id}
                      data-testid={`arch-edge-${edge.id}`}
                      data-from-id={edge.from_id}
                      data-to-id={edge.to_id}
                      data-edge-state={edgeState}
                    >
                      <path
                        d={edge.pathD}
                        className={`arch-map__edge-path${edge.isBackEdge ? " arch-map__edge-path--back" : ""}${stateClass}`}
                        markerEnd={markerForState(edgeState)}
                      />
                      {labelText && (
                        <g>
                          <rect
                            x={edge.labelX - pillWidth / 2}
                            y={edge.labelY - 9}
                            width={pillWidth}
                            height={18}
                            rx={9}
                            className={`arch-map__edge-label-bg${edgeState !== "default" ? ` arch-map__edge-label-bg--${edgeState}` : ""}`}
                          />
                          <text
                            x={edge.labelX}
                            y={edge.labelY}
                            className={`arch-map__edge-label-text${edgeState !== "default" ? ` arch-map__edge-label-text--${edgeState}` : ""}`}
                          >
                            {labelText}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </g>

              {/* 核心节点层 */}
              <g data-testid="arch-graph-nodes">
                {layout.nodes.map((ln) => {
                  const { node } = ln;
                  const nodeState = chain.getNodeState(node.id);
                  const badgeText = masteryLabel(node.mastery);
                  const badgeW = 48;
                  const badgeX = ln.x + ln.width - badgeW - 10;
                  const badgeY = ln.y + 10;
                  const maxSummaryChars = ln.width >= 300 ? 34 : 20;
                  const maxPathChars = ln.width >= 300 ? 36 : 22;

                  return (
                    <g
                      key={node.id}
                      data-testid={`arch-graph-node-${node.id}`}
                      data-node-id={node.id}
                      data-mastery={node.mastery}
                      data-chain-state={nodeState}
                      className={`arch-map__svg-node${nodeState !== "default" ? ` arch-map__svg-node--${nodeState}` : ""}`}
                      role="button"
                      tabIndex={0}
                      aria-label={`节点 ${node.label}，${badgeText}，${node.file_path}:${node.start_line}`}
                      onClick={() => handleSelectAndJump(node)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleSelectAndJump(node);
                        }
                      }}
                    >
                      <rect
                        x={ln.x}
                        y={ln.y}
                        width={ln.width}
                        height={ln.height}
                        rx={8}
                        className="arch-map__svg-node-box"
                      />
                      {/* 左侧掌握度语义色条 */}
                      <rect
                        x={ln.x + 1}
                        y={ln.y + 8}
                        width={4}
                        height={ln.height - 16}
                        rx={2}
                        className={`arch-map__svg-stripe--${node.mastery}`}
                      />
                      {/* 节点标题 */}
                      <text x={ln.x + 14} y={ln.y + 23} className="arch-map__svg-node-title">
                        {truncateText(node.label, ln.width >= 300 ? 24 : 14)}
                      </text>
                      {/* 右上掌握度角标 */}
                      <rect
                        x={badgeX}
                        y={badgeY}
                        width={badgeW}
                        height={18}
                        rx={9}
                        className={`arch-map__svg-badge-bg--${node.mastery}`}
                      />
                      <text
                        x={badgeX + badgeW / 2}
                        y={badgeY + 9}
                        className={`arch-map__svg-badge-text arch-map__svg-badge-text--${node.mastery}`}
                      >
                        {badgeText}
                      </text>
                      {/* 源码路径与行号 */}
                      <text x={ln.x + 14} y={ln.y + 42} className="arch-map__svg-node-path">
                        {node.file_path
                          ? truncateText(`${node.file_path}:${node.start_line}`, maxPathChars)
                          : "路径流式加载中..."}
                      </text>
                      {/* 一句话职责 */}
                      {node.role_summary && (
                        <text x={ln.x + 14} y={ln.y + 59} className="arch-map__svg-node-summary">
                          {truncateText(node.role_summary, maxSummaryChars)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>

          {/* 选中节点上下游链路检视条 */}
          {selectedNode && (
            <div data-testid="arch-chain-inspector" className="arch-map__inspector">
              <div className="arch-map__inspector-top">
                <div className="arch-map__inspector-title">
                  <GitBranch size={13} color="var(--accent-primary)" />
                  <strong>{selectedNode.label}</strong>
                  {selectedNode.file_path && (
                    <span className="mono" style={{ color: "var(--text-muted)", fontSize: 11 }}>
                      {selectedNode.file_path}:{selectedNode.start_line}
                    </span>
                  )}
                  <span
                    className={`wb-badge ${masteryBadgeClass(selectedNode.mastery)}`}
                    data-mastery={selectedNode.mastery}
                  >
                    {masteryLabel(selectedNode.mastery)}
                  </span>
                </div>

                <div className="arch-map__inspector-actions">
                  <button
                    type="button"
                    data-testid="arch-inspector-open-source"
                    className="wb-btn wb-btn--primary"
                    style={{ padding: "3px 8px", fontSize: 11 }}
                    disabled={isStreaming || !selectedNode.canSelect}
                    onClick={() => handleSelectAndJump(selectedNode)}
                  >
                    <Code2 size={11} />
                    打开源码
                  </button>
                  {selectedNode.canJump && (
                    <button
                      type="button"
                      data-testid="arch-inspector-jump-ide"
                      className="wb-btn"
                      style={{ padding: "3px 8px", fontSize: 11 }}
                      disabled={isStreaming}
                      onClick={() => handleJumpIde(selectedNode)}
                    >
                      <ExternalLink size={11} />
                      IDE
                    </button>
                  )}
                </div>
              </div>

              <div className="arch-map__chain-rows">
                <div className="arch-map__chain-row">
                  <span className="arch-map__chain-label">上游链路：</span>
                  {chain.upstreamNodeIds.size === 0 ? (
                    <span style={{ color: "var(--text-muted)" }}>入口节点（无上游）</span>
                  ) : (
                    [...chain.upstreamNodeIds].map((uid) => {
                      const upNode = nodeById.get(uid);
                      if (!upNode) return null;
                      return (
                        <button
                          key={uid}
                          type="button"
                          data-testid={`arch-upstream-chip-${uid}`}
                          className="arch-map__neighbor-chip arch-map__neighbor-chip--upstream"
                          onClick={() => handleSelectAndJump(upNode)}
                        >
                          {upNode.label}
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="arch-map__chain-row">
                  <span className="arch-map__chain-label">下游链路：</span>
                  {chain.downstreamNodeIds.size === 0 ? (
                    <span style={{ color: "var(--text-muted)" }}>终端节点（无下游）</span>
                  ) : (
                    [...chain.downstreamNodeIds].map((did) => {
                      const downNode = nodeById.get(did);
                      if (!downNode) return null;
                      return (
                        <button
                          key={did}
                          type="button"
                          data-testid={`arch-downstream-chip-${did}`}
                          className="arch-map__neighbor-chip arch-map__neighbor-chip--downstream"
                          onClick={() => handleSelectAndJump(downNode)}
                        >
                          {downNode.label}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 核心节点卡片列表（兼容并强化 F17/F18 动作入口） */}
          <div data-testid="arch-node-list" className="arch-map__node-list">
            {visibleGraph.nodes.map((node) => {
              const nodeState = chain.getNodeState(node.id);
              const stateBadge = chainStateBadgeLabel(nodeState);

              return (
                <div
                  key={node.id}
                  data-testid={`arch-node-card-${node.id}`}
                  data-mastery={node.mastery}
                  data-chain-state={nodeState}
                  className="arch-map__node-card"
                >
                  <div className="arch-map__node-main">
                    <div className="arch-map__node-top">
                      <button
                        type="button"
                        data-testid={`arch-select-node-${node.id}`}
                        className={`wb-btn${nodeState === "selected" ? " wb-btn--primary" : ""}`}
                        disabled={isStreaming || !node.canSelect}
                        style={{ padding: "2px 8px", fontWeight: 600 }}
                        onClick={() => handleSelectAndJump(node)}
                      >
                        {node.label}
                      </button>

                      {node.file_path && (
                        <span className="mono arch-map__node-path">
                          {node.file_path}:{node.start_line}
                        </span>
                      )}

                      <span
                        data-testid={`arch-mastery-badge-${node.id}`}
                        data-mastery={node.mastery}
                        className={`wb-badge ${masteryBadgeClass(node.mastery)}`}
                      >
                        <span className={`arch-map__dot arch-map__dot--${node.mastery}`} />
                        {masteryLabel(node.mastery)}
                      </span>

                      {!node.is_core && (
                        <span className="wb-badge wb-badge--muted" style={{ fontSize: 10 }}>
                          胶水/辅助
                        </span>
                      )}

                      {stateBadge && (
                        <span
                          className={`arch-map__chain-pill arch-map__chain-pill--${nodeState}`}
                        >
                          {stateBadge}
                        </span>
                      )}
                    </div>

                    {node.role_summary && (
                      <div className="arch-map__node-summary">{node.role_summary}</div>
                    )}
                  </div>

                  <div className="arch-map__node-actions">
                    {node.canJump && (
                      <button
                        type="button"
                        data-testid={`arch-jump-ide-${node.id}`}
                        className="wb-btn"
                        disabled={isStreaming}
                        title="在 IDE 中跳转到该节点"
                        style={{ padding: "4px 8px", fontSize: 11 }}
                        onClick={() => handleJumpIde(node)}
                      >
                        <ExternalLink size={12} />
                        IDE
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* 有向边摘要条（含流式尚未完整到达节点的悬空边兜底） */}
      {visibleGraph.edges.length > 0 && (
        <div data-testid="arch-edge-list" className="arch-map__edge-summary">
          {visibleGraph.edges.map((edge) => {
            const edgeState = chain.getEdgeState(edge.id);
            const chipClass =
              edgeState !== "default" ? ` arch-map__edge-chip--${edgeState}` : "";
            return (
              <span
                key={edge.id}
                data-edge-state={edgeState}
                className={`wb-badge mono arch-map__edge-chip${chipClass}`}
              >
                {edge.from_id}
                <ArrowRight size={10} />
                {edge.to_id}
                {edge.relation ? ` (${edge.relation})` : ""}
              </span>
            );
          })}
        </div>
      )}
    </section>
  );
}
