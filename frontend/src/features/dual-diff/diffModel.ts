import type { DualDiffGap, DualRepoDiffData, GapSeverity } from "../../contracts/types";
import type { OpenUIAction } from "../../openui/actions";

export type SeverityFilter = "all" | GapSeverity;

export interface SourceEvidenceLocation {
  filePath: string;
  line: number;
  rawRef: string;
}

export interface NormalizedDiffGap {
  /** 原始数组下标，保持与 F18 data-testid="diff-propose-patch-${index}" 兼容 */
  index: number;
  id: string;
  title: string;
  severity: GapSeverity;
  ref_evidence: string;
  workspace_status: string;
  suggestion: string;
  refLocation: SourceEvidenceLocation | null;
  workspaceLocation: SourceEvidenceLocation | null;
  canOpenRefSource: boolean;
  canOpenWorkspaceSource: boolean;
  canProposePatch: boolean;
}

export interface SeverityCounts {
  all: number;
  high: number;
  medium: number;
  low: number;
}

export interface NormalizedDualRepoDiff {
  referenceRepoId: string;
  workspaceRepoId: string;
  refPath: string;
  workspacePath: string | null;
  isSameRepoWarning: boolean;
  similarities: string[];
  gaps: NormalizedDiffGap[];
  severityCounts: SeverityCounts;
}

const SEVERITY_RANK: Record<GapSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

function normalizeSeverity(raw: unknown): GapSeverity {
  if (raw === "high" || raw === "medium" || raw === "low") {
    return raw;
  }
  return "medium";
}

export function severityLabel(severity: GapSeverity): string {
  if (severity === "high") return "高危差距";
  if (severity === "medium") return "中度差距";
  return "轻度优化";
}

export function severityShortLabel(severity: GapSeverity): string {
  return severity.toUpperCase();
}

export function severityBadgeClass(severity: GapSeverity): string {
  if (severity === "high") return "wb-badge--danger";
  if (severity === "medium") return "wb-badge--warning";
  return "wb-badge--muted";
}

const FILE_COLON_LINE_RE = /([A-Za-z0-9_./-]+\.[A-Za-z0-9_]+):(\d+)/;
const FILE_L_LINE_RE = /([A-Za-z0-9_./-]+\.[A-Za-z0-9_]+)\s+L(\d+)/;
const FILE_ONLY_RE = /([A-Za-z0-9_./-]+\.[A-Za-z0-9_]+)/;
const STANDALONE_L_LINE_RE = /\bL(\d+)\b/;

/**
 * 从 ref_evidence / workspace_status 文本中解析可点击跳转的源码路径与行号。
 * 支持 `engine/loop.py:23`、`langgraph/pregel/loop.py L15-L19`、纯文件路径与兜底路径。
 */
export function parseEvidenceLocation(
  evidenceText: string,
  fallbackPath?: string | null
): SourceEvidenceLocation | null {
  const text = evidenceText.trim();
  const safeFallback = typeof fallbackPath === "string" && fallbackPath.trim() ? fallbackPath.trim() : null;

  if (text) {
    const colonMatch = FILE_COLON_LINE_RE.exec(text);
    if (colonMatch) {
      const filePath = colonMatch[1];
      const line = Math.max(1, Number.parseInt(colonMatch[2], 10) || 1);
      return { filePath, line, rawRef: `${filePath}:${line}` };
    }

    const lMatch = FILE_L_LINE_RE.exec(text);
    if (lMatch) {
      const filePath = lMatch[1];
      const line = Math.max(1, Number.parseInt(lMatch[2], 10) || 1);
      return { filePath, line, rawRef: `${filePath}:L${line}` };
    }

    const fileOnlyMatch = FILE_ONLY_RE.exec(text);
    if (fileOnlyMatch) {
      const filePath = fileOnlyMatch[1];
      const lineAfter = STANDALONE_L_LINE_RE.exec(text);
      const line = lineAfter ? Math.max(1, Number.parseInt(lineAfter[1], 10) || 1) : 1;
      return {
        filePath,
        line,
        rawRef: lineAfter ? `${filePath}:L${line}` : filePath,
      };
    }

    const standaloneLine = STANDALONE_L_LINE_RE.exec(text);
    if (standaloneLine && safeFallback) {
      const line = Math.max(1, Number.parseInt(standaloneLine[1], 10) || 1);
      return { filePath: safeFallback, line, rawRef: `${safeFallback}:L${line}` };
    }
  }

  if (safeFallback) {
    return { filePath: safeFallback, line: 1, rawRef: safeFallback };
  }

  return null;
}

/**
 * 将可能不完整（流式生成中）的 DualRepoDiffData 规范化为安全、完整的视图模型。
 * 强制约束：参考仓严格只读，补丁提案仅允许在 workspaceRepoId 有效、与参考仓不同且已映射 workspacePath 时启用。
 */
export function normalizeDualRepoDiff(
  data?: Partial<DualRepoDiffData> | null
): NormalizedDualRepoDiff {
  if (!data || typeof data !== "object") {
    return {
      referenceRepoId: "",
      workspaceRepoId: "",
      refPath: "",
      workspacePath: null,
      isSameRepoWarning: false,
      similarities: [],
      gaps: [],
      severityCounts: { all: 0, high: 0, medium: 0, low: 0 },
    };
  }

  const referenceRepoId =
    typeof data.reference_repo_id === "string" ? data.reference_repo_id.trim() : "";
  const workspaceRepoId =
    typeof data.workspace_repo_id === "string" ? data.workspace_repo_id.trim() : "";
  const isSameRepoWarning = Boolean(
    referenceRepoId && workspaceRepoId && referenceRepoId === workspaceRepoId
  );

  const rawPair =
    data.module_pair && typeof data.module_pair === "object" ? data.module_pair : null;
  const refPath = typeof rawPair?.ref_path === "string" ? rawPair.ref_path.trim() : "";
  const workspacePath =
    typeof rawPair?.workspace_path === "string" && rawPair.workspace_path.trim()
      ? rawPair.workspace_path.trim()
      : null;

  const similarities = Array.isArray(data.similarities)
    ? (data.similarities as unknown[])
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim())
    : [];

  const rawGaps = Array.isArray(data.gaps) ? (data.gaps as unknown[]) : [];
  const severityCounts: SeverityCounts = { all: 0, high: 0, medium: 0, low: 0 };
  const gaps: NormalizedDiffGap[] = [];

  for (let rawIdx = 0; rawIdx < rawGaps.length; rawIdx += 1) {
    const rawGap = rawGaps[rawIdx];
    if (!rawGap || typeof rawGap !== "object") continue;

    const partial = rawGap as Partial<DualDiffGap>;
    const gapIndex = gaps.length;
    const title =
      typeof partial.title === "string" && partial.title.trim()
        ? partial.title.trim()
        : `差异 #${gapIndex + 1}`;
    const severity = normalizeSeverity(partial.severity);
    const refEvidence =
      typeof partial.ref_evidence === "string" ? partial.ref_evidence.trim() : "";
    const workspaceStatus =
      typeof partial.workspace_status === "string" ? partial.workspace_status.trim() : "";
    const suggestion = typeof partial.suggestion === "string" ? partial.suggestion.trim() : "";

    const refLocation = parseEvidenceLocation(refEvidence, refPath || null);
    const workspaceLocation = parseEvidenceLocation(workspaceStatus, workspacePath);

    const canOpenRefSource = Boolean(referenceRepoId && refLocation?.filePath);
    const canOpenWorkspaceSource = Boolean(
      workspaceRepoId && !isSameRepoWarning && workspaceLocation?.filePath
    );
    const canProposePatch = Boolean(
      workspaceRepoId && !isSameRepoWarning && workspacePath && suggestion
    );

    severityCounts.all += 1;
    severityCounts[severity] += 1;

    gaps.push({
      index: gapIndex,
      id: `gap-${gapIndex}`,
      title,
      severity,
      ref_evidence: refEvidence,
      workspace_status: workspaceStatus,
      suggestion,
      refLocation,
      workspaceLocation,
      canOpenRefSource,
      canOpenWorkspaceSource,
      canProposePatch,
    });
  }

  return {
    referenceRepoId,
    workspaceRepoId,
    refPath,
    workspacePath,
    isSameRepoWarning,
    similarities,
    gaps,
    severityCounts,
  };
}

export function filterGapsBySeverity(
  gaps: NormalizedDiffGap[],
  filter: SeverityFilter
): NormalizedDiffGap[] {
  if (filter === "all") return gaps;
  return gaps.filter((gap) => gap.severity === filter);
}

export function sortGapsBySeverity(gaps: NormalizedDiffGap[]): NormalizedDiffGap[] {
  return [...gaps].sort((a, b) => {
    const diff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    return diff !== 0 ? diff : a.index - b.index;
  });
}

/* ---------- OpenUI 白名单动作构造器 ---------- */

export function buildOpenDiffPairAction(
  refPath: string,
  workspacePath: string | null
): OpenUIAction {
  return {
    type: "open_diff_pair",
    params: {
      ref_path: refPath,
      workspace_path: workspacePath,
    },
    humanFriendlyMessage: `并排打开对比 ${refPath} ⇄ ${workspacePath ?? "未映射模块"}`,
    timestamp: new Date().toISOString(),
  };
}

export function buildRequestPatchProposalAction(
  workspaceRepoId: string,
  targetPath: string,
  suggestion: string,
  gapTitle?: string
): OpenUIAction {
  return {
    type: "request_patch_proposal",
    params: {
      workspace_repo_id: workspaceRepoId,
      target_path: targetPath,
      suggestion,
    },
    humanFriendlyMessage: gapTitle
      ? `为我的项目 ${targetPath} 生成改进补丁提案：${gapTitle}`
      : `为我的项目 ${targetPath} 生成改进补丁提案`,
    timestamp: new Date().toISOString(),
  };
}

export function buildOpenSourceAction(
  repoId: string,
  filePath: string,
  startLine: number,
  role: "reference" | "workspace"
): OpenUIAction {
  const safeLine = Math.max(1, Math.floor(startLine || 1));
  const rolePrefix = role === "reference" ? "参考仓(只读)" : "我的项目";
  return {
    type: "open_source",
    params: {
      repo_id: repoId,
      file_path: filePath,
      start_line: safeLine,
    },
    humanFriendlyMessage: `查看${rolePrefix}源码 ${filePath}:L${safeLine}`,
    timestamp: new Date().toISOString(),
  };
}

export function buildJumpIdeAction(
  repoId: string,
  filePath: string,
  line: number
): OpenUIAction {
  const safeLine = Math.max(1, Math.floor(line || 1));
  return {
    type: "jump_ide",
    params: {
      repo_id: repoId,
      file_path: filePath,
      line: safeLine,
    },
    humanFriendlyMessage: `在 IDE 中打开 ${filePath}:L${safeLine}`,
    timestamp: new Date().toISOString(),
  };
}
