import { useState, useSyncExternalStore, type ReactNode } from "react";
import {
  BookmarkCheck,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  FolderTree,
  Lock,
  PencilLine,
  Search,
} from "lucide-react";
import type {
  FileTreeNode,
  LearningMemoryItem,
  RepoInfo,
  RepoRole,
  SearchMatch,
} from "../contracts/types";
import {
  LearningMemoryPanel,
  learningMemoryStore,
  type LearningMemoryPersistence,
  type LearningMemoryStore,
} from "../features/learning-memory";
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
  memoryStore?: LearningMemoryStore;
  memoryPersistence?: LearningMemoryPersistence;
  slots?: LeftSidebarSlots;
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
  memoryStore = learningMemoryStore,
  memoryPersistence,
  slots,
}: LeftSidebarProps) {
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});
  useSyncExternalStore(memoryStore.subscribe, memoryStore.getVersion, memoryStore.getVersion);

  const toggleDir = (path: string) => {
    setCollapsedDirs((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const syncedMemoriesCount = memoryStore.mergeRepoItems(
    activeRepo?.repo_id ?? "",
    memories
  ).length;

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
            {syncedMemoriesCount}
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
          <LearningMemoryPanel
            repoId={activeRepo?.repo_id ?? null}
            memories={memories}
            memoryFilter={memoryFilter}
            loadingMemories={loadingMemories}
            onMemoryFilterChange={onMemoryFilterChange}
            onSelectMemory={onSelectMemory}
            store={memoryStore}
            persistence={memoryPersistence}
          />
        )
      )}
    </div>
  );
}
