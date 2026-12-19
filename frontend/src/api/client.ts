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
  GuideStreamEvent,
  GuideStreamRequest,
  HealthResponse,
  IdeContextAcceptedResponse,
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
  SearchResponse,
  StepTrace,
  StepTraceRequest,
  TraceRecord,
  UnmountRepoResponse,
  UpdateConfusionRequest,
} from "../contracts/types";
import { ApiClientError, mockApi } from "../mocks/mockApi";
import { streamMockGuide, type MockSseOptions } from "../mocks/mockSse";
import { getApiBaseUrl, isMockMode } from "./mode";

async function liveRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${getApiBaseUrl()}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    throw new ApiClientError(0, {
      error: {
        code: "NETWORK_UNREACHABLE",
        message: `无法连接后端服务 (${getApiBaseUrl()})`,
        hint: `请确认本地 FastAPI 后端已启动在 ${getApiBaseUrl()}，或切回顶部「Mock 模式」进行离线验证。`,
        trace_id: `tr_client_${Date.now()}`,
        details: { cause: err instanceof Error ? err.message : String(err) },
      },
    });
  }

  if (!response.ok) {
    let envelope: ErrorEnvelope | null = null;
    try {
      const parsed = (await response.json()) as Partial<ErrorEnvelope>;
      if (parsed && parsed.error && typeof parsed.error.code === "string") {
        envelope = parsed as ErrorEnvelope;
      }
    } catch {
      // ignore parse errors
    }
    throw new ApiClientError(
      response.status,
      envelope ?? {
        error: {
          code: `HTTP_${response.status}`,
          message: `请求失败 (${response.status} ${response.statusText})`,
          hint: "请检查后端日志或请求参数。",
          trace_id: `tr_http_${Date.now()}`,
        },
      }
    );
  }

  return (await response.json()) as T;
}

function normalizeFileTreeNode(raw: Record<string, unknown>): FileTreeNode {
  const rawKind = raw.kind;
  const rawType = raw.type;
  const kind: "dir" | "file" =
    rawKind === "dir" || rawType === "directory" ? "dir" : "file";
  const children = Array.isArray(raw.children)
    ? raw.children
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
        .map(normalizeFileTreeNode)
    : undefined;
  return {
    path: typeof raw.path === "string" ? raw.path : "",
    name: typeof raw.name === "string" ? raw.name : "",
    kind,
    language: typeof raw.language === "string" ? raw.language : null,
    is_glue: typeof raw.is_glue === "boolean" ? raw.is_glue : undefined,
    ...(children ? { children } : {}),
  };
}

function parseSseFrame(frame: string): GuideStreamEvent | null {
  const lines = frame.split(/\r?\n/);
  let eventName = "";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("event:")) {
      eventName = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trim());
    }
  }

  if (!eventName || dataLines.length === 0) return null;
  const rawJson = dataLines.join("\n");
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  return { event: eventName, data: parsed } as GuideStreamEvent;
}

async function* parseSseStream(
  response: Response
): AsyncGenerator<GuideStreamEvent, void, unknown> {
  if (!response.body) {
    throw new ApiClientError(502, {
      error: {
        code: "LLM_UPSTREAM_ERROR",
        message: "SSE 响应流为空。",
        hint: "请检查后端 /api/guide/stream 是否返回 text/event-stream。",
        trace_id: `tr_sse_${Date.now()}`,
      },
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        const parsed = parseSseFrame(frame);
        if (parsed) yield parsed;
      }
    }
    if (buffer.trim()) {
      const parsed = parseSseFrame(buffer);
      if (parsed) yield parsed;
    }
  } finally {
    reader.releaseLock();
  }
}

export const apiClient = {
  async getHealth(): Promise<HealthResponse> {
    if (isMockMode()) return mockApi.getHealth();
    return liveRequest<HealthResponse>("/api/health");
  },

  async listRepos(): Promise<RepoListResponse> {
    if (isMockMode()) return mockApi.listRepos();
    return liveRequest<RepoListResponse>("/api/repos");
  },

  async mountRepo(req: MountRepoRequest): Promise<RepoInfo> {
    if (isMockMode()) return mockApi.mountRepo(req);
    return liveRequest<RepoInfo>("/api/repos/mount", {
      method: "POST",
      body: JSON.stringify(req),
    });
  },

  async unmountRepo(repoId: string): Promise<UnmountRepoResponse> {
    if (isMockMode()) return mockApi.unmountRepo(repoId);
    return liveRequest<UnmountRepoResponse>(`/api/repos/${encodeURIComponent(repoId)}`, {
      method: "DELETE",
    });
  },

  async getFileTree(
    repoId: string,
    options?: { hide_glue?: boolean; max_depth?: number }
  ): Promise<FileTreeResponse> {
    if (isMockMode()) return mockApi.getFileTree(repoId, options);
    const params = new URLSearchParams();
    if (options?.hide_glue !== undefined) params.set("hide_glue", String(options.hide_glue));
    if (options?.max_depth !== undefined) params.set("max_depth", String(options.max_depth));
    const qs = params.toString();
    const raw = await liveRequest<{
      repo_id: string;
      hidden_glue_count?: number;
      nodes: Array<Record<string, unknown>>;
    }>(`/api/repos/${encodeURIComponent(repoId)}/tree${qs ? `?${qs}` : ""}`);
    return {
      repo_id: raw.repo_id,
      hidden_glue_count: raw.hidden_glue_count ?? 0,
      nodes: Array.isArray(raw.nodes) ? raw.nodes.map(normalizeFileTreeNode) : [],
    };
  },

  async readFileSlice(
    repoId: string,
    path: string,
    startLine = 1,
    endLine = 200
  ): Promise<FileSliceResponse> {
    if (isMockMode()) return mockApi.readFileSlice(repoId, path, startLine, endLine);
    const params = new URLSearchParams({
      path,
      start_line: String(startLine),
      end_line: String(endLine),
    });
    return liveRequest<FileSliceResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/file?${params.toString()}`
    );
  },

  async searchRepo(repoId: string, query: string, limit = 30): Promise<SearchResponse> {
    if (isMockMode()) return mockApi.searchRepo(repoId, query, limit);
    const params = new URLSearchParams({ q: query, limit: String(limit) });
    return liveRequest<SearchResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/search?${params.toString()}`
    );
  },

  async getArchitectureMap(
    repoId: string,
    req?: ArchitectureMapRequest
  ): Promise<ArchitectureMapData> {
    if (isMockMode()) return mockApi.getArchitectureMap(repoId, req);
    return liveRequest<ArchitectureMapData>(
      `/api/repos/${encodeURIComponent(repoId)}/architecture-map`,
      {
        method: "POST",
        body: JSON.stringify(req ?? {}),
      }
    );
  },

  async getMentalModel(req: MentalModelRequest): Promise<MentalModelCardData> {
    if (isMockMode()) return mockApi.getMentalModel(req);
    return liveRequest<MentalModelCardData>("/api/analysis/mental-model", {
      method: "POST",
      body: JSON.stringify(req),
    });
  },

  async getDualRepoDiff(req: DualRepoDiffRequest): Promise<DualRepoDiffData> {
    if (isMockMode()) return mockApi.getDualRepoDiff(req);
    return liveRequest<DualRepoDiffData>("/api/analysis/dual-diff", {
      method: "POST",
      body: JSON.stringify(req),
    });
  },

  async runStepTrace(
    req: StepTraceRequest & { force_simulated?: boolean }
  ): Promise<StepTrace> {
    if (isMockMode()) return mockApi.runStepTrace(req);
    const payload: Record<string, unknown> = {
      repo_id: req.repo_id,
      path: req.path,
      language: req.language,
    };
    if (req.entry_symbol) payload.entry_symbol = req.entry_symbol;
    if (req.snippet !== undefined) payload.snippet = req.snippet;
    if (req.start_line !== undefined) payload.start_line = req.start_line;
    if (req.end_line !== undefined) payload.end_line = req.end_line;
    if (req.input_args !== undefined) payload.input_args = req.input_args;
    if (req.timeout_sec !== undefined) payload.timeout_sec = req.timeout_sec;
    if (req.max_steps !== undefined) payload.max_steps = req.max_steps;
    if (req.allow_sim_fallback !== undefined) {
      payload.allow_sim_fallback = req.allow_sim_fallback;
    }
    if (req.force_simulated !== undefined) {
      payload.force_simulated = req.force_simulated;
    }
    if (req.model) payload.model = req.model;
    return liveRequest<StepTrace>("/api/sandbox/trace", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async proposePatch(req: PatchProposeRequest): Promise<PatchProposal> {
    if (isMockMode()) return mockApi.proposePatch(req);
    return liveRequest<PatchProposal>("/api/patches/propose", {
      method: "POST",
      body: JSON.stringify(req),
    });
  },

  async confirmPatch(req: PatchConfirmRequest): Promise<PatchConfirmResponse> {
    if (isMockMode()) return mockApi.confirmPatch(req);
    return liveRequest<PatchConfirmResponse>("/api/patches/confirm", {
      method: "POST",
      body: JSON.stringify(req),
    });
  },

  async getLearningMemory(
    repoId: string,
    filters?: { mastery?: MasteryStatus; q?: string }
  ): Promise<LearningMemoryListResponse> {
    if (isMockMode()) return mockApi.getLearningMemory(repoId, filters);
    const params = new URLSearchParams();
    if (filters?.mastery) params.set("mastery", filters.mastery);
    if (filters?.q) params.set("q", filters.q);
    const qs = params.toString();
    return liveRequest<LearningMemoryListResponse>(
      `/api/memory/${encodeURIComponent(repoId)}${qs ? `?${qs}` : ""}`
    );
  },

  async upsertLearningMemory(
    repoId: string,
    nodeId: string,
    payload: LearningMemoryUpsert
  ): Promise<LearningMemoryItem> {
    if (isMockMode()) return mockApi.upsertLearningMemory(repoId, nodeId, payload);
    const wirePayload: Record<string, unknown> = {
      module_title: payload.module_title,
      one_liner: payload.one_liner,
      upstream: payload.upstream,
      downstream: payload.downstream,
      mastery: payload.mastery,
    };
    if (payload.notes !== undefined) {
      wirePayload.notes = payload.notes;
    }
    return liveRequest<LearningMemoryItem>(
      `/api/memory/${encodeURIComponent(repoId)}/nodes/${encodeURIComponent(nodeId)}`,
      {
        method: "PUT",
        body: JSON.stringify(wirePayload),
      }
    );
  },

  async addConfusion(
    repoId: string,
    nodeId: string,
    payload: CreateConfusionRequest
  ): Promise<ConfusionNote> {
    if (isMockMode()) return mockApi.addConfusion(repoId, nodeId, payload);
    return liveRequest<ConfusionNote>(
      `/api/memory/${encodeURIComponent(repoId)}/nodes/${encodeURIComponent(nodeId)}/confusions`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );
  },

  async updateConfusion(
    repoId: string,
    confusionId: string,
    payload: UpdateConfusionRequest
  ): Promise<ConfusionNote> {
    if (isMockMode()) return mockApi.updateConfusion(repoId, confusionId, payload);
    return liveRequest<ConfusionNote>(
      `/api/memory/${encodeURIComponent(repoId)}/confusions/${encodeURIComponent(confusionId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    );
  },

  async postIdeContext(req: IdeContextRequest): Promise<IdeContextAcceptedResponse> {
    if (isMockMode()) return mockApi.postIdeContext(req);
    return liveRequest<IdeContextAcceptedResponse>("/api/ide/context", {
      method: "POST",
      body: JSON.stringify(req),
    });
  },

  async getLatestIdeContext(): Promise<IdeContextLatestResponse> {
    if (isMockMode()) return mockApi.getLatestIdeContext();
    return liveRequest<IdeContextLatestResponse>("/api/ide/context/latest");
  },

  async getIdeJump(
    repoId: string,
    path: string,
    line = 1,
    editor: "vscode" | "pycharm" = "vscode"
  ): Promise<IdeJumpResponse> {
    if (isMockMode()) return mockApi.getIdeJump(repoId, path, line, editor);
    const params = new URLSearchParams({
      repo_id: repoId,
      path,
      line: String(line),
      editor,
    });
    return liveRequest<IdeJumpResponse>(`/api/ide/jump?${params.toString()}`);
  },

  async getTrace(traceId: string): Promise<TraceRecord> {
    if (isMockMode()) return mockApi.getTrace(traceId);
    return liveRequest<TraceRecord>(`/api/traces/${encodeURIComponent(traceId)}`);
  },

  async *streamGuide(
    req: GuideStreamRequest,
    options?: MockSseOptions
  ): AsyncGenerator<GuideStreamEvent, void, unknown> {
    if (isMockMode()) {
      yield* streamMockGuide(req, options);
      return;
    }

    let response: Response;
    try {
      response = await fetch(`${getApiBaseUrl()}/api/guide/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(req),
        signal: options?.signal,
      });
    } catch (err) {
      throw new ApiClientError(0, {
        error: {
          code: "NETWORK_UNREACHABLE",
          message: `无法建立 SSE 流连接 (${getApiBaseUrl()}/api/guide/stream)`,
          hint: "请确认 FastAPI 后端已启动，或切换至「Mock 模式」。",
          trace_id: `tr_sse_net_${Date.now()}`,
          details: { cause: err instanceof Error ? err.message : String(err) },
        },
      });
    }

    if (!response.ok) {
      let envelope: ErrorEnvelope | null = null;
      try {
        const parsed = (await response.json()) as Partial<ErrorEnvelope>;
        if (parsed && parsed.error && typeof parsed.error.code === "string") {
          envelope = parsed as ErrorEnvelope;
        }
      } catch {
        // ignore parse errors
      }
      throw new ApiClientError(
        response.status,
        envelope ?? {
          error: {
            code: `HTTP_${response.status}`,
            message: `SSE 流接口返回错误 (${response.status})`,
            hint: "请检查后端 /api/guide/stream 日志。",
            trace_id: `tr_sse_http_${Date.now()}`,
          },
        }
      );
    }

    yield* parseSseStream(response);
  },
};

export { ApiClientError };
