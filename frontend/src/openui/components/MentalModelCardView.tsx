import { BookOpen, Code2, Play } from "lucide-react";
import type { LineMapping } from "../../contracts/types";
import type { MentalModelCardViewProps } from "./types";

export function MentalModelCardView({ data, isStreaming, onAction }: MentalModelCardViewProps) {
  if (!data || typeof data !== "object") {
    return (
      <div data-openui-component="MentalModelCard" className="wb-panel" style={{ padding: 12 }}>
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
          正在流式生成极简心智模型...
        </span>
      </div>
    );
  }

  const title = typeof data.title === "string" && data.title ? data.title : "极简心智模型";
  const motivation = typeof data.design_motivation === "string" ? data.design_motivation : "";
  const sourceRef = data.source_ref && typeof data.source_ref === "object" ? data.source_ref : null;
  const repoId = typeof sourceRef?.repo_id === "string" ? sourceRef.repo_id : "";
  const filePath = typeof sourceRef?.file_path === "string" ? sourceRef.file_path : "";
  const startLine =
    typeof sourceRef?.start_line === "number" && sourceRef.start_line >= 1
      ? sourceRef.start_line
      : 1;
  const endLine =
    typeof sourceRef?.end_line === "number" && sourceRef.end_line >= startLine
      ? sourceRef.end_line
      : startLine;

  const pseudocode = typeof data.minimal_pseudocode === "string" ? data.minimal_pseudocode : "";
  const normalizedLines = pseudocode
    ? pseudocode.replace(/\r?\n$/, "").split(/\r?\n/)
    : [];
  const lineMappings: Array<Partial<LineMapping>> = Array.isArray(data.line_mappings)
    ? (data.line_mappings as unknown[]).filter(
        (m): m is Partial<LineMapping> => Boolean(m && typeof m === "object")
      )
    : [];
  const canNavigate = Boolean(repoId && filePath);

  return (
    <section
      data-openui-component="MentalModelCard"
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
          <BookOpen size={14} color="var(--accent-primary)" />
          {title}
        </strong>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {filePath && (
            <span className="wb-badge wb-badge--reference mono">
              {filePath} L{startLine}-L{endLine} · {normalizedLines.length} lines
            </span>
          )}
          <button
            type="button"
            data-testid="mental-open-source-btn"
            className="wb-btn"
            style={{ padding: "3px 8px", fontSize: 11 }}
            disabled={isStreaming || !canNavigate}
            onClick={() => {
              if (!canNavigate) return;
              onAction?.({
                type: "open_source",
                params: {
                  repo_id: repoId,
                  file_path: filePath,
                  start_line: startLine,
                  end_line: endLine,
                },
                humanFriendlyMessage: `打开源码 ${filePath} L${startLine}`,
                timestamp: new Date().toISOString(),
              });
            }}
          >
            <Code2 size={12} />
            查看源码
          </button>
          <button
            type="button"
            data-testid="mental-run-trace-btn"
            className="wb-btn wb-btn--primary"
            style={{ padding: "3px 8px", fontSize: 11 }}
            disabled={isStreaming || !canNavigate}
            onClick={() => {
              if (!canNavigate) return;
              onAction?.({
                type: "run_step_trace",
                params: {
                  repo_id: repoId,
                  file_path: filePath,
                  start_line: startLine,
                },
                humanFriendlyMessage: `步进运行 ${filePath} L${startLine}`,
                timestamp: new Date().toISOString(),
              });
            }}
          >
            <Play size={12} />
            步进运行
          </button>
        </div>
      </div>

      {motivation && (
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
          {motivation}
        </div>
      )}

      {pseudocode && (
        <pre className="wb-code-block" style={{ maxHeight: 220 }}>
          {pseudocode}
        </pre>
      )}

      {lineMappings.length > 0 && (
        <div style={{ display: "grid", gap: 4 }}>
          {lineMappings.map((mapping, idx) => {
            const pseudoLine = typeof mapping.pseudo_line === "number" ? mapping.pseudo_line : idx + 1;
            const sourceLine =
              typeof mapping.source_line === "number" && mapping.source_line >= 1
                ? mapping.source_line
                : startLine;
            const note = typeof mapping.note === "string" ? mapping.note : "";
            return (
              <div
                key={`${pseudoLine}-${sourceLine}-${idx}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 12,
                  color: "var(--text-secondary)",
                }}
              >
                <span className="wb-badge mono">
                  P{pseudoLine} → L{sourceLine}
                </span>
                <span>{note}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
