import CodeAssistantCore
import SwiftUI

struct ContentView: View {
    @Bindable var viewModel: AppViewModel
    @FocusState private var isSearchFocused: Bool

    var body: some View {
        mainStage
            .inspector(isPresented: $viewModel.isInspectorPresented) {
                if let repo = viewModel.selectedRepo {
                    if let module = viewModel.selectedModule {
                        NodeInspectorView(
                            viewModel: viewModel,
                            target: .module(module),
                            repo: repo
                        )
                        .inspectorColumnWidth(min: 350, ideal: 390, max: 470)
                    } else if let node = viewModel.selectedNode {
                        NodeInspectorView(
                            viewModel: viewModel,
                            target: .symbol(node),
                            repo: repo
                        )
                        .inspectorColumnWidth(min: 350, ideal: 390, max: 470)
                    } else {
                        Color.clear
                    }
                } else {
                    Color.clear
                }
            }
            .toolbar {
                toolbarContent
            }
            .sheet(isPresented: Binding(
                get: { viewModel.pendingMountURL != nil },
                set: { if !$0 { viewModel.cancelMountRepository() } }
            )) {
                if let folderURL = viewModel.pendingMountURL {
                    MountRepoSheet(
                        folderURL: folderURL,
                        isSubmitting: viewModel.isMountingRepo,
                        errorMessage: viewModel.mountErrorMessage,
                        onConfirm: { name, role, hint in
                            Task {
                                await viewModel.confirmMountRepository(
                                    name: name,
                                    role: role,
                                    languageHint: hint
                                )
                            }
                        },
                        onCancel: {
                            viewModel.cancelMountRepository()
                        }
                    )
                }
            }
            .overlay(alignment: .top) {
                if let toast = viewModel.toastMessage {
                    toastPill(toast)
                        .padding(.top, 12)
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
            }
            .onExitCommand {
                if viewModel.hasActiveSelection {
                    withAnimation(.easeOut(duration: 0.16)) {
                        viewModel.clearSelection()
                    }
                } else if !viewModel.searchQuery.isEmpty {
                    viewModel.searchQuery = ""
                } else if !viewModel.mapLevel.isOverview {
                    withAnimation(.easeOut(duration: 0.2)) {
                        viewModel.returnToOverview()
                    }
                }
            }
            .task {
                await viewModel.bootstrap()
            }
            .onReceive(NotificationCenter.default.publisher(for: .focusSearchField)) { _ in
                isSearchFocused = true
            }
    }

    // MARK: - Main Stage

    @ViewBuilder
    private var mainStage: some View {
        switch viewModel.connectionState {
        case .connecting:
            VStack(spacing: 12) {
                ProgressView()
                    .controlSize(.regular)
                Text("正在连接本地代码分析服务…")
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(nsColor: .windowBackgroundColor))

        case .failed(let message):
            VStack(spacing: 14) {
                Image(systemName: "exclamationmark.triangle")
                    .font(.system(size: 28, weight: .regular))
                    .foregroundStyle(.secondary)
                Text("无法连接本地后端服务")
                    .font(.system(size: 16, weight: .semibold))
                Text(message)
                    .font(.system(size: 12.5))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 420)
                Button("重试连接") {
                    Task { await viewModel.bootstrap() }
                }
                .buttonStyle(.borderedProminent)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(nsColor: .windowBackgroundColor))

        case .connected:
            if viewModel.repos.isEmpty && !viewModel.isLoadingRepos {
                WelcomeView(onChooseFolder: viewModel.presentFolderPicker)
            } else if let repo = viewModel.selectedRepo, hasReadyCanvas {
                ZStack {
                    CodeMapCanvasView(viewModel: viewModel, repo: repo)

                    if viewModel.isLoadingMap {
                        loadingOverlay
                    }
                }
                .overlay(alignment: .top) {
                    if let banner = viewModel.bannerMessage {
                        errorBanner(banner)
                            .padding(.top, 10)
                    }
                }
            } else {
                VStack(spacing: 12) {
                    ProgressView()
                    Text(viewModel.mapLevel.isOverview ? "正在生成模块架构总览…" : "正在分析模块内部调用链…")
                        .font(.system(size: 13))
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(nsColor: .windowBackgroundColor))
            }
        }
    }

    private var hasReadyCanvas: Bool {
        if viewModel.mapLevel.isOverview {
            return viewModel.moduleGraphLayout != nil
        } else {
            return viewModel.graphLayout != nil || viewModel.moduleGraphLayout != nil
        }
    }

    private var loadingOverlay: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text(viewModel.mapLevel.isOverview ? "刷新模块总览…" : "加载模块内部符号…")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(.ultraThinMaterial, in: Capsule(style: .continuous))
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(Color(nsColor: .separatorColor).opacity(0.5), lineWidth: 0.5)
        )
    }

    private func errorBanner(_ text: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(.orange)
            Text(text)
                .font(.system(size: 12))
                .foregroundStyle(.primary)
            Button {
                viewModel.bannerMessage = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(.regularMaterial, in: Capsule(style: .continuous))
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(Color(nsColor: .separatorColor).opacity(0.6), lineWidth: 0.5)
        )
    }

    private func toastPill(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(.primary)
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .background(.regularMaterial, in: Capsule(style: .continuous))
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(Color(nsColor: .separatorColor).opacity(0.6), lineWidth: 0.5)
            )
            .shadow(color: .black.opacity(0.08), radius: 8, x: 0, y: 3)
    }

    // MARK: - Native Toolbar

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItemGroup(placement: .navigation) {
            repoSwitcherMenu

            if let repo = viewModel.selectedRepo {
                Text(repo.role.shortBadge)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(
                        Capsule(style: .continuous)
                            .fill(Color(nsColor: .controlBackgroundColor))
                    )
                    .overlay(
                        Capsule(style: .continuous)
                            .strokeBorder(Color(nsColor: .separatorColor).opacity(0.6), lineWidth: 0.5)
                    )
            }

            Button {
                viewModel.presentFolderPicker()
            } label: {
                Label("添加仓库", systemImage: "plus")
            }
            .help("选择本地文件夹添加代码仓 (⌘O)")
        }

        ToolbarItem(placement: .principal) {
            searchBar
        }

        ToolbarItem(placement: .automatic) {
            Spacer()
        }

        ToolbarItemGroup(placement: .primaryAction) {
            zoomControls

            Button {
                Task { await viewModel.refreshCurrentMap() }
            } label: {
                Label("刷新地图", systemImage: "arrow.clockwise")
            }
            .disabled(viewModel.isLoadingMap)
            .help("刷新当前层级地图 (⌘R)")
        }
    }

    private var repoSwitcherMenu: some View {
        Menu {
            if viewModel.repos.isEmpty {
                Text("尚未挂载仓库")
            } else {
                ForEach(viewModel.repos) { repo in
                    Button {
                        Task { await viewModel.selectRepo(repo.repoID) }
                    } label: {
                        HStack {
                            Text("\(repo.name)（\(repo.role.shortBadge)）")
                            if repo.repoID == viewModel.selectedRepoID {
                                Image(systemName: "checkmark")
                            }
                        }
                    }
                }
                Divider()
            }

            Button {
                viewModel.presentFolderPicker()
            } label: {
                Label("添加本地仓库…", systemImage: "folder.badge.plus")
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "shippingbox")
                    .font(.system(size: 12, weight: .medium))
                Text(viewModel.selectedRepo?.name ?? "选择仓库")
                    .font(.system(size: 13, weight: .medium))
            }
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .help("切换代码仓库")
    }

    private var searchBar: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11.5))
                .foregroundStyle(.tertiary)

            TextField(
                viewModel.mapLevel.isOverview ? "搜索模块…" : "搜索符号…",
                text: $viewModel.searchQuery
            )
            .textFieldStyle(.plain)
            .font(.system(size: 12.5))
            .frame(width: 150)
            .focused($isSearchFocused)
            .onSubmit {
                viewModel.jumpToFirstSearchMatch()
            }

            if !viewModel.searchQuery.isEmpty {
                let count = viewModel.searchMatchingIDs.count
                Text("\(count)")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(.secondary)
                    .monospacedDigit()

                Button {
                    viewModel.searchQuery = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.tertiary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(Color(nsColor: .controlBackgroundColor))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
                .strokeBorder(Color(nsColor: .separatorColor).opacity(0.65), lineWidth: 0.75)
        )
    }

    private var zoomControls: some View {
        HStack(spacing: 2) {
            Button {
                viewModel.zoomOut()
            } label: {
                Image(systemName: "minus")
                    .font(.system(size: 11, weight: .medium))
                    .frame(width: 22, height: 22)
            }
            .buttonStyle(.borderless)
            .help("缩小 (⌘-)")

            Button {
                viewModel.resetZoomTo100()
            } label: {
                Text("\(Int((viewModel.zoomScale * 100).rounded()))%")
                    .font(.system(size: 11.5, weight: .medium))
                    .monospacedDigit()
                    .frame(minWidth: 40, minHeight: 22)
            }
            .buttonStyle(.borderless)
            .help("重置为 100%")

            Button {
                viewModel.zoomIn()
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 11, weight: .medium))
                    .frame(width: 22, height: 22)
            }
            .buttonStyle(.borderless)
            .help("放大 (⌘+)")

            Button {
                viewModel.requestFitToView()
            } label: {
                Image(systemName: "viewfinder")
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 24, height: 22)
            }
            .buttonStyle(.borderless)
            .help("适应画布 (⌘0)")
        }
    }
}

extension Notification.Name {
    static let focusSearchField = Notification.Name("CodeAssistant.FocusSearchField")
}
