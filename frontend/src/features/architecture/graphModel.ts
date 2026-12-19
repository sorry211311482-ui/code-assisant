import type {
  ArchitectureEdge,
  ArchitectureMapData,
  ArchitectureNode,
  MasteryStatus,
} from "../../contracts/types";
import type { OpenUIAction } from "../../openui/actions";

export interface NormalizedArchNode {
  id: string;
  label: string;
  role_summary: string;
  file_path: string;
  start_line: number;
  mastery: MasteryStatus;
  is_core: boolean;
  canSelect: boolean;
  canJump: boolean;
}

export interface NormalizedArchEdge {
  id: string;
  from_id: string;
  to_id: string;
  relation: string;
}

export interface MasteryCounts {
  mastered: number;
  confused: number;
  unread: number;
}

export interface NormalizedArchitectureMap {
  repoId: string;
  nodes: NormalizedArchNode[];
  edges: NormalizedArchEdge[];
  hiddenGlueCount: number;
  coreNodeCount: number;
  nonCoreNodeCount: number;
  masteryCounts: MasteryCounts;
}

export type ChainHighlightState =
  | "default"
  | "selected"
  | "upstream"
  | "downstream"
  | "both"
  | "dimmed";

export interface NodeChainHighlight {
  selectedId: string | null;
  upstreamNodeIds: Set<string>;
  downstreamNodeIds: Set<string>;
  directUpstreamIds: Set<string>;
  directDownstreamIds: Set<string>;
  upstreamEdgeIds: Set<string>;
  downstreamEdgeIds: Set<string>;
  getNodeState: (nodeId: string) => ChainHighlightState;
  getEdgeState: (edgeId: string) => ChainHighlightState;
}

export interface LayoutNode {
  node: NormalizedArchNode;
  layer: number;
  col: number;
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export interface LayoutEdge extends NormalizedArchEdge {
  isBackEdge: boolean;
  pathD: string;
  labelX: number;
  labelY: number;
}

export interface ArchitectureDagLayout {
  width: number;
  height: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  danglingEdges: NormalizedArchEdge[];
}

export interface FilteredArchitectureGraph {
  nodes: NormalizedArchNode[];
  edges: NormalizedArchEdge[];
  hiddenNonCoreCount: number;
  totalHiddenGlueCount: number;
}

function normalizeMastery(raw: unknown): MasteryStatus {
  if (raw === "mastered" || raw === "confused" || raw === "unread") {
    return raw;
  }
  return "unread";
}

export function masteryLabel(mastery: MasteryStatus): string {
  if (mastery === "mastered") return "已掌握";
  if (mastery === "confused") return "有困惑";
  return "待读";
}

export function masteryBadgeClass(mastery: MasteryStatus): string {
  if (mastery === "mastered") return "wb-badge--success";
  if (mastery === "confused") return "wb-badge--warning";
  return "wb-badge--muted";
}

/**
 * 将可能不完整（流式渲染中）的 ArchitectureMapData 规范化为安全、稳定的图模型。
 */
export function normalizeArchitectureMap(
  data?: Partial<ArchitectureMapData> | null
): NormalizedArchitectureMap {
  if (!data || typeof data !== "object") {
    return {
      repoId: "",
      nodes: [],
      edges: [],
      hiddenGlueCount: 0,
      coreNodeCount: 0,
      nonCoreNodeCount: 0,
      masteryCounts: { mastered: 0, confused: 0, unread: 0 },
    };
  }

  const repoId = typeof data.repo_id === "string" ? data.repo_id.trim() : "";
  const hiddenGlueCount =
    typeof data.hidden_glue_count === "number" && Number.isFinite(data.hidden_glue_count)
      ? Math.max(0, Math.floor(data.hidden_glue_count))
      : 0;

  const rawNodes = Array.isArray(data.nodes) ? (data.nodes as unknown[]) : [];
  const seenIds = new Set<string>();
  const nodes: NormalizedArchNode[] = [];
  const masteryCounts: MasteryCounts = { mastered: 0, confused: 0, unread: 0 };
  let coreNodeCount = 0;
  let nonCoreNodeCount = 0;

  for (let idx = 0; idx < rawNodes.length; idx += 1) {
    const raw = rawNodes[idx];
    if (!raw || typeof raw !== "object") continue;
    const partial = raw as Partial<ArchitectureNode>;
    const baseId =
      typeof partial.id === "string" && partial.id.trim() ? partial.id.trim() : `node_${idx}`;
    let id = baseId;
    if (seenIds.has(id)) {
      id = `${baseId}_${idx}`;
    }
    seenIds.add(id);

    const label =
      typeof partial.label === "string" && partial.label.trim() ? partial.label.trim() : id;
    const roleSummary = typeof partial.role_summary === "string" ? partial.role_summary.trim() : "";
    const filePath = typeof partial.file_path === "string" ? partial.file_path.trim() : "";
    const startLine =
      typeof partial.start_line === "number" && Number.isFinite(partial.start_line) && partial.start_line >= 1
        ? Math.floor(partial.start_line)
        : 1;
    const mastery = normalizeMastery(partial.mastery);
    const isCore = typeof partial.is_core === "boolean" ? partial.is_core : true;

    masteryCounts[mastery] += 1;
    if (isCore) {
      coreNodeCount += 1;
    } else {
      nonCoreNodeCount += 1;
    }

    nodes.push({
      id,
      label,
      role_summary: roleSummary,
      file_path: filePath,
      start_line: startLine,
      mastery,
      is_core: isCore,
      canSelect: Boolean(id && filePath),
      canJump: Boolean(repoId && filePath),
    });
  }

  const rawEdges = Array.isArray(data.edges) ? (data.edges as unknown[]) : [];
  const edges: NormalizedArchEdge[] = [];

  for (let idx = 0; idx < rawEdges.length; idx += 1) {
    const raw = rawEdges[idx];
    if (!raw || typeof raw !== "object") continue;
    const partial = raw as Partial<ArchitectureEdge>;
    const fromId = typeof partial.from_id === "string" ? partial.from_id.trim() : "";
    const toId = typeof partial.to_id === "string" ? partial.to_id.trim() : "";
    if (!fromId && !toId) continue;
    const relation = typeof partial.relation === "string" ? partial.relation.trim() : "";

    edges.push({
      id: `${fromId || "unknown"}-${toId || "unknown"}-${idx}`,
      from_id: fromId || "?",
      to_id: toId || "?",
      relation,
    });
  }

  return {
    repoId,
    nodes,
    edges,
    hiddenGlueCount,
    coreNodeCount,
    nonCoreNodeCount,
    masteryCounts,
  };
}

/**
 * 根据「隐藏非核心胶水节点」开关过滤可见子图。
 */
export function filterVisibleGraph(
  model: NormalizedArchitectureMap,
  hideNonCore: boolean
): FilteredArchitectureGraph {
  if (!hideNonCore || model.nonCoreNodeCount === 0) {
    return {
      nodes: model.nodes,
      edges: model.edges,
      hiddenNonCoreCount: 0,
      totalHiddenGlueCount: model.hiddenGlueCount,
    };
  }

  const coreNodes = model.nodes.filter((n) => n.is_core);
  // 若后端/流式数据中全部标记为非核心，避免把画布清空
  if (coreNodes.length === 0) {
    return {
      nodes: model.nodes,
      edges: model.edges,
      hiddenNonCoreCount: 0,
      totalHiddenGlueCount: model.hiddenGlueCount,
    };
  }

  const coreIds = new Set(coreNodes.map((n) => n.id));
  const coreEdges = model.edges.filter((e) => coreIds.has(e.from_id) && coreIds.has(e.to_id));
  const hiddenNonCoreCount = model.nodes.length - coreNodes.length;

  return {
    nodes: coreNodes,
    edges: coreEdges,
    hiddenNonCoreCount,
    totalHiddenGlueCount: model.hiddenGlueCount + hiddenNonCoreCount,
  };
}

/**
 * 计算选中节点的上下游有向链路高亮集合（支持分支 DAG、非连通分量与有环反馈图）。
 */
export function computeNodeChainHighlight(
  nodes: NormalizedArchNode[],
  edges: NormalizedArchEdge[],
  selectedNodeId: string | null
): NodeChainHighlight {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const validSelectedId = selectedNodeId && nodeIds.has(selectedNodeId) ? selectedNodeId : null;

  const upstreamNodeIds = new Set<string>();
  const downstreamNodeIds = new Set<string>();
  const directUpstreamIds = new Set<string>();
  const directDownstreamIds = new Set<string>();
  const upstreamEdgeIds = new Set<string>();
  const downstreamEdgeIds = new Set<string>();

  if (validSelectedId) {
    const incoming = new Map<string, NormalizedArchEdge[]>();
    const outgoing = new Map<string, NormalizedArchEdge[]>();

    for (const edge of edges) {
      if (!nodeIds.has(edge.from_id) || !nodeIds.has(edge.to_id)) continue;
      const inList = incoming.get(edge.to_id) ?? [];
      inList.push(edge);
      incoming.set(edge.to_id, inList);

      const outList = outgoing.get(edge.from_id) ?? [];
      outList.push(edge);
      outgoing.set(edge.from_id, outList);
    }

    // Direct neighbors
    for (const edge of incoming.get(validSelectedId) ?? []) {
      if (edge.from_id !== validSelectedId) {
        directUpstreamIds.add(edge.from_id);
      }
    }
    for (const edge of outgoing.get(validSelectedId) ?? []) {
      if (edge.to_id !== validSelectedId) {
        directDownstreamIds.add(edge.to_id);
      }
    }

    // Reverse BFS for upstream path
    const visitedUp = new Set<string>([validSelectedId]);
    const queueUp: string[] = [validSelectedId];
    while (queueUp.length > 0) {
      const curr = queueUp.shift()!;
      for (const edge of incoming.get(curr) ?? []) {
        upstreamEdgeIds.add(edge.id);
        if (!visitedUp.has(edge.from_id)) {
          visitedUp.add(edge.from_id);
          upstreamNodeIds.add(edge.from_id);
          queueUp.push(edge.from_id);
        }
      }
    }

    // Forward BFS for downstream path
    const visitedDown = new Set<string>([validSelectedId]);
    const queueDown: string[] = [validSelectedId];
    while (queueDown.length > 0) {
      const curr = queueDown.shift()!;
      for (const edge of outgoing.get(curr) ?? []) {
        downstreamEdgeIds.add(edge.id);
        if (!visitedDown.has(edge.to_id)) {
          visitedDown.add(edge.to_id);
          downstreamNodeIds.add(edge.to_id);
          queueDown.push(edge.to_id);
        }
      }
    }
  }

  const getNodeState = (nodeId: string): ChainHighlightState => {
    if (!validSelectedId) return "default";
    if (nodeId === validSelectedId) return "selected";
    const isUp = upstreamNodeIds.has(nodeId);
    const isDown = downstreamNodeIds.has(nodeId);
    if (isUp && isDown) return "both";
    if (isUp) return "upstream";
    if (isDown) return "downstream";
    return "dimmed";
  };

  const getEdgeState = (edgeId: string): ChainHighlightState => {
    if (!validSelectedId) return "default";
    const isUp = upstreamEdgeIds.has(edgeId);
    const isDown = downstreamEdgeIds.has(edgeId);
    if (isUp && isDown) return "both";
    if (isUp) return "upstream";
    if (isDown) return "downstream";
    return "dimmed";
  };

  return {
    selectedId: validSelectedId,
    upstreamNodeIds,
    downstreamNodeIds,
    directUpstreamIds,
    directDownstreamIds,
    upstreamEdgeIds,
    downstreamEdgeIds,
    getNodeState,
    getEdgeState,
  };
}

/**
 * 将有向图排布为紧凑、自适应窄屏/宽屏的垂直分层骨架 SVG 布局。
 * 自动识别环路回边（如 checkpointer -> pregel_loop），在右侧通道以平滑弧线回连。
 */
export function computeDagLayout(
  nodes: NormalizedArchNode[],
  edges: NormalizedArchEdge[]
): ArchitectureDagLayout {
  const nodeMap = new Map<string, NormalizedArchNode>(nodes.map((n) => [n.id, n]));
  const connectedEdges: NormalizedArchEdge[] = [];
  const danglingEdges: NormalizedArchEdge[] = [];

  for (const edge of edges) {
    if (nodeMap.has(edge.from_id) && nodeMap.has(edge.to_id)) {
      connectedEdges.push(edge);
    } else {
      danglingEdges.push(edge);
    }
  }

  if (nodes.length === 0) {
    return {
      width: 560,
      height: 0,
      nodes: [],
      edges: [],
      danglingEdges,
    };
  }

  // 1. Identify cycle back-edges via DFS (respecting original node order)
  const outByNode = new Map<string, NormalizedArchEdge[]>();
  for (const edge of connectedEdges) {
    const list = outByNode.get(edge.from_id) ?? [];
    list.push(edge);
    outByNode.set(edge.from_id, list);
  }

  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const backEdgeIds = new Set<string>();

  function dfs(u: string) {
    color.set(u, 1);
    for (const edge of outByNode.get(u) ?? []) {
      const v = edge.to_id;
      const vColor = color.get(v) ?? 0;
      if (vColor === 1 || u === v) {
        backEdgeIds.add(edge.id);
      } else if (vColor === 0) {
        dfs(v);
      }
    }
    color.set(u, 2);
  }

  for (const node of nodes) {
    if ((color.get(node.id) ?? 0) === 0) {
      dfs(node.id);
    }
  }

  // 2. Longest-path topological layering on DAG edges
  const dagEdges = connectedEdges.filter((e) => !backEdgeIds.has(e.id));
  const inDegree = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const dagOut = new Map<string, string[]>();
  for (const edge of dagEdges) {
    inDegree.set(edge.to_id, (inDegree.get(edge.to_id) ?? 0) + 1);
    const list = dagOut.get(edge.from_id) ?? [];
    list.push(edge.to_id);
    dagOut.set(edge.from_id, list);
  }

  const layerOf = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
    }
  }

  const visitedTopo = new Set<string>();
  while (queue.length > 0) {
    const u = queue.shift()!;
    visitedTopo.add(u);
    const uLayer = layerOf.get(u) ?? 0;
    for (const v of dagOut.get(u) ?? []) {
      const nextLayer = Math.max(layerOf.get(v) ?? 0, uLayer + 1);
      layerOf.set(v, nextLayer);
      const deg = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, deg);
      if (deg === 0) {
        queue.push(v);
      }
    }
  }

  // Fallback for any unvisited nodes
  let fallbackLayer = 0;
  for (const node of nodes) {
    if (!visitedTopo.has(node.id)) {
      layerOf.set(node.id, fallbackLayer);
      fallbackLayer += 1;
    }
  }

  // 3. Group nodes into layers; split very wide layers (>2 nodes) into rows of 2 for narrow-pane legibility
  const rawLayers = new Map<number, NormalizedArchNode[]>();
  for (const node of nodes) {
    const l = layerOf.get(node.id) ?? 0;
    const list = rawLayers.get(l) ?? [];
    list.push(node);
    rawLayers.set(l, list);
  }

  const sortedLayerKeys = [...rawLayers.keys()].sort((a, b) => a - b);
  const rows: NormalizedArchNode[][] = [];
  for (const key of sortedLayerKeys) {
    const layerNodes = rawLayers.get(key) ?? [];
    for (let i = 0; i < layerNodes.length; i += 2) {
      rows.push(layerNodes.slice(i, i + 2));
    }
  }

  // 4. Compute coordinates inside responsive viewBox
  const hasBackEdges = backEdgeIds.size > 0;
  const viewWidth = hasBackEdges ? 580 : 520;
  const paddingX = 22;
  const rightGutter = hasBackEdges ? 112 : 22;
  const contentWidth = viewWidth - paddingX - rightGutter;
  const paddingTop = 20;
  const paddingBottom = 22;
  const nodeHeight = 72;
  const rowGap = 52;
  const colGap = 20;

  const layoutNodes: LayoutNode[] = [];
  const layoutNodeById = new Map<string, LayoutNode>();

  rows.forEach((row, rowIdx) => {
    const count = row.length;
    const nodeWidth =
      count === 1
        ? Math.min(360, contentWidth)
        : Math.max(170, Math.floor((contentWidth - colGap * (count - 1)) / count));
    const totalRowWidth = count * nodeWidth + (count - 1) * colGap;
    const startX = paddingX + Math.max(0, Math.floor((contentWidth - totalRowWidth) / 2));
    const y = paddingTop + rowIdx * (nodeHeight + rowGap);

    row.forEach((node, colIdx) => {
      const x = startX + colIdx * (nodeWidth + colGap);
      const ln: LayoutNode = {
        node,
        layer: rowIdx,
        col: colIdx,
        x,
        y,
        width: nodeWidth,
        height: nodeHeight,
        cx: x + nodeWidth / 2,
        cy: y + nodeHeight / 2,
      };
      layoutNodes.push(ln);
      layoutNodeById.set(node.id, ln);
    });
  });

  const height =
    paddingTop + rows.length * nodeHeight + Math.max(0, rows.length - 1) * rowGap + paddingBottom;

  // 5. Route directed edges (forward Bezier curves & right-side feedback arcs)
  let backEdgeCounter = 0;
  const pairCount = new Map<string, number>();

  const layoutEdges: LayoutEdge[] = connectedEdges.map((edge) => {
    const src = layoutNodeById.get(edge.from_id)!;
    const dst = layoutNodeById.get(edge.to_id)!;
    const isBackEdge = backEdgeIds.has(edge.id) || src.layer >= dst.layer;

    if (isBackEdge) {
      const offset = backEdgeCounter * 22;
      backEdgeCounter += 1;
      const sx = src.x + src.width;
      const sy = src.cy;
      const dx = dst.x + dst.width;
      const dy = dst.cy;
      const arcX = Math.min(viewWidth - 18, Math.max(sx, dx) + 58 + offset);
      const pathD = `M ${sx} ${sy} C ${arcX} ${sy}, ${arcX} ${dy}, ${dx + 4} ${dy}`;
      const labelX = Math.min(viewWidth - 52, arcX - 8);
      const labelY = (sy + dy) / 2;
      return {
        ...edge,
        isBackEdge: true,
        pathD,
        labelX,
        labelY,
      };
    }

    const pairKey = `${src.node.id}->${dst.node.id}`;
    const dupIdx = pairCount.get(pairKey) ?? 0;
    pairCount.set(pairKey, dupIdx + 1);

    const sx = src.cx + dupIdx * 16;
    const sy = src.y + src.height;
    const dx = dst.cx + dupIdx * 16;
    const dy = dst.y - 2;
    const midY = (sy + dy) / 2;
    const ctrlOffset = Math.max(20, Math.abs(dy - sy) * 0.45);
    const pathD = `M ${sx} ${sy} C ${sx} ${sy + ctrlOffset}, ${dx} ${dy - ctrlOffset}, ${dx} ${dy}`;
    const labelX = (sx + dx) / 2 + (dupIdx > 0 ? 22 : 0);
    const labelY = midY;

    return {
      ...edge,
      isBackEdge: false,
      pathD,
      labelX,
      labelY,
    };
  });

  return {
    width: viewWidth,
    height,
    nodes: layoutNodes,
    edges: layoutEdges,
    danglingEdges,
  };
}

/**
 * 生成符合 OpenUI 白名单契约的 select_node 动作。
 */
export function buildSelectNodeAction(node: NormalizedArchNode): OpenUIAction {
  return {
    type: "select_node",
    params: {
      node_id: node.id,
      file_path: node.file_path,
      start_line: node.start_line,
    },
    humanFriendlyMessage: `定位节点 ${node.label} (${node.file_path}:${node.start_line})`,
    timestamp: new Date().toISOString(),
  };
}

/**
 * 生成符合 OpenUI 白名单契约的 jump_ide 动作。
 */
export function buildJumpIdeAction(repoId: string, node: NormalizedArchNode): OpenUIAction {
  return {
    type: "jump_ide",
    params: {
      repo_id: repoId,
      file_path: node.file_path,
      line: node.start_line,
    },
    humanFriendlyMessage: `在 IDE 中打开 ${node.file_path}:${node.start_line}`,
    timestamp: new Date().toISOString(),
  };
}
