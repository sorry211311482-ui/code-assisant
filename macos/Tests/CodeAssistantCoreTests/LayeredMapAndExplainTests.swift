import CoreGraphics
import Foundation
import XCTest
@testable import CodeAssistantCore

private final class MockURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (HTTPURLResponse, Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

final class LayeredMapAndExplainTests: XCTestCase {
    private func makeMockClient() -> CodeAssistantAPIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockURLProtocol.self]
        let session = URLSession(configuration: config)
        return CodeAssistantAPIClient(baseURL: URL(string: "http://127.0.0.1:8000")!, session: session)
    }

    private func makeModule(
        id: String,
        label: String,
        category: String = "package",
        language: String = "typescript",
        files: Int = 20,
        cached: NodeExplanation? = nil
    ) -> ModuleNode {
        ModuleNode(
            id: id,
            label: label,
            scopePath: label,
            category: category,
            language: language,
            fileCount: files,
            symbolCount: files * 10,
            entryFile: "\(label)/src/index.ts",
            entryLine: 1,
            summaryHint: "Summary of \(label)",
            mastery: .unread,
            cachedExplanation: cached
        )
    }

    private func assertNoModuleOverlaps(
        _ layout: ModuleGraphLayout,
        minGap: CGFloat = 12,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        for i in 0..<layout.nodes.count {
            for j in (i + 1)..<layout.nodes.count {
                let a = layout.nodes[i].frame.insetBy(dx: -minGap / 2, dy: -minGap / 2)
                let b = layout.nodes[j].frame.insetBy(dx: -minGap / 2, dy: -minGap / 2)
                XCTAssertFalse(
                    a.intersects(b),
                    "Modules \(layout.nodes[i].module.label) and \(layout.nodes[j].module.label) overlap",
                    file: file,
                    line: line
                )
            }
        }
    }

    // MARK: - L1 16-module + 42-edge real pi layout test

    func testRealPi16Module42EdgeOverviewLayoutHasZeroOverlapAndOrderedWeights() {
        let specs: [(String, String, String, Int)] = [
            ("apps/p2", "app", "typescript", 627),
            ("apps/p4", "app", "typescript", 1913),
            ("packages/ai", "package", "typescript", 292),
            ("packages/durable", "package", "typescript", 115),
            ("packages/schema", "package", "typescript", 43),
            ("packages/coding-agent", "package", "typescript", 269),
            ("packages/chord", "package", "typescript", 381),
            ("packages/mcp", "package", "typescript", 32),
            ("packages/evals", "package", "typescript", 28),
            ("packages/codemode", "package", "typescript", 18),
            ("packages/telemetry", "package", "typescript", 8),
            ("packages/env", "package", "rust", 68),
            ("packages/agent", "package", "typescript", 6),
            ("packages/tui", "package", "typescript", 47),
            ("apps/p4-mac", "app", "python", 2),
            ("apps/p4-windows", "app", "javascript", 1),
        ]
        let modules = specs.map { makeModule(id: "mod_\($0.0)", label: $0.0, category: $0.1, language: $0.2, files: $0.3) }

        let edgeSpecs: [(String, String, Int)] = [
            ("apps/p4", "packages/chord", 126),
            ("apps/p2", "packages/schema", 118),
            ("packages/coding-agent", "packages/tui", 91),
            ("apps/p2", "packages/durable", 86),
            ("packages/coding-agent", "packages/ai", 71),
            ("packages/durable", "packages/chord", 70),
            ("apps/p2", "packages/chord", 57),
            ("apps/p2", "packages/tui", 57),
            ("apps/p2", "packages/ai", 51),
            ("apps/p4", "packages/durable", 32),
            ("packages/coding-agent", "packages/agent", 31),
            ("packages/chord", "packages/telemetry", 28),
            ("packages/durable", "packages/ai", 20),
            ("apps/p2", "packages/env", 13),
            ("packages/durable", "packages/schema", 11),
            ("apps/p4", "packages/ai", 10),
            ("packages/coding-agent", "packages/mcp", 10),
            ("apps/p2", "packages/mcp", 8),
            ("packages/durable", "packages/telemetry", 8),
            ("packages/evals", "packages/ai", 7),
            ("apps/p4", "packages/schema", 6),
            ("packages/chord", "packages/schema", 6),
            ("packages/env", "packages/durable", 6),
            ("packages/evals", "packages/coding-agent", 6),
            ("apps/p2", "packages/codemode", 5),
            ("packages/ai", "packages/schema", 5),
            ("packages/durable", "packages/codemode", 5),
            ("packages/env", "packages/chord", 5),
            ("apps/p2", "packages/telemetry", 4),
            ("packages/agent", "packages/ai", 4),
            ("packages/coding-agent", "packages/codemode", 4),
            ("apps/p4", "packages/env", 3),
            ("apps/p4", "packages/telemetry", 3),
            ("packages/evals", "packages/mcp", 3),
            ("apps/p4", "packages/codemode", 2),
            ("apps/p4", "packages/mcp", 2),
            ("packages/ai", "packages/telemetry", 2),
            ("packages/agent", "packages/schema", 1),
            ("packages/coding-agent", "packages/schema", 1),
            ("packages/evals", "packages/agent", 1),
            ("packages/evals", "packages/codemode", 1),
            ("packages/mcp", "packages/schema", 1),
        ]
        XCTAssertEqual(edgeSpecs.count, 42)

        let edges = edgeSpecs.map {
            ModuleEdge(fromID: "mod_\($0.0)", toID: "mod_\($0.1)", relation: "depends_on", weight: $0.2)
        }
        let overview = ArchitectureOverviewResponse(
            repoID: "repo_pi",
            layoutKind: "monorepo",
            modules: modules,
            edges: edges,
            hiddenGlueCount: 4190
        )

        let layout = GraphLayoutEngine.layout(overview: overview)
        XCTAssertEqual(layout.nodes.count, 16)
        XCTAssertEqual(layout.edges.count, 42)
        XCTAssertEqual(layout.maxEdgeWeight, 126)
        assertNoModuleOverlaps(layout, minGap: 16)

        // Entry apps are strictly left of mid-tier packages, which are left of foundational leaves.
        let p4X = layout.nodesByID["mod_apps/p4"]!.frame.minX
        let codingAgentX = layout.nodesByID["mod_packages/coding-agent"]!.frame.minX
        let agentX = layout.nodesByID["mod_packages/agent"]!.frame.minX
        let aiX = layout.nodesByID["mod_packages/ai"]!.frame.minX
        let schemaX = layout.nodesByID["mod_packages/schema"]!.frame.minX
        XCTAssertLessThan(p4X, codingAgentX)
        XCTAssertLessThan(codingAgentX, agentX)
        XCTAssertLessThan(agentX, aiX)
        XCTAssertLessThan(aiX, schemaX)

        // Edge normalized weight strictly increases for heavier weight.
        let heavyEdge = layout.edges.first { $0.edge.weight == 126 }!
        let lightEdge = layout.edges.first { $0.edge.weight == 1 }!
        XCTAssertGreaterThan(heavyEdge.normalizedWeight, lightEdge.normalizedWeight)

        // Highlight for coding-agent lists downstream sorted by weight descending.
        let highlight = GraphLayoutEngine.computeHighlight(for: "mod_packages/coding-agent", in: overview)
        XCTAssertNotNil(highlight)
        XCTAssertEqual(highlight?.upstreamLinks.map(\.module.label), ["packages/evals"])
        XCTAssertEqual(
            highlight?.downstreamLinks.map { "\($0.module.label):\($0.weight)" },
            [
                "packages/tui:91",
                "packages/ai:71",
                "packages/agent:31",
                "packages/mcp:10",
                "packages/codemode:4",
                "packages/schema:1",
            ]
        )

        // Deterministic layout
        let layout2 = GraphLayoutEngine.layout(overview: overview)
        XCTAssertEqual(layout.nodes.map(\.frame), layout2.nodes.map(\.frame))
    }

    // MARK: - L1 <-> L2 Navigation State & Metadata Formatting

    func testLayeredNavigationDrillDownAndReturnToOverview() {
        var nav = LayeredNavigationState()
        XCTAssertEqual(nav.level, .overview)

        let agent = makeModule(id: "mod_agent", label: "packages/agent", files: 6)
        nav.enterModule(agent)
        XCTAssertEqual(nav.level, .moduleDetail(scopePath: "packages/agent", moduleLabel: "packages/agent"))
        XCTAssertEqual(nav.lastEnteredModuleID, "mod_agent")

        let overview = ArchitectureOverviewResponse(
            repoID: "r1",
            layoutKind: "monorepo",
            modules: [agent],
            edges: [ModuleEdge(fromID: "mod_agent", toID: "mod_ai", relation: "depends_on", weight: 4)],
            hiddenGlueCount: 4190
        )
        let detailMap = ArchitectureMapResponse(
            repoID: "r1",
            nodes: [
                ArchitectureNode(
                    id: "n1",
                    label: "Agent",
                    roleSummary: "Agent class",
                    filePath: "packages/agent/src/agent.ts",
                    startLine: 196,
                    isCore: true,
                    mastery: .unread
                ),
            ],
            edges: [ArchitectureEdge(fromID: "n1", toID: "n2", relation: "calls")],
            hiddenGlueCount: 12
        )

        let l2Summary = LayeredNavigationState.formatMetadataSummary(
            repoName: "pi",
            level: nav.level,
            overview: overview,
            detailMap: detailMap
        )
        XCTAssertEqual(l2Summary, "packages/agent · 1 个核心符号 · 1 条调用")

        nav.returnToOverview()
        XCTAssertEqual(nav.level, .overview)

        let l1Summary = LayeredNavigationState.formatMetadataSummary(
            repoName: "pi",
            level: nav.level,
            overview: overview,
            detailMap: detailMap
        )
        XCTAssertEqual(l1Summary, "pi · 1 个模块 · 1 条依赖 · 已过滤 4,190 项")

        nav.resetForRepoSwitch()
        XCTAssertNil(nav.lastEnteredModuleID)
    }

    // MARK: - Cache Hit vs 503/403/429/502 Explanation Error Mapping

    func testExplanationStateMapperHandlesCacheHitAndAllErrorCodes() {
        let explanation = NodeExplanation(
            repoID: "r1",
            targetID: "mod_agent",
            targetKind: "module",
            label: "packages/agent",
            filePath: "packages/agent/src/index.ts",
            contentHash: "abc",
            oneLiner: "管理多轮对话和工具调用循环。",
            whyExists: "把状态与模型流式调用解耦。",
            keyConcepts: ["AgentLoop"],
            readingOrder: ["先看 Agent 类"],
            model: "deepseek-chat",
            promptVersion: "node_explain_v1",
            updatedAt: "2026-12-19T12:00:00Z",
            cached: true
        )

        let cachedMod = makeModule(id: "mod_agent", label: "packages/agent", cached: explanation)
        XCTAssertEqual(ExplanationStateMapper.initialState(for: cachedMod), .loaded(explanation))

        let uncachedMod = makeModule(id: "mod_ai", label: "packages/ai", cached: nil)
        XCTAssertEqual(ExplanationStateMapper.initialState(for: uncachedMod), .uncached)

        let err503 = APIError.httpError(
            statusCode: 503,
            envelope: APIErrorBody(code: "LLM_NOT_CONFIGURED", message: "尚未配置 DeepSeek。")
        )
        if case .llmNotConfigured(let msg) = ExplanationStateMapper.state(for: err503) {
            XCTAssertTrue(msg.contains("DEEPSEEK_API_KEY"))
        } else {
            XCTFail("Expected llmNotConfigured")
        }

        let err403 = APIError.httpError(
            statusCode: 403,
            envelope: APIErrorBody(code: "PROMPT_INJECTION_BLOCKED", message: "检测到提示注入")
        )
        if case .promptInjectionBlocked(let msg) = ExplanationStateMapper.state(for: err403) {
            XCTAssertTrue(msg.contains("检测到提示注入"))
        } else {
            XCTFail("Expected promptInjectionBlocked")
        }

        let err429 = APIError.httpError(
            statusCode: 429,
            envelope: APIErrorBody(code: "LLM_BUDGET_EXCEEDED", message: "导读并发已满")
        )
        XCTAssertEqual(ExplanationStateMapper.state(for: err429), .budgetExceeded(message: "导读并发已满"))

        let err502 = APIError.httpError(
            statusCode: 502,
            envelope: APIErrorBody(code: "LLM_UPSTREAM_ERROR", message: "上游超时", hint: "请稍后重试")
        )
        XCTAssertEqual(ExplanationStateMapper.state(for: err502), .upstreamError(message: "上游超时（请稍后重试）"))
    }

    // MARK: - APIClient Mock Transport Tests

    func testAPIClientFetchCachedExplanationReturnsNilOn404() async throws {
        let client = makeMockClient()
        MockURLProtocol.handler = { request in
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/repos/repo_1/explain/mod_missing")
            let body = """
            {"error":{"code":"EXPLANATION_NOT_FOUND","message":"尚无缓存导读。"}}
            """
            let resp = HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: nil, headerFields: nil)!
            return (resp, Data(body.utf8))
        }

        let result = try await client.fetchCachedExplanation(repoID: "repo_1", targetID: "mod_missing")
        XCTAssertNil(result)
    }

    func testAPIClientGenerateExplanationSurfaces503Envelope() async throws {
        let client = makeMockClient()
        MockURLProtocol.handler = { request in
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.path, "/api/repos/repo_1/explain")
            let body = """
            {"error":{"code":"LLM_NOT_CONFIGURED","message":"尚未配置 DeepSeek。","hint":"请配置 DEEPSEEK_API_KEY"}}
            """
            let resp = HTTPURLResponse(url: request.url!, statusCode: 503, httpVersion: nil, headerFields: nil)!
            return (resp, Data(body.utf8))
        }

        let req = ExplainRequest(
            targetID: "mod_agent",
            targetKind: "module",
            label: "packages/agent",
            filePath: "packages/agent/src/index.ts"
        )
        do {
            _ = try await client.generateExplanation(repoID: "repo_1", request: req)
            XCTFail("Should have thrown APIError.httpError(503)")
        } catch let error as APIError {
            XCTAssertEqual(error.statusCode, 503)
            XCTAssertEqual(error.errorCode, "LLM_NOT_CONFIGURED")
        }
    }
}
