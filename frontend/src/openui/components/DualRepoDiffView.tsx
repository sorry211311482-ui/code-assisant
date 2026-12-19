import "../../features/dual-diff/dualDiff.css";
import { DualRepoDiffPanel } from "../../features/dual-diff/DualRepoDiffPanel";
import type { DualRepoDiffViewProps } from "./types";

export function DualRepoDiffView({ data, isStreaming, onAction }: DualRepoDiffViewProps) {
  return (
    <DualRepoDiffPanel
      data={data}
      isStreaming={isStreaming}
      onAction={onAction}
    />
  );
}
