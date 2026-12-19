import "../../features/architecture/architectureMap.css";
import { ArchitectureMapCanvas } from "../../features/architecture/ArchitectureMapCanvas";
import type { ArchitectureMapViewProps } from "./types";

export function ArchitectureMapView({ data, isStreaming, onAction }: ArchitectureMapViewProps) {
  return (
    <ArchitectureMapCanvas
      data={data}
      isStreaming={isStreaming}
      onAction={onAction}
    />
  );
}
