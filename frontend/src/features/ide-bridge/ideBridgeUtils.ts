import type {
  IdeContextEvent,
  IdeEditor,
  IdeJumpResponse,
  RepoInfo,
} from "../../contracts/types";

export type JumpEditor = "vscode" | "pycharm";

export type IdeBridgeConnectionState = "connected" | "idle" | "error";

export interface IdeJumpTarget {
  repo_id: string;
  file_path: string;
  line: number;
  end_line?: number | null;
}

export interface PathValidationResult {
  valid: boolean;
  code?: "INVALID_ARGUMENT" | "PATH_OUT_OF_BOUNDS" | "SENSITIVE_FILE_BLOCKED";
  reason?: string;
}

export interface CopyResult {
  ok: boolean;
  method: "clipboard" | "execCommand" | "none";
  text: string;
  error?: string;
}

export interface PyCharmExternalToolConfig {
  program: string;
  arguments: string;
  workingDirectory: string;
  curlCommand: string;
  steps: string[];
}

export interface VsCodeTaskConfig {
  fileName: string;
  json: string;
  keybindingHint: string;
  steps: string[];
}

export const IDE_CONTEXT_CUSTOM_EVENT = "code-assisant:ide-context";

const SENSITIVE_FILE_PATTERNS = [
  /(^|\/)\.env(\.|$)/i,
  /\.pem$/i,
  /\.key$/i,
  /(^|\/)id_rsa(\.|$)/i,
  /credentials/i,
];

export function sanitizeLineNumber(line: number | undefined | null): number {
  if (typeof line !== "number" || !Number.isFinite(line)) {
    return 1;
  }
  const normalized = Math.floor(line);
  return normalized >= 1 ? normalized : 1;
}

export function validateRelativeFilePath(filePath: string): PathValidationResult {
  const trimmed = filePath.trim();
  if (!trimmed) {
    return {
      valid: false,
      code: "INVALID_ARGUMENT",
      reason: "文件路径不能为空。",
    };
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[a-zA-Z]:/.test(trimmed)) {
    return {
      valid: false,
      code: "PATH_OUT_OF_BOUNDS",
      reason: "必须提供仓库内相对路径，禁止绝对路径。",
    };
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.some((seg) => seg === "..")) {
    return {
      valid: false,
      code: "PATH_OUT_OF_BOUNDS",
      reason: "路径包含越界片段（..），已被前端安全拦截。",
    };
  }
  const normalized = trimmed.replace(/\\/g, "/");
  if (SENSITIVE_FILE_PATTERNS.some((re) => re.test(normalized))) {
    return {
      valid: false,
      code: "SENSITIVE_FILE_BLOCKED",
      reason: "检测到敏感文件模式（.env / 私钥 / 凭据），禁止跳转或泄露。",
    };
  }
  return { valid: true };
}

export function joinRepoPath(rootPath: string, relativePath: string): string {
  const cleanRoot = rootPath.replace(/\/+$/, "");
  const cleanRel = relativePath.replace(/^\/+/, "");
  return cleanRoot ? `${cleanRoot}/${cleanRel}` : cleanRel;
}

export function buildIdeJumpLocally(
  repo: Pick<RepoInfo, "root_path">,
  relativePath: string,
  line: number,
  editor: JumpEditor
): IdeJumpResponse {
  const safeLine = sanitizeLineNumber(line);
  const absPath = joinRepoPath(repo.root_path, relativePath);

  if (editor === "pycharm") {
    return {
      editor: "pycharm",
      uri: `pycharm://open?file=${encodeURIComponent(absPath)}&line=${safeLine}`,
      cli_command: `charm --line ${safeLine} "${absPath}"`,
    };
  }

  return {
    editor: "vscode",
    uri: `vscode://file/${absPath.replace(/^\/+/, "")}:${safeLine}:1`,
    cli_command: `code -g "${absPath}:${safeLine}"`,
  };
}

export function getIdeContextFingerprint(evt: IdeContextEvent | null | undefined): string | null {
  if (!evt) return null;
  if (evt.event_id && evt.event_id.trim()) {
    return evt.event_id.trim();
  }
  return [
    evt.repo_id,
    evt.relative_path,
    String(evt.line),
    evt.end_line != null ? String(evt.end_line) : "",
    evt.received_at ?? "",
  ].join("::");
}

export function isNewIdeContextEvent(
  incoming: IdeContextEvent | null | undefined,
  lastSeenId: string | null
): boolean {
  const fp = getIdeContextFingerprint(incoming);
  if (!fp) return false;
  return fp !== lastSeenId;
}

export function formatIdeLineRange(line: number, endLine?: number | null): string {
  const safeStart = sanitizeLineNumber(line);
  if (typeof endLine === "number" && Number.isFinite(endLine) && endLine > safeStart) {
    return `L${safeStart}-L${Math.floor(endLine)}`;
  }
  return `L${safeStart}`;
}

export function formatEditorLabel(editor: IdeEditor): string {
  if (editor === "vscode") return "VS Code";
  if (editor === "pycharm") return "PyCharm";
  return "External IDE";
}

export function buildGuidePromptFromIdeContext(
  evt: IdeContextEvent,
  repoName?: string
): string {
  const range = formatIdeLineRange(evt.line, evt.end_line);
  const repoLabel = repoName ? `${repoName} 中的 ` : "";
  const snippet = evt.selection?.trim();
  if (snippet) {
    const compactSnippet = snippet.length > 220 ? `${snippet.slice(0, 220)}...` : snippet;
    return `请导读 ${repoLabel}${evt.relative_path} ${range}，解释这段选区的设计动机、上下游关系与极简心智模型：\n${compactSnippet}`;
  }
  return `请导读 ${repoLabel}${evt.relative_path} ${range}，拆解其核心职责、上下游调用链与关键状态流转。`;
}

export function buildPyCharmExternalToolConfig(apiBaseUrl: string): PyCharmExternalToolConfig {
  const base = apiBaseUrl.trim().replace(/\/+$/, "") || "http://127.0.0.1:8000";
  const endpoint = `${base}/api/ide/context`;
  const payload =
    '{"editor":"pycharm","file_path":"$FilePath$","line":$LineNumber$,"selection":"$SelectedText$"}';
  const args = `-s -X POST ${endpoint} -H "Content-Type: application/json" -d '${payload}'`;

  return {
    program: "curl",
    arguments: args,
    workingDirectory: "$ProjectFileDir$",
    curlCommand: `curl ${args}`,
    steps: [
      "打开 PyCharm Settings → Tools → External Tools → 点击 + 新增工具（名称如 Send to code-assisant）。",
      "填入下方 Program、Arguments 与 Working directory，取消勾选 Open console for tool output 保持静默推送。",
      "在 Keymap 中为该 External Tool 绑定快捷键（如 Ctrl+Shift+G），选中代码按下即自动在工作台定位。",
    ],
  };
}

export function buildVsCodeTaskConfig(apiBaseUrl: string): VsCodeTaskConfig {
  const base = apiBaseUrl.trim().replace(/\/+$/, "") || "http://127.0.0.1:8000";
  const endpoint = `${base}/api/ide/context`;

  const taskDoc = {
    version: "2.0.0",
    tasks: [
      {
        label: "Send selection to code-assisant",
        type: "shell",
        command: "curl",
        args: [
          "-s",
          "-X",
          "POST",
          endpoint,
          "-H",
          "Content-Type: application/json",
          "-d",
          '{"editor":"vscode","file_path":"${file}","line":${lineNumber},"selection":"${selectedText}"}',
        ],
        presentation: {
          reveal: "never",
          panel: "shared",
        },
        problemMatcher: [],
      },
    ],
  };

  return {
    fileName: ".vscode/tasks.json",
    json: JSON.stringify(taskDoc, null, 2),
    keybindingHint:
      '可在 keybindings.json 绑定 {"key":"ctrl+shift+g","command":"workbench.action.tasks.runTask","args":"Send selection to code-assisant"}',
    steps: [
      "在目标仓库根目录创建或更新 .vscode/tasks.json，粘贴下方任务配置。",
      "在代码编辑区将光标停在目标行（或框选代码段），通过 Command Palette 执行 Tasks: Run Task → Send selection to code-assisant。",
      "工作台顶部 IDE 状态指示器会自动收到选区并定位至对应文件、行号与导读入口。",
    ],
  };
}

export async function copyTextToClipboard(text: string): Promise<CopyResult> {
  if (!text) {
    return { ok: false, method: "none", text, error: "复制内容为空" };
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, method: "clipboard", text };
    } catch {
      // 某些无权限环境或非 HTTPS 场景回退到 execCommand
    }
  }

  if (typeof document !== "undefined") {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "true");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.pointerEvents = "none";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      if (copied) {
        return { ok: true, method: "execCommand", text };
      }
    } catch (err) {
      return {
        ok: false,
        method: "none",
        text,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { ok: false, method: "none", text, error: "当前环境不支持剪贴板 API" };
}
