import Foundation

public enum APIError: LocalizedError, Equatable, Sendable {
    case invalidURL(String)
    case httpError(statusCode: Int, envelope: APIErrorBody?)
    case decodingFailed(String)
    case transportError(String)

    public var statusCode: Int? {
        if case .httpError(let statusCode, _) = self {
            return statusCode
        }
        return nil
    }

    public var errorCode: String? {
        if case .httpError(_, let envelope) = self {
            return envelope?.code
        }
        return nil
    }

    public var errorBody: APIErrorBody? {
        if case .httpError(_, let envelope) = self {
            return envelope
        }
        return nil
    }

    public var errorDescription: String? {
        switch self {
        case .invalidURL(let raw):
            return "无效的服务地址：\(raw)"
        case .httpError(let statusCode, let envelope):
            if let envelope {
                if let hint = envelope.hint, !hint.isEmpty {
                    return "\(envelope.message)（\(hint)）"
                }
                return envelope.message
            }
            return "本地后端返回错误（HTTP \(statusCode)）"
        case .decodingFailed(let detail):
            return "解析后端响应失败：\(detail)"
        case .transportError(let detail):
            return "无法连接本地后端：\(detail)"
        }
    }
}

public final class CodeAssistantAPIClient: Sendable {
    public let baseURL: URL
    private let session: URLSession

    public init(baseURL: URL, session: URLSession? = nil) {
        self.baseURL = baseURL
        self.session = session ?? Self.makeLoopbackSession()
    }

    public static func makeLoopbackSession(timeout: TimeInterval = 20) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        // Bypass macOS system HTTP/SOCKS proxies for 127.0.0.1 loopback requests.
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout * 2
        config.waitsForConnectivity = false
        return URLSession(configuration: config)
    }

    public func fetchHealth() async throws -> HealthResponse {
        try await send(path: "/api/health", method: "GET")
    }

    public func listRepos() async throws -> [RepoInfo] {
        let response: RepoListResponse = try await send(path: "/api/repos", method: "GET")
        return response.items
    }

    public func mountRepo(
        name: String,
        rootPath: String,
        role: RepoRole,
        languageHint: LanguageHint? = nil
    ) async throws -> RepoInfo {
        let payload = MountRepoRequest(
            name: name,
            rootPath: rootPath,
            role: role,
            languageHint: languageHint
        )
        return try await send(path: "/api/repos/mount", method: "POST", body: payload)
    }

    public func unmountRepo(repoID: String) async throws {
        let encodedID = encodePathSegment(repoID)
        let _: EmptyJSON = try await send(path: "/api/repos/\(encodedID)", method: "DELETE")
    }

    public func fetchArchitectureOverview(
        repoID: String,
        hideGlue: Bool = true,
        maxModules: Int = 20
    ) async throws -> ArchitectureOverviewResponse {
        let encodedID = encodePathSegment(repoID)
        let payload = ArchitectureOverviewRequest(
            hideGlue: hideGlue,
            maxModules: maxModules
        )
        return try await send(
            path: "/api/repos/\(encodedID)/architecture-overview",
            method: "POST",
            body: payload
        )
    }

    public func fetchArchitectureMap(
        repoID: String,
        scopePath: String? = nil,
        entryHint: String? = nil,
        hideGlue: Bool = true,
        maxNodes: Int = 16
    ) async throws -> ArchitectureMapResponse {
        let encodedID = encodePathSegment(repoID)
        let payload = ArchitectureMapRequest(
            scopePath: scopePath,
            entryHint: entryHint,
            hideGlue: hideGlue,
            maxNodes: maxNodes
        )
        return try await send(
            path: "/api/repos/\(encodedID)/architecture-map",
            method: "POST",
            body: payload
        )
    }

    public func fetchCachedExplanation(
        repoID: String,
        targetID: String
    ) async throws -> NodeExplanation? {
        let encodedRepo = encodePathSegment(repoID)
        let encodedTarget = encodePathSegment(targetID)
        do {
            let explanation: NodeExplanation = try await send(
                path: "/api/repos/\(encodedRepo)/explain/\(encodedTarget)",
                method: "GET"
            )
            return explanation
        } catch let apiError as APIError {
            if case .httpError(let statusCode, let envelope) = apiError,
               statusCode == 404 || envelope?.code == "EXPLANATION_NOT_FOUND" {
                return nil
            }
            throw apiError
        }
    }

    public func generateExplanation(
        repoID: String,
        request: ExplainRequest
    ) async throws -> NodeExplanation {
        let encodedRepo = encodePathSegment(repoID)
        return try await send(
            path: "/api/repos/\(encodedRepo)/explain",
            method: "POST",
            body: request,
            timeoutInterval: 60
        )
    }

    public func fetchFileSlice(
        repoID: String,
        path: String,
        startLine: Int,
        endLine: Int
    ) async throws -> FileSliceResponse {
        let encodedID = encodePathSegment(repoID)
        return try await send(
            path: "/api/repos/\(encodedID)/file",
            method: "GET",
            queryItems: [
                URLQueryItem(name: "path", value: path),
                URLQueryItem(name: "start_line", value: String(max(1, startLine))),
                URLQueryItem(name: "end_line", value: String(max(startLine, endLine))),
            ]
        )
    }

    public func listMemory(repoID: String) async throws -> [LearningMemoryItem] {
        let encodedID = encodePathSegment(repoID)
        let response: LearningMemoryListResponse = try await send(
            path: "/api/memory/\(encodedID)",
            method: "GET"
        )
        return response.items
    }

    public func upsertMemory(
        repoID: String,
        nodeID: String,
        request: LearningMemoryUpsertRequest
    ) async throws -> LearningMemoryItem {
        let encodedRepo = encodePathSegment(repoID)
        let encodedNode = encodePathSegment(nodeID)
        return try await send(
            path: "/api/memory/\(encodedRepo)/nodes/\(encodedNode)",
            method: "PUT",
            body: request
        )
    }

    public func fetchIdeJump(
        repoID: String,
        path: String,
        line: Int,
        editor: String
    ) async throws -> IdeJumpResponse {
        try await send(
            path: "/api/ide/jump",
            method: "GET",
            queryItems: [
                URLQueryItem(name: "repo_id", value: repoID),
                URLQueryItem(name: "path", value: path),
                URLQueryItem(name: "line", value: String(max(1, line))),
                URLQueryItem(name: "editor", value: editor),
            ]
        )
    }

    // MARK: - Internal Transport

    private struct EmptyJSON: Decodable {}

    private static let pathSegmentAllowedCharacters: CharacterSet = {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/")
        return allowed
    }()

    private func encodePathSegment(_ segment: String) -> String {
        segment.addingPercentEncoding(withAllowedCharacters: Self.pathSegmentAllowedCharacters) ?? segment
    }

    private func buildURL(path: String, queryItems: [URLQueryItem]) throws -> URL {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw APIError.invalidURL(baseURL.absoluteString)
        }
        let basePath = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        components.path = basePath + path
        if !queryItems.isEmpty {
            components.queryItems = queryItems
        }
        guard let url = components.url else {
            throw APIError.invalidURL(path)
        }
        return url
    }

    private func send<Response: Decodable>(
        path: String,
        method: String,
        queryItems: [URLQueryItem] = [],
        timeoutInterval: TimeInterval? = nil
    ) async throws -> Response {
        let url = try buildURL(path: path, queryItems: queryItems)
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let timeoutInterval {
            request.timeoutInterval = timeoutInterval
        }
        return try await execute(request)
    }

    private func send<Body: Encodable, Response: Decodable>(
        path: String,
        method: String,
        queryItems: [URLQueryItem] = [],
        body: Body,
        timeoutInterval: TimeInterval? = nil
    ) async throws -> Response {
        let url = try buildURL(path: path, queryItems: queryItems)
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        if let timeoutInterval {
            request.timeoutInterval = timeoutInterval
        }
        request.httpBody = try JSONEncoder().encode(body)
        return try await execute(request)
    }

    private func execute<Response: Decodable>(_ request: URLRequest) async throws -> Response {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw APIError.transportError(error.localizedDescription)
        }

        guard let httpResponse = response as? HTTPURLResponse else {
            throw APIError.transportError("收到非 HTTP 响应")
        }

        guard (200..<300).contains(httpResponse.statusCode) else {
            let envelope = try? JSONDecoder().decode(APIErrorEnvelope.self, from: data).error
            throw APIError.httpError(statusCode: httpResponse.statusCode, envelope: envelope)
        }

        if Response.self == EmptyJSON.self {
            return EmptyJSON() as! Response
        }

        do {
            return try JSONDecoder().decode(Response.self, from: data)
        } catch {
            throw APIError.decodingFailed(error.localizedDescription)
        }
    }
}
