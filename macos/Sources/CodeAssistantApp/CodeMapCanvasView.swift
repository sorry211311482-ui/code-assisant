import CodeAssistantCore
import SwiftUI

struct CodeMapCanvasView: View {
    @Bindable var viewModel: AppViewModel
    let repo: RepoInfo

    @State private var activeDragTranslation: CGSize = .zero
    @State private var baseZoomBeforePinch: CGFloat?
    @State private var viewportSize: CGSize = .zero
    @State private var lastFittedViewportSize: CGSize = .zero

    private var isOverview: Bool { viewModel.mapLevel.isOverview }
    private var moduleLayout: ModuleGraphLayout? { viewModel.moduleGraphLayout }
    private var detailLayout: GraphLayout? { viewModel.graphLayout }

    private var activeCanvasSize: CGSize {
        if isOverview {
            return moduleLayout?.canvasSize ?? CGSize(width: 800, height: 520)
        } else {
            return detailLayout?.canvasSize ?? CGSize(width: 800, height: 520)
        }
    }

    private var activeContentBounds: CGRect {
        if isOverview {
            return moduleLayout?.contentBounds ?? .zero
        } else {
            return detailLayout?.contentBounds ?? .zero
        }
    }

    private var hasActiveNodes: Bool {
        if isOverview {
            return !(moduleLayout?.nodes.isEmpty ?? true)
        } else {
            return !(detailLayout?.nodes.isEmpty ?? true)
        }
    }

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

            ZStack(alignment: .topLeading) {
                // Subtle native dot-matrix canvas background
                dotGridBackground(offset: currentOffset, scale: viewModel.zoomScale)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        if viewModel.hasActiveSelection {
                            withAnimation(.easeOut(duration: 0.18)) {
                                viewModel.clearSelection()
                            }
                        }
                    }

                // Graph world container (L1 modules or L2 symbols)
                ZStack(alignment: .topLeading) {
                    if isOverview, let moduleLayout {
                        moduleEdgesLayer(moduleLayout)
                            .allowsHitTesting(false)
                        moduleNodesLayer(moduleLayout)
                    } else if let detailLayout {
                        symbolEdgesLayer(detailLayout)
                            .allowsHitTesting(false)
                        symbolNodesLayer(detailLayout)
                    }
                }
                .frame(width: activeCanvasSize.width, height: activeCanvasSize.height, alignment: .topLeading)
                .scaleEffect(viewModel.zoomScale, anchor: .topLeading)
                .offset(x: currentOffset.width, y: currentOffset.height)
                .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)

                // Top-left floating breadcrumb capsule (shown in L2 module detail)
                if case .moduleDetail(let scopePath, let moduleLabel) = viewModel.mapLevel {
                    breadcrumbCapsule(
                        repoName: repo.name,
                        moduleLabel: moduleLabel.isEmpty ? scopePath : moduleLabel
                    )
                    .padding(.leading, 16)
                    .padding(.top, 14)
                    .transition(.opacity.combined(with: .move(edge: .top)))
                }

                // Bottom-left dynamic metadata capsule
                VStack {
                    Spacer()
                    HStack {
                        metadataCapsule
                        Spacer()
                    }
                    .padding(.leading, 16)
                    .padding(.bottom, 14)
                }
                .frame(width: geo.size.width, height: geo.size.height, alignment: .bottomLeading)
            }
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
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
                } else if abs(newSize.width - lastFittedViewportSize.width) > 80
                    || abs(newSize.height - lastFittedViewportSize.height) > 80 {
                    if let targetPoint = selectedTargetCenter() {
                        let projectedX = targetPoint.x * viewModel.zoomScale + viewModel.panOffset.width
                        if projectedX > newSize.width - 130 || projectedX < 130 {
                            centerOn(point: targetPoint, viewport: newSize)
                        }
                        lastFittedViewportSize = newSize
                    } else {
                        fitToViewport(size: newSize, animated: true)
                    }
                }
            }
            .onChange(of: viewModel.fitTrigger) { _, _ in
                fitToViewport(size: viewportSize, animated: true)
            }
            .onChange(of: viewModel.focusRequest) { _, request in
                guard let request else { return }
                if isOverview, let target = moduleLayout?.nodesByID[request.nodeID] {
                    centerOn(point: target.center, viewport: viewportSize)
                } else if !isOverview, let target = detailLayout?.nodesByID[request.nodeID] {
                    centerOn(point: target.center, viewport: viewportSize)
                }
            }
        }
        .background(Color(nsColor: .windowBackgroundColor))
    }

    private func selectedTargetCenter() -> CGPoint? {
        if isOverview, let id = viewModel.selectedModuleID {
            return moduleLayout?.nodesByID[id]?.center
        }
        if !isOverview, let id = viewModel.selectedNodeID {
            return detailLayout?.nodesByID[id]?.center
        }
        return nil
    }

    // MARK: - L1 Module Nodes & Weighted Bezier Edges

    @ViewBuilder
    private func moduleNodesLayer(_ layout: ModuleGraphLayout) -> some View {
        let highlight = viewModel.activeModuleHighlight
        let hasSelection = viewModel.selectedModuleID != nil

        ForEach(layout.nodes) { layoutNode in
            let id = layoutNode.module.id
            let isSelected = viewModel.selectedModuleID == id
            let isUpstream = highlight?.upstreamModuleIDs.contains(id) ?? false
            let isDownstream = highlight?.downstreamModuleIDs.contains(id) ?? false
            let relationWeight = highlight?.weightByNeighborID[id]
            let isMatch = searchMatches.contains(id)

            let isDimmed: Bool = {
                if let highlight {
                    if !highlight.highlightedModuleIDs.contains(id) {
                        return true
                    }
                    return false
                }
                if isSearchActive {
                    return !isMatch
                }
                return false
            }()

            // When only hovering (no selection), dim non-neighbors slightly softer than full selection
            ModuleCardView(
                layoutNode: layoutNode,
                isSelected: isSelected,
                isDirectUpstream: isUpstream,
                isDirectDownstream: isDownstream,
                relationWeight: relationWeight,
                isSearchMatch: isSearchActive && isMatch,
                isDimmed: hasSelection ? isDimmed : (isDimmed && isSearchActive),
                onSelect: {
                    withAnimation(.easeOut(duration: 0.18)) {
                        viewModel.selectModule(id)
                    }
                },
                onDrillDown: {
                    withAnimation(.easeOut(duration: 0.2)) {
                        viewModel.drillIntoModule(layoutNode.module)
                    }
                },
                onHoverChanged: { hovering in
                    if hovering {
                        viewModel.hoveredModuleID = id
                    } else if viewModel.hoveredModuleID == id {
                        viewModel.hoveredModuleID = nil
                    }
                }
            )
            .position(layoutNode.center)
        }
    }

    private func moduleEdgesLayer(_ layout: ModuleGraphLayout) -> some View {
        let highlight = viewModel.activeModuleHighlight
        let hasFocus = highlight != nil

        return Canvas { context, _ in
            let sortedEdges = layout.edges.sorted { lhs, rhs in
                let lHi = highlight?.highlightedEdgeIDs.contains(lhs.id) ?? false
                let rHi = highlight?.highlightedEdgeIDs.contains(rhs.id) ?? false
                if lHi != rHi { return !lHi && rHi }
                if lhs.edge.weight != rhs.edge.weight {
                    return lhs.edge.weight < rhs.edge.weight
                }
                return lhs.id < rhs.id
            }

            for layoutEdge in sortedEdges {
                let isHighlighted = highlight?.highlightedEdgeIDs.contains(layoutEdge.id) ?? false
                let w = layoutEdge.normalizedWeight

                var path = Path()
                path.move(to: layoutEdge.fromPoint)
                path.addCurve(
                    to: layoutEdge.toPoint,
                    control1: layoutEdge.controlPoint1,
                    control2: layoutEdge.controlPoint2
                )

                let strokeColor: Color
                let lineWidth: CGFloat
                let arrowSize: CGFloat

                if isHighlighted {
                    strokeColor = Color.accentColor.opacity(Double(0.58 + w * 0.36))
                    lineWidth = 1.45 + w * 1.75
                    arrowSize = 6.5 + w * 2.0
                } else if hasFocus {
                    strokeColor = Color(nsColor: .separatorColor).opacity(0.11)
                    lineWidth = 0.9
                    arrowSize = 4.6
                } else if isSearchActive {
                    strokeColor = Color(nsColor: .separatorColor).opacity(0.16)
                    lineWidth = 0.95
                    arrowSize = 4.8
                } else {
                    let spanFactor: Double = layoutEdge.spansMultipleColumns ? 0.76 : 1.0
                    let opacity = (0.14 + Double(w) * 0.25) * spanFactor
                    strokeColor = Color(nsColor: .secondaryLabelColor).opacity(opacity)
                    lineWidth = 0.95 + w * 1.4
                    arrowSize = 5.0 + w * 1.5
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
                    size: arrowSize
                )
            }
        }
        .frame(width: layout.canvasSize.width, height: layout.canvasSize.height)
    }

    // MARK: - L2 Symbol Nodes & Directed Bezier Edges

    @ViewBuilder
    private func symbolNodesLayer(_ layout: GraphLayout) -> some View {
        let highlight = viewModel.chainHighlight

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
                oneLiner: viewModel.memoryByNodeID[id]?.oneLiner
                    ?? viewModel.cachedExplanationsByTargetID[id]?.oneLiner,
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

    private func symbolEdgesLayer(_ layout: GraphLayout) -> some View {
        let highlight = viewModel.chainHighlight

        return Canvas { context, _ in
            let hasSelection = highlight != nil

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

    // MARK: - Dot Grid & Arrowhead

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

    // MARK: - Breadcrumb & Metadata Capsules

    private func breadcrumbCapsule(repoName: String, moduleLabel: String) -> some View {
        HStack(spacing: 6) {
            Button {
                withAnimation(.easeOut(duration: 0.2)) {
                    viewModel.returnToOverview()
                }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Color.accentColor)
                    Text(repoName)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.primary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("返回 \(repoName) 模块总览 (⌘[)")

            Image(systemName: "chevron.right")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(.tertiary)

            Text(moduleLabel)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6.5)
        .background(.ultraThinMaterial, in: Capsule(style: .continuous))
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(Color(nsColor: .separatorColor).opacity(0.6), lineWidth: 0.6)
        )
        .shadow(color: .black.opacity(0.07), radius: 7, x: 0, y: 2)
    }

    private var metadataCapsule: some View {
        HStack(spacing: 8) {
            Image(systemName: isOverview ? "square.grid.2x2" : "point.3.connected.trianglepath.dotted")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.secondary)

            Text(viewModel.metadataSummaryText)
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
        guard size.width > 40, size.height > 40, hasActiveNodes else { return }
        let content = activeContentBounds
        guard !content.isNull, content.width > 0, content.height > 0 else { return }
        lastFittedViewportSize = size

        let horizontalMargin: CGFloat = 52
        let topMargin: CGFloat = isOverview ? 52 : 64
        let bottomMargin: CGFloat = 60
        let availableW = max(200, size.width - horizontalMargin * 2)
        let availableH = max(160, size.height - topMargin - bottomMargin)

        let scaleX = availableW / max(content.width, 1)
        let scaleY = availableH / max(content.height, 1)
        let targetScale = min(1.02, max(0.45, min(scaleX, scaleY)))

        let scaledCenterX = content.midX * targetScale
        let scaledCenterY = content.midY * targetScale
        let targetCenterY = topMargin + availableH / 2
        let targetOffset = CGSize(
            width: size.width / 2 - scaledCenterX,
            height: targetCenterY - scaledCenterY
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
        let scale = max(viewModel.zoomScale, 0.82)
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
