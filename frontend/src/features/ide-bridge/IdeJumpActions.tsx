import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { apiClient } from "../../api";
import type { IdeJumpResponse } from "../../contracts/types";
import {
  buildIdeJumpLocally,
  copyTextToClipboard,
  formatIdeLineRange,
  sanitizeLineNumber,
  validateRelativeFilePath,
  type JumpEditor,
} from "./ideBridgeUtils";

export interface IdeJumpActionsProps {
  repoId: string;
  repoRootPath?: string;
  filePath: string;
  line: number;
  endLine?: number | null;
  initialEditor?: JumpEditor;
  initialJump?: IdeJumpResponse | null;
  requestJump?: (
    repoId: string,
    filePath: string,
    line: number,
    editor: JumpEditor
  ) => Promise<IdeJumpResponse>;
  onJumpGenerated?: (jump: IdeJumpResponse) => void;
  onOpenUri?: (uri: string, jump: IdeJumpResponse) => void;
  onCopySuccess?: (kind: "cli" | "uri", text: string) => void;
  compact?: boolean;
}

export function IdeJumpActions({
  repoId,
  repoRootPath,
  filePath,
  line,
  endLine,
  initialEditor = "vscode",
  initialJump = null,
  requestJump,
  onJumpGenerated,
  onOpenUri,
  onCopySuccess,
  compact = false,
}: IdeJumpActionsProps) {
  const safeLine = sanitizeLineNumber(line);
  const pathCheck = useMemo(() => validateRelativeFilePath(filePath), [filePath]);

  const [editor, setEditor] = useState<JumpEditor>(initialJump?.editor ?? initialEditor);
  const [jump, setJump] = useState<IdeJumpResponse | null>(() => {
    if (initialJump) return initialJump;
    if (pathCheck.valid && repoRootPath) {
      return buildIdeJumpLocally({ root_path: repoRootPath }, filePath, safeLine, initialEditor);
    }
    return null;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKind, setCopiedKind] = useState<"cli" | "uri" | null>(null);
  const [copiedError, setCopiedError] = useState<string | null>(null);

  const fetchJumpForEditor = useCallback(
    async (targetEditor: JumpEditor) => {
      if (!pathCheck.valid) {
        setError(pathCheck.reason ?? "文件路径非法");
        setJump(null);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const caller = requestJump ?? apiClient.getIdeJump;
        const result = await caller(repoId, filePath, safeLine, targetEditor);
        setJump(result);
        onJumpGenerated?.(result);
      } catch (err) {
        if (repoRootPath) {
          const fallback = buildIdeJumpLocally(
            { root_path: repoRootPath },
            filePath,
            safeLine,
            targetEditor
          );
          setJump(fallback);
          onJumpGenerated?.(fallback);
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setLoading(false);
      }
    },
    [filePath, onJumpGenerated, pathCheck.reason, pathCheck.valid, repoId, repoRootPath, requestJump, safeLine]
  );

  // 目标文件、行号或编辑器变化时刷新精确跳转 URI/CLI
  useEffect(() => {
    if (!pathCheck.valid) {
      setError(pathCheck.reason ?? "文件路径非法");
      setJump(null);
      return;
    }
    // 先立即计算本地预览避免闪烁，再异步对齐后端 /api/ide/jump
    if (repoRootPath) {
      setJump(buildIdeJumpLocally({ root_path: repoRootPath }, filePath, safeLine, editor));
    }
    void fetchJumpForEditor(editor);
  }, [editor, fetchJumpForEditor, filePath, pathCheck.reason, pathCheck.valid, repoRootPath, safeLine]);

  const handleSelectEditor = (nextEditor: JumpEditor) => {
    setEditor(nextEditor);
    setCopiedKind(null);
    setCopiedError(null);
  };

  const handleCopy = async (kind: "cli" | "uri") => {
    if (!jump) return;
    const text = kind === "cli" ? jump.cli_command : jump.uri;
    const res = await copyTextToClipboard(text);
    if (res.ok) {
      setCopiedKind(kind);
      setCopiedError(null);
      onCopySuccess?.(kind, text);
      window.setTimeout(() => {
        setCopiedKind((prev) => (prev === kind ? null : prev));
      }, 2400);
    } else {
      setCopiedError(res.error ?? "复制失败，请手动选中命令复制。");
    }
  };

  const handleOpenUriClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!jump) {
      e.preventDefault();
      return;
    }
    if (onOpenUri) {
      e.preventDefault();
      onOpenUri(jump.uri, jump);
    }
  };

  return (
    <div
      data-testid="ide-jump-actions"
      data-editor={editor}
      className="ide-jump-actions"
    >
      <div className="ide-jump-actions__row">
        <div className="ide-editor-switch" role="group" aria-label="选择目标 IDE">
          <button
            type="button"
            data-testid="ide-editor-vscode"
            aria-pressed={editor === "vscode"}
            className={`ide-editor-btn${editor === "vscode" ? " ide-editor-btn--active" : ""}`}
            onClick={() => handleSelectEditor("vscode")}
          >
            VS Code
          </button>
          <button
            type="button"
            data-testid="ide-editor-pycharm"
            aria-pressed={editor === "pycharm"}
            className={`ide-editor-btn${editor === "pycharm" ? " ide-editor-btn--active" : ""}`}
            onClick={() => handleSelectEditor("pycharm")}
          >
            PyCharm
          </button>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span
            data-testid="ide-jump-target-label"
            className="wb-badge wb-badge--muted mono"
            style={{ fontSize: 10.5 }}
          >
            {filePath}:{formatIdeLineRange(safeLine, endLine)}
          </span>
          <button
            type="button"
            data-testid="ide-jump-refresh-btn"
            className="wb-icon-btn"
            disabled={loading || !pathCheck.valid}
            onClick={() => void fetchJumpForEditor(editor)}
            title="重新调用 /api/ide/jump 生成精确跳转指令"
            aria-label="刷新 IDE 跳转指令"
          >
            <RefreshCw size={11} />
          </button>
        </div>
      </div>

      {error && (
        <div
          data-testid="ide-jump-error"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 8px",
            borderRadius: "var(--radius-xs)",
            background: "var(--status-danger-bg)",
            border: "1px solid var(--status-danger-border)",
            color: "#fca5a5",
            fontSize: 11.5,
          }}
        >
          <AlertTriangle size={12} />
          <span>{error}</span>
        </div>
      )}

      {jump && (
        <>
          <div className="ide-command-box">
            <div className="ide-command-box__header">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <Terminal size={11} color="var(--accent-primary)" />
                CLI 命令（{editor === "vscode" ? "code -g" : "charm --line"}）
              </span>
              <button
                type="button"
                data-testid="ide-copy-cli-btn"
                className="wb-btn wb-btn--primary"
                style={{ padding: "2px 8px", fontSize: 11 }}
                onClick={() => void handleCopy("cli")}
              >
                {copiedKind === "cli" ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedKind === "cli" ? "已复制命令" : "一键复制命令"}</span>
              </button>
            </div>
            <code data-testid="ide-jump-cli-text" className="ide-command-box__code">
              {jump.cli_command}
            </code>
          </div>

          {!compact && (
            <div className="ide-command-box">
              <div className="ide-command-box__header">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <ExternalLink size={11} color="var(--accent-primary)" />
                  精确行号 URI（{editor === "vscode" ? "vscode://" : "pycharm://"}）
                </span>
                <div style={{ display: "inline-flex", gap: 5 }}>
                  <button
                    type="button"
                    data-testid="ide-copy-uri-btn"
                    className="wb-btn"
                    style={{ padding: "2px 7px", fontSize: 11 }}
                    onClick={() => void handleCopy("uri")}
                  >
                    {copiedKind === "uri" ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedKind === "uri" ? "已复制 URI" : "复制 URI"}</span>
                  </button>
                  <a
                    data-testid="ide-open-uri-btn"
                    href={jump.uri}
                    onClick={handleOpenUriClick}
                    className="wb-btn wb-btn--primary"
                    style={{ padding: "2px 8px", fontSize: 11, textDecoration: "none" }}
                  >
                    <ExternalLink size={11} />
                    <span>在 {editor === "vscode" ? "VS Code" : "PyCharm"} 打开</span>
                  </a>
                </div>
              </div>
              <code data-testid="ide-jump-uri-text" className="ide-command-box__code">
                {jump.uri}
              </code>
            </div>
          )}

          {(copiedKind || copiedError) && (
            <div
              data-testid="ide-copy-feedback"
              className="ide-copy-feedback"
              style={copiedError ? { color: "#fca5a5" } : undefined}
            >
              {copiedError ? (
                <>
                  <AlertTriangle size={11} />
                  <span>{copiedError}</span>
                </>
              ) : (
                <>
                  <Check size={11} />
                  <span>
                    已复制 {copiedKind === "cli" ? "CLI 命令" : "精确跳转 URI"} 到剪贴板
                  </span>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
