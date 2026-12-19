import { useMemo, useState } from "react";
import { Check, Copy, Terminal, Wrench } from "lucide-react";
import {
  buildPyCharmExternalToolConfig,
  buildVsCodeTaskConfig,
  copyTextToClipboard,
  type JumpEditor,
} from "./ideBridgeUtils";

export interface IdeSetupGuideProps {
  apiBaseUrl: string;
  initialTab?: JumpEditor;
  onCopySuccess?: (editor: JumpEditor, content: string) => void;
}

export function IdeSetupGuide({
  apiBaseUrl,
  initialTab = "pycharm",
  onCopySuccess,
}: IdeSetupGuideProps) {
  const [activeTab, setActiveTab] = useState<JumpEditor>(initialTab);
  const [copied, setCopied] = useState(false);

  const pycharmConfig = useMemo(
    () => buildPyCharmExternalToolConfig(apiBaseUrl),
    [apiBaseUrl]
  );
  const vscodeConfig = useMemo(() => buildVsCodeTaskConfig(apiBaseUrl), [apiBaseUrl]);

  const handleCopy = async (content: string) => {
    const res = await copyTextToClipboard(content);
    if (res.ok) {
      setCopied(true);
      onCopySuccess?.(activeTab, content);
      window.setTimeout(() => setCopied(false), 2200);
    }
  };

  return (
    <div data-testid="ide-setup-guide" style={{ display: "grid", gap: 10 }}>
      <div className="ide-jump-actions__row">
        <div className="ide-editor-switch" role="tablist" aria-label="IDE 配置指南切换">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "pycharm"}
            data-testid="ide-setup-tab-pycharm"
            className={`ide-editor-btn${activeTab === "pycharm" ? " ide-editor-btn--active" : ""}`}
            onClick={() => {
              setActiveTab("pycharm");
              setCopied(false);
            }}
          >
            <Wrench size={11} />
            PyCharm External Tool
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "vscode"}
            data-testid="ide-setup-tab-vscode"
            className={`ide-editor-btn${activeTab === "vscode" ? " ide-editor-btn--active" : ""}`}
            onClick={() => {
              setActiveTab("vscode");
              setCopied(false);
            }}
          >
            <Terminal size={11} />
            VS Code 任务配置
          </button>
        </div>

        <button
          type="button"
          data-testid="ide-setup-copy-btn"
          className="wb-btn wb-btn--primary"
          style={{ padding: "3px 9px", fontSize: 11 }}
          onClick={() =>
            void handleCopy(
              activeTab === "pycharm" ? pycharmConfig.arguments : vscodeConfig.json
            )
          }
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          <span>{copied ? "已复制配置" : activeTab === "pycharm" ? "复制 Arguments" : "复制 tasks.json"}</span>
        </button>
      </div>

      {activeTab === "pycharm" ? (
        <div data-testid="ide-setup-panel-pycharm" className="ide-card">
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-primary)" }}>
            PyCharm External Tool 配置示例（POST /api/ide/context）
          </div>
          <ol className="ide-setup-steps">
            {pycharmConfig.steps.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ol>

          <div className="ide-setup-kv">
            <div className="ide-setup-kv__row">
              <span className="ide-setup-kv__label">Program</span>
              <pre className="ide-setup-code">{pycharmConfig.program}</pre>
            </div>
            <div className="ide-setup-kv__row">
              <span className="ide-setup-kv__label">Arguments</span>
              <pre data-testid="ide-setup-pycharm-args" className="ide-setup-code">
                {pycharmConfig.arguments}
              </pre>
            </div>
            <div className="ide-setup-kv__row">
              <span className="ide-setup-kv__label">Working directory</span>
              <pre className="ide-setup-code">{pycharmConfig.workingDirectory}</pre>
            </div>
          </div>

          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            提示：如需使用 <code className="mono">charm --line</code> CLI 反向跳回 PyCharm，请先在 PyCharm
            中执行 Tools → Create Command-line Launcher。
          </div>
        </div>
      ) : (
        <div data-testid="ide-setup-panel-vscode" className="ide-card">
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-primary)" }}>
            VS Code 任务配置示例（{vscodeConfig.fileName}）
          </div>
          <ol className="ide-setup-steps">
            {vscodeConfig.steps.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ol>

          <pre data-testid="ide-setup-vscode-json" className="ide-setup-code">
            {vscodeConfig.json}
          </pre>

          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            快捷键绑定提示：{vscodeConfig.keybindingHint}
          </div>
        </div>
      )}
    </div>
  );
}
