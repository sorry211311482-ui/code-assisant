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
}
