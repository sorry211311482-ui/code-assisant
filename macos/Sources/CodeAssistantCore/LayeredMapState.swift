import Foundation

public enum MapLevel: Equatable, Hashable, Sendable {
    case overview
    case moduleDetail(scopePath: String, moduleLabel: String)

    public var isOverview: Bool {
        if case .overview = self { return true }
        return false
    }

    public var scopePath: String? {
        if case .moduleDetail(let scopePath, _) = self {
            return scopePath
        }
        return nil
    }

    public var moduleLabel: String? {
        if case .moduleDetail(_, let moduleLabel) = self {
            return moduleLabel
        }
        return nil
    }
}

public struct LayeredNavigationState: Equatable, Sendable {
    public private(set) var level: MapLevel = .overview
    public private(set) var lastEnteredModuleID: String?

    public init(level: MapLevel = .overview, lastEnteredModuleID: String? = nil) {
        self.level = level
        self.lastEnteredModuleID = lastEnteredModuleID
    }

    public mutating func enterModule(_ module: ModuleNode) {
        lastEnteredModuleID = module.id
        level = .moduleDetail(scopePath: module.scopePath, moduleLabel: module.label)
    }

    public mutating func returnToOverview() {
        level = .overview
    }

    public mutating func resetForRepoSwitch() {
        level = .overview
        lastEnteredModuleID = nil
    }

    public static func formatMetadataSummary(
        repoName: String,
        level: MapLevel,
        overview: ArchitectureOverviewResponse?,
        detailMap: ArchitectureMapResponse?
    ) -> String {
        switch level {
        case .overview:
            guard let overview else { return repoName }
            let glueFormatted = decimalFormatter.string(from: NSNumber(value: overview.hiddenGlueCount))
                ?? String(overview.hiddenGlueCount)
            if overview.hiddenGlueCount > 0 {
                return "\(repoName) · \(overview.modules.count) 个模块 · \(overview.edges.count) 条依赖 · 已过滤 \(glueFormatted) 项"
            }
            return "\(repoName) · \(overview.modules.count) 个模块 · \(overview.edges.count) 条依赖"

        case .moduleDetail(let scopePath, let moduleLabel):
            let title = moduleLabel.isEmpty ? scopePath : moduleLabel
            guard let detailMap else { return title }
            return "\(title) · \(detailMap.nodes.count) 个核心符号 · \(detailMap.edges.count) 条调用"
        }
    }

    private static let decimalFormatter: NumberFormatter = {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        return f
    }()
}

public enum ExplanationLoadState: Equatable, Sendable {
    case idle
    case checkingCache
    case generating
    case loaded(NodeExplanation)
    case uncached
    case llmNotConfigured(message: String)
    case promptInjectionBlocked(message: String)
    case budgetExceeded(message: String)
    case upstreamError(message: String)
    case failed(message: String)

    public var explanation: NodeExplanation? {
        if case .loaded(let explanation) = self {
            return explanation
        }
        return nil
    }

    public var isBusy: Bool {
        switch self {
        case .checkingCache, .generating:
            return true
        default:
            return false
        }
    }

    public var isGentleInfoState: Bool {
        if case .llmNotConfigured = self { return true }
        return false
    }
}

public enum ExplanationStateMapper {
    public static let defaultLLMNotConfiguredMessage =
        "尚未配置 DEEPSEEK_API_KEY，配置后重启后端即可生成人话导读（静态地图与源码预览可继续离线使用）。"

    public static func initialState(for module: ModuleNode) -> ExplanationLoadState {
        if let cached = module.cachedExplanation {
            return .loaded(cached)
        }
        return .uncached
    }

    public static func state(forCachedResult explanation: NodeExplanation?) -> ExplanationLoadState {
        if let explanation {
            return .loaded(explanation)
        }
        return .uncached
    }

    public static func state(for error: Error) -> ExplanationLoadState {
        if let apiError = error as? APIError,
           case .httpError(let statusCode, let envelope) = apiError {
            let code = envelope?.code ?? ""
            if statusCode == 503 || code == "LLM_NOT_CONFIGURED" {
                return .llmNotConfigured(message: defaultLLMNotConfiguredMessage)
            }
            if statusCode == 403 || code == "PROMPT_INJECTION_BLOCKED" {
                return .promptInjectionBlocked(
                    message: envelope?.message.isEmpty == false
                        ? "\(envelope!.message)（静态代码预览不受影响）"
                        : "该节点源码触发了提示注入安全拦截，已跳过 AI 导读生成。"
                )
            }
            if statusCode == 429 || code == "LLM_BUDGET_EXCEEDED" {
                return .budgetExceeded(
                    message: envelope?.message.isEmpty == false
                        ? envelope!.message
                        : "当前导读生成并发已达上限，请稍后再试。"
                )
            }
            if statusCode == 502 || code == "LLM_UPSTREAM_ERROR" {
                let detail = envelope?.hint?.isEmpty == false
                    ? "\(envelope?.message ?? "模型服务暂不可用")（\(envelope!.hint!)）"
                    : (envelope?.message ?? "模型服务响应异常，请稍后重试。")
                return .upstreamError(message: detail)
            }
        }
        return .failed(message: error.localizedDescription)
    }

    public static func makeExplainRequest(
        for module: ModuleNode,
        upstream: [String],
        downstream: [String],
        forceRefresh: Bool = false
    ) -> ExplainRequest {
        ExplainRequest(
            targetID: module.id,
            targetKind: "module",
            label: module.label,
            filePath: module.entryFile,
            startLine: module.entryLine,
            scopePath: module.scopePath,
            upstream: upstream,
            downstream: downstream,
            forceRefresh: forceRefresh
        )
    }

    public static func makeExplainRequest(
        for node: ArchitectureNode,
        scopePath: String?,
        upstream: [String],
        downstream: [String],
        forceRefresh: Bool = false
    ) -> ExplainRequest {
        ExplainRequest(
            targetID: node.id,
            targetKind: "symbol",
            label: node.label,
            filePath: node.filePath,
            startLine: node.startLine,
            scopePath: scopePath,
            upstream: upstream,
            downstream: downstream,
            forceRefresh: forceRefresh
        )
    }
}
