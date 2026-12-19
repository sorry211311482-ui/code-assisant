import CodeAssistantCore
import SwiftUI

struct NodeInspectorView: View {
    @Bindable var viewModel: AppViewModel
    let node: ArchitectureNode
    let repo: RepoInfo

    private var highlight: ChainHighlight? { viewModel.chainHighlight }

    var body: some View {
        VStack(spacing: 0) {
            headerSection
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 12)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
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
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                Circle()
                    .fill(node.mastery.dotColor)
                    .frame(width: 9, height: 9)
                    .padding(.top, 6)

                Text(node.label)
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

            Text("\(node.filePath):\(node.startLine)")
                .font(.system(size: 11.5, design: .monospaced))
                .foregroundStyle(.secondary)
                .textSelection(.enabled)

            HStack(spacing: 6) {
                tagPill(text: node.inferredLanguage, systemImage: "chevron.left.forwardslash.chevron.right")
                tagPill(
                    text: repo.role.shortBadge,
                    systemImage: repo.role == .reference ? "lock.fill" : "pencil"
                )
                if node.isCore {
                    tagPill(text: "核心模块", systemImage: "sparkles")
                }
            }

            if !node.roleSummary.isEmpty {
                Text(node.roleSummary)
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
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
                get: { node.mastery },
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
            sectionLabel("一句话笔记")

            TextField(
                "用一句话记下这个模块的职责或关键入口…",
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

    // MARK: - Upstream & Downstream Chips

    private var relationsSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            let upstream = highlight?.upstreamNodes ?? []
            let downstream = highlight?.downstreamNodes ?? []

            relationGroup(
                title: "上游调用方",
                count: upstream.count,
                emptyText: "无直接上游（入口模块）",
                systemImage: "arrow.up.left",
                nodes: upstream
            )

            relationGroup(
                title: "下游被调用方",
                count: downstream.count,
                emptyText: "无直接下游（叶子模块）",
                systemImage: "arrow.down.right",
                nodes: downstream
            )
        }
    }

    private func relationGroup(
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
                FlowChipsLayout(spacing: 6) {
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
                sectionLabel("源码预览")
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
                            let isTarget = line.number == node.startLine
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
                .frame(minHeight: 220, maxHeight: 340)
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

/// Simple wrapping flow layout for upstream/downstream node chips.
private struct FlowChipsLayout: Layout {
    let spacing: CGFloat

    init(spacing: CGFloat = 6) {
        self.spacing = spacing
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? 320
        var currentX: CGFloat = 0
        var currentY: CGFloat = 0
        var rowHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if currentX > 0 && currentX + size.width > maxWidth {
                currentX = 0
                currentY += rowHeight + spacing
                rowHeight = 0
            }
            currentX += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
        return CGSize(width: maxWidth, height: currentY + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var currentX = bounds.minX
        var currentY = bounds.minY
        var rowHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if currentX > bounds.minX && currentX + size.width > bounds.maxX {
                currentX = bounds.minX
                currentY += rowHeight + spacing
                rowHeight = 0
            }
            subview.place(
                at: CGPoint(x: currentX, y: currentY),
                proposal: ProposedViewSize(size)
            )
            currentX += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
