export { MentalModelDualPane, type MentalModelDualPaneProps } from "./MentalModelDualPane";
export {
  buildMappingIndex,
  buildSourceDisplayLines,
  normalizeMentalModelData,
  resolveActiveMappingState,
  resolveSyncSourceSlice,
  togglePinnedSelection,
  type ActiveMappingState,
  type LineSelectionTarget,
  type MappingIndex,
  type NormalizedLineMapping,
  type NormalizedMentalModel,
  type NormalizedSourceRef,
  type PseudoRangeStatus,
  type SourceDisplayLine,
} from "./mappingModel";
export {
  detectCodeLanguage,
  formatLanguageLabel,
  tokenizeCodeLine,
  type CodeLanguage,
  type SyntaxToken,
  type SyntaxTokenKind,
} from "./syntaxHighlight";
