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

let viteServer;
let syntaxMod;
let mappingMod;
let dualPaneMod;
let cardViewMod;
let fixturesMod;
let rendererMod;

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  fixturesMod = await viteServer.ssrLoadModule("/src/mocks/fixtures.ts");
  rendererMod = await viteServer.ssrLoadModule("/src/openui/OpenUIRenderer.tsx");
  cardViewMod = await viteServer.ssrLoadModule("/src/openui/components/MentalModelCardView.tsx");
  syntaxMod = await viteServer.ssrLoadModule("/src/features/mental-model/syntaxHighlight.ts");
  mappingMod = await viteServer.ssrLoadModule("/src/features/mental-model/mappingModel.ts");
  dualPaneMod = await viteServer.ssrLoadModule("/src/features/mental-model/MentalModelDualPane.tsx");
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

describe("F20: Syntax highlighting for Python and TypeScript", () => {
  it("detects Python and TypeScript languages from file paths and hints", () => {
    assert.equal(syntaxMod.detectCodeLanguage("langgraph/pregel/loop.py"), "python");
    assert.equal(syntaxMod.detectCodeLanguage("src/runtime/scheduler.ts"), "typescript");
    assert.equal(syntaxMod.detectCodeLanguage("src/App.tsx"), "typescript");
    assert.equal(syntaxMod.detectCodeLanguage("script.js"), "typescript");
    assert.equal(syntaxMod.detectCodeLanguage("unknown.txt", "python"), "python");
  });

  it("tokenizes Python lines with keywords, functions, strings, comments, numbers & decorators", () => {
    const samples = [
      "def tick(self, tasks):",
      "    # 1. 筛选本轮就绪任务",
      '    label = "ready_batch"',
      "    return self.step < 25",
      "@dataclass",
    ];

    for (const line of samples) {
      const tokens = syntaxMod.tokenizeCodeLine(line, "python");
      assert.equal(
        tokens.map((t) => t.text).join(""),
        line,
        `Round-trip mismatch for Python line: ${line}`
      );
    }

    const defTokens = syntaxMod.tokenizeCodeLine("def tick(self, tasks):", "python");
    assert.ok(defTokens.some((t) => t.kind === "keyword" && t.text === "def"));
    assert.ok(defTokens.some((t) => t.kind === "function" && t.text === "tick"));
    assert.ok(defTokens.some((t) => t.kind === "keyword" && t.text === "self"));

    const commentTokens = syntaxMod.tokenizeCodeLine("    # 同步屏障提交", "python");
    assert.ok(commentTokens.some((t) => t.kind === "comment" && t.text.includes("同步屏障提交")));

    const decoratorTokens = syntaxMod.tokenizeCodeLine("@dataclass", "python");
    assert.ok(decoratorTokens.some((t) => t.kind === "decorator" && t.text === "@dataclass"));
  });

  it("tokenizes TypeScript lines with keywords, types, strings, comments & numbers", () => {
    const samples = [
      "export class SimpleScheduler {",
      "  async runAll(tasks: TaskNode[], state: Record<string, unknown>) {",
      "    // TODO: 缺少最大步数预算硬停",
      "    this.step += 1;",
    ];

    for (const line of samples) {
      const tokens = syntaxMod.tokenizeCodeLine(line, "typescript");
      assert.equal(
        tokens.map((t) => t.text).join(""),
        line,
        `Round-trip mismatch for TS line: ${line}`
      );
    }

    const clsTokens = syntaxMod.tokenizeCodeLine("export class SimpleScheduler {", "typescript");
    assert.ok(clsTokens.some((t) => t.kind === "keyword" && t.text === "export"));
    assert.ok(clsTokens.some((t) => t.kind === "keyword" && t.text === "class"));
    assert.ok(clsTokens.some((t) => t.kind === "type" && t.text === "SimpleScheduler"));

    const commentTokens = syntaxMod.tokenizeCodeLine("  // TODO: guard", "typescript");
    assert.ok(commentTokens.some((t) => t.kind === "comment"));
  });
});

describe("F20: Bidirectional line mapping model & source window builder", () => {
  it("normalizes MentalModelCard contract fixture and indexes bidirectional line mappings", () => {
    const contractModel = readJson("fixtures/MentalModelCard.json");
    const normalized = mappingMod.normalizeMentalModelData(contractModel);

    assert.equal(normalized.title, contractModel.title);
    assert.equal(normalized.motivation, contractModel.design_motivation);
    assert.equal(normalized.sourceRef.repoId, "repo_ref_01");
    assert.equal(normalized.sourceRef.filePath, "engine/loop.py");
    assert.equal(normalized.sourceRef.startLine, 12);
    assert.equal(normalized.sourceRef.endLine, 36);
    assert.equal(normalized.pseudoLines.length, 15);
    assert.equal(normalized.pseudoRangeStatus, "in_range");
    assert.equal(normalized.mappings.length, 5);

    const index = mappingMod.buildMappingIndex(normalized.mappings);
    // Pseudo -> Source
    const fromPseudo = index.findByPseudoLine(5);
    assert.ok(fromPseudo);
    assert.equal(fromPseudo.source_line, 19);
    assert.match(fromPseudo.note, /只读快照/);

    // Source -> Pseudo
    const fromSource = index.findBySourceLine(31);
    assert.ok(fromSource);
    assert.equal(fromSource.pseudo_line, 13);
    assert.match(fromSource.note, /集中提交/);
  });

  it("builds numbered display lines from FileSliceResponse and falls back gracefully when offline", () => {
    const mockModel = mappingMod.normalizeMentalModelData(fixturesMod.MOCK_MENTAL_MODEL);
    const mockSlice = {
      ...fixturesMod.MOCK_FILES.repo_ref_01["langgraph/pregel/loop.py"],
      start_line: 1,
      end_line: 24,
    };

    const realLines = mappingMod.buildSourceDisplayLines(
      mockModel.sourceRef,
      mockModel.mappings,
      mockSlice
    );
    assert.equal(realLines.length, 24);
    assert.equal(realLines[0].lineNo, 1);
    assert.equal(realLines[0].inFocusRange, false);
    assert.equal(realLines[7].lineNo, 8);
    assert.equal(realLines[7].inFocusRange, true);
    assert.match(realLines[7].text, /def tick/);
    assert.equal(realLines[7].isPlaceholder, false);

    // Offline fixture whose file is not in MOCK_FILES
    const contractModel = mappingMod.normalizeMentalModelData(
      readJson("fixtures/MentalModelCard.json")
    );
    const fallbackLines = mappingMod.buildSourceDisplayLines(
      contractModel.sourceRef,
      contractModel.mappings,
      null
    );
    assert.ok(fallbackLines.length >= 25);
    assert.equal(fallbackLines[0].lineNo, 12);
    assert.equal(fallbackLines[fallbackLines.length - 1].lineNo, 36);
    const line19 = fallbackLines.find((l) => l.lineNo === 19);
    assert.ok(line19);
    assert.equal(line19.isPlaceholder, true);
    assert.match(line19.text, /只读快照/);
  });

  it("resolves bidirectional active mapping state on hover and pin toggle", () => {
    const normalized = mappingMod.normalizeMentalModelData(fixturesMod.MOCK_MENTAL_MODEL);
    const index = mappingMod.buildMappingIndex(normalized.mappings);

    // Hovering pseudo line 7 highlights source line 10
    const hovered = mappingMod.resolveActiveMappingState(index, null, {
      side: "pseudo",
      line: 7,
    });
    assert.ok(hovered);
    assert.equal(hovered.pseudoLine, 7);
    assert.equal(hovered.sourceLine, 10);
    assert.equal(hovered.isPinned, false);

    // Pinning source line 19 highlights pseudo line 16
    const pinned = mappingMod.resolveActiveMappingState(index, { side: "source", line: 19 }, null);
    assert.ok(pinned);
    assert.equal(pinned.pseudoLine, 16);
    assert.equal(pinned.sourceLine, 19);
    assert.equal(pinned.isPinned, true);

    // Toggle pin logic
    const nextPin = mappingMod.togglePinnedSelection({ side: "source", line: 19 }, {
      side: "pseudo",
      line: 16,
    }, index);
    assert.equal(nextPin, null);
  });
});

describe("F20: Dual-pane MentalModelCardView & MentalModelDualPane rendering", () => {
  it("renders left source code + right 15-50 line minimal pseudocode dual-pane with syntax tokens and motivation card", () => {
    const mockSlice = {
      ...fixturesMod.MOCK_FILES.repo_ref_01["langgraph/pregel/loop.py"],
      start_line: 1,
      end_line: 24,
    };

    const html = renderToStaticMarkup(
      React.createElement(dualPaneMod.MentalModelDualPane, {
        data: fixturesMod.MOCK_MENTAL_MODEL,
        sourceSlice: mockSlice,
        isStreaming: false,
        initialPinnedMapping: { side: "pseudo", line: 7 },
      })
    );

    assert.match(html, /data-openui-component="MentalModelCard"/);
    assert.match(html, /data-testid="mental-dual-pane"/);
    assert.match(html, /data-layout="dual"/);
    assert.match(html, /data-testid="mental-source-pane"/);
    assert.match(html, /data-testid="mental-pseudo-pane"/);
    assert.match(html, /data-testid="mental-motivation-card"/);
    assert.match(html, /data-testid="mental-motivation-toggle"/);
    assert.match(html, /data-testid="mental-open-source-btn"/);
    assert.match(html, /data-testid="mental-run-trace-btn"/);
    assert.match(html, /data-testid="mental-jump-ide-btn"/);

    // Syntax highlighting token classes rendered in both panes
    assert.match(html, /mm-tok--keyword/);
    assert.match(html, /mm-tok--comment/);
    assert.match(html, /mm-tok--function/);

    // Line numbers rendered
    assert.match(html, /data-testid="source-line-8"/);
    assert.match(html, /data-testid="source-line-10"/);
    assert.match(html, /data-testid="pseudo-line-1"/);
    assert.match(html, /data-testid="pseudo-line-7"/);

    // Bidirectional highlight active on BOTH pseudo line 7 and source line 10
    assert.match(html, /data-testid="pseudo-line-7"[^>]*data-highlighted="true"/);
    assert.match(html, /data-testid="source-line-10"[^>]*data-highlighted="true"/);
    assert.match(html, /data-testid="mental-active-mapping-banner"/);
    assert.match(html, /P7.*L10/);
  });

  it("renders TypeScript source + minimal mental model with TS syntax coloring", () => {
    const tsSlice = {
      ...fixturesMod.MOCK_FILES.repo_ws_01["src/runtime/scheduler.ts"],
      start_line: 1,
      end_line: 20,
    };
    const tsModel = {
      title: "SimpleScheduler 串行调度极简模型",
      design_motivation: "通过顺序 await 执行任务并累积 step 计数，当前缺少单步屏障提交与步数上限。",
      source_ref: {
        repo_id: "repo_ws_01",
        file_path: "src/runtime/scheduler.ts",
        start_line: 6,
        end_line: 16,
      },
      minimal_pseudocode: [
        "async function runSchedule(tasks: TaskNode[], state: State) {",
        "  let step = 0;",
        "  for (const task of tasks) {",
        "    const delta = await task.run(state);",
        "    Object.assign(state, delta);",
        "    step += 1;",
        "  }",
        "  return { step, state };",
        "}",
        "// 改进目标：收集 stagedWrites",
        "// 1. 隔离同轮任务读取",
        "// 2. 屏障阶段统一合并",
        "// 3. 限制 maxSteps 防止死循环",
        "// 4. 触发 checkpoint 快照",
        "// 5. 返回确定性新状态",
      ].join("\n"),
      line_mappings: [
        { pseudo_line: 4, source_line: 10, note: "执行单个异步任务获取增量 delta" },
        { pseudo_line: 5, source_line: 11, note: "直接原地合并至共享 state（待改为屏障提交）" },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(cardViewMod.MentalModelCardView, {
        data: tsModel,
        sourceSlice: tsSlice,
        isStreaming: false,
      })
    );

    assert.match(html, /TypeScript/i);
    assert.match(html, /SimpleScheduler/);
    assert.match(html, /mm-tok--keyword/);
    assert.match(html, /mm-tok--type/);
    assert.match(html, /data-testid="source-line-10"/);
    assert.match(html, /data-testid="pseudo-line-4"/);
  });

  it("defends MentalModelCardView against streaming & malformed/partial nested props", () => {
    const partialPayloads = [
      undefined,
      null,
      {},
      { title: "流式标题片段" },
      { title: "partial", source_ref: null, minimal_pseudocode: null, line_mappings: null },
      { title: "partial", source_ref: {}, line_mappings: [null, {}] },
      {
        title: "bad numbers",
        design_motivation: 42,
        source_ref: { repo_id: "r1", file_path: "a.py", start_line: -10, end_line: 0 },
        minimal_pseudocode: "x = 1",
        line_mappings: [
          { pseudo_line: "bad", source_line: Number.NaN, note: null },
          { pseudo_line: 1, source_line: 1, note: "ok" },
        ],
      },
    ];

    for (const payload of partialPayloads) {
      assert.doesNotThrow(() => {
        const html = renderToStaticMarkup(
          React.createElement(cardViewMod.MentalModelCardView, {
            data: payload,
            isStreaming: true,
          })
        );
        assert.match(html, /data-openui-component="MentalModelCard"/);
      }, `MentalModelCardView crashed on partial payload: ${JSON.stringify(payload)}`);
    }

    // Streaming mode disables navigation & trace execution buttons
    const streamingHtml = renderToStaticMarkup(
      React.createElement(cardViewMod.MentalModelCardView, {
        data: fixturesMod.MOCK_MENTAL_MODEL,
        isStreaming: true,
      })
    );
    assert.match(streamingHtml, /data-testid="mental-open-source-btn"[^>]*disabled/);
    assert.match(streamingHtml, /data-testid="mental-run-trace-btn"[^>]*disabled/);
  });

  it("renders dual-pane MentalModelCard seamlessly inside OpenUIRenderer", () => {
    const html = renderToStaticMarkup(
      React.createElement(rendererMod.OpenUIRenderer, {
        response: fixturesMod.MOCK_OPENUI_LANG_SCRIPT,
        isStreaming: false,
      })
    );
    assert.match(html, /data-openui-component="MentalModelCard"/);
    assert.match(html, /data-testid="mental-dual-pane"/);
    assert.match(html, /data-testid="mental-source-pane"/);
    assert.match(html, /data-testid="mental-pseudo-pane"/);
    assert.match(html, /data-testid="mental-motivation-card"/);
  });
});
