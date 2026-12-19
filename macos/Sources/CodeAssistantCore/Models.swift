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
    public let scopePath: String?
    public let entryHint: String?
    public let hideGlue: Bool
    public let maxNodes: Int

    public init(
        scopePath: String? = nil,
        entryHint: String? = nil,
        hideGlue: Bool = true,
        maxNodes: Int = 16
    ) {
        self.scopePath = scopePath
        self.entryHint = entryHint
        self.hideGlue = hideGlue
        self.maxNodes = maxNodes
    }

    enum CodingKeys: String, CodingKey {
        case scopePath = "scope_path"
        case entryHint = "entry_hint"
        case hideGlue = "hide_glue"
        case maxNodes = "max_nodes"
    }
}

// MARK: - F28 L1 Architecture Overview & On-Demand AI Explanation

public struct ArchitectureOverviewRequest: Codable, Equatable, Sendable {
    public let hideGlue: Bool
    public let maxModules: Int

    public init(hideGlue: Bool = true, maxModules: Int = 20) {
        self.hideGlue = hideGlue
        self.maxModules = maxModules
    }

    enum CodingKeys: String, CodingKey {
        case hideGlue = "hide_glue"
        case maxModules = "max_modules"
    }
}

public struct NodeExplanation: Codable, Equatable, Hashable, Sendable {
    public let repoID: String
    public let targetID: String
    public let targetKind: String
    public let label: String
    public let filePath: String
    public let contentHash: String
    public let oneLiner: String
    public let whyExists: String
    public let keyConcepts: [String]
    public let readingOrder: [String]
    public let model: String
    public let promptVersion: String
    public let updatedAt: String
    public let cached: Bool

    public init(
        repoID: String,
        targetID: String,
        targetKind: String,
        label: String,
        filePath: String,
        contentHash: String,
        oneLiner: String,
        whyExists: String,
        keyConcepts: [String],
        readingOrder: [String],
        model: String,
        promptVersion: String,
        updatedAt: String,
        cached: Bool
    ) {
        self.repoID = repoID
        self.targetID = targetID
        self.targetKind = targetKind
        self.label = label
        self.filePath = filePath
        self.contentHash = contentHash
        self.oneLiner = oneLiner
        self.whyExists = whyExists
        self.keyConcepts = keyConcepts
        self.readingOrder = readingOrder
        self.model = model
        self.promptVersion = promptVersion
        self.updatedAt = updatedAt
        self.cached = cached
    }

    enum CodingKeys: String, CodingKey {
        case repoID = "repo_id"
        case targetID = "target_id"
        case targetKind = "target_kind"
        case label
        case filePath = "file_path"
        case contentHash = "content_hash"
        case oneLiner = "one_liner"
        case whyExists = "why_exists"
        case keyConcepts = "key_concepts"
        case readingOrder = "reading_order"
        case model
        case promptVersion = "prompt_version"
        case updatedAt = "updated_at"
        case cached
    }
}

public struct ExplainRequest: Codable, Equatable, Sendable {
    public let targetID: String
    public let targetKind: String
    public let label: String
    public let filePath: String
    public let startLine: Int
    public let scopePath: String?
    public let upstream: [String]
    public let downstream: [String]
    public let forceRefresh: Bool

    public init(
        targetID: String,
        targetKind: String,
        label: String,
        filePath: String,
        startLine: Int = 1,
        scopePath: String? = nil,
        upstream: [String] = [],
        downstream: [String] = [],
        forceRefresh: Bool = false
    ) {
        self.targetID = targetID
        self.targetKind = targetKind
        self.label = label
        self.filePath = filePath
        self.startLine = max(1, startLine)
        self.scopePath = scopePath
        self.upstream = Array(upstream.prefix(20))
        self.downstream = Array(downstream.prefix(20))
        self.forceRefresh = forceRefresh
    }

    enum CodingKeys: String, CodingKey {
        case targetID = "target_id"
        case targetKind = "target_kind"
        case label
        case filePath = "file_path"
        case startLine = "start_line"
        case scopePath = "scope_path"
        case upstream
        case downstream
        case forceRefresh = "force_refresh"
    }
}

public struct ModuleNode: Codable, Identifiable, Equatable, Hashable, Sendable {
    public let id: String
    public let label: String
    public let scopePath: String
    public let category: String
    public let language: String
    public let fileCount: Int
    public let symbolCount: Int
    public let entryFile: String
    public let entryLine: Int
    public let summaryHint: String
    public var mastery: Mastery
    public var cachedExplanation: NodeExplanation?

    public var shortName: String {
        if label == "." { return "根目录" }
        if let idx = label.lastIndex(of: "/") {
            let tail = label[label.index(after: idx)...]
            if !tail.isEmpty { return String(tail) }
        }
        return label
    }

    public var groupPrefix: String? {
        guard let idx = label.lastIndex(of: "/") else { return nil }
        let prefix = String(label[..<idx])
        return prefix.isEmpty ? nil : prefix
    }

    public var fileName: String {
        (entryFile as NSString).lastPathComponent
    }

    public var displayLanguage: String {
        switch language.lowercased() {
        case "typescript": return "TypeScript"
        case "javascript": return "JavaScript"
        case "python": return "Python"
        case "rust": return "Rust"
        case "swift": return "Swift"
        case "go": return "Go"
        default: return language.isEmpty ? "Code" : language.capitalized
        }
    }

    public var shortLanguageBadge: String {
        switch language.lowercased() {
        case "typescript": return "TS"
        case "javascript": return "JS"
        case "python": return "Py"
        case "rust": return "Rust"
        case "swift": return "Swift"
        case "go": return "Go"
        default: return language.isEmpty ? "Code" : language.uppercased()
        }
    }

    public var categoryDisplayTitle: String {
        switch category.lowercased() {
        case "package": return "核心包"
        case "app": return "应用"
        case "service": return "服务"
        case "lib": return "基础库"
        case "crate": return "Crate"
        case "directory": return "目录"
        default: return category.isEmpty ? "模块" : category
        }
    }

    public var cleanedSummaryHint: String {
        Self.stripMarkdownFormatting(summaryHint)
    }

    public var preferredCardSummary: String {
        if let cached = cachedExplanation?.oneLiner.trimmingCharacters(in: .whitespacesAndNewlines),
           !cached.isEmpty {
            return cached
        }
        return cleanedSummaryHint
    }

    public var hasCachedExplanation: Bool {
        if let cached = cachedExplanation?.oneLiner.trimmingCharacters(in: .whitespacesAndNewlines) {
            return !cached.isEmpty
        }
        return false
    }

    public init(
        id: String,
        label: String,
        scopePath: String,
        category: String,
        language: String,
        fileCount: Int,
        symbolCount: Int,
        entryFile: String,
        entryLine: Int,
        summaryHint: String,
        mastery: Mastery,
        cachedExplanation: NodeExplanation? = nil
    ) {
        self.id = id
        self.label = label
        self.scopePath = scopePath
        self.category = category
        self.language = language
        self.fileCount = fileCount
        self.symbolCount = symbolCount
        self.entryFile = entryFile
        self.entryLine = entryLine
        self.summaryHint = summaryHint
        self.mastery = mastery
        self.cachedExplanation = cachedExplanation
    }

    enum CodingKeys: String, CodingKey {
        case id
        case label
        case scopePath = "scope_path"
        case category
        case language
        case fileCount = "file_count"
        case symbolCount = "symbol_count"
        case entryFile = "entry_file"
        case entryLine = "entry_line"
        case summaryHint = "summary_hint"
        case mastery
        case cachedExplanation = "cached_explanation"
    }

    private static func stripMarkdownFormatting(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        // Convert markdown links [text](url) -> text and strip inline backticks.
        let pattern = #"\[([^\]]+)\]\([^\)]+\)"#
        let withoutLinks: String
        if let regex = try? NSRegularExpression(pattern: pattern) {
            let range = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
            withoutLinks = regex.stringByReplacingMatches(in: trimmed, range: range, withTemplate: "$1")
        } else {
            withoutLinks = trimmed
        }
        return withoutLinks.replacingOccurrences(of: "`", with: "")
    }
}

public struct ModuleEdge: Codable, Identifiable, Equatable, Hashable, Sendable {
    public let fromID: String
    public let toID: String
    public let relation: String
    public let weight: Int

    public var id: String { "\(fromID)->\(toID):\(relation)" }

    public init(fromID: String, toID: String, relation: String, weight: Int) {
        self.fromID = fromID
        self.toID = toID
        self.relation = relation
        self.weight = weight
    }

    enum CodingKeys: String, CodingKey {
        case fromID = "from_id"
        case toID = "to_id"
        case relation
        case weight
    }
}

public struct ArchitectureOverviewResponse: Codable, Equatable, Sendable {
    public let repoID: String
    public let layoutKind: String
    public var modules: [ModuleNode]
    public let edges: [ModuleEdge]
    public let hiddenGlueCount: Int

    public init(
        repoID: String,
        layoutKind: String,
        modules: [ModuleNode],
        edges: [ModuleEdge],
        hiddenGlueCount: Int
    ) {
        self.repoID = repoID
        self.layoutKind = layoutKind
        self.modules = modules
        self.edges = edges
        self.hiddenGlueCount = hiddenGlueCount
    }

    enum CodingKeys: String, CodingKey {
        case repoID = "repo_id"
        case layoutKind = "layout_kind"
        case modules
        case edges
        case hiddenGlueCount = "hidden_glue_count"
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
