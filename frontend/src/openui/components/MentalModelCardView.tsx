import "../../features/mental-model/mentalModel.css";
import type { FileSliceResponse } from "../../contracts/types";
import { MentalModelDualPane } from "../../features/mental-model/MentalModelDualPane";
import type { MentalModelCardViewProps } from "./types";

export interface MentalModelCardViewExtendedProps extends MentalModelCardViewProps {
  /** 可选：宿主已加载的源码切片，传入时直接用于左栏源码阅读器渲染 */
  sourceSlice?: FileSliceResponse | null;
}

export function MentalModelCardView({
  data,
  isStreaming,
  onAction,
  sourceSlice,
}: MentalModelCardViewExtendedProps) {
  return (
    <MentalModelDualPane
      data={data}
      sourceSlice={sourceSlice}
      isStreaming={isStreaming}
      onAction={onAction}
    />
  );
}
