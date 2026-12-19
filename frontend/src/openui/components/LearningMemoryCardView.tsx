import {
  LearningMemoryCard,
  type LearningMemoryPersistence,
  type LearningMemoryStore,
} from "../../features/learning-memory";
import type { LearningMemoryCardViewProps } from "./types";

export interface ExtendedLearningMemoryCardViewProps extends LearningMemoryCardViewProps {
  store?: LearningMemoryStore;
  persistence?: LearningMemoryPersistence;
  compact?: boolean;
  onSelectRelatedNode?: (nodeLabel: string) => void;
}

export function LearningMemoryCardView({
  data,
  isStreaming,
  onAction,
  store,
  persistence,
  compact,
  onSelectRelatedNode,
}: ExtendedLearningMemoryCardViewProps) {
  return (
    <LearningMemoryCard
      data={data}
      isStreaming={isStreaming}
      onAction={onAction}
      store={store}
      persistence={persistence}
      compact={compact}
      onSelectRelatedNode={onSelectRelatedNode}
    />
  );
}
