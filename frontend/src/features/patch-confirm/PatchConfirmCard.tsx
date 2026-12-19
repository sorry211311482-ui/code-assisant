import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileCode2,
  FileWarning,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  PencilLine,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import type {
  ErrorEnvelope,
  PatchConfirmRequest,
  PatchConfirmResponse,
  PatchProposal,
  RepoRole,
} from "../../contracts/types";
import type { OpenUIAction } from "../../openui/actions";
import {
  assessPatchRisk,
  classifyPatchError,
  computeTokenExpiry,
  createLocalExpiredError,
  evaluatePatchGate,
  isReferenceRepoProposal,
  normalizeErrorInput,
  normalizePatchProposal,
  parseUnifiedDiff,
  type PatchCardStatus,
} from "./patchUtils";

export interface PatchRegenerateParams {
  repo_id: string;
  target_path: string;
  reason: "token_expired" | "file_conflict" | "error" | "rejected";
  suggestion: string;
}

export interface PatchConfirmCardProps {
  data?: Partial<PatchProposal> | null;
  isStreaming?: boolean;
  repoRole?: RepoRole;
  initialStatus?: PatchCardStatus;
  externalError?: ErrorEnvelope | null;
  confirmResult?: PatchConfirmResponse | null;
  onConfirm?: (
    req: PatchConfirmRequest
  ) => Promise<PatchConfirmResponse | void> | PatchConfirmResponse | void;
  onReject?: (proposalId: string) => void;
  onRegenerateProposal?: (params: PatchRegenerateParams) => void;
  onAction?: (action: OpenUIAction) => void;
  /** 仅用于确定性 SSR/单元测试注入固定时间戳（毫秒） */
  nowMs?: number;
}

function buildActionTimestamp(): string {
  return new Date().toISOString();
}

export function PatchConfirmCard({
  data,
  isStreaming = false,
  repoRole,
  initialStatus = "pending",
  externalError = null,
  confirmResult = null,
  onConfirm,
  onReject,
  onRegenerateProposal,
  onAction,
  nowMs,
}: PatchConfirmCardProps) {
  const isEmptyPayload = !data || typeof data !== "object";
  const proposal = useMemo(() => normalizePatchProposal(data), [data]);

  const [acknowledged, setAcknowledged] = useState(false);
  const [status, setStatus] = useState<PatchCardStatus>(() => {
    if (confirmResult?.applied) return "applied";
    if (externalError) return "error";
    return initialStatus;
  });
  const [localError, setLocalError] = useState<ErrorEnvelope | null>(null);
  const [localResult, setLocalResult] = useState<PatchConfirmResponse | null>(null);
  const [expandedDiff, setExpandedDiff] = useState(false);
  const [copiedDiff, setCopiedDiff] = useState(false);
  const [clockNowMs, setClockNowMs] = useState<number>(() => nowMs ?? Date.now());

  // 提案切换时重置二次勾选、错误与提交态
  useEffect(() => {
    setAcknowledged(false);
    setLocalError(null);
    setLocalResult(null);
    if (confirmResult?.applied) {
      setStatus("applied");
    } else if (externalError) {
      setStatus("error");
    } else {
      setStatus(initialStatus);
    }
  }, [proposal.proposal_id, proposal.confirm_token, initialStatus]);

  useEffect(() => {
    if (confirmResult?.applied) {
      setStatus("applied");
      setLocalError(null);
    }
  }, [confirmResult]);

  useEffect(() => {
    if (externalError) {
      setStatus("error");
      setLocalError(null);
    }
  }, [externalError]);

  const effectiveNowMs = nowMs ?? clockNowMs;
  const expiry = useMemo(
    () => computeTokenExpiry(proposal.expires_at, effectiveNowMs),
    [proposal.expires_at, effectiveNowMs]
  );

  const effectiveResult = confirmResult ?? localResult;
  const effectiveStatus: PatchCardStatus = effectiveResult?.applied
    ? "applied"
    : status;

  const isTerminal =
    effectiveStatus === "applied" ||
    effectiveStatus === "submitted" ||
    effectiveStatus === "rejected";

  // 实时倒计时（仅在浏览器端未传入固定 nowMs 且提案未终结、未过期时启动）
  useEffect(() => {
    if (nowMs !== undefined || !expiry.valid || expiry.expired || isTerminal) {
      return;
    }
    const timer = setInterval(() => {
      setClockNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [nowMs, expiry.valid, expiry.expired, isTerminal]);

  const parsedDiff = useMemo(
    () => parseUnifiedDiff(proposal.unified_diff, proposal.target_path),
    [proposal.unified_diff, proposal.target_path]
  );

  const rawError = externalError ?? localError;
  const explicitClassifiedError = useMemo(
    () => classifyPatchError(rawError, proposal.base_sha256),
    [rawError, proposal.base_sha256]
  );

  const isReferenceRepo = useMemo(
    () =>
      isReferenceRepoProposal(
        proposal.repo_id,
        repoRole,
        explicitClassifiedError
      ),
    [proposal.repo_id, repoRole, explicitClassifiedError]
  );

  const activeError = useMemo(() => {
    if (explicitClassifiedError) return explicitClassifiedError;
    if (!isReferenceRepo && !isTerminal && expiry.expired) {
      return createLocalExpiredError(proposal.expires_at);
    }
    return null;
  }, [
    explicitClassifiedError,
    isReferenceRepo,
    isTerminal,
    expiry.expired,
    proposal.expires_at,
  ]);

  const risk = useMemo(
    () =>
      assessPatchRisk({
        targetPath: proposal.target_path,
        riskSummary: proposal.risk_summary,
        diff: parsedDiff,
        isReferenceRepo,
      }),
    [proposal.target_path, proposal.risk_summary, parsedDiff, isReferenceRepo]
  );

  const gate = useMemo(
    () =>
      evaluatePatchGate({
        proposal,
        isStreaming,
        isReferenceRepo,
        isExpired: expiry.expired,
        acknowledged,
        status: effectiveStatus,
        classifiedError: activeError,
      }),
    [
      proposal,
      isStreaming,
      isReferenceRepo,
      expiry.expired,
      acknowledged,
      effectiveStatus,
      activeError,
    ]
  );

  if (isEmptyPayload) {
    return (
      <section
        data-openui-component="PatchConfirmCard"
        data-patch-status="loading"
        className="pc-root"
      >
        <div className="pc-title">
          <ShieldAlert size={14} color="var(--status-warning)" />
          <span>正在流式加载高风险写入补丁提案...</span>
        </div>
      </section>
    );
  }

  const rootModifierClass = isReferenceRepo
    ? "pc-root--readonly"
    : effectiveStatus === "applied"
      ? "pc-root--applied"
      : activeError
        ? "pc-root--error"
        : effectiveStatus === "rejected"
          ? "pc-root--rejected"
          : "";

  const handleCopyDiff = async () => {
    if (!proposal.unified_diff) return;
    try {
      await navigator.clipboard?.writeText(proposal.unified_diff);
      setCopiedDiff(true);
      setTimeout(() => setCopiedDiff(false), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleRegenerate = (
    reason: PatchRegenerateParams["reason"]
  ) => {
    if (isReferenceRepo) return;
    const suggestion =
      reason === "file_conflict"
        ? `目标文件 ${proposal.target_path} 已变更（409 FILE_CONFLICT），请重新读取最新文件并基于最新内容重新生成补丁提案`
        : reason === "token_expired"
          ? `确认令牌已过期（${activeError?.code || "TOKEN_EXPIRED"}），请为 ${proposal.target_path} 重新生成新的 Unified Diff 提案与单次确认令牌`
          : `请为 ${proposal.target_path} 重新生成 Unified Diff 补丁提案`;

    onRegenerateProposal?.({
      repo_id: proposal.repo_id,
      target_path: proposal.target_path,
      reason,
      suggestion,
    });

    if (proposal.repo_id && proposal.target_path) {
      onAction?.({
        type: "request_patch_proposal",
        params: {
          workspace_repo_id: proposal.repo_id,
          target_path: proposal.target_path,
          suggestion,
        },
        humanFriendlyMessage: suggestion,
        timestamp: buildActionTimestamp(),
      });
    }
  };

  const handleOpenSource = () => {
    if (!proposal.repo_id || !proposal.target_path) return;
    onAction?.({
      type: "open_source",
      params: {
        repo_id: proposal.repo_id,
        file_path: proposal.target_path,
        start_line: parsedDiff.stats.firstChangedLine,
      },
      humanFriendlyMessage: `打开最新源码 ${proposal.target_path}:L${parsedDiff.stats.firstChangedLine}`,
      timestamp: buildActionTimestamp(),
    });
  };

  const handleJumpIde = () => {
    const repoId = effectiveResult?.repo_id || proposal.repo_id;
    const filePath = effectiveResult?.target_path || proposal.target_path;
    if (!repoId || !filePath) return;
    onAction?.({
      type: "jump_ide",
      params: {
        repo_id: repoId,
        file_path: filePath,
        line: parsedDiff.stats.firstChangedLine,
      },
      humanFriendlyMessage: `在 IDE 中查看 ${filePath}:L${parsedDiff.stats.firstChangedLine}`,
      timestamp: buildActionTimestamp(),
    });
  };

  const handleReject = () => {
    if (!gate.canReject || !proposal.proposal_id) return;
    setAcknowledged(false);
    setLocalError(null);
    setStatus("rejected");
    onReject?.(proposal.proposal_id);
    onAction?.({
      type: "reject_patch",
      params: {
        proposal_id: proposal.proposal_id,
      },
      humanFriendlyMessage: `取消补丁提案 ${proposal.proposal_id}`,
      timestamp: buildActionTimestamp(),
    });
  };

  const handleConfirm = async () => {
    if (!gate.canConfirm) return;
    if (!proposal.proposal_id || !proposal.confirm_token || !acknowledged) return;

    setStatus("submitting");
    setLocalError(null);

    const req: PatchConfirmRequest = {
      proposal_id: proposal.proposal_id,
      confirm_token: proposal.confirm_token,
      confirmed_by_user: true,
    };

    if (onConfirm) {
      try {
        const res = await onConfirm(req);
        onAction?.({
          type: "confirm_patch",
          params: {
            proposal_id: proposal.proposal_id,
            confirm_token: proposal.confirm_token,
          },
          humanFriendlyMessage: `确认写入 ${proposal.target_path || proposal.proposal_id}`,
          timestamp: buildActionTimestamp(),
        });
        if (res && res.applied) {
          setLocalResult(res);
          setStatus("applied");
        } else {
          setStatus("submitted");
        }
      } catch (err) {
        const env = normalizeErrorInput(err);
        setLocalError(env);
        setStatus("error");
      }
      return;
    }

    onAction?.({
      type: "confirm_patch",
      params: {
        proposal_id: proposal.proposal_id,
        confirm_token: proposal.confirm_token,
      },
      humanFriendlyMessage: `确认写入 ${proposal.target_path || proposal.proposal_id}`,
      timestamp: buildActionTimestamp(),
    });
    setStatus("submitted");
  };

  return (
    <section
      data-openui-component="PatchConfirmCard"
      data-patch-status={effectiveStatus}
      data-repo-role={isReferenceRepo ? "reference" : "workspace"}
      className={`pc-root ${rootModifierClass}`}
    >
      {/* 1. Header：门禁标题、仓库角色徽标、目标路径、基准 SHA 与倒计时 */}
      <header className="pc-header">
        <div className="pc-title-block">
          <div className="pc-title">
            {isReferenceRepo ? (
              <Lock size={14} color="var(--role-reference)" />
            ) : effectiveStatus === "applied" ? (
              <ShieldCheck size={14} color="var(--status-success)" />
            ) : (
              <ShieldAlert size={14} color="var(--status-warning)" />
            )}
            <span>高风险写入确认门禁</span>
            {isStreaming && (
              <span className="wb-badge wb-badge--muted">流式接收中...</span>
            )}
          </div>

          <div className="pc-target-row">
            {proposal.target_path && (
              <span
                data-testid="patch-target-path"
                className="pc-target-path mono"
                title={proposal.target_path}
              >
                <FileCode2 size={12} color="var(--accent-primary)" />
                {proposal.target_path}
              </span>
            )}
            {proposal.proposal_id && (
              <span className="wb-badge wb-badge--muted mono">
                {proposal.proposal_id}
              </span>
            )}
          </div>
        </div>

        <div className="pc-meta-badges">
          {isReferenceRepo ? (
            <span
              data-testid="patch-reference-readonly-badge"
              className="wb-badge wb-badge--reference"
            >
              <Lock size={11} />
              参考仓 · 严格只读
            </span>
          ) : (
            <span className="wb-badge wb-badge--workspace">
              <PencilLine size={11} />
              我的项目{proposal.repo_id ? ` · ${proposal.repo_id}` : ""}
            </span>
          )}

          {proposal.base_sha256 && (
            <span
              data-testid="patch-base-sha"
              className="wb-badge wb-badge--muted mono"
              title={`基准文件 SHA-256: ${proposal.base_sha256}`}
            >
              base:{proposal.base_sha256.slice(0, 8)}
            </span>
          )}

          {proposal.expires_at && !isReferenceRepo && effectiveStatus !== "applied" && (
            <span
              data-testid="patch-expiry-countdown"
              data-expired={expiry.expired ? "true" : "false"}
              className={`wb-badge mono ${
                expiry.expired
                  ? "wb-badge--danger"
                  : expiry.expiringSoon
                    ? "wb-badge--warning"
                    : "wb-badge--muted"
              }`}
              title={`令牌过期时间: ${proposal.expires_at}`}
            >
              <Clock size={11} />
              {expiry.expired ? "令牌已过期" : `剩余 ${expiry.formatted}`}
            </span>
          )}
        </div>
      </header>

      {/* 2. 参考仓严格只读阻断提示 */}
      {isReferenceRepo && (
        <div
          data-testid="patch-reference-readonly-banner"
          role="alert"
          className="pc-banner pc-banner--readonly"
        >
          <div className="pc-banner-head">
            <span className="pc-banner-title">
              <Lock size={14} />
              参考仓严格只读，禁止任何写入操作
            </span>
            <span className="wb-badge wb-badge--reference mono">
              403 REFERENCE_REPO_READONLY
            </span>
          </div>
          <div>
            检测到当前提案指向只读参考仓
            {proposal.repo_id ? `（${proposal.repo_id}）` : ""}
            。为保护学习对照基准，前端与后端 WriteGuard 均已禁用写入确认入口。
          </div>
          <div className="pc-banner-hint">
            恢复指引：请将目标仓库切换为 role=workspace 的「我的项目」后再生成改进补丁提案。
          </div>
        </div>
      )}

      {/* 3. 已原子落盘成功态 */}
      {effectiveStatus === "applied" && effectiveResult && (
        <div
          data-testid="patch-applied-banner"
          role="status"
          className="pc-banner pc-banner--success"
        >
          <div className="pc-banner-head">
            <span className="pc-banner-title">
              <CheckCircle2 size={14} />
              补丁已通过 WriteGuard 校验并原子落盘
            </span>
            <span className="wb-badge wb-badge--success mono">
              new_sha256:{effectiveResult.new_sha256.slice(0, 8)}
            </span>
          </div>
          <div>
            目标文件 <code className="mono">{effectiveResult.target_path}</code>{" "}
            已更新，单次确认令牌已立即销毁。
            {effectiveResult.trace_id && (
              <span className="mono" style={{ marginLeft: 6, opacity: 0.85 }}>
                trace: {effectiveResult.trace_id}
              </span>
            )}
          </div>
          <div className="pc-banner-actions">
            <button
              type="button"
              data-testid="patch-jump-ide-btn"
              className="wb-btn wb-btn--primary"
              onClick={handleJumpIde}
            >
              <ExternalLink size={12} />
              在 IDE 中查看
            </button>
            <button
              type="button"
              data-testid="patch-view-source-btn"
              className="wb-btn"
              onClick={handleOpenSource}
            >
              <FileCode2 size={12} />
              刷新源码视图
            </button>
          </div>
        </div>
      )}

      {/* 4. OpenUI 动作已派发态（无本地 onConfirm 时防重放） */}
      {effectiveStatus === "submitted" && !effectiveResult && (
        <div
          data-testid="patch-submitted-banner"
          role="status"
          className="pc-banner pc-banner--success"
        >
          <div className="pc-banner-head">
            <span className="pc-banner-title">
              <ShieldCheck size={14} />
              已提交显式确认写入指令
            </span>
            <span className="wb-badge wb-badge--success mono">confirmed_by_user=true</span>
          </div>
          <div className="pc-banner-hint">
            已将 <code className="mono">{proposal.proposal_id}</code> 与单次 confirm_token 提交至 WriteGuard，按钮已锁定以防重复消费。
          </div>
        </div>
      )}

      {/* 5. 已取消/拒绝态 */}
      {effectiveStatus === "rejected" && (
        <div
          data-testid="patch-rejected-banner"
          role="status"
          className="pc-banner pc-banner--neutral"
        >
          <div className="pc-banner-head">
            <span className="pc-banner-title">
              <XCircle size={14} />
              已取消本次补丁提案（未修改任何本地文件）
            </span>
            {proposal.proposal_id && (
              <span className="wb-badge wb-badge--muted mono">{proposal.proposal_id}</span>
            )}
          </div>
          <div className="pc-banner-hint">
            未向 WriteGuard 发送落盘请求。如后续仍需应用改动，可重新生成最新 Diff 提案。
          </div>
          {!isReferenceRepo && (
            <div className="pc-banner-actions">
              <button
                type="button"
                data-testid="patch-retry-propose-btn"
                className="wb-btn"
                onClick={() => handleRegenerate("rejected")}
              >
                <RefreshCw size={12} />
                重新生成 Diff 提案
              </button>
            </div>
          )}
        </div>
      )}

      {/* 6. 错误回显与恢复指引（TOKEN_EXPIRED / CONFIRM_TOKEN_INVALID / 409 FILE_CONFLICT） */}
      {!isReferenceRepo && activeError && (
        <div
          data-testid="patch-error-banner"
          data-error-kind={activeError.kind}
          data-error-code={activeError.code}
          role="alert"
          className={`pc-banner ${
            activeError.kind === "file_conflict"
              ? "pc-banner--conflict"
              : "pc-banner--danger"
          }`}
        >
          <div className="pc-banner-head">
            <span className="pc-banner-title">
              {activeError.kind === "file_conflict" ? (
                <FileWarning size={14} />
              ) : (
                <AlertTriangle size={14} />
              )}
              {activeError.title}
            </span>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <span className="wb-badge wb-badge--danger mono">
                {activeError.httpStatus ? `${activeError.httpStatus} ` : ""}
                {activeError.code}
              </span>
              {activeError.traceId && (
                <span className="wb-badge wb-badge--muted mono">
                  {activeError.traceId}
                </span>
              )}
            </div>
          </div>

          <div>{activeError.message}</div>

          {activeError.kind === "file_conflict" && (
            <div className="pc-sha-compare mono">
              <span>
                预期 SHA-256:{" "}
                <strong>
                  {(activeError.expectedSha256 || proposal.base_sha256 || "unknown").slice(
                    0,
                    12
                  )}
                </strong>
              </span>
              {activeError.currentSha256 && (
                <span>
                  当前磁盘 SHA-256:{" "}
                  <strong>{activeError.currentSha256.slice(0, 12)}</strong>
                </span>
              )}
            </div>
          )}

          <div className="pc-banner-hint">恢复指引：{activeError.hint}</div>

          <div className="pc-banner-actions">
            {activeError.kind === "file_conflict" ? (
              <>
                <button
                  type="button"
                  data-testid="patch-reload-propose-btn"
                  className="wb-btn wb-btn--warning"
                  onClick={() => handleRegenerate("file_conflict")}
                >
                  <RefreshCw size={12} />
                  重新读取最新文件并生成 Diff
                </button>
                <button
                  type="button"
                  data-testid="patch-open-source-btn"
                  className="wb-btn"
                  onClick={handleOpenSource}
                >
                  <FileCode2 size={12} />
                  查看最新源码
                </button>
              </>
            ) : activeError.canRegenerate ? (
              <button
                type="button"
                data-testid="patch-retry-propose-btn"
                className="wb-btn wb-btn--warning"
                onClick={() =>
                  handleRegenerate(
                    activeError.kind === "token_expired" ? "token_expired" : "error"
                  )
                }
              >
                <RefreshCw size={12} />
                重新生成 Diff 提案
              </button>
            ) : null}
          </div>
        </div>
      )}

      {/* 7. 风险等级、影响文件与风险摘要 */}
      <div
        data-testid="patch-risk-summary"
        className={`pc-risk-card pc-risk-card--${risk.level}`}
      >
        <div className="pc-risk-top">
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span
              data-testid="patch-risk-level"
              data-risk-level={risk.level}
              className={`wb-badge ${
                risk.level === "high"
                  ? "wb-badge--danger"
                  : risk.level === "medium"
                    ? "wb-badge--warning"
                    : "wb-badge--success"
              }`}
            >
              <AlertTriangle size={11} />
              风险等级：{risk.label}
            </span>
            {parsedDiff.stats.isNewFile && (
              <span className="wb-badge wb-badge--workspace">新建文件</span>
            )}
            {parsedDiff.stats.isDeleteFile && (
              <span className="wb-badge wb-badge--danger">删除文件</span>
            )}
          </div>

          <div data-testid="patch-impact-summary" className="pc-impact-stats mono">
            <span className="pc-stat-add">+{parsedDiff.stats.additions}</span>
            <span className="pc-stat-del">-{parsedDiff.stats.deletions}</span>
            <span className="pc-stat-muted">
              {parsedDiff.stats.hunkCount} 处变更块 · {risk.affectedFiles.length} 个文件
            </span>
          </div>
        </div>

        {risk.affectedFiles.length > 0 && (
          <div className="pc-files-row">
            <span>影响文件：</span>
            {risk.affectedFiles.map((file) => (
              <code key={file} className="mono" style={{ color: "var(--text-primary)" }}>
                {file}
              </code>
            ))}
          </div>
        )}

        {proposal.risk_summary && (
          <div className="pc-risk-text">
            <strong>风险摘要：</strong>
            {proposal.risk_summary}
          </div>
        )}

        {risk.reasons.length > 0 && (
          <div className="pc-risk-reasons">
            {risk.reasons.map((reason, idx) => (
              <span key={`${reason}-${idx}`} className="pc-risk-chip">
                {reason}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 8. Unified Diff 增删行着色预览 */}
      {parsedDiff.lines.length > 0 && (
        <div data-testid="patch-diff-preview" className="pc-diff-box">
          <div className="pc-diff-toolbar">
            <span className="mono">
              Unified Diff · {proposal.target_path || risk.affectedFiles[0] || "patch"}
            </span>
            <div className="pc-diff-tools">
              <button
                type="button"
                className="wb-btn"
                style={{ padding: "2px 7px", fontSize: 11 }}
                onClick={() => void handleCopyDiff()}
              >
                <Copy size={11} />
                {copiedDiff ? "已复制" : "复制 Diff"}
              </button>
              <button
                type="button"
                className="wb-btn"
                style={{ padding: "2px 7px", fontSize: 11 }}
                onClick={() => setExpandedDiff((v) => !v)}
              >
                {expandedDiff ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
                {expandedDiff ? "收起" : "展开"}
              </button>
            </div>
          </div>

          <div
            className={`pc-diff-scroll${expandedDiff ? " pc-diff-scroll--expanded" : ""}`}
            role="region"
            aria-label="Unified Diff 预览"
          >
            {parsedDiff.lines.map((line) => (
              <div
                key={line.index}
                data-diff-line-type={line.type}
                className={`pc-diff-line pc-diff-line--${line.type}`}
              >
                <span className="pc-diff-lineno">
                  {line.oldLine !== null ? line.oldLine : ""}
                </span>
                <span className="pc-diff-lineno">
                  {line.newLine !== null ? line.newLine : ""}
                </span>
                <span className="pc-diff-prefix">
                  {line.type === "add"
                    ? "+"
                    : line.type === "del"
                      ? "-"
                      : line.type === "hunk"
                        ? "@@"
                        : line.type === "meta"
                          ? "·"
                          : " "}
                </span>
                <span className="pc-diff-code">
                  {line.type === "hunk" || line.type === "meta"
                    ? line.raw
                    : line.content || " "}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 9. 二次显式确认勾选门禁（仅 workspace 非只读且未终结时呈现） */}
      {!isReferenceRepo && !isTerminal && (
        <div
          className={`pc-gate-box${acknowledged ? " pc-gate-box--checked" : ""}`}
        >
          <label
            data-testid="patch-ack-label"
            className={`pc-ack-label${!gate.canCheckAck ? " pc-ack-label--disabled" : ""}`}
          >
            <input
              type="checkbox"
              data-testid="patch-ack-checkbox"
              className="pc-ack-checkbox"
              checked={acknowledged}
              disabled={!gate.canCheckAck}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            <span>
              我已审阅上述 Unified Diff 与风险摘要，确认仅向我的项目写入{" "}
              <code className="mono">{proposal.target_path || "目标文件"}</code>
            </span>
          </label>
          {!acknowledged && gate.blockReason === "CONFIRMATION_REQUIRED" && (
            <div data-testid="patch-gate-hint" className="pc-gate-hint">
              二次确认门禁：请先勾选上方确认框，再点击「确认写入」执行原子落盘。
            </div>
          )}
        </div>
      )}

      {/* 10. 操作按钮栏（参考仓不提供写入确认按钮） */}
      {!isReferenceRepo && !isTerminal && (
        <footer className="pc-footer">
          <span className="pc-footer-meta">
            单次令牌校验 + SHA-256 冲突检测后原子落盘
          </span>
          <div className="pc-footer-actions">
            <button
              type="button"
              data-testid="patch-reject-btn"
              className="wb-btn"
              disabled={!gate.canReject}
              onClick={handleReject}
            >
              <X size={13} />
              取消/放弃提案
            </button>
            <button
              type="button"
              data-testid="patch-confirm-btn"
              className="wb-btn wb-btn--warning"
              disabled={!gate.canConfirm}
              onClick={() => void handleConfirm()}
            >
              {effectiveStatus === "submitting" ? (
                <>
                  <Loader2 size={13} className="pc-spin" />
                  正在原子落盘...
                </>
              ) : (
                <>
                  <Check size={13} />
                  确认写入 {proposal.target_path || "目标文件"}
                </>
              )}
            </button>
          </div>
        </footer>
      )}
    </section>
  );
}
