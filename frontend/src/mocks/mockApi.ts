import type {
  ArchitectureMapData,
  ArchitectureMapRequest,
  ConfusionNote,
  CreateConfusionRequest,
  DualRepoDiffData,
  DualRepoDiffRequest,
  ErrorEnvelope,
  FileSliceResponse,
  FileTreeNode,
  FileTreeResponse,
  HealthResponse,
  IdeContextAcceptedResponse,
  IdeContextEvent,
  IdeContextLatestResponse,
  IdeContextRequest,
  IdeJumpResponse,
  LearningMemoryItem,
  LearningMemoryListResponse,
  LearningMemoryUpsert,
  MasteryStatus,
  MentalModelCardData,
  MentalModelRequest,
  MountRepoRequest,
  PatchConfirmRequest,
  PatchConfirmResponse,
  PatchProposal,
  PatchProposeRequest,
  RepoInfo,
  RepoListResponse,
  SearchMatch,
  SearchResponse,
  StepTrace,
  StepTraceRequest,
  TraceRecord,
  UnmountRepoResponse,
  UpdateConfusionRequest,
} from "../contracts/types";
import {
  MOCK_ARCHITECTURE_MAP,
  MOCK_DUAL_REPO_DIFF,
  MOCK_FILES,
  MOCK_FILE_TREES,
  MOCK_HEALTH,
  MOCK_IDE_CONTEXT,
  MOCK_LEARNING_MEMORIES,
  MOCK_MENTAL_MODEL,
  MOCK_PATCH_PROPOSAL,
  MOCK_REPOS,
  MOCK_STEP_TRACE_REAL,
  MOCK_STEP_TRACE_SIMULATED,
  MOCK_TRACE_RECORD,
} from "./fixtures";

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly envelope: ErrorEnvelope;

  constructor(status: number, envelope: ErrorEnvelope) {
    super(envelope.error.message);
    this.name = "ApiClientError";
    this.status = status;
    this.envelope = envelope;
  }
}

function makeError(
  status: number,
  code: string,
  message: string,
  hint: string,
  details?: Record<string, unknown>
): ApiClientError {
  return new ApiClientError(status, {
    error: {
      code,
      message,
      hint,
      trace_id: `tr_mock_${Date.now()}`,
      details,
    },
  });
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const SENSITIVE_PATTERNS = [/(^|\/)\.env(\.|$)/i, /\.pem$/i, /\.key$/i, /id_rsa/i, /credentials/i];

function assertSafeRelativePath(path: string): void {
  if (path.startsWith("/") || path.includes("..")) {
    throw makeError(
      403,
      "PATH_OUT_OF_BOUNDS",
      `拒绝越界路径访问: ${path}`,
      "仅允许访问已挂载仓库内的相对路径，禁止使用 .. 或仓外绝对路径。"
    );
  }
  if (SENSITIVE_PATTERNS.some((re) => re.test(path))) {
    throw makeError(
      403,
      "SENSITIVE_FILE_BLOCKED",
      `已拦截敏感文件读取请求: ${path}`,
      "PathGuard 禁止读取 .env、私钥或凭据文件。"
    );
  }
}

function filterTreeNodes(nodes: FileTreeNode[], hideGlue: boolean, maxDepth: number, depth = 1): FileTreeNode[] {
  if (depth > maxDepth) return [];
  const result: FileTreeNode[] = [];
  for (const node of nodes) {
    if (hideGlue && node.is_glue) continue;
    if (node.kind === "dir") {
      result.push({
        ...node,
        children: node.children ? filterTreeNodes(node.children, hideGlue, maxDepth, depth + 1) : [],
      });
    } else {
      result.push({ ...node });
    }
  }
  return result;
}

interface MockProposalState {
  proposal: PatchProposal;
  newContent: string;
  consumed: boolean;
}

class MockApiStore {
  repos: RepoInfo[] = clone(MOCK_REPOS);
  memories: Record<string, LearningMemoryItem[]> = clone(MOCK_LEARNING_MEMORIES);
  proposals: Map<string, MockProposalState> = new Map([
    [
      MOCK_PATCH_PROPOSAL.proposal_id,
      {
        proposal: clone(MOCK_PATCH_PROPOSAL),
        newContent: MOCK_FILES.repo_ws_01["src/runtime/scheduler.ts"].content,
        consumed: false,
      },
    ],
  ]);
  latestIdeContext: IdeContextEvent | null = clone(MOCK_IDE_CONTEXT);

  reset(): void {
    this.repos = clone(MOCK_REPOS);
    this.memories = clone(MOCK_LEARNING_MEMORIES);
    this.proposals = new Map([
      [
        MOCK_PATCH_PROPOSAL.proposal_id,
        {
          proposal: clone(MOCK_PATCH_PROPOSAL),
          newContent: MOCK_FILES.repo_ws_01["src/runtime/scheduler.ts"].content,
          consumed: false,
        },
      ],
    ]);
    this.latestIdeContext = clone(MOCK_IDE_CONTEXT);
  }
}

const store = new MockApiStore();

async function delay(ms = 80): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export const mockApi = {
  reset(): void {
    store.reset();
  },

  async getHealth(): Promise<HealthResponse> {
    await delay(40);
    return clone(MOCK_HEALTH);
  },

  async listRepos(): Promise<RepoListResponse> {
    await delay(50);
    return { items: clone(store.repos) };
  },

  async mountRepo(req: MountRepoRequest): Promise<RepoInfo> {
    await delay(80);
    if (!req.name.trim() || !req.root_path.trim()) {
      throw makeError(400, "INVALID_ARGUMENT", "仓库名称与 root_path 不能为空。", "请填写有效的本地仓库目录。");
    }
    const repo: RepoInfo = {
      repo_id: `repo_${req.role === "reference" ? "ref" : "ws"}_${String(store.repos.length + 1).padStart(2, "0")}`,
      name: req.name.trim(),
      root_path: req.root_path.trim(),
      role: req.role,
      language_hint: req.language_hint ?? "mixed",
      mounted_at: new Date().toISOString(),
      file_count: 12,
    };
    store.repos.push(repo);
    store.memories[repo.repo_id] = [];
    return clone(repo);
  },

  async unmountRepo(repoId: string): Promise<UnmountRepoResponse> {
    await delay(50);
    const idx = store.repos.findIndex((r) => r.repo_id === repoId);
    if (idx === -1) {
      throw makeError(404, "REPO_NOT_FOUND", `未找到仓库 ${repoId}`, "请先查看已挂载仓库列表。");
    }
    store.repos.splice(idx, 1);
    return { removed: true, repo_id: repoId };
  },

  async getFileTree(repoId: string, options?: { hide_glue?: boolean; max_depth?: number }): Promise<FileTreeResponse> {
    await delay(60);
    const repo = store.repos.find((r) => r.repo_id === repoId);
    if (!repo) {
      throw makeError(404, "REPO_NOT_FOUND", `未找到仓库 ${repoId}`, "请检查 repo_id 是否已挂载。");
    }
    const hideGlue = options?.hide_glue ?? true;
    const maxDepth = options?.max_depth ?? 5;
    const raw = MOCK_FILE_TREES[repoId] ?? { hidden_glue_count: 0, nodes: [] };
    return {
      repo_id: repoId,
      hidden_glue_count: hideGlue ? raw.hidden_glue_count : 0,
      nodes: filterTreeNodes(clone(raw.nodes), hideGlue, maxDepth),
    };
  },

  async readFileSlice(
    repoId: string,
    path: string,
    startLine = 1,
    endLine = 200
  ): Promise<FileSliceResponse> {
    await delay(60);
    assertSafeRelativePath(path);
    const repoFiles = MOCK_FILES[repoId];
    const file = repoFiles?.[path];
    if (!file) {
      throw makeError(404, "FILE_NOT_FOUND", `文件不存在: ${path}`, "请从文件树中选择有效源码路径。");
    }
    const lines = file.content.split("\n");
    const safeStart = Math.max(1, startLine);
    const maxAllowedEnd = Math.min(lines.length, safeStart + 199);
    const safeEnd = Math.min(Math.max(safeStart, endLine), maxAllowedEnd);
    const sliced = lines.slice(safeStart - 1, safeEnd).join("\n");
    return {
      ...clone(file),
      start_line: safeStart,
      end_line: safeEnd,
      content: sliced,
      truncated: endLine - startLine + 1 > 200,
    };
  },

  async searchRepo(repoId: string, query: string, limit = 30): Promise<SearchResponse> {
    await delay(70);
    const repoFiles = MOCK_FILES[repoId] ?? {};
    const q = query.trim().toLowerCase();
    const matches: SearchMatch[] = [];
    if (q) {
      for (const [path, file] of Object.entries(repoFiles)) {
        const lines = file.content.split("\n");
        lines.forEach((lineText, idx) => {
          if (matches.length < limit && lineText.toLowerCase().includes(q)) {
            matches.push({
              path,
              line: idx + 1,
              snippet: lineText.trim(),
            });
          }
        });
      }
    }
    return { repo_id: repoId, query, matches };
  },

  async getArchitectureMap(repoId: string, _req?: ArchitectureMapRequest): Promise<ArchitectureMapData> {
    await delay(90);
    const map = clone(MOCK_ARCHITECTURE_MAP);
    map.repo_id = repoId;
    const memories = store.memories[repoId] ?? [];
    const masteryByNode = new Map(memories.map((m) => [m.node_id, m.mastery]));
    map.nodes = map.nodes.map((node) => ({
      ...node,
      mastery: masteryByNode.get(node.id) ?? node.mastery,
    }));
    return map;
  },

  async getMentalModel(req: MentalModelRequest): Promise<MentalModelCardData> {
    await delay(100);
    assertSafeRelativePath(req.path);
    const data = clone(MOCK_MENTAL_MODEL);
    data.source_ref = {
      repo_id: req.repo_id,
      file_path: req.path,
      start_line: req.start_line,
      end_line: req.end_line,
    };
    return data;
  },

  async getDualRepoDiff(req: DualRepoDiffRequest): Promise<DualRepoDiffData> {
    await delay(110);
    const diff = clone(MOCK_DUAL_REPO_DIFF);
    diff.reference_repo_id = req.reference_repo_id;
    diff.workspace_repo_id = req.workspace_repo_id;
    return diff;
  },

  async runStepTrace(req: StepTraceRequest & { force_simulated?: boolean }): Promise<StepTrace> {
    await delay(120);
    assertSafeRelativePath(req.path);
    if (req.force_simulated || req.path.includes("checkpoint")) {
      return clone(MOCK_STEP_TRACE_SIMULATED);
    }
    return clone(MOCK_STEP_TRACE_REAL);
  },

  async proposePatch(req: PatchProposeRequest): Promise<PatchProposal> {
    await delay(90);
    assertSafeRelativePath(req.target_path);
    const repo = store.repos.find((r) => r.repo_id === req.repo_id);
    if (!repo) {
      throw makeError(404, "REPO_NOT_FOUND", `未找到仓库 ${req.repo_id}`, "请先挂载目标仓库。");
    }
    if (repo.role === "reference") {
      throw makeError(
        403,
        "REFERENCE_REPO_READONLY",
        "参考仓为严格只读，禁止任何写入操作。",
        "请将目标仓库切换为 role=workspace 的「我的项目」后再生成补丁提案。"
      );
    }
    const proposal: PatchProposal = {
      ...clone(MOCK_PATCH_PROPOSAL),
      proposal_id: `prop_mock_${Date.now()}`,
      repo_id: req.repo_id,
      target_path: req.target_path,
      confirm_token: `cfm_mock_${Math.random().toString(16).slice(2, 14)}`,
      expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      risk_summary: req.risk_summary || req.rationale || MOCK_PATCH_PROPOSAL.risk_summary,
    };
    store.proposals.set(proposal.proposal_id, {
      proposal: clone(proposal),
      newContent: req.new_content,
      consumed: false,
    });
    return proposal;
  },

  async confirmPatch(req: PatchConfirmRequest): Promise<PatchConfirmResponse> {
    await delay(90);
    if (!req.confirm_token) {
      throw makeError(403, "CONFIRM_TOKEN_REQUIRED", "缺少确认 Token，拒绝写入。", "必须由用户点击确认卡片触发。");
    }
    if (req.confirmed_by_user !== true) {
      throw makeError(403, "INVALID_ARGUMENT", "必须显式传入 confirmed_by_user=true。", "请通过确认卡片显式确认。");
    }
    const entry = store.proposals.get(req.proposal_id);
    if (!entry || entry.consumed || entry.proposal.confirm_token !== req.confirm_token) {
      throw makeError(
        403,
        "CONFIRM_TOKEN_INVALID",
        "确认令牌不存在、已使用或与 proposal_id 不匹配。",
        "请重新生成 Unified Diff 提案后再确认。"
      );
    }
    entry.consumed = true;
    return {
      applied: true,
      repo_id: entry.proposal.repo_id,
      target_path: entry.proposal.target_path,
      new_sha256: "f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a39281706f5e4d3c2b1a0",
      trace_id: `tr_mock_patch_${Date.now()}`,
    };
  },

  async getLearningMemory(
    repoId: string,
    filters?: { mastery?: MasteryStatus; q?: string }
  ): Promise<LearningMemoryListResponse> {
    await delay(50);
    let items = clone(store.memories[repoId] ?? []);
    if (filters?.mastery) {
      items = items.filter((item) => item.mastery === filters.mastery);
    }
    if (filters?.q?.trim()) {
      const q = filters.q.trim().toLowerCase();
      items = items.filter(
        (item) =>
          item.module_title.toLowerCase().includes(q) ||
          item.one_liner.toLowerCase().includes(q) ||
          item.confusions.some((c) => c.question.toLowerCase().includes(q))
      );
    }
    return { repo_id: repoId, items };
  },

  async upsertLearningMemory(
    repoId: string,
    nodeId: string,
    payload: LearningMemoryUpsert
  ): Promise<LearningMemoryItem> {
    await delay(60);
    if (!store.memories[repoId]) {
      store.memories[repoId] = [];
    }
    const list = store.memories[repoId];
    const existing = list.find((m) => m.node_id === nodeId);
    const now = new Date().toISOString();
    if (existing) {
      existing.module_title = payload.module_title;
      existing.file_path = payload.file_path ?? existing.file_path;
      existing.one_liner = payload.one_liner;
      existing.upstream = [...payload.upstream];
      existing.downstream = [...payload.downstream];
      existing.mastery = payload.mastery;
      existing.updated_at = now;
      return clone(existing);
    }
    const created: LearningMemoryItem = {
      repo_id: repoId,
      node_id: nodeId,
      module_title: payload.module_title,
      file_path: payload.file_path,
      one_liner: payload.one_liner,
      upstream: [...payload.upstream],
      downstream: [...payload.downstream],
      mastery: payload.mastery,
      confusions: [],
      updated_at: now,
    };
    list.push(created);
    return clone(created);
  },

  async addConfusion(
    repoId: string,
    nodeId: string,
    payload: CreateConfusionRequest
  ): Promise<ConfusionNote> {
    await delay(60);
    const list = store.memories[repoId] ?? [];
    const item = list.find((m) => m.node_id === nodeId);
    if (!item) {
      throw makeError(404, "MEMORY_NOT_FOUND", `未找到节点记忆 ${nodeId}`, "请先为该节点保存学习记忆。");
    }
    const note: ConfusionNote = {
      id: `conf_mock_${Date.now()}`,
      question: payload.question,
      line_range: payload.line_range ?? null,
      resolved: payload.resolved ?? false,
      answer: null,
      created_at: new Date().toISOString(),
    };
    item.confusions.push(note);
    item.updated_at = new Date().toISOString();
    return clone(note);
  },

  async updateConfusion(
    repoId: string,
    confusionId: string,
    payload: UpdateConfusionRequest
  ): Promise<ConfusionNote> {
    await delay(60);
    const list = store.memories[repoId] ?? [];
    for (const item of list) {
      const target = item.confusions.find((c) => c.id === confusionId);
      if (target) {
        if (payload.resolved !== undefined) target.resolved = payload.resolved;
        if (payload.answer !== undefined) target.answer = payload.answer;
        item.updated_at = new Date().toISOString();
        return clone(target);
      }
    }
    throw makeError(404, "MEMORY_NOT_FOUND", `未找到困惑记录 ${confusionId}`, "请刷新记忆列表后重试。");
  },

  async postIdeContext(req: IdeContextRequest): Promise<IdeContextAcceptedResponse> {
    await delay(50);
    const matchedRepo = store.repos.find((r) => req.file_path.startsWith(r.root_path));
    if (!matchedRepo) {
      throw makeError(
        403,
        "PATH_OUT_OF_BOUNDS",
        `IDE 上下文路径不属于任何已挂载仓库: ${req.file_path}`,
        "请确认该文件位于已挂载的参考仓或我的项目根目录内。"
      );
    }
    const relativePath = req.file_path.slice(matchedRepo.root_path.length).replace(/^\/+/, "");
    store.latestIdeContext = {
      event_id: `ide_evt_${Date.now()}`,
      editor: req.editor,
      repo_id: matchedRepo.repo_id,
      relative_path: relativePath,
      file_path: req.file_path,
      line: req.line,
      end_line: req.end_line ?? null,
      selection: req.selection ?? null,
      received_at: new Date().toISOString(),
    };
    return {
      accepted: true,
      repo_id: matchedRepo.repo_id,
      relative_path: relativePath,
      line: req.line,
      end_line: req.end_line ?? null,
    };
  },

  async getLatestIdeContext(): Promise<IdeContextLatestResponse> {
    await delay(40);
    return { event: clone(store.latestIdeContext) };
  },

  async getIdeJump(
    repoId: string,
    path: string,
    line = 1,
    editor: "vscode" | "pycharm" = "vscode"
  ): Promise<IdeJumpResponse> {
    await delay(40);
    assertSafeRelativePath(path);
    const repo = store.repos.find((r) => r.repo_id === repoId);
    if (!repo) {
      throw makeError(404, "REPO_NOT_FOUND", `未找到仓库 ${repoId}`, "请先挂载仓库。");
    }
    const absPath = `${repo.root_path.replace(/\/+$/, "")}/${path}`;
    if (editor === "pycharm") {
      return {
        editor: "pycharm",
        uri: `pycharm://open?file=${encodeURIComponent(absPath)}&line=${line}`,
        cli_command: `charm --line ${line} "${absPath}"`,
      };
    }
    return {
      editor: "vscode",
      uri: `vscode://file/${absPath.replace(/^\/+/, "")}:${line}:1`,
      cli_command: `code -g "${absPath}:${line}"`,
    };
  },

  async getTrace(traceId: string): Promise<TraceRecord> {
    await delay(50);
    return {
      ...clone(MOCK_TRACE_RECORD),
      trace_id: traceId,
    };
  },
};
