import type {
  ConfusionNote,
  LearningMemoryItem,
  LearningMemoryUpsert,
  MasteryStatus,
} from "../../contracts/types";
import type { OpenUIAction } from "../../openui/actions";
import type { MemoryFilterValue } from "../../state/workbenchStore";

export type MasteryInput = MasteryStatus | "todo" | string;
export type MemoryFilterInput = MemoryFilterValue | "todo";

export interface MasteryOption {
  value: MasteryStatus;
  label: string;
  shortLabel: string;
  alias?: "todo";
}

export const MASTERY_OPTIONS: readonly MasteryOption[] = [
  { value: "unread", label: "待读", shortLabel: "待读", alias: "todo" },
  { value: "confused", label: "有困惑", shortLabel: "有困惑" },
  { value: "mastered", label: "已掌握", shortLabel: "已掌握" },
] as const;

export const MEMORY_FILTER_OPTIONS: ReadonlyArray<{
  value: MemoryFilterValue;
  label: string;
}> = [
  { value: "all", label: "全部" },
  { value: "unread", label: "待读" },
  { value: "confused", label: "有困惑" },
  { value: "mastered", label: "已掌握" },
] as const;

export function normalizeMastery(raw: unknown): MasteryStatus {
  if (raw === "mastered") return "mastered";
  if (raw === "confused") return "confused";
  if (raw === "unread" || raw === "todo") return "unread";
  return "unread";
}

export function normalizeFilterValue(raw: unknown): MemoryFilterValue {
  if (raw === "all") return "all";
  if (raw === "mastered") return "mastered";
  if (raw === "confused") return "confused";
  if (raw === "unread" || raw === "todo") return "unread";
  return "all";
}

export function masteryLabel(mastery: MasteryInput): string {
  const normalized = normalizeMastery(mastery);
  if (normalized === "mastered") return "已掌握";
  if (normalized === "confused") return "有困惑";
  return "待读";
}

export function masteryBadgeClass(mastery: MasteryInput): string {
  const normalized = normalizeMastery(mastery);
  if (normalized === "mastered") return "wb-badge--success";
  if (normalized === "confused") return "wb-badge--warning";
  return "wb-badge--muted";
}

export function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function parseRelationList(raw: string): string[] {
  const tokens = raw.split(/[\n,，;；]+/);
  return normalizeStringList(tokens);
}

export function formatRelationList(items: string[]): string {
  return normalizeStringList(items).join(", ");
}

export function normalizeConfusionNote(
  raw: unknown,
  fallbackIndex: number
): ConfusionNote | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id =
    typeof obj.id === "string" && obj.id.trim()
      ? obj.id.trim()
      : `conf_stream_${fallbackIndex}`;
  const question = typeof obj.question === "string" ? obj.question : "";
  const resolved = Boolean(obj.resolved);
  const answer =
    typeof obj.answer === "string"
      ? obj.answer
      : obj.answer === null
        ? null
        : undefined;
  const lineRange =
    typeof obj.line_range === "string"
      ? obj.line_range
      : obj.line_range === null
        ? null
        : undefined;
  const createdAt = typeof obj.created_at === "string" ? obj.created_at : undefined;

  return {
    id,
    question,
    line_range: lineRange,
    resolved,
    answer,
    created_at: createdAt,
  };
}

export function normalizeLearningMemory(
  data: Partial<LearningMemoryItem> | null | undefined
): LearningMemoryItem {
  if (!data || typeof data !== "object") {
    return {
      repo_id: "",
      node_id: "",
      module_title: "学习记忆",
      one_liner: "",
      upstream: [],
      downstream: [],
      mastery: "unread",
      confusions: [],
    };
  }

  const repoId = typeof data.repo_id === "string" ? data.repo_id.trim() : "";
  const nodeId = typeof data.node_id === "string" ? data.node_id.trim() : "";
  const moduleTitle =
    typeof data.module_title === "string" && data.module_title.trim()
      ? data.module_title.trim()
      : nodeId || "学习记忆";
  const filePath =
    typeof data.file_path === "string" && data.file_path.trim()
      ? data.file_path.trim()
      : undefined;
  const oneLiner = typeof data.one_liner === "string" ? data.one_liner : "";
  const upstream = normalizeStringList(data.upstream);
  const downstream = normalizeStringList(data.downstream);
  const mastery = normalizeMastery(data.mastery);
  const confusions: ConfusionNote[] = Array.isArray(data.confusions)
    ? (data.confusions as unknown[])
        .map((c, idx) => normalizeConfusionNote(c, idx))
        .filter((c): c is ConfusionNote => c !== null)
    : [];
  const updatedAt = typeof data.updated_at === "string" ? data.updated_at : undefined;

  return {
    repo_id: repoId,
    node_id: nodeId,
    module_title: moduleTitle,
    file_path: filePath,
    one_liner: oneLiner,
    upstream,
    downstream,
    mastery,
    confusions,
    updated_at: updatedAt,
  };
}

export function updateOneLiner(
  item: LearningMemoryItem,
  nextOneLiner: string
): LearningMemoryItem {
  return {
    ...item,
    one_liner: nextOneLiner.trim(),
    updated_at: new Date().toISOString(),
  };
}

export function updateRelations(
  item: LearningMemoryItem,
  upstream: string[],
  downstream: string[]
): LearningMemoryItem {
  return {
    ...item,
    upstream: normalizeStringList(upstream),
    downstream: normalizeStringList(downstream),
    updated_at: new Date().toISOString(),
  };
}

export function switchMastery(
  item: LearningMemoryItem,
  nextMastery: MasteryInput
): LearningMemoryItem {
  return {
    ...item,
    mastery: normalizeMastery(nextMastery),
    updated_at: new Date().toISOString(),
  };
}

export interface AppendConfusionInput {
  id?: string;
  question: string;
  line_range?: string | null;
  resolved?: boolean;
  answer?: string | null;
}

export function appendConfusion(
  item: LearningMemoryItem,
  input: AppendConfusionInput
): LearningMemoryItem {
  const question = input.question.trim();
  if (!question) return item;
  const note: ConfusionNote = {
    id:
      input.id && input.id.trim()
        ? input.id.trim()
        : `conf_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
    question,
    line_range: input.line_range?.trim() ? input.line_range.trim() : null,
    resolved: Boolean(input.resolved),
    answer: input.answer ?? null,
    created_at: new Date().toISOString(),
  };
  return {
    ...item,
    confusions: [...item.confusions, note],
    updated_at: new Date().toISOString(),
  };
}

export interface EditConfusionPatch {
  question?: string;
  answer?: string | null;
  resolved?: boolean;
  line_range?: string | null;
}

export function editConfusion(
  item: LearningMemoryItem,
  confusionId: string,
  patch: EditConfusionPatch
): LearningMemoryItem {
  let changed = false;
  const nextConfusions = item.confusions.map((note) => {
    if (note.id !== confusionId) return note;
    changed = true;
    const nextQuestion =
      patch.question !== undefined && patch.question.trim()
        ? patch.question.trim()
        : note.question;
    const nextAnswer =
      patch.answer !== undefined
        ? patch.answer === null
          ? null
          : patch.answer.trim()
        : note.answer;
    const nextLineRange =
      patch.line_range !== undefined
        ? patch.line_range?.trim() || null
        : note.line_range;
    return {
      ...note,
      question: nextQuestion,
      answer: nextAnswer,
      resolved: patch.resolved !== undefined ? patch.resolved : note.resolved,
      line_range: nextLineRange,
    };
  });

  if (!changed) return item;
  return {
    ...item,
    confusions: nextConfusions,
    updated_at: new Date().toISOString(),
  };
}

export function toggleConfusionResolved(
  item: LearningMemoryItem,
  confusionId: string
): LearningMemoryItem {
  const target = item.confusions.find((c) => c.id === confusionId);
  if (!target) return item;
  return editConfusion(item, confusionId, { resolved: !target.resolved });
}

export interface MemoryStats {
  total: number;
  unread: number;
  confused: number;
  mastered: number;
  unresolvedConfusions: number;
}

export function computeMemoryStats(items: LearningMemoryItem[]): MemoryStats {
  let unread = 0;
  let confused = 0;
  let mastered = 0;
  let unresolvedConfusions = 0;

  for (const item of items) {
    const m = normalizeMastery(item.mastery);
    if (m === "mastered") mastered += 1;
    else if (m === "confused") confused += 1;
    else unread += 1;

    if (Array.isArray(item.confusions)) {
      unresolvedConfusions += item.confusions.filter((c) => !c.resolved).length;
    }
  }

  return {
    total: items.length,
    unread,
    confused,
    mastered,
    unresolvedConfusions,
  };
}

export interface MemoryFilterCriteria {
  mastery?: MemoryFilterInput;
  query?: string;
  onlyUnresolved?: boolean;
}

export function filterMemories(
  items: LearningMemoryItem[],
  criteria: MemoryFilterCriteria
): LearningMemoryItem[] {
  const masteryFilter = normalizeFilterValue(criteria.mastery ?? "all");
  const query = (criteria.query ?? "").trim().toLowerCase();
  const onlyUnresolved = Boolean(criteria.onlyUnresolved);

  return items.filter((item) => {
    if (masteryFilter !== "all" && normalizeMastery(item.mastery) !== masteryFilter) {
      return false;
    }
    if (onlyUnresolved) {
      const hasUnresolved = item.confusions.some((c) => !c.resolved);
      if (!hasUnresolved) return false;
    }
    if (query) {
      const inTitle = item.module_title.toLowerCase().includes(query);
      const inNode = item.node_id.toLowerCase().includes(query);
      const inOneLiner = item.one_liner.toLowerCase().includes(query);
      const inFile = (item.file_path ?? "").toLowerCase().includes(query);
      const inRel =
        item.upstream.some((u) => u.toLowerCase().includes(query)) ||
        item.downstream.some((d) => d.toLowerCase().includes(query));
      const inConfusions = item.confusions.some(
        (c) =>
          c.question.toLowerCase().includes(query) ||
          (typeof c.answer === "string" && c.answer.toLowerCase().includes(query))
      );
      if (!inTitle && !inNode && !inOneLiner && !inFile && !inRel && !inConfusions) {
        return false;
      }
    }
    return true;
  });
}

/**
 * 构造符合后端 Pydantic extra="forbid" 约束的 PUT /api/memory/{repo_id}/nodes/{node_id} 请求体
 */
export function buildUpsertPayload(item: LearningMemoryItem): LearningMemoryUpsert {
  return {
    module_title: item.module_title || item.node_id,
    one_liner: item.one_liner,
    upstream: normalizeStringList(item.upstream),
    downstream: normalizeStringList(item.downstream),
    mastery: normalizeMastery(item.mastery),
  };
}

export function buildUpdateMasteryAction(
  repoId: string,
  nodeId: string,
  moduleTitle: string,
  mastery: MasteryInput
): Extract<OpenUIAction, { type: "update_mastery" }> {
  const normalized = normalizeMastery(mastery);
  return {
    type: "update_mastery",
    params: {
      repo_id: repoId,
      node_id: nodeId,
      mastery: normalized,
    },
    humanFriendlyMessage: `更新 ${moduleTitle || nodeId} 掌握度为 ${masteryLabel(normalized)}`,
    timestamp: new Date().toISOString(),
  };
}

export function buildAddConfusionAction(
  repoId: string,
  nodeId: string,
  moduleTitle: string,
  question: string
): Extract<OpenUIAction, { type: "add_confusion" }> {
  const trimmed = question.trim();
  return {
    type: "add_confusion",
    params: {
      repo_id: repoId,
      node_id: nodeId,
      question: trimmed,
    },
    humanFriendlyMessage: `给 ${moduleTitle || nodeId} 新增困惑：${trimmed}`,
    timestamp: new Date().toISOString(),
  };
}
