import Foundation
import XCTest
@testable import CodeAssistantCore

private final class MockHealthProber: BackendHealthProbing, @unchecked Sendable {
    var healthyURLs: Set<String>
    var probedURLs: [URL] = []

    init(healthyURLs: Set<String>) {
        self.healthyURLs = healthyURLs
    }

    func probeHealth(baseURL: URL) async -> HealthResponse? {
        probedURLs.append(baseURL)
        guard healthyURLs.contains(baseURL.absoluteString) else { return nil }
        return HealthResponse(
            status: "ok",
            version: "0.1.0",
            defaultModel: "deepseek-chat",
            baseURL: "https://api.deepseek.com",
            apiKeyConfigured: false,
            dbReady: true
        )
    }
}

private final class MockManagedProcess: ManagedBackendProcess, @unchecked Sendable {
    var terminated = false
    var isRunning: Bool { !terminated }

    func terminateGracefully() {
        terminated = true
    }
}

private final class MockBackendLauncher: BackendLaunching, @unchecked Sendable {
    var launchedPorts: [Int] = []
    var createdProcesses: [MockManagedProcess] = []
    let onLaunch: ((Int) -> Void)?

    init(onLaunch: ((Int) -> Void)? = nil) {
        self.onLaunch = onLaunch
    }

    func launchBackend(port: Int) throws -> any ManagedBackendProcess {
        launchedPorts.append(port)
        let proc = MockManagedProcess()
        createdProcesses.append(proc)
        onLaunch?(port)
        return proc
    }
}

final class BackendManagerTests: XCTestCase {
    func testCandidateOrderPrioritizesEnvThen8001Then8000() {
        let urls = BackendCandidateResolver.candidateURLs(environment: [
            "CODE_ASSISANT_BACKEND_URL": "http://127.0.0.1:9009/",
        ])
        XCTAssertEqual(urls.map(\.absoluteString), [
            "http://127.0.0.1:9009",
            "http://127.0.0.1:8001",
            "http://127.0.0.1:8000",
        ])

        // Deduplicates if env points to 8001
        let dedup = BackendCandidateResolver.candidateURLs(environment: [
            "CODE_ASSISANT_BACKEND_URL": "http://127.0.0.1:8001",
        ])
        XCTAssertEqual(dedup.map(\.absoluteString), [
            "http://127.0.0.1:8001",
            "http://127.0.0.1:8000",
        ])
    }

    func testPortFinderSkipsOccupiedPortsAndFallsBack() throws {
        let occupied: Set<Int> = [18001, 18002]
        let chosen = try LoopbackPortFinder.findAvailablePort(
            startingAt: 18001,
            maxAttempts: 10,
            isAvailable: { port in !occupied.contains(port) }
        )
        XCTAssertEqual(chosen, 18003)
    }

    func testConnectsToExistingRunningBackendWithoutLaunchingChild() async throws {
        let prober = MockHealthProber(healthyURLs: ["http://127.0.0.1:8001"])
        let launcher = MockBackendLauncher()
        let manager = BackendManager(
            environment: [:],
            prober: prober,
            launcher: launcher,
            portAvailabilityCheck: { _ in true },
            readinessPollIntervalNanoseconds: 1_000_000,
            readinessMaxAttempts: 5
        )

        let connection = try await manager.ensureBackendRunning()
        XCTAssertEqual(connection.baseURL.absoluteString, "http://127.0.0.1:8001")
        XCTAssertFalse(connection.isManagedByApp)
        XCTAssertTrue(launcher.launchedPorts.isEmpty)

        // Shutting down must not kill external services
        await manager.shutdownManagedBackend()
        XCTAssertTrue(launcher.createdProcesses.isEmpty)
    }

    func testFallsBackToLaunchingManagedBackendOnFreePortAndShutsDownCleanly() async throws {
        let prober = MockHealthProber(healthyURLs: [])
        let launcher = MockBackendLauncher { port in
            prober.healthyURLs.insert("http://127.0.0.1:\(port)")
        }
        let manager = BackendManager(
            environment: [:],
            prober: prober,
            launcher: launcher,
            portAvailabilityCheck: { port in port != 18001 },
            readinessPollIntervalNanoseconds: 1_000_000,
            readinessMaxAttempts: 10
        )

        let connection = try await manager.ensureBackendRunning()
        XCTAssertEqual(connection.baseURL.absoluteString, "http://127.0.0.1:18002")
        XCTAssertTrue(connection.isManagedByApp)
        XCTAssertEqual(launcher.launchedPorts, [18002])
        XCTAssertEqual(launcher.createdProcesses.count, 1)
        XCTAssertFalse(launcher.createdProcesses[0].terminated)

        await manager.shutdownManagedBackend()
        XCTAssertTrue(launcher.createdProcesses[0].terminated)
    }
}
