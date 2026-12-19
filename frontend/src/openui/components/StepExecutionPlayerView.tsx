import "../../features/step-player/stepPlayer.css";
import { StepExecutionPlayer } from "../../features/step-player/StepExecutionPlayer";
import type { StepExecutionPlayerViewProps } from "./types";

export function StepExecutionPlayerView({
  data,
  isStreaming,
  onAction,
}: StepExecutionPlayerViewProps) {
  return (
    <StepExecutionPlayer
      data={data}
      isStreaming={isStreaming}
      onAction={onAction}
    />
  );
}
