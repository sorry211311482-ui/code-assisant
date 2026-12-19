import CodeAssistantCore
import SwiftUI

struct CodeMapCanvasView: View {
    @Bindable var viewModel: AppViewModel
    let layout: GraphLayout
    let repo: RepoInfo
    let map: ArchitectureMapResponse

    @State private var activeDragTranslation: CGSize = .zero
    @State private var baseZoomBeforePinch: CGFloat?
    @State private var viewportSize: CGSize = .zero

    private var highlight: ChainHighlight? { viewModel.chainHighlight }
    private var searchMatches: Set<String> { viewModel.searchMatchingIDs }
    private var isSearchActive: Bool {
        !viewModel.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        GeometryReader { geo in
            let currentOffset = CGSize(
                width: viewModel.panOffset.width + activeDragTranslation.width,
                height: viewModel.panOffset.height + activeDragTranslation.height
            )

            ZStack(alignment: .bottomLeading) {
                // Subtle native dot-matrix canvas background
                dotGridBackground(offset: currentOffset, scale: viewModel.zoomScale)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        if viewModel.selectedNodeID != nil {
                            withAnimation(.easeOut(duration: 0.18)) {
                                viewModel.clearSelection()
                            }
                        }
                    }

                // Graph world container (edges + interactive cards)
                ZStack(alignment: .topLeading) {
                    edgesLayer
                        .allowsHitTesting(false)

                    ForEach(layout.nodes) { layoutNode in
                        let id = layoutNode.node.id
                        let isSelected = viewModel.selectedNodeID == id
                        let isUpstream = highlight?.upstreamNodeIDs.contains(id) ?? false
                        let isDownstream = highlight?.downstreamNodeIDs.contains(id) ?? false
                        let isMatch = searchMatches.contains(id)

                        let isDimmed: Bool = {
                            if let highlight {
                                return !highlight.highlightedNodeIDs.contains(id)
                            }
                            if isSearchActive {
                                return !isMatch
                            }
                            return false
                        }()

                        NodeCardView(
                            layoutNode: layoutNode,
                            oneLiner: viewModel.memoryByNodeID[id]?.oneLiner,
                            isSelected: isSelected,
                            isDirectUpstream: isUpstream,
                            isDirectDownstream: isDownstream,
                            isSearchMatch: isSearchActive && isMatch,
                            isDimmed: isDimmed,
                            onSelect: {
                                withAnimation(.easeOut(duration: 0.18)) {
                                    viewModel.selectNode(id)
                                }
                            }
                        )
                        .position(layoutNode.center)
                    }
                }
                .frame(width: layout.canvasSize.width, height: layout.canvasSize.height)
                .scaleEffect(viewModel.zoomScale, anchor: .topLeading)
                .offset(x: currentOffset.width, y: currentOffset.height)

                // Minimal translucent metadata capsule (bottom-left)
                metadataCapsule
                    .padding(.leading, 16)
                    .padding(.bottom, 14)
            }
            .clipped()
            .gesture(panGesture)
            .gesture(pinchGesture)
            .onAppear {
                viewportSize = geo.size
                fitToViewport(size: geo.size, animated: false)
            }
            .onChange(of: geo.size) { oldSize, newSize in
                viewportSize = newSize
                if oldSize == .zero && newSize != .zero {
                    fitToViewport(size: newSize, animated: false)
                } else if abs(oldSize.width - newSize.width) > 120 {
                    if let selectedID = viewModel.selectedNodeID,
                       let target = layout.nodesByID[selectedID] {
                        // Keep the selected node comfortably visible when the inspector opens/closes.
                        let projectedX = target.center.x * viewModel.zoomScale + viewModel.panOffset.width
                        if projectedX > newSize.width - 120 || projectedX < 120 {
                            centerOn(point: target.center, viewport: newSize)
                        }
                    } else {
                        fitToViewport(size: newSize, animated: true)
                    }
                }
            }
            .onChange(of: viewModel.fitTrigger) { _, _ in
                fitToViewport(size: viewportSize, animated: true)
            }
            .onChange(of: viewModel.focusRequest) { _, request in
                guard let request, let target = layout.nodesByID[request.nodeID] else { return }
                centerOn(point: target.center, viewport: viewportSize)
            }
        }
        .background(Color(nsColor: .windowBackgroundColor))
    }

    // MARK: - Dot Grid

    private func dotGridBackground(offset: CGSize, scale: CGFloat) -> some View {
        Canvas { context, size in
            let spacing = max(16, 26 * scale)
            let startX = offset.width.truncatingRemainder(dividingBy: spacing)
            let startY = offset.height.truncatingRemainder(dividingBy: spacing)
            let dotRadius: CGFloat = 1.0
            let dotColor = Color(nsColor: .separatorColor).opacity(0.45)

            var y = startY < 0 ? startY + spacing : startY
            while y < size.height {
                var x = startX < 0 ? startX + spacing : startX
                while x < size.width {
                    let rect = CGRect(
                        x: x - dotRadius,
                        y: y - dotRadius,
                        width: dotRadius * 2,
                        height: dotRadius * 2
                    )
                    context.fill(Path(ellipseIn: rect), with: .color(dotColor))
                    x += spacing
                }
                y += spacing
            }
        }
    }

    // MARK: - Directed Bezier Edges

    private var edgesLayer: some View {
        Canvas { context, _ in
            let hasSelection = highlight != nil

            // Draw dimmed / background edges first, highlighted edges on top.
            let sortedEdges = layout.edges.sorted { lhs, rhs in
                let lHi = highlight?.highlightedEdgeIDs.contains(lhs.id) ?? false
                let rHi = highlight?.highlightedEdgeIDs.contains(rhs.id) ?? false
                if lHi != rHi { return !lHi && rHi }
                return lhs.id < rhs.id
            }

            for layoutEdge in sortedEdges {
                let isHighlighted = highlight?.highlightedEdgeIDs.contains(layoutEdge.id) ?? false
                let isCalls = layoutEdge.edge.relation == "calls"

                var path = Path()
                path.move(to: layoutEdge.fromPoint)
                path.addCurve(
                    to: layoutEdge.toPoint,
                    control1: layoutEdge.controlPoint1,
                    control2: layoutEdge.controlPoint2
                )

                let strokeColor: Color
                let lineWidth: CGFloat
                if isHighlighted {
                    strokeColor = Color.accentColor.opacity(0.92)
                    lineWidth = isCalls ? 2.2 : 1.85
                } else if hasSelection {
                    strokeColor = Color(nsColor: .separatorColor).opacity(0.18)
                    lineWidth = 1.0
                } else if isSearchActive {
                    strokeColor = Color(nsColor: .separatorColor).opacity(0.22)
                    lineWidth = 1.0
                } else {
                    strokeColor = isCalls
                        ? Color(nsColor: .secondaryLabelColor).opacity(0.50)
                        : Color(nsColor: .tertiaryLabelColor).opacity(0.48)
                    lineWidth = isCalls ? 1.55 : 1.15
                }

                context.stroke(
                    path,
                    with: .color(strokeColor),
                    style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round)
                )

                drawArrowHead(
                    in: &context,
                    tip: layoutEdge.toPoint,
                    fromControl: layoutEdge.controlPoint2,
                    color: strokeColor,
                    size: isHighlighted ? 7.5 : 6.0
                )
            }
        }
        .frame(width: layout.canvasSize.width, height: layout.canvasSize.height)
    }

    private func drawArrowHead(
        in context: inout GraphicsContext,
        tip: CGPoint,
        fromControl: CGPoint,
        color: Color,
        size: CGFloat
    ) {
        let dx = tip.x - fromControl.x
        let dy = tip.y - fromControl.y
        let length = hypot(dx, dy)
        guard length > 0.001 else { return }

        let ux = dx / length
        let uy = dy / length
        let px = -uy
        let py = ux

        let base = CGPoint(x: tip.x - ux * size * 1.25, y: tip.y - uy * size * 1.25)
        let left = CGPoint(x: base.x + px * size * 0.52, y: base.y + py * size * 0.52)
        let right = CGPoint(x: base.x - px * size * 0.52, y: base.y - py * size * 0.52)

        var arrow = Path()
        arrow.move(to: tip)
        arrow.addLine(to: left)
        arrow.addLine(to: right)
        arrow.closeSubpath()
        context.fill(arrow, with: .color(color))
    }

    // MARK: - Metadata Capsule

    private var metadataCapsule: some View {
        HStack(spacing: 8) {
            Image(systemName: "point.3.connected.trianglepath.dotted")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.secondary)

            Text(metadataSummaryText)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(.secondary)
                .monospacedDigit()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(.ultraThinMaterial, in: Capsule(style: .continuous))
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(Color(nsColor: .separatorColor).opacity(0.55), lineWidth: 0.5)
        )
        .shadow(color: .black.opacity(0.06), radius: 6, x: 0, y: 2)
    }

    private var metadataSummaryText: String {
        let glueFormatted = Self.decimalFormatter.string(from: NSNumber(value: map.hiddenGlueCount))
            ?? String(map.hiddenGlueCount)
        return "\(repo.name) · \(map.nodes.count) 个核心模块 · 已过滤 \(glueFormatted) 个辅助文件"
    }

    private static let decimalFormatter: NumberFormatter = {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        return f
    }()

    // MARK: - Gestures & Camera Fitting

    private var panGesture: some Gesture {
        DragGesture(minimumDistance: 4)
            .onChanged { value in
                activeDragTranslation = value.translation
            }
            .onEnded { value in
                viewModel.panOffset = CGSize(
                    width: viewModel.panOffset.width + value.translation.width,
                    height: viewModel.panOffset.height + value.translation.height
                )
                activeDragTranslation = .zero
            }
    }

    private var pinchGesture: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                if baseZoomBeforePinch == nil {
                    baseZoomBeforePinch = viewModel.zoomScale
                }
                let startZoom = baseZoomBeforePinch ?? 1.0
                viewModel.zoomScale = min(2.2, max(0.45, startZoom * value.magnification))
            }
            .onEnded { _ in
                baseZoomBeforePinch = nil
            }
    }

    private func fitToViewport(size: CGSize, animated: Bool) {
        guard size.width > 40, size.height > 40, !layout.nodes.isEmpty else { return }
        let content = layout.contentBounds
        let margin: CGFloat = 56
        let availableW = max(200, size.width - margin * 2)
        let availableH = max(160, size.height - margin * 2 - 28)

        let scaleX = availableW / max(content.width, 1)
        let scaleY = availableH / max(content.height, 1)
        let targetScale = min(1.04, max(0.48, min(scaleX, scaleY)))

        let scaledCenterX = content.midX * targetScale
        let scaledCenterY = content.midY * targetScale
        let targetOffset = CGSize(
            width: size.width / 2 - scaledCenterX,
            height: (size.height - 18) / 2 - scaledCenterY
        )

        if animated {
            withAnimation(.spring(response: 0.34, dampingFraction: 0.86)) {
                viewModel.zoomScale = targetScale
                viewModel.panOffset = targetOffset
            }
        } else {
            viewModel.zoomScale = targetScale
            viewModel.panOffset = targetOffset
        }
    }

    private func centerOn(point: CGPoint, viewport: CGSize) {
        guard viewport.width > 40, viewport.height > 40 else { return }
        let scale = max(viewModel.zoomScale, 0.85)
        let targetOffset = CGSize(
            width: viewport.width / 2 - point.x * scale,
            height: viewport.height / 2 - point.y * scale
        )
        withAnimation(.spring(response: 0.32, dampingFraction: 0.88)) {
            viewModel.zoomScale = scale
            viewModel.panOffset = targetOffset
        }
    }
}
