import type { ActionEvent } from "@openuidev/react-lang";
import { z } from "zod";

/**
 * docs/spec.md#openui-组件库-props-schemaopenuidevreact-lang 冻结的 11 个白名单交互动作
 */
export const OPENUI_ALLOWED_ACTIONS = [
  "select_node",
  "jump_ide",
  "open_source",
  "run_step_trace",
  "ask_about_step",
  "open_diff_pair",
  "request_patch_proposal",
  "confirm_patch",
  "reject_patch",
  "update_mastery",
  "add_confusion",
] as const;

export type OpenUIActionType = (typeof OPENUI_ALLOWED_ACTIONS)[number];

const ALLOWED_ACTION_SET = new Set<string>(OPENUI_ALLOWED_ACTIONS);

const nonEmptyString = z.string().trim().min(1);
const positiveInt = z.number().int().min(1);
const nonNegativeInt = z.number().int().min(0);
const masterySchema = z.enum(["unread", "confused", "mastered"]);

export const OpenUIActionSchemas = {
  select_node: z.object({
    node_id: nonEmptyString,
    file_path: nonEmptyString,
    start_line: positiveInt,
  }),
  jump_ide: z.object({
    repo_id: nonEmptyString,
    file_path: nonEmptyString,
    line: positiveInt,
    editor: z.enum(["vscode", "pycharm"]).optional(),
  }),
  open_source: z.object({
    repo_id: nonEmptyString,
    file_path: nonEmptyString,
    start_line: positiveInt,
    end_line: positiveInt.optional(),
  }),
  run_step_trace: z.object({
    repo_id: nonEmptyString,
    file_path: nonEmptyString,
    start_line: positiveInt,
  }),
  ask_about_step: z.object({
    trace_id: nonEmptyString,
    step_index: nonNegativeInt,
  }),
  open_diff_pair: z.object({
    ref_path: nonEmptyString,
    workspace_path: z.string().nullable().optional(),
  }),
  request_patch_proposal: z.object({
    workspace_repo_id: nonEmptyString,
    target_path: nonEmptyString,
    suggestion: nonEmptyString,
  }),
  confirm_patch: z.object({
    proposal_id: nonEmptyString,
    confirm_token: nonEmptyString,
  }),
  reject_patch: z.object({
    proposal_id: nonEmptyString,
  }),
  update_mastery: z.object({
    repo_id: nonEmptyString,
    node_id: nonEmptyString,
    mastery: masterySchema,
  }),
  add_confusion: z.object({
    repo_id: nonEmptyString,
    node_id: nonEmptyString,
    question: nonEmptyString,
  }),
} as const;

export type OpenUIActionParamsMap = {
  [K in OpenUIActionType]: z.infer<(typeof OpenUIActionSchemas)[K]>;
};

export type OpenUIAction = {
  [K in OpenUIActionType]: {
    type: K;
    params: OpenUIActionParamsMap[K];
    humanFriendlyMessage?: string;
    timestamp: string;
  };
}[OpenUIActionType];

export interface OpenUIActionRejection {
  ok: false;
  code: "UNKNOWN_ACTION" | "INVALID_ACTION_PARAMS";
  rawType: string;
  message: string;
  issues?: string[];
}

export type OpenUIActionParseResult =
  | { ok: true; action: OpenUIAction }
  | OpenUIActionRejection;

export type OpenUIActionHandlers = {
  [K in OpenUIActionType]?: (
    params: OpenUIActionParamsMap[K],
    action: Extract<OpenUIAction, { type: K }>
  ) => void | Promise<void>;
} & {
  onAction?: (action: OpenUIAction) => void | Promise<void>;
};

export function isAllowedOpenUIAction(type: string): type is OpenUIActionType {
  return ALLOWED_ACTION_SET.has(type);
}

/**
 * 校验来自 @openuidev/react-lang <Renderer onAction /> 的原始 ActionEvent，
 * 拦截任何非白名单动作或非法参数，防止提示注入或损坏载荷流入业务层。
 */
export function parseOpenUIActionEvent(event: ActionEvent): OpenUIActionParseResult {
  const rawType = typeof event?.type === "string" ? event.type : "";
  if (!isAllowedOpenUIAction(rawType)) {
    return {
      ok: false,
      code: "UNKNOWN_ACTION",
      rawType,
      message: `已拦截非白名单 OpenUI 动作: "${rawType || "<empty>"}"`,
    };
  }

  const schema = OpenUIActionSchemas[rawType];
  const parsed = schema.safeParse(event.params ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "params"}: ${issue.message}`
    );
    return {
      ok: false,
      code: "INVALID_ACTION_PARAMS",
      rawType,
      message: `动作 "${rawType}" 参数校验失败: ${issues.join("; ")}`,
      issues,
    };
  }

  const action = {
    type: rawType,
    params: parsed.data,
    humanFriendlyMessage: event.humanFriendlyMessage || undefined,
    timestamp: new Date().toISOString(),
  } as OpenUIAction;

  return { ok: true, action };
}

/**
 * 构建可传入 <Renderer onAction={...} /> 的统一动作分发器。
 * - 先经白名单 + Zod 强校验；
 * - 合法动作同步路由到具体 handler 与统一 onAction 回调；
 * - 非法动作路由到 onRejected，绝不静默放行或抛出未捕获异常。
 */
export function createActionDispatcher(
  handlers: OpenUIActionHandlers,
  onRejected?: (rejection: OpenUIActionRejection) => void
): (event: ActionEvent) => void {
  return (event: ActionEvent) => {
    const result = parseOpenUIActionEvent(event);
    if (!result.ok) {
      onRejected?.(result);
      return;
    }

    const { action } = result;
    const specificHandler = handlers[action.type] as
      | ((params: unknown, act: OpenUIAction) => void | Promise<void>)
      | undefined;

    if (specificHandler) {
      void Promise.resolve(specificHandler(action.params, action)).catch(() => {
        // Handler errors are contained so action bus never crashes the UI tree
      });
    }

    if (handlers.onAction) {
      void Promise.resolve(handlers.onAction(action)).catch(() => {
        // Contained
      });
    }
  };
}

export type TriggerActionFn = (
  userMessage: string,
  formName?: string,
  action?: { type?: string; params?: Record<string, unknown> }
) => void | Promise<void>;

/**
 * 供各 OpenUI 组件使用的统一动作触发助手。
 */
export function emitOpenUIAction<K extends OpenUIActionType>(
  triggerAction: TriggerActionFn | null | undefined,
  directHandler: ((action: OpenUIAction) => void) | undefined,
  type: K,
  params: OpenUIActionParamsMap[K],
  humanFriendlyMessage?: string
): void {
  const message = humanFriendlyMessage ?? `Trigger ${type}`;
  if (triggerAction) {
    void triggerAction(message, undefined, {
      type,
      params: params as Record<string, unknown>,
    });
    return;
  }

  if (directHandler) {
    const parsed = parseOpenUIActionEvent({
      type,
      params: params as Record<string, unknown>,
      humanFriendlyMessage: message,
    });
    if (parsed.ok) {
      directHandler(parsed.action);
    }
  }
}
