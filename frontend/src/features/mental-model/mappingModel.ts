import { isMockMode } from "../../api/mode";
import type {
  FileSliceResponse,
  LineMapping,
  MentalModelCardData,
} from "../../contracts/types";
import { MOCK_FILES } from "../../mocks/fixtures";
import { fileCacheKey, workbenchStore } from "../../state/workbenchStore";
import { detectCodeLanguage, type CodeLanguage } from "./syntaxHighlight";

export interface NormalizedSourceRef {
  repoId: string;
  filePath: string;
  startLine: number;
  endLine: number;
  hasValidTarget: boolean;
}

export interface NormalizedLineMapping {
  index: number;
  pseudo_line: number;
  source_line: number;
  note: string;
}

export type PseudoRangeStatus = "in_range" | "short" | "long" | "empty";

export interface NormalizedMentalModel {
  isEmpty: boolean;
  title: string;
  motivation: string;
  sourceRef: NormalizedSourceRef;
  pseudoLines: string[];
  pseudoLineCount: number;
  pseudoRangeStatus: PseudoRangeStatus;
  mappings: NormalizedLineMapping[];
  language: CodeLanguage;
}

export interface MappingIndex {
  byPseudoLine: Map<number, NormalizedLineMapping[]>;
  bySourceLine: Map<number, NormalizedLineMapping[]>;
  findByPseudoLine: (pseudoLine: number) => NormalizedLineMapping | null;
  findBySourceLine: (sourceLine: number) => NormalizedLineMapping | null;
  getAllByPseudoLine: (pseudoLine: number) => NormalizedLineMapping[];
  getAllBySourceLine: (sourceLine: number) => NormalizedLineMapping[];
}

export interface SourceDisplayLine {
  lineNo: number;
  text: string;
  inFocusRange: boolean;
  isPlaceholder: boolean;
}

export interface LineSelectionTarget {
  side: "pseudo" | "source";
  line: number;
}

export interface ActiveMappingState {
  pseudoLine: number;
  sourceLine: number;
  mapping: NormalizedLineMapping;
  isPinned: boolean;
  originSide: "pseudo" | "source";
}

function toPositiveInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const floored = Math.floor(value);
  return floored >= 1 ? floored : null;
}

export function normalizeMentalModelData(
  data?: Partial<MentalModelCardData> | null
): NormalizedMentalModel {
  if (!data || typeof data !== "object") {
    return {
      isEmpty: true,
      title: "极简心智模型",
      motivation: "",
      sourceRef: {
        repoId: "",
        filePath: "",
        startLine: 1,
        endLine: 1,
        hasValidTarget: false,
      },
      pseudoLines: [],
      pseudoLineCount: 0,
      pseudoRangeStatus: "empty",
      mappings: [],
      language: "generic",
    };
  }

  const title =
    typeof data.title === "string" && data.title.trim() ? data.title.trim() : "极简心智模型";
  const motivation =
    typeof data.design_motivation === "string" ? data.design_motivation.trim() : "";

  const rawRef =
    data.source_ref && typeof data.source_ref === "object"
      ? (data.source_ref as unknown as Record<string, unknown>)
      : null;
  const repoId = typeof rawRef?.repo_id === "string" ? rawRef.repo_id.trim() : "";
  const filePath = typeof rawRef?.file_path === "string" ? rawRef.file_path.trim() : "";
  const startLine = toPositiveInt(rawRef?.start_line) ?? 1;
  const parsedEndLine = toPositiveInt(rawRef?.end_line);
  const endLine =
    parsedEndLine !== null && parsedEndLine >= startLine ? parsedEndLine : startLine;

  const pseudocode =
    typeof data.minimal_pseudocode === "string" ? data.minimal_pseudocode : "";
  const normalizedPseudo = pseudocode.replace(/\r?\n$/, "");
  const pseudoLines = normalizedPseudo ? normalizedPseudo.split(/\r?\n/) : [];
  const pseudoLineCount = pseudoLines.length;

  let pseudoRangeStatus: PseudoRangeStatus = "empty";
  if (pseudoLineCount > 0) {
    if (pseudoLineCount < 15) pseudoRangeStatus = "short";
    else if (pseudoLineCount > 50) pseudoRangeStatus = "long";
    else pseudoRangeStatus = "in_range";
  }

  const rawMappings: unknown[] = Array.isArray(data.line_mappings) ? data.line_mappings : [];
  const mappings: NormalizedLineMapping[] = [];
  for (const item of rawMappings) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<LineMapping>;
    const pseudoLine = toPositiveInt(candidate.pseudo_line);
    const sourceLine = toPositiveInt(candidate.source_line);
    if (pseudoLine === null || sourceLine === null) continue;
    const note = typeof candidate.note === "string" ? candidate.note.trim() : "";
    mappings.push({
      index: mappings.length,
      pseudo_line: pseudoLine,
      source_line: sourceLine,
      note,
    });
  }

  const language = detectCodeLanguage(filePath, undefined, pseudocode);

  return {
    isEmpty: false,
    title,
    motivation,
    sourceRef: {
      repoId,
      filePath,
      startLine,
      endLine,
      hasValidTarget: Boolean(repoId && filePath),
    },
    pseudoLines,
    pseudoLineCount,
    pseudoRangeStatus,
    mappings,
    language,
  };
}

export function buildMappingIndex(mappings: NormalizedLineMapping[]): MappingIndex {
  const byPseudoLine = new Map<number, NormalizedLineMapping[]>();
  const bySourceLine = new Map<number, NormalizedLineMapping[]>();

  for (const mapping of mappings) {
    const pList = byPseudoLine.get(mapping.pseudo_line);
    if (pList) pList.push(mapping);
    else byPseudoLine.set(mapping.pseudo_line, [mapping]);

    const sList = bySourceLine.get(mapping.source_line);
    if (sList) sList.push(mapping);
    else bySourceLine.set(mapping.source_line, [mapping]);
  }

  return {
    byPseudoLine,
    bySourceLine,
    findByPseudoLine: (pseudoLine) => byPseudoLine.get(pseudoLine)?.[0] ?? null,
    findBySourceLine: (sourceLine) => bySourceLine.get(sourceLine)?.[0] ?? null,
    getAllByPseudoLine: (pseudoLine) => byPseudoLine.get(pseudoLine) ?? [],
    getAllBySourceLine: (sourceLine) => bySourceLine.get(sourceLine) ?? [],
  };
}

export function resolveSyncSourceSlice(
  repoId: string,
  filePath: string
): FileSliceResponse | null {
  if (!repoId || !filePath) return null;

  const cached = workbenchStore.getState().fileSliceCache[fileCacheKey(repoId, filePath)];
  if (cached && typeof cached.content === "string") {
    return cached;
  }

  if (isMockMode()) {
    const mockFile = MOCK_FILES[repoId]?.[filePath];
    if (mockFile) {
      const lineCount = mockFile.content.split(/\r?\n/).length;
      return {
        ...mockFile,
        start_line: 1,
        end_line: Math.max(1, lineCount),
        truncated: false,
      };
    }
  }

  return null;
}

const MAX_SYNTHETIC_WINDOW = 80;

export function buildSourceDisplayLines(
  sourceRef: NormalizedSourceRef,
  mappings: NormalizedLineMapping[],
  fileSlice?: FileSliceResponse | null
): SourceDisplayLine[] {
  if (fileSlice && typeof fileSlice.content === "string") {
    const rawLines = fileSlice.content.split(/\r?\n/);
    const baseStart = toPositiveInt(fileSlice.start_line) ?? 1;
    return rawLines.map((text, idx) => {
      const lineNo = baseStart + idx;
      return {
        lineNo,
        text,
        inFocusRange: lineNo >= sourceRef.startLine && lineNo <= sourceRef.endLine,
        isPlaceholder: false,
      };
    });
  }

  const index = buildMappingIndex(mappings);
  const mappedLines = mappings.map((m) => m.source_line);
  const minLine = mappedLines.length
    ? Math.min(sourceRef.startLine, ...mappedLines)
    : sourceRef.startLine;
  const maxLine = mappedLines.length
    ? Math.max(sourceRef.endLine, ...mappedLines)
    : sourceRef.endLine;

  const safeStart = Math.max(1, minLine);
  const safeEnd = Math.min(Math.max(safeStart, maxLine), safeStart + MAX_SYNTHETIC_WINDOW - 1);
  const commentPrefix = detectCodeLanguage(sourceRef.filePath) === "typescript" ? "//" : "#";

  const displayLines: SourceDisplayLine[] = [];
  for (let lineNo = safeStart; lineNo <= safeEnd; lineNo += 1) {
    const matched = index.findBySourceLine(lineNo);
    const text = matched
      ? `${commentPrefix} [映射锚点 P${matched.pseudo_line}] ${matched.note || "对应极简心智模型核心步骤"}`
      : "";
    displayLines.push({
      lineNo,
      text,
      inFocusRange: lineNo >= sourceRef.startLine && lineNo <= sourceRef.endLine,
      isPlaceholder: true,
    });
  }
  return displayLines;
}

function lookupTargetMapping(
  index: MappingIndex,
  target: LineSelectionTarget | null
): NormalizedLineMapping | null {
  if (!target) return null;
  return target.side === "pseudo"
    ? index.findByPseudoLine(target.line)
    : index.findBySourceLine(target.line);
}

/**
 * 解析当前生效的双向行映射高亮态：
 * - 悬停某映射行时即时预览双向联动；
 * - 移出悬停后保留已点击固定的映射高亮。
 */
export function resolveActiveMappingState(
  index: MappingIndex,
  pinned: LineSelectionTarget | null,
  hovered: LineSelectionTarget | null
): ActiveMappingState | null {
  const hoveredMapping = lookupTargetMapping(index, hovered);
  if (hovered && hoveredMapping) {
    return {
      pseudoLine: hoveredMapping.pseudo_line,
      sourceLine: hoveredMapping.source_line,
      mapping: hoveredMapping,
      isPinned:
        Boolean(pinned) &&
        lookupTargetMapping(index, pinned)?.pseudo_line === hoveredMapping.pseudo_line &&
        lookupTargetMapping(index, pinned)?.source_line === hoveredMapping.source_line,
      originSide: hovered.side,
    };
  }

  const pinnedMapping = lookupTargetMapping(index, pinned);
  if (pinned && pinnedMapping) {
    return {
      pseudoLine: pinnedMapping.pseudo_line,
      sourceLine: pinnedMapping.source_line,
      mapping: pinnedMapping,
      isPinned: true,
      originSide: pinned.side,
    };
  }

  return null;
}

/**
 * 点击映射行时切换固定状态：若点击的是当前已固定的同一组映射则取消固定，否则固定新映射。
 */
export function togglePinnedSelection(
  currentPinned: LineSelectionTarget | null,
  clicked: LineSelectionTarget,
  index: MappingIndex
): LineSelectionTarget | null {
  const clickedMapping = lookupTargetMapping(index, clicked);
  if (!clickedMapping) return null;

  const currentMapping = lookupTargetMapping(index, currentPinned);
  if (
    currentMapping &&
    currentMapping.pseudo_line === clickedMapping.pseudo_line &&
    currentMapping.source_line === clickedMapping.source_line
  ) {
    return null;
  }

  return clicked;
}
