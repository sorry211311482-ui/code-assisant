import { useMemo, useState, useSyncExternalStore } from "react";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Filter,
  HelpCircle,
  Plus,
  Search,
  X,
} from "lucide-react";
import type { LearningMemoryItem, MasteryStatus } from "../../contracts/types";
import type { MemoryFilterValue } from "../../state/workbenchStore";
import { LearningMemoryCard } from "./LearningMemoryCard";
import {
  computeMemoryStats,
  filterMemories,
  masteryBadgeClass,
  masteryLabel,
  MASTERY_OPTIONS,
  MEMORY_FILTER_OPTIONS,
} from "./memoryModel";
import {
  defaultLearningMemoryPersistence,
  learningMemoryStore,
  persistMasteryChange,
  persistOneLinerUpdate,
  type LearningMemoryPersistence,
  type LearningMemoryStore,
} from "./memoryStore";
import "./learningMemory.css";

export interface LearningMemoryPanelProps {
  repoId: string | null;
  memories: LearningMemoryItem[];
  memoryFilter: MemoryFilterValue;
  loadingMemories: boolean;
  activeNodeId?: string | null;
  onMemoryFilterChange: (filter: MemoryFilterValue) => void;
  onSelectMemory: (item: LearningMemoryItem) => void;
  store?: LearningMemoryStore;
  persistence?: LearningMemoryPersistence;
  initialExpandedNodeId?: string | null;
}

export function LearningMemoryPanel({
  repoId,
  memories,
  memoryFilter,
  loadingMemories,
  activeNodeId,
  onMemoryFilterChange,
  onSelectMemory,
  store = learningMemoryStore,
  persistence,
  initialExpandedNodeId = null,
}: LearningMemoryPanelProps) {
  // 订阅共享学习记忆 Store，实时同步来自右栏 OpenUI 卡片或本地编辑的变更
  const storeVersion = useSyncExternalStore(
    store.subscribe,
    store.getVersion,
    store.getVersion
  );

  const [query, setQuery] = useState("");
  const [onlyUnresolved, setOnlyUnresolved] = useState(false);
  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(initialExpandedNodeId);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newNodeId, setNewNodeId] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newOneLiner, setNewOneLiner] = useState("");
  const [newMastery, setNewMastery] = useState<MasteryStatus>("unread");

  const effectivePersistence = persistence ?? defaultLearningMemoryPersistence;

  const syncedMemories = useMemo(
    () => store.mergeRepoItems(repoId ?? "", memories),
    // storeVersion ensures recomputation whenever shared memory store updates
    [memories, repoId, store, storeVersion]
  );

  const stats = useMemo(() => computeMemoryStats(syncedMemories), [syncedMemories]);

  const filteredMemories = useMemo(
    () =>
      filterMemories(syncedMemories, {
        mastery: memoryFilter,
        query,
        onlyUnresolved,
      }),
    [memoryFilter, onlyUnresolved, query, syncedMemories]
  );

  const countForFilter = (value: MemoryFilterValue): number => {
    if (value === "all") return stats.total;
    if (value === "mastered") return stats.mastered;
    if (value === "confused") return stats.confused;
    return stats.unread;
  };

  const handleQuickMasterySwitch = async (
    item: LearningMemoryItem,
    nextMastery: MasteryStatus
  ) => {
    try {
      await persistMasteryChange(store, item, nextMastery, effectivePersistence);
    } catch {
      // keep optimistic store state
    }
  };

  const handleCreateMemory = async () => {
    const cleanNodeId = newNodeId.trim();
    if (!repoId || !cleanNodeId) return;
    const baseItem: LearningMemoryItem = {
      repo_id: repoId,
      node_id: cleanNodeId,
      module_title: newTitle.trim() || cleanNodeId,
      one_liner: newOneLiner.trim(),
      upstream: [],
      downstream: [],
      mastery: newMastery,
      confusions: [],
      updated_at: new Date().toISOString(),
    };
    try {
      await persistOneLinerUpdate(store, baseItem, baseItem.one_liner, effectivePersistence);
    } catch {
      // optimistic state retained in store
    }
    setNewNodeId("");
    setNewTitle("");
    setNewOneLiner("");
    setNewMastery("unread");
    setShowNewForm(false);
    setExpandedNodeId(cleanNodeId);
  };

  const totalForBar = Math.max(1, stats.total);

  return (
    <div data-testid="left-memory-panel" className="lm-panel">
      {/* 掌握度进度与统计条 */}
      <div className="lm-stats" data-testid="memory-stats-bar">
        <div className="lm-stats__counts">
          <span>
            已掌握 <strong style={{ color: "var(--mastery-mastered)" }}>{stats.mastered}</strong>/
            {stats.total}
          </span>
          <span>
            有困惑 <strong style={{ color: "var(--mastery-confused)" }}>{stats.confused}</strong>
          </span>
          <span>
            待解答 <strong style={{ color: "var(--status-warning)" }}>{stats.unresolvedConfusions}</strong>
          </span>
        </div>
        <div className="lm-progress" aria-label="掌握度分布进度条">
          <div
            className="lm-progress__seg--mastered"
            style={{ width: `${(stats.mastered / totalForBar) * 100}%` }}
          />
          <div
            className="lm-progress__seg--confused"
            style={{ width: `${(stats.confused / totalForBar) * 100}%` }}
          />
          <div
            className="lm-progress__seg--unread"
            style={{ width: `${(stats.unread / totalForBar) * 100}%` }}
          />
        </div>
      </div>

      {/* 搜索 + 掌握度筛选 + 仅看未解决困惑 + 新增节点 */}
      <div className="wb-sidebar__controls">
        <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
          <Search
            size={12}
            color="var(--text-muted)"
            style={{ position: "absolute", left: 8, pointerEvents: "none" }}
          />
          <input
            type="text"
            data-testid="memory-search-input"
            className="wb-input"
            style={{ paddingLeft: 26 }}
            placeholder="筛选模块定位或困惑..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="lm-filter-pills" role="group" aria-label="按掌握度筛选">
          <Filter size={11} color="var(--text-muted)" />
          {MEMORY_FILTER_OPTIONS.map((opt) => {
            const active = memoryFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                data-testid={`memory-filter-${opt.value}`}
                aria-pressed={active}
                className={`lm-filter-pill${active ? " lm-filter-pill--active" : ""}`}
                onClick={() => onMemoryFilterChange(opt.value)}
              >
                <span>{opt.label}</span>
                <span className="mono" style={{ opacity: 0.85 }}>
                  {countForFilter(opt.value)}
                </span>
              </button>
            );
          })}
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 6,
            fontSize: 11,
          }}
        >
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              color: "var(--text-secondary)",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              data-testid="memory-only-unresolved-toggle"
              checked={onlyUnresolved}
              onChange={() => setOnlyUnresolved((v) => !v)}
            />
            <span>仅看待解答困惑</span>
          </label>

          <button
            type="button"
            data-testid="memory-new-node-btn"
            className="lm-inline-btn"
            disabled={!repoId}
            onClick={() => setShowNewForm((v) => !v)}
          >
            {showNewForm ? <X size={10} /> : <Plus size={10} />}
            {showNewForm ? "收起" : "新增记忆"}
          </button>
        </div>

        {showNewForm && (
          <form
            data-testid="memory-new-node-form"
            style={{
              display: "grid",
              gap: 5,
              padding: 7,
              borderRadius: "var(--radius-sm)",
              background: "var(--bg-code)",
              border: "1px solid var(--border-default)",
            }}
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreateMemory();
            }}
          >
            <input
              type="text"
              data-testid="memory-new-node-id"
              className="wb-input mono"
              placeholder="节点 ID（如 channel_write）"
              value={newNodeId}
              onChange={(e) => setNewNodeId(e.target.value)}
            />
            <input
              type="text"
              data-testid="memory-new-node-title"
              className="wb-input"
              placeholder="模块标题（可选）"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <input
              type="text"
              data-testid="memory-new-node-oneliner"
              className="wb-input"
              placeholder="一句话定位..."
              value={newOneLiner}
              onChange={(e) => setNewOneLiner(e.target.value)}
            />
            <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
              <select
                data-testid="memory-new-node-mastery"
                className="wb-select"
                style={{ flex: 1 }}
                value={newMastery}
                onChange={(e) => setNewMastery(e.target.value as MasteryStatus)}
              >
                {MASTERY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                data-testid="memory-new-node-submit"
                className="wb-btn wb-btn--primary"
                style={{ padding: "3px 8px", fontSize: 11 }}
                disabled={!newNodeId.trim()}
              >
                保存节点
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 节点记忆列表与内联卡片管理 */}
      <div className="wb-sidebar__scroll" data-testid="memory-list">
        {loadingMemories ? (
          <div style={{ color: "var(--text-muted)", fontSize: 12, padding: 6 }}>
            加载学习记忆...
          </div>
        ) : filteredMemories.length === 0 ? (
          <div
            data-testid="memory-empty-state"
            style={{ color: "var(--text-muted)", fontSize: 12, padding: 6 }}
          >
            当前筛选条件下暂无记忆条目
          </div>
        ) : (
          <div style={{ display: "grid", gap: 7 }}>
            {filteredMemories.map((item) => {
              const unresolvedCount = item.confusions.filter((c) => !c.resolved).length;
              const isExpanded = expandedNodeId === item.node_id;
              const isSelected = activeNodeId === item.node_id;

              return (
                <div
                  key={item.node_id}
                  data-testid={`memory-list-item-${item.node_id}`}
                  data-mastery={item.mastery}
                  className={`lm-list-item${isExpanded ? " lm-list-item--expanded" : ""}`}
                  style={
                    isSelected && !isExpanded
                      ? { borderColor: "rgba(56, 189, 248, 0.45)" }
                      : undefined
                  }
                >
                  {/* 主摘要区：点击直接跳回对应代码节点 */}
                  <button
                    type="button"
                    className="lm-list-item__select"
                    onClick={() => onSelectMemory(item)}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <strong
                        style={{
                          fontSize: 12,
                          color: "var(--text-primary)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.module_title}
                      </strong>
                      <span
                        data-testid={`memory-item-mastery-badge-${item.node_id}`}
                        className={`wb-badge ${masteryBadgeClass(item.mastery)}`}
                        style={{ flexShrink: 0 }}
                      >
                        {masteryLabel(item.mastery)}
                      </span>
                    </div>

                    <div
                      data-testid={`memory-item-oneliner-${item.node_id}`}
                      style={{
                        fontSize: 11.5,
                        color: "var(--text-secondary)",
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                        lineHeight: 1.4,
                      }}
                    >
                      {item.one_liner || "暂无一句话定位"}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 10.5,
                        color: "var(--text-muted)",
                      }}
                    >
                      <span
                        className="mono"
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.file_path ?? `#${item.node_id}`}
                      </span>
                      {unresolvedCount > 0 && (
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                            color: "var(--status-warning)",
                            whiteSpace: "nowrap",
                          }}
                        >
                          <HelpCircle size={11} />
                          {unresolvedCount} 待解答
                        </span>
                      )}
                    </div>
                  </button>

                  {/* 快速操作栏：一键跳代码 / 快速切掌握度 / 展开完整编辑 */}
                  <div className="lm-list-item__footer">
                    <div style={{ display: "inline-flex", gap: 3 }}>
                      {MASTERY_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          data-testid={`memory-panel-mastery-${item.node_id}-${opt.value}`}
                          title={`切换为${opt.label}`}
                          className={`lm-inline-btn${
                            item.mastery === opt.value
                              ? ` lm-mastery-btn--active-${opt.value}`
                              : ""
                          }`}
                          style={{ padding: "1px 5px", fontSize: 10 }}
                          onClick={() => void handleQuickMasterySwitch(item, opt.value)}
                        >
                          <span className={`lm-mastery-dot lm-mastery-dot--${opt.value}`} />
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    <div style={{ display: "inline-flex", gap: 4 }}>
                      <button
                        type="button"
                        data-testid={`memory-jump-code-${item.node_id}`}
                        className="lm-inline-btn"
                        title="跳转对应源码节点"
                        onClick={() => onSelectMemory(item)}
                      >
                        <ExternalLink size={10} />
                        跳代码
                      </button>
                      <button
                        type="button"
                        data-testid={`memory-expand-${item.node_id}`}
                        aria-expanded={isExpanded}
                        className="lm-inline-btn"
                        onClick={() =>
                          setExpandedNodeId((cur) => (cur === item.node_id ? null : item.node_id))
                        }
                      >
                        {isExpanded ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                        {isExpanded ? "收起" : "编辑"}
                      </button>
                    </div>
                  </div>

                  {/* 内联完整记忆卡片编辑区 */}
                  {isExpanded && (
                    <div data-testid={`memory-inline-editor-${item.node_id}`}>
                      <LearningMemoryCard
                        data={item}
                        compact
                        store={store}
                        persistence={effectivePersistence}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
