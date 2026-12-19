import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OpenUIError } from "@openuidev/react-lang";
import { ApiClientError, apiClient, useDataSourceMode } from "./api";
import { CenterCanvas, type CenterCanvasSlots } from "./components/CenterCanvas";
import { LeftSidebar, type LeftSidebarSlots } from "./components/LeftSidebar";
import { RightGuidePanel } from "./components/RightGuidePanel";
import { TopBar } from "./components/TopBar";
import type {
  ErrorEnvelope,
  FileTreeNode,
  GuideStreamEvent,
  HealthResponse,
  IdeContextEvent,
  LearningMemoryItem,
  MountRepoRequest,
  SearchMatch,
  SseErrorEvent,
} from "./contracts/types";
import { WorkbenchLayout } from "./layout/WorkbenchLayout";
import { learningMemoryStore } from "./features/learning-memory";
import type { OpenUIAction } from "./openui";
import {
  fileCacheKey,
  selectActiveRepo,
  selectActiveRepoId,
  selectReferenceRepo,
  selectWorkspaceRepo,
  useWorkbenchStore,
  workbenchStore,
  type CenterTabId,
} from "./state/workbenchStore";

export interface AppProps {
  centerSlots?: CenterCanvasSlots;
  leftSlots?: LeftSidebarSlots;
}

function toErrorEnvelope(err: unknown, fallbackHint: string): ErrorEnvelope {
  if (err instanceof ApiClientError) {
    return err.envelope;
  }
  return {
    error: {
      code: "UNKNOWN_ERROR",
      message: err instanceof Error ? err.message : String(err),
      hint: fallbackHint,
      trace_id: `tr_ui_${Date.now()}`,
    },
  };
}

function detectTraceLanguage(filePath: string): "python" | "typescript" | "javascript" {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "typescript";
  if (lower.endsWith(".js") || lower.endsWith(".jsx")) return "javascript";
  return "python";
}

function buildIncrementalPatchContent(
  targetPath: string,
  suggestion: string,
  existingContent?: string | null
): string {
  const commentPrefix = targetPath.toLowerCase().endsWith(".py") ? "#" : "//";
  const noteLine = `${commentPrefix} [code-assisant patch] ${suggestion.trim()}`;
  if (existingContent && existingContent.trim().length > 0) {
    const normalized = existingContent.endsWith("\n") ? existingContent : `${existingContent}\n`;
    return `${normalized}\n${noteLine}\n`;
  }
  return `${noteLine}\n`;
}

function findFirstFilePath(nodes: FileTreeNode[]): string | null {
  for (const node of nodes) {
    if (node.kind === "file") return node.path;
    if (node.children) {
      const nested = findFirstFilePath(node.children);
      if (nested) return nested;
    }
  }
  return null;
}

export function App({ centerSlots, leftSlots }: AppProps = {}) {
  const { mode, isMock, toggleMode, apiBaseUrl } = useDataSourceMode();

  // Zustand 持久化工作台状态（切换 Tab 与折叠侧栏时状态保持不丢失）
  const repos = useWorkbenchStore((s) => s.repos);
  const referenceRepoId = useWorkbenchStore((s) => s.referenceRepoId);
  const workspaceRepoId = useWorkbenchStore((s) => s.workspaceRepoId);
  const activeRepoRole = useWorkbenchStore((s) => s.activeRepoRole);
  const selectedModel = useWorkbenchStore((s) => s.selectedModel);
  const leftTab = useWorkbenchStore((s) => s.leftTab);
  const leftCollapsed = useWorkbenchStore((s) => s.leftCollapsed);
  const rightCollapsed = useWorkbenchStore((s) => s.rightCollapsed);
  const rightPanelWidth = useWorkbenchStore((s) => s.rightPanelWidth);
  const centerTab = useWorkbenchStore((s) => s.centerTab);
  const hideGlueFiles = useWorkbenchStore((s) => s.hideGlueFiles);
  const fileSearchQuery = useWorkbenchStore((s) => s.fileSearchQuery);
  const memoryMasteryFilter = useWorkbenchStore((s) => s.memoryMasteryFilter);
  const activeFile = useWorkbenchStore((s) => s.activeFile);
  const activeNodeId = useWorkbenchStore((s) => s.activeNodeId);
  const tabScrollTops = useWorkbenchStore((s) => s.tabScrollTops);
  const fileSliceCache = useWorkbenchStore((s) => s.fileSliceCache);
  const architectureMapByRepo = useWorkbenchStore((s) => s.architectureMapByRepo);
  const mentalModelByKey = useWorkbenchStore((s) => s.mentalModelByKey);
  const stepTrace = useWorkbenchStore((s) => s.stepTrace);
  const dualRepoDiff = useWorkbenchStore((s) => s.dualRepoDiff);
  const activePatchProposal = useWorkbenchStore((s) => s.activePatchProposal);
  const patchGuardError = useWorkbenchStore((s) => s.patchGuardError);
  const patchConfirmResult = useWorkbenchStore((s) => s.patchConfirmResult);
  const latestIdeContext = useWorkbenchStore((s) => s.latestIdeContext);
  const ideJumpPreview = useWorkbenchStore((s) => s.ideJumpPreview);
  const actionLog = useWorkbenchStore((s) => s.actionLog);

  const setRepos = useWorkbenchStore((s) => s.setRepos);
  const addMountedRepo = useWorkbenchStore((s) => s.addMountedRepo);
  const setReferenceRepoId = useWorkbenchStore((s) => s.setReferenceRepoId);
  const setWorkspaceRepoId = useWorkbenchStore((s) => s.setWorkspaceRepoId);
  const setActiveRepoRole = useWorkbenchStore((s) => s.setActiveRepoRole);
  const setSelectedModel = useWorkbenchStore((s) => s.setSelectedModel);
  const setLeftTab = useWorkbenchStore((s) => s.setLeftTab);
  const toggleLeftCollapsed = useWorkbenchStore((s) => s.toggleLeftCollapsed);
  const toggleRightCollapsed = useWorkbenchStore((s) => s.toggleRightCollapsed);
  const setRightPanelWidth = useWorkbenchStore((s) => s.setRightPanelWidth);
  const setCenterTab = useWorkbenchStore((s) => s.setCenterTab);
  const toggleHideGlueFiles = useWorkbenchStore((s) => s.toggleHideGlueFiles);
  const setFileSearchQuery = useWorkbenchStore((s) => s.setFileSearchQuery);
  const setMemoryMasteryFilter = useWorkbenchStore((s) => s.setMemoryMasteryFilter);
  const setActiveFile = useWorkbenchStore((s) => s.setActiveFile);
  const setActiveNodeId = useWorkbenchStore((s) => s.setActiveNodeId);
  const setTabScrollTop = useWorkbenchStore((s) => s.setTabScrollTop);
  const cacheFileSlice = useWorkbenchStore((s) => s.cacheFileSlice);
  const cacheArchitectureMap = useWorkbenchStore((s) => s.cacheArchitectureMap);
  const cacheMentalModel = useWorkbenchStore((s) => s.cacheMentalModel);
  const setStepTrace = useWorkbenchStore((s) => s.setStepTrace);
  const setDualRepoDiff = useWorkbenchStore((s) => s.setDualRepoDiff);
  const setActivePatchProposal = useWorkbenchStore((s) => s.setActivePatchProposal);
  const setPatchGuardError = useWorkbenchStore((s) => s.setPatchGuardError);
  const setPatchConfirmResult = useWorkbenchStore((s) => s.setPatchConfirmResult);
  const setLatestIdeContext = useWorkbenchStore((s) => s.setLatestIdeContext);
  const setIdeJumpPreview = useWorkbenchStore((s) => s.setIdeJumpPreview);
  const pushActionLog = useWorkbenchStore((s) => s.pushActionLog);
  const clearActionLog = useWorkbenchStore((s) => s.clearActionLog);

  const activeRepoId = useWorkbenchStore(selectActiveRepoId);
  const activeRepo = useWorkbenchStore(selectActiveRepo);
  const referenceRepo = useWorkbenchStore(selectReferenceRepo);
  const workspaceRepo = useWorkbenchStore(selectWorkspaceRepo);

  // 非持久化的局部异步与流状态
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [bootstrapError, setBootstrapError] = useState<ErrorEnvelope | null>(null);
  const [loadingBootstrap, setLoadingBootstrap] = useState(false);
  const [bootstrapCompleted, setBootstrapCompleted] = useState(false);
  const firstFileByRepoRef = useRef<Record<string, string>>({});

  const [fileTree, setFileTree] = useState<FileTreeNode[]>([]);
  const [hiddenGlueCount, setHiddenGlueCount] = useState(0);
  const [loadingTree, setLoadingTree] = useState(false);

  const [searchResults, setSearchResults] = useState<SearchMatch[]>([]);
  const [searching, setSearching] = useState(false);

  const [memories, setMemories] = useState<LearningMemoryItem[]>([]);
  const [loadingMemories, setLoadingMemories] = useState(false);
  const [loadingTab, setLoadingTab] = useState(false);

  // 右栏 OpenUI SSE 导读状态
  const [promptDraft, setPromptDraft] = useState("");
  const [sseEvents, setSseEvents] = useState<GuideStreamEvent[]>([]);
  const [openuiBuffer, setOpenuiBuffer] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamError, setStreamError] = useState<SseErrorEvent["data"] | null>(null);
  const [rendererErrors, setRendererErrors] = useState<OpenUIError[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const loadBootstrap = useCallback(async () => {
    setLoadingBootstrap(true);
    setBootstrapError(null);
    try {
      const [h, repoList, ideLatest] = await Promise.all([
        apiClient.getHealth(),
        apiClient.listRepos(),
        apiClient.getLatestIdeContext().catch(() => ({ event: null })),
      ]);
      setHealth(h);
      setRepos(repoList.items);
      setLatestIdeContext(ideLatest.event);
    } catch (err) {
      setHealth(null);
      setBootstrapError(toErrorEnvelope(err, "请检查本地后端服务状态或切回 Mock 模式。"));
    } finally {
      setLoadingBootstrap(false);
      setBootstrapCompleted(true);
    }
  }, [setLatestIdeContext, setRepos]);

  const missingModelKey = !isMock && health?.api_key_configured === false;
  const openFileInCanvas = useCallback(
    async (
      repoId: string,
      path: string,
      startLine = 1,
      options?: { endLine?: number; nodeId?: string; switchTab?: boolean }
    ) => {
      setActiveFile({
        repo_id: repoId,
        path,
        start_line: startLine,
        end_line: options?.endLine,
        node_id: options?.nodeId,
      });
      if (options?.switchTab !== false) {
        setCenterTab("source_mental_model");
      }

      setLoadingTab(true);
      try {
        const slice = await apiClient.readFileSlice(repoId, path, 1, 200);
        cacheFileSlice(slice);
        if (!missingModelKey && slice.total_lines >= 1 && slice.content.trim().length > 0) {
          const currentModel = workbenchStore.getState().selectedModel;
          const clampedStart = Math.min(Math.max(1, startLine), slice.total_lines);
          const clampedEnd = Math.min(slice.total_lines, Math.max(clampedStart + 40, 22));
          const model = await apiClient
            .getMentalModel({
              repo_id: repoId,
              path,
              start_line: clampedStart,
              end_line: clampedEnd,
              model: currentModel,
            })
            .catch(() => null);
          if (model) {
            cacheMentalModel(fileCacheKey(repoId, path), model);
          }
        }
      } catch {
        // 文件不存在于 mock 样例时保持优雅降级
      } finally {
        setLoadingTab(false);
      }
    },
    [cacheFileSlice, cacheMentalModel, missingModelKey, setActiveFile, setCenterTab]
  );

  const loadRepoWorkspaceData = useCallback(
    async (repoId: string, hideGlue: boolean) => {
      setLoadingTree(true);
      setLoadingMemories(true);
      try {
        const [treeRes, memRes, archRes] = await Promise.all([
          apiClient.getFileTree(repoId, { hide_glue: hideGlue, max_depth: 5 }),
          apiClient.getLearningMemory(repoId),
          apiClient.getArchitectureMap(repoId, { hide_glue: hideGlue }).catch(() => null),
        ]);
        setFileTree(treeRes.nodes);
        setHiddenGlueCount(treeRes.hidden_glue_count ?? 0);
        setMemories(memRes.items);
        if (!isMock) {
          learningMemoryStore.replaceRepoItems(repoId, memRes.items);
        }
        if (archRes) {
          cacheArchitectureMap(repoId, archRes);
        }

        const firstFile = findFirstFilePath(treeRes.nodes);
        if (firstFile) {
          firstFileByRepoRef.current[repoId] = firstFile;
        }
        const current = workbenchStore.getState().activeFile;
        if (firstFile && (!current || current.repo_id !== repoId)) {
          void openFileInCanvas(repoId, firstFile, 1, { switchTab: false });
        }
      } catch {
        setFileTree([]);
        setMemories([]);
      } finally {
        setLoadingTree(false);
        setLoadingMemories(false);
      }
    },
    [cacheArchitectureMap, isMock, openFileInCanvas]
  );

  const resolveRepoPrimaryFile = useCallback(
    async (repoId: string, preferredFallback?: string): Promise<string | undefined> => {
      const current = workbenchStore.getState().activeFile;
      if (current && current.repo_id === repoId && current.path) {
        return current.path;
      }
      const cachedArch = workbenchStore.getState().architectureMapByRepo[repoId];
      if (cachedArch && cachedArch.nodes.length > 0 && cachedArch.nodes[0]?.file_path) {
        return cachedArch.nodes[0].file_path;
      }
      if (firstFileByRepoRef.current[repoId]) {
        return firstFileByRepoRef.current[repoId];
      }
      try {
        const tree = await apiClient.getFileTree(repoId, { hide_glue: true, max_depth: 5 });
        const first = findFirstFilePath(tree.nodes);
        if (first) {
          firstFileByRepoRef.current[repoId] = first;
          return first;
        }
      } catch {
        // fallback below
      }
      return preferredFallback;
    },
    []
  );

  const runStepTrace = useCallback(
    async (options?: { simulated?: boolean; repoId?: string; filePath?: string; switchTab?: boolean }) => {
      const targetRepoId =
        options?.repoId ??
        activeFile?.repo_id ??
        activeRepoId ??
        referenceRepoId ??
        (isMock ? "repo_ref_01" : null);
      if (!targetRepoId) return;

      const targetPath =
        options?.filePath ??
        (isMock && options?.simulated
          ? "langgraph/checkpoint/base.py"
          : activeFile?.repo_id === targetRepoId
            ? activeFile.path
            : await resolveRepoPrimaryFile(
                targetRepoId,
                isMock ? "langgraph/pregel/loop.py" : undefined
              ));
      if (!targetPath) return;

      const language = detectTraceLanguage(targetPath);

      if (options?.switchTab !== false) {
        setCenterTab("step_playback");
      }
      setLoadingTab(true);
      try {
        const trace = await apiClient.runStepTrace({
          repo_id: targetRepoId,
          path: targetPath,
          language,
          allow_sim_fallback: true,
          force_simulated: options?.simulated === true ? true : undefined,
        });
        setStepTrace(trace);
      } catch {
        // ignore transient error
      } finally {
        setLoadingTab(false);
      }
    },
    [
      activeFile?.path,
      activeFile?.repo_id,
      activeRepoId,
      isMock,
      referenceRepoId,
      resolveRepoPrimaryFile,
      setCenterTab,
      setStepTrace,
    ]
  );

  const loadDualDiff = useCallback(async () => {
    const refId = referenceRepoId ?? (isMock ? "repo_ref_01" : null);
    const wsId = workspaceRepoId ?? (isMock ? "repo_ws_01" : null);
    if (!refId || !wsId) return;

    setLoadingTab(true);
    try {
      const refModule = isMock
        ? "langgraph/pregel/loop.py"
        : await resolveRepoPrimaryFile(refId);
      const wsModule = isMock
        ? "src/runtime/scheduler.ts"
        : await resolveRepoPrimaryFile(wsId);
      if (!refModule) return;

      const diff = await apiClient.getDualRepoDiff({
        reference_repo_id: refId,
        workspace_repo_id: wsId,
        reference_module: refModule,
        workspace_module: wsModule,
        model: selectedModel,
      });
      setDualRepoDiff(diff);
    } catch {
      // ignore
    } finally {
      setLoadingTab(false);
    }
  }, [isMock, referenceRepoId, resolveRepoPrimaryFile, selectedModel, setDualRepoDiff, workspaceRepoId]);

  const requestPatchProposal = useCallback(
    async (targetPath: string, suggestion: string, explicitWorkspaceRepoId?: string) => {
      const wsId = explicitWorkspaceRepoId ?? workspaceRepoId ?? (isMock ? "repo_ws_01" : null);
      if (!wsId) return;

      setCenterTab("patch_confirm");
      setPatchGuardError(null);
      setPatchConfirmResult(null);
      setLoadingTab(true);
      try {
        let existingContent: string | null = null;
        if (!isMock) {
          const cached = workbenchStore.getState().fileSliceCache[fileCacheKey(wsId, targetPath)];
          if (cached) {
            existingContent = cached.content;
          } else {
            const slice = await apiClient.readFileSlice(wsId, targetPath, 1, 200).catch(() => null);
            if (slice) {
              cacheFileSlice(slice);
              existingContent = slice.content;
            }
          }
        }
        const proposal = await apiClient.proposePatch({
          repo_id: wsId,
          target_path: targetPath,
          new_content: buildIncrementalPatchContent(targetPath, suggestion, existingContent),
          rationale: suggestion,
        });
        setActivePatchProposal(proposal);
      } catch (err) {
        setPatchGuardError(toErrorEnvelope(err, "仅允许对我的项目（workspace）发起补丁提案。"));
      } finally {
        setLoadingTab(false);
      }
    },
    [
      cacheFileSlice,
      isMock,
      setActivePatchProposal,
      setCenterTab,
      setPatchConfirmResult,
      setPatchGuardError,
      workspaceRepoId,
    ]
  );

  const testReferenceWriteGuard = useCallback(async () => {
    const refId = referenceRepoId ?? (isMock ? "repo_ref_01" : null);
    if (!refId) return;
    setPatchGuardError(null);
    const targetPath = isMock
      ? "langgraph/pregel/loop.py"
      : (await resolveRepoPrimaryFile(refId, "README.md")) ?? "README.md";
    try {
      await apiClient.proposePatch({
        repo_id: refId,
        target_path: targetPath,
        new_content: "# blocked write test\n",
        rationale: "验证参考仓严格只读门禁",
      });
    } catch (err) {
      setPatchGuardError(toErrorEnvelope(err, "参考仓严格只读。"));
    }
  }, [isMock, referenceRepoId, resolveRepoPrimaryFile, setPatchGuardError]);

  const confirmPatch = useCallback(
    async (proposalId: string, confirmToken: string) => {
      setPatchGuardError(null);
      try {
        const res = await apiClient.confirmPatch({
          proposal_id: proposalId,
          confirm_token: confirmToken,
          confirmed_by_user: true,
        });
        setPatchConfirmResult(res);
        // Refresh cached slice so source viewer immediately reflects disk update
        void apiClient
          .readFileSlice(res.repo_id, res.target_path, 1, 200)
          .then((slice) => cacheFileSlice(slice))
          .catch(() => {});
      } catch (err) {
        setPatchGuardError(toErrorEnvelope(err, "请重新生成 Unified Diff 提案后再确认。"));
      }
    },
    [cacheFileSlice, setPatchConfirmResult, setPatchGuardError]
  );

  const rejectPatch = useCallback(
    (_proposalId: string) => {
      setActivePatchProposal(null);
      setPatchConfirmResult(null);
    },
    [setActivePatchProposal, setPatchConfirmResult]
  );

  const handleJumpIde = useCallback(
    async (repoId: string, filePath: string, line: number, editor: "vscode" | "pycharm" = "vscode") => {
      try {
        const jump = await apiClient.getIdeJump(repoId, filePath, line, editor);
        setIdeJumpPreview(jump);
      } catch {
        // ignore
      }
    },
    [setIdeJumpPreview]
  );

  const triggerGuideStream = useCallback(
    async (question: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setSseEvents([]);
      setOpenuiBuffer("");
      setStreamError(null);
      setRendererErrors([]);
      setIsStreaming(true);

      try {
        for await (const evt of apiClient.streamGuide(
          {
            question,
            reference_repo_id: referenceRepoId || undefined,
            workspace_repo_id: workspaceRepoId || undefined,
            active_file: activeFile?.path || undefined,
            active_node_id: activeNodeId || undefined,
            model: selectedModel,
          },
          {
            signal: controller.signal,
            chunkDelayMs: 25,
          }
        )) {
          setSseEvents((prev) => [...prev, evt]);
          if (evt.event === "openui_delta") {
            setOpenuiBuffer((prev) => prev + evt.data.delta);
          } else if (evt.event === "error") {
            setStreamError(evt.data);
          }
        }
      } catch (err) {
        if ((err as DOMException)?.name === "AbortError") return;
        const env = toErrorEnvelope(err, "请检查后端 /api/guide/stream 或切回 Mock 模式。");
        setStreamError({
          code: env.error.code,
          message: env.error.message,
          trace_id: env.error.trace_id,
        });
      } finally {
        if (!controller.signal.aborted) {
          setIsStreaming(false);
        }
      }
    },
    [activeFile?.path, activeNodeId, referenceRepoId, selectedModel, workspaceRepoId]
  );

  const handleStopStream = useCallback(() => {
    abortRef.current?.abort();
    setIsStreaming(false);
  }, []);

  const handleSendPrompt = useCallback(
    (question: string) => {
      setPromptDraft("");
      void triggerGuideStream(question);
    },
    [triggerGuideStream]
  );

  // 统一 OpenUI onAction 分发到工作台核心能力
  const handleOpenUIAction = useCallback(
    (action: OpenUIAction) => {
      pushActionLog(action);

      switch (action.type) {
        case "select_node": {
          const targetRepo = activeRepoId ?? referenceRepoId ?? "repo_ref_01";
          setActiveNodeId(action.params.node_id);
          void openFileInCanvas(targetRepo, action.params.file_path, action.params.start_line, {
            nodeId: action.params.node_id,
            switchTab: true,
          });
          break;
        }
        case "open_source": {
          void openFileInCanvas(
            action.params.repo_id,
            action.params.file_path,
            action.params.start_line,
            { switchTab: true }
          );
          break;
        }
        case "run_step_trace": {
          void runStepTrace({
            repoId: action.params.repo_id,
            filePath: action.params.file_path,
            switchTab: true,
          });
          break;
        }
        case "open_diff_pair": {
          setCenterTab("dual_diff");
          void loadDualDiff();
          break;
        }
        case "request_patch_proposal": {
          void requestPatchProposal(
            action.params.target_path,
            action.params.suggestion,
            action.params.workspace_repo_id
          );
          break;
        }
        case "confirm_patch": {
          setCenterTab("patch_confirm");
          void confirmPatch(action.params.proposal_id, action.params.confirm_token);
          break;
        }
        case "reject_patch": {
          rejectPatch(action.params.proposal_id);
          break;
        }
        case "jump_ide": {
          void handleJumpIde(
            action.params.repo_id,
            action.params.file_path,
            action.params.line,
            action.params.editor ?? "vscode"
          );
          break;
        }
        case "ask_about_step": {
          void triggerGuideStream(
            `请详细解释 trace ${action.params.trace_id} 第 ${action.params.step_index} 步的变量变化原因`
          );
          break;
        }
        case "update_mastery": {
          const existing = memories.find((m) => m.node_id === action.params.node_id);
          void apiClient
            .upsertLearningMemory(action.params.repo_id, action.params.node_id, {
              module_title: existing?.module_title ?? action.params.node_id,
              one_liner: existing?.one_liner ?? "已通过 OpenUI 卡片更新掌握度",
              upstream: existing?.upstream ?? [],
              downstream: existing?.downstream ?? [],
              mastery: action.params.mastery,
            })
            .then(() => apiClient.getLearningMemory(action.params.repo_id))
            .then((res) => {
              setMemories(res.items);
              if (!isMock) {
                learningMemoryStore.replaceRepoItems(action.params.repo_id, res.items);
              }
            })
            .catch(() => {});
          break;
        }
        case "add_confusion": {
          const existing = memories.find((m) => m.node_id === action.params.node_id);
          const ensureAndAdd = async () => {
            try {
              await apiClient.addConfusion(action.params.repo_id, action.params.node_id, {
                question: action.params.question,
              });
            } catch (err) {
              if (err instanceof ApiClientError && err.status === 404) {
                await apiClient.upsertLearningMemory(action.params.repo_id, action.params.node_id, {
                  module_title: existing?.module_title ?? action.params.node_id,
                  one_liner: existing?.one_liner ?? "通过 OpenUI 卡片建档",
                  upstream: existing?.upstream ?? [],
                  downstream: existing?.downstream ?? [],
                  mastery: existing?.mastery ?? "confused",
                });
                await apiClient.addConfusion(action.params.repo_id, action.params.node_id, {
                  question: action.params.question,
                });
              } else {
                throw err;
              }
            }
            const res = await apiClient.getLearningMemory(action.params.repo_id);
            setMemories(res.items);
            if (!isMock) {
              learningMemoryStore.replaceRepoItems(action.params.repo_id, res.items);
            }
          };
          void ensureAndAdd().catch(() => {});
          break;
        }
      }
    },
    [
      activeRepoId,
      confirmPatch,
      handleJumpIde,
      loadDualDiff,
      memories,
      openFileInCanvas,
      pushActionLog,
      referenceRepoId,
      rejectPatch,
      requestPatchProposal,
      runStepTrace,
      setActiveNodeId,
      setCenterTab,
      triggerGuideStream,
    ]
  );

  // 启动与数据源切换时加载基础信息
  useEffect(() => {
    void loadBootstrap();
    return () => {
      abortRef.current?.abort();
    };
  }, [isMock, loadBootstrap]);

  // 活跃仓库或隐藏胶水切换时同步刷新左栏文件树、学习记忆与骨架图
  useEffect(() => {
    if (!activeRepoId) return;
    void loadRepoWorkspaceData(activeRepoId, hideGlueFiles);
  }, [activeRepoId, hideGlueFiles, isMock, loadRepoWorkspaceData]);

  // 仓内搜索
  useEffect(() => {
    if (!activeRepoId || !fileSearchQuery.trim()) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      void apiClient
        .searchRepo(activeRepoId, fileSearchQuery.trim())
        .then((res) => {
          if (!cancelled) setSearchResults(res.matches);
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeRepoId, fileSearchQuery]);

  // 首次进入 Mock 模式时自动流式渲染一次 OpenUI 导读
  const initialStreamTriggeredRef = useRef(false);
  useEffect(() => {
    if (isMock && referenceRepoId && !initialStreamTriggeredRef.current) {
      initialStreamTriggeredRef.current = true;
      void triggerGuideStream("拆解当前参考仓骨架主链路与极简心智模型");
    }
  }, [isMock, referenceRepoId, triggerGuideStream]);

  // 中栏切 Tab 时按需加载数据，但保留已有状态不清空
  const handleCenterTabChange = useCallback(
    (nextTab: CenterTabId) => {
      setCenterTab(nextTab);
      if (nextTab === "step_playback" && !stepTrace) {
        void runStepTrace({ simulated: false, switchTab: false });
      } else if (nextTab === "dual_diff" && !dualRepoDiff) {
        void loadDualDiff();
      } else if (nextTab === "patch_confirm" && !activePatchProposal && workspaceRepoId && isMock) {
        void apiClient
          .proposePatch({
            repo_id: workspaceRepoId,
            target_path: "src/runtime/scheduler.ts",
            new_content: "// staged writes + maxSteps guard",
            rationale: "对齐参考仓超步屏障提交与步数硬停",
          })
          .then((proposal) => setActivePatchProposal(proposal))
          .catch(() => {});
      }
    },
    [
      activePatchProposal,
      dualRepoDiff,
      isMock,
      loadDualDiff,
      runStepTrace,
      setActivePatchProposal,
      setCenterTab,
      stepTrace,
      workspaceRepoId,
    ]
  );

  const handleMountRepo = useCallback(
    async (req: MountRepoRequest) => {
      const mounted = await apiClient.mountRepo(req);
      addMountedRepo(mounted);
    },
    [addMountedRepo]
  );

  const handleLocateIdeContext = useCallback(
    (evt: IdeContextEvent) => {
      const matched = repos.find((r) => r.repo_id === evt.repo_id);
      if (matched) {
        setActiveRepoRole(matched.role);
      }
      void openFileInCanvas(evt.repo_id, evt.relative_path, evt.line, {
        endLine: evt.end_line ?? undefined,
        switchTab: true,
      });
    },
    [openFileInCanvas, repos, setActiveRepoRole]
  );

  const currentFileSlice = useMemo(() => {
    if (!activeFile) return null;
    return fileSliceCache[fileCacheKey(activeFile.repo_id, activeFile.path)] ?? null;
  }, [activeFile, fileSliceCache]);

  const currentArchitectureMap = useMemo(() => {
    if (!activeRepoId) return null;
    return architectureMapByRepo[activeRepoId] ?? null;
  }, [activeRepoId, architectureMapByRepo]);

  const currentMentalModel = useMemo(() => {
    if (!activeFile) return null;
    return mentalModelByKey[fileCacheKey(activeFile.repo_id, activeFile.path)] ?? null;
  }, [activeFile, mentalModelByKey]);

  return (
    <WorkbenchLayout
      leftCollapsed={leftCollapsed}
      rightCollapsed={rightCollapsed}
      rightPanelWidth={rightPanelWidth}
      onRightPanelWidthChange={setRightPanelWidth}
      topBar={
        <TopBar
          repos={repos}
          referenceRepoId={referenceRepoId}
          workspaceRepoId={workspaceRepoId}
          activeRepoRole={activeRepoRole}
          selectedModel={selectedModel}
          dataSourceMode={mode}
          apiBaseUrl={apiBaseUrl}
          health={health}
          latestIdeContext={latestIdeContext}
          ideJumpPreview={ideJumpPreview}
          leftCollapsed={leftCollapsed}
          rightCollapsed={rightCollapsed}
          loadingBootstrap={loadingBootstrap}
          bootstrapCompleted={bootstrapCompleted}
          onSelectReferenceRepo={setReferenceRepoId}
          onSelectWorkspaceRepo={setWorkspaceRepoId}
          onSetActiveRepoRole={setActiveRepoRole}
          onMountRepo={handleMountRepo}
          onSelectModel={setSelectedModel}
          onToggleDataSourceMode={toggleMode}
          onRefresh={() => void loadBootstrap()}
          onLocateIdeContext={handleLocateIdeContext}
          onOpenGuideEntry={(_evt, prompt) => void triggerGuideStream(prompt)}
          onToggleLeft={toggleLeftCollapsed}
          onToggleRight={toggleRightCollapsed}
        />
      }
      leftSidebar={
        <LeftSidebar
          activeRepo={activeRepo}
          activeRepoRole={activeRepoRole}
          hasWorkspaceRepo={Boolean(workspaceRepoId)}
          leftTab={leftTab}
          hideGlue={hideGlueFiles}
          hiddenGlueCount={hiddenGlueCount}
          searchQuery={fileSearchQuery}
          searchResults={searchResults}
          searching={searching}
          fileTree={fileTree}
          loadingTree={loadingTree}
          activeFilePath={activeFile?.repo_id === activeRepoId ? activeFile.path : null}
          memories={memories}
          memoryFilter={memoryMasteryFilter}
          loadingMemories={loadingMemories}
          onSwitchRepoRole={setActiveRepoRole}
          onTabChange={setLeftTab}
          onToggleHideGlue={toggleHideGlueFiles}
          onSearchQueryChange={setFileSearchQuery}
          onSelectFile={(path, line = 1) => {
            if (!activeRepoId) return;
            void openFileInCanvas(activeRepoId, path, line, { switchTab: true });
          }}
          onMemoryFilterChange={setMemoryMasteryFilter}
          onSelectMemory={(item) => {
            setActiveNodeId(item.node_id);
            const matchedNode = currentArchitectureMap?.nodes.find((n) => n.id === item.node_id);
            const targetFile = item.file_path ?? matchedNode?.file_path;
            const targetLine = matchedNode?.start_line ?? 1;
            if (targetFile) {
              void openFileInCanvas(item.repo_id, targetFile, targetLine, {
                nodeId: item.node_id,
                switchTab: true,
              });
            }
          }}
          slots={leftSlots}
        />
      }
      centerCanvas={
        <>
          {bootstrapError && (
            <div
              data-testid="bootstrap-error-banner"
              style={{
                padding: "8px 12px",
                background: "var(--status-danger-bg)",
                borderBottom: "1px solid var(--status-danger-border)",
                color: "#fecaca",
                fontSize: 12,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span>
                <strong className="mono">{bootstrapError.error.code}</strong>：
                {bootstrapError.error.message}（{bootstrapError.error.hint}）
              </span>
              {!isMock && (
                <button
                  type="button"
                  className="wb-btn wb-btn--warning"
                  style={{ padding: "3px 8px", fontSize: 11 }}
                  onClick={() => toggleMode()}
                >
                  切回 Mock 模式
                </button>
              )}
            </div>
          )}
          <CenterCanvas
            activeTab={centerTab}
            activeRepo={activeRepo}
            referenceRepo={referenceRepo}
            workspaceRepo={workspaceRepo}
            activeFile={activeFile}
            activeNodeId={activeNodeId}
            fileSlice={currentFileSlice}
            architectureMap={currentArchitectureMap}
            mentalModel={currentMentalModel}
            missingModelKey={missingModelKey}
            stepTrace={stepTrace}
            dualRepoDiff={dualRepoDiff}
            patchProposal={activePatchProposal}
            patchGuardError={patchGuardError}
            patchConfirmResult={patchConfirmResult}
            loadingTab={loadingTab}
            tabScrollTop={tabScrollTops[centerTab]}
            onTabChange={handleCenterTabChange}
            onScrollTopChange={setTabScrollTop}
            onSelectNode={(nodeId, filePath, startLine) => {
              const targetRepo = activeRepoId ?? referenceRepoId ?? "repo_ref_01";
              setActiveNodeId(nodeId);
              void openFileInCanvas(targetRepo, filePath, startLine, {
                nodeId,
                switchTab: true,
              });
            }}
            onOpenSource={(repoId, filePath, startLine) => {
              void openFileInCanvas(repoId, filePath, startLine, { switchTab: true });
            }}
            onRunStepTrace={(opts) => void runStepTrace({ simulated: opts?.simulated, switchTab: true })}
            onRequestPatchProposal={(targetPath, suggestion) =>
              void requestPatchProposal(targetPath, suggestion)
            }
            onTestReferenceWriteGuard={() => void testReferenceWriteGuard()}
            onConfirmPatch={(pid, token) => void confirmPatch(pid, token)}
            onRejectPatch={rejectPatch}
            onJumpIde={(repoId, filePath, line) => void handleJumpIde(repoId, filePath, line)}
            slots={centerSlots}
          />
        </>
      }
      rightPanel={
        <RightGuidePanel
          selectedModel={selectedModel}
          activeRepo={activeRepo}
          activeFilePath={activeFile?.path ?? null}
          sseEvents={sseEvents}
          openuiBuffer={openuiBuffer}
          isStreaming={isStreaming}
          streamError={streamError}
          rendererErrors={rendererErrors}
          actionLog={actionLog}
          promptDraft={promptDraft}
          onPromptDraftChange={setPromptDraft}
          onSendPrompt={handleSendPrompt}
          onStopStream={handleStopStream}
          onClearActionLog={clearActionLog}
          onOpenUIAction={handleOpenUIAction}
          onRendererErrors={setRendererErrors}
        />
      }
    />
  );
}
