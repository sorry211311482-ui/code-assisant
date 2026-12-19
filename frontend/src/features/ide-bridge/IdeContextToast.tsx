import { BookOpen, Compass, Link2, Lock, PencilLine, X } from "lucide-react";
import type { IdeContextEvent, RepoInfo } from "../../contracts/types";
import { formatEditorLabel, formatIdeLineRange } from "./ideBridgeUtils";

export interface IdeContextToastProps {
  event: IdeContextEvent;
  repo?: RepoInfo | null;
  autoLocated: boolean;
  onLocate: (evt: IdeContextEvent) => void;
  onOpenGuide: (evt: IdeContextEvent) => void;
  onDismiss: () => void;
}

export function IdeContextToast({
  event,
  repo,
  autoLocated,
  onLocate,
  onOpenGuide,
  onDismiss,
}: IdeContextToastProps) {
  const lineRange = formatIdeLineRange(event.line, event.end_line);
  const editorLabel = formatEditorLabel(event.editor);

  return (
    <aside
      data-testid="ide-context-toast"
      data-auto-located={String(autoLocated)}
      role="status"
      aria-live="polite"
      className="ide-toast"
    >
      <div className="ide-toast__header">
        <div className="ide-toast__meta">
          <Link2 size={13} color="var(--accent-primary)" />
          <strong style={{ color: "var(--text-primary)", fontSize: 12 }}>
            收到 {editorLabel} 选区上下文
          </strong>
          <span
            data-testid="ide-toast-status-badge"
            className={`wb-badge ${autoLocated ? "wb-badge--success" : "wb-badge--warning"}`}
            style={{ fontSize: 10.5 }}
          >
            {autoLocated ? "已自动定位" : "待手动定位"}
          </span>
          {repo && (
            <span
              className={`wb-badge ${
                repo.role === "workspace" ? "wb-badge--workspace" : "wb-badge--reference"
              }`}
              style={{ fontSize: 10.5 }}
            >
              {repo.role === "workspace" ? <PencilLine size={10} /> : <Lock size={10} />}
              {repo.name}
            </span>
          )}
        </div>

        <button
          type="button"
          data-testid="ide-toast-dismiss-btn"
          className="wb-icon-btn"
          onClick={onDismiss}
          aria-label="关闭 IDE 选区提示"
        >
          <X size={12} />
        </button>
      </div>

      <div
        data-testid="ide-toast-location"
        className="mono"
        style={{ fontSize: 11.5, color: "var(--accent-primary)" }}
      >
        {event.relative_path}:{lineRange}
      </div>

      {event.selection && (
        <pre data-testid="ide-toast-selection" className="ide-toast__selection">
          {event.selection}
        </pre>
      )}

      <div className="ide-toast__actions">
        <button
          type="button"
          data-testid="ide-toast-locate-btn"
          className="wb-btn"
          style={{ padding: "4px 9px", fontSize: 11.5 }}
          onClick={() => onLocate(event)}
        >
          <Compass size={12} />
          定位到中栏源码
        </button>
        <button
          type="button"
          data-testid="ide-toast-guide-btn"
          className="wb-btn wb-btn--primary"
          style={{ padding: "4px 9px", fontSize: 11.5 }}
          onClick={() => onOpenGuide(event)}
        >
          <BookOpen size={12} />
          进入导读入口
        </button>
      </div>
    </aside>
  );
}
