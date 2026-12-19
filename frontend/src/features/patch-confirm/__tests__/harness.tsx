import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../styles/tokens.css";
import "../../../styles/base.css";
import "../../../styles/workbench.css";
import "../patchConfirm.css";
import type {
  ErrorEnvelope,
  PatchConfirmRequest,
  PatchConfirmResponse,
  PatchProposal,
} from "../../../contracts/types";
import { MOCK_PATCH_PROPOSAL } from "../../../mocks/fixtures";
import { OpenUIRenderer, codeGuideLibrary, type OpenUIAction } from "../../../openui";
import { PatchConfirmCard } from "../PatchConfirmCard";

declare global {
  interface Window {
    __F23_FIXTURE__?: PatchProposal;
  }
}

type ScenarioKey =
  | "active_confirm"
  | "active_reject"
  | "reference_readonly"
  | "local_expired"
  | "server_token_invalid"
  | "server_file_conflict"
  | "openui_renderer";

function makeFutureIso(minutes = 15): string {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

function makePastIso(minutes = 5): string {
  return new Date(Date.now() - minutes * 60 * 1000).toISOString();
}

function HarnessApp() {
  const baseFixture = window.__F23_FIXTURE__ ?? MOCK_PATCH_PROPOSAL;
  const [scenario, setScenario] = useState<ScenarioKey>("active_confirm");
  const [actions, setActions] = useState<OpenUIAction[]>([]);
  const [confirmCalls, setConfirmCalls] = useState<PatchConfirmRequest[]>([]);
  const [rejectCalls, setRejectCalls] = useState<string[]>([]);

  const proposals = useMemo(() => {
    const active: PatchProposal = {
      ...baseFixture,
      proposal_id: "prop_f23_active_01",
      confirm_token: "cfm_f23_active_token_01",
      expires_at: makeFutureIso(15),
    };
    const rejectable: PatchProposal = {
      ...baseFixture,
      proposal_id: "prop_f23_reject_02",
      confirm_token: "cfm_f23_reject_token_02",
      expires_at: makeFutureIso(15),
    };
    const reference: PatchProposal = {
      ...baseFixture,
      proposal_id: "prop_f23_ref_03",
      repo_id: "repo_ref_01",
      target_path: "langgraph/pregel/loop.py",
      confirm_token: "cfm_f23_ref_token_03",
      expires_at: makeFutureIso(15),
    };
    const expired: PatchProposal = {
      ...baseFixture,
      proposal_id: "prop_f23_expired_04",
      confirm_token: "cfm_f23_expired_token_04",
      expires_at: makePastIso(5),
    };
    const tokenInvalid: PatchProposal = {
      ...baseFixture,
      proposal_id: "prop_f23_token_invalid_05",
      confirm_token: "cfm_f23_consumed_token_05",
      expires_at: makeFutureIso(15),
    };
    const conflict: PatchProposal = {
      ...baseFixture,
      proposal_id: "prop_f23_conflict_06",
      confirm_token: "cfm_f23_conflict_token_06",
      expires_at: makeFutureIso(15),
    };
    const openui: PatchProposal = {
      ...baseFixture,
      proposal_id: "prop_f23_openui_07",
      confirm_token: "cfm_f23_openui_token_07",
      expires_at: makeFutureIso(15),
    };
    return { active, rejectable, reference, expired, tokenInvalid, conflict, openui };
  }, [baseFixture]);

  const handleAction = (act: OpenUIAction) => {
    setActions((prev) => [act, ...prev]);
  };

  const resetLogsAndSwitch = (next: ScenarioKey) => {
    setScenario(next);
    setActions([]);
    setConfirmCalls([]);
    setRejectCalls([]);
  };

  const handleConfirm = async (req: PatchConfirmRequest): Promise<PatchConfirmResponse> => {
    setConfirmCalls((prev) => [...prev, req]);
    await new Promise((r) => setTimeout(r, 60));

    if (scenario === "server_token_invalid") {
      const env: ErrorEnvelope = {
        error: {
          code: "CONFIRM_TOKEN_INVALID",
          message: "确认令牌已过期或已被消费，WriteGuard 已拒绝重复落盘。",
          hint: "请点击「重新生成 Diff 提案」获取新的 15 分钟单次确认令牌。",
          trace_id: "tr_f23_token_invalid",
        },
      };
      throw env;
    }

    if (scenario === "server_file_conflict") {
      const env: ErrorEnvelope = {
        error: {
          code: "FILE_CONFLICT",
          message: "目标文件在预览后已被外部修改（SHA-256 哈希不一致），禁止静默覆盖。",
          hint: "请重新读取最新文件并基于最新内容重新生成 Diff 提案。",
          trace_id: "tr_f23_conflict_409",
          details: {
            expected_sha256: baseFixture.base_sha256,
            current_sha256: "9999999999999999999999999999999999999999999999999999999999999999",
          },
        },
      };
      throw env;
    }

    return {
      applied: true,
      repo_id: baseFixture.repo_id,
      target_path: baseFixture.target_path,
      new_sha256: "1234abcd5678ef901234abcd5678ef901234abcd5678ef901234abcd5678ef90",
      trace_id: "tr_f23_applied_01",
    };
  };

  const openuiScript = [
    `root = WorkspaceResponse("OpenUI 写入门禁验收", "通过 OpenUIRenderer 渲染 PatchConfirmCard 并校验二次确认门禁。", [p1])`,
    `p1 = PatchConfirmCard(${JSON.stringify(proposals.openui)})`,
  ].join("\n");

  return (
    <main style={{ maxWidth: 960, margin: "0 auto", padding: 18, display: "grid", gap: 14 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {(
          [
            ["active_confirm", "Active Confirm"],
            ["active_reject", "Reject Proposal"],
            ["reference_readonly", "Reference Readonly"],
            ["local_expired", "Local Expired"],
            ["server_token_invalid", "403 Token Invalid"],
            ["server_file_conflict", "409 File Conflict"],
            ["openui_renderer", "OpenUIRenderer"],
          ] as Array<[ScenarioKey, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            data-testid={`harness-scenario-${key}`}
            className={`wb-btn ${scenario === key ? "wb-btn--primary" : ""}`}
            onClick={() => resetLogsAndSwitch(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {scenario === "openui_renderer" ? (
        <div data-testid="harness-openui-box">
          <OpenUIRenderer
            response={openuiScript}
            library={codeGuideLibrary}
            isStreaming={false}
            onAction={handleAction}
          />
        </div>
      ) : (
        <PatchConfirmCard
          data={
            scenario === "active_confirm"
              ? proposals.active
              : scenario === "active_reject"
                ? proposals.rejectable
                : scenario === "reference_readonly"
                  ? proposals.reference
                  : scenario === "local_expired"
                    ? proposals.expired
                    : scenario === "server_token_invalid"
                      ? proposals.tokenInvalid
                      : proposals.conflict
          }
          repoRole={scenario === "reference_readonly" ? "reference" : "workspace"}
          onConfirm={handleConfirm}
          onReject={(id) => setRejectCalls((prev) => [...prev, id])}
          onAction={handleAction}
        />
      )}

      <section data-testid="harness-telemetry" className="wb-panel" style={{ padding: 10, display: "grid", gap: 8 }}>
        <div data-testid="harness-confirm-calls" className="mono" style={{ fontSize: 11 }}>
          confirmCalls={JSON.stringify(confirmCalls)}
        </div>
        <div data-testid="harness-reject-calls" className="mono" style={{ fontSize: 11 }}>
          rejectCalls={JSON.stringify(rejectCalls)}
        </div>
        <div style={{ display: "grid", gap: 4 }}>
          {actions.map((act, idx) => (
            <div
              key={`${act.type}-${idx}`}
              data-testid={`harness-action-${act.type}`}
              className="mono"
              style={{ fontSize: 11 }}
            >
              {act.type}: {JSON.stringify(act.params)}
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HarnessApp />
  </StrictMode>
);
