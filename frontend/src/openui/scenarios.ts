import type { GuideStreamEvent } from "../contracts/types";
import {
  MOCK_ARCHITECTURE_MAP,
  MOCK_DUAL_REPO_DIFF,
  MOCK_LEARNING_MEMORIES,
  MOCK_MENTAL_MODEL,
  MOCK_PATCH_PROPOSAL,
  MOCK_STEP_TRACE_REAL,
  MOCK_STEP_TRACE_SIMULATED,
} from "../mocks/fixtures";

/**
 * 与 contracts/fixtures/OpenUIStreamEvents.json 严格逐字节对齐的契约流样例
 */
export const CONTRACT_STREAM_EVENTS_FIXTURE: GuideStreamEvent[] = [
  {
    event: "meta",
    data: {
      trace_id: "tr_guide_01",
      model: "deepseek-chat",
      prompt_version: "openui_system_v1",
    },
  },
  {
    event: "tool_event",
    data: {
      step: 1,
      tool: "query_learning_memory",
      status: "ok",
      summary: "找到 tick 的一条待解答困惑",
    },
  },
  {
    event: "openui_delta",
    data: {
      delta:
        'root = WorkspaceResponse("回顾任务调度", "先处理你上次留下的合并顺序问题。", [memory1])\n',
    },
  },
  {
    event: "openui_delta",
    data: {
      delta:
        'memory1 = LearningMemoryCard({repo_id: "repo_ref_01", node_id: "tick", module_title: "tick", one_liner: "先对同一份状态快照执行整批任务，再统一合并结果。", upstream: ["run"], downstream: ["run_one"], mastery: "confused", confusions: [{id: "q1", question: "两个任务更新同一个键时，合并顺序由谁决定？", resolved: false}]})\n',
    },
  },
  {
    event: "done",
    data: {
      trace_id: "tr_guide_01",
      finish_reason: "completed",
      token_usage: { prompt_tokens: 1820, completion_tokens: 160, total_tokens: 1980 },
      latency_ms: 1240,
    },
  },
];

/**
 * 与 contracts/fixtures/OpenUIStreamEvents.error.json 严格对齐的拦截流样例
 */
export const CONTRACT_STREAM_ERROR_FIXTURE: GuideStreamEvent[] = [
  {
    event: "meta",
    data: {
      trace_id: "tr_guide_02",
      model: "deepseek-chat",
      prompt_version: "openui_system_v1",
    },
  },
  {
    event: "error",
    data: {
      code: "PROMPT_INJECTION_BLOCKED",
      message: "已拦截源码注释中的越权动作，未修改文件。",
      trace_id: "tr_guide_02",
    },
  },
];

/**
 * 覆盖全部 7 个白名单组件的 OpenUI Lang 流式演示脚本
 */
export const ALL_SEVEN_COMPONENTS_SCRIPT = [
  `root = WorkspaceResponse("OpenUI 7 组件白名单全量流式验收", "包含骨架地图、极简心智模型、真实与模拟步进播放器、双仓差异、高风险写入确认与外置学习记忆。", [arch1, model1, stepReal1, stepSim1, diff1, patch1, mem1])`,
  `arch1 = ArchitectureMap(${JSON.stringify(MOCK_ARCHITECTURE_MAP)})`,
  `model1 = MentalModelCard(${JSON.stringify(MOCK_MENTAL_MODEL)})`,
  `stepReal1 = StepExecutionPlayer(${JSON.stringify(MOCK_STEP_TRACE_REAL)})`,
  `stepSim1 = StepExecutionPlayer(${JSON.stringify(MOCK_STEP_TRACE_SIMULATED)})`,
  `diff1 = DualRepoDiff(${JSON.stringify(MOCK_DUAL_REPO_DIFF)})`,
  `patch1 = PatchConfirmCard(${JSON.stringify(MOCK_PATCH_PROPOSAL)})`,
  `mem1 = LearningMemoryCard(${JSON.stringify(MOCK_LEARNING_MEMORIES.repo_ref_01[1])})`,
].join("\n");

/**
 * 含未注册组件（ShellExec）的越权脚本：用于验证合法组件保留 + 非白名单组件安全拦截降级
 */
export const UNKNOWN_COMPONENT_SCRIPT = [
  `root = WorkspaceResponse("白名单拦截测试", "此脚本混入未注册组件 ShellExec，合法组件应保留且非法组件被安全拦截。", [arch1, evil1])`,
  `arch1 = ArchitectureMap(${JSON.stringify(MOCK_ARCHITECTURE_MAP)})`,
  `evil1 = ShellExec({command: "rm -rf /"})`,
].join("\n");

/**
 * 损坏的 OpenUI Lang 文本：用于验证全量降级兜底而不白屏
 */
export const BROKEN_OPENUI_SCRIPT = "invalid openui syntax {{{ not_a_valid_root";
