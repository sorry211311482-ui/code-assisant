import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "../../../..");
const contractsRoot = path.resolve(frontendRoot, "../contracts");

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(contractsRoot, relPath), "utf8"));
}

const STEP_TRACE_REAL = readJson("fixtures/StepTrace.json");
const STEP_TRACE_SIMULATED = readJson("fixtures/StepTrace.simulated.json");

const STEP_TRACE_TRUNCATED_EXCEPTION = {
  trace_id: "st_trunc_exc_01",
  repo_id: "repo_ref_01",
  file_path: "engine/runner.py",
  language: "python",
  entry_symbol: "execute_batch",
  mode: "real",
  fallback_reason: null,
  code_lines: [
    { line: 10, text: "def execute_batch(items):" },
    { line: 11, text: "    queue = list(items)" },
    { line: 12, text: "    result = process_item(queue.pop(0))" },
    { line: 13, text: "    return result" },
    { line: 20, text: "def process_item(item):" },
    { line: 21, text: "    raise ValueError('empty payload')" },
  ],
  mocked_calls: [
    {
      step_index: 1,
      target: "http.post",
      kind: "http_mock",
      args_summary: "url='https://api.example.com/run'",
      mock_return: '{"status": 200}',
    },
  ],
  steps: [
    {
      index: 0,
      line: 10,
      function: "execute_batch",
      event: "call",
      locals_snapshot: { items: ["a", "b"] },
      locals_diff: { added: { items: ["a", "b"] }, changed: {}, removed: [] },
      structure_events: [],
      stdout_delta: "",
      explanation: "进入批处理入口函数",
    },
    {
      index: 1,
      line: 11,
      function: "execute_batch",
      event: "line",
      locals_snapshot: { items: ["a", "b"], queue: ["a", "b"], temp_flag: true },
      locals_diff: {
        added: { queue: ["a", "b"], temp_flag: true },
        changed: {},
        removed: [],
      },
      structure_events: [{ target: "queue", op: "init", summary: "初始化队列长度 2" }],
      stdout_delta: "queued 2 items\n",
      explanation: "复制输入到执行队列",
    },
    {
      index: 2,
      line: 20,
      function: "process_item",
      event: "call",
      locals_snapshot: { items: ["a", "b"], queue: ["b"], item: "a" },
      locals_diff: {
        added: { item: "a" },
        changed: { queue: { before: "['a', 'b']", after: "['b']" } },
        removed: ["temp_flag"],
      },
      structure_events: [{ target: "queue", op: "pop", summary: "出队元素 'a'" }],
      stdout_delta: "",
      explanation: "调用子函数处理队头元素",
    },
    {
      index: 3,
      line: 21,
      function: "process_item",
      event: "exception",
      locals_snapshot: { item: "a", error: "ValueError: empty payload" },
      locals_diff: {
        added: { error: "ValueError: empty payload" },
        changed: {},
        removed: [],
      },
      structure_events: [],
      stdout_delta: "ERROR: empty payload\n",
      explanation: "载荷校验失败并抛出 ValueError",
    },
  ],
  truncated: true,
  duration_ms: 48,
};

let viteServer;
let utilsMod;
let playerMod;
let viewMod;

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  utilsMod = await viteServer.ssrLoadModule("/src/features/step-player/stepTraceUtils.ts");
  playerMod = await viteServer.ssrLoadModule("/src/features/step-player/StepExecutionPlayer.tsx");
  viewMod = await viteServer.ssrLoadModule("/src/openui/components/StepExecutionPlayerView.tsx");
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

describe("F21: StepExecutionPlayer state machine & playback controls", () => {
  it("supports prev, next, reset, timeline jump, speed change, and auto-play tick/pause", () => {
    const { createInitialPlayerState, stepPlayerReducer, speedToIntervalMs } = utilsMod;
    const total = STEP_TRACE_REAL.steps.length; // 5 steps (0..4)

    let state = createInitialPlayerState();
    assert.equal(state.stepIndex, 0);
    assert.equal(state.isPlaying, false);
    assert.equal(state.speed, 1);

    // Next & Prev clamping
    state = stepPlayerReducer(state, { type: "prev" }, total);
    assert.equal(state.stepIndex, 0);

    state = stepPlayerReducer(state, { type: "next" }, total);
    assert.equal(state.stepIndex, 1);

    // Timeline jump
    state = stepPlayerReducer(state, { type: "jump", index: 3 }, total);
    assert.equal(state.stepIndex, 3);

    // Out-of-range timeline jump clamps cleanly
    state = stepPlayerReducer(state, { type: "jump", index: 99 }, total);
    assert.equal(state.stepIndex, 4);

    // Toggle play at last step restarts from 0 and enters playing state
    state = stepPlayerReducer(state, { type: "togglePlay" }, total);
    assert.equal(state.isPlaying, true);
    assert.equal(state.stepIndex, 0);

    // Auto-play ticks advance step by step and auto-pause at last step
    for (let expected = 1; expected < total; expected++) {
      state = stepPlayerReducer(state, { type: "tick" }, total);
      assert.equal(state.stepIndex, expected);
    }
    assert.equal(state.stepIndex, total - 1);
    assert.equal(state.isPlaying, false, "Auto-play must pause when reaching the last step");

    // Reset jumps back to 0 and pauses
    state = stepPlayerReducer(state, { type: "togglePlay" }, total);
    state = stepPlayerReducer(state, { type: "tick" }, total);
    state = stepPlayerReducer(state, { type: "reset" }, total);
    assert.equal(state.stepIndex, 0);
    assert.equal(state.isPlaying, false);

    // Speed options map to expected intervals
    state = stepPlayerReducer(state, { type: "setSpeed", speed: 2 }, total);
    assert.equal(state.speed, 2);
    assert.ok(speedToIntervalMs(0.5) > speedToIntervalMs(1));
    assert.ok(speedToIntervalMs(1) > speedToIntervalMs(2));
  });
});

describe("F21: Variable Diff (added / changed / removed / unchanged) & Call Stack", () => {
  it("classifies added, changed (with inferred before->after), removed, and unchanged variables", () => {
    const { normalizeStepTrace, computeVariableDiffRows } = utilsMod;

    // StepTrace.json step 3 has changed.replies = ["[MOCKED_LLM_RESPONSE]"] (without explicit before)
    const realTrace = normalizeStepTrace(STEP_TRACE_REAL);
    const step3Rows = computeVariableDiffRows(realTrace.steps, 3);
    const repliesRow = step3Rows.find((r) => r.name === "replies");
    const promptRow = step3Rows.find((r) => r.name === "prompt");
    assert.ok(repliesRow, "Expected replies variable row");
    assert.equal(repliesRow.kind, "changed");
    assert.equal(repliesRow.before, "[]", "Should infer before value from previous step snapshot");
    assert.match(repliesRow.after, /MOCKED_LLM_RESPONSE/);
    assert.ok(promptRow, "Expected unchanged prompt variable row");
    assert.equal(promptRow.kind, "unchanged");

    // Explicit before/after object + added + removed in STEP_TRACE_TRUNCATED_EXCEPTION step 2
    const excTrace = normalizeStepTrace(STEP_TRACE_TRUNCATED_EXCEPTION);
    const step2Rows = computeVariableDiffRows(excTrace.steps, 2);
    assert.equal(step2Rows.find((r) => r.name === "item")?.kind, "added");
    const queueRow = step2Rows.find((r) => r.name === "queue");
    assert.equal(queueRow?.kind, "changed");
    assert.equal(queueRow?.before, "['a', 'b']");
    assert.equal(queueRow?.after, "['b']");
    assert.equal(step2Rows.find((r) => r.name === "temp_flag")?.kind, "removed");
    assert.equal(step2Rows.find((r) => r.name === "items")?.kind, "unchanged");
  });

  it("reconstructs nested call stack frames and marks exception frame", () => {
    const { normalizeStepTrace, reconstructCallStack } = utilsMod;
    const excTrace = normalizeStepTrace(STEP_TRACE_TRUNCATED_EXCEPTION);

    const stackAt1 = reconstructCallStack(excTrace.steps, 1, excTrace.entry_symbol);
    assert.equal(stackAt1.length, 1);
    assert.equal(stackAt1[0].fn, "execute_batch");
    assert.equal(stackAt1[0].line, 11);

    const stackAt2 = reconstructCallStack(excTrace.steps, 2, excTrace.entry_symbol);
    assert.equal(stackAt2.length, 2);
    assert.equal(stackAt2[0].fn, "execute_batch");
    assert.equal(stackAt2[1].fn, "process_item");
    assert.equal(stackAt2[1].status, "call");

    const stackAt3 = reconstructCallStack(excTrace.steps, 3, excTrace.entry_symbol);
    assert.equal(stackAt3.length, 2);
    assert.equal(stackAt3[1].fn, "process_item");
    assert.equal(stackAt3[1].status, "exception");
  });
});

describe("F21: StepExecutionPlayer UI rendering contracts", () => {
  it("renders real sandbox mode with active line highlight, controls, timeline, diff, call stack & mock card", () => {
    const html = renderToStaticMarkup(
      React.createElement(playerMod.StepExecutionPlayer, {
        data: STEP_TRACE_REAL,
        initialStepIndex: 3,
      })
    );

    assert.match(html, /data-openui-component="StepExecutionPlayer"/);
    assert.match(html, /data-step-mode="real"/);
    assert.match(html, /data-testid="step-real-banner"/);
    assert.doesNotMatch(html, /data-testid="step-simulated-banner"/);
    assert.match(html, /沙箱真实执行/);

    // Controls & timeline
    assert.match(html, /data-testid="step-reset-btn"/);
    assert.match(html, /data-testid="step-prev-btn"/);
    assert.match(html, /data-testid="step-play-btn"/);
    assert.match(html, /data-testid="step-next-btn"/);
    assert.match(html, /data-testid="step-timeline-slider"/);
    assert.match(html, /Step 4 \/ 5/);

    // Active line L6 highlighted
    assert.match(html, /data-line="6"[^>]*data-active-line="true"|data-active-line="true"[^>]*data-line="6"/);

    // Variable Diff section with changed (orange) & unchanged rows
    assert.match(html, /data-testid="step-locals-diff"/);
    assert.match(html, /data-diff-kind="changed"/);
    assert.match(html, /data-diff-kind="unchanged"/);
    assert.match(html, /data-testid="step-locals-snapshot"/);

    // Call stack & structure events
    assert.match(html, /data-testid="step-call-stack"/);
    assert.match(html, /data-testid="step-structure-events"/);
    assert.match(html, /列表长度从 0 变为 1/);

    // Mocked call card
    assert.match(html, /data-testid="step-mocked-calls"/);
    assert.match(html, /llm\.complete/);
    assert.match(html, /\[MOCKED_LLM_RESPONSE\]/);
  });

  it("renders prominent amber simulated banner distinct from sandbox real mode", () => {
    const html = renderToStaticMarkup(
      React.createElement(viewMod.StepExecutionPlayerView, {
        data: STEP_TRACE_SIMULATED,
      })
    );

    assert.match(html, /data-step-mode="simulated"/);
    assert.match(html, /data-testid="step-simulated-banner"/);
    assert.doesNotMatch(html, /data-testid="step-real-banner"/);
    assert.match(html, /模拟推演（非真实运行）/);
    assert.match(html, /沙箱缺少项目使用的原生数据库驱动/);
    assert.match(html, /db\.load/);
    assert.match(html, /io_mock|I\/O Mock/);
  });

  it("renders truncation banner and exception step alert cleanly", () => {
    const html = renderToStaticMarkup(
      React.createElement(playerMod.StepExecutionPlayer, {
        data: STEP_TRACE_TRUNCATED_EXCEPTION,
        initialStepIndex: 3,
      })
    );

    assert.match(html, /data-testid="step-truncated-banner"/);
    assert.match(html, /200/);
    assert.match(html, /data-testid="step-exception-banner"/);
    assert.match(html, /ValueError/);
    assert.match(html, /data-step-event="exception"/);
    assert.match(html, /data-testid="step-stdout-panel"/);
    assert.match(html, /ERROR: empty payload/);
  });

  it("handles incomplete streaming props defensively without crashing", () => {
    const partials = [
      undefined,
      null,
      {},
      { mode: "simulated", code_lines: [null, {}], steps: [null, {}], mocked_calls: [{}] },
      { mode: "real", steps: [{ line: 1, locals_diff: null, locals_snapshot: null }] },
    ];
    for (const payload of partials) {
      assert.doesNotThrow(() => {
        const html = renderToStaticMarkup(
          React.createElement(viewMod.StepExecutionPlayerView, {
            data: payload,
            isStreaming: true,
          })
        );
        assert.equal(typeof html, "string");
      });
    }
  });
});
