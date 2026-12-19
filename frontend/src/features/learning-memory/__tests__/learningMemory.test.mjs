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
let modelMod;
let storeMod;
let cardMod;
let panelMod;
let cardViewMod;
let leftSidebarMod;
let actionsMod;
let rendererMod;
let fixturesMod;

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  actionsMod = await viteServer.ssrLoadModule("/src/openui/actions.ts");
  rendererMod = await viteServer.ssrLoadModule("/src/openui/OpenUIRenderer.tsx");
  fixturesMod = await viteServer.ssrLoadModule("/src/mocks/fixtures.ts");
  cardViewMod = await viteServer.ssrLoadModule(
    "/src/openui/components/LearningMemoryCardView.tsx"
  );
  leftSidebarMod = await viteServer.ssrLoadModule("/src/components/LeftSidebar.tsx");
  modelMod = await viteServer.ssrLoadModule(
    "/src/features/learning-memory/memoryModel.ts"
  );
  storeMod = await viteServer.ssrLoadModule(
    "/src/features/learning-memory/memoryStore.ts"
  );
  cardMod = await viteServer.ssrLoadModule(
    "/src/features/learning-memory/LearningMemoryCard.tsx"
  );
  panelMod = await viteServer.ssrLoadModule(
    "/src/features/learning-memory/LearningMemoryPanel.tsx"
  );
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

describe("F24: LearningMemory model — normalization, mastery, relations, confusions & filtering", () => {
  it("normalizes contracts/fixtures/LearningMemory.json and supports todo alias -> unread", () => {
    const fixture = readFixture("fixtures/LearningMemory.json");
    const item = modelMod.normalizeLearningMemory(fixture);

    assert.equal(item.repo_id, "repo_ref_01");
    assert.equal(item.node_id, "tick");
    assert.equal(item.module_title, "tick");
    assert.equal(
      item.one_liner,
      "先对同一份状态快照执行整批任务，再统一合并结果。"
    );
    assert.deepEqual(item.upstream, ["run"]);
    assert.deepEqual(item.downstream, ["run_one"]);
    assert.equal(item.mastery, "confused");
    assert.equal(item.confusions.length, 2);
    assert.equal(item.confusions[0].resolved, false);
    assert.equal(item.confusions[1].resolved, true);

    assert.equal(modelMod.normalizeMastery("todo"), "unread");
    assert.equal(modelMod.normalizeMastery("unread"), "unread");
    assert.equal(modelMod.normalizeMastery("confused"), "confused");
    assert.equal(modelMod.normalizeMastery("mastered"), "mastered");
    assert.equal(modelMod.normalizeMastery("invalid"), "unread");
  });

  it("edits one_liner, upstream/downstream relations, and switches mastery immutably", () => {
    const fixture = readFixture("fixtures/LearningMemory.json");
    const base = modelMod.normalizeLearningMemory(fixture);

    const edited = modelMod.updateOneLiner(base, "  批量调度同代任务并在屏障处统一规约写入。  ");
    assert.equal(edited.one_liner, "批量调度同代任务并在屏障处统一规约写入。");
    assert.equal(base.one_liner, fixture.one_liner);

    const relUpdated = modelMod.updateRelations(
      edited,
      modelMod.parseRelationList("run, compile_graph, run"),
      modelMod.parseRelationList("run_one\napply_writes")
    );
    assert.deepEqual(relUpdated.upstream, ["run", "compile_graph"]);
    assert.deepEqual(relUpdated.downstream, ["run_one", "apply_writes"]);

    const mastered = modelMod.switchMastery(relUpdated, "mastered");
    assert.equal(mastered.mastery, "mastered");

    const backToTodo = modelMod.switchMastery(mastered, "todo");
    assert.equal(backToTodo.mastery, "unread");
  });

  it("adds, edits, and toggles resolved state on confusion notes", () => {
    const base = modelMod.normalizeLearningMemory(readFixture("fixtures/LearningMemory.json"));

    const added = modelMod.appendConfusion(base, {
      question: "中断恢复时 tick 如何跳过已完成任务？",
      line_range: "L12-L18",
    });
    assert.equal(added.confusions.length, 3);
    const created = added.confusions[2];
    assert.ok(created.id);
    assert.equal(created.question, "中断恢复时 tick 如何跳过已完成任务？");
    assert.equal(created.line_range, "L12-L18");
    assert.equal(created.resolved, false);

    const edited = modelMod.editConfusion(added, created.id, {
      question: "中断恢复时 tick 如何根据 checkpoint 跳过已完成任务？",
      answer: "通过 checkpoint 中记录的 task_writes 跳过已提交任务。",
      resolved: true,
    });
    const updatedNote = edited.confusions.find((c) => c.id === created.id);
    assert.equal(
      updatedNote.question,
      "中断恢复时 tick 如何根据 checkpoint 跳过已完成任务？"
    );
    assert.equal(
      updatedNote.answer,
      "通过 checkpoint 中记录的 task_writes 跳过已提交任务。"
    );
    assert.equal(updatedNote.resolved, true);

    const reopened = modelMod.toggleConfusionResolved(edited, created.id);
    assert.equal(reopened.confusions.find((c) => c.id === created.id).resolved, false);
  });

  it("filters memory items by mastery, keyword query, and unresolved confusions with accurate stats", () => {
    const items = [
      ...fixturesMod.MOCK_LEARNING_MEMORIES.repo_ref_01,
      {
        repo_id: "repo_ref_01",
        node_id: "channel_write",
        module_title: "ChannelWrite 规约写入",
        file_path: "langgraph/pregel/write.py",
        one_liner: "负责按通道 reducer 顺序合并单步写入。",
        upstream: ["PregelLoop"],
        downstream: ["BaseCheckpointSaver"],
        mastery: "unread",
        confusions: [],
      },
    ];

    const stats = modelMod.computeMemoryStats(items);
    assert.deepEqual(stats, {
      total: 3,
      unread: 1,
      confused: 1,
      mastered: 1,
      unresolvedConfusions: 1,
    });

    const onlyConfused = modelMod.filterMemories(items, { mastery: "confused" });
    assert.deepEqual(
      onlyConfused.map((m) => m.node_id),
      ["pregel_loop"]
    );

    const onlyTodoAlias = modelMod.filterMemories(items, { mastery: "todo" });
    assert.deepEqual(
      onlyTodoAlias.map((m) => m.node_id),
      ["channel_write"]
    );

    const byKeyword = modelMod.filterMemories(items, { query: "channel 键" });
    assert.deepEqual(
      byKeyword.map((m) => m.node_id),
      ["pregel_loop"]
    );

    const onlyUnresolved = modelMod.filterMemories(items, { onlyUnresolved: true });
    assert.deepEqual(
      onlyUnresolved.map((m) => m.node_id),
      ["pregel_loop"]
    );
  });

  it("builds OpenUI update_mastery and add_confusion actions that pass strict Zod validation", () => {
    const masteryAct = modelMod.buildUpdateMasteryAction("repo_ref_01", "tick", "tick", "mastered");
    const parsedMastery = actionsMod.parseOpenUIActionEvent(masteryAct);
    assert.equal(parsedMastery.ok, true);
    assert.deepEqual(parsedMastery.action.params, {
      repo_id: "repo_ref_01",
      node_id: "tick",
      mastery: "mastered",
    });

    const confusionAct = modelMod.buildAddConfusionAction(
      "repo_ref_01",
      "tick",
      "tick",
      "合并顺序如何确定？"
    );
    const parsedConfusion = actionsMod.parseOpenUIActionEvent(confusionAct);
    assert.equal(parsedConfusion.ok, true);
    assert.deepEqual(parsedConfusion.action.params, {
      repo_id: "repo_ref_01",
      node_id: "tick",
      question: "合并顺序如何确定？",
    });
  });
});

describe("F24: Shared LearningMemory store & persistence callback orchestration", () => {
  it("synchronizes edits between store and triggers persistence callbacks", async () => {
    const store = storeMod.createLearningMemoryStore();
    const fixture = modelMod.normalizeLearningMemory(readFixture("fixtures/LearningMemory.json"));

    const calls = [];
    const persistence = {
      upsertMemory: async (repoId, nodeId, payload) => {
        calls.push({ op: "upsert", repoId, nodeId, payload });
        return {
          ...fixture,
          ...payload,
          repo_id: repoId,
          node_id: nodeId,
          confusions: fixture.confusions,
        };
      },
      addConfusion: async (repoId, nodeId, payload) => {
        calls.push({ op: "add_confusion", repoId, nodeId, payload });
        return {
          id: "q_new_1",
          question: payload.question,
          line_range: payload.line_range ?? null,
          resolved: false,
          answer: null,
        };
      },
      updateConfusion: async (repoId, confusionId, payload) => {
        calls.push({ op: "update_confusion", repoId, confusionId, payload });
        return {
          id: confusionId,
          question: "两个任务更新同一个键时，合并顺序由谁决定？",
          resolved: payload.resolved ?? true,
          answer: payload.answer ?? null,
        };
      },
    };

    const saved = await storeMod.persistOneLinerUpdate(
      store,
      fixture,
      "统一按超步屏障合并写入结果",
      persistence
    );
    assert.equal(saved.one_liner, "统一按超步屏障合并写入结果");
    assert.equal(
      store.getItem("repo_ref_01", "tick").one_liner,
      "统一按超步屏障合并写入结果"
    );
    assert.equal(calls[0].op, "upsert");
    assert.equal(calls[0].payload.one_liner, "统一按超步屏障合并写入结果");
    // Ensure payload complies with backend extra="forbid" (no file_path)
    assert.equal("file_path" in calls[0].payload, false);

    const switched = await storeMod.persistMasteryChange(
      store,
      saved,
      "mastered",
      persistence
    );
    assert.equal(switched.mastery, "mastered");
    assert.equal(store.getItem("repo_ref_01", "tick").mastery, "mastered");
    assert.equal(calls[1].op, "upsert");
    assert.equal(calls[1].payload.mastery, "mastered");

    const withConfusion = await storeMod.persistAddConfusion(
      store,
      switched,
      { question: "通道 reducer 是否幂等？", line_range: "L19" },
      persistence
    );
    assert.equal(withConfusion.confusions.some((c) => c.id === "q_new_1"), true);
    assert.equal(calls[2].op, "add_confusion");

    const resolvedItem = await storeMod.persistUpdateConfusion(
      store,
      withConfusion,
      "q1",
      { resolved: true, answer: "按节点声明顺序与 reducer 规约。" },
      persistence
    );
    const q1 = resolvedItem.confusions.find((c) => c.id === "q1");
    assert.equal(q1.resolved, true);
    assert.equal(q1.answer, "按节点声明顺序与 reducer 规约。");
    assert.equal(calls[3].op, "update_confusion");
    assert.equal(calls[3].confusionId, "q1");
  });

  it("merges incoming repo memories with newer local edits cleanly", () => {
    const store = storeMod.createLearningMemoryStore();
    const baseItems = fixturesMod.MOCK_LEARNING_MEMORIES.repo_ref_01;

    store.setItem({
      ...baseItems[1],
      one_liner: "本地更新后的超步定位",
      mastery: "mastered",
    });

    const merged = store.mergeRepoItems("repo_ref_01", baseItems);
    const pregel = merged.find((m) => m.node_id === "pregel_loop");
    assert.equal(pregel.one_liner, "本地更新后的超步定位");
    assert.equal(pregel.mastery, "mastered");
    assert.equal(merged.length, 2);
  });
});

describe("F24: LearningMemoryCard & LeftSidebar LearningMemoryPanel rendering", () => {
  it("renders LearningMemoryCardView with one-liner edit trigger, mastery switcher, relations & confusion controls", () => {
    const fixture = readFixture("fixtures/LearningMemory.json");
    const html = renderToStaticMarkup(
      React.createElement(cardViewMod.LearningMemoryCardView, {
        data: fixture,
        isStreaming: false,
      })
    );

    assert.match(html, /data-openui-component="LearningMemoryCard"/);
    assert.match(html, /data-testid="memory-edit-oneliner-btn"/);
    assert.match(html, /data-testid="memory-mastery-unread"/);
    assert.match(html, /data-testid="memory-mastery-confused"/);
    assert.match(html, /data-testid="memory-mastery-mastered"/);
    assert.match(html, /data-testid="memory-upstream-list"/);
    assert.match(html, /data-testid="memory-downstream-list"/);
    assert.match(html, /data-testid="memory-edit-relations-btn"/);
    assert.match(html, /data-testid="memory-confusion-item-q1"/);
    assert.match(html, /data-testid="memory-toggle-resolve-q1"/);
    assert.match(html, /data-testid="memory-edit-confusion-q1"/);
    assert.match(html, /data-testid="memory-confusion-input"/);
    assert.match(html, /data-testid="memory-add-confusion-btn"/);
    assert.match(html, /先对同一份状态快照执行整批任务/);
    assert.match(html, /run_one/);
  });

  it("renders LearningMemoryCard in OpenUIRenderer without errors and defends against streaming partials", () => {
    const fixture = readFixture("fixtures/LearningMemory.json");
    const script = [
      `root = WorkspaceResponse("记忆卡片验收", "验证 F24 卡片接入 OpenUIRenderer。", [mem1])`,
      `mem1 = LearningMemoryCard(${JSON.stringify(fixture)})`,
    ].join("\n");

    const html = renderToStaticMarkup(
      React.createElement(rendererMod.OpenUIRenderer, {
        response: script,
        isStreaming: false,
      })
    );
    assert.match(html, /data-openui-component="LearningMemoryCard"/);
    assert.match(html, /data-testid="memory-edit-oneliner-btn"/);

    const partials = [
      undefined,
      null,
      {},
      { repo_id: "r1", node_id: "n1", mastery: "todo" },
      { upstream: [null, 123], downstream: [undefined], confusions: [null, {}, { id: "c1" }] },
    ];
    for (const payload of partials) {
      assert.doesNotThrow(() => {
        const out = renderToStaticMarkup(
          React.createElement(cardMod.LearningMemoryCard, {
            data: payload,
            isStreaming: true,
          })
        );
        assert.match(out, /data-openui-component="LearningMemoryCard"/);
      });
    }
  });

  it("renders LeftSidebar memory tab with LearningMemoryPanel filter controls, counts, search & node actions", () => {
    const html = renderToStaticMarkup(
      React.createElement(leftSidebarMod.LeftSidebar, {
        activeRepo: fixturesMod.MOCK_REPOS[0],
        activeRepoRole: "reference",
        hasWorkspaceRepo: true,
        leftTab: "memory",
        hideGlue: true,
        hiddenGlueCount: 14,
        searchQuery: "",
        searchResults: [],
        searching: false,
        fileTree: fixturesMod.MOCK_FILE_TREES.repo_ref_01.nodes,
        loadingTree: false,
        activeFilePath: "langgraph/pregel/loop.py",
        memories: fixturesMod.MOCK_LEARNING_MEMORIES.repo_ref_01,
        memoryFilter: "confused",
        loadingMemories: false,
        onSwitchRepoRole: () => {},
        onTabChange: () => {},
        onToggleHideGlue: () => {},
        onSearchQueryChange: () => {},
        onSelectFile: () => {},
        onMemoryFilterChange: () => {},
        onSelectMemory: () => {},
      })
    );

    assert.match(html, /data-testid="left-memory-panel"/);
    assert.match(html, /data-testid="memory-stats-bar"/);
    assert.match(html, /data-testid="memory-search-input"/);
    assert.match(html, /data-testid="memory-filter-all"/);
    assert.match(html, /data-testid="memory-filter-unread"/);
    assert.match(html, /data-testid="memory-filter-confused"/);
    assert.match(html, /data-testid="memory-filter-mastered"/);
    assert.match(html, /data-testid="memory-only-unresolved-toggle"/);
    assert.match(html, /data-testid="memory-list-item-pregel_loop"/);
    assert.match(html, /data-testid="memory-expand-pregel_loop"/);
    assert.match(html, /data-testid="memory-jump-code-pregel_loop"/);
    // Filtered to confused: state_graph (mastered) should not appear
    assert.doesNotMatch(html, /data-testid="memory-list-item-state_graph"/);
  });

  it("renders LearningMemoryPanel standalone with expanded node editor", () => {
    const html = renderToStaticMarkup(
      React.createElement(panelMod.LearningMemoryPanel, {
        repoId: "repo_ref_01",
        memories: fixturesMod.MOCK_LEARNING_MEMORIES.repo_ref_01,
        memoryFilter: "all",
        loadingMemories: false,
        initialExpandedNodeId: "pregel_loop",
        onMemoryFilterChange: () => {},
        onSelectMemory: () => {},
      })
    );

    assert.match(html, /data-testid="memory-inline-editor-pregel_loop"/);
    assert.match(html, /data-testid="memory-edit-oneliner-btn"/);
    assert.match(html, /data-testid="memory-toggle-resolve-conf_002"/);
  });
});
