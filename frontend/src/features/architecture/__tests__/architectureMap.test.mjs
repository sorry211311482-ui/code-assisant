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

function readFixture(relPath) {
  return JSON.parse(fs.readFileSync(path.join(contractsRoot, relPath), "utf8"));
}

let viteServer;
let graphMod;
let archCanvasMod;
let archViewMod;
let actionsMod;
let fixturesMod;

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  actionsMod = await viteServer.ssrLoadModule("/src/openui/actions.ts");
  fixturesMod = await viteServer.ssrLoadModule("/src/mocks/fixtures.ts");
  archViewMod = await viteServer.ssrLoadModule("/src/openui/components/ArchitectureMapView.tsx");
  graphMod = await viteServer.ssrLoadModule("/src/features/architecture/graphModel.ts");
  archCanvasMod = await viteServer.ssrLoadModule("/src/features/architecture/ArchitectureMapCanvas.tsx");
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

describe("F19: ArchitectureMap graph model, layout & upstream/downstream chain highlighting", () => {
  it("normalizes contracts/fixtures/ArchitectureMap.json with mastery counts and glue stats", () => {
    const fixture = readFixture("fixtures/ArchitectureMap.json");
    const model = graphMod.normalizeArchitectureMap(fixture);

    assert.equal(model.repoId, "repo_ref_01");
    assert.equal(model.nodes.length, 3);
    assert.equal(model.edges.length, 2);
    assert.equal(model.hiddenGlueCount, 4);
    assert.equal(model.coreNodeCount, 3);
    assert.equal(model.nonCoreNodeCount, 0);
    assert.deepEqual(model.masteryCounts, {
      mastered: 1,
      confused: 1,
      unread: 1,
    });
  });

  it("highlights exact upstream and downstream nodes and edges on a linear chain", () => {
    const fixture = readFixture("fixtures/ArchitectureMap.json");
    const model = graphMod.normalizeArchitectureMap(fixture);
    const chain = graphMod.computeNodeChainHighlight(model.nodes, model.edges, "tick");

    assert.equal(chain.selectedId, "tick");
    assert.deepEqual([...chain.upstreamNodeIds], ["run"]);
    assert.deepEqual([...chain.downstreamNodeIds], ["run_one"]);
    assert.deepEqual([...chain.directUpstreamIds], ["run"]);
    assert.deepEqual([...chain.directDownstreamIds], ["run_one"]);

    assert.equal(chain.getNodeState("tick"), "selected");
    assert.equal(chain.getNodeState("run"), "upstream");
    assert.equal(chain.getNodeState("run_one"), "downstream");

    const runToTick = model.edges.find((e) => e.from_id === "run" && e.to_id === "tick");
    const tickToRunOne = model.edges.find((e) => e.from_id === "tick" && e.to_id === "run_one");
    assert.ok(runToTick && tickToRunOne);
    assert.equal(chain.getEdgeState(runToTick.id), "upstream");
    assert.equal(chain.getEdgeState(tickToRunOne.id), "downstream");
  });

  it("dims unrelated branches and disconnected components when a node is selected", () => {
    const branching = {
      repo_id: "repo_branch",
      hidden_glue_count: 3,
      nodes: [
        { id: "A", label: "A", role_summary: "entry", file_path: "a.py", start_line: 1, mastery: "mastered", is_core: true },
        { id: "B", label: "B", role_summary: "core", file_path: "b.py", start_line: 10, mastery: "confused", is_core: true },
        { id: "C", label: "C", role_summary: "sibling", file_path: "c.py", start_line: 5, mastery: "unread", is_core: true },
        { id: "D", label: "D", role_summary: "sink", file_path: "d.py", start_line: 20, mastery: "unread", is_core: true },
        { id: "X", label: "X", role_summary: "isolated1", file_path: "x.py", start_line: 1, mastery: "unread", is_core: true },
        { id: "Y", label: "Y", role_summary: "isolated2", file_path: "y.py", start_line: 1, mastery: "unread", is_core: true },
      ],
      edges: [
        { from_id: "A", to_id: "B", relation: "calls" },
        { from_id: "B", to_id: "D", relation: "writes" },
        { from_id: "A", to_id: "C", relation: "notifies" },
        { from_id: "X", to_id: "Y", relation: "syncs" },
      ],
    };

    const model = graphMod.normalizeArchitectureMap(branching);
    const chain = graphMod.computeNodeChainHighlight(model.nodes, model.edges, "B");

    assert.equal(chain.getNodeState("B"), "selected");
    assert.equal(chain.getNodeState("A"), "upstream");
    assert.equal(chain.getNodeState("D"), "downstream");
    assert.equal(chain.getNodeState("C"), "dimmed");
    assert.equal(chain.getNodeState("X"), "dimmed");
    assert.equal(chain.getNodeState("Y"), "dimmed");

    const edgeAC = model.edges.find((e) => e.from_id === "A" && e.to_id === "C");
    const edgeXY = model.edges.find((e) => e.from_id === "X" && e.to_id === "Y");
    assert.equal(chain.getEdgeState(edgeAC.id), "dimmed");
    assert.equal(chain.getEdgeState(edgeXY.id), "dimmed");
  });

  it("handles cyclic graphs cleanly in both layout and chain traversal", () => {
    const model = graphMod.normalizeArchitectureMap(fixturesMod.MOCK_ARCHITECTURE_MAP);
    const layout = graphMod.computeDagLayout(model.nodes, model.edges);

    assert.equal(layout.nodes.length, 4);
    assert.equal(layout.edges.length, 4);
    assert.ok(layout.width > 0 && layout.height > 0);

    const backEdge = layout.edges.find(
      (e) => e.from_id === "checkpointer" && e.to_id === "pregel_loop"
    );
    assert.ok(backEdge, "Expected feedback edge checkpointer -> pregel_loop");
    assert.equal(backEdge.isBackEdge, true);
    assert.ok(backEdge.pathD.startsWith("M "), "Expected valid SVG path data");

    const chain = graphMod.computeNodeChainHighlight(model.nodes, model.edges, "pregel_loop");
    assert.equal(chain.getNodeState("pregel_loop"), "selected");
    assert.equal(chain.getNodeState("state_graph"), "upstream");
    assert.ok(chain.downstreamNodeIds.has("channel_write"));
    assert.ok(chain.downstreamNodeIds.has("checkpointer"));
  });

  it("separates core nodes from non-core glue nodes when hideNonCore is active", () => {
    const withGlue = {
      repo_id: "repo_glue",
      hidden_glue_count: 5,
      nodes: [
        { id: "core_a", label: "CoreA", role_summary: "main", file_path: "core/a.py", start_line: 1, mastery: "mastered", is_core: true },
        { id: "glue_init", label: "__init__", role_summary: "re-export", file_path: "core/__init__.py", start_line: 1, mastery: "unread", is_core: false },
      ],
      edges: [
        { from_id: "glue_init", to_id: "core_a", relation: "reexports" },
      ],
    };

    const model = graphMod.normalizeArchitectureMap(withGlue);
    assert.equal(model.coreNodeCount, 1);
    assert.equal(model.nonCoreNodeCount, 1);

    const filtered = graphMod.filterVisibleGraph(model, true);
    assert.equal(filtered.nodes.length, 1);
    assert.equal(filtered.nodes[0].id, "core_a");
    assert.equal(filtered.totalHiddenGlueCount, 6);

    const unfiltered = graphMod.filterVisibleGraph(model, false);
    assert.equal(unfiltered.nodes.length, 2);
    assert.equal(unfiltered.totalHiddenGlueCount, 5);
  });
});

describe("F19: ArchitectureMapView rendering, badges, glue hint & onAction contract", () => {
  it("renders directed SVG graph, core nodes, mastery badges and glue stats for contract fixture", () => {
    const fixture = readFixture("fixtures/ArchitectureMap.json");
    const html = renderToStaticMarkup(
      React.createElement(archViewMod.ArchitectureMapView, {
        data: fixture,
        isStreaming: false,
      })
    );

    assert.match(html, /data-openui-component="ArchitectureMap"/);
    assert.match(html, /data-testid="arch-graph-svg"/);
    assert.match(html, /data-testid="arch-graph-node-run"/);
    assert.match(html, /data-testid="arch-graph-node-tick"/);
    assert.match(html, /data-testid="arch-graph-node-run_one"/);
    assert.match(html, /data-testid="arch-edge-run-tick-0"/);
    assert.match(html, /data-testid="arch-edge-tick-run_one-1"/);
    assert.match(html, /calls/);
    assert.match(html, /dispatches/);

    // Glue filtering stat toggle
    assert.match(html, /data-testid="arch-glue-toggle"/);
    assert.match(html, /4/);

    // Mastery color badges
    assert.match(html, /data-testid="arch-mastery-badge-run"[^>]*data-mastery="mastered"/);
    assert.match(html, /data-testid="arch-mastery-badge-tick"[^>]*data-mastery="confused"/);
    assert.match(html, /data-testid="arch-mastery-badge-run_one"[^>]*data-mastery="unread"/);
    assert.match(html, /已掌握/);
    assert.match(html, /有困惑/);
    assert.match(html, /待读/);

    // Preserved F17/F18 jump-to-source & IDE buttons
    assert.match(html, /data-testid="arch-select-node-run"/);
    assert.match(html, /data-testid="arch-select-node-tick"/);
    assert.match(html, /data-testid="arch-jump-ide-run"/);
  });

  it("renders highlighted upstream/downstream chain states and inspector when a node is selected", () => {
    const fixture = readFixture("fixtures/ArchitectureMap.json");
    const html = renderToStaticMarkup(
      React.createElement(archCanvasMod.ArchitectureMapCanvas, {
        data: fixture,
        isStreaming: false,
        initialSelectedNodeId: "tick",
        initialShowGlueHint: true,
      })
    );

    assert.match(html, /data-testid="arch-graph-node-tick"[^>]*data-chain-state="selected"/);
    assert.match(html, /data-testid="arch-graph-node-run"[^>]*data-chain-state="upstream"/);
    assert.match(html, /data-testid="arch-graph-node-run_one"[^>]*data-chain-state="downstream"/);
    assert.match(html, /data-testid="arch-edge-run-tick-0"[^>]*data-edge-state="upstream"/);
    assert.match(html, /data-testid="arch-edge-tick-run_one-1"[^>]*data-edge-state="downstream"/);
    assert.match(html, /data-testid="arch-chain-inspector"/);
    assert.match(html, /data-testid="arch-glue-hint-panel"/);
    assert.match(html, /engine\/loop\.py:12/);
  });

  it("builds spec-compliant select_node and jump_ide OpenUI actions validated by parseOpenUIActionEvent", () => {
    const fixture = readFixture("fixtures/ArchitectureMap.json");
    const model = graphMod.normalizeArchitectureMap(fixture);
    const tickNode = model.nodes.find((n) => n.id === "tick");
    assert.ok(tickNode);

    const selectAction = graphMod.buildSelectNodeAction(tickNode);
    const parsedSelect = actionsMod.parseOpenUIActionEvent(selectAction);
    assert.equal(parsedSelect.ok, true, `select_node failed validation: ${JSON.stringify(parsedSelect)}`);
    assert.deepEqual(parsedSelect.action.params, {
      node_id: "tick",
      file_path: "engine/loop.py",
      start_line: 12,
    });

    const jumpAction = graphMod.buildJumpIdeAction(model.repoId, tickNode);
    const parsedJump = actionsMod.parseOpenUIActionEvent(jumpAction);
    assert.equal(parsedJump.ok, true, `jump_ide failed validation: ${JSON.stringify(parsedJump)}`);
    assert.deepEqual(parsedJump.action.params, {
      repo_id: "repo_ref_01",
      file_path: "engine/loop.py",
      line: 12,
    });
  });

  it("defends against incomplete or malformed streaming payloads without throwing", () => {
    const partialInputs = [
      undefined,
      null,
      {},
      { repo_id: "r1", nodes: [null, {}], edges: [null, { from_id: "ghost", to_id: "missing" }] },
      { repo_id: "r1", nodes: [{ id: "only_id" }], edges: [{ from_id: "only_id", to_id: "future_node" }] },
    ];

    for (const payload of partialInputs) {
      assert.doesNotThrow(() => {
        const html = renderToStaticMarkup(
          React.createElement(archViewMod.ArchitectureMapView, {
            data: payload,
            isStreaming: true,
          })
        );
        assert.match(html, /data-openui-component="ArchitectureMap"/);
      }, `Crashed on partial payload: ${JSON.stringify(payload)}`);
    }
  });
});
