import CodeAssistantCore
import SwiftUI

extension Mastery {
    var dotColor: Color {
        switch self {
        case .unread:
            return Color(nsColor: .tertiaryLabelColor)
        case .confused:
            return Color(nsColor: .systemOrange)
        case .mastered:
            return Color(nsColor: .systemGreen)
        }
    }
}

struct NodeCardView: View {
    let layoutNode: LayoutNode
    let oneLiner: String?
    let isSelected: Bool
    let isDirectUpstream: Bool
    let isDirectDownstream: Bool
    let isSearchMatch: Bool
    let isDimmed: Bool
    let onSelect: () -> Void

    @State private var isHovering = false

    private var node: ArchitectureNode { layoutNode.node }

    private var subtitleText: String {
        if let oneLiner, !oneLiner.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return oneLiner
        }
        if !node.directoryPath.isEmpty {
            return node.directoryPath
        }
        return node.roleSummary
    }

    private var borderColor: Color {
        if isSelected {
            return .accentColor
        }
        if isDirectUpstream || isDirectDownstream {
            return .accentColor.opacity(0.55)
        }
        if isSearchMatch {
            return .accentColor.opacity(0.75)
        }
        if isHovering {
            return Color(nsColor: .secondaryLabelColor).opacity(0.45)
        }
        return Color(nsColor: .separatorColor).opacity(0.7)
    }

    private var borderWidth: CGFloat {
        if isSelected { return 2.0 }
        if isDirectUpstream || isDirectDownstream || isSearchMatch { return 1.4 }
        return 1.0
    }

    var body: some View {
        Button(action: onSelect) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(node.mastery.dotColor)
                        .frame(width: 7, height: 7)
                        .help("掌握度：\(node.mastery.displayTitle)")

                    Text(node.label)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)

                    Spacer(minLength: 4)

                    if isDirectUpstream {
                        relationBadge("上游")
                    } else if isDirectDownstream {
                        relationBadge("下游")
                    }
                }

                HStack(spacing: 4) {
                    Text("\(node.fileName):\(node.startLine)")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }

                Text(subtitleText)
                    .font(.system(size: 11))
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(width: layoutNode.frame.width, height: layoutNode.frame.height, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .fill(Color(nsColor: .controlBackgroundColor))
                    .overlay(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .fill(isSelected ? Color.accentColor.opacity(0.06) : Color.clear)
                    )
            )
            .overlay(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .strokeBorder(borderColor, lineWidth: borderWidth)
            )
            .shadow(
                color: isSelected
                    ? Color.accentColor.opacity(0.18)
                    : Color.black.opacity(isHovering ? 0.11 : 0.06),
                radius: isSelected ? 10 : (isHovering ? 7 : 4),
                x: 0,
                y: isSelected ? 3 : 2
            )
        }
        .buttonStyle(.plain)
        .opacity(isDimmed ? 0.34 : 1.0)
        .scaleEffect(isHovering && !isDimmed ? 1.015 : 1.0)
        .animation(.easeOut(duration: 0.16), value: isDimmed)
        .animation(.easeOut(duration: 0.12), value: isHovering)
        .animation(.easeOut(duration: 0.16), value: isSelected)
        .onHover { hovering in
            isHovering = hovering
        }
    }

    private func relationBadge(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 9.5, weight: .medium))
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal, 5)
            .padding(.vertical, 1.5)
            .background(
                Capsule(style: .continuous)
                    .fill(Color.accentColor.opacity(0.12))
            )
    }
}
