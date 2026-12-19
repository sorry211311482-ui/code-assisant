import { useState } from "react";
import { BookmarkCheck, HelpCircle, PlusCircle } from "lucide-react";
import type { ConfusionNote, MasteryStatus } from "../../contracts/types";
import type { LearningMemoryCardViewProps } from "./types";

const MASTERY_OPTIONS: Array<{ value: MasteryStatus; label: string }> = [
  { value: "unread", label: "待读" },
  { value: "confused", label: "有困惑" },
  { value: "mastered", label: "已掌握" },
];

export function LearningMemoryCardView({
  data,
  isStreaming,
  onAction,
}: LearningMemoryCardViewProps) {
  const [questionDraft, setQuestionDraft] = useState("");

  if (!data || typeof data !== "object") {
    return (
      <div
        data-openui-component="LearningMemoryCard"
        className="wb-panel"
        style={{ padding: 12 }}
      >
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
          正在流式加载外置学习记忆卡片...
        </span>
      </div>
    );
  }

  const repoId = typeof data.repo_id === "string" ? data.repo_id : "";
  const nodeId = typeof data.node_id === "string" ? data.node_id : "";
  const moduleTitle =
    typeof data.module_title === "string" && data.module_title
      ? data.module_title
      : nodeId || "学习记忆";
  const oneLiner = typeof data.one_liner === "string" ? data.one_liner : "";
  const upstream = Array.isArray(data.upstream)
    ? data.upstream.filter((item): item is string => typeof item === "string")
    : [];
  const downstream = Array.isArray(data.downstream)
    ? data.downstream.filter((item): item is string => typeof item === "string")
    : [];
  const mastery: MasteryStatus =
    data.mastery === "mastered" || data.mastery === "confused" || data.mastery === "unread"
      ? data.mastery
      : "unread";
  const confusions: Array<Partial<ConfusionNote>> = Array.isArray(data.confusions)
    ? (data.confusions as unknown[]).filter(
        (c): c is Partial<ConfusionNote> => Boolean(c && typeof c === "object")
      )
    : [];
  const canMutate = Boolean(repoId && nodeId && !isStreaming);

  return (
    <section
      data-openui-component="LearningMemoryCard"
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
          <BookmarkCheck size={14} color="var(--accent-primary)" />
          {moduleTitle}
          {nodeId && (
            <span className="mono" style={{ color: "var(--text-muted)", fontSize: 11 }}>
              #{nodeId}
            </span>
          )}
        </strong>

        <div style={{ display: "flex", gap: 4 }}>
          {MASTERY_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              data-testid={`memory-mastery-${opt.value}`}
              className={`wb-btn ${mastery === opt.value ? "wb-btn--primary" : ""}`}
              style={{ padding: "2px 8px", fontSize: 11 }}
              disabled={!canMutate}
              onClick={() => {
                if (!repoId || !nodeId) return;
                onAction?.({
                  type: "update_mastery",
                  params: {
                    repo_id: repoId,
                    node_id: nodeId,
                    mastery: opt.value,
                  },
                  humanFriendlyMessage: `更新 ${moduleTitle} 掌握度为 ${opt.label}`,
                  timestamp: new Date().toISOString(),
                });
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {oneLiner && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            fontSize: 12,
            color: "var(--text-primary)",
          }}
        >
          {oneLiner}
        </div>
      )}

      {(upstream.length > 0 || downstream.length > 0) && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 11 }}>
          <span className="wb-badge wb-badge--muted mono">
            上游: {upstream.length > 0 ? upstream.join(", ") : "无"}
          </span>
          <span className="wb-badge wb-badge--muted mono">
            下游: {downstream.length > 0 ? downstream.join(", ") : "无"}
          </span>
        </div>
      )}

      {confusions.length > 0 && (
        <div style={{ display: "grid", gap: 6 }}>
          {confusions.map((item, idx) => (
            <div
              key={item.id ?? idx}
              style={{
                padding: "6px 8px",
                borderRadius: "var(--radius-sm)",
                background: "var(--bg-code)",
                border: "1px solid var(--border-subtle)",
                fontSize: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <HelpCircle
                  size={12}
                  color={item.resolved ? "var(--status-success)" : "var(--status-warning)"}
                />
                <span>{typeof item.question === "string" ? item.question : "..."}</span>
                <span
                  className={`wb-badge ${item.resolved ? "wb-badge--success" : "wb-badge--warning"}`}
                >
                  {item.resolved ? "已解决" : "待解答"}
                </span>
              </div>
              {typeof item.answer === "string" && item.answer && (
                <div style={{ marginTop: 4, color: "var(--text-secondary)", fontSize: 11 }}>
                  解答：{item.answer}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 6 }}>
        <input
          type="text"
          data-testid="memory-confusion-input"
          value={questionDraft}
          disabled={!canMutate}
          placeholder="记录一条新的节点困惑..."
          onChange={(e) => setQuestionDraft(e.target.value)}
          style={{
            flex: 1,
            padding: "5px 8px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-input)",
            border: "1px solid var(--border-default)",
            fontSize: 12,
          }}
        />
        <button
          type="button"
          data-testid="memory-add-confusion-btn"
          className="wb-btn"
          disabled={!canMutate || !questionDraft.trim()}
          onClick={() => {
            const trimmed = questionDraft.trim();
            if (!repoId || !nodeId || !trimmed) return;
            onAction?.({
              type: "add_confusion",
              params: {
                repo_id: repoId,
                node_id: nodeId,
                question: trimmed,
              },
              humanFriendlyMessage: `给 ${moduleTitle} 新增困惑：${trimmed}`,
              timestamp: new Date().toISOString(),
            });
            setQuestionDraft("");
          }}
        >
          <PlusCircle size={12} />
          记困惑
        </button>
      </div>
    </section>
  );
}
