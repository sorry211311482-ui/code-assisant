import Foundation

public struct HealthResponse: Codable, Equatable, Sendable {
    public let status: String
    public let version: String
    public let defaultModel: String
    public let baseURL: String
    public let apiKeyConfigured: Bool
    public let dbReady: Bool

    public var isHealthy: Bool {
        status.lowercased() == "ok" && dbReady
    }

    public init(
        status: String,
        version: String,
        defaultModel: String,
        baseURL: String,
        apiKeyConfigured: Bool,
        dbReady: Bool
    ) {
        self.status = status
        self.version = version
        self.defaultModel = defaultModel
        self.baseURL = baseURL
        self.apiKeyConfigured = apiKeyConfigured
        self.dbReady = dbReady
    }

    enum CodingKeys: String, CodingKey {
        case status
        case version
        case defaultModel = "default_model"
        case baseURL = "base_url"
        case apiKeyConfigured = "api_key_configured"
        case dbReady = "db_ready"
    }
}

public enum RepoRole: String, Codable, CaseIterable, Identifiable, Sendable {
    case reference
    case workspace

    public var id: String { rawValue }

    public var displayTitle: String {
        switch self {
        case .reference: return "参考仓（只读）"
        case .workspace: return "我的项目（工作仓）"
        }
    }

    public var shortBadge: String {
        switch self {
        case .reference: return "参考仓"
        case .workspace: return "工作仓"
        }
    }
}

public enum LanguageHint: String, Codable, CaseIterable, Identifiable, Sendable {
    case python
    case typescript
    case mixed

    public var id: String { rawValue }

    public var displayTitle: String {
        switch self {
        case .python: return "Python"
        case .typescript: return "TypeScript"
        case .mixed: return "混合语言"
        }
    }
}

public struct RepoInfo: Codable, Identifiable, Equatable, Hashable, Sendable {
    public let repoID: String
    public let name: String
    public let rootPath: String
    public let role: RepoRole
    public let languageHint: LanguageHint?

    public var id: String { repoID }

    public init(
        repoID: String,
        name: String,
        rootPath: String,
        role: RepoRole,
        languageHint: LanguageHint? = nil
    ) {
        self.repoID = repoID
        self.name = name
        self.rootPath = rootPath
        self.role = role
        self.languageHint = languageHint
    }

    enum CodingKeys: String, CodingKey {
        case repoID = "repo_id"
        case name
        case rootPath = "root_path"
        case role
        case languageHint = "language_hint"
    }
}

public struct RepoListResponse: Codable, Equatable, Sendable {
    public let items: [RepoInfo]

    public init(items: [RepoInfo]) {
        self.items = items
    }
}

public struct MountRepoRequest: Codable, Equatable, Sendable {
    public let name: String
    public let rootPath: String
    public let role: RepoRole
    public let languageHint: LanguageHint?

    public init(name: String, rootPath: String, role: RepoRole, languageHint: LanguageHint? = nil) {
        self.name = name
        self.rootPath = rootPath
        self.role = role
        self.languageHint = languageHint
    }

    enum CodingKeys: String, CodingKey {
        case name
        case rootPath = "root_path"
        case role
        case languageHint = "language_hint"
    }
}

public enum Mastery: String, Codable, CaseIterable, Identifiable, Sendable {
    case unread
    case confused
    case mastered

    public var id: String { rawValue }

    public var displayTitle: String {
        switch self {
        case .unread: return "待读"
        case .confused: return "有困惑"
        case .mastered: return "已掌握"
        }
    }
}

public struct ArchitectureNode: Codable, Identifiable, Equatable, Hashable, Sendable {
    public let id: String
    public let label: String
    public let roleSummary: String
    public let filePath: String
    public let startLine: Int
    public let isCore: Bool
    public var mastery: Mastery

    public var fileName: String {
        (filePath as NSString).lastPathComponent
    }

    public var directoryPath: String {
        let dir = (filePath as NSString).deletingLastPathComponent
        return dir == "." ? "" : dir
    }

    public var inferredLanguage: String {
        let ext = (filePath as NSString).pathExtension.lowercased()
        switch ext {
        case "ts", "tsx", "mts", "cts": return "TypeScript"
        case "js", "jsx", "mjs", "cjs": return "JavaScript"
        case "py": return "Python"
        case "swift": return "Swift"
        case "rs": return "Rust"
        case "go": return "Go"
        default: return ext.isEmpty ? "Code" : ext.uppercased()
        }
    }

    public init(
        id: String,
        label: String,
        roleSummary: String,
        filePath: String,
        startLine: Int,
        isCore: Bool,
        mastery: Mastery
    ) {
        self.id = id
        self.label = label
        self.roleSummary = roleSummary
        self.filePath = filePath
        self.startLine = startLine
        self.isCore = isCore
        self.mastery = mastery
    }

    enum CodingKeys: String, CodingKey {
        case id
        case label
        case roleSummary = "role_summary"
        case filePath = "file_path"
        case startLine = "start_line"
        case isCore = "is_core"
        case mastery
    }
}

public struct ArchitectureEdge: Codable, Identifiable, Equatable, Hashable, Sendable {
    public let fromID: String
    public let toID: String
    public let relation: String

    public var id: String { "\(fromID)->\(toID):\(relation)" }

    public init(fromID: String, toID: String, relation: String) {
        self.fromID = fromID
        self.toID = toID
        self.relation = relation
    }

    enum CodingKeys: String, CodingKey {
        case fromID = "from_id"
        case toID = "to_id"
        case relation
    }
}

public struct ArchitectureMapResponse: Codable, Equatable, Sendable {
    public let repoID: String
    public var nodes: [ArchitectureNode]
    public let edges: [ArchitectureEdge]
    public let hiddenGlueCount: Int

    public init(
        repoID: String,
        nodes: [ArchitectureNode],
        edges: [ArchitectureEdge],
        hiddenGlueCount: Int
    ) {
        self.repoID = repoID
        self.nodes = nodes
        self.edges = edges
        self.hiddenGlueCount = hiddenGlueCount
    }

    enum CodingKeys: String, CodingKey {
        case repoID = "repo_id"
        case nodes
        case edges
        case hiddenGlueCount = "hidden_glue_count"
    }
}

public struct ArchitectureMapRequest: Codable, Equatable, Sendable {
    public let entryHint: String?
    public let hideGlue: Bool
    public let maxNodes: Int

    public init(entryHint: String? = nil, hideGlue: Bool = true, maxNodes: Int = 16) {
        self.entryHint = entryHint
        self.hideGlue = hideGlue
        self.maxNodes = maxNodes
    }

    enum CodingKeys: String, CodingKey {
        case entryHint = "entry_hint"
        case hideGlue = "hide_glue"
        case maxNodes = "max_nodes"
    }
}

public struct SourceCodeLine: Identifiable, Equatable, Sendable {
    public let number: Int
    public let text: String
    public var id: Int { number }

    public init(number: Int, text: String) {
        self.number = number
        self.text = text
    }
}

public struct FileSliceResponse: Codable, Equatable, Sendable {
    public let repoID: String
    public let path: String
    public let language: String
    public let totalLines: Int
    public let startLine: Int
    public let endLine: Int
    public let sha256: String
    public let content: String
    public let truncated: Bool?

    public var numberedLines: [SourceCodeLine] {
        guard !content.isEmpty else { return [] }
        let rawLines = content.split(separator: "\n", omittingEmptySubsequences: false)
        return rawLines.enumerated().map { offset, line in
            SourceCodeLine(number: startLine + offset, text: String(line))
        }
    }

    public init(
        repoID: String,
        path: String,
        language: String,
        totalLines: Int,
        startLine: Int,
        endLine: Int,
        sha256: String,
        content: String,
        truncated: Bool? = nil
    ) {
        self.repoID = repoID
        self.path = path
        self.language = language
        self.totalLines = totalLines
        self.startLine = startLine
        self.endLine = endLine
        self.sha256 = sha256
        self.content = content
        self.truncated = truncated
    }

    enum CodingKeys: String, CodingKey {
        case repoID = "repo_id"
        case path
        case language
        case totalLines = "total_lines"
        case startLine = "start_line"
        case endLine = "end_line"
        case sha256
        case content
        case truncated
    }
}

public struct ConfusionNote: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let question: String
    public let resolved: Bool
    public let answer: String?

    public init(id: String, question: String, resolved: Bool, answer: String? = nil) {
        self.id = id
        self.question = question
        self.resolved = resolved
        self.answer = answer
    }
}

public struct LearningMemoryItem: Codable, Identifiable, Equatable, Sendable {
    public let repoID: String
    public let nodeID: String
    public let moduleTitle: String
    public let oneLiner: String
    public let upstream: [String]
    public let downstream: [String]
    public let mastery: Mastery
    public let confusions: [ConfusionNote]

    public var id: String { "\(repoID):\(nodeID)" }

    public init(
        repoID: String,
        nodeID: String,
        moduleTitle: String,
        oneLiner: String,
        upstream: [String] = [],
        downstream: [String] = [],
        mastery: Mastery = .unread,
        confusions: [ConfusionNote] = []
    ) {
        self.repoID = repoID
        self.nodeID = nodeID
        self.moduleTitle = moduleTitle
        self.oneLiner = oneLiner
        self.upstream = upstream
        self.downstream = downstream
        self.mastery = mastery
        self.confusions = confusions
    }

    enum CodingKeys: String, CodingKey {
        case repoID = "repo_id"
        case nodeID = "node_id"
        case moduleTitle = "module_title"
        case oneLiner = "one_liner"
        case upstream
        case downstream
        case mastery
        case confusions
    }
}

public struct LearningMemoryListResponse: Codable, Equatable, Sendable {
    public let repoID: String
    public let items: [LearningMemoryItem]

    public init(repoID: String, items: [LearningMemoryItem]) {
        self.repoID = repoID
        self.items = items
    }

    enum CodingKeys: String, CodingKey {
        case repoID = "repo_id"
        case items
    }
}

public struct LearningMemoryUpsertRequest: Codable, Equatable, Sendable {
    public let moduleTitle: String
    public let oneLiner: String
    public let upstream: [String]
    public let downstream: [String]
    public let mastery: Mastery
    public let notes: String?

    public init(
        moduleTitle: String,
        oneLiner: String,
        upstream: [String] = [],
        downstream: [String] = [],
        mastery: Mastery = .unread,
        notes: String? = nil
    ) {
        self.moduleTitle = moduleTitle
        self.oneLiner = oneLiner
        self.upstream = upstream
        self.downstream = downstream
        self.mastery = mastery
        self.notes = notes
    }

    enum CodingKeys: String, CodingKey {
        case moduleTitle = "module_title"
        case oneLiner = "one_liner"
        case upstream
        case downstream
        case mastery
        case notes
    }
}

public struct IdeJumpResponse: Codable, Equatable, Sendable {
    public let editor: String
    public let uri: String
    public let cliCommand: String

    public init(editor: String, uri: String, cliCommand: String) {
        self.editor = editor
        self.uri = uri
        self.cliCommand = cliCommand
    }

    enum CodingKeys: String, CodingKey {
        case editor
        case uri
        case cliCommand = "cli_command"
    }
}

public struct APIErrorBody: Codable, Equatable, Sendable {
    public let code: String
    public let message: String
    public let hint: String?
    public let traceID: String?

    public init(code: String, message: String, hint: String? = nil, traceID: String? = nil) {
        self.code = code
        self.message = message
        self.hint = hint
        self.traceID = traceID
    }

    enum CodingKeys: String, CodingKey {
        case code
        case message
        case hint
        case traceID = "trace_id"
    }
}

public struct APIErrorEnvelope: Codable, Equatable, Sendable {
    public let error: APIErrorBody

    public init(error: APIErrorBody) {
        self.error = error
    }
}
