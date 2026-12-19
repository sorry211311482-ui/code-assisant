import { apiClient, ApiClientError } from "../../api";
import type {
  ConfusionNote,
  CreateConfusionRequest,
  LearningMemoryItem,
  LearningMemoryUpsert,
  UpdateConfusionRequest,
} from "../../contracts/types";
import {
  appendConfusion,
  buildUpsertPayload,
  editConfusion,
  normalizeLearningMemory,
  switchMastery,
  updateOneLiner,
  updateRelations,
  type AppendConfusionInput,
  type EditConfusionPatch,
  type MasteryInput,
} from "./memoryModel";

export interface LearningMemoryPersistence {
  upsertMemory: (
    repoId: string,
    nodeId: string,
    payload: LearningMemoryUpsert
  ) => Promise<LearningMemoryItem>;
  addConfusion: (
    repoId: string,
    nodeId: string,
    payload: CreateConfusionRequest
  ) => Promise<ConfusionNote>;
  updateConfusion: (
    repoId: string,
    confusionId: string,
    payload: UpdateConfusionRequest
  ) => Promise<ConfusionNote>;
}

export const defaultLearningMemoryPersistence: LearningMemoryPersistence = {
  upsertMemory(repoId, nodeId, payload) {
    return apiClient.upsertLearningMemory(repoId, nodeId, payload);
  },
  addConfusion(repoId, nodeId, payload) {
    return apiClient.addConfusion(repoId, nodeId, payload);
  },
  updateConfusion(repoId, confusionId, payload) {
    return apiClient.updateConfusion(repoId, confusionId, payload);
  },
};

export interface LearningMemoryStoreOptions {
  storageKey?: string;
  enableStorage?: boolean;
}

export interface LearningMemoryStore {
  getVersion: () => number;
  subscribe: (listener: () => void) => () => void;
  getItem: (repoId: string, nodeId: string) => LearningMemoryItem | undefined;
  setItem: (item: LearningMemoryItem) => void;
  mergeItem: (base: LearningMemoryItem) => LearningMemoryItem;
  mergeRepoItems: (repoId: string, incoming: LearningMemoryItem[]) => LearningMemoryItem[];
  replaceRepoItems: (repoId: string, incoming: LearningMemoryItem[]) => void;
  clear: () => void;
}

function memoryKey(repoId: string, nodeId: string): string {
  return `${repoId}::${nodeId}`;
}

function safeReadStorage(key: string): Record<string, LearningMemoryItem> {
  if (typeof window === "undefined" || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const result: Record<string, LearningMemoryItem> = {};
    for (const [k, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (val && typeof val === "object") {
        const normalized = normalizeLearningMemory(val as Partial<LearningMemoryItem>);
        if (normalized.repo_id && normalized.node_id) {
          result[k] = normalized;
        }
      }
    }
    return result;
  } catch {
    return {};
  }
}

function safeWriteStorage(key: string, items: Map<string, LearningMemoryItem>): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    const obj: Record<string, LearningMemoryItem> = {};
    for (const [k, v] of items.entries()) {
      obj[k] = v;
    }
    window.localStorage.setItem(key, JSON.stringify(obj));
  } catch {
    // Ignore quota or privacy mode errors
  }
}

export function createLearningMemoryStore(
  options: LearningMemoryStoreOptions = {}
): LearningMemoryStore {
  const storageKey = options.storageKey ?? "code-assisant:f24-learning-memory:v1";
  const enableStorage = Boolean(options.enableStorage);

  const items = new Map<string, LearningMemoryItem>();
  if (enableStorage) {
    const restored = safeReadStorage(storageKey);
    for (const [k, v] of Object.entries(restored)) {
      items.set(k, v);
    }
  }

  const listeners = new Set<() => void>();
  let version = 0;

  const notify = () => {
    version += 1;
    if (enableStorage) {
      safeWriteStorage(storageKey, items);
    }
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getVersion: () => version,

    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getItem: (repoId, nodeId) => {
      if (!repoId || !nodeId) return undefined;
      return items.get(memoryKey(repoId, nodeId));
    },

    setItem: (item) => {
      const normalized = normalizeLearningMemory(item);
      if (!normalized.repo_id || !normalized.node_id) return;
      items.set(memoryKey(normalized.repo_id, normalized.node_id), normalized);
      notify();
    },

    mergeItem: (base) => {
      const normalized = normalizeLearningMemory(base);
      if (!normalized.repo_id || !normalized.node_id) return normalized;
      const override = items.get(memoryKey(normalized.repo_id, normalized.node_id));
      if (!override) return normalized;
      return {
        ...normalized,
        ...override,
        file_path: override.file_path ?? normalized.file_path,
      };
    },

    mergeRepoItems: (repoId, incoming) => {
      const byNode = new Map<string, LearningMemoryItem>();
      const order: string[] = [];

      for (const raw of incoming) {
        const normalized = normalizeLearningMemory(raw);
        if (!normalized.node_id) continue;
        byNode.set(normalized.node_id, normalized);
        order.push(normalized.node_id);
      }

      if (repoId) {
        for (const item of items.values()) {
          if (item.repo_id !== repoId) continue;
          const existing = byNode.get(item.node_id);
          if (existing) {
            byNode.set(item.node_id, {
              ...existing,
              ...item,
              file_path: item.file_path ?? existing.file_path,
            });
          } else {
            byNode.set(item.node_id, item);
            order.push(item.node_id);
          }
        }
      }

      return order
        .map((id) => byNode.get(id))
        .filter((entry): entry is LearningMemoryItem => Boolean(entry));
    },

    replaceRepoItems: (repoId, incoming) => {
      if (!repoId) return;
      for (const [k, v] of Array.from(items.entries())) {
        if (v.repo_id === repoId) {
          items.delete(k);
        }
      }
      for (const raw of incoming) {
        const normalized = normalizeLearningMemory(raw);
        if (normalized.repo_id && normalized.node_id) {
          items.set(memoryKey(normalized.repo_id, normalized.node_id), normalized);
        }
      }
      notify();
    },

    clear: () => {
      items.clear();
      if (enableStorage && typeof window !== "undefined" && window.localStorage) {
        try {
          window.localStorage.removeItem(storageKey);
        } catch {
          // ignore
        }
      }
      notify();
    },
  };
}

export const learningMemoryStore = createLearningMemoryStore({
  storageKey: "code-assisant:f24-learning-memory:v1",
  enableStorage: true,
});

export async function persistOneLinerUpdate(
  store: LearningMemoryStore,
  item: LearningMemoryItem,
  nextOneLiner: string,
  persistence: LearningMemoryPersistence = defaultLearningMemoryPersistence
): Promise<LearningMemoryItem> {
  const updated = updateOneLiner(item, nextOneLiner);
  store.setItem(updated);

  if (!updated.repo_id || !updated.node_id) return updated;

  const saved = await persistence.upsertMemory(
    updated.repo_id,
    updated.node_id,
    buildUpsertPayload(updated)
  );
  const reconciled: LearningMemoryItem = {
    ...updated,
    ...normalizeLearningMemory(saved),
    file_path: updated.file_path ?? saved.file_path,
    confusions:
      Array.isArray(saved.confusions) && saved.confusions.length > 0
        ? normalizeLearningMemory(saved).confusions
        : updated.confusions,
  };
  store.setItem(reconciled);
  return reconciled;
}

export async function persistRelationsUpdate(
  store: LearningMemoryStore,
  item: LearningMemoryItem,
  upstream: string[],
  downstream: string[],
  persistence: LearningMemoryPersistence = defaultLearningMemoryPersistence
): Promise<LearningMemoryItem> {
  const updated = updateRelations(item, upstream, downstream);
  store.setItem(updated);

  if (!updated.repo_id || !updated.node_id) return updated;

  const saved = await persistence.upsertMemory(
    updated.repo_id,
    updated.node_id,
    buildUpsertPayload(updated)
  );
  const reconciled: LearningMemoryItem = {
    ...updated,
    ...normalizeLearningMemory(saved),
    file_path: updated.file_path ?? saved.file_path,
    confusions:
      Array.isArray(saved.confusions) && saved.confusions.length > 0
        ? normalizeLearningMemory(saved).confusions
        : updated.confusions,
  };
  store.setItem(reconciled);
  return reconciled;
}

export async function persistMasteryChange(
  store: LearningMemoryStore,
  item: LearningMemoryItem,
  nextMastery: MasteryInput,
  persistence: LearningMemoryPersistence = defaultLearningMemoryPersistence
): Promise<LearningMemoryItem> {
  const updated = switchMastery(item, nextMastery);
  store.setItem(updated);

  if (!updated.repo_id || !updated.node_id) return updated;

  const saved = await persistence.upsertMemory(
    updated.repo_id,
    updated.node_id,
    buildUpsertPayload(updated)
  );
  const reconciled: LearningMemoryItem = {
    ...updated,
    ...normalizeLearningMemory(saved),
    file_path: updated.file_path ?? saved.file_path,
    confusions:
      Array.isArray(saved.confusions) && saved.confusions.length > 0
        ? normalizeLearningMemory(saved).confusions
        : updated.confusions,
  };
  store.setItem(reconciled);
  return reconciled;
}

export async function persistAddConfusion(
  store: LearningMemoryStore,
  item: LearningMemoryItem,
  input: AppendConfusionInput,
  persistence: LearningMemoryPersistence = defaultLearningMemoryPersistence
): Promise<LearningMemoryItem> {
  const question = input.question.trim();
  if (!question) return item;

  const optimistic = appendConfusion(item, input);
  const tempNote = optimistic.confusions[optimistic.confusions.length - 1];
  store.setItem(optimistic);

  if (!item.repo_id || !item.node_id) return optimistic;

  const reqPayload: CreateConfusionRequest = {
    question,
    line_range: input.line_range?.trim() || undefined,
    resolved: input.resolved ?? false,
  };

  let created: ConfusionNote;
  try {
    created = await persistence.addConfusion(item.repo_id, item.node_id, reqPayload);
  } catch (err) {
    // 后端或 Mock 中该节点尚未建档时先 PUT 建档，再补写困惑
    if (err instanceof ApiClientError && err.status === 404) {
      await persistence.upsertMemory(item.repo_id, item.node_id, buildUpsertPayload(item));
      created = await persistence.addConfusion(item.repo_id, item.node_id, reqPayload);
    } else {
      throw err;
    }
  }

  const reconciled: LearningMemoryItem = {
    ...optimistic,
    confusions: optimistic.confusions.map((c) => (c.id === tempNote.id ? created : c)),
    updated_at: new Date().toISOString(),
  };
  store.setItem(reconciled);
  return reconciled;
}

export async function persistUpdateConfusion(
  store: LearningMemoryStore,
  item: LearningMemoryItem,
  confusionId: string,
  patch: EditConfusionPatch,
  persistence: LearningMemoryPersistence = defaultLearningMemoryPersistence
): Promise<LearningMemoryItem> {
  const optimistic = editConfusion(item, confusionId, patch);
  store.setItem(optimistic);

  if (!item.repo_id || !item.node_id) return optimistic;

  const updateReq: UpdateConfusionRequest = {};
  if (patch.resolved !== undefined) updateReq.resolved = patch.resolved;
  if (patch.answer !== undefined) updateReq.answer = patch.answer ?? "";

  try {
    const saved = await persistence.updateConfusion(item.repo_id, confusionId, updateReq);
    const reconciled: LearningMemoryItem = {
      ...optimistic,
      confusions: optimistic.confusions.map((c) =>
        c.id === confusionId
          ? {
              ...c,
              resolved: saved.resolved,
              answer: saved.answer ?? c.answer,
              question: patch.question?.trim() ? patch.question.trim() : saved.question || c.question,
            }
          : c
      ),
      updated_at: new Date().toISOString(),
    };
    store.setItem(reconciled);
    return reconciled;
  } catch (err) {
    // 若离线样例或尚未同步至远端的本地困惑 ID 触发 404，保留本地更新状态不崩溃
    if (err instanceof ApiClientError && err.status === 404) {
      return optimistic;
    }
    throw err;
  }
}
