import { useSyncExternalStore } from "react";

export type DataSourceMode = "mock" | "live";

const STORAGE_KEY = "code_assisant_data_source_mode";

function resolveDefaultMode(): DataSourceMode {
  const envFlag = import.meta.env.VITE_USE_MOCK;
  if (envFlag === "false" || envFlag === "0") {
    return "live";
  }
  return "mock";
}

function readInitialMode(): DataSourceMode {
  if (typeof window !== "undefined") {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "mock" || saved === "live") {
      return saved;
    }
  }
  return resolveDefaultMode();
}

let currentMode: DataSourceMode = readInitialMode();
const listeners = new Set<() => void>();

export function getDataSourceMode(): DataSourceMode {
  return currentMode;
}

export function isMockMode(): boolean {
  return currentMode === "mock";
}

export function setDataSourceMode(next: DataSourceMode): void {
  if (currentMode === next) return;
  currentMode = next;
  if (typeof window !== "undefined") {
    window.localStorage.setItem(STORAGE_KEY, next);
  }
  listeners.forEach((listener) => listener());
}

export function toggleDataSourceMode(): DataSourceMode {
  const next: DataSourceMode = currentMode === "mock" ? "live" : "mock";
  setDataSourceMode(next);
  return next;
}

export function subscribeDataSourceMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDataSourceMode(): {
  mode: DataSourceMode;
  isMock: boolean;
  setMode: (mode: DataSourceMode) => void;
  toggleMode: () => DataSourceMode;
  apiBaseUrl: string;
} {
  const mode = useSyncExternalStore(
    subscribeDataSourceMode,
    getDataSourceMode,
    resolveDefaultMode
  );
  return {
    mode,
    isMock: mode === "mock",
    setMode: setDataSourceMode,
    toggleMode: toggleDataSourceMode,
    apiBaseUrl: getApiBaseUrl(),
  };
}

export function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim();
  return configured ? configured.replace(/\/+$/, "") : "http://127.0.0.1:8000";
}
