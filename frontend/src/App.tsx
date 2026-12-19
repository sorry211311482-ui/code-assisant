import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Renderer, type OpenUIError } from "@openuidev/react-lang";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Lock,
  PencilLine,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Wifi,
  WifiOff,
} from "lucide-react";
import { ApiClientError, apiClient, useDataSourceMode } from "./api";
import type {
  ErrorEnvelope,
  GuideStreamEvent,
  HealthResponse,
  RepoInfo,
} from "./contracts/types";
import { f16SmokeLibrary, probeOpenUIRuntime } from "./openui/smokeCheck";

type ContractTab =
  | "architecture"
  | "mental_model"
  | "step_real"
  | "step_sim"
  | "dual_diff"
  | "patch_ws"
  | "patch_ref_guard"
  | "memory"
  | "ide";

const CONTRACT_TABS: Array<{ id: ContractTab; label: string }> = [
  { id: "architecture", label: "ArchitectureMap" },
  { id: "mental_model", label: "MentalModelCard" },
  { id: "step_real", label: "StepTrace (real)" },
  { id: "step_sim", label: "StepTrace (simulated)" },
  { id: "dual_diff", label: "DualRepoDiff" },
  { id: "patch_ws", label: "PatchProposal (workspace)" },
  { id: "patch_ref_guard", label: "WriteGuard (reference 403)" },
  { id: "memory", label: "LearningMemory" },
  { id: "ide", label: "IDE Bridge" },
];

export function App() {
  const { mode, isMock, toggleMode, apiBaseUrl } = useDataSourceMode();
  const openuiProbe = useMemo(() => probeOpenUIRuntime(), []);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [bootstrapError, setBootstrapError] = useState<ErrorEnvelope | null>(null);
  const [loadingBootstrap, setLoadingBootstrap] = useState(false);

  const [activeTab, setActiveTab] = useState<ContractTab>("architecture");
  const [contractPayload, setContractPayload] = useState<unknown>(null);
  const [contractError, setContractError] = useState<ErrorEnvelope | null>(null);
  const [loadingContract, setLoadingContract] = useState(false);

  const [sseEvents, setSseEvents] = useState<GuideStreamEvent[]>([]);
  const [openuiBuffer, setOpenuiBuffer] = useState<string>("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [rendererErrors, setRendererErrors] = useState<OpenUIError[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const loadBootstrap = useCallback(async () => {
    setLoadingBootstrap(true);
    setBootstrapError(null);
    try {
      const [h, r] = await Promise.all([apiClient.getHealth(), apiClient.listRepos()]);
      setHealth(h);
      setRepos(r.items);
    } catch (err) {
      setHealth(null);
      setRepos([]);
      if (err instanceof ApiClientError) {
        setBootstrapError(err.envelope);
      } else {
        setBootstrapError({
          error: {
            code: "UNKNOWN_ERROR",
            message: err instanceof Error ? err.message : String(err),
            hint: "请检查控制台日志或切换至 Mock 模式。",
            trace_id: `tr_ui_${Date.now()}`,
          },
        });
      }
    } finally {
      setLoadingBootstrap(false);
    }
  }, []);

  const loadContractSample = useCallback(async (tab: ContractTab) => {
    setActiveTab(tab);
    setLoadingContract(true);
    setContractError(null);
    try {
      let result: unknown;
      switch (tab) {
        case "architecture":
          result = await apiClient.getArchitectureMap("repo_ref_01", { hide_glue: true });
          break;
        case "mental_model":
          result = await apiClient.getMentalModel({
            repo_id: "repo_ref_01",
            path: "langgraph/pregel/loop.py",
            start_line: 8,
            end_line: 22,
          });
          break;
        case "step_real":
          result = await apiClient.runStepTrace({
            repo_id: "repo_ref_01",
            path: "langgraph/pregel/loop.py",
            language: "python",
            entry_symbol: "PregelLoop.tick",
          });
          break;
        case "step_sim":
          result = await apiClient.runStepTrace({
            repo_id: "repo_ref_01",
            path: "langgraph/checkpoint/base.py",
            language: "python",
            entry_symbol: "PostgresSaver.aput",
            allow_sim_fallback: true,
            force_simulated: true,
          });
          break;
        case "dual_diff":
          result = await apiClient.getDualRepoDiff({
            reference_repo_id: "repo_ref_01",
            workspace_repo_id: "repo_ws_01",
            reference_module: "langgraph/pregel/loop.py",
            workspace_module: "src/runtime/scheduler.ts",
          });
          break;
        case "patch_ws":
          result = await apiClient.proposePatch({
            repo_id: "repo_ws_01",
            target_path: "src/runtime/scheduler.ts",
            new_content: "// staged writes + maxSteps guard",
            rationale: "对齐参考仓超步屏障提交与步数硬停",
          });
          break;
        case "patch_ref_guard":
          result = await apiClient.proposePatch({
            repo_id: "repo_ref_01",
            target_path: "langgraph/pregel/loop.py",
            new_content: "# should be blocked",
            rationale: "验证参考仓只读拦截",
          });
          break;
        case "memory":
          result = await apiClient.getLearningMemory("repo_ref_01");
          break;
        case "ide": {
          const [latest, vscodeJump, pycharmJump] = await Promise.all([
            apiClient.getLatestIdeContext(),
            apiClient.getIdeJump("repo_ref_01", "langgraph/pregel/loop.py", 15, "vscode"),
            apiClient.getIdeJump("repo_ref_01", "langgraph/pregel/loop.py", 15, "pycharm"),
          ]);
          result = { latest_context: latest, jumps: { vscode: vscodeJump, pycharm: pycharmJump } };
          break;
        }
      }
      setContractPayload(result);
    } catch (err) {
      setContractPayload(null);
      if (err instanceof ApiClientError) {
        setContractError(err.envelope);
      } else {
        setContractError({
          error: {
            code: "UNKNOWN_ERROR",
            message: err instanceof Error ? err.message : String(err),
            hint: "请检查请求参数或切换至 Mock 模式。",
            trace_id: `tr_ui_${Date.now()}`,
          },
        });
      }
    } finally {
      setLoadingContract(false);
    }
  }, []);

  const runOpenUIStream = useCallback(async (simulateError = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSseEvents([]);
    setOpenuiBuffer("");
    setStreamError(null);
    setRendererErrors([]);
    setIsStreaming(true);

    try {
      for await (const evt of apiClient.streamGuide(
        {
          question: "拆解 LangGraph PregelLoop 的主链路与极简心智模型",
          reference_repo_id: "repo_ref_01",
          workspace_repo_id: "repo_ws_01",
          active_file: "langgraph/pregel/loop.py",
          model: "deepseek-chat",
        },
        {
          signal: controller.signal,
          chunkDelayMs: 35,
          simulateInjectionError: simulateError,
        }
      )) {
        setSseEvents((prev) => [...prev, evt]);
        if (evt.event === "openui_delta") {
          setOpenuiBuffer((prev) => prev + evt.data.delta);
        } else if (evt.event === "error") {
          setStreamError(`${evt.data.code}: ${evt.data.message}`);
        }
      }
    } catch (err) {
      if ((err as DOMException)?.name === "AbortError") return;
      if (err instanceof ApiClientError) {
        setStreamError(`${err.envelope.error.code}: ${err.envelope.error.message}`);
      } else {
        setStreamError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setIsStreaming(false);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
    void loadContractSample("architecture");
    if (isMock) {
      void runOpenUIStream(false);
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [isMock, loadBootstrap, loadContractSample, runOpenUIStream]);

  const allOpenUIOk =
    openuiProbe.reactLangReady &&
    openuiProbe.reactUiReady &&
    openuiProbe.reactHeadlessReady &&
    openuiProbe.zodReady;

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      {/* 顶部工具栏（F16 脚手架与模式切换验证条） */}
      <header
        style={{
          height: "var(--topbar-height)",
          padding: "0 16px",
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Cpu size={18} color="var(--accent-primary)" />
          <strong style={{ fontSize: 14, letterSpacing: "0.02em" }}>code-assisant</strong>
          <span className="wb-badge wb-badge--muted mono">F16 · OpenUI Scaffold &amp; Mock Layer</span>
          <span
            data-testid="openui-probe-badge"
            className={`wb-badge ${allOpenUIOk ? "wb-badge--success" : "wb-badge--danger"}`}
          >
            <CheckCircle2 size={12} />
            OpenUI Runtime {allOpenUIOk ? "Ready" : "Error"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
            API: {isMock ? "Local Contract Mock" : apiBaseUrl}
          </span>
          <button
            type="button"
            data-testid="mode-toggle-btn"
            className={`wb-btn ${isMock ? "wb-btn--warning" : "wb-btn--primary"}`}
            onClick={() => toggleMode()}
            title="一键切换离线 Mock 模式与本地 Live 后端模式"
          >
            {isMock ? <WifiOff size={14} /> : <Wifi size={14} />}
            <span>当前：{mode === "mock" ? "Mock 模式" : "Live 模式"}（点击切换）</span>
          </button>
          <button
            type="button"
            className="wb-btn"
            onClick={() => void loadBootstrap()}
            disabled={loadingBootstrap}
          >
            <RefreshCw size={13} />
            刷新状态
          </button>
        </div>
      </header>

      {/* 主体两列验证视图 */}
      <main
        style={{
          flex: 1,
          padding: 16,
          display: "grid",
          gridTemplateColumns: "minmax(0, 1.05fr) minmax(0, 1fr)",
          gap: 16,
          alignItems: "start",
        }}
      >
        {/* 左栏：环境自检、双仓契约与 REST Mock 校验 */}
        <section style={{ display: "grid", gap: 14, minWidth: 0 }}>
          {/* OpenUI 依赖包与主题令牌状态 */}
          <div className="wb-panel" style={{ padding: 14 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 10,
              }}
            >
              <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Activity size={15} color="var(--accent-primary)" />
                脚手架状态与双仓契约（{isMock ? "Mock" : "Live"}）
              </strong>
              {health ? (
                <span className="wb-badge wb-badge--success mono">
                  status={health.status} · {health.default_model}
                </span>
              ) : (
                <span className="wb-badge wb-badge--danger">未连接后端</span>
              )}
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <span className="wb-badge wb-badge--success mono">
                @openuidev/react-lang: {openuiProbe.reactLangReady ? "OK" : "ERR"}
              </span>
              <span className="wb-badge wb-badge--success mono">
                @openuidev/react-ui: {openuiProbe.reactUiReady ? "OK" : "ERR"}
              </span>
              <span className="wb-badge wb-badge--success mono">
                @openuidev/react-headless: {openuiProbe.reactHeadlessReady ? "OK" : "ERR"}
              </span>
              <span className="wb-badge wb-badge--success mono">
                zod: {openuiProbe.zodReady ? "OK" : "ERR"}
              </span>
            </div>

            {bootstrapError ? (
              <div
                data-testid="bootstrap-error"
                style={{
                  padding: 10,
                  borderRadius: 6,
                  background: "var(--status-danger-bg)",
                  border: "1px solid var(--status-danger-border)",
                  color: "#fecaca",
                  fontSize: 12,
                }}
              >
                <div className="mono" style={{ fontWeight: 700 }}>
                  {bootstrapError.error.code}
                </div>
                <div>{bootstrapError.error.message}</div>
                <div style={{ color: "var(--text-secondary)", marginTop: 4 }}>
                  提示：{bootstrapError.error.hint}
                </div>
              </div>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {repos.map((repo) => (
                  <div
                    key={repo.repo_id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 10px",
                      borderRadius: 6,
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600 }}>
                        {repo.name}{" "}
                        <span className="mono" style={{ color: "var(--text-muted)", fontSize: 11 }}>
                          ({repo.repo_id})
                        </span>
                      </div>
                      <div className="mono" style={{ color: "var(--text-muted)", fontSize: 11 }}>
                        {repo.root_path}
                      </div>
                    </div>
                    {repo.role === "reference" ? (
                      <span className="wb-badge wb-badge--reference">
                        <Lock size={11} />
                        参考仓 · 严格只读
                      </span>
                    ) : (
                      <span className="wb-badge wb-badge--workspace">
                        <PencilLine size={11} />
                        我的项目 · 确认写入
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 契约样例 API 验收台 */}
          <div className="wb-panel" style={{ padding: 14 }}>
            <div style={{ fontWeight: 700, marginBottom: 10 }}>
              契约数据层验收（100% snake_case 对齐 docs/spec.md）
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
              {CONTRACT_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`contract-tab-${tab.id}`}
                  className={`wb-btn ${activeTab === tab.id ? "wb-btn--primary" : ""}`}
                  onClick={() => void loadContractSample(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {loadingContract && (
              <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>正在加载契约数据...</div>
            )}

            {contractError && (
              <div
                data-testid="contract-error-envelope"
                style={{
                  padding: 10,
                  borderRadius: 6,
                  background: "var(--status-danger-bg)",
                  border: "1px solid var(--status-danger-border)",
                  marginBottom: 8,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    color: "#fca5a5",
                    fontWeight: 700,
                    marginBottom: 4,
                  }}
                >
                  <ShieldAlert size={14} />
                  统一错误信封拦截：{contractError.error.code}
                </div>
                <pre className="wb-code-block">{JSON.stringify(contractError, null, 2)}</pre>
              </div>
            )}

            {contractPayload !== null && (
              <pre
                data-testid="contract-payload"
                className="wb-code-block"
                style={{ maxHeight: 360 }}
              >
                {JSON.stringify(contractPayload, null, 2)}
              </pre>
            )}
          </div>
        </section>

        {/* 右栏：Mock SSE 模拟器 + @openuidev/react-lang <Renderer /> 实时流式冒烟 */}
        <section className="wb-panel" style={{ padding: 14, display: "grid", gap: 12, minWidth: 0 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Sparkles size={15} color="var(--accent-primary)" />
              OpenUI Lang SSE 流式渲染冒烟（&lt;Renderer /&gt;）
            </strong>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                data-testid="replay-sse-btn"
                className="wb-btn wb-btn--primary"
                onClick={() => void runOpenUIStream(false)}
                disabled={isStreaming}
              >
                <Play size={12} />
                {isStreaming ? "流式输出中..." : "重放 SSE 流"}
              </button>
              <button
                type="button"
                data-testid="simulate-sse-error-btn"
                className="wb-btn wb-btn--danger"
                onClick={() => void runOpenUIStream(true)}
                disabled={isStreaming}
              >
                <ShieldAlert size={12} />
                模拟拦截事件
              </button>
            </div>
          </div>

          {/* SSE 事件进度条 */}
          <div
            style={{
              display: "flex",
              gap: 6,
              flexWrap: "wrap",
              padding: "8px 10px",
              borderRadius: 6,
              background: "var(--bg-code)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {sseEvents.length === 0 ? (
              <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
                点击「重放 SSE 流」验证 meta → tool_event → openui_delta → done 契约事件
              </span>
            ) : (
              sseEvents
                .filter((e) => e.event !== "openui_delta")
                .map((e, idx) => (
                  <span
                    key={`${e.event}-${idx}`}
                    className={`wb-badge mono ${
                      e.event === "error"
                        ? "wb-badge--danger"
                        : e.event === "done"
                          ? "wb-badge--success"
                          : "wb-badge--reference"
                    }`}
                  >
                    {e.event}
                    {e.event === "tool_event" ? `:${e.data.tool}` : ""}
                    {e.event === "done" ? ` (${e.data.token_usage.total_tokens} tok)` : ""}
                  </span>
                ))
            )}
            {sseEvents.some((e) => e.event === "openui_delta") && (
              <span className="wb-badge wb-badge--muted mono">
                openui_delta × {sseEvents.filter((e) => e.event === "openui_delta").length} chunks
              </span>
            )}
          </div>

          {streamError && (
            <div
              data-testid="sse-error-banner"
              style={{
                padding: 10,
                borderRadius: 6,
                background: "var(--status-danger-bg)",
                border: "1px solid var(--status-danger-border)",
                color: "#fecaca",
                fontSize: 12,
              }}
            >
              <strong>SSE 拦截 / 错误：</strong> {streamError}
            </div>
          )}

          {rendererErrors.length > 0 && (
            <div
              style={{
                padding: 10,
                borderRadius: 6,
                background: "var(--status-warning-bg)",
                border: "1px solid var(--status-warning-border)",
                color: "#fde68a",
                fontSize: 12,
              }}
            >
              OpenUI Parser 提示：{rendererErrors.map((e) => e.message).join("; ")}
            </div>
          )}

          {/* @openuidev/react-lang <Renderer /> */}
          <div
            data-testid="openui-renderer-container"
            style={{
              padding: 12,
              borderRadius: 8,
              background: "var(--bg-canvas)",
              border: "1px solid var(--border-default)",
              minHeight: 220,
            }}
          >
            {openuiBuffer ? (
              <Renderer
                response={openuiBuffer}
                library={f16SmokeLibrary}
                isStreaming={isStreaming}
                onError={(errs) => setRendererErrors(errs)}
              />
            ) : (
              <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                等待 OpenUI Lang 增量脚本到达...
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
