import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "../../..");
const contractsRoot = path.resolve(frontendRoot, "../contracts");

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(contractsRoot, relPath), "utf8"));
}

const EXPECTED_WHITELIST = [
  "WorkspaceResponse",
  "ArchitectureMap",
  "MentalModelCard",
  "StepExecutionPlayer",
  "DualRepoDiff",
  "PatchConfirmCard",
  "LearningMemoryCard",
];

let viteServer;
let libraryMod;
let registryMod;
let actionsMod;
let rendererMod;
let scenariosMod;
let reactLangMod;

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  reactLangMod = await viteServer.ssrLoadModule("@openuidev/react-lang");
  libraryMod = await viteServer.ssrLoadModule("/src/openui/library.ts");
  registryMod = await viteServer.ssrLoadModule("/src/openui/registry.tsx");
  actionsMod = await viteServer.ssrLoadModule("/src/openui/actions.ts");
  rendererMod = await viteServer.ssrLoadModule("/src/openui/OpenUIRenderer.tsx");
  scenariosMod = await viteServer.ssrLoadModule("/src/openui/scenarios.ts");
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

describe("F18: OpenUI 7-component whitelist library & Zod schemas", () => {
  it("registers the exact 7 whitelisted components with WorkspaceResponse as root", () => {
    assert.deepEqual([...libraryMod.OPENUI_WHITELIST], EXPECTED_WHITELIST);
    assert.equal(libraryMod.codeGuideLibrary.root, "WorkspaceResponse");
    assert.deepEqual(
      Object.keys(libraryMod.codeGuideLibrary.components).sort(),
      [...EXPECTED_WHITELIST].sort()
    );
    assert.deepEqual(
      [...registryMod.getRegisteredComponentNames()].sort(),
      [...EXPECTED_WHITELIST].sort()
    );

    const jsonSchema = libraryMod.codeGuideLibrary.toJSONSchema();
    for (const name of EXPECTED_WHITELIST) {
      assert.ok(jsonSchema.$defs && name in jsonSchema.$defs, `Missing $def for ${name}`);
      assert.equal(registryMod.isWhitelistedComponent(name), true);
    }
    assert.equal(registryMod.isWhitelistedComponent("ShellExec"), false);
    assert.equal(registryMod.isWhitelistedComponent("RawHtml"), false);
  });

  it("validates all positive contract fixtures with Zod payload schemas", () => {
    const cases = [
      ["ArchitectureMap", readJson("fixtures/ArchitectureMap.json")],
      ["MentalModelCard", readJson("fixtures/MentalModelCard.json")],
      ["StepExecutionPlayer", readJson("fixtures/StepTrace.json")],
      ["StepExecutionPlayer", readJson("fixtures/StepTrace.simulated.json")],
      ["DualRepoDiff", readJson("fixtures/DualRepoDiff.json")],
      ["PatchConfirmCard", readJson("fixtures/PatchProposal.json")],
      ["LearningMemoryCard", readJson("fixtures/LearningMemory.json")],
    ];

    for (const [name, payload] of cases) {
      const result = libraryMod.validateComponentPayload(name, payload);
      assert.equal(
        result.success,
        true,
        `Expected valid fixture for ${name} to pass, got: ${JSON.stringify(result.errors)}`
      );
    }
  });

  it("rejects all invalid contract fixtures with Zod payload schemas", () => {
    const invalidCases = [
      ["ArchitectureMap", readJson("fixtures/invalid/ArchitectureMap.json")],
      ["MentalModelCard", readJson("fixtures/invalid/MentalModelCard.json")],
      ["StepExecutionPlayer", readJson("fixtures/invalid/StepTrace.json")],
      ["DualRepoDiff", readJson("fixtures/invalid/DualRepoDiff.json")],
      ["PatchConfirmCard", readJson("fixtures/invalid/PatchProposal.json")],
      ["LearningMemoryCard", readJson("fixtures/invalid/LearningMemory.json")],
    ];

    for (const [name, payload] of invalidCases) {
      const result = libraryMod.validateComponentPayload(name, payload);
      assert.equal(
        result.success,
        false,
        `Expected invalid fixture for ${name} to fail Zod validation`
      );
    }
  });
});

describe("F18: Streaming parsing, partial props guard & all-7 rendering", () => {
  it("parses and renders all 7 whitelisted components from contract fixtures without errors", () => {
    const arch = readJson("fixtures/ArchitectureMap.json");
    const model = readJson("fixtures/MentalModelCard.json");
    const stepReal = readJson("fixtures/StepTrace.json");
    const stepSim = readJson("fixtures/StepTrace.simulated.json");
    const diff = readJson("fixtures/DualRepoDiff.json");
    const patch = readJson("fixtures/PatchProposal.json");
    const memory = readJson("fixtures/LearningMemory.json");

    const script = [
      `root = WorkspaceResponse("全量 7 组件验收", "覆盖骨架图、心智模型、真实与模拟步进、双仓差异、补丁确认与学习记忆。", [c1, c2, c3, c4, c5, c6, c7])`,
      `c1 = ArchitectureMap(${JSON.stringify(arch)})`,
      `c2 = MentalModelCard(${JSON.stringify(model)})`,
      `c3 = StepExecutionPlayer(${JSON.stringify(stepReal)})`,
      `c4 = StepExecutionPlayer(${JSON.stringify(stepSim)})`,
      `c5 = DualRepoDiff(${JSON.stringify(diff)})`,
      `c6 = PatchConfirmCard(${JSON.stringify(patch)})`,
      `c7 = LearningMemoryCard(${JSON.stringify(memory)})`,
    ].join("\n");

    const parser = reactLangMod.createParser(
      libraryMod.codeGuideLibrary.toJSONSchema(),
      libraryMod.codeGuideLibrary.root
    );
    const parsed = parser.parse(script);
    assert.equal(parsed.meta.errors.length, 0, `Unexpected parse errors: ${JSON.stringify(parsed.meta.errors)}`);
    assert.ok(parsed.root, "Expected root WorkspaceResponse node");

    const html = renderToStaticMarkup(
      React.createElement(rendererMod.OpenUIRenderer, {
        response: script,
        isStreaming: false,
      })
    );
    assert.match(html, /全量 7 组件验收/);
    assert.match(html, /data-openui-component="ArchitectureMap"/);
    assert.match(html, /data-openui-component="MentalModelCard"/);
    assert.match(html, /data-openui-component="StepExecutionPlayer"/);
    assert.match(html, /模拟推演/);
    assert.match(html, /沙箱缺少项目使用的原生数据库驱动/);
    assert.match(html, /data-openui-component="DualRepoDiff"/);
    assert.match(html, /data-openui-component="PatchConfirmCard"/);
    assert.match(html, /data-openui-component="LearningMemoryCard"/);
  });

  it("handles chunked streaming replay of contracts/fixtures/OpenUIStreamEvents.json without crashing", () => {
    const events = readJson("fixtures/OpenUIStreamEvents.json");
    const deltas = events.filter((e) => e.event === "openui_delta").map((e) => e.data.delta);
    const fullScript = deltas.join("");

    let buffer = "";
    for (let i = 0; i < fullScript.length; i += 28) {
      buffer += fullScript.slice(i, i + 28);
      const html = renderToStaticMarkup(
        React.createElement(rendererMod.OpenUIRenderer, {
          response: buffer,
          isStreaming: true,
        })
      );
      assert.equal(typeof html, "string");
    }

    const finalHtml = renderToStaticMarkup(
      React.createElement(rendererMod.OpenUIRenderer, {
        response: fullScript,
        isStreaming: false,
      })
    );
    assert.match(finalHtml, /回顾任务调度/);
    assert.match(finalHtml, /data-openui-component="LearningMemoryCard"/);
    assert.match(finalHtml, /两个任务更新同一个键时/);
  });

  it("defends every whitelisted component against partial/incomplete streaming props", () => {
    const partialPayloads = [
      undefined,
      null,
      {},
      { repo_id: "r1", nodes: [null, {}], edges: [{}] },
      { title: "partial", source_ref: {}, line_mappings: [{}] },
      { mode: "simulated", code_lines: [{}], steps: [{}], mocked_calls: [{}] },
      { module_pair: {}, similarities: [null], gaps: [{}] },
      { target_path: "a.ts", unified_diff: null },
      { upstream: [null], downstream: [], confusions: [{}] },
    ];

    for (const name of EXPECTED_WHITELIST) {
      const def = libraryMod.codeGuideLibrary.components[name];
      assert.ok(def, `Missing component definition for ${name}`);
      for (const payload of partialPayloads) {
        const props =
          name === "WorkspaceResponse"
            ? { title: undefined, summary: undefined, children: undefined }
            : { payload };
        assert.doesNotThrow(() => {
          const html = renderToStaticMarkup(
            React.createElement(def.component, {
              props,
              renderNode: () => null,
            })
          );
          assert.equal(typeof html, "string");
        }, `${name} crashed on partial payload ${JSON.stringify(payload)}`);
      }
    }
  });
});

describe("F18: Unknown component rejection, malformed fallback & SSE error handling", () => {
  it("detects unknown components and raw script tags in inspectOpenUIScript", () => {
    const malicious = [
      `root = WorkspaceResponse("恶意脚本", "尝试调用未注册组件", [ok1, evil1])`,
      `ok1 = ArchitectureMap(${JSON.stringify(readJson("fixtures/ArchitectureMap.json"))})`,
      `evil1 = ShellExec({command: "rm -rf /"})`,
    ].join("\n");

    const report = registryMod.inspectOpenUIScript(malicious);
    assert.equal(report.ok, false);
    assert.ok(report.unknownComponents.includes("ShellExec"));

    const html = renderToStaticMarkup(
      React.createElement(rendererMod.OpenUIRenderer, {
        response: malicious,
        isStreaming: false,
      })
    );
    // Valid component preserved while unknown component is blocked and reported in fallback UI
    assert.match(html, /data-openui-component="ArchitectureMap"/);
    assert.doesNotMatch(html, /rm -rf/);
    assert.match(html, /data-testid="openui-fallback-banner"/);
    assert.match(html, /ShellExec/);

    const xssReport = registryMod.inspectOpenUIScript(
      `root = WorkspaceResponse("<script>alert(1)</script>", "bad", [])`
    );
    assert.equal(xssReport.ok, false);
    assert.equal(xssReport.hasForbiddenMarkup, true);
  });

  it("renders degraded fallback UI for completely broken scripts without crashing", () => {
    const broken = "not valid openui lang {{{ @@@";
    const html = renderToStaticMarkup(
      React.createElement(rendererMod.OpenUIRenderer, {
        response: broken,
        isStreaming: false,
      })
    );
    assert.match(html, /data-testid="openui-degraded-fallback"/);
  });

  it("keeps frontend SSE replay scenarios 100% aligned with contracts/fixtures/OpenUIStreamEvents*.json", () => {
    assert.deepEqual(
      scenariosMod.CONTRACT_STREAM_EVENTS_FIXTURE,
      readJson("fixtures/OpenUIStreamEvents.json")
    );
    assert.deepEqual(
      scenariosMod.CONTRACT_STREAM_ERROR_FIXTURE,
      readJson("fixtures/OpenUIStreamEvents.error.json")
    );
  });

  it("renders structured error alert for contracts/fixtures/OpenUIStreamEvents.error.json", () => {
    const errorEvents = readJson("fixtures/OpenUIStreamEvents.error.json");
    const errEvt = errorEvents.find((e) => e.event === "error");
    assert.ok(errEvt);

    const html = renderToStaticMarkup(
      React.createElement(rendererMod.OpenUIRenderer, {
        response: "",
        isStreaming: false,
        streamError: errEvt.data,
      })
    );
    assert.match(html, /PROMPT_INJECTION_BLOCKED/);
    assert.match(html, /tr_guide_02/);
  });
});

describe("F18: Unified onAction bus & strict action validation", () => {
  it("validates and dispatches all 11 spec-defined actions", () => {
    const validActions = [
      { type: "select_node", params: { node_id: "tick", file_path: "engine/loop.py", start_line: 12 } },
      { type: "jump_ide", params: { repo_id: "repo_ref_01", file_path: "engine/loop.py", line: 12 } },
      { type: "open_source", params: { repo_id: "repo_ref_01", file_path: "engine/loop.py", start_line: 12 } },
      { type: "run_step_trace", params: { repo_id: "repo_ref_01", file_path: "engine/loop.py", start_line: 12 } },
      { type: "ask_about_step", params: { trace_id: "st_python_01", step_index: 2 } },
      { type: "open_diff_pair", params: { ref_path: "engine/loop.py", workspace_path: "app/runner.py" } },
      {
        type: "request_patch_proposal",
        params: { workspace_repo_id: "repo_ws_01", target_path: "app/runner.py", suggestion: "Add guard" },
      },
      { type: "confirm_patch", params: { proposal_id: "prop_1", confirm_token: "tok_123" } },
      { type: "reject_patch", params: { proposal_id: "prop_1" } },
      { type: "update_mastery", params: { repo_id: "repo_ref_01", node_id: "tick", mastery: "mastered" } },
      { type: "add_confusion", params: { repo_id: "repo_ref_01", node_id: "tick", question: "为什么延迟合并？" } },
    ];

    const received = [];
    const rejected = [];
    const onAction = actionsMod.createActionDispatcher(
      {
        onAction: (act) => received.push(act),
      },
      (rej) => rejected.push(rej)
    );

    for (const item of validActions) {
      onAction({
        type: item.type,
        params: item.params,
        humanFriendlyMessage: `trigger ${item.type}`,
      });
    }

    assert.equal(rejected.length, 0, `Unexpected rejections: ${JSON.stringify(rejected)}`);
    assert.equal(received.length, validActions.length);
    assert.deepEqual(
      received.map((a) => a.type),
      validActions.map((a) => a.type)
    );
  });

  it("rejects unknown actions and malformed action payloads", () => {
    const received = [];
    const rejected = [];
    const onAction = actionsMod.createActionDispatcher(
      {
        onAction: (act) => received.push(act),
      },
      (rej) => rejected.push(rej)
    );

    onAction({
      type: "exec_shell",
      params: { cmd: "rm -rf /" },
      humanFriendlyMessage: "malicious",
    });
    onAction({
      type: "confirm_patch",
      params: { proposal_id: "prop_1", confirm_token: "" },
      humanFriendlyMessage: "empty token",
    });
    onAction({
      type: "update_mastery",
      params: { repo_id: "repo_ref_01", node_id: "tick", mastery: "invalid_status" },
      humanFriendlyMessage: "bad enum",
    });

    assert.equal(received.length, 0);
    assert.equal(rejected.length, 3);
    assert.equal(rejected[0].code, "UNKNOWN_ACTION");
    assert.equal(rejected[1].code, "INVALID_ACTION_PARAMS");
    assert.equal(rejected[2].code, "INVALID_ACTION_PARAMS");
  });
});
