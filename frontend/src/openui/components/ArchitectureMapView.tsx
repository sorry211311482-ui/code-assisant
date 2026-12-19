import { ArrowRight, ExternalLink, Network } from "lucide-react";
import type { ArchitectureEdge, ArchitectureNode } from "../../contracts/types";
import type { ArchitectureMapViewProps } from "./types";

function masteryBadgeClass(mastery: string | undefined): string {
  if (mastery === "mastered") return "wb-badge--success";
  if (mastery === "confused") return "wb-badge--warning";
  return "wb-badge--muted";
}

function masteryLabel(mastery: string | undefined): string {
  if (mastery === "mastered") return "已掌握";
  if (mastery === "confused") return "有困惑";
  return "待读";
}

export function ArchitectureMapView({ data, isStreaming, onAction }: ArchitectureMapViewProps) {
  if (!data || typeof data !== "object") {
    return (
      <div data-openui-component="ArchitectureMap" className="wb-panel" style={{ padding: 12 }}>
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
          正在流式加载骨架主链路地图...
        </span>
      </div>
    );
  }

  const repoId = typeof data.repo_id === "string" ? data.repo_id : "";
  const nodes: Array<Partial<ArchitectureNode>> = Array.isArray(data.nodes)
    ? (data.nodes as unknown[]).filter(
        (n): n is Partial<ArchitectureNode> => Boolean(n && typeof n === "object")
      )
    : [];
  const edges: Array<Partial<ArchitectureEdge>> = Array.isArray(data.edges)
    ? (data.edges as unknown[]).filter(
        (e): e is Partial<ArchitectureEdge> => Boolean(e && typeof e === "object")
      )
    : [];
  const hiddenGlue = typeof data.hidden_glue_count === "number" ? data.hidden_glue_count : 0;

  return (
    <section
      data-openui-component="ArchitectureMap"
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
          <Network size={14} color="var(--accent-primary)" />
          骨架主链路地图
          {repoId && (
            <span className="mono" style={{ color: "var(--text-muted)", fontSize: 11 }}>
              ({repoId})
            </span>
          )}
        </strong>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <span className="wb-badge wb-badge--muted">核心节点: {nodes.length}</span>
          <span className="wb-badge wb-badge--muted">已隐藏胶水文件: {hiddenGlue}</span>
        </div>
      </div>

      {nodes.length === 0 ? (
        <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
          {isStreaming ? "正在接收主链路节点..." : "暂无核心节点"}
        </div>
      ) : (
        <div style={{ display: "grid", gap: 6 }}>
          {nodes.map((node, idx) => {
            const nodeId = typeof node.id === "string" && node.id ? node.id : `node_${idx}`;
            const label = typeof node.label === "string" && node.label ? node.label : nodeId;
            const filePath = typeof node.file_path === "string" ? node.file_path : "";
            const startLine =
              typeof node.start_line === "number" && node.start_line >= 1 ? node.start_line : 1;
            const roleSummary = typeof node.role_summary === "string" ? node.role_summary : "";
            const mastery =
              node.mastery === "mastered" ||
              node.mastery === "confused" ||
              node.mastery === "unread"
                ? node.mastery
                : "unread";
            const canSelect = Boolean(nodeId && filePath);
            const canJump = Boolean(repoId && filePath);

            return (
              <div
                key={`${nodeId}-${idx}`}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  padding: "8px 10px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      data-testid={`arch-select-node-${nodeId}`}
                      className="wb-btn"
                      disabled={isStreaming || !canSelect}
                      style={{ padding: "2px 8px", fontWeight: 600 }}
                      onClick={() => {
                        if (!canSelect) return;
                        onAction?.({
                          type: "select_node",
                          params: {
                            node_id: nodeId,
                            file_path: filePath,
                            start_line: startLine,
                          },
                          humanFriendlyMessage: `定位节点 ${label} (${filePath}:${startLine})`,
                          timestamp: new Date().toISOString(),
                        });
                      }}
                    >
                      {label}
                    </button>
                    {filePath && (
                      <span className="mono" style={{ color: "var(--text-muted)", fontSize: 11 }}>
                        {filePath}:{startLine}
                      </span>
                    )}
                    <span className={`wb-badge ${masteryBadgeClass(mastery)}`}>
                      {masteryLabel(mastery)}
                    </span>
                  </div>
                  {roleSummary && (
                    <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 4 }}>
                      {roleSummary}
                    </div>
                  )}
                </div>

                {canJump && (
                  <button
                    type="button"
                    data-testid={`arch-jump-ide-${nodeId}`}
                    className="wb-btn"
                    disabled={isStreaming}
                    title="在 IDE 中跳转到该节点"
                    style={{ padding: "4px 8px", fontSize: 11 }}
                    onClick={() => {
                      onAction?.({
                        type: "jump_ide",
                        params: {
                          repo_id: repoId,
                          file_path: filePath,
                          line: startLine,
                        },
                        humanFriendlyMessage: `在 IDE 中打开 ${filePath}:${startLine}`,
                        timestamp: new Date().toISOString(),
                      });
                    }}
                  >
                    <ExternalLink size={12} />
                    IDE
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {edges.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 6,
            paddingTop: 6,
            borderTop: "1px solid var(--border-subtle)",
          }}
        >
          {edges.map((edge, idx) => (
            <span key={`${edge.from_id ?? idx}-${edge.to_id ?? idx}-${idx}`} className="wb-badge mono">
              {edge.from_id ?? "?"}
              <ArrowRight size={10} />
              {edge.to_id ?? "?"}
              {edge.relation ? ` (${edge.relation})` : ""}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
