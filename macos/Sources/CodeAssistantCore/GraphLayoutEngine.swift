import CoreGraphics
import Foundation

public struct LayoutConfig: Equatable, Sendable {
    public let nodeSize: CGSize
    public let horizontalSpacing: CGFloat
    public let verticalSpacing: CGFloat
    public let padding: CGFloat
    public let maxNodesPerColumn: Int

    public static let `default` = LayoutConfig(
        nodeSize: CGSize(width: 216, height: 76),
        horizontalSpacing: 84,
        verticalSpacing: 20,
        padding: 68,
        maxNodesPerColumn: 7
    )

    public static let moduleOverview = LayoutConfig(
        nodeSize: CGSize(width: 242, height: 102),
        horizontalSpacing: 96,
        verticalSpacing: 22,
        padding: 72,
        maxNodesPerColumn: 6
    )

    public init(
        nodeSize: CGSize,
        horizontalSpacing: CGFloat,
        verticalSpacing: CGFloat,
        padding: CGFloat,
        maxNodesPerColumn: Int
    ) {
        self.nodeSize = nodeSize
        self.horizontalSpacing = horizontalSpacing
        self.verticalSpacing = verticalSpacing
        self.padding = padding
        self.maxNodesPerColumn = max(2, maxNodesPerColumn)
    }
}

public struct LayoutNode: Identifiable, Equatable, Sendable {
    public let node: ArchitectureNode
    public let frame: CGRect
    public let layer: Int
    public let column: Int
    public let row: Int

    public var id: String { node.id }
    public var center: CGPoint { CGPoint(x: frame.midX, y: frame.midY) }
    public var leftAnchor: CGPoint { CGPoint(x: frame.minX, y: frame.midY) }
    public var rightAnchor: CGPoint { CGPoint(x: frame.maxX, y: frame.midY) }
    public var topAnchor: CGPoint { CGPoint(x: frame.midX, y: frame.minY) }
    public var bottomAnchor: CGPoint { CGPoint(x: frame.midX, y: frame.maxY) }
}

public struct LayoutEdge: Identifiable, Equatable, Sendable {
    public let edge: ArchitectureEdge
    public let fromPoint: CGPoint
    public let toPoint: CGPoint
    public let controlPoint1: CGPoint
    public let controlPoint2: CGPoint
    public let spansMultipleColumns: Bool

    public var id: String { edge.id }
}

public struct GraphLayout: Equatable, Sendable {
    public let nodes: [LayoutNode]
    public let nodesByID: [String: LayoutNode]
    public let edges: [LayoutEdge]
    public let canvasSize: CGSize
    public let contentBounds: CGRect
}

public struct ChainHighlight: Equatable, Sendable {
    public let selectedNodeID: String
    public let upstreamNodeIDs: Set<String>
    public let downstreamNodeIDs: Set<String>
    public let highlightedNodeIDs: Set<String>
    public let highlightedEdgeIDs: Set<String>
    public let upstreamNodes: [ArchitectureNode]
    public let downstreamNodes: [ArchitectureNode]
}

// MARK: - L1 Module Overview Layout Models

public struct ModuleLayoutNode: Identifiable, Equatable, Sendable {
    public let module: ModuleNode
    public let frame: CGRect
    public let layer: Int
    public let column: Int
    public let row: Int

    public var id: String { module.id }
    public var center: CGPoint { CGPoint(x: frame.midX, y: frame.midY) }
    public var leftAnchor: CGPoint { CGPoint(x: frame.minX, y: frame.midY) }
    public var rightAnchor: CGPoint { CGPoint(x: frame.maxX, y: frame.midY) }
    public var topAnchor: CGPoint { CGPoint(x: frame.midX, y: frame.minY) }
    public var bottomAnchor: CGPoint { CGPoint(x: frame.midX, y: frame.maxY) }
}

public struct ModuleLayoutEdge: Identifiable, Equatable, Sendable {
    public let edge: ModuleEdge
    public let fromPoint: CGPoint
    public let toPoint: CGPoint
    public let controlPoint1: CGPoint
    public let controlPoint2: CGPoint
    public let spansMultipleColumns: Bool
    public let normalizedWeight: CGFloat

    public var id: String { edge.id }
}

public struct ModuleGraphLayout: Equatable, Sendable {
    public let nodes: [ModuleLayoutNode]
    public let nodesByID: [String: ModuleLayoutNode]
    public let edges: [ModuleLayoutEdge]
    public let canvasSize: CGSize
    public let contentBounds: CGRect
    public let maxEdgeWeight: Int
}

public struct ModuleDependencyLink: Identifiable, Equatable, Sendable {
    public let module: ModuleNode
    public let weight: Int
    public let relation: String

    public var id: String { "\(module.id):\(relation):\(weight)" }
}

public struct ModuleChainHighlight: Equatable, Sendable {
    public let selectedModuleID: String
    public let upstreamModuleIDs: Set<String>
    public let downstreamModuleIDs: Set<String>
    public let highlightedModuleIDs: Set<String>
    public let highlightedEdgeIDs: Set<String>
    public let upstreamLinks: [ModuleDependencyLink]
    public let downstreamLinks: [ModuleDependencyLink]
    public let weightByNeighborID: [String: Int]
}

public enum GraphLayoutEngine {
    public static func layout(
        map: ArchitectureMapResponse,
        config: LayoutConfig = .default
    ) -> GraphLayout {
        guard !map.nodes.isEmpty else {
            let emptySize = CGSize(width: 800, height: 520)
            return GraphLayout(
                nodes: [],
                nodesByID: [:],
                edges: [],
                canvasSize: emptySize,
                contentBounds: .zero
            )
        }

        let nodeByID = Dictionary(uniqueKeysWithValues: map.nodes.map { ($0.id, $0) })
        let validEdges = map.edges.filter {
            $0.fromID != $0.toID && nodeByID[$0.fromID] != nil && nodeByID[$0.toID] != nil
        }

        // Build adjacency lists (deduplicated per directed pair for topological ranking).
        var outgoing: [String: [String]] = [:]
        var incoming: [String: [String]] = [:]
        var seenPairs: Set<String> = []
        for edge in validEdges {
            let key = "\(edge.fromID)->\(edge.toID)"
            guard seenPairs.insert(key).inserted else { continue }
            outgoing[edge.fromID, default: []].append(edge.toID)
            incoming[edge.toID, default: []].append(edge.fromID)
        }

        // Break cycles deterministically via DFS so topological ranking always terminates.
        let orderedIDs = map.nodes.sorted {
            ($0.filePath, $0.startLine, $0.id) < ($1.filePath, $1.startLine, $1.id)
        }.map(\.id)

        var visitState: [String: Int] = [:] // 0 unvisited, 1 visiting, 2 visited
        var dagOutgoing: [String: [String]] = [:]
        var dagIncoming: [String: [String]] = [:]

        func dfs(_ u: String) {
            visitState[u] = 1
            for v in (outgoing[u] ?? []).sorted() {
                let state = visitState[v, default: 0]
                if state == 1 {
                    // Back-edge: omit from DAG ranking (still rendered visually).
                    continue
                }
                dagOutgoing[u, default: []].append(v)
                dagIncoming[v, default: []].append(u)
                if state == 0 {
                    dfs(v)
                }
            }
            visitState[u] = 2
        }

        // Start from roots (in-degree 0) first for natural entry-point layering.
        let rootsFirst = orderedIDs.sorted { lhs, rhs in
            let lIn = incoming[lhs]?.count ?? 0
            let rIn = incoming[rhs]?.count ?? 0
            if (lIn == 0) != (rIn == 0) { return lIn == 0 }
            let lOut = outgoing[lhs]?.count ?? 0
            let rOut = outgoing[rhs]?.count ?? 0
            if lOut != rOut { return lOut > rOut }
            return lhs < rhs
        }
        for id in rootsFirst where visitState[id, default: 0] == 0 {
            dfs(id)
        }

        // Longest-path topological rank assignment using Kahn's algorithm.
        var remainingIn: [String: Int] = [:]
        for id in orderedIDs {
            remainingIn[id] = dagIncoming[id]?.count ?? 0
        }
        var queue = orderedIDs.filter { remainingIn[$0, default: 0] == 0 }
        var rank: [String: Int] = [:]
        for id in orderedIDs {
            rank[id] = 0
        }
        var head = 0
        while head < queue.count {
            let u = queue[head]
            head += 1
            let uRank = rank[u, default: 0]
            for v in dagOutgoing[u] ?? [] {
                rank[v] = max(rank[v, default: 0], uRank + 1)
                remainingIn[v, default: 1] -= 1
                if remainingIn[v] == 0 {
                    queue.append(v)
                }
            }
        }

        // Balance hub-and-spoke + chain graphs: if depth >= 2, move pure leaf sinks
        // (out-degree == 0, in-degree > 0) to the terminal layer so intermediate orchestrators
        // occupy their own crisp middle column directly adjacent to shared leaves.
        let maxRank = rank.values.max() ?? 0
        if maxRank >= 2 {
            for id in orderedIDs {
                let inDeg = dagIncoming[id]?.count ?? 0
                let outDeg = dagOutgoing[id]?.count ?? 0
                if inDeg > 0 && outDeg == 0 && rank[id, default: 0] < maxRank {
                    rank[id] = maxRank
                }
            }
        }

        // Group nodes by layer.
        var layers: [Int: [String]] = [:]
        for id in orderedIDs {
            layers[rank[id, default: 0], default: []].append(id)
        }
        let sortedLayerIndices = layers.keys.sorted()

        // Split dense layers into balanced visual columns so canvas aspect stays natural.
        var visualColumns: [(layer: Int, nodeIDs: [String])] = []
        var placedRowByID: [String: CGFloat] = [:]

        for layerIndex in sortedLayerIndices {
            let ids = layers[layerIndex] ?? []
            let sortedIDs = ids.sorted { lhs, rhs in
                let lMaxPred = (dagIncoming[lhs] ?? []).map { rank[$0, default: 0] }.max() ?? -1
                let rMaxPred = (dagIncoming[rhs] ?? []).map { rank[$0, default: 0] }.max() ?? -1
                if lMaxPred != rMaxPred { return lMaxPred > rMaxPred }

                let lIn = incoming[lhs]?.count ?? 0
                let rIn = incoming[rhs]?.count ?? 0
                if lIn != rIn { return lIn > rIn }

                let lBary = barycenter(of: lhs, incoming: dagIncoming, rowByID: placedRowByID)
                let rBary = barycenter(of: rhs, incoming: dagIncoming, rowByID: placedRowByID)
                if abs(lBary - rBary) > 0.01 { return lBary < rBary }

                let lNode = nodeByID[lhs]!
                let rNode = nodeByID[rhs]!
                return (lNode.filePath, lNode.startLine, lNode.id) < (rNode.filePath, rNode.startLine, rNode.id)
            }

            let maxPerCol: Int
            if sortedLayerIndices.count == 1 && sortedIDs.count > 4 {
                // Disconnected or flat graph: arrange into a balanced rectangular grid.
                maxPerCol = max(2, Int(ceil(sqrt(Double(sortedIDs.count)))))
            } else {
                maxPerCol = config.maxNodesPerColumn
            }

            if sortedIDs.count <= maxPerCol {
                visualColumns.append((layer: layerIndex, nodeIDs: sortedIDs))
                for (row, id) in sortedIDs.enumerated() {
                    placedRowByID[id] = CGFloat(row)
                }
            } else {
                let colCount = Int(ceil(Double(sortedIDs.count) / Double(maxPerCol)))
                let baseCount = sortedIDs.count / colCount
                let remainder = sortedIDs.count % colCount
                var cursor = 0
                for c in 0..<colCount {
                    let count = baseCount + (c < remainder ? 1 : 0)
                    let slice = Array(sortedIDs[cursor..<(cursor + count)])
                    cursor += count
                    visualColumns.append((layer: layerIndex, nodeIDs: slice))
                    for (row, id) in slice.enumerated() {
                        placedRowByID[id] = CGFloat(row)
                    }
                }
            }
        }

        // Compute coordinates with every column vertically centered against the tallest column.
        let maxRows = visualColumns.map { $0.nodeIDs.count }.max() ?? 1
        let maxColumnHeight =
            CGFloat(maxRows) * config.nodeSize.height
            + CGFloat(max(0, maxRows - 1)) * config.verticalSpacing

        var layoutNodes: [LayoutNode] = []
        var layoutNodesByID: [String: LayoutNode] = [:]

        for (colIdx, col) in visualColumns.enumerated() {
            let count = col.nodeIDs.count
            let colHeight =
                CGFloat(count) * config.nodeSize.height
                + CGFloat(max(0, count - 1)) * config.verticalSpacing
            let yOffset = config.padding + (maxColumnHeight - colHeight) / 2.0
            let x = config.padding + CGFloat(colIdx) * (config.nodeSize.width + config.horizontalSpacing)

            for (rowIdx, id) in col.nodeIDs.enumerated() {
                guard let node = nodeByID[id] else { continue }
                let y = yOffset + CGFloat(rowIdx) * (config.nodeSize.height + config.verticalSpacing)
                let frame = CGRect(origin: CGPoint(x: x, y: y), size: config.nodeSize)
                let layoutNode = LayoutNode(
                    node: node,
                    frame: frame,
                    layer: col.layer,
                    column: colIdx,
                    row: rowIdx
                )
                layoutNodes.append(layoutNode)
                layoutNodesByID[id] = layoutNode
            }
        }

        // Compute smooth Bezier curves for all directed edges.
        var layoutEdges: [LayoutEdge] = []
        for edge in validEdges {
            guard let from = layoutNodesByID[edge.fromID],
                  let to = layoutNodesByID[edge.toID] else {
                continue
            }
            layoutEdges.append(buildBezierEdge(edge: edge, from: from, to: to))
        }

        let contentBounds = layoutNodes.reduce(CGRect.null) { acc, item in
            acc.union(item.frame)
        }
        let canvasWidth = max(contentBounds.maxX + config.padding, 640)
        let canvasHeight = max(contentBounds.maxY + config.padding, 420)

        return GraphLayout(
            nodes: layoutNodes,
            nodesByID: layoutNodesByID,
            edges: layoutEdges,
            canvasSize: CGSize(width: canvasWidth, height: canvasHeight),
            contentBounds: contentBounds
        )
    }

    public static func computeHighlight(
        for nodeID: String?,
        in map: ArchitectureMapResponse
    ) -> ChainHighlight? {
        guard let nodeID else { return nil }
        let nodeByID = Dictionary(uniqueKeysWithValues: map.nodes.map { ($0.id, $0) })
        guard nodeByID[nodeID] != nil else { return nil }

        var upstreamIDs: Set<String> = []
        var downstreamIDs: Set<String> = []
        var edgeIDs: Set<String> = []

        for edge in map.edges {
            if edge.toID == nodeID && nodeByID[edge.fromID] != nil {
                upstreamIDs.insert(edge.fromID)
                edgeIDs.insert(edge.id)
            } else if edge.fromID == nodeID && nodeByID[edge.toID] != nil {
                downstreamIDs.insert(edge.toID)
                edgeIDs.insert(edge.id)
            }
        }

        var highlightedNodes: Set<String> = [nodeID]
        highlightedNodes.formUnion(upstreamIDs)
        highlightedNodes.formUnion(downstreamIDs)

        let upstreamNodes = upstreamIDs.compactMap { nodeByID[$0] }
            .sorted { ($0.label.lowercased(), $0.filePath) < ($1.label.lowercased(), $1.filePath) }
        let downstreamNodes = downstreamIDs.compactMap { nodeByID[$0] }
            .sorted { ($0.label.lowercased(), $0.filePath) < ($1.label.lowercased(), $1.filePath) }

        return ChainHighlight(
            selectedNodeID: nodeID,
            upstreamNodeIDs: upstreamIDs,
            downstreamNodeIDs: downstreamIDs,
            highlightedNodeIDs: highlightedNodes,
            highlightedEdgeIDs: edgeIDs,
            upstreamNodes: upstreamNodes,
            downstreamNodes: downstreamNodes
        )
    }

    public static func matchingNodeIDs(query: String, in map: ArchitectureMapResponse) -> Set<String> {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !trimmed.isEmpty else { return [] }
        return Set(
            map.nodes.compactMap { node in
                let haystack = "\(node.label) \(node.filePath) \(node.roleSummary)".lowercased()
                return haystack.contains(trimmed) ? node.id : nil
            }
        )
    }

    // MARK: - L1 Module Overview Layout & Highlight

    public static func layout(
        overview: ArchitectureOverviewResponse,
        config: LayoutConfig = .moduleOverview
    ) -> ModuleGraphLayout {
        guard !overview.modules.isEmpty else {
            let emptySize = CGSize(width: 800, height: 520)
            return ModuleGraphLayout(
                nodes: [],
                nodesByID: [:],
                edges: [],
                canvasSize: emptySize,
                contentBounds: .zero,
                maxEdgeWeight: 0
            )
        }

        let moduleByID = Dictionary(uniqueKeysWithValues: overview.modules.map { ($0.id, $0) })
        let validEdges = overview.edges.filter {
            $0.fromID != $0.toID && moduleByID[$0.fromID] != nil && moduleByID[$0.toID] != nil
        }

        // Build deduplicated weighted adjacency lists.
        var outgoing: [String: [String]] = [:]
        var incoming: [String: [String]] = [:]
        var edgeWeight: [String: Int] = [:]
        var totalWeightByNode: [String: Int] = [:]
        var seenPairs: Set<String> = []
        for edge in validEdges {
            let key = "\(edge.fromID)->\(edge.toID)"
            let w = max(1, edge.weight)
            edgeWeight[key] = max(edgeWeight[key, default: 0], w)
            totalWeightByNode[edge.fromID, default: 0] += w
            totalWeightByNode[edge.toID, default: 0] += w
            guard seenPairs.insert(key).inserted else { continue }
            outgoing[edge.fromID, default: []].append(edge.toID)
            incoming[edge.toID, default: []].append(edge.fromID)
        }

        let orderedIDs = overview.modules.sorted {
            ($0.scopePath, $0.label, $0.id) < ($1.scopePath, $1.label, $1.id)
        }.map(\.id)

        // Break cycles deterministically via DFS.
        var visitState: [String: Int] = [:]
        var dagOutgoing: [String: [String]] = [:]
        var dagIncoming: [String: [String]] = [:]

        func dfs(_ u: String) {
            visitState[u] = 1
            let neighbors = (outgoing[u] ?? []).sorted { lhs, rhs in
                let lw = edgeWeight["\(u)->\(lhs)", default: 1]
                let rw = edgeWeight["\(u)->\(rhs)", default: 1]
                if lw != rw { return lw > rw }
                return lhs < rhs
            }
            for v in neighbors {
                let state = visitState[v, default: 0]
                if state == 1 { continue }
                dagOutgoing[u, default: []].append(v)
                dagIncoming[v, default: []].append(u)
                if state == 0 {
                    dfs(v)
                }
            }
            visitState[u] = 2
        }

        let rootsFirst = orderedIDs.sorted { lhs, rhs in
            let lIn = incoming[lhs]?.count ?? 0
            let rIn = incoming[rhs]?.count ?? 0
            let lOut = outgoing[lhs]?.count ?? 0
            let rOut = outgoing[rhs]?.count ?? 0
            let lIsolated = (lIn == 0 && lOut == 0)
            let rIsolated = (rIn == 0 && rOut == 0)
            if lIsolated != rIsolated { return !lIsolated }
            if (lIn == 0) != (rIn == 0) { return lIn == 0 }
            let lWeight = totalWeightByNode[lhs, default: 0]
            let rWeight = totalWeightByNode[rhs, default: 0]
            if lWeight != rWeight { return lWeight > rWeight }
            return lhs < rhs
        }
        for id in rootsFirst where visitState[id, default: 0] == 0 {
            dfs(id)
        }

        // Longest-path topological rank assignment via Kahn's algorithm.
        var remainingIn: [String: Int] = [:]
        for id in orderedIDs {
            remainingIn[id] = dagIncoming[id]?.count ?? 0
        }
        var queue = orderedIDs.filter { remainingIn[$0, default: 0] == 0 }
        var rank: [String: Int] = [:]
        for id in orderedIDs { rank[id] = 0 }
        var head = 0
        while head < queue.count {
            let u = queue[head]
            head += 1
            let uRank = rank[u, default: 0]
            for v in dagOutgoing[u] ?? [] {
                rank[v] = max(rank[v, default: 0], uRank + 1)
                remainingIn[v, default: 1] -= 1
                if remainingIn[v] == 0 {
                    queue.append(v)
                }
            }
        }

        // Move pure sinks to the terminal layer when graph depth >= 2 for crisp architectural layering.
        let maxRank = rank.values.max() ?? 0
        if maxRank >= 2 {
            for id in orderedIDs {
                let inDeg = dagIncoming[id]?.count ?? 0
                let outDeg = dagOutgoing[id]?.count ?? 0
                if inDeg > 0 && outDeg == 0 && rank[id, default: 0] < maxRank {
                    rank[id] = maxRank
                }
            }
        }

        var layers: [Int: [String]] = [:]
        for id in orderedIDs {
            layers[rank[id, default: 0], default: []].append(id)
        }
        let sortedLayerIndices = layers.keys.sorted()

        func isIsolated(_ id: String) -> Bool {
            (incoming[id]?.isEmpty ?? true) && (outgoing[id]?.isEmpty ?? true)
        }

        // Initial left-to-right column build with weighted barycenter ordering.
        var visualColumns: [(layer: Int, nodeIDs: [String])] = []
        var placedRowByID: [String: CGFloat] = [:]

        for layerIndex in sortedLayerIndices {
            let ids = layers[layerIndex] ?? []
            let sortedIDs = ids.sorted { lhs, rhs in
                let lIso = isIsolated(lhs)
                let rIso = isIsolated(rhs)
                if lIso != rIso { return !lIso }

                let lBary = weightedBarycenter(
                    of: lhs,
                    neighbors: dagIncoming[lhs] ?? [],
                    rowByID: placedRowByID,
                    weightLookup: { pred in edgeWeight["\(pred)->\(lhs)", default: 1] }
                )
                let rBary = weightedBarycenter(
                    of: rhs,
                    neighbors: dagIncoming[rhs] ?? [],
                    rowByID: placedRowByID,
                    weightLookup: { pred in edgeWeight["\(pred)->\(rhs)", default: 1] }
                )
                if let lBary, let rBary, abs(lBary - rBary) > 0.01 {
                    return lBary < rBary
                }

                let lWeight = totalWeightByNode[lhs, default: 0]
                let rWeight = totalWeightByNode[rhs, default: 0]
                if lWeight != rWeight { return lWeight > rWeight }

                let lMod = moduleByID[lhs]!
                let rMod = moduleByID[rhs]!
                return (lMod.scopePath, lMod.id) < (rMod.scopePath, rMod.id)
            }

            let maxPerCol: Int
            if sortedLayerIndices.count == 1 && sortedIDs.count > 4 {
                maxPerCol = max(2, Int(ceil(sqrt(Double(sortedIDs.count)))))
            } else {
                maxPerCol = config.maxNodesPerColumn
            }

            if sortedIDs.count <= maxPerCol {
                visualColumns.append((layer: layerIndex, nodeIDs: sortedIDs))
                for (row, id) in sortedIDs.enumerated() {
                    placedRowByID[id] = CGFloat(row)
                }
            } else {
                let colCount = Int(ceil(Double(sortedIDs.count) / Double(maxPerCol)))
                let baseCount = sortedIDs.count / colCount
                let remainder = sortedIDs.count % colCount
                var cursor = 0
                for c in 0..<colCount {
                    let count = baseCount + (c < remainder ? 1 : 0)
                    let slice = Array(sortedIDs[cursor..<(cursor + count)])
                    cursor += count
                    visualColumns.append((layer: layerIndex, nodeIDs: slice))
                    for (row, id) in slice.enumerated() {
                        placedRowByID[id] = CGFloat(row)
                    }
                }
            }
        }

        // Right-to-left weighted barycenter refinement pass to minimize long-span crossings.
        if visualColumns.count > 1 {
            for colIdx in stride(from: visualColumns.count - 2, through: 0, by: -1) {
                let current = visualColumns[colIdx]
                let refined = current.nodeIDs.sorted { lhs, rhs in
                    let lIso = isIsolated(lhs)
                    let rIso = isIsolated(rhs)
                    if lIso != rIso { return !lIso }

                    let lBary = weightedBarycenter(
                        of: lhs,
                        neighbors: dagOutgoing[lhs] ?? [],
                        rowByID: placedRowByID,
                        weightLookup: { succ in edgeWeight["\(lhs)->\(succ)", default: 1] }
                    )
                    let rBary = weightedBarycenter(
                        of: rhs,
                        neighbors: dagOutgoing[rhs] ?? [],
                        rowByID: placedRowByID,
                        weightLookup: { succ in edgeWeight["\(rhs)->\(succ)", default: 1] }
                    )
                    if let lBary, let rBary, abs(lBary - rBary) > 0.01 {
                        return lBary < rBary
                    }
                    let lWeight = totalWeightByNode[lhs, default: 0]
                    let rWeight = totalWeightByNode[rhs, default: 0]
                    if lWeight != rWeight { return lWeight > rWeight }
                    return lhs < rhs
                }
                visualColumns[colIdx] = (layer: current.layer, nodeIDs: refined)
                for (row, id) in refined.enumerated() {
                    placedRowByID[id] = CGFloat(row)
                }
            }
        }

        // Place columns vertically centered against the tallest column.
        let maxRows = visualColumns.map { $0.nodeIDs.count }.max() ?? 1
        let maxColumnHeight =
            CGFloat(maxRows) * config.nodeSize.height
            + CGFloat(max(0, maxRows - 1)) * config.verticalSpacing

        var layoutNodes: [ModuleLayoutNode] = []
        var layoutNodesByID: [String: ModuleLayoutNode] = [:]

        for (colIdx, col) in visualColumns.enumerated() {
            let count = col.nodeIDs.count
            let colHeight =
                CGFloat(count) * config.nodeSize.height
                + CGFloat(max(0, count - 1)) * config.verticalSpacing
            let yOffset = config.padding + (maxColumnHeight - colHeight) / 2.0
            let x = config.padding + CGFloat(colIdx) * (config.nodeSize.width + config.horizontalSpacing)

            for (rowIdx, id) in col.nodeIDs.enumerated() {
                guard let module = moduleByID[id] else { continue }
                let y = yOffset + CGFloat(rowIdx) * (config.nodeSize.height + config.verticalSpacing)
                let frame = CGRect(origin: CGPoint(x: x, y: y), size: config.nodeSize)
                let item = ModuleLayoutNode(
                    module: module,
                    frame: frame,
                    layer: col.layer,
                    column: colIdx,
                    row: rowIdx
                )
                layoutNodes.append(item)
                layoutNodesByID[id] = item
            }
        }

        let maxEdgeWeight = validEdges.map(\.weight).max() ?? 1
        let logDenominator = log1p(Double(max(1, maxEdgeWeight)))

        var layoutEdges: [ModuleLayoutEdge] = []
        for edge in validEdges {
            guard let from = layoutNodesByID[edge.fromID],
                  let to = layoutNodesByID[edge.toID] else {
                continue
            }
            let normalized: CGFloat
            if maxEdgeWeight <= 1 {
                normalized = 0.45
            } else {
                let ratio = log1p(Double(max(1, edge.weight))) / logDenominator
                normalized = CGFloat(min(1.0, max(0.15, ratio)))
            }
            layoutEdges.append(
                buildModuleBezierEdge(edge: edge, from: from, to: to, normalizedWeight: normalized)
            )
        }

        let contentBounds = layoutNodes.reduce(CGRect.null) { acc, item in
            acc.union(item.frame)
        }
        let canvasWidth = max(contentBounds.maxX + config.padding, 680)
        let canvasHeight = max(contentBounds.maxY + config.padding, 440)

        return ModuleGraphLayout(
            nodes: layoutNodes,
            nodesByID: layoutNodesByID,
            edges: layoutEdges,
            canvasSize: CGSize(width: canvasWidth, height: canvasHeight),
            contentBounds: contentBounds,
            maxEdgeWeight: maxEdgeWeight
        )
    }

    public static func computeHighlight(
        for moduleID: String?,
        in overview: ArchitectureOverviewResponse
    ) -> ModuleChainHighlight? {
        guard let moduleID else { return nil }
        let moduleByID = Dictionary(uniqueKeysWithValues: overview.modules.map { ($0.id, $0) })
        guard moduleByID[moduleID] != nil else { return nil }

        var upstreamIDs: Set<String> = []
        var downstreamIDs: Set<String> = []
        var edgeIDs: Set<String> = []
        var upstreamWeight: [String: (weight: Int, relation: String)] = [:]
        var downstreamWeight: [String: (weight: Int, relation: String)] = [:]
        var weightByNeighbor: [String: Int] = [:]

        for edge in overview.edges {
            if edge.toID == moduleID, moduleByID[edge.fromID] != nil {
                upstreamIDs.insert(edge.fromID)
                edgeIDs.insert(edge.id)
                let current = upstreamWeight[edge.fromID]?.weight ?? 0
                upstreamWeight[edge.fromID] = (max(current, edge.weight), edge.relation)
                weightByNeighbor[edge.fromID] = max(weightByNeighbor[edge.fromID, default: 0], edge.weight)
            } else if edge.fromID == moduleID, moduleByID[edge.toID] != nil {
                downstreamIDs.insert(edge.toID)
                edgeIDs.insert(edge.id)
                let current = downstreamWeight[edge.toID]?.weight ?? 0
                downstreamWeight[edge.toID] = (max(current, edge.weight), edge.relation)
                weightByNeighbor[edge.toID] = max(weightByNeighbor[edge.toID, default: 0], edge.weight)
            }
        }

        var highlighted: Set<String> = [moduleID]
        highlighted.formUnion(upstreamIDs)
        highlighted.formUnion(downstreamIDs)

        let upstreamLinks = upstreamWeight.compactMap { id, info -> ModuleDependencyLink? in
            guard let module = moduleByID[id] else { return nil }
            return ModuleDependencyLink(module: module, weight: info.weight, relation: info.relation)
        }.sorted { lhs, rhs in
            if lhs.weight != rhs.weight { return lhs.weight > rhs.weight }
            return lhs.module.label.lowercased() < rhs.module.label.lowercased()
        }

        let downstreamLinks = downstreamWeight.compactMap { id, info -> ModuleDependencyLink? in
            guard let module = moduleByID[id] else { return nil }
            return ModuleDependencyLink(module: module, weight: info.weight, relation: info.relation)
        }.sorted { lhs, rhs in
            if lhs.weight != rhs.weight { return lhs.weight > rhs.weight }
            return lhs.module.label.lowercased() < rhs.module.label.lowercased()
        }

        return ModuleChainHighlight(
            selectedModuleID: moduleID,
            upstreamModuleIDs: upstreamIDs,
            downstreamModuleIDs: downstreamIDs,
            highlightedModuleIDs: highlighted,
            highlightedEdgeIDs: edgeIDs,
            upstreamLinks: upstreamLinks,
            downstreamLinks: downstreamLinks,
            weightByNeighborID: weightByNeighbor
        )
    }

    public static func matchingModuleIDs(
        query: String,
        in overview: ArchitectureOverviewResponse
    ) -> Set<String> {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !trimmed.isEmpty else { return [] }
        return Set(
            overview.modules.compactMap { module in
                let cached = module.cachedExplanation?.oneLiner ?? ""
                let haystack = "\(module.label) \(module.scopePath) \(module.summaryHint) \(cached) \(module.language) \(module.category)".lowercased()
                return haystack.contains(trimmed) ? module.id : nil
            }
        )
    }

    // MARK: - Helpers

    private static func weightedBarycenter(
        of id: String,
        neighbors: [String],
        rowByID: [String: CGFloat],
        weightLookup: (String) -> Int
    ) -> CGFloat? {
        var weightedSum: CGFloat = 0
        var totalWeight: CGFloat = 0
        for neighbor in neighbors {
            guard let row = rowByID[neighbor] else { continue }
            let w = CGFloat(max(1, weightLookup(neighbor)))
            weightedSum += row * w
            totalWeight += w
        }
        guard totalWeight > 0 else { return nil }
        return weightedSum / totalWeight
    }

    private static func buildModuleBezierEdge(
        edge: ModuleEdge,
        from: ModuleLayoutNode,
        to: ModuleLayoutNode,
        normalizedWeight: CGFloat
    ) -> ModuleLayoutEdge {
        if from.column < to.column {
            let start = from.rightAnchor
            let end = to.leftAnchor
            let dx = end.x - start.x
            let colSpan = to.column - from.column
            let curveTension = min(max(dx * 0.42, 48), 220)
            let verticalLift: CGFloat
            if colSpan > 1 {
                let direction: CGFloat = end.y <= start.y ? -1.0 : 1.0
                verticalLift = direction * CGFloat(18 + min(colSpan, 3) * 8)
            } else {
                verticalLift = 0
            }
            let cp1 = CGPoint(x: start.x + curveTension, y: start.y + verticalLift * 0.55)
            let cp2 = CGPoint(x: end.x - curveTension, y: end.y - verticalLift * 0.25)
            return ModuleLayoutEdge(
                edge: edge,
                fromPoint: start,
                toPoint: end,
                controlPoint1: cp1,
                controlPoint2: cp2,
                spansMultipleColumns: colSpan > 1,
                normalizedWeight: normalizedWeight
            )
        } else if from.column == to.column {
            let start = from.rightAnchor
            let end = to.rightAnchor
            let offset: CGFloat = 58
            return ModuleLayoutEdge(
                edge: edge,
                fromPoint: start,
                toPoint: end,
                controlPoint1: CGPoint(x: start.x + offset, y: start.y),
                controlPoint2: CGPoint(x: end.x + offset, y: end.y),
                spansMultipleColumns: false,
                normalizedWeight: normalizedWeight
            )
        } else {
            let start = from.topAnchor
            let end = to.topAnchor
            let arcHeight: CGFloat = 60
            let topY = min(start.y, end.y) - arcHeight
            return ModuleLayoutEdge(
                edge: edge,
                fromPoint: start,
                toPoint: end,
                controlPoint1: CGPoint(x: start.x, y: topY),
                controlPoint2: CGPoint(x: end.x, y: topY),
                spansMultipleColumns: true,
                normalizedWeight: normalizedWeight
            )
        }
    }

    private static func barycenter(
        of id: String,
        incoming: [String: [String]],
        rowByID: [String: CGFloat]
    ) -> CGFloat {
        let preds = (incoming[id] ?? []).compactMap { rowByID[$0] }
        guard !preds.isEmpty else { return 0 }
        return preds.reduce(0, +) / CGFloat(preds.count)
    }

    private static func buildBezierEdge(
        edge: ArchitectureEdge,
        from: LayoutNode,
        to: LayoutNode
    ) -> LayoutEdge {
        if from.column < to.column {
            let start = from.rightAnchor
            let end = to.leftAnchor
            let dx = end.x - start.x
            let colSpan = to.column - from.column
            let curveTension = min(max(dx * 0.44, 42), 180)
            let verticalLift: CGFloat
            if colSpan > 1 {
                // Slight graceful arc when spanning across intermediate columns.
                verticalLift = (end.y < start.y ? -22 : 22)
            } else {
                verticalLift = 0
            }
            let cp1 = CGPoint(x: start.x + curveTension, y: start.y + verticalLift * 0.5)
            let cp2 = CGPoint(x: end.x - curveTension, y: end.y - verticalLift * 0.25)
            return LayoutEdge(
                edge: edge,
                fromPoint: start,
                toPoint: end,
                controlPoint1: cp1,
                controlPoint2: cp2,
                spansMultipleColumns: colSpan > 1
            )
        } else if from.column == to.column {
            // Same-column connection: smooth curve along the right margin.
            let start = from.rightAnchor
            let end = to.rightAnchor
            let offset: CGFloat = 54
            return LayoutEdge(
                edge: edge,
                fromPoint: start,
                toPoint: end,
                controlPoint1: CGPoint(x: start.x + offset, y: start.y),
                controlPoint2: CGPoint(x: end.x + offset, y: end.y),
                spansMultipleColumns: false
            )
        } else {
            // Back-edge (cycle): arc cleanly above the nodes.
            let start = from.topAnchor
            let end = to.topAnchor
            let arcHeight: CGFloat = 56
            let topY = min(start.y, end.y) - arcHeight
            return LayoutEdge(
                edge: edge,
                fromPoint: start,
                toPoint: end,
                controlPoint1: CGPoint(x: start.x, y: topY),
                controlPoint2: CGPoint(x: end.x, y: topY),
                spansMultipleColumns: true
            )
        }
    }
}
