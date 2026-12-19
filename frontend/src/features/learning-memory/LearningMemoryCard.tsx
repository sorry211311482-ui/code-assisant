import { useState, useSyncExternalStore } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  BookmarkCheck,
  Check,
  CheckCircle2,
  Edit3,
  HelpCircle,
  PlusCircle,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import type { ConfusionNote, LearningMemoryItem, MasteryStatus } from "../../contracts/types";
import type { OpenUIAction } from "../../openui/actions";
import {
  appendConfusion,
  buildAddConfusionAction,
  buildUpdateMasteryAction,
  formatRelationList,
  MASTERY_OPTIONS,
  normalizeLearningMemory,
  parseRelationList,
} from "./memoryModel";
import {
  defaultLearningMemoryPersistence,
  learningMemoryStore,
  persistAddConfusion,
  persistMasteryChange,
  persistOneLinerUpdate,
  persistRelationsUpdate,
  persistUpdateConfusion,
  type LearningMemoryPersistence,
  type LearningMemoryStore,
} from "./memoryStore";
import "./learningMemory.css";

export interface LearningMemoryCardProps {
  data?: Partial<LearningMemoryItem> | null;
  isStreaming?: boolean;
  onAction?: (action: OpenUIAction) => void;
  store?: LearningMemoryStore;
  persistence?: LearningMemoryPersistence;
  compact?: boolean;
  onSelectRelatedNode?: (nodeLabel: string) => void;
  onItemUpdated?: (item: LearningMemoryItem) => void;
}

type SyncNotice =
  | { kind: "idle"; text: "" }
  | { kind: "saving"; text: string }
  | { kind: "saved"; text: string }
  | { kind: "error"; text: string };

export function LearningMemoryCard({
  data,
  isStreaming = false,
  onAction,
  store = learningMemoryStore,
  persistence,
  compact = false,
  onSelectRelatedNode,
  onItemUpdated,
}: LearningMemoryCardProps) {
  // 订阅共享学习记忆 Store，实现 OpenUI 卡片与左栏记忆面板实时联动
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);

  const [editingOneLiner, setEditingOneLiner] = useState(false);
  const [oneLinerDraft, setOneLinerDraft] = useState("");

  const [editingRelations, setEditingRelations] = useState(false);
  const [upstreamDraft, setUpstreamDraft] = useState("");
  const [downstreamDraft, setDownstreamDraft] = useState("");

  const [editingConfusionId, setEditingConfusionId] = useState<string | null>(null);
  const [editQuestionDraft, setEditQuestionDraft] = useState("");
  const [editAnswerDraft, setEditAnswerDraft] = useState("");
  const [editResolvedDraft, setEditResolvedDraft] = useState(false);

  const [questionDraft, setQuestionDraft] = useState("");
  const [lineRangeDraft, setLineRangeDraft] = useState("");
  const [syncNotice, setSyncNotice] = useState<SyncNotice>({ kind: "idle", text: "" });

  if (!data || typeof data !== "object") {
    return (
      <div
        data-openui-component="LearningMemoryCard"
        className={`lm-card${compact ? " lm-card--compact" : ""}`}
      >
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
          正在流式加载外置学习记忆卡片...
        </span>
      </div>
    );
  }

  const normalized = normalizeLearningMemory(data);
  const item = store.mergeItem(normalized);
  const effectivePersistence = persistence ?? defaultLearningMemoryPersistence;
  const canMutate = Boolean(item.repo_id && item.node_id && !isStreaming);

  const unresolvedCount = item.confusions.filter((c) => !c.resolved).length;

  const markSaved = (text: string) => setSyncNotice({ kind: "saved", text });
  const markError = (err: unknown) =>
    setSyncNotice({
      kind: "error",
      text: err instanceof Error ? err.message : "保存失败，请重试",
    });

  const handleMasteryClick = async (nextMastery: MasteryStatus) => {
    if (!canMutate) return;
    setSyncNotice({ kind: "saving", text: "保存掌握度..." });
    try {
      const updated = await persistMasteryChange(
        store,
        item,
        nextMastery,
        effectivePersistence
      );
      onAction?.(
        buildUpdateMasteryAction(item.repo_id, item.node_id, item.module_title, nextMastery)
      );
      onItemUpdated?.(updated);
      markSaved("掌握度已同步");
    } catch (err) {
      markError(err);
    }
  };

  const startEditOneLiner = () => {
    setOneLinerDraft(item.one_liner);
    setEditingOneLiner(true);
  };

  const handleSaveOneLiner = async () => {
    if (!canMutate) return;
    setSyncNotice({ kind: "saving", text: "保存定位..." });
    try {
      const updated = await persistOneLinerUpdate(
        store,
        item,
        oneLinerDraft,
        effectivePersistence
      );
      setEditingOneLiner(false);
      onItemUpdated?.(updated);
      markSaved("一句话定位已保存");
    } catch (err) {
      markError(err);
    }
  };

  const startEditRelations = () => {
    setUpstreamDraft(formatRelationList(item.upstream));
    setDownstreamDraft(formatRelationList(item.downstream));
    setEditingRelations(true);
  };

  const handleSaveRelations = async () => {
    if (!canMutate) return;
    setSyncNotice({ kind: "saving", text: "保存上下游..." });
    try {
      const updated = await persistRelationsUpdate(
        store,
        item,
        parseRelationList(upstreamDraft),
        parseRelationList(downstreamDraft),
        effectivePersistence
      );
      setEditingRelations(false);
      onItemUpdated?.(updated);
      markSaved("上下游关系已保存");
    } catch (err) {
      markError(err);
    }
  };

  const handleAddConfusion = async () => {
    const trimmed = questionDraft.trim();
    if (!canMutate || !trimmed) return;
    setSyncNotice({ kind: "saving", text: "记录困惑..." });
    try {
      let updated: LearningMemoryItem;
      if (persistence || !onAction) {
        updated = await persistAddConfusion(
          store,
          item,
          {
            question: trimmed,
            line_range: lineRangeDraft.trim() || undefined,
          },
          effectivePersistence
        );
      } else {
        // 当挂载在 App 的 OpenUI 动作总线中时，先本地同步再交由 onAction 触发一次 addConfusion，避免重复写入
        updated = appendConfusion(item, {
          question: trimmed,
          line_range: lineRangeDraft.trim() || undefined,
        });
        store.setItem(updated);
      }

      onAction?.(
        buildAddConfusionAction(item.repo_id, item.node_id, item.module_title, trimmed)
      );
      setQuestionDraft("");
      setLineRangeDraft("");
      onItemUpdated?.(updated);
      markSaved("已新增困惑记录");
    } catch (err) {
      markError(err);
    }
  };

  const handleToggleResolve = async (note: ConfusionNote) => {
    if (!canMutate) return;
    setSyncNotice({ kind: "saving", text: "更新困惑状态..." });
    try {
      const updated = await persistUpdateConfusion(
        store,
        item,
        note.id,
        { resolved: !note.resolved },
        effectivePersistence
      );
      onItemUpdated?.(updated);
      markSaved(note.resolved ? "已重开困惑" : "已标记解决");
    } catch (err) {
      markError(err);
    }
  };

  const startEditConfusion = (note: ConfusionNote) => {
    setEditingConfusionId(note.id);
    setEditQuestionDraft(note.question);
    setEditAnswerDraft(note.answer ?? "");
    setEditResolvedDraft(Boolean(note.resolved));
  };

  const handleSaveConfusionEdit = async (noteId: string) => {
    if (!canMutate) return;
    setSyncNotice({ kind: "saving", text: "保存困惑修改..." });
    try {
      const updated = await persistUpdateConfusion(
        store,
        item,
        noteId,
        {
          question: editQuestionDraft,
          answer: editAnswerDraft,
          resolved: editResolvedDraft,
        },
        effectivePersistence
      );
      setEditingConfusionId(null);
      onItemUpdated?.(updated);
      markSaved("困惑记录已更新");
    } catch (err) {
      markError(err);
    }
  };

  return (
    <section
      data-openui-component="LearningMemoryCard"
      data-node-id={item.node_id}
      data-mastery={item.mastery}
      className={`lm-card${compact ? " lm-card--compact" : ""}`}
    >
      {/* 头部：模块名、节点标识、同步状态与掌握度切换 */}
      <div className="lm-card__header">
        <div className="lm-card__title-wrap">
          <BookmarkCheck size={14} color="var(--accent-primary)" />
          <strong className="lm-card__title">{item.module_title}</strong>
          {item.node_id && (
            <span className="lm-card__node-id mono">#{item.node_id}</span>
          )}
          {syncNotice.kind !== "idle" && (
            <span
              data-testid="memory-sync-status"
              className={`lm-card__status${
                syncNotice.kind === "saved"
                  ? " lm-card__status--saved"
                  : syncNotice.kind === "error"
                    ? " lm-card__status--error"
                    : ""
              }`}
            >
              {syncNotice.text}
            </span>
          )}
        </div>

        <div className="lm-mastery-group" role="group" aria-label="切换掌握度">
          {MASTERY_OPTIONS.map((opt) => {
            const active = item.mastery === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                data-testid={`memory-mastery-${opt.value}`}
                data-mastery={opt.value}
                aria-pressed={active}
                className={`lm-mastery-btn${active ? ` lm-mastery-btn--active-${opt.value}` : ""}`}
                disabled={!canMutate}
                onClick={() => void handleMasteryClick(opt.value)}
              >
                <span className={`lm-mastery-dot lm-mastery-dot--${opt.value}`} />
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 一句话定位（可内联编辑保存） */}
      <div className="lm-section">
        <div className="lm-section__head">
          <span>一句话定位</span>
          {!editingOneLiner && (
            <button
              type="button"
              data-testid="memory-edit-oneliner-btn"
              className="lm-inline-btn"
              disabled={!canMutate}
              onClick={startEditOneLiner}
            >
              <Edit3 size={10} />
              编辑定位
            </button>
          )}
        </div>

        {editingOneLiner ? (
          <div style={{ display: "grid", gap: 6 }}>
            <textarea
              data-testid="memory-oneliner-input"
              className="lm-textarea"
              value={oneLinerDraft}
              placeholder="用一句话总结该模块的核心职责与边界..."
              onChange={(e) => setOneLinerDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSaveOneLiner();
                } else if (e.key === "Escape") {
                  setEditingOneLiner(false);
                }
              }}
            />
            <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
              <button
                type="button"
                data-testid="memory-cancel-oneliner-btn"
                className="lm-inline-btn"
                onClick={() => setEditingOneLiner(false)}
              >
                <X size={11} />
                取消
              </button>
              <button
                type="button"
                data-testid="memory-save-oneliner-btn"
                className="wb-btn wb-btn--primary"
                style={{ padding: "3px 9px", fontSize: 11 }}
                disabled={!canMutate}
                onClick={() => void handleSaveOneLiner()}
              >
                <Save size={11} />
                保存定位
              </button>
            </div>
          </div>
        ) : (
          <div data-testid="memory-oneliner-text" className="lm-oneliner-box">
            {item.one_liner ? (
              item.one_liner
            ) : (
              <span className="lm-oneliner-empty">
                尚未填写一句话定位，点击「编辑定位」记录你对该模块的理解。
              </span>
            )}
          </div>
        )}
      </div>

      {/* 上下游关系展示与编辑 */}
      <div className="lm-section">
        <div className="lm-section__head">
          <span>上下游关系</span>
          {!editingRelations && (
            <button
              type="button"
              data-testid="memory-edit-relations-btn"
              className="lm-inline-btn"
              disabled={!canMutate}
              onClick={startEditRelations}
            >
              <Edit3 size={10} />
              编辑关系
            </button>
          )}
        </div>

        {editingRelations ? (
          <div className="lm-relations">
            <label style={{ display: "grid", gap: 3, fontSize: 11, color: "var(--text-secondary)" }}>
              <span>上游依赖（逗号分隔）</span>
              <input
                type="text"
                data-testid="memory-upstream-input"
                className="wb-input mono"
                value={upstreamDraft}
                placeholder="例如: StateGraph, BaseCheckpointSaver"
                onChange={(e) => setUpstreamDraft(e.target.value)}
              />
            </label>
            <label style={{ display: "grid", gap: 3, fontSize: 11, color: "var(--text-secondary)" }}>
              <span>下游调用（逗号分隔）</span>
              <input
                type="text"
                data-testid="memory-downstream-input"
                className="wb-input mono"
                value={downstreamDraft}
                placeholder="例如: ChannelWrite, run_one"
                onChange={(e) => setDownstreamDraft(e.target.value)}
              />
            </label>
            <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
              <button
                type="button"
                data-testid="memory-cancel-relations-btn"
                className="lm-inline-btn"
                onClick={() => setEditingRelations(false)}
              >
                取消
              </button>
              <button
                type="button"
                data-testid="memory-save-relations-btn"
                className="wb-btn wb-btn--primary"
                style={{ padding: "3px 9px", fontSize: 11 }}
                disabled={!canMutate}
                onClick={() => void handleSaveRelations()}
              >
                <Save size={11} />
                保存关系
              </button>
            </div>
          </div>
        ) : (
          <div className="lm-relations">
            <div className="lm-relations__row" data-testid="memory-upstream-list">
              <span className="lm-relations__label">上游:</span>
              {item.upstream.length > 0 ? (
                item.upstream.map((up) => (
                  <button
                    key={up}
                    type="button"
                    className="lm-rel-chip lm-rel-chip--up mono"
                    onClick={() => onSelectRelatedNode?.(up)}
                    title={`上游节点: ${up}`}
                  >
                    <ArrowUpRight size={10} />
                    {up}
                  </button>
                ))
              ) : (
                <span style={{ color: "var(--text-muted)" }}>无</span>
              )}
            </div>
            <div className="lm-relations__row" data-testid="memory-downstream-list">
              <span className="lm-relations__label">下游:</span>
              {item.downstream.length > 0 ? (
                item.downstream.map((down) => (
                  <button
                    key={down}
                    type="button"
                    className="lm-rel-chip lm-rel-chip--down mono"
                    onClick={() => onSelectRelatedNode?.(down)}
                    title={`下游节点: ${down}`}
                  >
                    <ArrowDownRight size={10} />
                    {down}
                  </button>
                ))
              ) : (
                <span style={{ color: "var(--text-muted)" }}>无</span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 节点困惑记录列表（支持新增、编辑与标记解决） */}
      <div className="lm-section">
        <div className="lm-section__head">
          <span>
            节点困惑（{unresolvedCount} 待解答 / {item.confusions.length} 总计）
          </span>
        </div>

        {item.confusions.length > 0 ? (
          <div className="lm-confusion-list" data-testid="memory-confusion-list">
            {item.confusions.map((note) => {
              const isEditingThis = editingConfusionId === note.id;
              return (
                <div
                  key={note.id}
                  data-testid={`memory-confusion-item-${note.id}`}
                  data-resolved={String(note.resolved)}
                  className={`lm-confusion-item ${
                    note.resolved ? "lm-confusion-item--resolved" : "lm-confusion-item--unresolved"
                  }`}
                >
                  {isEditingThis ? (
                    <div style={{ display: "grid", gap: 6 }}>
                      <input
                        type="text"
                        data-testid={`memory-confusion-question-edit-${note.id}`}
                        className="wb-input"
                        value={editQuestionDraft}
                        placeholder="困惑问题描述..."
                        onChange={(e) => setEditQuestionDraft(e.target.value)}
                      />
                      <textarea
                        data-testid={`memory-confusion-answer-edit-${note.id}`}
                        className="lm-textarea"
                        style={{ minHeight: 46 }}
                        value={editAnswerDraft}
                        placeholder="补充你的理解或解答..."
                        onChange={(e) => setEditAnswerDraft(e.target.value)}
                      />
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "wrap",
                        }}
                      >
                        <label
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            fontSize: 11,
                            color: "var(--text-secondary)",
                            cursor: "pointer",
                          }}
                        >
                          <input
                            type="checkbox"
                            data-testid={`memory-confusion-resolved-edit-${note.id}`}
                            checked={editResolvedDraft}
                            onChange={(e) => setEditResolvedDraft(e.target.checked)}
                          />
                          <span>标记为已解决</span>
                        </label>
                        <div style={{ display: "flex", gap: 5 }}>
                          <button
                            type="button"
                            data-testid={`memory-confusion-cancel-${note.id}`}
                            className="lm-inline-btn"
                            onClick={() => setEditingConfusionId(null)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            data-testid={`memory-confusion-save-${note.id}`}
                            className="wb-btn wb-btn--primary"
                            style={{ padding: "2px 8px", fontSize: 11 }}
                            disabled={!canMutate || !editQuestionDraft.trim()}
                            onClick={() => void handleSaveConfusionEdit(note.id)}
                          >
                            <Save size={10} />
                            保存
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="lm-confusion-item__top">
                        <div className="lm-confusion-item__q">
                          {note.resolved ? (
                            <CheckCircle2
                              size={13}
                              color="var(--status-success)"
                              style={{ marginTop: 2, flexShrink: 0 }}
                            />
                          ) : (
                            <HelpCircle
                              size={13}
                              color="var(--status-warning)"
                              style={{ marginTop: 2, flexShrink: 0 }}
                            />
                          )}
                          <div style={{ minWidth: 0 }}>
                            <span>{note.question || "..."}</span>
                            {note.line_range && (
                              <span
                                className="wb-badge wb-badge--muted mono"
                                style={{ marginLeft: 5, fontSize: 9.5, padding: "0 4px" }}
                              >
                                {note.line_range}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="lm-confusion-item__actions">
                          <span
                            className={`wb-badge ${
                              note.resolved ? "wb-badge--success" : "wb-badge--warning"
                            }`}
                            style={{ fontSize: 10, padding: "1px 5px" }}
                          >
                            {note.resolved ? "已解决" : "待解答"}
                          </span>
                          <button
                            type="button"
                            data-testid={`memory-toggle-resolve-${note.id}`}
                            className="lm-inline-btn"
                            disabled={!canMutate}
                            title={note.resolved ? "重新打开困惑" : "标记为已解决"}
                            onClick={() => void handleToggleResolve(note)}
                          >
                            {note.resolved ? <RotateCcw size={10} /> : <Check size={10} />}
                            {note.resolved ? "重开" : "解决"}
                          </button>
                          <button
                            type="button"
                            data-testid={`memory-edit-confusion-${note.id}`}
                            className="lm-inline-btn"
                            disabled={!canMutate}
                            title="编辑困惑与解答"
                            onClick={() => startEditConfusion(note)}
                          >
                            <Edit3 size={10} />
                            编辑
                          </button>
                        </div>
                      </div>

                      {typeof note.answer === "string" && note.answer.trim() && (
                        <div className="lm-confusion-item__answer">解答：{note.answer}</div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            暂无困惑记录，阅读代码遇到疑问可随时记下。
          </div>
        )}

        {/* 新增困惑输入条 */}
        <form
          className="lm-confusion-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleAddConfusion();
          }}
        >
          <div className="lm-confusion-form__row">
            <input
              type="text"
              data-testid="memory-confusion-input"
              className="wb-input"
              style={{ flex: 1, minWidth: 0 }}
              value={questionDraft}
              disabled={!canMutate}
              placeholder="记录一条新的节点困惑..."
              onChange={(e) => setQuestionDraft(e.target.value)}
            />
            {!compact && (
              <input
                type="text"
                data-testid="memory-confusion-line-input"
                className="wb-input mono"
                style={{ width: 78, flexShrink: 0 }}
                value={lineRangeDraft}
                disabled={!canMutate}
                placeholder="L10-L20"
                title="可选源码行范围"
                onChange={(e) => setLineRangeDraft(e.target.value)}
              />
            )}
            <button
              type="submit"
              data-testid="memory-add-confusion-btn"
              className="wb-btn"
              style={{ flexShrink: 0 }}
              disabled={!canMutate || !questionDraft.trim()}
            >
              <PlusCircle size={12} />
              记困惑
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
