import Darwin
import Foundation

public struct BackendConnection: Equatable, Sendable {
    public let baseURL: URL
    public let isManagedByApp: Bool
    public let health: HealthResponse

    public init(baseURL: URL, isManagedByApp: Bool, health: HealthResponse) {
        self.baseURL = baseURL
        self.isManagedByApp = isManagedByApp
        self.health = health
    }
}

public enum BackendManagerError: LocalizedError, Sendable {
    case repoRootNotFound
    case pythonRuntimeNotFound(repoRoot: String)
    case noFreePortFound(startPort: Int)
    case launchFailed(String)
    case readinessTimedOut(URL)

    public var errorDescription: String? {
        switch self {
        case .repoRootNotFound:
            return "未找到 code-assisant 仓库根目录（缺少 backend/app/main.py）。"
        case .pythonRuntimeNotFound(let root):
            return "未在 \(root) 找到可用的 Python 3.11+ / uvicorn 运行环境，请先执行一次 bash init.sh。"
        case .noFreePortFound(let startPort):
            return "从端口 \(startPort) 起未能找到可用本机端口。"
        case .launchFailed(let detail):
            return "自动启动本地后端失败：\(detail)"
        case .readinessTimedOut(let url):
            return "等待本地后端就绪超时（\(url.absoluteString)/api/health）。"
        }
    }
}

public enum BackendCandidateResolver {
    public static func candidateURLs(environment: [String: String] = ProcessInfo.processInfo.environment) -> [URL] {
        var result: [URL] = []
        var seen: Set<String> = []

        func appendNormalized(_ raw: String) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            let normalized = trimmed.hasSuffix("/") ? String(trimmed.dropLast()) : trimmed
            guard let url = URL(string: normalized),
                  let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https",
                  url.host != nil else {
                return
            }
            if seen.insert(url.absoluteString).inserted {
                result.append(url)
            }
        }

        if let envURL = environment["CODE_ASSISANT_BACKEND_URL"] {
            appendNormalized(envURL)
        }
        appendNormalized("http://127.0.0.1:8001")
        appendNormalized("http://127.0.0.1:8000")
        return result
    }
}

public enum LoopbackPortFinder {
    public static func findAvailablePort(
        startingAt startPort: Int = 18001,
        maxAttempts: Int = 100,
        isAvailable: (Int) -> Bool = isLoopbackPortAvailable
    ) throws -> Int {
        for offset in 0..<maxAttempts {
            let candidate = startPort + offset
            if candidate > 65535 { break }
            if isAvailable(candidate) {
                return candidate
            }
        }
        throw BackendManagerError.noFreePortFound(startPort: startPort)
    }

    public static func isLoopbackPortAvailable(_ port: Int) -> Bool {
        guard port > 0 && port <= 65535 else { return false }
        let portNum = UInt16(port)

        // 1. Probe IPv4 127.0.0.1 active listener
        if canConnectIPv4(port: portNum) {
            return false
        }
        // 2. Probe IPv6 ::1 active listener
        if canConnectIPv6(port: portNum) {
            return false
        }
        // 3. Verify IPv4 bind availability
        return canBindIPv4(port: portNum)
    }

    private static func canConnectIPv4(port: UInt16) -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }

        var tv = timeval(tv_sec: 0, tv_usec: 150_000)
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr)

        let rc = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return rc == 0
    }

    private static func canConnectIPv6(port: UInt16) -> Bool {
        let fd = socket(AF_INET6, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }

        var tv = timeval(tv_sec: 0, tv_usec: 150_000)
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        var addr = sockaddr_in6()
        addr.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size)
        addr.sin6_family = sa_family_t(AF_INET6)
        addr.sin6_port = port.bigEndian
        inet_pton(AF_INET6, "::1", &addr.sin6_addr)

        let rc = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in6>.size))
            }
        }
        return rc == 0
    }

    private static func canBindIPv4(port: UInt16) -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }

        var reuse: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr)

        let rc = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return rc == 0
    }
}

public protocol BackendHealthProbing: Sendable {
    func probeHealth(baseURL: URL) async -> HealthResponse?
}

public struct URLSessionHealthProber: BackendHealthProbing {
    private let timeout: TimeInterval

    public init(timeout: TimeInterval = 1.8) {
        self.timeout = timeout
    }

    public func probeHealth(baseURL: URL) async -> HealthResponse? {
        let session = CodeAssistantAPIClient.makeLoopbackSession(timeout: timeout)
        let client = CodeAssistantAPIClient(baseURL: baseURL, session: session)
        guard let health = try? await client.fetchHealth(), health.isHealthy else {
            return nil
        }
        return health
    }
}

public protocol ManagedBackendProcess: Sendable {
    var isRunning: Bool { get }
    func terminateGracefully()
}

public protocol BackendLaunching: Sendable {
    func launchBackend(port: Int) throws -> any ManagedBackendProcess
}

public final class ProcessManagedBackend: ManagedBackendProcess, @unchecked Sendable {
    private let process: Process
    private let lock = NSLock()
    private var didTerminate = false

    public init(process: Process) {
        self.process = process
    }

    public var isRunning: Bool {
        process.isRunning
    }

    public func terminateGracefully() {
        lock.lock()
        defer { lock.unlock() }
        guard !didTerminate else { return }
        didTerminate = true
        guard process.isRunning else { return }

        process.terminate()
        let deadline = Date().addingTimeInterval(2.0)
        while process.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if process.isRunning {
            kill(process.processIdentifier, SIGKILL)
        }
    }
}

public struct ProcessBackendLauncher: BackendLaunching {
    private let environment: [String: String]
    private let explicitRepoRoot: URL?

    public init(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        explicitRepoRoot: URL? = nil
    ) {
        self.environment = environment
        self.explicitRepoRoot = explicitRepoRoot
    }

    public func launchBackend(port: Int) throws -> any ManagedBackendProcess {
        guard let repoRoot = discoverRepoRoot() else {
            throw BackendManagerError.repoRootNotFound
        }
        let command = try resolveUvicornCommand(repoRoot: repoRoot, port: port)

        let process = Process()
        process.executableURL = command.executable
        process.arguments = command.arguments
        process.currentDirectoryURL = repoRoot
        process.environment = environment

        let logURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("code-assisant-backend-\(port).log")
        FileManager.default.createFile(atPath: logURL.path, contents: nil)
        if let logHandle = try? FileHandle(forWritingTo: logURL) {
            process.standardOutput = logHandle
            process.standardError = logHandle
        } else {
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
        }

        do {
            try process.run()
        } catch {
            throw BackendManagerError.launchFailed(error.localizedDescription)
        }
        return ProcessManagedBackend(process: process)
    }

    public func discoverRepoRoot() -> URL? {
        let fm = FileManager.default
        var candidates: [URL] = []

        if let explicitRepoRoot {
            candidates.append(explicitRepoRoot)
        }
        if let envRoot = environment["CODE_ASSISANT_REPO_ROOT"], !envRoot.isEmpty {
            candidates.append(URL(fileURLWithPath: envRoot, isDirectory: true))
        }
        if let plistRoot = Bundle.main.infoDictionary?["CodeAssistantRepoRoot"] as? String,
           !plistRoot.isEmpty {
            candidates.append(URL(fileURLWithPath: plistRoot, isDirectory: true))
        }

        var walkSeeds: [URL] = [
            URL(fileURLWithPath: fm.currentDirectoryPath, isDirectory: true),
            Bundle.main.bundleURL,
        ]
        if let execURL = Bundle.main.executableURL {
            walkSeeds.append(execURL.deletingLastPathComponent())
        }

        for seed in walkSeeds {
            var current = seed.standardizedFileURL
            for _ in 0..<8 {
                candidates.append(current)
                let parent = current.deletingLastPathComponent()
                if parent.path == current.path { break }
                current = parent
            }
        }

        for candidate in candidates {
            let marker = candidate.appendingPathComponent("backend/app/main.py")
            if fm.fileExists(atPath: marker.path) {
                return candidate
            }
        }
        return nil
    }

    private func resolveUvicornCommand(
        repoRoot: URL,
        port: Int
    ) throws -> (executable: URL, arguments: [String]) {
        let fm = FileManager.default
        let venvUvicorn = repoRoot.appendingPathComponent(".venv/bin/uvicorn")
        if fm.isExecutableFile(atPath: venvUvicorn.path) {
            return (
                venvUvicorn,
                ["backend.app.main:app", "--host", "127.0.0.1", "--port", String(port)]
            )
        }

        let venvPython = repoRoot.appendingPathComponent(".venv/bin/python")
        var pythonCandidates: [String] = [venvPython.path]
        if let envPy = environment["CODE_ASSISANT_PYTHON"], !envPy.isEmpty {
            pythonCandidates.append(envPy)
        }
        if let envPy = environment["PYTHON"], !envPy.isEmpty {
            pythonCandidates.append(envPy)
        }
        let home = fm.homeDirectoryForCurrentUser.path
        pythonCandidates.append(contentsOf: [
            "\(home)/miniforge3/bin/python3",
            "\(home)/miniconda3/bin/python3",
            "/opt/homebrew/bin/python3",
            "/usr/local/bin/python3",
            "/usr/bin/python3",
        ])

        for path in pythonCandidates where fm.isExecutableFile(atPath: path) {
            if canImportUvicorn(pythonPath: path) {
                return (
                    URL(fileURLWithPath: path),
                    ["-m", "uvicorn", "backend.app.main:app", "--host", "127.0.0.1", "--port", String(port)]
                )
            }
        }

        throw BackendManagerError.pythonRuntimeNotFound(repoRoot: repoRoot.path)
    }

    private func canImportUvicorn(pythonPath: String) -> Bool {
        let probe = Process()
        probe.executableURL = URL(fileURLWithPath: pythonPath)
        probe.arguments = ["-c", "import uvicorn, fastapi"]
        probe.standardOutput = FileHandle.nullDevice
        probe.standardError = FileHandle.nullDevice
        do {
            try probe.run()
            probe.waitUntilExit()
            return probe.terminationStatus == 0
        } catch {
            return false
        }
    }
}

public actor BackendManager {
    private let environment: [String: String]
    private let prober: any BackendHealthProbing
    private let launcher: any BackendLaunching
    private let portAvailabilityCheck: @Sendable (Int) -> Bool
    private let managedStartPort: Int
    private let readinessPollIntervalNanoseconds: UInt64
    private let readinessMaxAttempts: Int

    private var managedProcess: (any ManagedBackendProcess)?
    private var activeConnection: BackendConnection?

    public init(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        prober: any BackendHealthProbing = URLSessionHealthProber(),
        launcher: any BackendLaunching = ProcessBackendLauncher(),
        portAvailabilityCheck: @escaping @Sendable (Int) -> Bool = { LoopbackPortFinder.isLoopbackPortAvailable($0) },
        managedStartPort: Int = 18001,
        readinessPollIntervalNanoseconds: UInt64 = 250_000_000,
        readinessMaxAttempts: Int = 60
    ) {
        self.environment = environment
        self.prober = prober
        self.launcher = launcher
        self.portAvailabilityCheck = portAvailabilityCheck
        self.managedStartPort = managedStartPort
        self.readinessPollIntervalNanoseconds = readinessPollIntervalNanoseconds
        self.readinessMaxAttempts = readinessMaxAttempts
    }

    public func ensureBackendRunning() async throws -> BackendConnection {
        if let activeConnection,
           let health = await prober.probeHealth(baseURL: activeConnection.baseURL) {
            let refreshed = BackendConnection(
                baseURL: activeConnection.baseURL,
                isManagedByApp: activeConnection.isManagedByApp,
                health: health
            )
            self.activeConnection = refreshed
            return refreshed
        }

        // 1. Probe already-running backends first (never spawn unnecessarily).
        for candidate in BackendCandidateResolver.candidateURLs(environment: environment) {
            if let health = await prober.probeHealth(baseURL: candidate) {
                let connection = BackendConnection(
                    baseURL: candidate,
                    isManagedByApp: false,
                    health: health
                )
                self.activeConnection = connection
                return connection
            }
        }

        // 2. No running backend found -> launch our own managed uvicorn on a free port.
        let port = try LoopbackPortFinder.findAvailablePort(
            startingAt: managedStartPort,
            isAvailable: portAvailabilityCheck
        )
        let process = try launcher.launchBackend(port: port)
        self.managedProcess = process

        let targetURL = URL(string: "http://127.0.0.1:\(port)")!
        for _ in 0..<readinessMaxAttempts {
            if let health = await prober.probeHealth(baseURL: targetURL) {
                let connection = BackendConnection(
                    baseURL: targetURL,
                    isManagedByApp: true,
                    health: health
                )
                self.activeConnection = connection
                return connection
            }
            if !process.isRunning {
                self.managedProcess = nil
                throw BackendManagerError.launchFailed("后端子进程启动后提前退出（端口 \(port)）。")
            }
            try await Task.sleep(nanoseconds: readinessPollIntervalNanoseconds)
        }

        process.terminateGracefully()
        self.managedProcess = nil
        throw BackendManagerError.readinessTimedOut(targetURL)
    }

    public func shutdownManagedBackend() {
        managedProcess?.terminateGracefully()
        managedProcess = nil
        if activeConnection?.isManagedByApp == true {
            activeConnection = nil
        }
    }
}
