import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { clampRightPanelWidth } from "../state/workbenchStore";

export interface WorkbenchLayoutProps {
  topBar: ReactNode;
  leftSidebar: ReactNode;
  centerCanvas: ReactNode;
  rightPanel: ReactNode;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  rightPanelWidth: number;
  onRightPanelWidthChange?: (width: number) => void;
}

export function WorkbenchLayout({
  topBar,
  leftSidebar,
  centerCanvas,
  rightPanel,
  leftCollapsed,
  rightCollapsed,
  rightPanelWidth,
  onRightPanelWidthChange,
}: WorkbenchLayoutProps) {
  const [dragging, setDragging] = useState(false);
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!onRightPanelWidthChange) return;
      event.preventDefault();
      dragStateRef.current = {
        startX: event.clientX,
        startWidth: rightPanelWidth,
      };
      setDragging(true);
    },
    [onRightPanelWidthChange, rightPanelWidth]
  );

  useEffect(() => {
    if (!dragging || !onRightPanelWidthChange) return;

    const handlePointerMove = (event: PointerEvent) => {
      const origin = dragStateRef.current;
      if (!origin) return;
      const delta = origin.startX - event.clientX;
      onRightPanelWidthChange(clampRightPanelWidth(origin.startWidth + delta));
    };

    const handlePointerUp = () => {
      dragStateRef.current = null;
      setDragging(false);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [dragging, onRightPanelWidthChange]);

  return (
    <div
      data-testid="workbench-layout"
      className={`wb-shell${dragging ? " wb-shell--resizing" : ""}`}
    >
      <div className="wb-shell__topbar">{topBar}</div>

      <div className="wb-shell__body">
        {!leftCollapsed && (
          <aside
            data-testid="workbench-left-pane"
            className="wb-shell__left"
            aria-label="仓库文件树与学习记忆侧栏"
          >
            {leftSidebar}
          </aside>
        )}

        <main
          data-testid="workbench-center-pane"
          className="wb-shell__center"
          aria-label="主工作画布"
        >
          {centerCanvas}
        </main>

        {!rightCollapsed && (
          <>
            <div
              data-testid="right-resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-label="拖拽调整右侧 AI 导读栏宽度"
              tabIndex={0}
              className={`wb-resize-handle${dragging ? " wb-resize-handle--active" : ""}`}
              onPointerDown={handleResizePointerDown}
              onKeyDown={(e) => {
                if (!onRightPanelWidthChange) return;
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  onRightPanelWidthChange(clampRightPanelWidth(rightPanelWidth + 24));
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  onRightPanelWidthChange(clampRightPanelWidth(rightPanelWidth - 24));
                }
              }}
            />
            <aside
              data-testid="workbench-right-pane"
              className="wb-shell__right"
              style={{ "--right-pane-width": `${clampRightPanelWidth(rightPanelWidth)}px` } as React.CSSProperties}
              aria-label="右侧 AI 导读与 OpenUI 流"
            >
              {rightPanel}
            </aside>
          </>
        )}
      </div>
    </div>
  );
}
