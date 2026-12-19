import CoreGraphics
import XCTest
@testable import CodeAssistantCore

final class GraphLayoutEngineTests: XCTestCase {
    private func makeNode(
        id: String,
        label: String? = nil,
        filePath: String? = nil,
        startLine: Int = 1,
        mastery: Mastery = .unread
    ) -> ArchitectureNode {
        ArchitectureNode(
            id: id,
            label: label ?? id,
            roleSummary: "\(id) summary",
            filePath: filePath ?? "src/\(id).ts",
            startLine: startLine,
            isCore: true,
            mastery: mastery
        )
    }

    private func assertNoOverlaps(_ layout: GraphLayout, minGap: CGFloat = 8, file: StaticString = #filePath, line: UInt = #line) {
        for i in 0..<layout.nodes.count {
            for j in (i + 1)..<layout.nodes.count {
                let a = layout.nodes[i].frame.insetBy(dx: -minGap / 2, dy: -minGap / 2)
                let b = layout.nodes[j].frame.insetBy(dx: -minGap / 2, dy: -minGap / 2)
                XCTAssertFalse(
                    a.intersects(b),
                    "Nodes \(layout.nodes[i].node.id) (\(layout.nodes[i].frame)) and \(layout.nodes[j].node.id) (\(layout.nodes[j].frame)) overlap or violate gap",
                    file: file,
                    line: line
                )
            }
        }
    }

    func testEmptyGraphProducesValidEmptyLayout() {
        let map = ArchitectureMapResponse(repoID: "r1", nodes: [], edges: [], hiddenGlueCount: 0)
        let layout = GraphLayoutEngine.layout(map: map)
        XCTAssertTrue(layout.nodes.isEmpty)
        XCTAssertTrue(layout.edges.isEmpty)
        XCTAssertGreaterThan(layout.canvasSize.width, 0)
        XCTAssertGreaterThan(layout.canvasSize.height, 0)
    }

    func testLinearChainOrdersLeftToRight() {
        let nodes = ["a", "b", "c", "d"].map { makeNode(id: $0) }
        let edges = [
            ArchitectureEdge(fromID: "a", toID: "b", relation: "calls"),
            ArchitectureEdge(fromID: "b", toID: "c", relation: "calls"),
            ArchitectureEdge(fromID: "c", toID: "d", relation: "calls"),
        ]
        let map = ArchitectureMapResponse(repoID: "r1", nodes: nodes, edges: edges, hiddenGlueCount: 5)
        let layout = GraphLayoutEngine.layout(map: map)

        XCTAssertEqual(layout.nodes.count, 4)
        XCTAssertEqual(layout.edges.count, 3)
        assertNoOverlaps(layout)

        let ax = layout.nodesByID["a"]!.frame.minX
        let bx = layout.nodesByID["b"]!.frame.minX
        let cx = layout.nodesByID["c"]!.frame.minX
        let dx = layout.nodesByID["d"]!.frame.minX
        XCTAssertLessThan(ax, bx)
        XCTAssertLessThan(bx, cx)
        XCTAssertLessThan(cx, dx)
    }

    func testRealPi16NodeHubAndSpokeLayoutHasZeroOverlapAndCompactAspect() {
        let nodes: [ArchitectureNode] = [
            makeNode(id: "defineFacet", filePath: "apps/p4/src/api/v1/index.ts", startLine: 858),
            makeNode(id: "messages", filePath: "apps/p4/src/things/messages.ts", startLine: 12),
            makeNode(id: "partyKey", filePath: "apps/p4/src/things/contract.ts", startLine: 329),
            makeNode(id: "Workspace", filePath: "apps/p4/src/things/workspace.ts", startLine: 131),
            makeNode(id: "sourceKey", filePath: "apps/p4/src/things/contract.ts", startLine: 366),
            makeNode(id: "Source", filePath: "apps/p4/src/things/contract.ts", startLine: 138),
            makeNode(id: "pathParts", filePath: "apps/p4/src/api/v1/shared/full-paths.ts", startLine: 91),
            makeNode(id: "Rung", filePath: "apps/p4/src/things/rungs.ts", startLine: 10),
            makeNode(id: "collect", filePath: "apps/p4/src/things/collect.ts", startLine: 15),
            makeNode(id: "Pi", filePath: "apps/p4/src/things/workspace.ts", startLine: 371),
            makeNode(id: "ConfigLayer", filePath: "apps/p4/src/api/v1/shared/config-layer.ts", startLine: 11),
            makeNode(id: "configSourceText", filePath: "apps/p4/src/api/v1/shared/config-layer.ts", startLine: 33),
            makeNode(id: "Question", filePath: "apps/p4/src/things/request-question.ts", startLine: 9),
            makeNode(id: "NO_KIND", filePath: "apps/p4/src/things/contract.ts", startLine: 54),
            makeNode(id: "Party", filePath: "apps/p4/src/things/contract.ts", startLine: 164),
            makeNode(id: "PluginPath", filePath: "apps/p4/src/api/v1/shared/ids.ts", startLine: 78),
        ]
        var edges: [ArchitectureEdge] = nodes.dropFirst().map {
            ArchitectureEdge(fromID: "defineFacet", toID: $0.id, relation: "imports")
        }
        edges.append(contentsOf: [
            ArchitectureEdge(fromID: "Workspace", toID: "messages", relation: "calls"),
            ArchitectureEdge(fromID: "Workspace", toID: "Rung", relation: "imports"),
            ArchitectureEdge(fromID: "Workspace", toID: "Party", relation: "imports"),
            ArchitectureEdge(fromID: "Question", toID: "messages", relation: "calls"),
        ])

        let map = ArchitectureMapResponse(repoID: "repo_pi", nodes: nodes, edges: edges, hiddenGlueCount: 4116)
        let layout = GraphLayoutEngine.layout(map: map)

        XCTAssertEqual(layout.nodes.count, 16)
        XCTAssertEqual(layout.edges.count, 19)
        assertNoOverlaps(layout, minGap: 14)

        // Entry hub should be strictly left of intermediate orchestrators, which are left of shared leaves.
        let rootX = layout.nodesByID["defineFacet"]!.frame.minX
        let workspaceX = layout.nodesByID["Workspace"]!.frame.minX
        let messagesX = layout.nodesByID["messages"]!.frame.minX
        XCTAssertLessThan(rootX, workspaceX)
        XCTAssertLessThan(workspaceX, messagesX)

        // Layout should not turn into a giant 15-node single vertical tower (> 1200pt tall).
        XCTAssertLessThan(layout.canvasSize.height, 950)
        XCTAssertLessThan(layout.canvasSize.width, 1800)

        // Deterministic layout across repeated runs
        let layout2 = GraphLayoutEngine.layout(map: map)
        XCTAssertEqual(layout.nodes.map(\.frame), layout2.nodes.map(\.frame))
    }

    func testCyclicGraphDoesNotHangAndHasNoOverlap() {
        let nodes = ["n1", "n2", "n3"].map { makeNode(id: $0) }
        let edges = [
            ArchitectureEdge(fromID: "n1", toID: "n2", relation: "calls"),
            ArchitectureEdge(fromID: "n2", toID: "n3", relation: "calls"),
            ArchitectureEdge(fromID: "n3", toID: "n1", relation: "imports"),
        ]
        let map = ArchitectureMapResponse(repoID: "r_cycle", nodes: nodes, edges: edges, hiddenGlueCount: 0)
        let layout = GraphLayoutEngine.layout(map: map)
        XCTAssertEqual(layout.nodes.count, 3)
        XCTAssertEqual(layout.edges.count, 3)
        assertNoOverlaps(layout)
    }

    func testDisconnectedNodesArrangeInGridWithoutOverlap() {
        let nodes = (1...10).map { makeNode(id: "mod_\($0)") }
        let map = ArchitectureMapResponse(repoID: "r_disc", nodes: nodes, edges: [], hiddenGlueCount: 0)
        let layout = GraphLayoutEngine.layout(map: map)
        XCTAssertEqual(layout.nodes.count, 10)
        assertNoOverlaps(layout)
        let uniqueColumns = Set(layout.nodes.map(\.column))
        XCTAssertGreaterThan(uniqueColumns.count, 1)
    }

    func testChainHighlightComputesDirectUpstreamAndDownstream() {
        let nodes = ["root", "mid", "leaf1", "leaf2", "unrelated"].map { makeNode(id: $0) }
        let edges = [
            ArchitectureEdge(fromID: "root", toID: "mid", relation: "imports"),
            ArchitectureEdge(fromID: "mid", toID: "leaf1", relation: "calls"),
            ArchitectureEdge(fromID: "mid", toID: "leaf2", relation: "imports"),
            ArchitectureEdge(fromID: "root", toID: "unrelated", relation: "imports"),
        ]
        let map = ArchitectureMapResponse(repoID: "r1", nodes: nodes, edges: edges, hiddenGlueCount: 0)

        let highlight = GraphLayoutEngine.computeHighlight(for: "mid", in: map)
        XCTAssertNotNil(highlight)
        XCTAssertEqual(highlight?.selectedNodeID, "mid")
        XCTAssertEqual(highlight?.upstreamNodeIDs, ["root"])
        XCTAssertEqual(highlight?.downstreamNodeIDs, ["leaf1", "leaf2"])
        XCTAssertEqual(highlight?.highlightedNodeIDs, ["root", "mid", "leaf1", "leaf2"])
        XCTAssertFalse(highlight!.highlightedNodeIDs.contains("unrelated"))
        XCTAssertEqual(highlight?.highlightedEdgeIDs.count, 3)

        XCTAssertNil(GraphLayoutEngine.computeHighlight(for: nil, in: map))
    }

    func testSearchMatchingFindsByLabelPathAndSummary() {
        let nodes = [
            makeNode(id: "1", label: "Workspace", filePath: "apps/p4/src/things/workspace.ts"),
            makeNode(id: "2", label: "messages", filePath: "apps/p4/src/things/messages.ts"),
        ]
        let map = ArchitectureMapResponse(repoID: "r1", nodes: nodes, edges: [], hiddenGlueCount: 0)

        XCTAssertEqual(GraphLayoutEngine.matchingNodeIDs(query: "work", in: map), ["1"])
        XCTAssertEqual(GraphLayoutEngine.matchingNodeIDs(query: "messages.ts", in: map), ["2"])
        XCTAssertEqual(GraphLayoutEngine.matchingNodeIDs(query: "   ", in: map), [])
    }
}
