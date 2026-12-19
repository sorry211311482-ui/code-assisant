import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  ArchitectureMapData,
  DualRepoDiffData,
  ErrorEnvelope,
  FileSliceResponse,
  IdeContextEvent,
  IdeJumpResponse,
  MasteryStatus,
  MentalModelCardData,
  PatchConfirmResponse,
  PatchProposal,
  RepoInfo,
  RepoRole,
  StepTrace,
} from "../contracts/types";
import type { OpenUIAction } from "../openui";

export type CenterTabId =
  | "architecture"
  | "source_mental_model"
  | "step_playback"
  | "dual_diff"
  | "patch_confirm";

export type LeftSidebarTab = "files" | "memory";

export type ModelId = "deepseek-chat" | "deepseek-reasoner";

export type MemoryFilterValue = MasteryStatus | "all";

export interface CenterTabDefinition {
  id: CenterTabId;
  label: string;
  shortLabel: string;
  description: string;
}

export const CENTER_TABS: readonly CenterTabDefinition[] = [
  {
    id: "architecture",
    label: "骨架地图",
    shortLabel: "骨架",
    description: "核心模块主链路与上下游依赖（过滤胶水代码）",
  },
  {
    id: "source_mental_model",
    label: "源码与心智模型",
    shortLabel: "源码",
    description: "源码切片与 15–50 行去抽象极简伪代码双栏对照",
  },
  {
    id: "step_playback",
    label: "步进回放",
    shortLabel: "步进",
    description: "沙箱真实执行或结构化模拟推演逐行状态回放",
  },
  {
    id: "dual_diff",
    label: "双仓差异",
    shortLabel: "双仓",
    description: "参考仓（只读）与我的项目模块差距对比分析",
  },
  {
    id: "patch_confirm",
    label: "写入确认",
    shortLabel: "确认写",
    description: "高风险写入门禁：Unified Diff 预览与显式确认落盘",
  },
] as const;

export interface ModelOption {
  id: ModelId;
  label: string;
  hint: string;
}

export const AVAILABLE_MODELS: readonly ModelOption[] = [
  {
    id: "deepseek-chat",
    label: "deepseek-chat",
    hint: "常规导读与流式 OpenUI",
  },
  {
    id: "deepseek-reasoner",
    label: "deepseek-reasoner",
    hint: "深度架构推理与双仓分析",
  },
] as const;

export const DEFAULT_RIGHT_PANEL_WIDTH = 400;
export const MIN_RIGHT_PANEL_WIDTH = 300;
export const MAX_RIGHT_PANEL_WIDTH = 560;

export interface ActiveFileSelection {
  repo_id: string;
  path: string;
  start_line: number;
  end_line?: number;
  node_id?: string;
}

export type IdeBridgeStatus = "connected" | "idle" | "error";

export interface IdeContextToastState {
  event: IdeContextEvent;
  autoLocated: boolean;
}

function ideEventFingerprint(evt: IdeContextEvent | null): string | null {
  if (!evt) return null;
  if (evt.event_id && evt.event_id.trim()) return evt.event_id.trim();
  return `${evt.repo_id}::${evt.relative_path}::${evt.line}::${evt.end_line ?? ""}::${evt.received_at ?? ""}`;
}

export interface WorkbenchState {
  repos: RepoInfo[];
  referenceRepoId: string | null;
  workspaceRepoId: string | null;
  activeRepoRole: RepoRole;
  selectedModel: ModelId;

  leftTab: LeftSidebarTab;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  rightPanelWidth: number;
  centerTab: CenterTabId;

  hideGlueFiles: boolean;
  fileSearchQuery: string;
  memoryMasteryFilter: MemoryFilterValue;

  activeFile: ActiveFileSelection | null;
  activeNodeId: string | null;
  tabScrollTops: Record<CenterTabId, number>;

  fileSliceCache: Record<string, FileSliceResponse>;
  architectureMapByRepo: Record<string, ArchitectureMapData>;
  mentalModelByKey: Record<string, MentalModelCardData>;
  stepTrace: StepTrace | null;
  dualRepoDiff: DualRepoDiffData | null;
  activePatchProposal: PatchProposal | null;
  patchGuardError: ErrorEnvelope | null;
  patchConfirmResult: PatchConfirmResponse | null;

  latestIdeContext: IdeContextEvent | null;
  ideJumpPreview: IdeJumpResponse | null;
  ideBridgeStatus: IdeBridgeStatus;
  idePollingEnabled: boolean;
  ideAutoLocate: boolean;
  idePollingError: string | null;
  lastSeenIdeEventId: string | null;
  ideContextToast: IdeContextToastState | null;
  ideContextHistory: IdeContextEvent[];
  ideGuidePrompt: string | null;
  actionLog: OpenUIAction[];
}

export interface WorkbenchActions {
  setRepos: (repos: RepoInfo[]) => void;
  addMountedRepo: (repo: RepoInfo) => void;
  setReferenceRepoId: (repoId: string | null) => void;
  setWorkspaceRepoId: (repoId: string | null) => void;
  setActiveRepoRole: (role: RepoRole) => void;
  setSelectedModel: (model: ModelId) => void;

  setLeftTab: (tab: LeftSidebarTab) => void;
  setLeftCollapsed: (collapsed: boolean) => void;
  toggleLeftCollapsed: () => void;
  setRightCollapsed: (collapsed: boolean) => void;
  toggleRightCollapsed: () => void;
  setRightPanelWidth: (width: number) => void;
  setCenterTab: (tab: CenterTabId) => void;

  setHideGlueFiles: (hide: boolean) => void;
  toggleHideGlueFiles: () => void;
  setFileSearchQuery: (query: string) => void;
  setMemoryMasteryFilter: (filter: MemoryFilterValue) => void;

  setActiveFile: (selection: ActiveFileSelection | null) => void;
  setActiveNodeId: (nodeId: string | null) => void;
  setTabScrollTop: (tab: CenterTabId, scrollTop: number) => void;

  cacheFileSlice: (slice: FileSliceResponse) => void;
  cacheArchitectureMap: (repoId: string, map: ArchitectureMapData) => void;
  cacheMentalModel: (key: string, model: MentalModelCardData) => void;
  setStepTrace: (trace: StepTrace | null) => void;
  setDualRepoDiff: (diff: DualRepoDiffData | null) => void;
  setActivePatchProposal: (proposal: PatchProposal | null) => void;
  setPatchGuardError: (err: ErrorEnvelope | null) => void;
  setPatchConfirmResult: (res: PatchConfirmResponse | null) => void;

  setLatestIdeContext: (evt: IdeContextEvent | null) => void;
  setIdeJumpPreview: (jump: IdeJumpResponse | null) => void;
  setIdeBridgeStatus: (status: IdeBridgeStatus, error?: string | null) => void;
  setIdePollingEnabled: (enabled: boolean) => void;
  toggleIdePolling: () => void;
  setIdeAutoLocate: (enabled: boolean) => void;
  toggleIdeAutoLocate: () => void;
  receiveIdeContextEvent: (
    evt: IdeContextEvent,
    options?: { isInitial?: boolean; autoLocate?: boolean }
  ) => boolean;
  applyIdeContextLocation: (evt: IdeContextEvent) => void;
  dismissIdeContextToast: () => void;
  setIdeGuidePrompt: (prompt: string | null) => void;
  pushActionLog: (action: OpenUIAction) => void;
  clearActionLog: () => void;
}

export type WorkbenchStore = WorkbenchState & WorkbenchActions;

export function clampRightPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_RIGHT_PANEL_WIDTH;
  return Math.min(MAX_RIGHT_PANEL_WIDTH, Math.max(MIN_RIGHT_PANEL_WIDTH, Math.round(width)));
}

export function fileCacheKey(repoId: string, path: string): string {
  return `${repoId}::${path}`;
}

export function selectReferenceRepo(state: WorkbenchState): RepoInfo | null {
  if (!state.referenceRepoId) return null;
  return state.repos.find((r) => r.repo_id === state.referenceRepoId) ?? null;
}

export function selectWorkspaceRepo(state: WorkbenchState): RepoInfo | null {
  if (!state.workspaceRepoId) return null;
  return state.repos.find((r) => r.repo_id === state.workspaceRepoId) ?? null;
}

export function selectActiveRepoId(state: WorkbenchState): string | null {
  if (state.activeRepoRole === "workspace") {
    return state.workspaceRepoId ?? state.referenceRepoId;
  }
  return state.referenceRepoId ?? state.workspaceRepoId;
}

export function selectActiveRepo(state: WorkbenchState): RepoInfo | null {
  const activeId = selectActiveRepoId(state);
  if (!activeId) return null;
  return state.repos.find((r) => r.repo_id === activeId) ?? null;
}

const INITIAL_TAB_SCROLLS: Record<CenterTabId, number> = {
  architecture: 0,
  source_mental_model: 0,
  step_playback: 0,
  dual_diff: 0,
  patch_confirm: 0,
};

export function createWorkbenchStore(
  initialOverrides?: Partial<WorkbenchState>
): StoreApi<WorkbenchStore> {
  return createStore<WorkbenchStore>((set, get) => ({
    repos: [],
    referenceRepoId: null,
    workspaceRepoId: null,
    activeRepoRole: "reference",
    selectedModel: "deepseek-chat",

    leftTab: "files",
    leftCollapsed: false,
    rightCollapsed: false,
    rightPanelWidth: DEFAULT_RIGHT_PANEL_WIDTH,
    centerTab: "architecture",

    hideGlueFiles: true,
    fileSearchQuery: "",
    memoryMasteryFilter: "all",

    activeFile: null,
    activeNodeId: null,
    tabScrollTops: { ...INITIAL_TAB_SCROLLS },

    fileSliceCache: {},
    architectureMapByRepo: {},
    mentalModelByKey: {},
    stepTrace: null,
    dualRepoDiff: null,
    activePatchProposal: null,
    patchGuardError: null,
    patchConfirmResult: null,

    latestIdeContext: null,
    ideJumpPreview: null,
    ideBridgeStatus: "idle",
    idePollingEnabled: true,
    ideAutoLocate: true,
    idePollingError: null,
    lastSeenIdeEventId: null,
    ideContextToast: null,
    ideContextHistory: [],
    ideGuidePrompt: null,
    actionLog: [],
    ...initialOverrides,

    setRepos: (repos) =>
      set((state) => {
        const refRepos = repos.filter((r) => r.role === "reference");
        const wsRepos = repos.filter((r) => r.role === "workspace");
        const nextRefId =
          state.referenceRepoId && refRepos.some((r) => r.repo_id === state.referenceRepoId)
            ? state.referenceRepoId
            : refRepos[0]?.repo_id ?? null;
        const nextWsId =
          state.workspaceRepoId && wsRepos.some((r) => r.repo_id === state.workspaceRepoId)
            ? state.workspaceRepoId
            : wsRepos[0]?.repo_id ?? null;
        const nextRole: RepoRole =
          state.activeRepoRole === "workspace" && nextWsId
            ? "workspace"
            : nextRefId
              ? "reference"
              : nextWsId
                ? "workspace"
                : "reference";
        return {
          repos,
          referenceRepoId: nextRefId,
          workspaceRepoId: nextWsId,
          activeRepoRole: nextRole,
        };
      }),

    addMountedRepo: (repo) =>
      set((state) => {
        const nextRepos = [...state.repos.filter((r) => r.repo_id !== repo.repo_id), repo];
        return {
          repos: nextRepos,
          referenceRepoId: repo.role === "reference" ? repo.repo_id : state.referenceRepoId,
          workspaceRepoId: repo.role === "workspace" ? repo.repo_id : state.workspaceRepoId,
          activeRepoRole: repo.role,
        };
      }),

    setReferenceRepoId: (repoId) =>
      set((state) => ({
        referenceRepoId: repoId,
        activeRepoRole: repoId ? "reference" : state.activeRepoRole,
      })),

    setWorkspaceRepoId: (repoId) =>
      set((state) => ({
        workspaceRepoId: repoId,
        activeRepoRole: repoId ? "workspace" : state.activeRepoRole,
      })),

    setActiveRepoRole: (role) => set({ activeRepoRole: role }),
    setSelectedModel: (model) => set({ selectedModel: model }),

    setLeftTab: (tab) => set({ leftTab: tab }),
    setLeftCollapsed: (collapsed) => set({ leftCollapsed: collapsed }),
    toggleLeftCollapsed: () => set((state) => ({ leftCollapsed: !state.leftCollapsed })),
    setRightCollapsed: (collapsed) => set({ rightCollapsed: collapsed }),
    toggleRightCollapsed: () => set((state) => ({ rightCollapsed: !state.rightCollapsed })),
    setRightPanelWidth: (width) => set({ rightPanelWidth: clampRightPanelWidth(width) }),
    setCenterTab: (tab) => set({ centerTab: tab }),

    setHideGlueFiles: (hide) => set({ hideGlueFiles: hide }),
    toggleHideGlueFiles: () => set((state) => ({ hideGlueFiles: !state.hideGlueFiles })),
    setFileSearchQuery: (query) => set({ fileSearchQuery: query }),
    setMemoryMasteryFilter: (filter) => set({ memoryMasteryFilter: filter }),

    setActiveFile: (selection) =>
      set((state) => ({
        activeFile: selection,
        activeNodeId: selection?.node_id ?? state.activeNodeId,
      })),

    setActiveNodeId: (nodeId) => set({ activeNodeId: nodeId }),

    setTabScrollTop: (tab, scrollTop) =>
      set((state) => ({
        tabScrollTops: {
          ...state.tabScrollTops,
          [tab]: Math.max(0, Math.round(scrollTop)),
        },
      })),

    cacheFileSlice: (slice) =>
      set((state) => ({
        fileSliceCache: {
          ...state.fileSliceCache,
          [fileCacheKey(slice.repo_id, slice.path)]: slice,
        },
      })),

    cacheArchitectureMap: (repoId, map) =>
      set((state) => ({
        architectureMapByRepo: {
          ...state.architectureMapByRepo,
          [repoId]: map,
        },
      })),

    cacheMentalModel: (key, model) =>
      set((state) => ({
        mentalModelByKey: {
          ...state.mentalModelByKey,
          [key]: model,
        },
      })),

    setStepTrace: (trace) => set({ stepTrace: trace }),
    setDualRepoDiff: (diff) => set({ dualRepoDiff: diff }),
    setActivePatchProposal: (proposal) => set({ activePatchProposal: proposal }),
    setPatchGuardError: (err) => set({ patchGuardError: err }),
    setPatchConfirmResult: (res) => set({ patchConfirmResult: res }),

    setLatestIdeContext: (evt) =>
      set((state) => {
        const fp = ideEventFingerprint(evt);
        const nextHistory = evt
          ? [
              evt,
              ...state.ideContextHistory.filter(
                (item) => ideEventFingerprint(item) !== fp
              ),
            ].slice(0, 10)
          : state.ideContextHistory;
        return {
          latestIdeContext: evt,
          ideBridgeStatus: evt ? "connected" : state.idePollingError ? "error" : "idle",
          lastSeenIdeEventId: fp ?? state.lastSeenIdeEventId,
          ideContextHistory: nextHistory,
        };
      }),

    setIdeJumpPreview: (jump) => set({ ideJumpPreview: jump }),

    setIdeBridgeStatus: (status, error = null) =>
      set({
        ideBridgeStatus: status,
        idePollingError: status === "error" ? error : null,
      }),

    setIdePollingEnabled: (enabled) => set({ idePollingEnabled: enabled }),

    toggleIdePolling: () =>
      set((state) => ({ idePollingEnabled: !state.idePollingEnabled })),

    setIdeAutoLocate: (enabled) => set({ ideAutoLocate: enabled }),

    toggleIdeAutoLocate: () =>
      set((state) => ({ ideAutoLocate: !state.ideAutoLocate })),

    receiveIdeContextEvent: (evt, options) => {
      const fp = ideEventFingerprint(evt);
      if (!fp) return false;
      const current = get();
      if (current.lastSeenIdeEventId === fp) {
        return false;
      }

      const isInitial = Boolean(options?.isInitial);
      const shouldAutoLocate = !isInitial && (options?.autoLocate ?? current.ideAutoLocate);
      const nextHistory = [
        evt,
        ...current.ideContextHistory.filter((item) => ideEventFingerprint(item) !== fp),
      ].slice(0, 10);

      const matchedRepo = current.repos.find((r) => r.repo_id === evt.repo_id);
      const nextLocationPatch: Partial<WorkbenchState> = shouldAutoLocate
        ? {
            activeRepoRole: matchedRepo ? matchedRepo.role : current.activeRepoRole,
            referenceRepoId:
              matchedRepo?.role === "reference" ? matchedRepo.repo_id : current.referenceRepoId,
            workspaceRepoId:
              matchedRepo?.role === "workspace" ? matchedRepo.repo_id : current.workspaceRepoId,
            activeFile: {
              repo_id: evt.repo_id,
              path: evt.relative_path,
              start_line: Math.max(1, Math.floor(evt.line || 1)),
              end_line:
                typeof evt.end_line === "number" && evt.end_line > evt.line
                  ? Math.floor(evt.end_line)
                  : undefined,
            },
            centerTab: "source_mental_model",
          }
        : {};

      set({
        latestIdeContext: evt,
        lastSeenIdeEventId: fp,
        ideBridgeStatus: "connected",
        idePollingError: null,
        ideContextHistory: nextHistory,
        ideContextToast: isInitial
          ? current.ideContextToast
          : {
              event: evt,
              autoLocated: shouldAutoLocate,
            },
        ...nextLocationPatch,
      });

      return true;
    },

    applyIdeContextLocation: (evt) =>
      set((state) => {
        const matchedRepo = state.repos.find((r) => r.repo_id === evt.repo_id);
        const fp = ideEventFingerprint(evt);
        return {
          latestIdeContext: evt,
          lastSeenIdeEventId: fp ?? state.lastSeenIdeEventId,
          ideBridgeStatus: "connected",
          idePollingError: null,
          activeRepoRole: matchedRepo ? matchedRepo.role : state.activeRepoRole,
          referenceRepoId:
            matchedRepo?.role === "reference" ? matchedRepo.repo_id : state.referenceRepoId,
          workspaceRepoId:
            matchedRepo?.role === "workspace" ? matchedRepo.repo_id : state.workspaceRepoId,
          activeFile: {
            repo_id: evt.repo_id,
            path: evt.relative_path,
            start_line: Math.max(1, Math.floor(evt.line || 1)),
            end_line:
              typeof evt.end_line === "number" && evt.end_line > evt.line
                ? Math.floor(evt.end_line)
                : undefined,
          },
          centerTab: "source_mental_model",
        };
      }),

    dismissIdeContextToast: () => set({ ideContextToast: null }),

    setIdeGuidePrompt: (prompt) => set({ ideGuidePrompt: prompt }),

    pushActionLog: (action) =>
      set((state) => ({
        actionLog: [action, ...state.actionLog].slice(0, 20),
      })),

    clearActionLog: () => set({ actionLog: [] }),
  }));
}

export const workbenchStore = createWorkbenchStore();

export function useWorkbenchStore<T>(selector: (state: WorkbenchStore) => T): T {
  return useStore(workbenchStore, selector);
}
