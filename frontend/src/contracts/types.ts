/**
 * 前后端共享 TypeScript 契约定义（100% snake_case，严格对齐 docs/spec.md）
 */

export type ErrorCode =
  | "INVALID_ARGUMENT"
  | "PATH_OUT_OF_BOUNDS"
  | "SENSITIVE_FILE_BLOCKED"
  | "REFERENCE_REPO_READONLY"
  | "CONFIRM_TOKEN_REQUIRED"
  | "CONFIRM_TOKEN_INVALID"
  | "FILE_CONFLICT"
  | "REPO_NOT_FOUND"
  | "FILE_NOT_FOUND"
  | "MEMORY_NOT_FOUND"
  | "SANDBOX_TIMEOUT"
  | "SANDBOX_POLICY_VIOLATION"
  | "PROMPT_INJECTION_BLOCKED"
  | "LLM_BUDGET_EXCEEDED"
  | "LLM_UPSTREAM_ERROR";

export interface ErrorDetail {
  code: ErrorCode | string;
  message: string;
  hint: string;
  trace_id: string;
  details?: Record<string, unknown>;
}

export interface ErrorEnvelope {
  error: ErrorDetail;
}

/* ---------- Health ---------- */

export interface HealthResponse {
  status: "ok" | "degraded";
  version: string;
  default_model: string;
  base_url: string;
  api_key_configured: boolean;
  db_ready: boolean;
}

/* ---------- Repos ---------- */

export type RepoRole = "reference" | "workspace";
export type RepoLanguageHint = "python" | "typescript" | "mixed";

export interface RepoInfo {
  repo_id: string;
  name: string;
  root_path: string;
  role: RepoRole;
  language_hint?: RepoLanguageHint | null;
  mounted_at?: string;
  file_count?: number;
}

export interface RepoListResponse {
  items: RepoInfo[];
}

export interface MountRepoRequest {
  name: string;
  root_path: string;
  role: RepoRole;
  language_hint?: RepoLanguageHint;
}

export interface UnmountRepoResponse {
  removed: true;
  repo_id: string;
}

/* ---------- Files & Search ---------- */

export interface FileTreeNode {
  path: string;
  name: string;
  kind: "dir" | "file";
  language?: string | null;
  is_glue?: boolean;
  children?: FileTreeNode[];
}

export interface FileTreeResponse {
  repo_id: string;
  hidden_glue_count?: number;
  nodes: FileTreeNode[];
}

export interface FileSliceResponse {
  repo_id: string;
  path: string;
  language: string;
  total_lines: number;
  start_line: number;
  end_line: number;
  sha256: string;
  content: string;
  truncated?: boolean;
}

export interface SearchMatch {
  path: string;
  line: number;
  snippet: string;
  symbol?: string | null;
}

export interface SearchResponse {
  repo_id: string;
  query: string;
  matches: SearchMatch[];
}

/* ---------- ArchitectureMap ---------- */

export type MasteryStatus = "unread" | "confused" | "mastered";

export interface ArchitectureNode {
  id: string;
  label: string;
  role_summary: string;
  file_path: string;
  start_line: number;
  mastery: MasteryStatus;
  is_core: boolean;
}

export interface ArchitectureEdge {
  from_id: string;
  to_id: string;
  relation: string;
}

export interface ArchitectureMapRequest {
  entry_hint?: string;
  hide_glue?: boolean;
  max_nodes?: number;
}

export interface ArchitectureMapData {
  repo_id: string;
  nodes: ArchitectureNode[];
  edges: ArchitectureEdge[];
  hidden_glue_count: number;
}

/* ---------- MentalModelCard ---------- */

export interface SourceRef {
  repo_id: string;
  file_path: string;
  start_line: number;
  end_line: number;
}

export interface LineMapping {
  pseudo_line: number;
  source_line: number;
  note: string;
}

export interface MentalModelRequest {
  repo_id: string;
  path: string;
  start_line: number;
  end_line: number;
  symbol?: string;
  model?: string;
}

export interface MentalModelCardData {
  title: string;
  design_motivation: string;
  source_ref: SourceRef;
  minimal_pseudocode: string;
  line_mappings: LineMapping[];
}

/* ---------- StepTrace (StepExecutionPlayer) ---------- */

export type StepTraceMode = "real" | "simulated";
export type StepEventType = "line" | "call" | "return" | "exception";
export type MockedCallKind = "llm_mock" | "http_mock" | "io_mock";

export interface CodeLine {
  line: number;
  text: string;
}

export interface MockedCall {
  step_index: number;
  target: string;
  kind: MockedCallKind | string;
  args_summary: string;
  mock_return: string;
}

export interface LocalsDiff {
  added: Record<string, string>;
  changed: Record<string, { before?: string; after?: string } | string>;
  removed: string[];
}

export interface StructureEvent {
  target: string;
  op: string;
  summary: string;
}

export interface TraceStep {
  index: number;
  line: number;
  function: string;
  event: StepEventType | string;
  locals_snapshot: Record<string, unknown>;
  locals_diff: LocalsDiff;
  structure_events: StructureEvent[];
  stdout_delta: string;
  explanation: string;
}

export interface StepTraceRequest {
  repo_id: string;
  path: string;
  language: "python" | "typescript" | "javascript";
  entry_symbol?: string;
  snippet?: string;
  start_line?: number;
  end_line?: number;
  input_args?: Record<string, unknown>;
  timeout_sec?: number;
  max_steps?: number;
  allow_sim_fallback?: boolean;
  force_simulated?: boolean;
  model?: string;
}

interface StepTraceBase {
  trace_id: string;
  repo_id: string;
  file_path: string;
  language: string;
  entry_symbol: string;
  code_lines: CodeLine[];
  mocked_calls: MockedCall[];
  steps: TraceStep[];
  truncated: boolean;
  duration_ms: number;
}

export interface RealStepTrace extends StepTraceBase {
  mode: "real";
  fallback_reason: null;
}

export interface SimulatedStepTrace extends StepTraceBase {
  mode: "simulated";
  fallback_reason: string;
}

export type StepTrace = RealStepTrace | SimulatedStepTrace;

/* ---------- DualRepoDiff ---------- */

export type GapSeverity = "high" | "medium" | "low";

export interface DualDiffModulePair {
  ref_path: string;
  workspace_path?: string | null;
}

export interface DualDiffGap {
  title: string;
  severity: GapSeverity;
  ref_evidence: string;
  workspace_status: string;
  suggestion: string;
}

export interface DualRepoDiffRequest {
  reference_repo_id: string;
  workspace_repo_id: string;
  reference_module: string;
  workspace_module?: string;
  focus?: string;
  model?: string;
}

export interface DualRepoDiffData {
  reference_repo_id: string;
  workspace_repo_id: string;
  module_pair: DualDiffModulePair;
  similarities: string[];
  gaps: DualDiffGap[];
}

/* ---------- PatchProposal & WriteGuard ---------- */

export interface PatchProposeRequest {
  repo_id: string;
  target_path: string;
  new_content: string;
  rationale: string;
  risk_summary?: string;
}

export interface PatchProposal {
  proposal_id: string;
  repo_id: string;
  target_path: string;
  confirm_token: string;
  expires_at: string;
  unified_diff: string;
  risk_summary: string;
  base_sha256: string;
}

export interface PatchConfirmRequest {
  proposal_id: string;
  confirm_token: string;
  confirmed_by_user: boolean;
}

export interface PatchConfirmResponse {
  applied: true;
  repo_id: string;
  target_path: string;
  new_sha256: string;
  trace_id: string;
}

/* ---------- LearningMemory ---------- */

export interface ConfusionNote {
  id: string;
  question: string;
  line_range?: string | null;
  resolved: boolean;
  answer?: string | null;
  created_at?: string;
}

export interface LearningMemoryItem {
  repo_id: string;
  node_id: string;
  module_title: string;
  file_path?: string;
  one_liner: string;
  upstream: string[];
  downstream: string[];
  mastery: MasteryStatus;
  confusions: ConfusionNote[];
  updated_at?: string;
}

export interface LearningMemoryListResponse {
  repo_id: string;
  items: LearningMemoryItem[];
}

export interface LearningMemoryUpsert {
  module_title: string;
  file_path?: string;
  one_liner: string;
  upstream: string[];
  downstream: string[];
  mastery: MasteryStatus;
  notes?: string | null;
}

export interface CreateConfusionRequest {
  question: string;
  line_range?: string;
  resolved?: boolean;
}

export interface UpdateConfusionRequest {
  resolved?: boolean;
  answer?: string;
}

/* ---------- IDE Bridge ---------- */

export type IdeEditor = "vscode" | "pycharm" | "other";

export interface IdeContextRequest {
  editor: IdeEditor;
  file_path: string;
  line: number;
  end_line?: number;
  selection?: string;
}

export interface IdeContextAcceptedResponse {
  accepted: true;
  repo_id: string;
  relative_path: string;
  line: number;
  end_line: number | null;
}

export interface IdeContextEvent {
  event_id: string;
  editor: IdeEditor;
  repo_id: string;
  relative_path: string;
  file_path: string;
  line: number;
  end_line: number | null;
  selection?: string | null;
  received_at: string;
}

export interface IdeContextLatestResponse {
  event: IdeContextEvent | null;
}

export interface IdeJumpResponse {
  editor: "vscode" | "pycharm";
  uri: string;
  cli_command: string;
}

/* ---------- Guide SSE / OpenUI Lang ---------- */

export interface GuideHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GuideStreamRequest {
  question: string;
  reference_repo_id?: string;
  workspace_repo_id?: string;
  active_file?: string;
  active_node_id?: string;
  model?: string;
  history?: GuideHistoryMessage[];
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface SseMetaEvent {
  event: "meta";
  data: {
    trace_id: string;
    model: string;
    prompt_version: string;
  };
}

export interface SseToolEvent {
  event: "tool_event";
  data: {
    step: number;
    tool: string;
    status: "running" | "ok" | "error";
    summary: string;
  };
}

export interface SseOpenUIDeltaEvent {
  event: "openui_delta";
  data: {
    delta: string;
  };
}

export interface SseDoneEvent {
  event: "done";
  data: {
    trace_id: string;
    finish_reason: string;
    token_usage: TokenUsage;
    latency_ms: number;
  };
}

export interface SseErrorEvent {
  event: "error";
  data: {
    code: ErrorCode | string;
    message: string;
    trace_id: string;
  };
}

export type GuideStreamEvent =
  | SseMetaEvent
  | SseToolEvent
  | SseOpenUIDeltaEvent
  | SseDoneEvent
  | SseErrorEvent;

/* ---------- Observability Trace ---------- */

export interface TraceRecord {
  run_id: string;
  trace_id: string;
  case_id: string | null;
  feature_id: string | null;
  timestamp: string;
  model: string;
  prompt_version: string;
  input: Record<string, unknown>;
  steps: Array<Record<string, unknown>>;
  tool_calls: Array<Record<string, unknown>>;
  token_usage: TokenUsage;
  latency_ms: number;
  outcome: "pass" | "fail" | "blocked";
  error: ErrorDetail | null;
}
