import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "../../api";
import type { IdeContextEvent, IdeContextLatestResponse } from "../../contracts/types";
import {
  IDE_CONTEXT_CUSTOM_EVENT,
  getIdeContextFingerprint,
  isNewIdeContextEvent,
} from "./ideBridgeUtils";

export interface UseIdeContextPollingOptions {
  enabled: boolean;
  intervalMs?: number;
  initialEvent?: IdeContextEvent | null;
  bootstrapCompleted?: boolean;
  fetchLatest?: () => Promise<IdeContextLatestResponse>;
  onNewEvent: (evt: IdeContextEvent, isInitial: boolean) => void;
  onPollSuccess?: (evt: IdeContextEvent | null) => void;
  onPollError?: (message: string) => void;
}

export interface UseIdeContextPollingResult {
  polling: boolean;
  lastPolledAt: string | null;
  pollNow: () => Promise<IdeContextEvent | null>;
}

const DEFAULT_POLL_INTERVAL_MS = 3000;

export function useIdeContextPolling({
  enabled,
  intervalMs = DEFAULT_POLL_INTERVAL_MS,
  initialEvent = null,
  bootstrapCompleted = false,
  fetchLatest,
  onNewEvent,
  onPollSuccess,
  onPollError,
}: UseIdeContextPollingOptions): UseIdeContextPollingResult {
  const [polling, setPolling] = useState(false);
  const [lastPolledAt, setLastPolledAt] = useState<string | null>(null);

  const lastSeenRef = useRef<string | null>(getIdeContextFingerprint(initialEvent));
  const initializedRef = useRef<boolean>(Boolean(initialEvent));
  const inFlightRef = useRef(false);

  const fetchRef = useRef(fetchLatest);
  fetchRef.current = fetchLatest;
  const onNewEventRef = useRef(onNewEvent);
  onNewEventRef.current = onNewEvent;
  const onPollSuccessRef = useRef(onPollSuccess);
  onPollSuccessRef.current = onPollSuccess;
  const onPollErrorRef = useRef(onPollError);
  onPollErrorRef.current = onPollError;

  // 同步外部引导加载产生的初始事件基线，避免首次挂载误触发自动跳转，
  // 同时确保引导加载完成后（即使 initialEvent 为 null）后续新推入的事件能立即自动定位
  useEffect(() => {
    const fp = getIdeContextFingerprint(initialEvent);
    if (fp && !lastSeenRef.current) {
      lastSeenRef.current = fp;
      initializedRef.current = true;
    } else if (bootstrapCompleted && !initializedRef.current) {
      initializedRef.current = true;
    }
  }, [bootstrapCompleted, initialEvent]);

  const handleIncoming = useCallback((evt: IdeContextEvent | null, allowInitialBaseline: boolean) => {
    if (!evt) {
      if (!initializedRef.current) {
        initializedRef.current = true;
      }
      return;
    }
    const fp = getIdeContextFingerprint(evt);
    if (!fp) return;

    if (!initializedRef.current && allowInitialBaseline) {
      initializedRef.current = true;
      lastSeenRef.current = fp;
      onNewEventRef.current(evt, true);
      return;
    }

    if (isNewIdeContextEvent(evt, lastSeenRef.current)) {
      initializedRef.current = true;
      lastSeenRef.current = fp;
      onNewEventRef.current(evt, false);
    }
  }, []);

  const pollNow = useCallback(async (): Promise<IdeContextEvent | null> => {
    if (inFlightRef.current) return null;
    inFlightRef.current = true;
    setPolling(true);
    try {
      const fetcher = fetchRef.current ?? (() => apiClient.getLatestIdeContext());
      const res = await fetcher();
      const evt = res?.event ?? null;
      setLastPolledAt(new Date().toISOString());
      onPollSuccessRef.current?.(evt);
      handleIncoming(evt, !initializedRef.current);
      return evt;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onPollErrorRef.current?.(msg);
      return null;
    } finally {
      inFlightRef.current = false;
      setPolling(false);
    }
  }, [handleIncoming]);

  // 定时轮询 /api/ide/context/latest
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const safeInterval = Math.max(300, intervalMs);
    const timer = window.setInterval(() => {
      void pollNow();
    }, safeInterval);
    return () => {
      window.clearInterval(timer);
    };
  }, [enabled, intervalMs, pollNow]);

  // 监听实时推送自定义事件（用于本地桥接脚本或 E2E 实时注入）
  useEffect(() => {
    if (typeof window === "undefined") return;
    const listener = (event: Event) => {
      const custom = event as CustomEvent<IdeContextEvent>;
      if (custom.detail && typeof custom.detail.relative_path === "string") {
        setLastPolledAt(new Date().toISOString());
        onPollSuccessRef.current?.(custom.detail);
        handleIncoming(custom.detail, false);
      }
    };
    window.addEventListener(IDE_CONTEXT_CUSTOM_EVENT, listener);
    return () => {
      window.removeEventListener(IDE_CONTEXT_CUSTOM_EVENT, listener);
    };
  }, [handleIncoming]);

  return {
    polling,
    lastPolledAt,
    pollNow,
  };
}
