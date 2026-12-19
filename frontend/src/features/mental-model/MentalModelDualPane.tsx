import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns2,
  ExternalLink,
  Lightbulb,
  Lock,
  PencilLine,
  Pin,
  PinOff,
  Play,
  Rows2,
  Sparkles,
} from "lucide-react";
import { apiClient } from "../../api";
import type { FileSliceResponse, MentalModelCardData } from "../../contracts/types";
import type { OpenUIAction } from "../../openui/actions";
import { workbenchStore } from "../../state/workbenchStore";
import {
  buildMappingIndex,
  buildSourceDisplayLines,
  normalizeMentalModelData,
  resolveActiveMappingState,
  resolveSyncSourceSlice,
  togglePinnedSelection,
  type LineSelectionTarget,
} from "./mappingModel";
import {
  detectCodeLanguage,
  formatLanguageLabel,
  tokenizeCodeLine,
  type CodeLanguage,
} from "./syntaxHighlight";

export interface MentalModelDualPaneProps {
  data?: Partial<MentalModelCardData> | null;
  sourceSlice?: FileSliceResponse | null;
  isStreaming?: boolean;
  onAction?: (action: OpenUIAction) => void;
  /** 可选：初始固定高亮映射（便于测试与外部指定默认聚焦行） */
  initialPinnedMapping?: LineSelectionTarget | null;
  /** 可选：初始布局模式，默认双栏对照 */
  defaultLayout?: "dual" | "stacked";
}

function renderSyntaxTokens(line: string, language: CodeLanguage) {
  if (!line) {
    return " ";
  }
  const tokens = tokenizeCodeLine(line, language);
  return tokens.map((tok, idx) => (
    <span key={idx} className={`mm-tok--${tok.kind}`}>
      {tok.text}
    </span>
  ));
}

function inferRepoRole(repoId: string): "reference" | "workspace" | null {
  if (!repoId) return null;
  const matched = workbenchStore
    .getState()
    .repos.find((repo) => repo.repo_id === repoId);
  if (matched) return matched.role;
  if (repoId.includes("_ws_") || repoId.startsWith("ws")) return "workspace";
  if (repoId.includes("_ref_") || repoId.startsWith("ref")) return "reference";
  return null;
}

export function MentalModelDualPane({
  data,
  sourceSlice: externalSourceSlice,
  isStreaming = false,
  onAction,
  initialPinnedMapping = null,
  defaultLayout = "dual",
}: MentalModelDualPaneProps) {
  const model = useMemo(() => normalizeMentalModelData(data), [data]);
  const mappingIndex = useMemo(
    () => buildMappingIndex(model.mappings),
    [model.mappings]
  );

  const [layout, setLayout] = useState<"dual" | "stacked">(defaultLayout);
  const [motivationExpanded, setMotivationExpanded] = useState(true);
  const [focusOnly, setFocusOnly] = useState(false);
  const [hoveredTarget, setHoveredTarget] = useState<LineSelectionTarget | null>(null);
  const [pinnedTarget, setPinnedTarget] = useState<LineSelectionTarget | null>(
    initialPinnedMapping
  );
  const [selectedSourceLine, setSelectedSourceLine] = useState<number | null>(null);

  const [fetchedSlice, setFetchedSlice] = useState<FileSliceResponse | null>(() => {
    if (externalSourceSlice) return externalSourceSlice;
    if (!model.sourceRef.hasValidTarget) return null;
    return resolveSyncSourceSlice(model.sourceRef.repoId, model.sourceRef.filePath);
  });
  const [loadingSlice, setLoadingSlice] = useState(false);

  const sourceRowRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pseudoRowRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  // 当 source_ref 变化时同步优先查缓存/Mock，必要时异步拉取真实源码切片
  useEffect(() => {
    if (externalSourceSlice) {
      setFetchedSlice(externalSourceSlice);
      setLoadingSlice(false);
      return;
    }

    if (!model.sourceRef.hasValidTarget) {
      setFetchedSlice(null);
      setLoadingSlice(false);
      return;
    }

    const syncSlice = resolveSyncSourceSlice(
      model.sourceRef.repoId,
      model.sourceRef.filePath
    );
    if (syncSlice) {
      setFetchedSlice(syncSlice);
      setLoadingSlice(false);
      return;
    }

    let cancelled = false;
    setLoadingSlice(true);

    const requestStart = Math.max(1, model.sourceRef.startLine - 6);
    const requestEnd = Math.min(requestStart + 199, Math.max(model.sourceRef.endLine + 12, requestStart + 59));

    void apiClient
      .readFileSlice(
        model.sourceRef.repoId,
        model.sourceRef.filePath,
        requestStart,
        requestEnd
      )
      .then((slice) => {
        if (!cancelled) {
          setFetchedSlice(slice);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFetchedSlice(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingSlice(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    externalSourceSlice,
    model.sourceRef.endLine,
    model.sourceRef.filePath,
    model.sourceRef.hasValidTarget,
    model.sourceRef.repoId,
    model.sourceRef.startLine,
  ]);

  const effectiveSlice = externalSourceSlice ?? fetchedSlice;

  const sourceLanguage = useMemo(
    () =>
      detectCodeLanguage(
        effectiveSlice?.path ?? model.sourceRef.filePath,
        effectiveSlice?.language,
        effectiveSlice?.content
      ),
    [effectiveSlice?.content, effectiveSlice?.language, effectiveSlice?.path, model.sourceRef.filePath]
  );

  const pseudoLanguage = useMemo(
    () =>
      detectCodeLanguage(
        model.sourceRef.filePath,
        effectiveSlice?.language,
        model.pseudoLines.join("\n")
      ),
    [effectiveSlice?.language, model.pseudoLines, model.sourceRef.filePath]
  );

  const allSourceLines = useMemo(
    () => buildSourceDisplayLines(model.sourceRef, model.mappings, effectiveSlice),
    [effectiveSlice, model.mappings, model.sourceRef]
  );

  const hasOutOfRangeLines = useMemo(
    () => allSourceLines.some((line) => !line.inFocusRange),
    [allSourceLines]
  );

  const visibleSourceLines = useMemo(() => {
    if (!focusOnly) return allSourceLines;
    const filtered = allSourceLines.filter(
      (line) =>
        line.inFocusRange || mappingIndex.bySourceLine.has(line.lineNo)
    );
    return filtered.length > 0 ? filtered : allSourceLines;
  }, [allSourceLines, focusOnly, mappingIndex.bySourceLine]);

  const activeMapping = useMemo(
    () => resolveActiveMappingState(mappingIndex, pinnedTarget, hoveredTarget),
    [hoveredTarget, mappingIndex, pinnedTarget]
  );

  const scrollLineIntoView = useCallback(
    (side: "source" | "pseudo", lineNo: number) => {
      const map = side === "source" ? sourceRowRefs.current : pseudoRowRefs.current;
      const el = map.get(lineNo);
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    },
    []
  );

  const handleClickPseudoLine = useCallback(
    (pseudoLine: number) => {
      const matched = mappingIndex.findByPseudoLine(pseudoLine);
      if (!matched) return;
      const next = togglePinnedSelection(
        pinnedTarget,
        { side: "pseudo", line: pseudoLine },
        mappingIndex
      );
      setPinnedTarget(next);
      setSelectedSourceLine(next ? matched.source_line : null);
      if (next) {
        scrollLineIntoView("source", matched.source_line);
      }
    },
    [mappingIndex, pinnedTarget, scrollLineIntoView]
  );

  const handleClickSourceLine = useCallback(
    (sourceLine: number) => {
      setSelectedSourceLine(sourceLine);
      const matched = mappingIndex.findBySourceLine(sourceLine);
      if (!matched) return;
      const next = togglePinnedSelection(
        pinnedTarget,
        { side: "source", line: sourceLine },
        mappingIndex
      );
      setPinnedTarget(next);
      if (next) {
        scrollLineIntoView("pseudo", matched.pseudo_line);
      }
    },
    [mappingIndex, pinnedTarget, scrollLineIntoView]
  );

  const handleClickMappingItem = useCallback(
    (pseudoLine: number, sourceLine: number) => {
      const next = togglePinnedSelection(
        pinnedTarget,
        { side: "pseudo", line: pseudoLine },
        mappingIndex
      );
      setPinnedTarget(next);
      setSelectedSourceLine(next ? sourceLine : null);
      if (next) {
        scrollLineIntoView("source", sourceLine);
        scrollLineIntoView("pseudo", pseudoLine);
      }
    },
    [mappingIndex, pinnedTarget, scrollLineIntoView]
  );

  // 流式初始空态防护（F18 必测项）
  if (model.isEmpty) {
    return (
      <section
        data-openui-component="MentalModelCard"
        data-testid="mental-streaming-skeleton"
        className="mm-card mm-card--streaming"
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--text-muted)", fontSize: 12 }}>
          <Sparkles size={14} color="var(--accent-primary)" />
          <span>正在流式生成源码 + 极简心智模型双栏对照视图...</span>
        </div>
      </section>
    );
  }

  const { repoId, filePath, startLine, endLine, hasValidTarget } = model.sourceRef;
  const repoRole = inferRepoRole(repoId);
  const focusedLine = activeMapping?.sourceLine ?? selectedSourceLine ?? startLine;

  const triggerOpenSource = (line = focusedLine) => {
    if (!hasValidTarget) return;
    onAction?.({
      type: "open_source",
      params: {
        repo_id: repoId,
        file_path: filePath,
        start_line: line,
        end_line: Math.max(line, endLine),
      },
      humanFriendlyMessage: `打开源码 ${filePath} L${line}`,
      timestamp: new Date().toISOString(),
    });
  };

  const triggerRunStepTrace = (line = focusedLine) => {
    if (!hasValidTarget) return;
    onAction?.({
      type: "run_step_trace",
      params: {
        repo_id: repoId,
        file_path: filePath,
        start_line: line,
      },
      humanFriendlyMessage: `步进运行 ${filePath} L${line}`,
      timestamp: new Date().toISOString(),
    });
  };

  const triggerJumpIde = (line = focusedLine) => {
    if (!hasValidTarget) return;
    onAction?.({
      type: "jump_ide",
      params: {
        repo_id: repoId,
        file_path: filePath,
        line,
      },
      humanFriendlyMessage: `在 IDE 中定位 ${filePath}:${line}`,
      timestamp: new Date().toISOString(),
    });
  };

  return (
    <section
      data-openui-component="MentalModelCard"
      data-testid="mental-model-card"
      className={`mm-card${isStreaming ? " mm-card--streaming" : ""}`}
    >
      {/* 顶部标题、元信息徽标与核心动作 */}
      <header className="mm-header">
        <div className="mm-header__title-group">
          <div className="mm-header__title">
            <BookOpen size={15} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
            <span>{model.title}</span>
          </div>

          <div className="mm-header__meta">
            {repoRole && (
              <span
                className={`wb-badge ${
                  repoRole === "workspace" ? "wb-badge--workspace" : "wb-badge--reference"
                }`}
              >
                {repoRole === "workspace" ? <PencilLine size={10} /> : <Lock size={10} />}
                {repoRole === "workspace" ? "我的项目" : "参考仓 · 只读"}
              </span>
            )}
            {filePath && (
              <span className="wb-badge wb-badge--reference mono" data-testid="mental-source-ref-badge">
                {filePath} L{startLine}-L{endLine}
              </span>
            )}
            <span
              className={`wb-badge mono ${
                model.pseudoRangeStatus === "in_range"
                  ? "wb-badge--success"
                  : "wb-badge--warning"
              }`}
              data-testid="mental-line-count-badge"
            >
              {model.pseudoLineCount} 行极简模型
            </span>
            <span className="wb-badge wb-badge--muted mono" data-testid="mental-language-badge">
              {formatLanguageLabel(sourceLanguage)}
            </span>
            {isStreaming && (
              <span className="wb-badge wb-badge--warning mono" data-testid="mental-streaming-badge">
                流式接收中...
              </span>
            )}
          </div>
        </div>

        <div className="mm-header__actions">
          <button
            type="button"
            data-testid="mental-layout-toggle"
            className="wb-btn mm-action-btn"
            title={layout === "dual" ? "切换为上下堆叠布局" : "切换为左右双栏对照"}
            onClick={() => setLayout((prev) => (prev === "dual" ? "stacked" : "dual"))}
          >
            {layout === "dual" ? <Rows2 size={12} /> : <Columns2 size={12} />}
            {layout === "dual" ? "上下" : "双栏"}
          </button>

          <button
            type="button"
            data-testid="mental-open-source-btn"
            className="wb-btn mm-action-btn"
            disabled={isStreaming || !hasValidTarget}
            onClick={() => triggerOpenSource(startLine)}
          >
            <Code2 size={12} />
            查看源码
          </button>

          <button
            type="button"
            data-testid="mental-jump-ide-btn"
            className="wb-btn mm-action-btn"
            disabled={isStreaming || !hasValidTarget}
            onClick={() => triggerJumpIde(focusedLine)}
          >
            <ExternalLink size={12} />
            IDE
          </button>

          <button
            type="button"
            data-testid="mental-run-trace-btn"
            className="wb-btn wb-btn--primary mm-action-btn"
            disabled={isStreaming || !hasValidTarget}
            onClick={() => triggerRunStepTrace(focusedLine)}
          >
            <Play size={12} />
            步进运行
          </button>
        </div>
      </header>

      {/* 设计动机注解卡片（默认展开，可折叠） */}
      {model.motivation && (
        <div
          data-testid="mental-motivation-card"
          data-expanded={motivationExpanded ? "true" : "false"}
          className="mm-motivation"
        >
          <button
            type="button"
            data-testid="mental-motivation-toggle"
            aria-expanded={motivationExpanded}
            className="mm-motivation__toggle"
            onClick={() => setMotivationExpanded((prev) => !prev)}
          >
            <span className="mm-motivation__toggle-left">
              <Lightbulb size={13} color="var(--status-warning)" />
              <span>设计动机注解</span>
              <span className="mm-motivation__subtitle">Why this abstraction exists</span>
            </span>
            {motivationExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>

          {motivationExpanded ? (
            <div data-testid="mental-motivation-body" className="mm-motivation__body">
              {model.motivation}
            </div>
          ) : (
            <div data-testid="mental-motivation-preview" className="mm-motivation__preview">
              {model.motivation}
            </div>
          )}
        </div>
      )}

      {/* 固定占位的映射联动状态条（避免悬停时双栏上下跳动） */}
      <div className="mm-spotlight-slot">
        {activeMapping ? (
          <div
            data-testid="mental-active-mapping-banner"
            data-pinned={activeMapping.isPinned ? "true" : "false"}
            className="mm-spotlight"
          >
            <div className="mm-spotlight__info">
              <span className="wb-badge wb-badge--reference mono">
                <ArrowLeftRight size={10} />
                P{activeMapping.pseudoLine} ⇄ L{activeMapping.sourceLine}
              </span>
              <span className="mm-spotlight__note" title={activeMapping.mapping.note}>
                {activeMapping.mapping.note || "已双向高亮对应源码与极简伪代码行"}
              </span>
            </div>
            <div className="mm-spotlight__controls">
              {hasValidTarget && (
                <button
                  type="button"
                  data-testid="mental-spotlight-jump-btn"
                  className="wb-btn mm-action-btn"
                  disabled={isStreaming}
                  onClick={() => triggerOpenSource(activeMapping.sourceLine)}
                >
                  定位 L{activeMapping.sourceLine}
                </button>
              )}
              {pinnedTarget && (
                <button
                  type="button"
                  data-testid="mental-clear-pin-btn"
                  className="wb-btn mm-action-btn"
                  onClick={() => {
                    setPinnedTarget(null);
                    setHoveredTarget(null);
                  }}
                >
                  <PinOff size={11} />
                  取消固定
                </button>
              )}
            </div>
          </div>
        ) : (
          <div data-testid="mental-spotlight-idle" className="mm-spotlight mm-spotlight--idle">
            <span className="mm-spotlight__info">
              <ArrowLeftRight size={11} color="var(--text-muted)" />
              <span>悬停或点击任意带蓝点的映射行，双向高亮对应源码与极简伪代码</span>
            </span>
          </div>
        )}
      </div>

      {/* 核心双栏对照区：左真实源码阅读器 | 右 15-50 行极简心智模型 */}
      <div
        data-testid="mental-dual-pane"
        data-layout={layout}
        className={`mm-dual-grid mm-dual-grid--${layout}`}
      >
        {/* 左栏：真实源码阅读器 */}
        <div data-testid="mental-source-pane" className="mm-pane mm-pane--source">
          <div className="mm-pane__header">
            <span className="mm-pane__title mono" title={filePath || "真实源码"}>
              <Code2 size={12} color="var(--role-reference)" style={{ flexShrink: 0 }} />
              <span>真实源码 · {filePath || "等待文件路径"}</span>
            </span>
            <span className="mm-pane__sub mono">
              <span>L{focusedLine}</span>
              {hasOutOfRangeLines && (
                <button
                  type="button"
                  data-testid="mental-source-focus-toggle"
                  className="mm-pane__filter-btn"
                  onClick={() => setFocusOnly((prev) => !prev)}
                >
                  {focusOnly ? "显示全文" : `仅看 L${startLine}-${endLine}`}
                </button>
              )}
            </span>
          </div>

          <div
            data-testid="mental-source-code"
            className="mm-code-viewport"
            role="region"
            aria-label="真实源码阅读器"
          >
            {visibleSourceLines.length === 0 ? (
              <div style={{ padding: "8px 12px", color: "var(--text-muted)", fontSize: 11.5 }}>
                {loadingSlice ? "正在读取源码切片..." : "暂无可展示的源码行。"}
              </div>
            ) : (
              visibleSourceLines.map((row) => {
                const mapped = mappingIndex.findBySourceLine(row.lineNo);
                const isHighlighted = activeMapping?.sourceLine === row.lineNo;
                const isPinned = isHighlighted && Boolean(activeMapping?.isPinned);
                const isSelected = selectedSourceLine === row.lineNo;

                const rowClass = [
                  "mm-code-row",
                  row.inFocusRange ? "mm-code-row--in-range" : "",
                  mapped ? "mm-code-row--mapped" : "",
                  isSelected ? "mm-code-row--selected" : "",
                  isHighlighted ? "mm-code-row--highlighted" : "",
                  isPinned ? "mm-code-row--pinned" : "",
                  row.isPlaceholder ? "mm-code-row--placeholder" : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <div
                    key={row.lineNo}
                    ref={(el) => {
                      if (el) sourceRowRefs.current.set(row.lineNo, el);
                      else sourceRowRefs.current.delete(row.lineNo);
                    }}
                    data-testid={`source-line-${row.lineNo}`}
                    data-source-line={row.lineNo}
                    data-in-range={row.inFocusRange ? "true" : "false"}
                    data-mapped={mapped ? "true" : "false"}
                    data-highlighted={isHighlighted ? "true" : "false"}
                    data-pinned={isPinned ? "true" : "false"}
                    className={rowClass}
                    role={mapped ? "button" : undefined}
                    tabIndex={mapped ? 0 : undefined}
                    title={
                      mapped
                        ? `映射自伪代码第 ${mapped.pseudo_line} 行：${mapped.note}`
                        : `源码第 ${row.lineNo} 行`
                    }
                    onMouseEnter={() => {
                      if (mapped) {
                        setHoveredTarget({ side: "source", line: row.lineNo });
                      }
                    }}
                    onMouseLeave={() => {
                      if (mapped) {
                        setHoveredTarget((curr) =>
                          curr?.side === "source" && curr.line === row.lineNo ? null : curr
                        );
                      }
                    }}
                    onClick={() => handleClickSourceLine(row.lineNo)}
                    onKeyDown={(e) => {
                      if (mapped && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        handleClickSourceLine(row.lineNo);
                      }
                    }}
                  >
                    <span className="mm-gutter">
                      {mapped && <span className="mm-map-dot" aria-hidden="true" />}
                      <span>{row.lineNo}</span>
                    </span>
                    <span className="mm-code-text">
                      {renderSyntaxTokens(row.text, sourceLanguage)}
                    </span>
                    {mapped && (
                      <span className="mm-link-pill mono">← P{mapped.pseudo_line}</span>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="mm-pane__footer-hint mono">
            <span>
              {effectiveSlice
                ? `真实切片 L${effectiveSlice.start_line}-L${effectiveSlice.end_line}`
                : loadingSlice
                  ? "正在加载真实源码..."
                  : `锚点窗口 L${startLine}-L${endLine}`}
            </span>
            <span>点击带蓝点行可反向联动伪代码</span>
          </div>
        </div>

        {/* 右栏：15-50 行极简心智模型伪代码 */}
        <div data-testid="mental-pseudo-pane" className="mm-pane mm-pane--pseudo">
          <div className="mm-pane__header">
            <span className="mm-pane__title">
              <BookOpen size={12} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
              <span>极简心智模型（去抽象伪代码）</span>
            </span>
            <span className="mm-pane__sub mono">
              <span>{model.pseudoLineCount} lines</span>
              <span>·</span>
              <span>{model.mappings.length} 映射</span>
            </span>
          </div>

          <div
            data-testid="mental-pseudo-code"
            className="mm-code-viewport"
            role="region"
            aria-label="极简心智模型伪代码"
          >
            {model.pseudoLines.length === 0 ? (
              <div style={{ padding: "8px 12px", color: "var(--text-muted)", fontSize: 11.5 }}>
                {isStreaming ? "正在流式生成极简伪代码..." : "暂无极简伪代码内容。"}
              </div>
            ) : (
              model.pseudoLines.map((lineText, idx) => {
                const pseudoLine = idx + 1;
                const mapped = mappingIndex.findByPseudoLine(pseudoLine);
                const isHighlighted = activeMapping?.pseudoLine === pseudoLine;
                const isPinned = isHighlighted && Boolean(activeMapping?.isPinned);

                const rowClass = [
                  "mm-code-row",
                  mapped ? "mm-code-row--mapped" : "",
                  isHighlighted ? "mm-code-row--highlighted" : "",
                  isPinned ? "mm-code-row--pinned" : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <div
                    key={pseudoLine}
                    ref={(el) => {
                      if (el) pseudoRowRefs.current.set(pseudoLine, el);
                      else pseudoRowRefs.current.delete(pseudoLine);
                    }}
                    data-testid={`pseudo-line-${pseudoLine}`}
                    data-pseudo-line={pseudoLine}
                    data-mapped={mapped ? "true" : "false"}
                    data-highlighted={isHighlighted ? "true" : "false"}
                    data-pinned={isPinned ? "true" : "false"}
                    className={rowClass}
                    role={mapped ? "button" : undefined}
                    tabIndex={mapped ? 0 : undefined}
                    title={
                      mapped
                        ? `对应源码 L${mapped.source_line}：${mapped.note}`
                        : `伪代码第 ${pseudoLine} 行`
                    }
                    onMouseEnter={() => {
                      if (mapped) {
                        setHoveredTarget({ side: "pseudo", line: pseudoLine });
                      }
                    }}
                    onMouseLeave={() => {
                      if (mapped) {
                        setHoveredTarget((curr) =>
                          curr?.side === "pseudo" && curr.line === pseudoLine ? null : curr
                        );
                      }
                    }}
                    onClick={() => handleClickPseudoLine(pseudoLine)}
                    onKeyDown={(e) => {
                      if (mapped && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        handleClickPseudoLine(pseudoLine);
                      }
                    }}
                  >
                    <span className="mm-gutter">
                      {mapped && <span className="mm-map-dot" aria-hidden="true" />}
                      <span>P{pseudoLine}</span>
                    </span>
                    <span className="mm-code-text">
                      {renderSyntaxTokens(lineText, pseudoLanguage)}
                    </span>
                    {mapped && (
                      <span className="mm-link-pill mono">→ L{mapped.source_line}</span>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="mm-pane__footer-hint mono">
            <span>目标 15–50 行去抽象核心逻辑</span>
            <span>悬停预览 · 点击固定双向高亮</span>
          </div>
        </div>
      </div>

      {/* 行映射交互注解清单 */}
      {model.mappings.length > 0 && (
        <div data-testid="mental-mapping-list" className="mm-mappings">
          <div className="mm-mappings__header">
            <span>关键行映射注解（悬停预览，点击固定并滚动定位）</span>
            <span className="mono">{model.mappings.length} 项</span>
          </div>
          <div className="mm-mappings__list">
            {model.mappings.map((mapping, idx) => {
              const isActive =
                activeMapping?.pseudoLine === mapping.pseudo_line &&
                activeMapping?.sourceLine === mapping.source_line;
              const isPinned = isActive && Boolean(activeMapping?.isPinned);

              const itemClass = [
                "mm-mapping-item",
                isActive ? "mm-mapping-item--active" : "",
                isPinned ? "mm-mapping-item--pinned" : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <button
                  key={`${mapping.pseudo_line}-${mapping.source_line}-${idx}`}
                  type="button"
                  data-testid={`mental-mapping-item-${idx}`}
                  data-pseudo-line={mapping.pseudo_line}
                  data-source-line={mapping.source_line}
                  data-active={isActive ? "true" : "false"}
                  data-pinned={isPinned ? "true" : "false"}
                  className={itemClass}
                  onMouseEnter={() =>
                    setHoveredTarget({ side: "pseudo", line: mapping.pseudo_line })
                  }
                  onMouseLeave={() =>
                    setHoveredTarget((curr) =>
                      curr?.side === "pseudo" && curr.line === mapping.pseudo_line ? null : curr
                    )
                  }
                  onClick={() =>
                    handleClickMappingItem(mapping.pseudo_line, mapping.source_line)
                  }
                >
                  <span className="wb-badge wb-badge--reference mono" style={{ flexShrink: 0 }}>
                    {isPinned && <Pin size={9} />}
                    P{mapping.pseudo_line} → L{mapping.source_line}
                  </span>
                  <span className="mm-mapping-item__note">
                    {mapping.note || "点击联动高亮源码与极简伪代码"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
