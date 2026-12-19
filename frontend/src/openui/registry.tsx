import { createParser, type ParseResult } from "@openuidev/react-lang";
import { partialJSONParse } from "@openuidev/react-headless";
import { ThemeProvider } from "@openuidev/react-ui";
import { z } from "zod";
import type { OpenUIActionType } from "./actions";
import {
  codeGuideLibrary,
  createCodeGuideLibrary,
  OPENUI_WHITELIST,
  type CodeGuideLibrary,
  type OpenUIComponentName,
} from "./library";

export interface OpenUIComponentMeta {
  name: OpenUIComponentName;
  role: "root" | "widget";
  title: string;
  description: string;
  actions: readonly OpenUIActionType[];
}

export const OPENUI_COMPONENT_REGISTRY: Record<OpenUIComponentName, OpenUIComponentMeta> = {
  WorkspaceResponse: {
    name: "WorkspaceResponse",
    role: "root",
    title: "导读根容器",
    description: "承载本次导读标题、一句话结论与 1-3 个白名单子组件。",
    actions: [],
  },
  ArchitectureMap: {
    name: "ArchitectureMap",
    role: "widget",
    title: "骨架主链路地图",
    description: "展示去胶水后的核心模块节点、上下游连线、隐藏胶水数与掌握度。",
    actions: ["select_node", "jump_ide"],
  },
  MentalModelCard: {
    name: "MentalModelCard",
    role: "widget",
    title: "极简心智模型对照",
    description: "源码与 15-50 行去抽象极简伪代码对照、设计动机与行号映射。",
    actions: ["open_source", "run_step_trace"],
  },
  StepExecutionPlayer: {
    name: "StepExecutionPlayer",
    role: "widget",
    title: "步进执行播放器",
    description: "可视化回放真实沙箱采集或模拟推演的逐行状态与 Mock 记录。",
    actions: ["jump_ide", "ask_about_step"],
  },
  DualRepoDiff: {
    name: "DualRepoDiff",
    role: "widget",
    title: "双仓差异分析",
    description: "对比参考仓（只读）与我的项目模块差距并提供补丁提案入口。",
    actions: ["open_diff_pair", "request_patch_proposal"],
  },
  PatchConfirmCard: {
    name: "PatchConfirmCard",
    role: "widget",
    title: "高风险写入确认门禁",
    description: "展示 Unified Diff 与风险摘要，要求用户显式确认后才提交 Token。",
    actions: ["confirm_patch", "reject_patch"],
  },
  LearningMemoryCard: {
    name: "LearningMemoryCard",
    role: "widget",
    title: "外置学习记忆卡片",
    description: "记录一句话定位、上下游关系、掌握度与困惑笔记。",
    actions: ["update_mastery", "add_confusion"],
  },
};

const WHITELIST_SET = new Set<string>(OPENUI_WHITELIST);

export function isWhitelistedComponent(name: string): name is OpenUIComponentName {
  return WHITELIST_SET.has(name);
}

export function getRegisteredComponentNames(
  library: CodeGuideLibrary = codeGuideLibrary
): OpenUIComponentName[] {
  return Object.keys(library.components).filter(isWhitelistedComponent);
}

const FORBIDDEN_MARKUP_RE = /<\s*script\b|<\/\s*script\s*>|javascript\s*:|on(?:error|load)\s*=/i;
const COMPONENT_CALL_RE = /\b([A-Z][A-Za-z0-9_]*)\s*\(/g;

export interface OpenUIScriptInspection {
  ok: boolean;
  hasRoot: boolean;
  statementCount: number;
  unknownComponents: string[];
  hasForbiddenMarkup: boolean;
  parseErrors: Array<{
    code: string;
    component: string;
    message: string;
  }>;
  parseResult: ParseResult | null;
}

/**
 * 对 OpenUI Lang 脚本做白名单组件校验、危险标签预检与官方 parser 结构化分析。
 * 用于在 SSR、单测与前端 <OpenUIRenderer /> 结算态统一拦截未知组件或损坏脚本并给出清晰降级诊断。
 */
export function inspectOpenUIScript(
  script: string,
  library: CodeGuideLibrary = codeGuideLibrary
): OpenUIScriptInspection {
  const trimmed = (script ?? "").trim();
  if (!trimmed) {
    return {
      ok: true,
      hasRoot: false,
      statementCount: 0,
      unknownComponents: [],
      hasForbiddenMarkup: false,
      parseErrors: [],
      parseResult: null,
    };
  }

  const hasForbiddenMarkup = FORBIDDEN_MARKUP_RE.test(trimmed);
  const unknownSet = new Set<string>();

  // 1. 通过 @openuidev/react-lang 官方 parser 解析
  let parseResult: ParseResult | null = null;
  const parseErrors: Array<{ code: string; component: string; message: string }> = [];

  try {
    const parser = createParser(library.toJSONSchema(), library.root);
    parseResult = parser.parse(trimmed);
    for (const err of parseResult.meta.errors) {
      parseErrors.push({
        code: err.code,
        component: err.component,
        message: err.message,
      });
      if (err.code === "unknown-component" && err.component) {
        unknownSet.add(err.component);
      }
    }
  } catch (err) {
    parseErrors.push({
      code: "parse-exception",
      component: "Parser",
      message: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. 补充扫描顶层语句右侧的 PascalCase 调用，确保非白名单调用即使未接入 root 也被检出
  for (const line of trimmed.split(/\r?\n/)) {
    const eqIdx = line.indexOf("=");
    if (eqIdx < 0) continue;
    const rhs = line.slice(eqIdx + 1).trim();
    const match = /^([A-Z][A-Za-z0-9_]*)\s*\(/.exec(rhs);
    if (match && !isWhitelistedComponent(match[1])) {
      unknownSet.add(match[1]);
    }
  }

  // 检查是否包含其他未被 parser 捕获的非法根调用
  if (!parseResult?.root && parseErrors.length === 0) {
    for (const match of trimmed.matchAll(COMPONENT_CALL_RE)) {
      if (!isWhitelistedComponent(match[1])) {
        unknownSet.add(match[1]);
      }
    }
    parseErrors.push({
      code: "parse-failed",
      component: library.root ?? "WorkspaceResponse",
      message: "脚本无法解析为合法的 OpenUI Lang（首行须绑定 root = WorkspaceResponse(...)）",
    });
  }

  const unknownComponents = [...unknownSet];
  const statementCount = parseResult?.meta.statementCount ?? 0;
  const hasRoot = Boolean(parseResult?.root);
  const ok =
    hasRoot &&
    !hasForbiddenMarkup &&
    unknownComponents.length === 0 &&
    parseErrors.length === 0;

  return {
    ok,
    hasRoot,
    statementCount,
    unknownComponents,
    hasForbiddenMarkup,
    parseErrors,
    parseResult,
  };
}

export interface OpenUIPackageProbe {
  reactLangReady: boolean;
  reactUiReady: boolean;
  reactHeadlessReady: boolean;
  zodReady: boolean;
  registeredComponents: OpenUIComponentName[];
}

export function probeOpenUIRuntime(
  library: CodeGuideLibrary = codeGuideLibrary
): OpenUIPackageProbe {
  const headlessSample = partialJSONParse('{"status":"ok"}') as { status?: string } | null;
  const zodSample = z.object({ ok: z.boolean() }).safeParse({ ok: true });
  return {
    reactLangReady: typeof library.toJSONSchema === "function",
    reactUiReady: typeof ThemeProvider === "function",
    reactHeadlessReady: headlessSample?.status === "ok",
    zodReady: zodSample.success,
    registeredComponents: getRegisteredComponentNames(library),
  };
}

export { codeGuideLibrary, createCodeGuideLibrary, OPENUI_WHITELIST };
