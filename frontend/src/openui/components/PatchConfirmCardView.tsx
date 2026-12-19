import { Check, ShieldAlert, X } from "lucide-react";
import type { PatchConfirmCardViewProps } from "./types";

export function PatchConfirmCardView({ data, isStreaming, onAction }: PatchConfirmCardViewProps) {
  if (!data || typeof data !== "object") {
    return (
      <div data-openui-component="PatchConfirmCard" className="wb-panel" style={{ padding: 12 }}>
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
          正在流式加载高风险写入补丁提案...
        </span>
      </div>
    );
  }

  const proposalId = typeof data.proposal_id === "string" ? data.proposal_id : "";
  const repoId = typeof data.repo_id === "string" ? data.repo_id : "";
  const targetPath = typeof data.target_path === "string" ? data.target_path : "";
  const confirmToken = typeof data.confirm_token === "string" ? data.confirm_token : "";
  const expiresAt = typeof data.expires_at === "string" ? data.expires_at : "";
  const unifiedDiff = typeof data.unified_diff === "string" ? data.unified_diff : "";
  const riskSummary = typeof data.risk_summary === "string" ? data.risk_summary : "";
  const baseSha = typeof data.base_sha256 === "string" ? data.base_sha256 : "";

  const canConfirm = Boolean(proposalId && confirmToken && !isStreaming);
  const canReject = Boolean(proposalId && !isStreaming);
  const diffLines = unifiedDiff ? unifiedDiff.split("\n") : [];

  return (
    <section
      data-openui-component="PatchConfirmCard"
      className="wb-panel"
      style={{
        padding: 12,
        display: "grid",
        gap: 10,
        borderColor: "var(--status-warning-border)",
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
        <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <ShieldAlert size={14} color="var(--status-warning)" />
          高风险写入确认门禁
        </strong>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {repoId && <span className="wb-badge wb-badge--workspace mono">{repoId}</span>}
          {baseSha && (
            <span className="wb-badge wb-badge--muted mono">sha256:{baseSha.slice(0, 8)}</span>
          )}
          {expiresAt && (
            <span className="wb-badge wb-badge--warning mono">到期: {expiresAt}</span>
          )}
        </div>
      </div>

      {riskSummary && (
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
          {riskSummary}
        </div>
      )}

      {diffLines.length > 0 && (
        <pre className="wb-code-block" style={{ maxHeight: 200, padding: 8 }}>
          {diffLines.map((line, idx) => {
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
      )}

      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
        <button
          type="button"
          data-testid="patch-reject-btn"
          className="wb-btn"
          disabled={!canReject}
          onClick={() => {
            if (!proposalId) return;
            onAction?.({
              type: "reject_patch",
              params: { proposal_id: proposalId },
              humanFriendlyMessage: `取消补丁提案 ${proposalId}`,
              timestamp: new Date().toISOString(),
            });
          }}
        >
          <X size={13} />
          取消提案
        </button>
        <button
          type="button"
          data-testid="patch-confirm-btn"
          className="wb-btn wb-btn--warning"
          disabled={!canConfirm}
          onClick={() => {
            if (!proposalId || !confirmToken) return;
            onAction?.({
              type: "confirm_patch",
              params: {
                proposal_id: proposalId,
                confirm_token: confirmToken,
              },
              humanFriendlyMessage: `确认写入 ${targetPath || proposalId}`,
              timestamp: new Date().toISOString(),
            });
          }}
        >
          <Check size={13} />
          确认写入 {targetPath || "目标文件"}
        </button>
      </div>
    </section>
  );
}
