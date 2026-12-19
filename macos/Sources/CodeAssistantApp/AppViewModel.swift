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

    // Layered Navigation State (L1 Overview <-> L2 Module Detail)
    var navigation = LayeredNavigationState()

    // L1 Overview State
    var architectureOverview: ArchitectureOverviewResponse?
    var moduleGraphLayout: ModuleGraphLayout?

    // L2 Symbol Detail State
    var architectureMap: ArchitectureMapResponse?
    var graphLayout: GraphLayout?

    // Shared Memory & Loading State
    var memoryByNodeID: [String: LearningMemoryItem] = [:]
    var isLoadingMap = false
    var bannerMessage: String?

    // Selection, Hover, Search & Camera
    var selectedModuleID: String?
    var hoveredModuleID: String?
    var selectedNodeID: String?
    var searchQuery: String = ""
    var zoomScale: CGFloat = 1.0
    var panOffset: CGSize = .zero
    var fitTrigger: Int = 0
    var focusRequest: NodeFocusRequest?

    // On-Demand AI Explanation State
    var explanationState: ExplanationLoadState = .idle
    var cachedExplanationsByTargetID: [String: NodeExplanation] = [:]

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
    private var explanationTask: Task<Void, Never>?
    private var memorySaveTask: Task<Void, Never>?
    private var toastDismissTask: Task<Void, Never>?
    private var focusNonce = 0

    init(backendManager: BackendManager = BackendManager()) {
        self.backendManager = backendManager
    }

    var mapLevel: MapLevel { navigation.level }

    var selectedRepo: RepoInfo? {
        guard let selectedRepoID else { return nil }
        return repos.first { $0.repoID == selectedRepoID }
    }

    var selectedModule: ModuleNode? {
        guard mapLevel.isOverview, let selectedModuleID, let architectureOverview else { return nil }
        return architectureOverview.modules.first { $0.id == selectedModuleID }
    }

    var selectedNode: ArchitectureNode? {
        guard !mapLevel.isOverview, let selectedNodeID, let architectureMap else { return nil }
        return architectureMap.nodes.first { $0.id == selectedNodeID }
    }

    /// Active highlight in L1: selected module takes precedence; hovering previews dependencies gently.
    var activeModuleHighlight: ModuleChainHighlight? {
        guard mapLevel.isOverview, let architectureOverview else { return nil }
        let targetID = selectedModuleID ?? hoveredModuleID
        return GraphLayoutEngine.computeHighlight(for: targetID, in: architectureOverview)
    }

    var selectedModuleHighlight: ModuleChainHighlight? {
        guard mapLevel.isOverview, let architectureOverview else { return nil }
        return GraphLayoutEngine.computeHighlight(for: selectedModuleID, in: architectureOverview)
    }

    var chainHighlight: ChainHighlight? {
        guard !mapLevel.isOverview, let architectureMap else { return nil }
        return GraphLayoutEngine.computeHighlight(for: selectedNodeID, in: architectureMap)
    }

    var searchMatchingIDs: Set<String> {
        switch mapLevel {
        case .overview:
            guard let architectureOverview else { return [] }
            return GraphLayoutEngine.matchingModuleIDs(query: searchQuery, in: architectureOverview)
        case .moduleDetail:
            guard let architectureMap else { return [] }
            return GraphLayoutEngine.matchingNodeIDs(query: searchQuery, in: architectureMap)
        }
    }

    var hasActiveSelection: Bool {
        selectedModule != nil || selectedNode != nil
    }

    var isInspectorPresented: Bool {
        get { hasActiveSelection }
        set {
            if !newValue {
                clearSelection()
            }
        }
    }

    var metadataSummaryText: String {
        guard let repo = selectedRepo else { return "" }
        return LayeredNavigationState.formatMetadataSummary(
            repoName: repo.name,
            level: mapLevel,
            overview: architectureOverview,
            detailMap: architectureMap
        )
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

    // MARK: - Repositories & Layered Map Loading

    func loadReposAndInitialMap() async {
        guard let apiClient else { return }
        isLoadingRepos = true
        defer { isLoadingRepos = false }

        do {
            let loaded = try await apiClient.listRepos()
            repos = loaded
            if let current = selectedRepoID, loaded.contains(where: { $0.repoID == current }) {
                await loadOverview(for: current)
            } else if let piRepo = loaded.first(where: { $0.name.lowercased() == "pi" }) {
                selectedRepoID = piRepo.repoID
                await loadOverview(for: piRepo.repoID)
            } else if let first = loaded.first {
                selectedRepoID = first.repoID
                await loadOverview(for: first.repoID)
            } else {
                selectedRepoID = nil
                architectureOverview = nil
                moduleGraphLayout = nil
                architectureMap = nil
                graphLayout = nil
                memoryByNodeID = [:]
                cachedExplanationsByTargetID = [:]
                navigation.resetForRepoSwitch()
                clearSelection()
            }
        } catch {
            bannerMessage = error.localizedDescription
        }
    }

    func selectRepo(_ repoID: String) async {
        guard selectedRepoID != repoID || architectureOverview == nil else { return }
        selectedRepoID = repoID
        navigation.resetForRepoSwitch()
        architectureMap = nil
        graphLayout = nil
        cachedExplanationsByTargetID = [:]
        clearSelection()
        searchQuery = ""
        await loadOverview(for: repoID)
    }

    func refreshCurrentMap() async {
        guard let repoID = selectedRepoID else {
            await loadReposAndInitialMap()
            return
        }
        switch mapLevel {
        case .overview:
            await loadOverview(for: repoID, preserveSelection: true)
        case .moduleDetail(let scopePath, _):
            await loadModuleDetailMap(for: repoID, scopePath: scopePath, preserveSelection: true)
        }
    }

    private func loadOverview(for repoID: String, preserveSelection: Bool = false) async {
        guard let apiClient else { return }
        isLoadingMap = true
        bannerMessage = nil
        defer { isLoadingMap = false }

        do {
            async let overviewTask = apiClient.fetchArchitectureOverview(
                repoID: repoID,
                hideGlue: true,
                maxModules: 20
            )
            async let memoryTask = apiClient.listMemory(repoID: repoID)
            let (overview, memoryItems) = try await (overviewTask, memoryTask)

            memoryByNodeID = Dictionary(uniqueKeysWithValues: memoryItems.map { ($0.nodeID, $0) })
            for mod in overview.modules {
                if let cached = mod.cachedExplanation {
                    cachedExplanationsByTargetID[mod.id] = cached
                }
            }

            navigation.returnToOverview()
            architectureOverview = overview
            moduleGraphLayout = GraphLayoutEngine.layout(overview: overview)

            if preserveSelection,
               let currentID = selectedModuleID,
               let module = overview.modules.first(where: { $0.id == currentID }) {
                oneLinerDraft = memoryByNodeID[module.id]?.oneLiner ?? ""
                explanationState = ExplanationStateMapper.initialState(for: module)
                fetchSourcePreview(path: module.entryFile, startLine: module.entryLine, repoID: repoID)
            } else {
                clearSelection()
                requestFitToView()
            }
        } catch {
            bannerMessage = error.localizedDescription
        }
    }

    func drillIntoModule(_ module: ModuleNode) {
        guard let repoID = selectedRepoID else { return }
        hoveredModuleID = nil
        clearSelection()
        searchQuery = ""
        architectureMap = nil
        graphLayout = nil
        navigation.enterModule(module)
        Task {
            await loadModuleDetailMap(for: repoID, scopePath: module.scopePath, preserveSelection: false)
        }
    }

    func returnToOverview() {
        guard !mapLevel.isOverview else { return }
        clearSelection()
        searchQuery = ""
        hoveredModuleID = nil
        navigation.returnToOverview()
        requestFitToView()
    }

    private func loadModuleDetailMap(
        for repoID: String,
        scopePath: String,
        preserveSelection: Bool
    ) async {
        guard let apiClient else { return }
        isLoadingMap = true
        bannerMessage = nil
        defer { isLoadingMap = false }

        do {
            async let mapTask = apiClient.fetchArchitectureMap(
                repoID: repoID,
                scopePath: scopePath,
                entryHint: nil,
                hideGlue: true,
                maxNodes: 16
            )
            async let memoryTask = apiClient.listMemory(repoID: repoID)
            let (map, memoryItems) = try await (mapTask, memoryTask)

            memoryByNodeID = Dictionary(uniqueKeysWithValues: memoryItems.map { ($0.nodeID, $0) })
            architectureMap = map
            graphLayout = GraphLayoutEngine.layout(map: map)

            if preserveSelection,
               let currentID = selectedNodeID,
               let node = map.nodes.first(where: { $0.id == currentID }) {
                oneLinerDraft = memoryByNodeID[node.id]?.oneLiner ?? ""
                loadCachedExplanationForSymbol(node, repoID: repoID)
                fetchSourcePreview(path: node.filePath, startLine: node.startLine, repoID: repoID)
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
        panel.message = "请选择一个本地 Python、TypeScript 或 JavaScript 项目文件夹，用于生成分层架构地图。"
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
            navigation.resetForRepoSwitch()
            architectureMap = nil
            graphLayout = nil
            cachedExplanationsByTargetID = [:]
            clearSelection()
            await loadOverview(for: mounted.repoID)
            showToast("已挂载仓库「\(mounted.name)」")
        } catch {
            mountErrorMessage = error.localizedDescription
        }
    }

    func cancelMountRepository() {
        pendingMountURL = nil
        mountErrorMessage = nil
    }

    // MARK: - Selection, Hover, Search & Camera

    func selectModule(_ moduleID: String, centerOnCanvas: Bool = false) {
        guard let overview = architectureOverview,
              let module = overview.modules.first(where: { $0.id == moduleID }) else {
            return
        }
        selectedNodeID = nil
        selectedModuleID = moduleID
        oneLinerDraft = memoryByNodeID[moduleID]?.oneLiner ?? ""
        memorySavedFeedback = nil
        explanationTask?.cancel()

        if let cached = cachedExplanationsByTargetID[moduleID] ?? module.cachedExplanation {
            explanationState = .loaded(cached)
        } else {
            explanationState = .uncached
        }

        if let repoID = selectedRepoID {
            fetchSourcePreview(path: module.entryFile, startLine: module.entryLine, repoID: repoID)
        }
        if centerOnCanvas {
            focusNonce += 1
            focusRequest = NodeFocusRequest(nodeID: moduleID, nonce: focusNonce)
        }
    }

    func selectNode(_ nodeID: String, centerOnCanvas: Bool = false) {
        guard let map = architectureMap,
              let node = map.nodes.first(where: { $0.id == nodeID }) else {
            return
        }
        selectedModuleID = nil
        selectedNodeID = nodeID
        oneLinerDraft = memoryByNodeID[nodeID]?.oneLiner ?? ""
        memorySavedFeedback = nil
        explanationTask?.cancel()

        if let repoID = selectedRepoID {
            loadCachedExplanationForSymbol(node, repoID: repoID)
            fetchSourcePreview(path: node.filePath, startLine: node.startLine, repoID: repoID)
        }
        if centerOnCanvas {
            focusNonce += 1
            focusRequest = NodeFocusRequest(nodeID: nodeID, nonce: focusNonce)
        }
    }

    func clearSelection() {
        selectedModuleID = nil
        selectedNodeID = nil
        sourceFetchTask?.cancel()
        explanationTask?.cancel()
        sourceSlice = nil
        sourceError = nil
        isLoadingSource = false
        explanationState = .idle
        memorySavedFeedback = nil
    }

    func jumpToFirstSearchMatch() {
        let matches = searchMatchingIDs
        switch mapLevel {
        case .overview:
            if let first = architectureOverview?.modules.first(where: { matches.contains($0.id) }) {
                selectModule(first.id, centerOnCanvas: true)
            }
        case .moduleDetail:
            if let first = architectureMap?.nodes.first(where: { matches.contains($0.id) }) {
                selectNode(first.id, centerOnCanvas: true)
            }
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

    // MARK: - On-Demand AI Explanation & SQLite Cache

    private func loadCachedExplanationForSymbol(_ node: ArchitectureNode, repoID: String) {
        if let local = cachedExplanationsByTargetID[node.id] {
            explanationState = .loaded(local)
            return
        }
        guard let apiClient else {
            explanationState = .uncached
            return
        }
        explanationState = .checkingCache
        let targetID = node.id
        explanationTask = Task { [weak self] in
            do {
                let cached = try await apiClient.fetchCachedExplanation(repoID: repoID, targetID: targetID)
                guard !Task.isCancelled, self?.selectedNodeID == targetID else { return }
                if let cached {
                    self?.cachedExplanationsByTargetID[targetID] = cached
                }
                self?.explanationState = ExplanationStateMapper.state(forCachedResult: cached)
            } catch {
                guard !Task.isCancelled, self?.selectedNodeID == targetID else { return }
                self?.explanationState = .uncached
            }
        }
    }

    func requestExplanation(forceRefresh: Bool = false) {
        guard apiClient != nil, let repoID = selectedRepoID else { return }

        if let module = selectedModule {
            let upstream = selectedModuleHighlight?.upstreamLinks.map(\.module.label) ?? []
            let downstream = selectedModuleHighlight?.downstreamLinks.map(\.module.label) ?? []
            let req = ExplanationStateMapper.makeExplainRequest(
                for: module,
                upstream: upstream,
                downstream: downstream,
                forceRefresh: forceRefresh
            )
            runExplainRequest(req, repoID: repoID, isModule: true)
        } else if let node = selectedNode {
            let upstream = chainHighlight?.upstreamNodes.map(\.label) ?? []
            let downstream = chainHighlight?.downstreamNodes.map(\.label) ?? []
            let req = ExplanationStateMapper.makeExplainRequest(
                for: node,
                scopePath: mapLevel.scopePath,
                upstream: upstream,
                downstream: downstream,
                forceRefresh: forceRefresh
            )
            runExplainRequest(req, repoID: repoID, isModule: false)
        }
    }

    private func runExplainRequest(_ request: ExplainRequest, repoID: String, isModule: Bool) {
        guard let apiClient else { return }
        explanationTask?.cancel()
        explanationState = .generating
        let targetID = request.targetID

        explanationTask = Task { [weak self] in
            do {
                let result = try await apiClient.generateExplanation(repoID: repoID, request: request)
                guard !Task.isCancelled else { return }
                self?.cachedExplanationsByTargetID[targetID] = result
                if isModule {
                    self?.applyCachedExplanationToModule(result, moduleID: targetID)
                    guard self?.selectedModuleID == targetID else { return }
                } else {
                    guard self?.selectedNodeID == targetID else { return }
                }
                self?.explanationState = .loaded(result)
            } catch {
                guard !Task.isCancelled else { return }
                if isModule, self?.selectedModuleID != targetID { return }
                if !isModule, self?.selectedNodeID != targetID { return }
                self?.explanationState = ExplanationStateMapper.state(for: error)
            }
        }
    }

    private func applyCachedExplanationToModule(_ explanation: NodeExplanation, moduleID: String) {
        guard var overview = architectureOverview,
              let index = overview.modules.firstIndex(where: { $0.id == moduleID }) else {
            return
        }
        overview.modules[index].cachedExplanation = explanation
        architectureOverview = overview
        moduleGraphLayout = GraphLayoutEngine.layout(overview: overview)
    }

    // MARK: - Source Preview

    private func fetchSourcePreview(path: String, startLine: Int, repoID: String) {
        guard let apiClient else { return }
        sourceFetchTask?.cancel()
        isLoadingSource = true
        sourceError = nil
        sourceSlice = nil

        let start = max(1, startLine - 6)
        let end = start + 54

        sourceFetchTask = Task { [weak self] in
            do {
                let slice = try await apiClient.fetchFileSlice(
                    repoID: repoID,
                    path: path,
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

    // MARK: - Mastery & One-Line Note Sync (L1 + L2)

    func updateMastery(_ mastery: Mastery) {
        guard let repoID = selectedRepoID else { return }
        if let module = selectedModule {
            applyLocalModuleMastery(mastery, to: module.id)
            let upstream = selectedModuleHighlight?.upstreamLinks.map(\.module.label) ?? []
            let downstream = selectedModuleHighlight?.downstreamLinks.map(\.module.label) ?? []
            persistMemory(
                nodeID: module.id,
                title: module.label,
                repoID: repoID,
                mastery: mastery,
                oneLiner: oneLinerDraft,
                upstream: upstream,
                downstream: downstream
            )
        } else if let node = selectedNode {
            applyLocalNodeMastery(mastery, to: node.id)
            let upstream = chainHighlight?.upstreamNodes.map(\.label) ?? []
            let downstream = chainHighlight?.downstreamNodes.map(\.label) ?? []
            persistMemory(
                nodeID: node.id,
                title: node.label,
                repoID: repoID,
                mastery: mastery,
                oneLiner: oneLinerDraft,
                upstream: upstream,
                downstream: downstream
            )
        }
    }

    func scheduleOneLinerSave(_ newText: String) {
        oneLinerDraft = newText
        guard let repoID = selectedRepoID else { return }

        let target: (id: String, title: String, mastery: Mastery, upstream: [String], downstream: [String])?
        if let module = selectedModule {
            target = (
                module.id,
                module.label,
                module.mastery,
                selectedModuleHighlight?.upstreamLinks.map(\.module.label) ?? [],
                selectedModuleHighlight?.downstreamLinks.map(\.module.label) ?? []
            )
        } else if let node = selectedNode {
            target = (
                node.id,
                node.label,
                node.mastery,
                chainHighlight?.upstreamNodes.map(\.label) ?? [],
                chainHighlight?.downstreamNodes.map(\.label) ?? []
            )
        } else {
            target = nil
        }

        guard let target else { return }
        memorySaveTask?.cancel()
        memorySavedFeedback = nil
        memorySaveTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 550_000_000)
            guard !Task.isCancelled else { return }
            self?.persistMemory(
                nodeID: target.id,
                title: target.title,
                repoID: repoID,
                mastery: target.mastery,
                oneLiner: newText,
                upstream: target.upstream,
                downstream: target.downstream
            )
        }
    }

    func saveOneLinerImmediately() {
        guard let repoID = selectedRepoID else { return }
        memorySaveTask?.cancel()
        if let module = selectedModule {
            persistMemory(
                nodeID: module.id,
                title: module.label,
                repoID: repoID,
                mastery: module.mastery,
                oneLiner: oneLinerDraft,
                upstream: selectedModuleHighlight?.upstreamLinks.map(\.module.label) ?? [],
                downstream: selectedModuleHighlight?.downstreamLinks.map(\.module.label) ?? []
            )
        } else if let node = selectedNode {
            persistMemory(
                nodeID: node.id,
                title: node.label,
                repoID: repoID,
                mastery: node.mastery,
                oneLiner: oneLinerDraft,
                upstream: chainHighlight?.upstreamNodes.map(\.label) ?? [],
                downstream: chainHighlight?.downstreamNodes.map(\.label) ?? []
            )
        }
    }

    private func applyLocalModuleMastery(_ mastery: Mastery, to moduleID: String) {
        guard var overview = architectureOverview,
              let index = overview.modules.firstIndex(where: { $0.id == moduleID }) else {
            return
        }
        overview.modules[index].mastery = mastery
        architectureOverview = overview
        moduleGraphLayout = GraphLayoutEngine.layout(overview: overview)
    }

    private func applyLocalNodeMastery(_ mastery: Mastery, to nodeID: String) {
        guard var map = architectureMap,
              let index = map.nodes.firstIndex(where: { $0.id == nodeID }) else {
            return
        }
        map.nodes[index].mastery = mastery
        architectureMap = map
        graphLayout = GraphLayoutEngine.layout(map: map)
    }

    private func persistMemory(
        nodeID: String,
        title: String,
        repoID: String,
        mastery: Mastery,
        oneLiner: String,
        upstream: [String],
        downstream: [String]
    ) {
        guard let apiClient else { return }
        let request = LearningMemoryUpsertRequest(
            moduleTitle: title,
            oneLiner: oneLiner.trimmingCharacters(in: .whitespacesAndNewlines),
            upstream: upstream,
            downstream: downstream,
            mastery: mastery,
            notes: nil
        )

        isSavingMemory = true
        Task { [weak self] in
            do {
                let saved = try await apiClient.upsertMemory(
                    repoID: repoID,
                    nodeID: nodeID,
                    request: request
                )
                self?.memoryByNodeID[nodeID] = saved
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
        guard let apiClient, let repoID = selectedRepoID else { return }
        let filePath: String
        let startLine: Int
        let fileName: String
        if let module = selectedModule {
            filePath = module.entryFile
            startLine = module.entryLine
            fileName = module.fileName
        } else if let node = selectedNode {
            filePath = node.filePath
            startLine = node.startLine
            fileName = node.fileName
        } else {
            return
        }

        Task { [weak self] in
            do {
                let jump = try await apiClient.fetchIdeJump(
                    repoID: repoID,
                    path: filePath,
                    line: startLine,
                    editor: editor
                )
                if let url = URL(string: jump.uri), NSWorkspace.shared.open(url) {
                    let displayName = editor == "pycharm" ? "PyCharm" : "VS Code"
                    self?.showToast("已在 \(displayName) 打开 \(fileName):\(startLine)")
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
        guard let repo = selectedRepo else { return }
        let relativePath: String
        if let module = selectedModule {
            relativePath = module.entryFile
        } else if let node = selectedNode {
            relativePath = node.filePath
        } else {
            return
        }
        let fileURL = URL(fileURLWithPath: repo.rootPath, isDirectory: true)
            .appendingPathComponent(relativePath)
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
