import type {
  CodeLine,
  LocalsDiff,
  MockedCall,
  StepTrace,
  StepTraceMode,
  StructureEvent,
  TraceStep,
} from "../../contracts/types";

export const SPEED_OPTIONS = [0.5, 1, 2] as const;
export type PlaybackSpeed = (typeof SPEED_OPTIONS)[number];

export interface StepPlayerState {
  stepIndex: number;
  isPlaying: boolean;
  speed: PlaybackSpeed;
}

export type StepPlayerAction =
  | { type: "next" }
  | { type: "prev" }
  | { type: "reset" }
  | { type: "jump"; index: number }
  | { type: "togglePlay" }
  | { type: "pause" }
  | { type: "tick" }
  | { type: "setSpeed"; speed: PlaybackSpeed };

export interface NormalizedStep {
  index: number;
  line: number;
  function: string;
  event: "call" | "line" | "return" | "exception" | string;
  locals_snapshot: Record<string, unknown>;
  locals_diff: {
    added: Record<string, unknown>;
    changed: Record<string, unknown>;
    removed: string[];
  };
  structure_events: StructureEvent[];
  stdout_delta: string;
  explanation: string;
}

export interface NormalizedMockedCall {
  step_index: number;
  target: string;
  kind: string;
  args_summary: string;
  mock_return: string;
}

export interface NormalizedStepTrace {
  trace_id: string;
  repo_id: string;
  file_path: string;
  language: string;
  entry_symbol: string;
  mode: StepTraceMode;
  fallback_reason: string | null;
  code_lines: CodeLine[];
  mocked_calls: NormalizedMockedCall[];
  steps: NormalizedStep[];
  truncated: boolean;
  duration_ms: number;
}

export type VariableDiffKind = "added" | "changed" | "removed" | "unchanged";

export interface VariableDiffRow {
  name: string;
  kind: VariableDiffKind;
  before?: string;
  after?: string;
  rawValue?: unknown;
}

export interface CallStackFrame {
  id: string;
  fn: string;
  line: number;
  entryStep: number;
  status: "call" | "active" | "return" | "exception";
  isCurrent: boolean;
}

export interface StructureTimelineEntry {
  stepIndex: number;
  line: number;
  target: string;
  op: string;
  summary: string;
  isCurrentStep: boolean;
}

export interface QueueSnapshotItem {
  name: string;
  items: unknown[];
  diffKind: VariableDiffKind;
}

export interface CodeToken {
  type: "keyword" | "string" | "comment" | "number" | "plain";
  text: string;
}

export function createInitialPlayerState(initialStepIndex = 0): StepPlayerState {
  return {
    stepIndex: Math.max(0, initialStepIndex),
    isPlaying: false,
    speed: 1,
  };
}

export function speedToIntervalMs(speed: PlaybackSpeed): number {
  switch (speed) {
    case 0.5:
      return 1600;
    case 2:
      return 400;
    case 1:
    default:
      return 800;
  }
}

export function clampStepIndex(index: number, totalSteps: number): number {
  if (totalSteps <= 0) return 0;
  if (!Number.isFinite(index)) return 0;
  return Math.min(Math.max(0, Math.trunc(index)), totalSteps - 1);
}

export function stepPlayerReducer(
  state: StepPlayerState,
  action: StepPlayerAction,
  totalSteps: number
): StepPlayerState {
  const maxIndex = Math.max(0, totalSteps - 1);

  switch (action.type) {
    case "prev":
      return {
        ...state,
        stepIndex: clampStepIndex(state.stepIndex - 1, totalSteps),
        isPlaying: false,
      };
    case "next":
      return {
        ...state,
        stepIndex: clampStepIndex(state.stepIndex + 1, totalSteps),
        isPlaying: false,
      };
    case "reset":
      return {
        ...state,
        stepIndex: 0,
        isPlaying: false,
      };
    case "jump":
      return {
        ...state,
        stepIndex: clampStepIndex(action.index, totalSteps),
        isPlaying: false,
      };
    case "pause":
      return {
        ...state,
        isPlaying: false,
      };
    case "togglePlay": {
      if (totalSteps <= 1) {
        return { ...state, isPlaying: false };
      }
      if (state.isPlaying) {
        return { ...state, isPlaying: false };
      }
      const startIndex = state.stepIndex >= maxIndex ? 0 : state.stepIndex;
      return {
        ...state,
        stepIndex: startIndex,
        isPlaying: true,
      };
    }
    case "tick": {
      if (!state.isPlaying || totalSteps <= 1) {
        return { ...state, isPlaying: false };
      }
      const nextIndex = state.stepIndex + 1;
      if (nextIndex >= maxIndex) {
        return {
          ...state,
          stepIndex: maxIndex,
          isPlaying: false,
        };
      }
      return {
        ...state,
        stepIndex: nextIndex,
      };
    }
    case "setSpeed":
      return {
        ...state,
        speed: action.speed,
      };
  }
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

function normalizeLocalsDiff(raw: unknown): NormalizedStep["locals_diff"] {
  if (!isPlainRecord(raw)) {
    return { added: {}, changed: {}, removed: [] };
  }
  const diff = raw as Partial<LocalsDiff> & Record<string, unknown>;
  const added = isPlainRecord(diff.added) ? diff.added : {};
  const changed = isPlainRecord(diff.changed) ? diff.changed : {};
  const removed = Array.isArray(diff.removed)
    ? diff.removed.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
  return { added, changed, removed };
}

function normalizeStructureEvents(raw: unknown): StructureEvent[] {
  if (!Array.isArray(raw)) return [];
  const result: StructureEvent[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    result.push({
      target: typeof item.target === "string" ? item.target : "state",
      op: typeof item.op === "string" && item.op.trim() ? item.op : "update",
      summary: typeof item.summary === "string" ? item.summary : "",
    });
  }
  return result;
}

export function normalizeStepTrace(data?: Partial<StepTrace> | null): NormalizedStepTrace | null {
  if (!data || typeof data !== "object") {
    return null;
  }

  const mode: StepTraceMode = data.mode === "simulated" ? "simulated" : "real";
  const fallbackReason =
    typeof data.fallback_reason === "string" && data.fallback_reason.trim().length > 0
      ? data.fallback_reason
      : null;

  const codeLines: CodeLine[] = Array.isArray(data.code_lines)
    ? (data.code_lines as unknown[])
        .filter((item): item is Partial<CodeLine> => isPlainRecord(item))
        .map((item, idx) => ({
          line: typeof item.line === "number" && item.line >= 1 ? item.line : idx + 1,
          text: typeof item.text === "string" ? item.text : "",
        }))
    : [];

  const mockedCalls: NormalizedMockedCall[] = Array.isArray(data.mocked_calls)
    ? (data.mocked_calls as unknown[])
        .filter((item): item is Partial<MockedCall> => isPlainRecord(item))
        .map((item) => ({
          step_index: typeof item.step_index === "number" && item.step_index >= 0 ? item.step_index : 0,
          target: typeof item.target === "string" && item.target.trim() ? item.target : "external.call",
          kind: typeof item.kind === "string" && item.kind.trim() ? item.kind : "io_mock",
          args_summary: typeof item.args_summary === "string" ? item.args_summary : "",
          mock_return: typeof item.mock_return === "string" ? item.mock_return : "",
        }))
    : [];

  const steps: NormalizedStep[] = Array.isArray(data.steps)
    ? (data.steps as unknown[])
        .filter((item): item is Partial<TraceStep> => isPlainRecord(item))
        .map((item, idx) => ({
          index: typeof item.index === "number" && item.index >= 0 ? item.index : idx,
          line: typeof item.line === "number" && item.line >= 1 ? item.line : 1,
          function: typeof item.function === "string" ? item.function : "",
          event: typeof item.event === "string" && item.event.trim() ? item.event : "line",
          locals_snapshot: isPlainRecord(item.locals_snapshot) ? item.locals_snapshot : {},
          locals_diff: normalizeLocalsDiff(item.locals_diff),
          structure_events: normalizeStructureEvents(item.structure_events),
          stdout_delta: typeof item.stdout_delta === "string" ? item.stdout_delta : "",
          explanation: typeof item.explanation === "string" ? item.explanation : "",
        }))
    : [];

  return {
    trace_id: typeof data.trace_id === "string" ? data.trace_id : "",
    repo_id: typeof data.repo_id === "string" ? data.repo_id : "",
    file_path: typeof data.file_path === "string" ? data.file_path : "",
    language: typeof data.language === "string" && data.language.trim() ? data.language : "python",
    entry_symbol:
      typeof data.entry_symbol === "string" && data.entry_symbol.trim()
        ? data.entry_symbol
        : "execution",
    mode,
    fallback_reason: fallbackReason,
    code_lines: codeLines,
    mocked_calls: mockedCalls,
    steps,
    truncated: Boolean(data.truncated),
    duration_ms:
      typeof data.duration_ms === "number" && Number.isFinite(data.duration_ms) && data.duration_ms >= 0
        ? data.duration_ms
        : 0,
  };
}

export function formatValuePreview(value: unknown, maxLen = 140): string {
  if (typeof value === "string") {
    return value.length > maxLen ? `${value.slice(0, maxLen - 1)}…` : value;
  }
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) return String(value);
    return encoded.length > maxLen ? `${encoded.slice(0, maxLen - 1)}…` : encoded;
  } catch {
    return String(value);
  }
}

function isBeforeAfterPair(value: unknown): value is { before?: unknown; after?: unknown } {
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length === 0 || keys.length > 2) return false;
  return keys.every((k) => k === "before" || k === "after");
}

export function computeVariableDiffRows(
  steps: NormalizedStep[],
  boundedIdx: number
): VariableDiffRow[] {
  const activeStep = steps[boundedIdx];
  if (!activeStep) return [];

  const prevSnapshot = boundedIdx > 0 ? steps[boundedIdx - 1]?.locals_snapshot ?? {} : {};
  const currentSnapshot = activeStep.locals_snapshot;
  const { added, changed, removed } = activeStep.locals_diff;

  const seen = new Set<string>();
  const rows: VariableDiffRow[] = [];

  for (const [name, val] of Object.entries(added)) {
    seen.add(name);
    rows.push({
      name,
      kind: "added",
      after: formatValuePreview(val),
      rawValue: name in currentSnapshot ? currentSnapshot[name] : val,
    });
  }

  for (const [name, val] of Object.entries(changed)) {
    seen.add(name);
    let beforeText: string | undefined;
    let afterText: string;

    if (isBeforeAfterPair(val)) {
      beforeText =
        val.before !== undefined
          ? formatValuePreview(val.before)
          : name in prevSnapshot
            ? formatValuePreview(prevSnapshot[name])
            : undefined;
      afterText =
        val.after !== undefined
          ? formatValuePreview(val.after)
          : name in currentSnapshot
            ? formatValuePreview(currentSnapshot[name])
            : "undefined";
    } else {
      beforeText = name in prevSnapshot ? formatValuePreview(prevSnapshot[name]) : undefined;
      afterText = formatValuePreview(val);
    }

    rows.push({
      name,
      kind: "changed",
      before: beforeText,
      after: afterText,
      rawValue: name in currentSnapshot ? currentSnapshot[name] : val,
    });
  }

  for (const name of removed) {
    seen.add(name);
    rows.push({
      name,
      kind: "removed",
      before: name in prevSnapshot ? formatValuePreview(prevSnapshot[name]) : undefined,
    });
  }

  for (const [name, val] of Object.entries(currentSnapshot)) {
    if (seen.has(name)) continue;
    seen.add(name);
    rows.push({
      name,
      kind: "unchanged",
      after: formatValuePreview(val),
      rawValue: val,
    });
  }

  return rows;
}

export function reconstructCallStack(
  steps: NormalizedStep[],
  boundedIdx: number,
  entrySymbol: string
): CallStackFrame[] {
  if (steps.length === 0) return [];
  const limit = clampStepIndex(boundedIdx, steps.length);

  interface InternalFrame {
    id: string;
    fn: string;
    line: number;
    entryStep: number;
    status: "call" | "active" | "return" | "exception";
  }

  const stack: InternalFrame[] = [];
  let frameSeq = 0;

  for (let i = 0; i <= limit; i++) {
    const step = steps[i];
    const fnName = step.function || entrySymbol || "anonymous";

    if (stack.length > 0 && stack[stack.length - 1].status === "return") {
      stack.pop();
    }

    if (step.event === "call") {
      stack.push({
        id: `frame-${frameSeq++}-${fnName}`,
        fn: fnName,
        line: step.line,
        entryStep: step.index,
        status: "call",
      });
    } else if (step.event === "return") {
      if (stack.length === 0) {
        stack.push({
          id: `frame-${frameSeq++}-${fnName}`,
          fn: fnName,
          line: step.line,
          entryStep: step.index,
          status: "return",
        });
      } else {
        const top = stack[stack.length - 1];
        top.line = step.line;
        top.status = "return";
      }
    } else if (step.event === "exception") {
      if (stack.length === 0) {
        stack.push({
          id: `frame-${frameSeq++}-${fnName}`,
          fn: fnName,
          line: step.line,
          entryStep: step.index,
          status: "exception",
        });
      } else {
        const top = stack[stack.length - 1];
        top.line = step.line;
        top.status = "exception";
      }
    } else {
      if (stack.length === 0) {
        stack.push({
          id: `frame-${frameSeq++}-${fnName}`,
          fn: fnName,
          line: step.line,
          entryStep: step.index,
          status: "active",
        });
      } else {
        const top = stack[stack.length - 1];
        if (top.fn !== fnName) {
          stack.push({
            id: `frame-${frameSeq++}-${fnName}`,
            fn: fnName,
            line: step.line,
            entryStep: step.index,
            status: "active",
          });
        } else {
          top.line = step.line;
          top.status = "active";
        }
      }
    }
  }

  return stack.map((frame, idx) => ({
    ...frame,
    isCurrent: idx === stack.length - 1,
  }));
}

export function collectStructureTimeline(
  steps: NormalizedStep[],
  boundedIdx: number
): StructureTimelineEntry[] {
  if (steps.length === 0) return [];
  const limit = clampStepIndex(boundedIdx, steps.length);
  const entries: StructureTimelineEntry[] = [];

  for (let i = 0; i <= limit; i++) {
    const step = steps[i];
    for (const evt of step.structure_events) {
      entries.push({
        stepIndex: i,
        line: step.line,
        target: evt.target,
        op: evt.op,
        summary: evt.summary,
        isCurrentStep: i === limit,
      });
    }
  }

  return entries;
}

export function extractQueueSnapshots(
  step: NormalizedStep | undefined,
  diffRows: VariableDiffRow[]
): QueueSnapshotItem[] {
  if (!step) return [];
  const diffKindByName = new Map(diffRows.map((r) => [r.name, r.kind]));
  const queues: QueueSnapshotItem[] = [];

  for (const [name, value] of Object.entries(step.locals_snapshot)) {
    if (Array.isArray(value)) {
      queues.push({
        name,
        items: value,
        diffKind: diffKindByName.get(name) ?? "unchanged",
      });
    }
  }

  return queues;
}

export function collectStdoutHistory(
  steps: NormalizedStep[],
  boundedIdx: number
): { currentDelta: string; accumulated: string } {
  if (steps.length === 0) return { currentDelta: "", accumulated: "" };
  const limit = clampStepIndex(boundedIdx, steps.length);
  const chunks: string[] = [];
  for (let i = 0; i <= limit; i++) {
    if (steps[i].stdout_delta) {
      chunks.push(steps[i].stdout_delta);
    }
  }
  return {
    currentDelta: steps[limit]?.stdout_delta ?? "",
    accumulated: chunks.join(""),
  };
}

export function getMockedCallKindLabel(kind: string): string {
  switch (kind) {
    case "llm_mock":
      return "LLM Mock";
    case "http_mock":
      return "HTTP Mock";
    case "io_mock":
      return "I/O Mock";
    default:
      return kind;
  }
}

const PY_KEYWORDS = new Set([
  "def",
  "class",
  "return",
  "if",
  "elif",
  "else",
  "for",
  "in",
  "while",
  "async",
  "await",
  "try",
  "except",
  "finally",
  "raise",
  "with",
  "as",
  "import",
  "from",
  "pass",
  "break",
  "continue",
  "and",
  "or",
  "not",
  "is",
  "None",
  "True",
  "False",
  "self",
]);

const TS_KEYWORDS = new Set([
  "function",
  "async",
  "await",
  "const",
  "let",
  "var",
  "return",
  "if",
  "else",
  "for",
  "of",
  "in",
  "while",
  "try",
  "catch",
  "finally",
  "throw",
  "new",
  "class",
  "interface",
  "type",
  "export",
  "import",
  "from",
  "true",
  "false",
  "null",
  "undefined",
  "this",
]);

const TOKEN_REGEX =
  /(#.*$|\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

export function tokenizeCodeLine(text: string, language: string): CodeToken[] {
  if (!text) return [{ type: "plain", text: " " }];
  const isPython = language.toLowerCase().startsWith("py");
  const keywords = isPython ? PY_KEYWORDS : TS_KEYWORDS;
  const tokens: CodeToken[] = [];
  let lastIndex = 0;

  TOKEN_REGEX.lastIndex = 0;
  let match = TOKEN_REGEX.exec(text);
  while (match !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "plain", text: text.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if ((isPython && raw.startsWith("#")) || (!isPython && raw.startsWith("//"))) {
      tokens.push({ type: "comment", text: raw });
    } else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith("`")) {
      tokens.push({ type: "string", text: raw });
    } else if (/^\d/.test(raw)) {
      tokens.push({ type: "number", text: raw });
    } else if (keywords.has(raw)) {
      tokens.push({ type: "keyword", text: raw });
    } else {
      tokens.push({ type: "plain", text: raw });
    }
    lastIndex = match.index + raw.length;
    match = TOKEN_REGEX.exec(text);
  }

  if (lastIndex < text.length) {
    tokens.push({ type: "plain", text: text.slice(lastIndex) });
  }
  return tokens;
}
