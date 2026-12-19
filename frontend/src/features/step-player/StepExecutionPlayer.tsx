import { useEffect, useMemo, useReducer, useState, type KeyboardEvent } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Cpu,
  ExternalLink,
  GitCommitHorizontal,
  Layers,
  ListTree,
  MessageSquare,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Terminal,
  Variable,
} from "lucide-react";
import type { StepTrace } from "../../contracts/types";
import type { OpenUIAction } from "../../openui/actions";
import { JsonSnapshotTree } from "./JsonSnapshotTree";
import {
  clampStepIndex,
  collectStdoutHistory,
  collectStructureTimeline,
  computeVariableDiffRows,
  createInitialPlayerState,
  extractQueueSnapshots,
  formatValuePreview,
  getMockedCallKindLabel,
  normalizeStepTrace,
  reconstructCallStack,
  SPEED_OPTIONS,
  speedToIntervalMs,
  stepPlayerReducer,
  tokenizeCodeLine,
  type StepPlayerAction,
  type StepPlayerState,
  type VariableDiffKind,
} from "./stepTraceUtils";

export interface StepExecutionPlayerProps {
  data?: Partial<StepTrace> | null;
  isStreaming?: boolean;
  onAction?: (action: OpenUIAction) => void;
  /** 可选初始步骤下标（用于测试与深链定位） */
  initialStepIndex?: number;
}

function diffTagLabel(kind: VariableDiffKind): string {
  switch (kind) {
    case "added":
      return "新增";
    case "changed":
      return "变更";
    case "removed":
      return "移除";
    case "unchanged":
      return "未变";
  }
}

export function StepExecutionPlayer({
  data,
  isStreaming = false,
  onAction,
  initialStepIndex = 0,
}: StepExecutionPlayerProps) {
  const trace = useMemo(() => normalizeStepTrace(data), [data]);
  const totalSteps = trace?.steps.length ?? 0;

  const [playerState, dispatch] = useReducer(
    (state: StepPlayerState, action: StepPlayerAction) =>
      stepPlayerReducer(state, action, totalSteps),
    initialStepIndex,
    createInitialPlayerState
  );

  const [showUnchangedVars, setShowUnchangedVars] = useState(true);
  const [compareSnapshots, setCompareSnapshots] = useState(false);

  // 切换不同 trace 时重置播放指针与播放态
  const traceId = trace?.trace_id ?? "";
  useEffect(() => {
    if (initialStepIndex > 0) {
      dispatch({ type: "jump", index: initialStepIndex });
    } else {
      dispatch({ type: "reset" });
    }
  }, [traceId, initialStepIndex]);

  // 自动播放定时器
  useEffect(() => {
    if (!playerState.isPlaying || totalSteps <= 1) return;
    const intervalMs = speedToIntervalMs(playerState.speed);
    const timer = window.setInterval(() => {
      dispatch({ type: "tick" });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [playerState.isPlaying, playerState.speed, totalSteps]);

  const steps = trace?.steps ?? [];
  const mockedCalls = trace?.mocked_calls ?? [];
  const entrySymbol = trace?.entry_symbol ?? "execution";
  const boundedIdx = clampStepIndex(playerState.stepIndex, totalSteps);
  const activeStep = steps[boundedIdx];
  const prevStep = boundedIdx > 0 ? steps[boundedIdx - 1] : undefined;
  const activeLine = activeStep?.line ?? trace?.code_lines[0]?.line ?? 1;
  const activeStepNumber = activeStep?.index ?? boundedIdx;
  const isSimulated = trace?.mode === "simulated";
  const isExceptionStep = activeStep?.event === "exception";

  // 衍生状态：已执行行集合、变量 Diff、调用栈、数据结构时间线、队列可视化、Mock 映射、stdout
  const visitedLines = useMemo(() => {
    const set = new Set<number>();
    for (let i = 0; i < boundedIdx && i < steps.length; i++) {
      set.add(steps[i].line);
    }
    return set;
  }, [steps, boundedIdx]);

  const mockedByStepIndex = useMemo(() => {
    const map = new Map<number, typeof mockedCalls>();
    for (const mc of mockedCalls) {
      const list = map.get(mc.step_index) ?? [];
      list.push(mc);
      map.set(mc.step_index, list);
    }
    return map;
  }, [mockedCalls]);

  const mockedLines = useMemo(() => {
    const map = new Map<number, string>();
    for (const mc of mockedCalls) {
      const stepForMock =
        steps.find((s) => s.index === mc.step_index) ?? steps[mc.step_index];
      if (stepForMock) {
        map.set(stepForMock.line, mc.target);
      }
    }
    return map;
  }, [mockedCalls, steps]);

  const diffRows = useMemo(
    () => computeVariableDiffRows(steps, boundedIdx),
    [steps, boundedIdx]
  );

  const diffKindByName = useMemo(
    () => new Map(diffRows.map((row) => [row.name, row.kind])),
    [diffRows]
  );

  const diffCounts = useMemo(() => {
    let added = 0;
    let changed = 0;
    let removed = 0;
    let unchanged = 0;
    for (const r of diffRows) {
      if (r.kind === "added") added++;
      else if (r.kind === "changed") changed++;
      else if (r.kind === "removed") removed++;
      else unchanged++;
    }
    return { added, changed, removed, unchanged };
  }, [diffRows]);

  const visibleDiffRows = useMemo(
    () =>
      showUnchangedVars ? diffRows : diffRows.filter((row) => row.kind !== "unchanged"),
    [diffRows, showUnchangedVars]
  );

  const callStack = useMemo(
    () => reconstructCallStack(steps, boundedIdx, entrySymbol),
    [steps, boundedIdx, entrySymbol]
  );

  const structureTimeline = useMemo(
    () => collectStructureTimeline(steps, boundedIdx),
    [steps, boundedIdx]
  );

  const queueSnapshots = useMemo(
    () => extractQueueSnapshots(activeStep, diffRows),
    [activeStep, diffRows]
  );

  const stdoutHistory = useMemo(
    () => collectStdoutHistory(steps, boundedIdx),
    [steps, boundedIdx]
  );

  if (!trace) {
    return (
      <div
        data-openui-component="StepExecutionPlayer"
        className="wb-panel sp-root"
      >
        <span className="sp-muted">正在流式加载步进执行轨迹...</span>
      </div>
    );
  }

  const emitJumpIde = (line: number) => {
    if (!trace.repo_id || !trace.file_path) return;
    onAction?.({
      type: "jump_ide",
      params: {
        repo_id: trace.repo_id,
        file_path: trace.file_path,
        line,
      },
      humanFriendlyMessage: `跳转到 ${trace.file_path}:${line}`,
      timestamp: new Date().toISOString(),
    });
  };

  const emitAskAboutStep = () => {
    if (!trace.trace_id) return;
    onAction?.({
      type: "ask_about_step",
      params: {
        trace_id: trace.trace_id,
        step_index: activeStepNumber,
      },
      humanFriendlyMessage: `追问第 ${activeStepNumber} 步执行细节`,
      timestamp: new Date().toISOString(),
    });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      dispatch({ type: "prev" });
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      dispatch({ type: "next" });
    } else if (e.key === " " || e.code === "Space") {
      e.preventDefault();
      dispatch({ type: "togglePlay" });
    } else if (e.key === "Home") {
      e.preventDefault();
      dispatch({ type: "reset" });
    }
  };

  const eventPillClass =
    activeStep?.event === "call"
      ? "sp-event-pill sp-event-pill--call"
      : activeStep?.event === "return"
        ? "sp-event-pill sp-event-pill--return"
        : activeStep?.event === "exception"
          ? "sp-event-pill sp-event-pill--exception"
          : "sp-event-pill";

  return (
    <section
      data-openui-component="StepExecutionPlayer"
      data-step-mode={isSimulated ? "simulated" : "real"}
      data-step-event={activeStep?.event ?? "idle"}
      data-playing={playerState.isPlaying ? "true" : "false"}
      className="wb-panel sp-root"
      tabIndex={0}
      aria-label={`步进执行播放器 ${trace.entry_symbol}`}
      onKeyDown={handleKeyDown}
    >
      {/* 头部标题与模式标识 */}
      <header className="sp-header">
        <div className="sp-title-group">
          <strong className="sp-title">
            <Terminal size={14} color="var(--accent-primary)" />
            <span>步进执行播放器</span>
            <span className="mono" style={{ color: "var(--accent-primary)" }}>
              · {trace.entry_symbol}
            </span>
          </strong>
          <div className="sp-meta mono">
            {trace.file_path && <span>{trace.file_path}</span>}
            <span className="wb-badge wb-badge--muted" style={{ fontSize: 10, padding: "0 6px" }}>
              {trace.language}
            </span>
            {!isSimulated && <span>耗时 {trace.duration_ms}ms</span>}
          </div>
        </div>

        <div className="sp-header-badges">
          {isSimulated ? (
            <span className="wb-badge wb-badge--warning">
              <AlertTriangle size={11} />
              模拟推演（非真实运行）
            </span>
          ) : (
            <span className="wb-badge wb-badge--success">
              <ShieldCheck size={11} />
              沙箱真实执行
            </span>
          )}
          {trace.truncated && (
            <span className="wb-badge wb-badge--warning">已达 200 步上限</span>
          )}
        </div>
      </header>

      {/* 执行模式横幅（强制清晰区分 simulated 与 sandbox real） */}
      {isSimulated ? (
        <div
          role="alert"
          data-testid="step-simulated-banner"
          className="sp-banner sp-banner--simulated"
        >
          <AlertTriangle size={16} className="sp-banner__icon" />
          <div className="sp-banner__body">
            <div className="sp-banner__title">
              <span>模拟推演（非真实运行）</span>
              <span className="sp-banner__tag mono">SIMULATED</span>
            </div>
            <div>
              {trace.fallback_reason || "当前受限环境不可单跑，已降级为结构化模拟推演。"}
            </div>
          </div>
        </div>
      ) : (
        <div data-testid="step-real-banner" className="sp-banner sp-banner--real">
          <ShieldCheck size={15} className="sp-banner__icon" />
          <div className="sp-banner__body">
            <div className="sp-banner__title">
              <span>沙箱真实执行</span>
              <span className="mono" style={{ fontSize: 10.5, opacity: 0.9 }}>
                （已自动 Mock 外部 LLM / 网络调用 · {trace.duration_ms}ms）
              </span>
            </div>
          </div>
        </div>
      )}

      {/* 截断上限提示 */}
      {trace.truncated && (
        <div data-testid="step-truncated-banner" className="sp-banner sp-banner--truncated">
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            <strong>已达 200 步采集上限：</strong>
            后续执行步骤已自动截断，仅展示前 {totalSteps} 步状态轨迹。
          </span>
        </div>
      )}

      {/* 异常步骤醒目警示 */}
      {isExceptionStep && activeStep && (
        <div
          role="alert"
          data-testid="step-exception-banner"
          className="sp-banner sp-banner--exception"
        >
          <AlertOctagon size={16} style={{ flexShrink: 0, marginTop: 2, color: "#f87171" }} />
          <div className="sp-banner__body">
            <div className="sp-banner__title">
              异常中断 · <span className="mono">{activeStep.function || trace.entry_symbol}</span>{" "}
              <span className="mono">L{activeStep.line}</span>
            </div>
            <div>{activeStep.explanation || "当前步骤抛出未捕获异常。"}</div>
          </div>
        </div>
      )}

      {/* 播放控制条与步骤时间轴 */}
      <div className="sp-controls-bar">
        <div className="sp-controls-top">
          <div className="sp-transport">
            <button
              type="button"
              data-testid="step-reset-btn"
              className="sp-btn"
              title="重置到第 1 步 (Home)"
              disabled={totalSteps === 0 || (boundedIdx === 0 && !playerState.isPlaying)}
              onClick={() => dispatch({ type: "reset" })}
            >
              <RotateCcw size={12} />
              重置
            </button>
            <button
              type="button"
              data-testid="step-prev-btn"
              className="sp-btn"
              title="上一步 (←)"
              disabled={boundedIdx <= 0}
              onClick={() => dispatch({ type: "prev" })}
            >
              <ChevronLeft size={13} />
              上一步
            </button>
            <button
              type="button"
              data-testid="step-play-btn"
              className={`sp-btn ${playerState.isPlaying ? "sp-btn--playing" : "sp-btn--primary"}`}
              title="播放 / 暂停 (Space)"
              disabled={totalSteps <= 1}
              onClick={() => dispatch({ type: "togglePlay" })}
            >
              {playerState.isPlaying ? <Pause size={12} /> : <Play size={12} />}
              {playerState.isPlaying ? "暂停" : "播放"}
            </button>
            <button
              type="button"
              data-testid="step-next-btn"
              className="sp-btn"
              title="下一步 (→)"
              disabled={totalSteps === 0 || boundedIdx >= totalSteps - 1}
              onClick={() => dispatch({ type: "next" })}
            >
              下一步
              <ChevronRight size={13} />
            </button>

            <span data-testid="step-counter" className="sp-step-counter mono">
              Step {totalSteps > 0 ? boundedIdx + 1 : 0} / {totalSteps}
            </span>

            <div className="sp-speed-group" role="group" aria-label="播放倍速">
              {SPEED_OPTIONS.map((spd) => (
                <button
                  key={spd}
                  type="button"
                  data-testid={`step-speed-${spd}x`}
                  className={`sp-speed-btn mono ${
                    playerState.speed === spd ? "sp-speed-btn--active" : ""
                  }`}
                  onClick={() => dispatch({ type: "setSpeed", speed: spd })}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>

          <div className="sp-controls-actions">
            <button
              type="button"
              data-testid="step-jump-ide-btn"
              className="sp-btn"
              disabled={isStreaming || !trace.repo_id || !trace.file_path}
              onClick={() => emitJumpIde(activeLine)}
            >
              <ExternalLink size={12} />
              IDE 跳转
            </button>
            <button
              type="button"
              data-testid="step-ask-btn"
              className="sp-btn sp-btn--primary"
              disabled={isStreaming || !trace.trace_id}
              onClick={emitAskAboutStep}
            >
              <MessageSquare size={12} />
              追问此步
            </button>
          </div>
        </div>

        {/* 拖拽进度条与步骤节点标记 */}
        {totalSteps > 0 && (
          <div className="sp-timeline">
            <div className="sp-timeline-row">
              <input
                type="range"
                data-testid="step-timeline-slider"
                className="sp-slider"
                min={0}
                max={Math.max(0, totalSteps - 1)}
                step={1}
                value={boundedIdx}
                aria-label="步骤时间轴"
                disabled={totalSteps <= 1}
                onChange={(e) => dispatch({ type: "jump", index: Number(e.target.value) })}
              />
              <span className="sp-kbd-hint">
                <kbd className="sp-kbd">←</kbd>/<kbd className="sp-kbd">→</kbd> 单步 ·{" "}
                <kbd className="sp-kbd">Space</kbd> 播放
              </span>
            </div>

            {totalSteps <= 24 && (
              <div className="sp-step-dots" role="list" aria-label="步骤快捷节点">
                {trace.steps.map((st, idx) => {
                  const hasMock = mockedByStepIndex.has(st.index);
                  const isExc = st.event === "exception";
                  const classes = [
                    "sp-step-dot",
                    "mono",
                    idx === boundedIdx ? "sp-step-dot--active" : "",
                    idx < boundedIdx ? "sp-step-dot--visited" : "",
                    hasMock ? "sp-step-dot--mock" : "",
                    isExc ? "sp-step-dot--exception" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  return (
                    <button
                      key={`dot-${st.index}-${idx}`}
                      type="button"
                      data-testid={`step-dot-${idx}`}
                      className={classes}
                      title={`Step ${idx + 1} · L${st.line} (${st.event}) ${st.explanation}`}
                      onClick={() => dispatch({ type: "jump", index: idx })}
                    >
                      <span>#{idx + 1}</span>
                      <span>L{st.line}</span>
                      {hasMock && <span style={{ color: "var(--role-reference)" }}>M</span>}
                      {isExc && <span>!</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 主体分屏：左代码步进视图 + 右状态观测面板 */}
      <div className="sp-main-grid">
        {/* 左半区：代码步进视图 + 本步解读 + Stdout */}
        <div className="sp-pane">
          <div className="sp-card">
            <div className="sp-card__header">
              <span className="sp-card__header-left">
                <Terminal size={12} color="var(--accent-primary)" />
                <span>代码步进视图</span>
              </span>
              <span className="mono" style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                点击行号可触发 IDE 跳转
              </span>
            </div>

            {trace.code_lines.length > 0 ? (
              <div data-testid="step-code-view" className="sp-code-container">
                {trace.code_lines.map((cl, idx) => {
                  const isActive = cl.line === activeLine;
                  const isVisited = visitedLines.has(cl.line);
                  const mockTarget = mockedLines.get(cl.line);
                  const tokens = tokenizeCodeLine(cl.text, trace.language);

                  const lineClass = [
                    "sp-code-line",
                    isActive
                      ? isExceptionStep
                        ? "sp-code-line--active-exception"
                        : "sp-code-line--active"
                      : isVisited
                        ? "sp-code-line--visited"
                        : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  return (
                    <div
                      key={`line-${cl.line}-${idx}`}
                      className={lineClass}
                      data-line={cl.line}
                      data-active-line={isActive ? "true" : "false"}
                    >
                      <span className="sp-line-pointer" aria-hidden="true">
                        {isActive ? "▶" : isVisited ? "·" : ""}
                      </span>
                      <button
                        type="button"
                        className="sp-line-number"
                        title={`在 IDE 中跳转到 L${cl.line}`}
                        disabled={isStreaming || !trace.repo_id || !trace.file_path}
                        onClick={() => emitJumpIde(cl.line)}
                      >
                        {cl.line}
                      </button>
                      <span className="sp-code-text">
                        {tokens.map((tok, tIdx) =>
                          tok.type === "plain" ? (
                            <span key={tIdx}>{tok.text}</span>
                          ) : (
                            <span key={tIdx} className={`sp-tok-${tok.type}`}>
                              {tok.text}
                            </span>
                          )
                        )}
                        {mockTarget && (
                          <span className="sp-inline-mock-pill">MOCK: {mockTarget}</span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="sp-card__body">
                <span className="sp-muted">暂无代码行切片。</span>
              </div>
            )}
          </div>

          {/* 当前步执行解读 */}
          {activeStep && (
            <div data-testid="step-explanation" className="sp-explanation-box">
              <div className="sp-explanation-meta">
                <span className="wb-badge wb-badge--reference mono">L{activeLine}</span>
                <span className={eventPillClass}>{activeStep.event}</span>
                {activeStep.function && (
                  <span className="mono" style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                    {activeStep.function}()
                  </span>
                )}
              </div>
              <div style={{ color: "var(--text-primary)" }}>
                {activeStep.explanation || "正在执行当前语句。"}
              </div>
            </div>
          )}

          {/* 标准输出面板 */}
          {stdoutHistory.accumulated && (
            <div data-testid="step-stdout-panel" className="sp-card">
              <div className="sp-card__header">
                <span className="sp-card__header-left">
                  <Terminal size={12} color="var(--status-success)" />
                  <span>控制台输出 (stdout)</span>
                </span>
                {stdoutHistory.currentDelta && (
                  <span className="wb-badge wb-badge--success" style={{ fontSize: 10, padding: "0 6px" }}>
                    本步新增输出
                  </span>
                )}
              </div>
              <div className="sp-card__body">
                <pre className="sp-stdout-pre">{stdoutHistory.accumulated}</pre>
              </div>
            </div>
          )}

          {/* Mock 调用记录卡片 */}
          <div data-testid="step-mocked-calls" className="sp-card">
            <div className="sp-card__header">
              <span className="sp-card__header-left">
                <Cpu size={12} color="var(--role-reference)" />
                <span>Mock 外部调用记录</span>
              </span>
              <span className="wb-badge wb-badge--muted mono" style={{ fontSize: 10, padding: "0 6px" }}>
                {trace.mocked_calls.length}
              </span>
            </div>
            <div className="sp-card__body">
              {trace.mocked_calls.length === 0 ? (
                <span className="sp-muted">本轨迹无外部 LLM / HTTP / I/O Mock 拦截记录。</span>
              ) : (
                <div className="sp-mock-list">
                  {trace.mocked_calls.map((mc, idx) => {
                    const isMockActive = mc.step_index === activeStepNumber;
                    return (
                      <div
                        key={`mock-${mc.target}-${mc.step_index}-${idx}`}
                        data-testid={`step-mock-card-${idx}`}
                        data-mock-active={isMockActive ? "true" : "false"}
                        className={`sp-mock-card ${isMockActive ? "sp-mock-card--active" : ""}`}
                      >
                        <div className="sp-mock-card__top">
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span className="wb-badge wb-badge--reference mono" style={{ fontSize: 10, padding: "1px 6px" }}>
                              {getMockedCallKindLabel(mc.kind)}
                            </span>
                            <strong className="mono" style={{ color: "var(--text-primary)" }}>
                              {mc.target}
                            </strong>
                          </div>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                            {isMockActive && (
                              <span className="wb-badge wb-badge--warning" style={{ fontSize: 10, padding: "0 6px" }}>
                                本步触发
                              </span>
                            )}
                            <button
                              type="button"
                              className="sp-btn mono"
                              style={{ padding: "1px 6px", fontSize: 10.5 }}
                              onClick={() => {
                                const targetIdx = trace.steps.findIndex(
                                  (s) => s.index === mc.step_index
                                );
                                dispatch({
                                  type: "jump",
                                  index: targetIdx >= 0 ? targetIdx : mc.step_index,
                                });
                              }}
                            >
                              Step #{mc.step_index}
                            </button>
                          </div>
                        </div>
                        {mc.args_summary && (
                          <div className="sp-mock-detail">args: {mc.args_summary}</div>
                        )}
                        {mc.mock_return && (
                          <div className="sp-mock-return">return: {mc.mock_return}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 右半区：局部变量 Diff、全量快照对比、调用栈、数据结构与队列变化 */}
        <div className="sp-pane">
          {/* 1. 本步局部变量 Diff */}
          <div data-testid="step-locals-diff" className="sp-card">
            <div className="sp-card__header">
              <span className="sp-card__header-left">
                <Variable size={12} color="#fb923c" />
                <span>局部变量 Diff</span>
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="sp-diff-summary mono">
                  <span className="sp-diff-count--added">+{diffCounts.added}</span>
                  <span className="sp-diff-count--changed">~{diffCounts.changed}</span>
                  <span className="sp-diff-count--removed">-{diffCounts.removed}</span>
                </span>
                <button
                  type="button"
                  data-testid="step-toggle-unchanged-btn"
                  className="sp-btn"
                  style={{ padding: "1px 6px", fontSize: 10.5 }}
                  onClick={() => setShowUnchangedVars((v) => !v)}
                >
                  {showUnchangedVars ? "隐藏未变" : `显示未变 (${diffCounts.unchanged})`}
                </button>
              </div>
            </div>
            <div className="sp-card__body">
              {visibleDiffRows.length === 0 ? (
                <span className="sp-muted">本步无变量变更。</span>
              ) : (
                <div className="sp-diff-list">
                  {visibleDiffRows.map((row) => (
                    <div
                      key={`diff-${row.kind}-${row.name}`}
                      data-diff-var={row.name}
                      data-diff-kind={row.kind}
                      className={`sp-diff-row sp-diff-row--${row.kind}`}
                    >
                      <span className="sp-diff-name">
                        <span className={`sp-diff-tag sp-diff-tag--${row.kind}`}>
                          {diffTagLabel(row.kind)}
                        </span>
                        <span>{row.name}</span>
                      </span>
                      <span className="sp-diff-values">
                        {row.kind === "changed" ? (
                          <>
                            {row.before !== undefined && (
                              <>
                                <span className="sp-diff-before">{row.before}</span>
                                <span className="sp-diff-arrow">→</span>
                              </>
                            )}
                            <span>{row.after}</span>
                          </>
                        ) : row.kind === "removed" ? (
                          <span>{row.before ?? "(removed)"}</span>
                        ) : (
                          <span>{row.after}</span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 2. 当前作用域全量快照 + 上一步对比 */}
          <div data-testid="step-locals-snapshot" className="sp-card">
            <div className="sp-card__header">
              <span className="sp-card__header-left">
                <ListTree size={12} color="var(--accent-primary)" />
                <span>作用域全量快照</span>
              </span>
              <button
                type="button"
                data-testid="step-compare-snapshot-btn"
                className={`sp-btn ${compareSnapshots ? "sp-btn--primary" : ""}`}
                style={{ padding: "1px 6px", fontSize: 10.5 }}
                disabled={boundedIdx === 0}
                onClick={() => setCompareSnapshots((v) => !v)}
              >
                {compareSnapshots ? "关闭上步对比" : "对比上步快照"}
              </button>
            </div>
            <div className="sp-card__body">
              <JsonSnapshotTree
                snapshot={activeStep?.locals_snapshot ?? {}}
                previousSnapshot={prevStep?.locals_snapshot}
                diffKindByName={diffKindByName}
                compareWithPrevious={compareSnapshots}
              />
            </div>
          </div>

          {/* 3. 调用栈 */}
          <div data-testid="step-call-stack" className="sp-card">
            <div className="sp-card__header">
              <span className="sp-card__header-left">
                <Layers size={12} color="#93c5fd" />
                <span>调用栈 (Call Stack)</span>
              </span>
              <span className="wb-badge wb-badge--muted mono" style={{ fontSize: 10, padding: "0 6px" }}>
                深度 {callStack.length}
              </span>
            </div>
            <div className="sp-card__body">
              {callStack.length === 0 ? (
                <span className="sp-muted">暂无活动栈帧。</span>
              ) : (
                <div className="sp-stack-list">
                  {[...callStack].reverse().map((frame, revIdx) => {
                    const depthIdx = callStack.length - 1 - revIdx;
                    const frameClass = [
                      "sp-stack-frame",
                      frame.status === "exception"
                        ? "sp-stack-frame--exception"
                        : frame.isCurrent
                          ? "sp-stack-frame--current"
                          : "",
                    ]
                      .filter(Boolean)
                      .join(" ");

                    return (
                      <div
                        key={frame.id}
                        data-testid={`step-stack-frame-${depthIdx}`}
                        data-frame-status={frame.status}
                        className={frameClass}
                      >
                        <span>
                          #{depthIdx} {frame.fn}()
                        </span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <span style={{ color: "var(--text-muted)" }}>L{frame.line}</span>
                          <span className="sp-event-pill" style={{ fontSize: 9.5 }}>
                            {frame.status}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 4. 数据结构与队列变化 */}
          <div data-testid="step-structure-events" className="sp-card">
            <div className="sp-card__header">
              <span className="sp-card__header-left">
                <GitCommitHorizontal size={12} color="var(--status-success)" />
                <span>数据结构与队列变化</span>
              </span>
              <span className="wb-badge wb-badge--muted mono" style={{ fontSize: 10, padding: "0 6px" }}>
                {structureTimeline.length} 次变更
              </span>
            </div>
            <div className="sp-card__body">
              {queueSnapshots.length > 0 && (
                <div className="sp-queue-group">
                  {queueSnapshots.map((q) => (
                    <div
                      key={`queue-${q.name}`}
                      data-testid={`step-queue-${q.name}`}
                      className={`sp-queue-box ${
                        q.diffKind === "changed"
                          ? "sp-queue-box--changed"
                          : q.diffKind === "added"
                            ? "sp-queue-box--added"
                            : ""
                      }`}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          fontSize: 11,
                        }}
                      >
                        <strong className="mono" style={{ color: "var(--text-primary)" }}>
                          {q.name}
                        </strong>
                        <span className="mono sp-muted">len={q.items.length}</span>
                      </div>
                      <div className="sp-queue-chips">
                        {q.items.length === 0 ? (
                          <span className="sp-muted mono">[] (空)</span>
                        ) : (
                          q.items.map((item, idx) => (
                            <span key={idx} className="sp-queue-chip">
                              [{idx}] {formatValuePreview(item, 48)}
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {structureTimeline.length === 0 ? (
                <span className="sp-muted">截至当前步骤尚未记录容器结构变更事件。</span>
              ) : (
                <div className="sp-structure-timeline">
                  {structureTimeline.map((evt, idx) => (
                    <button
                      key={`struct-${evt.stepIndex}-${evt.target}-${idx}`}
                      type="button"
                      className={`sp-structure-item ${
                        evt.isCurrentStep ? "sp-structure-item--current" : ""
                      }`}
                      onClick={() => dispatch({ type: "jump", index: evt.stepIndex })}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span className="wb-badge wb-badge--muted mono" style={{ fontSize: 10, padding: "0 5px" }}>
                          {evt.target}.{evt.op}
                        </span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                          {evt.summary}
                        </span>
                      </span>
                      <span className="mono" style={{ fontSize: 10.5, color: "var(--text-muted)", flexShrink: 0 }}>
                        Step {evt.stepIndex + 1}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
