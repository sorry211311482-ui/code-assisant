import CodeAssistantCore
import SwiftUI

enum InspectorTarget {
    case module(ModuleNode)
    case symbol(ArchitectureNode)

    var title: String {
        switch self {
        case .module(let mod): return mod.label
        case .symbol(let node): return node.label
        }
    }

    var filePath: String {
        switch self {
        case .module(let mod): return mod.entryFile
        case .symbol(let node): return node.filePath
        }
    }

    var startLine: Int {
        switch self {
        case .module(let mod): return mod.entryLine
        case .symbol(let node): return node.startLine
        }
    }

    var mastery: Mastery {
        switch self {
        case .module(let mod): return mod.mastery
        case .symbol(let node): return node.mastery
        }
    }

    var targetKindLabel: String {
        switch self {
        case .module: return "模块"
        case .symbol: return "符号"
        }
    }
}

struct NodeInspectorView: View {
    @Bindable var viewModel: AppViewModel
    let target: InspectorTarget
    let repo: RepoInfo

    var body: some View {
        VStack(spacing: 0) {
            headerSection
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 12)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    AIExplanationCardView(
                        state: viewModel.explanationState,
                        targetKindLabel: target.targetKindLabel,
                        onGenerate: {
                            viewModel.requestExplanation(forceRefresh: false)
                        },
                        onRefresh: {
                            viewModel.requestExplanation(forceRefresh: true)
                        }
                    )

                    masterySection
                    oneLinerSection
                    Divider()
                    relationsSection
                    Divider()
                    quickOpenSection
                    Divider()
                    sourcePreviewSection
                }
                .padding(16)
            }
        }
        .background(Color(nsColor: .windowBackgroundColor))
    }

    // MARK: - Header

    private var headerSection: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .top, spacing: 8) {
                Circle()
                    .fill(target.mastery.dotColor)
                    .frame(width: 9, height: 9)
                    .padding(.top, 6)

                Text(target.title)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.primary)
                    .textSelection(.enabled)

                Spacer(minLength: 4)

                Button {
                    withAnimation(.easeOut(duration: 0.16)) {
                        viewModel.clearSelection()
                    }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 22, height: 22)
                        .background(
                            Circle()
                                .fill(Color(nsColor: .controlBackgroundColor))
                        )
                }
                .buttonStyle(.plain)
                .help("关闭详情面板 (Esc)")
            }

            Text("\(target.filePath):\(target.startLine)")
                .font(.system(size: 11.5, design: .monospaced))
                .foregroundStyle(.secondary)
                .textSelection(.enabled)

            headerTags

            switch target {
            case .module(let module):
                if !module.cleanedSummaryHint.isEmpty, viewModel.explanationState.explanation == nil {
                    Text(module.cleanedSummaryHint)
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Button {
                    withAnimation(.easeOut(duration: 0.2)) {
                        viewModel.drillIntoModule(module)
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text("进入模块内部")
                            .font(.system(size: 12.5, weight: .semibold))
                        Image(systemName: "arrow.right")
                            .font(.system(size: 11, weight: .semibold))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 2)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.regular)
                .padding(.top, 2)

            case .symbol(let node):
                if !node.roleSummary.isEmpty {
                    Text(node.roleSummary)
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 1)
                }
            }
        }
    }

    @ViewBuilder
    private var headerTags: some View {
        switch target {
        case .module(let module):
            InspectorFlowLayout(spacing: 6) {
                tagPill(
                    text: module.displayLanguage,
                    systemImage: "chevron.left.forwardslash.chevron.right"
                )
                tagPill(text: module.categoryDisplayTitle, systemImage: "shippingbox")
                tagPill(
                    text: "\(module.fileCount) 文件 · \(module.symbolCount) 符号",
                    systemImage: "doc.text"
                )
            }
        case .symbol(let node):
            InspectorFlowLayout(spacing: 6) {
                tagPill(
                    text: node.inferredLanguage,
                    systemImage: "chevron.left.forwardslash.chevron.right"
                )
                tagPill(
                    text: repo.role.shortBadge,
                    systemImage: repo.role == .reference ? "lock.fill" : "pencil"
                )
                if node.isCore {
                    tagPill(text: "核心符号", systemImage: "sparkles")
                }
            }
        }
    }

    private func tagPill(text: String, systemImage: String) -> some View {
        HStack(spacing: 4) {
            Image(systemName: systemImage)
                .font(.system(size: 9.5, weight: .medium))
            Text(text)
                .font(.system(size: 11, weight: .medium))
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(
            Capsule(style: .continuous)
                .fill(Color(nsColor: .controlBackgroundColor))
        )
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(Color(nsColor: .separatorColor).opacity(0.6), lineWidth: 0.5)
        )
    }

    // MARK: - Mastery

    private var masterySection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                sectionLabel("掌握度")
                Spacer()
                if viewModel.isSavingMemory {
                    ProgressView()
                        .controlSize(.mini)
                } else if let feedback = viewModel.memorySavedFeedback {
                    Label(feedback, systemImage: "checkmark.circle.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
            }

            Picker("掌握度", selection: Binding(
                get: { target.mastery },
                set: { viewModel.updateMastery($0) }
            )) {
                ForEach(Mastery.allCases) { level in
                    Text(level.displayTitle).tag(level)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
        }
    }

    // MARK: - One-Line Note

    private var oneLinerSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            sectionLabel("我的学习笔记")

            TextField(
                "用一句话记下这个\(target.targetKindLabel)的职责或关键入口…",
                text: Binding(
                    get: { viewModel.oneLinerDraft },
                    set: { viewModel.scheduleOneLinerSave($0) }
                ),
                axis: .vertical
            )
            .textFieldStyle(.plain)
            .font(.system(size: 12.5))
            .lineLimit(2...4)
            .padding(9)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color(nsColor: .controlBackgroundColor))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(Color(nsColor: .separatorColor).opacity(0.65), lineWidth: 0.75)
            )
            .onSubmit {
                viewModel.saveOneLinerImmediately()
            }
        }
    }

    // MARK: - Upstream & Downstream Relations (L1 Weighted Modules / L2 Symbols)

    @ViewBuilder
    private var relationsSection: some View {
        switch target {
        case .module:
            let highlight = viewModel.selectedModuleHighlight
            let upstream = highlight?.upstreamLinks ?? []
            let downstream = highlight?.downstreamLinks ?? []

            VStack(alignment: .leading, spacing: 12) {
                moduleRelationGroup(
                    title: "上游调用模块",
                    count: upstream.count,
                    emptyText: "无上游依赖（顶层入口模块）",
                    systemImage: "arrow.up.left",
                    links: upstream
                )

                moduleRelationGroup(
                    title: "下游依赖模块",
                    count: downstream.count,
                    emptyText: "无下游依赖（基础叶子模块）",
                    systemImage: "arrow.down.right",
                    links: downstream
                )
            }

        case .symbol:
            let highlight = viewModel.chainHighlight
            let upstream = highlight?.upstreamNodes ?? []
            let downstream = highlight?.downstreamNodes ?? []

            VStack(alignment: .leading, spacing: 12) {
                symbolRelationGroup(
                    title: "上游调用方",
                    count: upstream.count,
                    emptyText: "无直接上游（入口符号）",
                    systemImage: "arrow.up.left",
                    nodes: upstream
                )

                symbolRelationGroup(
                    title: "下游被调用方",
                    count: downstream.count,
                    emptyText: "无直接下游（叶子符号）",
                    systemImage: "arrow.down.right",
                    nodes: downstream
                )
            }
        }
    }

    private func moduleRelationGroup(
        title: String,
        count: Int,
        emptyText: String,
        systemImage: String,
        links: [ModuleDependencyLink]
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                sectionLabel(title)
                Text("\(count)")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(.tertiary)
                    .monospacedDigit()
            }

            if links.isEmpty {
                Text(emptyText)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.tertiary)
            } else {
                InspectorFlowLayout(spacing: 6) {
                    ForEach(links) { link in
                        Button {
                            withAnimation(.easeOut(duration: 0.18)) {
                                viewModel.selectModule(link.module.id, centerOnCanvas: true)
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: systemImage)
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(Color.accentColor)
                                Text(link.module.label)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(.primary)
                                Text("· \(link.weight) 处")
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(.secondary)
                                    .monospacedDigit()
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4.5)
                            .background(
                                Capsule(style: .continuous)
                                    .fill(Color(nsColor: .controlBackgroundColor))
                            )
                            .overlay(
                                Capsule(style: .continuous)
                                    .strokeBorder(Color(nsColor: .separatorColor).opacity(0.7), lineWidth: 0.6)
                            )
                        }
                        .buttonStyle(.plain)
                        .help("跳转到 \(link.module.label)（\(link.weight) 个文件引用）")
                    }
                }
            }
        }
    }

    private func symbolRelationGroup(
        title: String,
        count: Int,
        emptyText: String,
        systemImage: String,
        nodes: [ArchitectureNode]
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                sectionLabel(title)
                Text("\(count)")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(.tertiary)
                    .monospacedDigit()
            }

            if nodes.isEmpty {
                Text(emptyText)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.tertiary)
            } else {
                InspectorFlowLayout(spacing: 6) {
                    ForEach(nodes) { related in
                        Button {
                            withAnimation(.easeOut(duration: 0.18)) {
                                viewModel.selectNode(related.id, centerOnCanvas: true)
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: systemImage)
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(Color.accentColor)
                                Text(related.label)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(.primary)
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4.5)
                            .background(
                                Capsule(style: .continuous)
                                    .fill(Color(nsColor: .controlBackgroundColor))
                            )
                            .overlay(
                                Capsule(style: .continuous)
                                    .strokeBorder(Color(nsColor: .separatorColor).opacity(0.7), lineWidth: 0.6)
                            )
                        }
                        .buttonStyle(.plain)
                        .help("跳转到 \(related.label) (\(related.fileName):\(related.startLine))")
                    }
                }
            }
        }
    }

    // MARK: - Quick Open

    private var quickOpenSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionLabel("快捷打开")

            HStack(spacing: 8) {
                Button {
                    viewModel.openInEditor("vscode")
                } label: {
                    Label("VS Code", systemImage: "chevron.left.forwardslash.chevron.right")
                        .frame(maxWidth: .infinity)
                }
                .controlSize(.small)

                Button {
                    viewModel.openInEditor("pycharm")
                } label: {
                    Label("PyCharm", systemImage: "terminal")
                        .frame(maxWidth: .infinity)
                }
                .controlSize(.small)

                Button {
                    viewModel.revealInFinder()
                } label: {
                    Label("Finder", systemImage: "folder")
                        .frame(maxWidth: .infinity)
                }
                .controlSize(.small)
            }
            .buttonStyle(.bordered)
        }
    }

    // MARK: - Source Preview

    private var sourcePreviewSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                sectionLabel("入口源码预览")
                Spacer()
                if let slice = viewModel.sourceSlice {
                    Text("L\(slice.startLine)–L\(slice.endLine) / \(slice.totalLines) 行")
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(.tertiary)
                }
            }

            if viewModel.isLoadingSource {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("正在读取源码…")
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, minHeight: 110)
                .background(codeContainerBackground)
            } else if let sourceError = viewModel.sourceError {
                Text(sourceError)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(codeContainerBackground)
            } else if let slice = viewModel.sourceSlice {
                ScrollView([.horizontal, .vertical]) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(slice.numberedLines) { line in
                            let isTarget = line.number == target.startLine
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Text("\(line.number)")
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(isTarget ? Color.accentColor : Color(nsColor: .tertiaryLabelColor))
                                    .frame(width: 36, alignment: .trailing)
                                    .monospacedDigit()

                                Text(line.text.isEmpty ? " " : line.text)
                                    .font(.system(size: 11.5, design: .monospaced))
                                    .foregroundStyle(.primary)
                                    .textSelection(.enabled)
                                    .fixedSize(horizontal: true, vertical: false)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 2)
                            .padding(.horizontal, 8)
                            .background(
                                isTarget ? Color.accentColor.opacity(0.12) : Color.clear
                            )
                        }
                    }
                    .padding(.vertical, 8)
                }
                .frame(minHeight: 210, maxHeight: 320)
                .background(codeContainerBackground)
            }
        }
    }

    private var codeContainerBackground: some View {
        RoundedRectangle(cornerRadius: 9, style: .continuous)
            .fill(Color(nsColor: .textBackgroundColor))
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .strokeBorder(Color(nsColor: .separatorColor).opacity(0.65), lineWidth: 0.75)
            )
    }

    private func sectionLabel(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 11.5, weight: .semibold))
            .foregroundStyle(.secondary)
    }
}
