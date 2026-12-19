import type { ReactNode } from "react";
import type {
  ArchitectureMapData,
  DualRepoDiffData,
  LearningMemoryItem,
  MentalModelCardData,
  PatchProposal,
  StepTrace,
} from "../../contracts/types";
import type { OpenUIAction } from "../actions";

export interface OpenUIViewBaseProps {
  isStreaming?: boolean;
  onAction?: (action: OpenUIAction) => void;
}

export interface WorkspaceResponseViewProps extends OpenUIViewBaseProps {
  title?: string;
  summary?: string;
  children?: ReactNode;
}

export interface ArchitectureMapViewProps extends OpenUIViewBaseProps {
  data?: Partial<ArchitectureMapData> | null;
}

export interface MentalModelCardViewProps extends OpenUIViewBaseProps {
  data?: Partial<MentalModelCardData> | null;
}

export interface StepExecutionPlayerViewProps extends OpenUIViewBaseProps {
  data?: Partial<StepTrace> | null;
}

export interface DualRepoDiffViewProps extends OpenUIViewBaseProps {
  data?: Partial<DualRepoDiffData> | null;
}

export interface PatchConfirmCardViewProps extends OpenUIViewBaseProps {
  data?: Partial<PatchProposal> | null;
}

export interface LearningMemoryCardViewProps extends OpenUIViewBaseProps {
  data?: Partial<LearningMemoryItem> | null;
}

/**
 * 预留给 F19-F24 渐进式替换/增强 7 个白名单组件视图实现的清晰扩展槽。
 * 保持 Props 与动作契约不变，避免后续功能改动 library.ts 注册结构。
 */
export interface OpenUIComponentOverrides {
  WorkspaceResponse?: React.ComponentType<WorkspaceResponseViewProps>;
  ArchitectureMap?: React.ComponentType<ArchitectureMapViewProps>;
  MentalModelCard?: React.ComponentType<MentalModelCardViewProps>;
  StepExecutionPlayer?: React.ComponentType<StepExecutionPlayerViewProps>;
  DualRepoDiff?: React.ComponentType<DualRepoDiffViewProps>;
  PatchConfirmCard?: React.ComponentType<PatchConfirmCardViewProps>;
  LearningMemoryCard?: React.ComponentType<LearningMemoryCardViewProps>;
}
