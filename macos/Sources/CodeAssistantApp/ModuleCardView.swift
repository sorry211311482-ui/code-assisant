import CodeAssistantCore
import SwiftUI

struct ModuleCardView: View {
    let layoutNode: ModuleLayoutNode
    let isSelected: Bool
    let isDirectUpstream: Bool
    let isDirectDownstream: Bool
    let relationWeight: Int?
    let isSearchMatch: Bool
    let isDimmed: Bool
    let onSelect: () -> Void
    let onDrillDown: () -> Void
    let onHoverChanged: (Bool) -> Void

    @State private var isHovering = false

    private var module: ModuleNode { layoutNode.module }

    private var borderColor: Color {
        if isSelected {
            return .accentColor
        }
        if isDirectUpstream || isDirectDownstream {
            return .accentColor.opacity(0.58)
        }
        if isSearchMatch {
            return .accentColor.opacity(0.75)
        }
        if isHovering {
            return Color(nsColor: .secondaryLabelColor).opacity(0.48)
        }
        return Color(nsColor: .separatorColor).opacity(0.72)
    }

    private var borderWidth: CGFloat {
        if isSelected { return 2.0 }
        if isDirectUpstream || isDirectDownstream || isSearchMatch { return 1.4 }
        return 1.0
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // Row 1: Mastery dot + module name + relation/drill-down indicator
            HStack(spacing: 6) {
                Circle()
                    .fill(module.mastery.dotColor)
                    .frame(width: 7, height: 7)
                    .help("掌握度：\(module.mastery.displayTitle)")

                titleText
                    .lineLimit(1)
                    .truncationMode(.middle)

                Spacer(minLength: 4)

                trailingIndicator
            }

            // Row 2: Lightweight language badge + group prefix + file count
            HStack(spacing: 5) {
                Text(module.shortLanguageBadge)
                    .font(.system(size: 9.5, weight: .semibold, design: .rounded))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1.5)
                    .background(
                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                            .fill(Color(nsColor: .separatorColor).opacity(0.24))
                    )

                if let prefix = module.groupPrefix {
                    Text(prefix)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.tertiary)
                    Text("·")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.quaternary)
                }

                Text("\(module.fileCount) 文件")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(.secondary)
                    .monospacedDigit()

                Spacer(minLength: 0)
            }

            // Row 3: Cached AI one-liner or clean summary hint (max 2 lines)
            Text(module.preferredCardSummary.isEmpty ? module.entryFile : module.preferredCardSummary)
                .font(.system(size: 11))
                .foregroundStyle(module.hasCachedExplanation ? .secondary : .tertiary)
                .lineSpacing(1.5)
                .lineLimit(2)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)

            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(width: layoutNode.frame.width, height: layoutNode.frame.height, alignment: .topLeading)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Color(nsColor: .controlBackgroundColor))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(isSelected ? Color.accentColor.opacity(0.06) : Color.clear)
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(borderColor, lineWidth: borderWidth)
        )
        .shadow(
            color: isSelected
                ? Color.accentColor.opacity(0.18)
                : Color.black.opacity(isHovering ? 0.11 : 0.055),
            radius: isSelected ? 10 : (isHovering ? 7 : 4),
            x: 0,
            y: isSelected ? 3 : 2
        )
        .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .onTapGesture(count: 1) {
            onSelect()
        }
        .simultaneousGesture(
            TapGesture(count: 2).onEnded {
                onDrillDown()
            }
        )
        .opacity(isDimmed ? 0.30 : 1.0)
        .scaleEffect(isHovering && !isDimmed ? 1.015 : 1.0)
        .animation(.easeOut(duration: 0.16), value: isDimmed)
        .animation(.easeOut(duration: 0.12), value: isHovering)
        .animation(.easeOut(duration: 0.16), value: isSelected)
        .onHover { hovering in
            isHovering = hovering
            onHoverChanged(hovering)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(module.label)，\(module.displayLanguage)，\(module.fileCount) 文件")
        .accessibilityHint("单击查看详情与依赖，双击进入模块内部调用链")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction {
            onSelect()
        }
        .help("单击查看详情与依赖，双击进入 \(module.label) 内部调用链")
    }

    @ViewBuilder
    private var titleText: some View {
        Text(module.shortName)
            .font(.system(size: 13.5, weight: .semibold))
            .foregroundStyle(.primary)
    }

    @ViewBuilder
    private var trailingIndicator: some View {
        if isDirectUpstream {
            relationBadge(prefix: "上游", weight: relationWeight)
        } else if isDirectDownstream {
            relationBadge(prefix: "下游", weight: relationWeight)
        } else if isHovering {
            Image(systemName: "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.tertiary)
        } else if module.hasCachedExplanation {
            Image(systemName: "sparkles")
                .font(.system(size: 9.5, weight: .medium))
                .foregroundStyle(Color.accentColor.opacity(0.75))
                .help("已有本地 AI 导读缓存")
        }
    }

    private func relationBadge(prefix: String, weight: Int?) -> some View {
        let label = weight.map { "\(prefix) · \($0)" } ?? prefix
        return Text(label)
            .font(.system(size: 9.5, weight: .medium))
            .monospacedDigit()
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal, 5.5)
            .padding(.vertical, 1.5)
            .background(
                Capsule(style: .continuous)
                    .fill(Color.accentColor.opacity(0.12))
            )
    }
}
