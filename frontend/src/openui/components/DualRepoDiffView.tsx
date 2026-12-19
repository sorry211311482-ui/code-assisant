import { GitCompare, Lock, PencilLine, Wrench } from "lucide-react";
import type { DualDiffGap } from "../../contracts/types";
import type { DualRepoDiffViewProps } from "./types";

function severityBadgeClass(severity: string | undefined): string {
  if (severity === "high") return "wb-badge--danger";
  if (severity === "medium") return "wb-badge--warning";
  return "wb-badge--muted";
}

export function DualRepoDiffView({ data, isStreaming, onAction }: DualRepoDiffViewProps) {
  if (!data || typeof data !== "object") {
    return (
      <div data-openui-component="DualRepoDiff" className="wb-panel" style={{ padding: 12 }}>
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
          正在流式生成双仓差异分析...
        </span>
      </div>
    );
  }

  const refRepoId = typeof data.reference_repo_id === "string" ? data.reference_repo_id : "";
  const wsRepoId = typeof data.workspace_repo_id === "string" ? data.workspace_repo_id : "";
  const pair = data.module_pair && typeof data.module_pair === "object" ? data.module_pair : null;
  const refPath = typeof pair?.ref_path === "string" ? pair.ref_path : "";
  const wsPath = typeof pair?.workspace_path === "string" ? pair.workspace_path : null;
  const similarities = Array.isArray(data.similarities)
    ? data.similarities.filter((s): s is string => typeof s === "string")
    : [];
  const gaps: Array<Partial<DualDiffGap>> = Array.isArray(data.gaps)
    ? (data.gaps as unknown[]).filter(
        (g): g is Partial<DualDiffGap> => Boolean(g && typeof g === "object")
      )
    : [];

  return (
    <section
      data-openui-component="DualRepoDiff"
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
          <GitCompare size={14} color="var(--accent-primary)" />
          双仓差异分析
        </strong>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <span className="wb-badge wb-badge--reference mono">
            <Lock size={11} />
            参考仓 {refRepoId || "reference"}
          </span>
          <span className="wb-badge wb-badge--workspace mono">
            <PencilLine size={11} />
            我的项目 {wsRepoId || "workspace"}
          </span>
        </div>
      </div>

      {refPath && (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            padding: "6px 10px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            flexWrap: "wrap",
          }}
        >
          <span className="mono" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
            {refPath} ⇄ {wsPath ?? "（尚未映射我的项目模块）"}
          </span>
          <button
            type="button"
            data-testid="diff-open-pair-btn"
            className="wb-btn"
            style={{ padding: "3px 8px", fontSize: 11 }}
            disabled={isStreaming}
            onClick={() => {
              onAction?.({
                type: "open_diff_pair",
                params: {
                  ref_path: refPath,
                  workspace_path: wsPath,
                },
                humanFriendlyMessage: `并排打开对比 ${refPath}`,
                timestamp: new Date().toISOString(),
              });
            }}
          >
            打开双栏对照
          </button>
        </div>
      )}

      {similarities.length > 0 && (
        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          <strong style={{ color: "var(--text-primary)" }}>共同点：</strong>
          {similarities.join("；")}
        </div>
      )}

      <div style={{ display: "grid", gap: 6 }}>
        {gaps.map((gap, idx) => {
          const title = typeof gap.title === "string" && gap.title ? gap.title : `差异 #${idx + 1}`;
          const severity =
            gap.severity === "high" || gap.severity === "medium" || gap.severity === "low"
              ? gap.severity
              : "medium";
          const suggestion = typeof gap.suggestion === "string" ? gap.suggestion : "";
          const targetPath = wsPath || refPath;
          const canPropose = Boolean(wsRepoId && targetPath && suggestion);

          return (
            <div
              key={`${title}-${idx}`}
              style={{
                padding: "8px 10px",
                borderRadius: "var(--radius-sm)",
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                display: "grid",
                gap: 4,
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
                  <span className={`wb-badge ${severityBadgeClass(severity)} mono`}>
                    {severity.toUpperCase()}
                  </span>
                  <strong style={{ fontSize: 12 }}>{title}</strong>
                </div>
                {canPropose && (
                  <button
                    type="button"
                    data-testid={`diff-propose-patch-${idx}`}
                    className="wb-btn wb-btn--primary"
                    style={{ padding: "3px 8px", fontSize: 11 }}
                    disabled={isStreaming}
                    onClick={() => {
                      onAction?.({
                        type: "request_patch_proposal",
                        params: {
                          workspace_repo_id: wsRepoId,
                          target_path: targetPath,
                          suggestion,
                        },
                        humanFriendlyMessage: `为我的项目 ${targetPath} 生成改进补丁提案`,
                        timestamp: new Date().toISOString(),
                      });
                    }}
                  >
                    <Wrench size={11} />
                    生成补丁提案
                  </button>
                )}
              </div>
              {typeof gap.ref_evidence === "string" && gap.ref_evidence && (
                <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                  参考仓证据：{gap.ref_evidence}
                </div>
              )}
              {typeof gap.workspace_status === "string" && gap.workspace_status && (
                <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                  我的项目现状：{gap.workspace_status}
                </div>
              )}
              {suggestion && (
                <div style={{ fontSize: 11, color: "var(--text-primary)" }}>
                  改进建议：{suggestion}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
