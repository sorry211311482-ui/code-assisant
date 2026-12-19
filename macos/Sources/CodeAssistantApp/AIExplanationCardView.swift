import CodeAssistantCore
import SwiftUI

struct AIExplanationCardView: View {
    let state: ExplanationLoadState
    let targetKindLabel: String
    let onGenerate: () -> Void
    let onRefresh: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "sparkles")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Color.accentColor)

                Text("AI 导读")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.primary)

                Spacer()

                if case .loaded = state {
                    Button(action: onRefresh) {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(.secondary)
                            .frame(width: 22, height: 22)
                            .background(
                                Circle()
                                    .fill(Color(nsColor: .windowBackgroundColor).opacity(0.8))
                            )
                    }
                    .buttonStyle(.plain)
                    .help("重新生成 AI 导读")
                }
            }

            contentBody
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(Color(nsColor: .controlBackgroundColor))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(Color(nsColor: .separatorColor).opacity(0.65), lineWidth: 0.75)
        )
    }

    @ViewBuilder
    private var contentBody: some View {
        switch state {
        case .idle, .checkingCache:
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.small)
                Text("正在检查本地缓存…")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            }
            .padding(.vertical, 2)

        case .generating:
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.small)
                Text("正在生成人话导读…")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            }
            .padding(.vertical, 2)

        case .uncached:
            VStack(alignment: .leading, spacing: 9) {
                Text("按需生成该\(targetKindLabel)的人话职责、设计动机与阅读顺序，结果自动缓存在本地 SQLite。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                Button(action: onGenerate) {
                    Label("生成 AI 导读", systemImage: "sparkles")
                        .font(.system(size: 12, weight: .medium))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }

        case .loaded(let explanation):
            VStack(alignment: .leading, spacing: 10) {
                Text(explanation.oneLiner)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.primary)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)

                if !explanation.whyExists.isEmpty {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("为什么这么设计")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.tertiary)
                        Text(explanation.whyExists)
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                            .lineSpacing(2)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                }

                if !explanation.keyConcepts.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("关键概念")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.tertiary)
                        InspectorFlowLayout(spacing: 5) {
                            ForEach(explanation.keyConcepts, id: \.self) { concept in
                                Text(concept)
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2.5)
                                    .background(
                                        Capsule(style: .continuous)
                                            .fill(Color(nsColor: .windowBackgroundColor))
                                    )
                                    .overlay(
                                        Capsule(style: .continuous)
                                            .strokeBorder(Color(nsColor: .separatorColor).opacity(0.6), lineWidth: 0.5)
                                    )
                            }
                        }
                    }
                }

                if !explanation.readingOrder.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("建议阅读顺序")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.tertiary)
                        ForEach(Array(explanation.readingOrder.enumerated()), id: \.offset) { idx, step in
                            HStack(alignment: .top, spacing: 6) {
                                Text("\(idx + 1).")
                                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                                    .foregroundStyle(Color.accentColor.opacity(0.85))
                                Text(step)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }

                HStack(spacing: 5) {
                    Image(systemName: explanation.cached ? "internaldrive" : "checkmark.circle")
                        .font(.system(size: 9.5))
                    Text("\(explanation.cached ? "已缓存" : "刚生成") · \(explanation.model)")
                        .font(.system(size: 10.5))
                }
                .foregroundStyle(.tertiary)
                .padding(.top, 2)
            }

        case .llmNotConfigured(let message):
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 7) {
                    Image(systemName: "key")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                        .padding(.top, 1.5)
                    Text(message)
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }

                HStack {
                    Spacer()
                    Button("重新检查") {
                        onGenerate()
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Color.accentColor)
                }
            }

        case .promptInjectionBlocked(let message):
            noticeRow(icon: "shield.lefthalf.filled", tint: .orange, message: message, showRetry: false)

        case .budgetExceeded(let message):
            noticeRow(icon: "hourglass", tint: .orange, message: message, showRetry: true)

        case .upstreamError(let message), .failed(let message):
            noticeRow(icon: "exclamationmark.circle", tint: .secondary, message: message, showRetry: true)
        }
    }

    private func noticeRow(icon: String, tint: Color, message: String, showRetry: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 7) {
                Image(systemName: icon)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(tint)
                    .padding(.top, 1.5)
                Text(message)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if showRetry {
                HStack {
                    Spacer()
                    Button("重试") {
                        onGenerate()
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Color.accentColor)
                }
            }
        }
    }
}

/// Shared wrapping flow layout for chips in Inspector & AI Explanation card.
struct InspectorFlowLayout: Layout {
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
