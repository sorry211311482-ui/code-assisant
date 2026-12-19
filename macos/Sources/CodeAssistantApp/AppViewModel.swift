import AppKit
import CodeAssistantCore
import Foundation
import Observation
import SwiftUI

@MainActor
@Observable
final class AppViewModel {
    enum ConnectionState: Equatable {
        case connecting
        case connected(baseURL: URL, managed: Bool)
        case failed(String)
    }

    struct NodeFocusRequest: Equatable {
        let nodeID: String
        let nonce: Int
    }

    // Backend & Repo State
    var connectionState: ConnectionState = .connecting
    var repos: [RepoInfo] = []
    var selectedRepoID: String?
    var isLoadingRepos = false

    // Map & Memory State
    var architectureMap: ArchitectureMapResponse?
    var graphLayout: GraphLayout?
    var memoryByNodeID: [String: LearningMemoryItem] = [:]
    var isLoadingMap = false
    var bannerMessage: String?

    // Selection & Inspector State (closed by default)
    var selectedNodeID: String?
    var searchQuery: String = ""
    var zoomScale: CGFloat = 1.0
    var panOffset: CGSize = .zero
    var fitTrigger: Int = 0
    var focusRequest: NodeFocusRequest?

    // Source Preview & Memory Editing
    var sourceSlice: FileSliceResponse?
    var isLoadingSource = false
    var sourceError: String?
    var oneLinerDraft: String = ""
    var isSavingMemory = false
    var memorySavedFeedback: String?

    // Add Repository Flow
    var pendingMountURL: URL?
    var isMountingRepo = false
    var mountErrorMessage: String?

    // Toast Feedback
    var toastMessage: String?

    private let backendManager: BackendManager
    private var apiClient: CodeAssistantAPIClient?
    private var sourceFetchTask: Task<Void, Never>?
    private var memorySaveTask: Task<Void, Never>?
    private var toastDismissTask: Task<Void, Never>?
    private var focusNonce = 0

    init(backendManager: BackendManager = BackendManager()) {
        self.backendManager = backendManager
    }

    var selectedRepo: RepoInfo? {
        guard let selectedRepoID else { return nil }
        return repos.first { $0.repoID == selectedRepoID }
    }

    var selectedNode: ArchitectureNode? {
        guard let selectedNodeID, let architectureMap else { return nil }
        return architectureMap.nodes.first { $0.id == selectedNodeID }
    }

    var chainHighlight: ChainHighlight? {
        guard let architectureMap else { return nil }
        return GraphLayoutEngine.computeHighlight(for: selectedNodeID, in: architectureMap)
    }

    var searchMatchingIDs: Set<String> {
        guard let architectureMap else { return [] }
        return GraphLayoutEngine.matchingNodeIDs(query: searchQuery, in: architectureMap)
    }

    var isInspectorPresented: Bool {
        get { selectedNode != nil }
        set {
            if !newValue {
                clearSelection()
            }
        }
    }

    // MARK: - Lifecycle

    func bootstrap() async {
        connectionState = .connecting
        bannerMessage = nil
        do {
            let connection = try await backendManager.ensureBackendRunning()
            connectionState = .connected(baseURL: connection.baseURL, managed: connection.isManagedByApp)
            apiClient = CodeAssistantAPIClient(baseURL: connection.baseURL)
            await loadReposAndInitialMap()
        } catch {
            connectionState = .failed(error.localizedDescription)
        }
    }

    func shutdownBackendSynchronously() {
        let manager = backendManager
        let semaphore = DispatchSemaphore(value: 0)
        Task.detached {
            await manager.shutdownManagedBackend()
            semaphore.signal()
        }
        _ = semaphore.wait(timeout: .now() + 2.5)
    }

    // MARK: - Repositories & Map

    func loadReposAndInitialMap() async {
        guard let apiClient else { return }
        isLoadingRepos = true
        defer { isLoadingRepos = false }

        do {
            let loaded = try await apiClient.listRepos()
            repos = loaded
            if let current = selectedRepoID, loaded.contains(where: { $0.repoID == current }) {
                await loadMap(for: current)
            } else if let piRepo = loaded.first(where: { $0.name.lowercased() == "pi" }) {
                selectedRepoID = piRepo.repoID
                await loadMap(for: piRepo.repoID)
            } else if let first = loaded.first {
                selectedRepoID = first.repoID
                await loadMap(for: first.repoID)
            } else {
                selectedRepoID = nil
                architectureMap = nil
                graphLayout = nil
                memoryByNodeID = [:]
                clearSelection()
            }
        } catch {
            bannerMessage = error.localizedDescription
        }
    }

    func selectRepo(_ repoID: String) async {
        guard selectedRepoID != repoID || architectureMap == nil else { return }
        selectedRepoID = repoID
        clearSelection()
        searchQuery = ""
        await loadMap(for: repoID)
    }

    func refreshCurrentMap() async {
        guard let repoID = selectedRepoID else {
            await loadReposAndInitialMap()
            return
        }
        await loadMap(for: repoID, preserveSelection: true)
    }

    private func loadMap(for repoID: String, preserveSelection: Bool = false) async {
        guard let apiClient else { return }
        isLoadingMap = true
        bannerMessage = nil
        defer { isLoadingMap = false }

        do {
            async let mapTask = apiClient.fetchArchitectureMap(repoID: repoID, hideGlue: true, maxNodes: 16)
            async let memoryTask = apiClient.listMemory(repoID: repoID)
            let (map, memoryItems) = try await (mapTask, memoryTask)

            memoryByNodeID = Dictionary(uniqueKeysWithValues: memoryItems.map { ($0.nodeID, $0) })
            architectureMap = map
            graphLayout = GraphLayoutEngine.layout(map: map)

            if preserveSelection,
               let currentID = selectedNodeID,
               let node = map.nodes.first(where: { $0.id == currentID }) {
                oneLinerDraft = memoryByNodeID[node.id]?.oneLiner ?? ""
                fetchSourcePreview(for: node, repoID: repoID)
            } else {
                clearSelection()
                requestFitToView()
            }
        } catch {
            bannerMessage = error.localizedDescription
        }
    }

    // MARK: - Add Repository (NSOpenPanel)

    func presentFolderPicker() {
        let panel = NSOpenPanel()
        panel.title = "选择本地代码仓目录"
        panel.message = "请选择一个本地 Python 或 TypeScript 项目文件夹，用于生成核心架构地图。"
        panel.prompt = "选择文件夹"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = false

        if panel.runModal() == .OK, let url = panel.url {
            mountErrorMessage = nil
            pendingMountURL = url
        }
    }

    func confirmMountRepository(name: String, role: RepoRole, languageHint: LanguageHint?) async {
        guard let apiClient, let folderURL = pendingMountURL else { return }
        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanName.isEmpty else {
            mountErrorMessage = "请输入仓库名称。"
            return
        }

        isMountingRepo = true
        mountErrorMessage = nil
        defer { isMountingRepo = false }

        do {
            let mounted = try await apiClient.mountRepo(
                name: cleanName,
                rootPath: folderURL.path,
                role: role,
                languageHint: languageHint
            )
            pendingMountURL = nil
            let updatedRepos = try await apiClient.listRepos()
            repos = updatedRepos
            selectedRepoID = mounted.repoID
            clearSelection()
            await loadMap(for: mounted.repoID)
            showToast("已挂载仓库「\(mounted.name)」")
        } catch {
            mountErrorMessage = error.localizedDescription
        }
    }

    func cancelMountRepository() {
        pendingMountURL = nil
        mountErrorMessage = nil
    }

    // MARK: - Selection, Search & Camera

    func selectNode(_ nodeID: String, centerOnCanvas: Bool = false) {
        guard let map = architectureMap,
              let node = map.nodes.first(where: { $0.id == nodeID }) else {
            return
        }
        selectedNodeID = nodeID
        oneLinerDraft = memoryByNodeID[nodeID]?.oneLiner ?? ""
        memorySavedFeedback = nil
        if let repoID = selectedRepoID {
            fetchSourcePreview(for: node, repoID: repoID)
        }
        if centerOnCanvas {
            focusNonce += 1
            focusRequest = NodeFocusRequest(nodeID: nodeID, nonce: focusNonce)
        }
    }

    func clearSelection() {
        selectedNodeID = nil
        sourceFetchTask?.cancel()
        sourceSlice = nil
        sourceError = nil
        isLoadingSource = false
        memorySavedFeedback = nil
    }

    func jumpToFirstSearchMatch() {
        guard let map = architectureMap else { return }
        let matches = searchMatchingIDs
        if let first = map.nodes.first(where: { matches.contains($0.id) }) {
            selectNode(first.id, centerOnCanvas: true)
        }
    }

    func zoomIn() {
        zoomScale = min(2.2, (zoomScale * 1.18).roundedToTwoDecimals)
    }

    func zoomOut() {
        zoomScale = max(0.45, (zoomScale / 1.18).roundedToTwoDecimals)
    }

    func resetZoomTo100() {
        zoomScale = 1.0
    }

    func requestFitToView() {
        fitTrigger += 1
    }

    // MARK: - Source Preview

    private func fetchSourcePreview(for node: ArchitectureNode, repoID: String) {
        guard let apiClient else { return }
        sourceFetchTask?.cancel()
        isLoadingSource = true
        sourceError = nil
        sourceSlice = nil

        let start = max(1, node.startLine - 6)
        let end = start + 54

        sourceFetchTask = Task { [weak self] in
            do {
                let slice = try await apiClient.fetchFileSlice(
                    repoID: repoID,
                    path: node.filePath,
                    startLine: start,
                    endLine: end
                )
                guard !Task.isCancelled else { return }
                self?.sourceSlice = slice
                self?.isLoadingSource = false
            } catch {
                guard !Task.isCancelled else { return }
                self?.sourceError = error.localizedDescription
                self?.isLoadingSource = false
            }
        }
    }

    // MARK: - Mastery & One-Line Note Sync

    func updateMastery(_ mastery: Mastery) {
        guard let node = selectedNode, let repoID = selectedRepoID else { return }
        applyLocalMastery(mastery, to: node.id)
        persistMemory(for: node, repoID: repoID, mastery: mastery, oneLiner: oneLinerDraft)
    }

    func scheduleOneLinerSave(_ newText: String) {
        oneLinerDraft = newText
        guard let node = selectedNode, let repoID = selectedRepoID else { return }
        let mastery = node.mastery
        memorySaveTask?.cancel()
        memorySavedFeedback = nil
        memorySaveTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 550_000_000)
            guard !Task.isCancelled else { return }
            self?.persistMemory(for: node, repoID: repoID, mastery: mastery, oneLiner: newText)
        }
    }

    func saveOneLinerImmediately() {
        guard let node = selectedNode, let repoID = selectedRepoID else { return }
        memorySaveTask?.cancel()
        persistMemory(for: node, repoID: repoID, mastery: node.mastery, oneLiner: oneLinerDraft)
    }

    private func applyLocalMastery(_ mastery: Mastery, to nodeID: String) {
        guard var map = architectureMap,
              let index = map.nodes.firstIndex(where: { $0.id == nodeID }) else {
            return
        }
        map.nodes[index].mastery = mastery
        architectureMap = map
        graphLayout = GraphLayoutEngine.layout(map: map)
    }

    private func persistMemory(
        for node: ArchitectureNode,
        repoID: String,
        mastery: Mastery,
        oneLiner: String
    ) {
        guard let apiClient else { return }
        let highlight = chainHighlight
        let upstreamNames = highlight?.upstreamNodes.map(\.label) ?? []
        let downstreamNames = highlight?.downstreamNodes.map(\.label) ?? []

        let request = LearningMemoryUpsertRequest(
            moduleTitle: node.label,
            oneLiner: oneLiner.trimmingCharacters(in: .whitespacesAndNewlines),
            upstream: upstreamNames,
            downstream: downstreamNames,
            mastery: mastery,
            notes: nil
        )

        isSavingMemory = true
        Task { [weak self] in
            do {
                let saved = try await apiClient.upsertMemory(
                    repoID: repoID,
                    nodeID: node.id,
                    request: request
                )
                self?.memoryByNodeID[node.id] = saved
                self?.isSavingMemory = false
                self?.memorySavedFeedback = "已保存"
            } catch {
                self?.isSavingMemory = false
                self?.showToast("保存失败：\(error.localizedDescription)")
            }
        }
    }

    // MARK: - Quick Open (VS Code / PyCharm / Finder)

    func openInEditor(_ editor: String) {
        guard let apiClient, let repoID = selectedRepoID, let node = selectedNode else { return }
        Task { [weak self] in
            do {
                let jump = try await apiClient.fetchIdeJump(
                    repoID: repoID,
                    path: node.filePath,
                    line: node.startLine,
                    editor: editor
                )
                if let url = URL(string: jump.uri), NSWorkspace.shared.open(url) {
                    let displayName = editor == "pycharm" ? "PyCharm" : "VS Code"
                    self?.showToast("已在 \(displayName) 打开 \(node.fileName):\(node.startLine)")
                } else {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(jump.cliCommand, forType: .string)
                    self?.showToast("未检测到编辑器协议，已复制命令：\(jump.cliCommand)")
                }
            } catch {
                self?.showToast("跳转失败：\(error.localizedDescription)")
            }
        }
    }

    func revealInFinder() {
        guard let repo = selectedRepo, let node = selectedNode else { return }
        let fileURL = URL(fileURLWithPath: repo.rootPath, isDirectory: true)
            .appendingPathComponent(node.filePath)
        if FileManager.default.fileExists(atPath: fileURL.path) {
            NSWorkspace.shared.activateFileViewerSelecting([fileURL])
        } else {
            showToast("文件不存在：\(fileURL.path)")
        }
    }

    // MARK: - Toast

    func showToast(_ message: String) {
        toastDismissTask?.cancel()
        toastMessage = message
        toastDismissTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_600_000_000)
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.2)) {
                self?.toastMessage = nil
            }
        }
    }
}

private extension CGFloat {
    var roundedToTwoDecimals: CGFloat {
        (self * 100).rounded() / 100
    }
}
