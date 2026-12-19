import { useState, type ReactNode } from "react";
import {
  BookmarkCheck,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Filter,
  Folder,
  FolderOpen,
  FolderTree,
  HelpCircle,
  Lock,
  PencilLine,
  Search,
} from "lucide-react";
import type {
  FileTreeNode,
  LearningMemoryItem,
  MasteryStatus,
  RepoInfo,
  RepoRole,
  SearchMatch,
} from "../contracts/types";
import type { LeftSidebarTab, MemoryFilterValue } from "../state/workbenchStore";

export interface LeftSidebarSlots {
  files?: ReactNode;
  memory?: ReactNode;
}

export interface LeftSidebarProps {
  activeRepo: RepoInfo | null;
  activeRepoRole: RepoRole;
  hasWorkspaceRepo: boolean;
  leftTab: LeftSidebarTab;
  hideGlue: boolean;
  hiddenGlueCount: number;
  searchQuery: string;
  searchResults: SearchMatch[];
  searching: boolean;
  fileTree: FileTreeNode[];
  loadingTree: boolean;
  activeFilePath: string | null;
  memories: LearningMemoryItem[];
  memoryFilter: MemoryFilterValue;
  loadingMemories: boolean;
  onSwitchRepoRole: (role: RepoRole) => void;
  onTabChange: (tab: LeftSidebarTab) => void;
  onToggleHideGlue: () => void;
  onSearchQueryChange: (query: string) => void;
  onSelectFile: (path: string, line?: number) => void;
  onMemoryFilterChange: (filter: MemoryFilterValue) => void;
  onSelectMemory: (item: LearningMemoryItem) => void;
  slots?: LeftSidebarSlots;
}

const MASTERY_FILTERS: Array<{ value: MemoryFilterValue; label: string }> = [
  { value: "all", label: "全部" },
  { value: "unread", label: "待读" },
  { value: "confused", label: "有困惑" },
  { value: "mastered", label: "已掌握" },
];

function masteryBadgeClass(mastery: MasteryStatus): string {
  if (mastery === "mastered") return "wb-badge--success";
  if (mastery === "confused") return "wb-badge--warning";
  return "wb-badge--muted";
}

function masteryLabel(mastery: MasteryStatus): string {
  if (mastery === "mastered") return "已掌握";
  if (mastery === "confused") return "有困惑";
  return "待读";
}

interface TreeBranchProps {
  nodes: FileTreeNode[];
  depth: number;
  activeFilePath: string | null;
  collapsedDirs: Record<string, boolean>;
  onToggleDir: (path: string) => void;
  onSelectFile: (path: string) => void;
}

function TreeBranch({
  nodes,
  depth,
  activeFilePath,
  collapsedDirs,
  onToggleDir,
  onSelectFile,
}: TreeBranchProps) {
  return (
    <>
      {nodes.map((node) => {
        const isDir = node.kind === "dir";
        const isCollapsed = Boolean(collapsedDirs[node.path]);
        const isSelected = !isDir && activeFilePath === node.path;

        return (
          <div key={node.path}>
            <button
              type="button"
              data-testid={isDir ? `file-dir-${node.path}` : `file-item-${node.path}`}
              className={`wb-tree-row${isSelected ? " wb-tree-row--active" : ""}`}
              style={{ paddingLeft: 6 + depth * 13 }}
              onClick={() => {
                if (isDir) {
                  onToggleDir(node.path);
                } else {
                  onSelectFile(node.path);
                }
              }}
              title={node.path}
            >
              {isDir ? (
                <>
                  {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  {isCollapsed ? (
                    <Folder size={13} color="var(--text-muted)" />
                  ) : (
                    <FolderOpen size={13} color="var(--accent-primary)" />
                  )}
                </>
              ) : (
                <>
                  <span style={{ width: 12, flexShrink: 0 }} />
                  <FileCode2
                    size={13}
                    color={isSelected ? "var(--accent-primary)" : "var(--text-secondary)"}
                  />
                </>
              )}
              <span className="wb-tree-row__name mono">{node.name}</span>
              {node.is_glue && (
                <span className="wb-badge wb-badge--muted" style={{ fontSize: 9.5, padding: "0 5px" }}>
                  glue
                </span>
              )}
            </button>

            {isDir && !isCollapsed && node.children && node.children.length > 0 && (
              <TreeBranch
                nodes={node.children}
                depth={depth + 1}
                activeFilePath={activeFilePath}
                collapsedDirs={collapsedDirs}
                onToggleDir={onToggleDir}
                onSelectFile={onSelectFile}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

export function LeftSidebar({
  activeRepo,
  activeRepoRole,
  hasWorkspaceRepo,
  leftTab,
  hideGlue,
  hiddenGlueCount,
  searchQuery,
  searchResults,
  searching,
  fileTree,
  loadingTree,
  activeFilePath,
  memories,
  memoryFilter,
  loadingMemories,
  onSwitchRepoRole,
  onTabChange,
  onToggleHideGlue,
  onSearchQueryChange,
  onSelectFile,
  onMemoryFilterChange,
  onSelectMemory,
  slots,
}: LeftSidebarProps) {
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

  const toggleDir = (path: string) => {
    setCollapsedDirs((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const filteredMemories =
    memoryFilter === "all"
      ? memories
      : memories.filter((item) => item.mastery === memoryFilter);

  return (
    <div data-testid="left-sidebar" className="wb-sidebar">
      {/* 活跃浏览仓库快速切换条 */}
      <div className="wb-sidebar__repo-switch">
        <button
          type="button"
          data-testid="left-switch-reference"
          className={`wb-btn ${activeRepoRole === "reference" ? "wb-btn--primary" : ""}`}
          style={{
            padding: "4px 6px",
            fontSize: 11,
            justifyContent: "center",
            borderColor:
              activeRepoRole === "reference" ? "var(--role-reference-border)" : undefined,
            color: activeRepoRole === "reference" ? "var(--role-reference)" : undefined,
            background:
              activeRepoRole === "reference" ? "var(--role-reference-bg)" : undefined,
          }}
          onClick={() => onSwitchRepoRole("reference")}
        >
          <Lock size={11} />
          参考仓
        </button>
        <button
          type="button"
          data-testid="left-switch-workspace"
          className={`wb-btn ${activeRepoRole === "workspace" ? "wb-btn--primary" : ""}`}
          disabled={!hasWorkspaceRepo}
          style={{
            padding: "4px 6px",
            fontSize: 11,
            justifyContent: "center",
            borderColor:
              activeRepoRole === "workspace" ? "var(--role-workspace-border)" : undefined,
            color: activeRepoRole === "workspace" ? "var(--role-workspace)" : undefined,
            background:
              activeRepoRole === "workspace" ? "var(--role-workspace-bg)" : undefined,
          }}
          onClick={() => onSwitchRepoRole("workspace")}
        >
          <PencilLine size={11} />
          我的项目
        </button>
      </div>

      {/* 左栏双 Tab：文件树 / 学习记忆 */}
      <div className="wb-sidebar__tabs" role="tablist" aria-label="左栏视图切换">
        <button
          type="button"
          role="tab"
          aria-selected={leftTab === "files"}
          data-testid="left-tab-files"
          className={`wb-sidebar__tab${leftTab === "files" ? " wb-sidebar__tab--active" : ""}`}
          onClick={() => onTabChange("files")}
        >
          <FolderTree size={13} />
          <span>文件树</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={leftTab === "memory"}
          data-testid="left-tab-memory"
          className={`wb-sidebar__tab${leftTab === "memory" ? " wb-sidebar__tab--active" : ""}`}
          onClick={() => onTabChange("memory")}
        >
          <BookmarkCheck size={13} />
          <span>学习记忆</span>
          <span className="wb-badge wb-badge--muted mono" style={{ padding: "0 5px", fontSize: 10 }}>
            {memories.length}
          </span>
        </button>
      </div>

      {/* 当前仓库摘要 */}
      <div
        data-testid="left-active-repo-banner"
        style={{
          padding: "6px 8px",
          borderBottom: "1px solid var(--border-subtle)",
          background: "var(--bg-code)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          fontSize: 11,
        }}
      >
        <span
          className="mono"
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            color: "var(--text-primary)",
          }}
          title={activeRepo?.root_path ?? ""}
        >
          {activeRepo ? activeRepo.name : "未选择仓库"}
        </span>
        {activeRepo && (
          <span
            className={`wb-badge ${
              activeRepo.role === "reference" ? "wb-badge--reference" : "wb-badge--workspace"
            }`}
            style={{ fontSize: 10, padding: "1px 6px" }}
          >
            {activeRepo.role === "reference" ? "只读" : "确认写"}
          </span>
        )}
      </div>

      {leftTab === "files" ? (
        slots?.files ?? (
          <div
            data-testid="left-files-panel"
            style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}
          >
            <div className="wb-sidebar__controls">
              <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                <Search
                  size={12}
                  color="var(--text-muted)"
                  style={{ position: "absolute", left: 8, pointerEvents: "none" }}
                />
                <input
                  type="text"
                  data-testid="repo-search-input"
                  className="wb-input"
                  style={{ paddingLeft: 26 }}
                  placeholder="仓内搜索文件或符号..."
                  value={searchQuery}
                  onChange={(e) => onSearchQueryChange(e.target.value)}
                />
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  fontSize: 11,
                }}
              >
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    cursor: "pointer",
                    color: "var(--text-secondary)",
                  }}
                >
                  <input
                    type="checkbox"
                    data-testid="hide-glue-toggle"
                    checked={hideGlue}
                    onChange={onToggleHideGlue}
                  />
                  <span>隐藏胶水代码</span>
                </label>
                <span
                  data-testid="hidden-glue-badge"
                  className="wb-badge wb-badge--muted mono"
                  style={{ fontSize: 10, padding: "1px 6px" }}
                >
                  已隐藏 {hiddenGlueCount}
                </span>
              </div>
            </div>

            <div className="wb-sidebar__scroll" data-testid="file-tree-scroll">
              {searchQuery.trim() ? (
                searching ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12, padding: 6 }}>
                    正在检索...
                  </div>
                ) : searchResults.length === 0 ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12, padding: 6 }}>
                    未匹配到「{searchQuery}」
                  </div>
                ) : (
                  <div style={{ display: "grid", gap: 4 }}>
                    {searchResults.map((match, idx) => (
                      <button
                        key={`${match.path}-${match.line}-${idx}`}
                        type="button"
                        data-testid={`search-match-${idx}`}
                        className="wb-tree-row"
                        style={{
                          flexDirection: "column",
                          alignItems: "flex-start",
                          gap: 2,
                          padding: "6px 8px",
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-subtle)",
                        }}
                        onClick={() => onSelectFile(match.path, match.line)}
                      >
                        <span className="mono" style={{ fontSize: 11, color: "var(--accent-primary)" }}>
                          {match.path}:{match.line}
                        </span>
                        <span
                          className="mono"
                          style={{
                            fontSize: 11,
                            color: "var(--text-secondary)",
                            maxWidth: "100%",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {match.snippet}
                        </span>
                      </button>
                    ))}
                  </div>
                )
              ) : loadingTree ? (
                <div style={{ color: "var(--text-muted)", fontSize: 12, padding: 6 }}>
                  加载仓库文件树...
                </div>
              ) : fileTree.length === 0 ? (
                <div style={{ color: "var(--text-muted)", fontSize: 12, padding: 6 }}>
                  暂无可展示文件
                </div>
              ) : (
                <TreeBranch
                  nodes={fileTree}
                  depth={0}
                  activeFilePath={activeFilePath}
                  collapsedDirs={collapsedDirs}
                  onToggleDir={toggleDir}
                  onSelectFile={(p) => onSelectFile(p, 1)}
                />
              )}
            </div>
          </div>
        )
      ) : (
        slots?.memory ?? (
          <div
            data-testid="left-memory-panel"
            style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}
          >
            <div className="wb-sidebar__controls">
              <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                <Filter size={11} color="var(--text-muted)" />
                {MASTERY_FILTERS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`memory-filter-${opt.value}`}
                    className={`wb-btn ${memoryFilter === opt.value ? "wb-btn--primary" : ""}`}
                    style={{ padding: "2px 7px", fontSize: 11 }}
                    onClick={() => onMemoryFilterChange(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="wb-sidebar__scroll">
              {loadingMemories ? (
                <div style={{ color: "var(--text-muted)", fontSize: 12, padding: 6 }}>
                  加载学习记忆...
                </div>
              ) : filteredMemories.length === 0 ? (
                <div style={{ color: "var(--text-muted)", fontSize: 12, padding: 6 }}>
                  当前筛选条件下暂无记忆条目
                </div>
              ) : (
                <div style={{ display: "grid", gap: 6 }}>
                  {filteredMemories.map((item) => {
                    const unresolvedCount = item.confusions.filter((c) => !c.resolved).length;
                    return (
                      <button
                        key={item.node_id}
                        type="button"
                        data-testid={`memory-list-item-${item.node_id}`}
                        onClick={() => onSelectMemory(item)}
                        style={{
                          width: "100%",
                          textAlign: "left",
                          padding: "8px 9px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          display: "grid",
                          gap: 5,
                        }}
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
                          <span className={`wb-badge ${masteryBadgeClass(item.mastery)}`}>
                            {masteryLabel(item.mastery)}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: "var(--text-secondary)",
                            display: "-webkit-box",
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: "vertical",
                            overflow: "hidden",
                          }}
                        >
                          {item.one_liner}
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
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )
      )}
    </div>
  );
}
