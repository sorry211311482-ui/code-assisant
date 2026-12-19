import XCTest
@testable import CodeAssistantCore

final class ModelsDecodingTests: XCTestCase {
    private let decoder = JSONDecoder()

    func testDecodeHealthResponse() throws {
        let json = """
        {
            "status": "ok",
            "version": "0.1.0",
            "default_model": "deepseek-chat",
            "base_url": "https://api.deepseek.com",
            "api_key_configured": false,
            "db_ready": true
        }
        """
        let health = try decoder.decode(HealthResponse.self, from: Data(json.utf8))
        XCTAssertEqual(health.status, "ok")
        XCTAssertEqual(health.version, "0.1.0")
        XCTAssertEqual(health.defaultModel, "deepseek-chat")
        XCTAssertEqual(health.baseURL, "https://api.deepseek.com")
        XCTAssertFalse(health.apiKeyConfigured)
        XCTAssertTrue(health.dbReady)
        XCTAssertTrue(health.isHealthy)
    }

    func testDecodeRepoListResponse() throws {
        let json = """
        {
            "items": [
                {
                    "repo_id": "repo_16c2e3e54be2413599c4bc39c732dab0",
                    "name": "pi",
                    "root_path": "/Users/sorry/pi",
                    "role": "reference",
                    "language_hint": "typescript"
                },
                {
                    "repo_id": "repo_workspace_01",
                    "name": "my-agent",
                    "root_path": "/Users/sorry/my-agent",
                    "role": "workspace",
                    "language_hint": null
                }
            ]
        }
        """
        let response = try decoder.decode(RepoListResponse.self, from: Data(json.utf8))
        XCTAssertEqual(response.items.count, 2)
        XCTAssertEqual(response.items[0].id, "repo_16c2e3e54be2413599c4bc39c732dab0")
        XCTAssertEqual(response.items[0].role, .reference)
        XCTAssertEqual(response.items[0].languageHint, .typescript)
        XCTAssertEqual(response.items[1].role, .workspace)
        XCTAssertNil(response.items[1].languageHint)
    }

    func testDecodeArchitectureMapResponse() throws {
        let json = """
        {
            "repo_id": "repo_16c2e3e54be2413599c4bc39c732dab0",
            "nodes": [
                {
                    "id": "c270d3650afad73d5fab40c4",
                    "label": "defineFacet",
                    "role_summary": "index.ts 中的 TypeScript 函数，依赖messages、partyKey、Workspace",
                    "file_path": "apps/p4/src/api/v1/index.ts",
                    "start_line": 858,
                    "is_core": true,
                    "mastery": "unread"
                },
                {
                    "id": "7f99524659bc8c113a378b98",
                    "label": "messages",
                    "role_summary": "messages.ts 中的 TypeScript 函数",
                    "file_path": "apps/p4/src/things/messages.ts",
                    "start_line": 12,
                    "is_core": true,
                    "mastery": "mastered"
                }
            ],
            "edges": [
                {
                    "from_id": "c270d3650afad73d5fab40c4",
                    "to_id": "7f99524659bc8c113a378b98",
                    "relation": "imports"
                }
            ],
            "hidden_glue_count": 4116
        }
        """
        let map = try decoder.decode(ArchitectureMapResponse.self, from: Data(json.utf8))
        XCTAssertEqual(map.repoID, "repo_16c2e3e54be2413599c4bc39c732dab0")
        XCTAssertEqual(map.nodes.count, 2)
        XCTAssertEqual(map.edges.count, 1)
        XCTAssertEqual(map.hiddenGlueCount, 4116)
        XCTAssertEqual(map.nodes[0].fileName, "index.ts")
        XCTAssertEqual(map.nodes[0].inferredLanguage, "TypeScript")
        XCTAssertEqual(map.nodes[1].mastery, .mastered)
        XCTAssertEqual(map.edges[0].fromID, "c270d3650afad73d5fab40c4")
        XCTAssertEqual(map.edges[0].toID, "7f99524659bc8c113a378b98")
    }

    func testDecodeFileSliceResponse() throws {
        let json = """
        {
            "repo_id": "repo_16c2e3e54be2413599c4bc39c732dab0",
            "path": "apps/p4/src/things/messages.ts",
            "language": "typescript",
            "total_lines": 197,
            "start_line": 10,
            "end_line": 12,
            "sha256": "69ba2a3ea4be6463a6863b7f806aee8a70cd59241a5695fb0021dba8c89a6f34",
            "content": "line 10\\nline 11\\nline 12",
            "truncated": false
        }
        """
        let slice = try decoder.decode(FileSliceResponse.self, from: Data(json.utf8))
        XCTAssertEqual(slice.path, "apps/p4/src/things/messages.ts")
        XCTAssertEqual(slice.totalLines, 197)
        XCTAssertEqual(slice.startLine, 10)
        XCTAssertEqual(slice.endLine, 12)
        XCTAssertEqual(slice.numberedLines.count, 3)
        XCTAssertEqual(slice.numberedLines[0].number, 10)
        XCTAssertEqual(slice.numberedLines[0].text, "line 10")
        XCTAssertEqual(slice.numberedLines[2].number, 12)
    }

    func testDecodeLearningMemoryListResponse() throws {
        let json = """
        {
            "repo_id": "repo_16c2e3e54be2413599c4bc39c732dab0",
            "items": [
                {
                    "repo_id": "repo_16c2e3e54be2413599c4bc39c732dab0",
                    "node_id": "7f99524659bc8c113a378b98",
                    "module_title": "messages",
                    "one_liner": "UI 可见文案集中定义",
                    "upstream": ["Workspace"],
                    "downstream": [],
                    "mastery": "confused",
                    "confusions": [
                        {
                            "id": "conf_01",
                            "question": "为什么不能直接导入?",
                            "resolved": false,
                            "answer": null
                        }
                    ]
                }
            ]
        }
        """
        let response = try decoder.decode(LearningMemoryListResponse.self, from: Data(json.utf8))
        XCTAssertEqual(response.items.count, 1)
        let item = response.items[0]
        XCTAssertEqual(item.nodeID, "7f99524659bc8c113a378b98")
        XCTAssertEqual(item.oneLiner, "UI 可见文案集中定义")
        XCTAssertEqual(item.mastery, .confused)
        XCTAssertEqual(item.confusions.count, 1)
    }

    func testEncodeLearningMemoryUpsertUsesSnakeCase() throws {
        let req = LearningMemoryUpsertRequest(
            moduleTitle: "messages",
            oneLiner: "集中管理文案",
            upstream: ["Workspace"],
            downstream: ["plugin"],
            mastery: .mastered,
            notes: nil
        )
        let data = try JSONEncoder().encode(req)
        let dict = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(dict["module_title"] as? String, "messages")
        XCTAssertEqual(dict["one_liner"] as? String, "集中管理文案")
        XCTAssertEqual(dict["mastery"] as? String, "mastered")
        XCTAssertEqual(dict["upstream"] as? [String], ["Workspace"])
        XCTAssertEqual(dict["downstream"] as? [String], ["plugin"])
    }

    func testDecodeIdeJumpAndErrorEnvelope() throws {
        let jumpJSON = """
        {
            "editor": "vscode",
            "uri": "vscode://file/Users/sorry/pi/apps/p4/src/things/messages.ts:12",
            "cli_command": "code -g /Users/sorry/pi/apps/p4/src/things/messages.ts:12"
        }
        """
        let jump = try decoder.decode(IdeJumpResponse.self, from: Data(jumpJSON.utf8))
        XCTAssertEqual(jump.editor, "vscode")
        XCTAssertEqual(jump.uri, "vscode://file/Users/sorry/pi/apps/p4/src/things/messages.ts:12")
        XCTAssertEqual(jump.cliCommand, "code -g /Users/sorry/pi/apps/p4/src/things/messages.ts:12")

        let errJSON = """
        {
            "error": {
                "code": "REPO_NOT_FOUND",
                "message": "仓库不存在",
                "hint": "请先挂载仓库",
                "trace_id": "tr_123",
                "details": {}
            }
        }
        """
        let envelope = try decoder.decode(APIErrorEnvelope.self, from: Data(errJSON.utf8))
        XCTAssertEqual(envelope.error.code, "REPO_NOT_FOUND")
        XCTAssertEqual(envelope.error.message, "仓库不存在")
        XCTAssertEqual(envelope.error.hint, "请先挂载仓库")
    }

    func testDecodeArchitectureOverviewAndCachedExplanation() throws {
        let json = """
        {
            "repo_id": "repo_123",
            "layout_kind": "monorepo",
            "modules": [
                {
                    "id": "mod_abc",
                    "label": "packages/agent",
                    "scope_path": "packages/agent",
                    "category": "package",
                    "language": "typescript",
                    "file_count": 6,
                    "symbol_count": 85,
                    "entry_file": "packages/agent/src/index.ts",
                    "entry_line": 1,
                    "summary_hint": "Agent runtime with [Chord](../../packages/chord) and `tools`",
                    "mastery": "unread",
                    "cached_explanation": {
                        "repo_id": "repo_123",
                        "target_id": "mod_abc",
                        "target_kind": "module",
                        "label": "packages/agent",
                        "file_path": "packages/agent/src/index.ts",
                        "content_hash": "0123456789abcdef",
                        "one_liner": "把一次提问和后续工具结果串成连续对话。",
                        "why_exists": "调用方只提交问题，由同一处维护多轮消息的顺序。",
                        "key_concepts": ["消息历史", "工具调用"],
                        "reading_order": ["先看入口导出的 Agent，再看 agent-loop.ts。"],
                        "model": "deepseek-chat",
                        "prompt_version": "node_explain_v1",
                        "updated_at": "2026-12-19T12:00:00Z",
                        "cached": true
                    }
                },
                {
                    "id": "mod_def",
                    "label": "packages/ai",
                    "scope_path": "packages/ai",
                    "category": "package",
                    "language": "typescript",
                    "file_count": 292,
                    "symbol_count": 2150,
                    "entry_file": "packages/ai/src/index.ts",
                    "entry_line": 1,
                    "summary_hint": "Unified LLM API",
                    "mastery": "mastered",
                    "cached_explanation": null
                }
            ],
            "edges": [
                {
                    "from_id": "mod_abc",
                    "to_id": "mod_def",
                    "relation": "depends_on",
                    "weight": 4
                }
            ],
            "hidden_glue_count": 4190
        }
        """

        let overview = try decoder.decode(ArchitectureOverviewResponse.self, from: Data(json.utf8))
        XCTAssertEqual(overview.repoID, "repo_123")
        XCTAssertEqual(overview.layoutKind, "monorepo")
        XCTAssertEqual(overview.modules.count, 2)
        XCTAssertEqual(overview.edges.count, 1)
        XCTAssertEqual(overview.hiddenGlueCount, 4190)

        let agent = overview.modules[0]
        XCTAssertEqual(agent.shortName, "agent")
        XCTAssertEqual(agent.groupPrefix, "packages")
        XCTAssertEqual(agent.displayLanguage, "TypeScript")
        XCTAssertEqual(agent.shortLanguageBadge, "TS")
        XCTAssertEqual(agent.cleanedSummaryHint, "Agent runtime with Chord and tools")
        XCTAssertEqual(agent.preferredCardSummary, "把一次提问和后续工具结果串成连续对话。")
        XCTAssertTrue(agent.hasCachedExplanation)
        XCTAssertEqual(agent.cachedExplanation?.keyConcepts, ["消息历史", "工具调用"])
        XCTAssertEqual(agent.cachedExplanation?.model, "deepseek-chat")
        XCTAssertEqual(agent.cachedExplanation?.cached, true)

        let ai = overview.modules[1]
        XCTAssertNil(ai.cachedExplanation)
        XCTAssertEqual(ai.preferredCardSummary, "Unified LLM API")
        XCTAssertEqual(ai.mastery, .mastered)

        XCTAssertEqual(overview.edges[0].fromID, "mod_abc")
        XCTAssertEqual(overview.edges[0].toID, "mod_def")
        XCTAssertEqual(overview.edges[0].weight, 4)
    }

    func testEncodeExplainRequestAndScopedArchitectureMapRequest() throws {
        let explainReq = ExplainRequest(
            targetID: "mod_abc",
            targetKind: "module",
            label: "packages/agent",
            filePath: "packages/agent/src/index.ts",
            startLine: 1,
            scopePath: "packages/agent",
            upstream: ["packages/coding-agent"],
            downstream: ["packages/ai"],
            forceRefresh: true
        )
        let data = try JSONEncoder().encode(explainReq)
        let dict = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(dict["target_id"] as? String, "mod_abc")
        XCTAssertEqual(dict["target_kind"] as? String, "module")
        XCTAssertEqual(dict["file_path"] as? String, "packages/agent/src/index.ts")
        XCTAssertEqual(dict["start_line"] as? Int, 1)
        XCTAssertEqual(dict["scope_path"] as? String, "packages/agent")
        XCTAssertEqual(dict["upstream"] as? [String], ["packages/coding-agent"])
        XCTAssertEqual(dict["downstream"] as? [String], ["packages/ai"])
        XCTAssertEqual(dict["force_refresh"] as? Bool, true)

        let mapReq = ArchitectureMapRequest(scopePath: "packages/agent", hideGlue: true, maxNodes: 16)
        let mapData = try JSONEncoder().encode(mapReq)
        let mapDict = try XCTUnwrap(JSONSerialization.jsonObject(with: mapData) as? [String: Any])
        XCTAssertEqual(mapDict["scope_path"] as? String, "packages/agent")
        XCTAssertEqual(mapDict["hide_glue"] as? Bool, true)
        XCTAssertEqual(mapDict["max_nodes"] as? Int, 16)
    }

    func testDecodeLLMNotConfiguredErrorEnvelope() throws {
        let json = """
        {
            "error": {
                "code": "LLM_NOT_CONFIGURED",
                "message": "尚未配置 DeepSeek。",
                "hint": "请在后端配置环境变量 DEEPSEEK_API_KEY 后重试。",
                "trace_id": "tr_b9aa8176643948a992ab620498ad2230",
                "details": {}
            }
        }
        """
        let envelope = try decoder.decode(APIErrorEnvelope.self, from: Data(json.utf8))
        XCTAssertEqual(envelope.error.code, "LLM_NOT_CONFIGURED")
        XCTAssertEqual(envelope.error.hint, "请在后端配置环境变量 DEEPSEEK_API_KEY 后重试。")

        let apiErr = APIError.httpError(statusCode: 503, envelope: envelope.error)
        let mapped = ExplanationStateMapper.state(for: apiErr)
        if case .llmNotConfigured(let msg) = mapped {
            XCTAssertTrue(msg.contains("DEEPSEEK_API_KEY"))
        } else {
            XCTFail("Expected .llmNotConfigured, got \(mapped)")
        }
    }
}
