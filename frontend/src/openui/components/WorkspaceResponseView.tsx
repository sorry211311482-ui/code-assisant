import { Sparkles } from "lucide-react";
import type { WorkspaceResponseViewProps } from "./types";

export function WorkspaceResponseView({
  title,
  summary,
  isStreaming = false,
  children,
}: WorkspaceResponseViewProps) {
  const safeTitle = typeof title === "string" && title.trim() ? title : "AI 导读响应";
  const safeSummary = typeof summary === "string" ? summary : "";

  return (
    <div
      data-openui-component="WorkspaceResponse"
      style={{ display: "grid", gap: 10, minWidth: 0 }}
    >
      <div
        style={{
          padding: "10px 12px",
          borderRadius: "var(--radius-sm)",
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 14,
              fontWeight: 700,
              color: "var(--text-primary)",
            }}
          >
            <Sparkles size={14} color="var(--accent-primary)" />
            <span>{safeTitle}</span>
          </div>
          {isStreaming && (
            <span className="wb-badge wb-badge--reference mono">streaming...</span>
          )}
        </div>
        {safeSummary && (
          <p
            style={{
              margin: "6px 0 0",
              fontSize: 12,
              color: "var(--text-secondary)",
              lineHeight: 1.55,
            }}
          >
            {safeSummary}
          </p>
        )}
      </div>

      <div style={{ display: "grid", gap: 10, minWidth: 0 }}>{children}</div>
    </div>
  );
}
