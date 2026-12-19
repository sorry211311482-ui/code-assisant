import "../../features/patch-confirm/patchConfirm.css";
import { PatchConfirmCard } from "../../features/patch-confirm/PatchConfirmCard";
import type { PatchConfirmCardViewProps } from "./types";

export function PatchConfirmCardView({
  data,
  isStreaming,
  onAction,
}: PatchConfirmCardViewProps) {
  return (
    <PatchConfirmCard
      data={data}
      isStreaming={isStreaming}
      onAction={onAction}
    />
  );
}
