import { createElement } from "react";
import {
  createLibrary,
  defineComponent,
  useIsStreaming,
  useTriggerAction,
} from "@openuidev/react-lang";
import { z } from "zod";
import { emitOpenUIAction, type OpenUIAction, type TriggerActionFn } from "./actions";
import { ArchitectureMapView } from "./components/ArchitectureMapView";
import { DualRepoDiffView } from "./components/DualRepoDiffView";
import { LearningMemoryCardView } from "./components/LearningMemoryCardView";
import { MentalModelCardView } from "./components/MentalModelCardView";
import { PatchConfirmCardView } from "./components/PatchConfirmCardView";
import { StepExecutionPlayerView } from "./components/StepExecutionPlayerView";
import { WorkspaceResponseView } from "./components/WorkspaceResponseView";
import type { OpenUIComponentOverrides } from "./components/types";

/**
 * docs/spec.md & prompts/openui_system_v1.md 冻结的 7 个 OpenUI 白名单组件
 */
export const OPENUI_WHITELIST = [
  "WorkspaceResponse",
  "ArchitectureMap",
  "MentalModelCard",
  "StepExecutionPlayer",
  "DualRepoDiff",
  "PatchConfirmCard",
  "LearningMemoryCard",
] as const;

export type OpenUIComponentName = (typeof OPENUI_WHITELIST)[number];
export type OpenUIChildComponentName = Exclude<OpenUIComponentName, "WorkspaceResponse">;

const nonBlankString = z.string().refine((val) => /\S/.test(val), {
  message: "must contain at least one non-whitespace character",
});

const MasterySchema = z.enum(["unread", "confused", "mastered"]);

/* ---------- 1. ArchitectureMap Schema ---------- */

export const ArchitectureNodeSchema = z.object({
  id: nonBlankString,
  label: z.string(),
  role_summary: z.string(),
  file_path: nonBlankString,
  start_line: z.number().int().min(1),
  mastery: MasterySchema,
  is_core: z.boolean(),
});

export const ArchitectureEdgeSchema = z.object({
  from_id: nonBlankString,
  to_id: nonBlankString,
  relation: z.string(),
});

export const ArchitectureMapPayloadSchema = z.object({
  repo_id: nonBlankString,
  nodes: z.array(ArchitectureNodeSchema),
  edges: z.array(ArchitectureEdgeSchema),
  hidden_glue_count: z.number().int().min(0),
});

/* ---------- 2. MentalModelCard Schema ---------- */

export const SourceRefSchema = z.object({
  repo_id: nonBlankString,
  file_path: nonBlankString,
  start_line: z.number().int().min(1),
  end_line: z.number().int().min(1),
});

export const LineMappingSchema = z.object({
  pseudo_line: z.number().int().min(1),
  source_line: z.number().int().min(1),
  note: z.string(),
});

function countCodeLines(text: string): number {
  const normalized = text.replace(/\r?\n$/, "");
  if (!normalized) return 0;
  return normalized.split(/\r?\n/).length;
}

export const MentalModelCardPayloadSchema = z.object({
  title: nonBlankString,
  design_motivation: nonBlankString,
  source_ref: SourceRefSchema,
  minimal_pseudocode: z.string(),
  line_mappings: z.array(LineMappingSchema).min(1),
});

export const MentalModelCardStrictSchema = MentalModelCardPayloadSchema.superRefine((val, ctx) => {
  const lines = countCodeLines(val.minimal_pseudocode);
  if (lines < 15 || lines > 50) {
    ctx.addIssue({
      code: "custom",
      path: ["minimal_pseudocode"],
      message: `minimal_pseudocode must be 15-50 lines (got ${lines})`,
    });
  }
  if (val.source_ref.end_line < val.source_ref.start_line) {
    ctx.addIssue({
      code: "custom",
      path: ["source_ref", "end_line"],
      message: "source_ref.end_line must be >= start_line",
    });
  }
});

/* ---------- 3. StepExecutionPlayer (StepTrace) Schema ---------- */

export const CodeLineSchema = z.object({
  line: z.number().int().min(1),
  text: z.string(),
});

export const MockedCallSchema = z.object({
  step_index: z.number().int().min(0),
  target: nonBlankString,
  kind: z.enum(["llm_mock", "http_mock", "io_mock"]),
  args_summary: z.string(),
  mock_return: z.string(),
});

export const LocalsDiffSchema = z.object({
  added: z.record(z.string(), z.unknown()),
  changed: z.record(z.string(), z.unknown()),
  removed: z.array(z.string()),
});

export const StructureEventSchema = z.object({
  target: z.string(),
  op: z.string().min(1),
  summary: z.string(),
});

export const TraceStepSchema = z.object({
  index: z.number().int().min(0),
  line: z.number().int().min(1),
  function: z.string(),
  event: z.enum(["call", "line", "return", "exception"]),
  locals_snapshot: z.record(z.string(), z.unknown()),
  locals_diff: LocalsDiffSchema,
  structure_events: z.array(StructureEventSchema),
  stdout_delta: z.string(),
  explanation: z.string(),
});

/**
 * 注意：@openuidev/lang-core 对 required 字段会拒绝 JSON null（报 null-required），
 * 因此在给 defineComponent 的 parser schema 中将 fallback_reason 声明为 nullable().optional()，
 * 并在 StepExecutionPlayerStrictSchema 中严格校验 mode 与 fallback_reason 的契约约束。
 */
export const StepExecutionPlayerPayloadSchema = z.object({
  trace_id: nonBlankString,
  repo_id: nonBlankString,
  file_path: nonBlankString,
  language: z.enum(["python", "typescript", "javascript"]),
  entry_symbol: z.string(),
  mode: z.enum(["real", "simulated"]),
  fallback_reason: z.string().nullable().optional(),
  code_lines: z.array(CodeLineSchema).min(1),
  mocked_calls: z.array(MockedCallSchema),
  steps: z.array(TraceStepSchema).min(1).max(200),
  truncated: z.boolean(),
  duration_ms: z.number().min(0),
});

export const StepExecutionPlayerStrictSchema = StepExecutionPlayerPayloadSchema.superRefine(
  (val, ctx) => {
    if (val.mode === "real" && val.fallback_reason !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["fallback_reason"],
        message: 'fallback_reason must be null when mode === "real"',
      });
    }
    if (
      val.mode === "simulated" &&
      (typeof val.fallback_reason !== "string" || !/\S/.test(val.fallback_reason))
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["fallback_reason"],
        message: 'fallback_reason must be a non-empty string when mode === "simulated"',
      });
    }
  }
);

/* ---------- 4. DualRepoDiff Schema ---------- */

export const DualDiffGapSchema = z.object({
  title: nonBlankString,
  severity: z.enum(["high", "medium", "low"]),
  ref_evidence: z.string(),
  workspace_status: z.string(),
  suggestion: z.string(),
});

export const DualRepoDiffPayloadSchema = z.object({
  reference_repo_id: nonBlankString,
  workspace_repo_id: nonBlankString,
  module_pair: z.object({
    ref_path: nonBlankString,
    workspace_path: z.string().nullable().optional(),
  }),
  similarities: z.array(z.string()),
  gaps: z.array(DualDiffGapSchema),
});

/* ---------- 5. PatchConfirmCard Schema ---------- */

export const PatchConfirmCardPayloadSchema = z.object({
  proposal_id: nonBlankString,
  repo_id: nonBlankString,
  target_path: nonBlankString,
  confirm_token: nonBlankString,
  expires_at: nonBlankString,
  unified_diff: z.string(),
  risk_summary: z.string(),
  base_sha256: nonBlankString,
});

const UNIFIED_DIFF_HEADER_RE = /(^|\n)--- [^\n]+\n\+\+\+ [^\n]+\n@@ /;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;

export const PatchConfirmCardStrictSchema = PatchConfirmCardPayloadSchema.superRefine((val, ctx) => {
  if (!UNIFIED_DIFF_HEADER_RE.test(val.unified_diff)) {
    ctx.addIssue({
      code: "custom",
      path: ["unified_diff"],
      message: "unified_diff must contain valid unified diff headers (--- / +++ / @@)",
    });
  }
  if (!SHA256_HEX_RE.test(val.base_sha256)) {
    ctx.addIssue({
      code: "custom",
      path: ["base_sha256"],
      message: "base_sha256 must be a 64-character hex string",
    });
  }
});

/* ---------- 6. LearningMemoryCard Schema ---------- */

export const ConfusionNoteSchema = z.object({
  id: nonBlankString,
  question: nonBlankString,
  line_range: z.string().nullable().optional(),
  resolved: z.boolean(),
  answer: z.string().nullable().optional(),
  created_at: z.string().optional(),
});

export const LearningMemoryCardPayloadSchema = z.object({
  repo_id: nonBlankString,
  node_id: nonBlankString,
  module_title: z.string(),
  file_path: z.string().optional(),
  one_liner: z.string(),
  upstream: z.array(z.string()),
  downstream: z.array(z.string()),
  mastery: MasterySchema,
  confusions: z.array(ConfusionNoteSchema),
  updated_at: z.string().optional(),
});

/* ---------- 契约级 Zod 校验工具 ---------- */

const STRICT_PAYLOAD_SCHEMAS: Record<OpenUIChildComponentName, z.ZodTypeAny> = {
  ArchitectureMap: ArchitectureMapPayloadSchema,
  MentalModelCard: MentalModelCardStrictSchema,
  StepExecutionPlayer: StepExecutionPlayerStrictSchema,
  DualRepoDiff: DualRepoDiffPayloadSchema,
  PatchConfirmCard: PatchConfirmCardStrictSchema,
  LearningMemoryCard: LearningMemoryCardPayloadSchema,
};

export interface PayloadValidationResult {
  success: boolean;
  errors: string[];
}

export function validateComponentPayload(
  componentName: OpenUIChildComponentName,
  payload: unknown
): PayloadValidationResult {
  const schema = STRICT_PAYLOAD_SCHEMAS[componentName];
  if (!schema) {
    return { success: false, errors: [`Unknown component: ${componentName}`] };
  }
  const res = schema.safeParse(payload);
  if (res.success) {
    return { success: true, errors: [] };
  }
  return {
    success: false,
    errors: res.error.issues.map((i) => `${i.path.join(".") || "payload"}: ${i.message}`),
  };
}

/* ---------- 安全的 OpenUI Context Hook 桥接 ---------- */

function useOptionalTriggerAction(): TriggerActionFn | null {
  try {
    return useTriggerAction() as TriggerActionFn;
  } catch {
    return null;
  }
}

function useOptionalIsStreaming(): boolean {
  try {
    return useIsStreaming();
  } catch {
    return false;
  }
}

function makeBridgeHandler(triggerAction: TriggerActionFn | null): (action: OpenUIAction) => void {
  return (action: OpenUIAction) => {
    emitOpenUIAction(
      triggerAction,
      undefined,
      action.type,
      action.params as never,
      action.humanFriendlyMessage
    );
  };
}

/* ---------- createCodeGuideLibrary（defineComponent + zod + createLibrary） ---------- */

export function createCodeGuideLibrary(overrides?: OpenUIComponentOverrides) {
  const WorkspaceComp = overrides?.WorkspaceResponse ?? WorkspaceResponseView;
  const ArchComp = overrides?.ArchitectureMap ?? ArchitectureMapView;
  const MentalComp = overrides?.MentalModelCard ?? MentalModelCardView;
  const StepComp = overrides?.StepExecutionPlayer ?? StepExecutionPlayerView;
  const DiffComp = overrides?.DualRepoDiff ?? DualRepoDiffView;
  const PatchComp = overrides?.PatchConfirmCard ?? PatchConfirmCardView;
  const MemoryComp = overrides?.LearningMemoryCard ?? LearningMemoryCardView;

  const ArchitectureMapComponent = defineComponent({
    name: "ArchitectureMap",
    description:
      "骨架主链路地图：展示去胶水后的核心模块节点、上下游有向连线、隐藏胶水数与学习掌握度。",
    props: z.object({
      payload: ArchitectureMapPayloadSchema,
    }),
    component: ({ props }) => {
      const triggerAction = useOptionalTriggerAction();
      const isStreaming = useOptionalIsStreaming();
      return createElement(ArchComp, {
        data: props?.payload,
        isStreaming,
        onAction: makeBridgeHandler(triggerAction),
      });
    },
  });

  const MentalModelCardComponent = defineComponent({
    name: "MentalModelCard",
    description:
      "源码 + 15-50 行去抽象极简心智模型对照卡片，展示设计动机、伪代码与源码行号映射。",
    props: z.object({
      payload: MentalModelCardPayloadSchema,
    }),
    component: ({ props }) => {
      const triggerAction = useOptionalTriggerAction();
      const isStreaming = useOptionalIsStreaming();
      return createElement(MentalComp, {
        data: props?.payload,
        isStreaming,
        onAction: makeBridgeHandler(triggerAction),
      });
    },
  });

  const StepExecutionPlayerComponent = defineComponent({
    name: "StepExecutionPlayer",
    description:
      "步进式可视化代码执行播放器：展示真实沙箱采集或模拟推演的代码行号、变量 Diff 与 Mock 调用记录。",
    props: z.object({
      payload: StepExecutionPlayerPayloadSchema,
    }),
    component: ({ props }) => {
      const triggerAction = useOptionalTriggerAction();
      const isStreaming = useOptionalIsStreaming();
      return createElement(StepComp, {
        data: props?.payload as never,
        isStreaming,
        onAction: makeBridgeHandler(triggerAction),
      });
    },
  });

  const DualRepoDiffComponent = defineComponent({
    name: "DualRepoDiff",
    description:
      "双仓差异分析卡片：对比只读参考仓与我的项目模块，列出共同点、按严重度分级的差距与改进补丁提案入口。",
    props: z.object({
      payload: DualRepoDiffPayloadSchema,
    }),
    component: ({ props }) => {
      const triggerAction = useOptionalTriggerAction();
      const isStreaming = useOptionalIsStreaming();
      return createElement(DiffComp, {
        data: props?.payload,
        isStreaming,
        onAction: makeBridgeHandler(triggerAction),
      });
    },
  });

  const PatchConfirmCardComponent = defineComponent({
    name: "PatchConfirmCard",
    description:
      "高风险写入确认门禁卡片：展示目标路径、Unified Diff 与风险摘要，要求用户显式确认后才提交 confirm_token。",
    props: z.object({
      payload: PatchConfirmCardPayloadSchema,
    }),
    component: ({ props }) => {
      const triggerAction = useOptionalTriggerAction();
      const isStreaming = useOptionalIsStreaming();
      return createElement(PatchComp, {
        data: props?.payload,
        isStreaming,
        onAction: makeBridgeHandler(triggerAction),
      });
    },
  });

  const LearningMemoryCardComponent = defineComponent({
    name: "LearningMemoryCard",
    description:
      "外置学习记忆卡片：展示与维护模块一句话定位、上下游关系、掌握度状态与困惑记录。",
    props: z.object({
      payload: LearningMemoryCardPayloadSchema,
    }),
    component: ({ props }) => {
      const triggerAction = useOptionalTriggerAction();
      const isStreaming = useOptionalIsStreaming();
      return createElement(MemoryComp, {
        data: props?.payload,
        isStreaming,
        onAction: makeBridgeHandler(triggerAction),
      });
    },
  });

  const WorkspaceResponseComponent = defineComponent({
    name: "WorkspaceResponse",
    description: "OpenUI 导读根容器：承接导读标题、一句话结论与白名单子组件列表。",
    props: z.object({
      title: z.string(),
      summary: z.string(),
      children: z.array(
        z.union([
          ArchitectureMapComponent.ref,
          MentalModelCardComponent.ref,
          StepExecutionPlayerComponent.ref,
          DualRepoDiffComponent.ref,
          PatchConfirmCardComponent.ref,
          LearningMemoryCardComponent.ref,
        ])
      ),
    }),
    component: ({ props, renderNode }) => {
      const isStreaming = useOptionalIsStreaming();
      return createElement(
        WorkspaceComp,
        {
          title: props?.title,
          summary: props?.summary,
          isStreaming,
        },
        props?.children ? renderNode(props.children) : null
      );
    },
  });

  return createLibrary({
    root: "WorkspaceResponse",
    components: [
      WorkspaceResponseComponent,
      ArchitectureMapComponent,
      MentalModelCardComponent,
      StepExecutionPlayerComponent,
      DualRepoDiffComponent,
      PatchConfirmCardComponent,
      LearningMemoryCardComponent,
    ],
  });
}

export type CodeGuideLibrary = ReturnType<typeof createCodeGuideLibrary>;

export const codeGuideLibrary: CodeGuideLibrary = createCodeGuideLibrary();
