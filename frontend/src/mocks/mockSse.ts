import type { GuideStreamEvent, GuideStreamRequest } from "../contracts/types";
import { MOCK_OPENUI_LANG_SCRIPT } from "./fixtures";

export interface MockSseOptions {
  signal?: AbortSignal;
  chunkDelayMs?: number;
  simulateInjectionError?: boolean;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function splitIntoChunks(script: string, chunkSize = 140): string[] {
  const lines = script.split("\n");
  const chunks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const lineWithNewline = i < lines.length - 1 ? `${lines[i]}\n` : lines[i];
    for (let offset = 0; offset < lineWithNewline.length; offset += chunkSize) {
      chunks.push(lineWithNewline.slice(offset, offset + chunkSize));
    }
  }
  return chunks;
}

/**
 * 本地 OpenUI Lang SSE 模拟器（严格对齐 docs/spec.md#sse--openui-lang-流式生成契约）
 * 依次推送：meta -> tool_event -> openui_delta -> done（或 error）
 */
export async function* streamMockGuide(
  req: GuideStreamRequest,
  options?: MockSseOptions
): AsyncGenerator<GuideStreamEvent, void, unknown> {
  const signal = options?.signal;
  const chunkDelayMs = options?.chunkDelayMs ?? 55;
  const traceId = `tr_mock_sse_${Date.now()}`;
  const model = req.model || "deepseek-chat";
  const startedAt = Date.now();

  yield {
    event: "meta",
    data: {
      trace_id: traceId,
      model,
      prompt_version: "openui_system_v1",
    },
  };

  await sleep(chunkDelayMs * 2, signal);

  yield {
    event: "tool_event",
    data: {
      step: 1,
      tool: "extract_architecture_map",
      status: "ok",
      summary: `静态分析 ${req.reference_repo_id || "repo_ref_01"} 骨架主链路（隐藏 14 个胶水文件）`,
    },
  };

  await sleep(chunkDelayMs * 2, signal);

  yield {
    event: "tool_event",
    data: {
      step: 2,
      tool: "read_code_slice",
      status: "ok",
      summary: `读取 ${req.active_file || "langgraph/pregel/loop.py"} L8-L22 源码切片`,
    },
  };

  if (options?.simulateInjectionError) {
    await sleep(chunkDelayMs * 2, signal);
    yield {
      event: "error",
      data: {
        code: "PROMPT_INJECTION_BLOCKED",
        message: "服务端输出校验拦截到非白名单动作或越权写入指令。",
        trace_id: traceId,
      },
    };
    return;
  }

  const chunks = splitIntoChunks(MOCK_OPENUI_LANG_SCRIPT, 160);
  for (const delta of chunks) {
    await sleep(chunkDelayMs, signal);
    yield {
      event: "openui_delta",
      data: { delta },
    };
  }

  await sleep(chunkDelayMs, signal);

  yield {
    event: "done",
    data: {
      trace_id: traceId,
      finish_reason: "completed",
      token_usage: {
        prompt_tokens: 1820,
        completion_tokens: 640,
        total_tokens: 2460,
      },
      latency_ms: Math.max(120, Date.now() - startedAt),
    },
  };
}
