import type {
  ErrorEnvelope,
  PatchProposal,
  RepoRole,
} from "../../contracts/types";

export type DiffLineType =
  | "add"
  | "del"
  | "context"
  | "hunk"
  | "meta"
  | "no_newline";

export interface ParsedDiffLine {
  index: number;
  type: DiffLineType;
  raw: string;
  prefix: string;
  content: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffStats {
  additions: number;
  deletions: number;
  hunkCount: number;
  affectedFiles: string[];
  isNewFile: boolean;
  isDeleteFile: boolean;
  firstChangedLine: number;
}

export interface ParsedUnifiedDiff {
  lines: ParsedDiffLine[];
  stats: DiffStats;
}

export type PatchRiskLevel = "high" | "medium" | "low";

export interface PatchRiskAssessment {
  level: PatchRiskLevel;
  label: string;
  reasons: string[];
  affectedFiles: string[];
  stats: DiffStats;
}

export interface NormalizedPatchProposal {
  proposal_id: string;
  repo_id: string;
  target_path: string;
  confirm_token: string;
  expires_at: string;
  unified_diff: string;
  risk_summary: string;
  base_sha256: string;
}

export interface TokenExpiryState {
  valid: boolean;
  expired: boolean;
  expiringSoon: boolean;
  remainingMs: number | null;
  formatted: string;
}

export type PatchErrorKind =
  | "token_expired"
  | "file_conflict"
  | "reference_readonly"
  | "generic_error";

export interface ClassifiedPatchError {
  kind: PatchErrorKind;
  code: string;
  httpStatus: number | null;
  title: string;
  message: string;
  hint: string;
  traceId: string;
  canRegenerate: boolean;
  canOpenSource: boolean;
  expectedSha256?: string;
  currentSha256?: string;
}

export type PatchCardStatus =
  | "pending"
  | "submitting"
  | "submitted"
  | "applied"
  | "rejected"
  | "error";

export type PatchGateBlockReason =
  | "STREAMING"
  | "INCOMPLETE_PROPOSAL"
  | "REFERENCE_REPO_READONLY"
  | "TOKEN_EXPIRED"
  | "FILE_CONFLICT"
  | "CONFIRMATION_REQUIRED"
  | "TERMINAL_STATE"
  | "SUBMITTING";

export interface PatchGateResult {
  canCheckAck: boolean;
  canConfirm: boolean;
  canReject: boolean;
  blockReason: PatchGateBlockReason | null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * 防御性归一化：容忍流式渲染过程中不完整或字段缺失的嵌套 props。
 */
export function normalizePatchProposal(
  data?: Partial<PatchProposal> | Record<string, unknown> | null
): NormalizedPatchProposal {
  if (!data || typeof data !== "object") {
    return {
      proposal_id: "",
      repo_id: "",
      target_path: "",
      confirm_token: "",
      expires_at: "",
      unified_diff: "",
      risk_summary: "",
      base_sha256: "",
    };
  }
  const obj = data as Record<string, unknown>;
  return {
    proposal_id: asString(obj.proposal_id),
    repo_id: asString(obj.repo_id),
    target_path: asString(obj.target_path),
    confirm_token: asString(obj.confirm_token),
    expires_at: asString(obj.expires_at),
    unified_diff: asString(obj.unified_diff),
    risk_summary: asString(obj.risk_summary),
    base_sha256: asString(obj.base_sha256),
  };
}

function stripDiffPathPrefix(rawPath: string): string {
  const cleaned = rawPath.split("\t")[0].trim();
  if (cleaned === "/dev/null") return "";
  return cleaned.replace(/^[ab]\//, "");
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/;

/**
 * 解析 Unified Diff，提取逐行类型、新旧双列行号、增删计数与受影响文件列表。
 */
export function parseUnifiedDiff(
  rawDiff: unknown,
  fallbackTargetPath = ""
): ParsedUnifiedDiff {
  const text = typeof rawDiff === "string" ? rawDiff : "";
  if (!text) {
    const affectedFiles = fallbackTargetPath ? [fallbackTargetPath] : [];
    return {
      lines: [],
      stats: {
        additions: 0,
        deletions: 0,
        hunkCount: 0,
        affectedFiles,
        isNewFile: false,
        isDeleteFile: false,
        firstChangedLine: 1,
      },
    };
  }

  const normalized = text.replace(/\r\n/g, "\n");
  const rawLines = normalized.split("\n");
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const lines: ParsedDiffLine[] = [];
  const fileSet = new Set<string>();
  let additions = 0;
  let deletions = 0;
  let hunkCount = 0;
  let isNewFile = false;
  let isDeleteFile = false;
  let firstChangedLine: number | null = null;
  let oldCursor: number | null = null;
  let newCursor: number | null = null;

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];

    if (raw.startsWith("--- ")) {
      const p = raw.slice(4).trim();
      if (p === "/dev/null") {
        isNewFile = true;
      } else {
        const stripped = stripDiffPathPrefix(p);
        if (stripped) fileSet.add(stripped);
      }
      lines.push({
        index: i,
        type: "meta",
        raw,
        prefix: "---",
        content: raw.slice(3),
        oldLine: null,
        newLine: null,
      });
      continue;
    }

    if (raw.startsWith("+++ ")) {
      const p = raw.slice(4).trim();
      if (p === "/dev/null") {
        isDeleteFile = true;
      } else {
        const stripped = stripDiffPathPrefix(p);
        if (stripped) fileSet.add(stripped);
      }
      lines.push({
        index: i,
        type: "meta",
        raw,
        prefix: "+++",
        content: raw.slice(3),
        oldLine: null,
        newLine: null,
      });
      continue;
    }

    if (
      raw.startsWith("diff --git ") ||
      raw.startsWith("index ") ||
      raw.startsWith("new file mode ") ||
      raw.startsWith("deleted file mode ")
    ) {
      lines.push({
        index: i,
        type: "meta",
        raw,
        prefix: "",
        content: raw,
        oldLine: null,
        newLine: null,
      });
      continue;
    }

    if (raw.startsWith("@@")) {
      hunkCount += 1;
      const match = HUNK_HEADER_RE.exec(raw);
      if (match) {
        oldCursor = Number.parseInt(match[1], 10);
        newCursor = Number.parseInt(match[3], 10);
      }
      lines.push({
        index: i,
        type: "hunk",
        raw,
        prefix: "@@",
        content: raw,
        oldLine: null,
        newLine: null,
      });
      continue;
    }

    if (raw.startsWith("\\ No newline")) {
      lines.push({
        index: i,
        type: "no_newline",
        raw,
        prefix: "\\",
        content: raw.slice(1),
        oldLine: null,
        newLine: null,
      });
      continue;
    }

    if (raw.startsWith("+")) {
      additions += 1;
      const newLine = newCursor !== null ? newCursor : null;
      if (newCursor !== null) {
        if (firstChangedLine === null) firstChangedLine = newCursor;
        newCursor += 1;
      }
      lines.push({
        index: i,
        type: "add",
        raw,
        prefix: "+",
        content: raw.slice(1),
        oldLine: null,
        newLine,
      });
      continue;
    }

    if (raw.startsWith("-")) {
      deletions += 1;
      const oldLine = oldCursor !== null ? oldCursor : null;
      if (oldCursor !== null) {
        if (firstChangedLine === null) firstChangedLine = newCursor ?? oldCursor;
        oldCursor += 1;
      }
      lines.push({
        index: i,
        type: "del",
        raw,
        prefix: "-",
        content: raw.slice(1),
        oldLine,
        newLine: null,
      });
      continue;
    }

    const oldLine = oldCursor !== null ? oldCursor : null;
    const newLine = newCursor !== null ? newCursor : null;
    if (oldCursor !== null) oldCursor += 1;
    if (newCursor !== null) newCursor += 1;
    lines.push({
      index: i,
      type: "context",
      raw,
      prefix: " ",
      content: raw.startsWith(" ") ? raw.slice(1) : raw,
      oldLine,
      newLine,
    });
  }

  if (fileSet.size === 0 && fallbackTargetPath) {
    fileSet.add(fallbackTargetPath);
  }

  return {
    lines,
    stats: {
      additions,
      deletions,
      hunkCount,
      affectedFiles: Array.from(fileSet),
      isNewFile,
      isDeleteFile,
      firstChangedLine: Math.max(1, firstChangedLine ?? 1),
    },
  };
}

const HIGH_RISK_KEYWORDS_RE =
  /typeerror|异常|破坏|不兼容|硬停|不可逆|删除|覆盖|安全|权限|鉴权|breaking|security|critical|panic|drop|overwrite|高风险/i;
const MEDIUM_RISK_KEYWORDS_RE =
  /测试|调用方|签名|状态|行为|边界|校验|并发|同步|scheduler|runtime|api|test/i;
const CRITICAL_PATH_RE =
  /(^|\/)(security|guard|auth|schema|migration|config|runtime|scheduler|main|index)\b|\.(py|ts|tsx|js|jsx|sql)$/i;
const DOC_ONLY_PATH_RE = /\.(md|txt|rst)$/i;

/**
 * 结合风险摘要、目标路径与 Diff 变更规模计算风险等级与影响文件摘要。
 */
export function assessPatchRisk(input: {
  targetPath: string;
  riskSummary: string;
  diff: ParsedUnifiedDiff;
  isReferenceRepo?: boolean;
}): PatchRiskAssessment {
  const { targetPath, riskSummary, diff, isReferenceRepo = false } = input;
  const { stats } = diff;
  const totalChurn = stats.additions + stats.deletions;
  const reasons: string[] = [];

  if (isReferenceRepo) {
    reasons.push("目标属于只读参考仓（REFERENCE_REPO_READONLY）");
  }
  if (stats.isDeleteFile) {
    reasons.push("包含整文件删除操作");
  }
  if (HIGH_RISK_KEYWORDS_RE.test(riskSummary)) {
    reasons.push("风险摘要提示存在行为/异常变更或兼容性影响");
  }
  if (stats.deletions >= 15 || totalChurn >= 40) {
    reasons.push(`变更规模较大（+${stats.additions} / -${stats.deletions} 行）`);
  } else if (stats.deletions > 0 && !DOC_ONLY_PATH_RE.test(targetPath)) {
    reasons.push(`将覆盖或移除 ${stats.deletions} 行既有代码`);
  }
  if (stats.hunkCount >= 2) {
    reasons.push(`跨越 ${stats.hunkCount} 处代码变更块`);
  }
  if (stats.isNewFile) {
    reasons.push("将在工作区新建文件");
  }

  let level: PatchRiskLevel;
  if (
    isReferenceRepo ||
    stats.isDeleteFile ||
    HIGH_RISK_KEYWORDS_RE.test(riskSummary) ||
    stats.deletions >= 15 ||
    totalChurn >= 40
  ) {
    level = "high";
  } else if (
    (!DOC_ONLY_PATH_RE.test(targetPath) &&
      (stats.deletions > 0 || totalChurn >= 5 || stats.hunkCount >= 2)) ||
    MEDIUM_RISK_KEYWORDS_RE.test(riskSummary) ||
    (CRITICAL_PATH_RE.test(targetPath) && totalChurn >= 4)
  ) {
    level = "medium";
  } else {
    level = "low";
  }

  if (reasons.length === 0) {
    reasons.push(
      totalChurn > 0
        ? `小范围增量修改（+${stats.additions} / -${stats.deletions} 行）`
        : "等待完整 Diff 变更摘要"
    );
  }

  const label =
    level === "high" ? "高风险" : level === "medium" ? "中风险" : "低风险";

  const affectedFiles =
    stats.affectedFiles.length > 0
      ? stats.affectedFiles
      : targetPath
        ? [targetPath]
        : [];

  return {
    level,
    label,
    reasons,
    affectedFiles,
    stats,
  };
}

const REFERENCE_REPO_ID_RE = /(^|[_-])ref([_-]|\d|$)|reference/i;

/**
 * 判定补丁提案是否指向只读参考仓。
 * 显式 repoRole 优先；当组件通过 OpenUI 独立渲染未传 repoRole 时，对 repo_ref_* 做防御性拦截。
 */
export function isReferenceRepoProposal(
  repoId: string,
  repoRole?: RepoRole,
  classifiedError?: ClassifiedPatchError | null
): boolean {
  if (classifiedError?.kind === "reference_readonly") return true;
  if (repoRole === "reference") return true;
  if (repoRole === "workspace") return false;
  return Boolean(repoId && REFERENCE_REPO_ID_RE.test(repoId));
}

/**
 * 计算 confirm_token 剩余有效时间与过期状态。
 */
export function computeTokenExpiry(
  expiresAt: string,
  nowMs: number
): TokenExpiryState {
  if (!expiresAt) {
    return {
      valid: false,
      expired: false,
      expiringSoon: false,
      remainingMs: null,
      formatted: "未知",
    };
  }
  const expiresMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresMs)) {
    return {
      valid: false,
      expired: false,
      expiringSoon: false,
      remainingMs: null,
      formatted: expiresAt,
    };
  }

  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) {
    return {
      valid: true,
      expired: true,
      expiringSoon: false,
      remainingMs: 0,
      formatted: "已过期",
    };
  }

  const totalSec = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  const formatted =
    hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;

  return {
    valid: true,
    expired: false,
    expiringSoon: remainingMs <= 120_000,
    remainingMs,
    formatted,
  };
}

/**
 * 将未知错误对象（ErrorEnvelope / ApiClientError / Error）统一为标准 ErrorEnvelope。
 */
export function normalizeErrorInput(err: unknown): ErrorEnvelope | null {
  if (!err) return null;
  if (typeof err === "object") {
    const obj = err as Record<string, unknown>;
    if (obj.envelope && typeof obj.envelope === "object") {
      return normalizeErrorInput(obj.envelope);
    }
    if (obj.error && typeof obj.error === "object") {
      const detail = obj.error as Record<string, unknown>;
      return {
        error: {
          code: asString(detail.code) || "UNKNOWN_ERROR",
          message: asString(detail.message) || "补丁确认请求失败。",
          hint: asString(detail.hint),
          trace_id: asString(detail.trace_id),
          details:
            detail.details && typeof detail.details === "object"
              ? (detail.details as Record<string, unknown>)
              : undefined,
        },
      };
    }
    if (typeof obj.code === "string") {
      return {
        error: {
          code: obj.code,
          message: asString(obj.message) || "补丁确认请求失败。",
          hint: asString(obj.hint),
          trace_id: asString(obj.trace_id),
          details:
            obj.details && typeof obj.details === "object"
              ? (obj.details as Record<string, unknown>)
              : undefined,
        },
      };
    }
  }
  if (err instanceof Error) {
    return {
      error: {
        code: "UNKNOWN_ERROR",
        message: err.message || "补丁确认请求失败。",
        hint: "请检查后端 WriteGuard 服务状态或重新生成 Diff 提案。",
        trace_id: "",
      },
    };
  }
  return {
    error: {
      code: "UNKNOWN_ERROR",
      message: String(err),
      hint: "请重新生成 Diff 提案后再试。",
      trace_id: "",
    },
  };
}

/**
 * 分类补丁确认错误，为 TOKEN_EXPIRED / CONFIRM_TOKEN_INVALID / 409 FILE_CONFLICT / REFERENCE_REPO_READONLY 提供明确恢复指引。
 */
export function classifyPatchError(
  err: unknown,
  fallbackBaseSha = ""
): ClassifiedPatchError | null {
  const envelope = normalizeErrorInput(err);
  if (!envelope) return null;

  const { code, message, hint, trace_id: traceId, details } = envelope.error;
  const normalizedCode = code.trim().toUpperCase();

  if (
    normalizedCode === "TOKEN_EXPIRED" ||
    normalizedCode === "CONFIRM_TOKEN_INVALID"
  ) {
    return {
      kind: "token_expired",
      code: normalizedCode,
      httpStatus: 403,
      title: "确认令牌已过期或失效",
      message:
        message ||
        "单次确认令牌（confirm_token）已过期、已被消费或与提案不匹配，服务端已拒绝本次落盘。",
      hint:
        hint ||
        "单次确认令牌不可重复使用，请点击下方按钮重新生成最新的 Unified Diff 提案后再确认。",
      traceId,
      canRegenerate: true,
      canOpenSource: false,
    };
  }

  if (normalizedCode === "FILE_CONFLICT") {
    const expectedSha =
      (details && typeof details.expected_sha256 === "string"
        ? details.expected_sha256
        : "") || fallbackBaseSha;
    const currentSha =
      details && typeof details.current_sha256 === "string"
        ? details.current_sha256
        : "";
    return {
      kind: "file_conflict",
      code: "FILE_CONFLICT",
      httpStatus: 409,
      title: "文件并发变更冲突（409 SHA-256 不一致）",
      message:
        message ||
        "目标文件自生成 Diff 预览后已被外部修改（当前文件 SHA-256 与基准哈希不一致），WriteGuard 已拒绝静默覆盖。",
      hint:
        hint ||
        "请先重新读取最新文件内容并基于最新版本重新生成 Unified Diff 提案。",
      traceId,
      canRegenerate: true,
      canOpenSource: true,
      expectedSha256: expectedSha || undefined,
      currentSha256: currentSha || undefined,
    };
  }

  if (normalizedCode === "REFERENCE_REPO_READONLY") {
    return {
      kind: "reference_readonly",
      code: "REFERENCE_REPO_READONLY",
      httpStatus: 403,
      title: "参考仓严格只读（禁止写入）",
      message:
        message || "参考仓（role=reference）受只读门禁保护，禁止任何补丁落盘操作。",
      hint:
        hint || "请将目标仓库切换为 role=workspace 的「我的项目」后再生成补丁提案。",
      traceId,
      canRegenerate: false,
      canOpenSource: false,
    };
  }

  return {
    kind: "generic_error",
    code: normalizedCode || "UNKNOWN_ERROR",
    httpStatus: null,
    title: "写入确认未完成",
    message: message || "补丁落盘校验失败。",
    hint: hint || "请核对目标路径与提案内容，必要时重新生成 Diff 提案。",
    traceId,
    canRegenerate: true,
    canOpenSource: false,
  };
}

/**
 * 构造本地倒计时到期时对应的 TOKEN_EXPIRED 错误对象。
 */
export function createLocalExpiredError(expiresAt: string): ClassifiedPatchError {
  return {
    kind: "token_expired",
    code: "TOKEN_EXPIRED",
    httpStatus: 403,
    title: "确认令牌已过期（CONFIRM_TOKEN_INVALID）",
    message: `当前补丁提案的 confirm_token 已于 ${expiresAt || "有效期届满时"} 过期，禁止提交落盘。`,
    hint: "请点击「重新生成 Diff 提案」获取新的 15 分钟单次确认令牌后再审阅确认。",
    traceId: "",
    canRegenerate: true,
    canOpenSource: false,
  };
}

/**
 * 纯函数门禁判定：确保未勾选二次确认、流式未完、参考仓、过期、冲突或重复提交前绝对禁止触发确认。
 */
export function evaluatePatchGate(params: {
  proposal: NormalizedPatchProposal;
  isStreaming: boolean;
  isReferenceRepo: boolean;
  isExpired: boolean;
  acknowledged: boolean;
  status: PatchCardStatus;
  classifiedError: ClassifiedPatchError | null;
}): PatchGateResult {
  const {
    proposal,
    isStreaming,
    isReferenceRepo,
    isExpired,
    acknowledged,
    status,
    classifiedError,
  } = params;

  const hasRequiredFields = Boolean(
    proposal.proposal_id && proposal.confirm_token && proposal.target_path
  );

  if (isStreaming) {
    return {
      canCheckAck: false,
      canConfirm: false,
      canReject: false,
      blockReason: "STREAMING",
    };
  }

  if (isReferenceRepo || classifiedError?.kind === "reference_readonly") {
    return {
      canCheckAck: false,
      canConfirm: false,
      canReject: Boolean(proposal.proposal_id) && status === "pending",
      blockReason: "REFERENCE_REPO_READONLY",
    };
  }

  if (status === "submitting") {
    return {
      canCheckAck: false,
      canConfirm: false,
      canReject: false,
      blockReason: "SUBMITTING",
    };
  }

  if (status === "applied" || status === "submitted" || status === "rejected") {
    return {
      canCheckAck: false,
      canConfirm: false,
      canReject: false,
      blockReason: "TERMINAL_STATE",
    };
  }

  if (isExpired || classifiedError?.kind === "token_expired") {
    return {
      canCheckAck: false,
      canConfirm: false,
      canReject: Boolean(proposal.proposal_id),
      blockReason: "TOKEN_EXPIRED",
    };
  }

  if (classifiedError?.kind === "file_conflict") {
    return {
      canCheckAck: false,
      canConfirm: false,
      canReject: Boolean(proposal.proposal_id),
      blockReason: "FILE_CONFLICT",
    };
  }

  if (!hasRequiredFields) {
    return {
      canCheckAck: false,
      canConfirm: false,
      canReject: Boolean(proposal.proposal_id),
      blockReason: "INCOMPLETE_PROPOSAL",
    };
  }

  if (!acknowledged) {
    return {
      canCheckAck: true,
      canConfirm: false,
      canReject: true,
      blockReason: "CONFIRMATION_REQUIRED",
    };
  }

  return {
    canCheckAck: true,
    canConfirm: true,
    canReject: true,
    blockReason: null,
  };
}
