#!/usr/bin/env bash
# Build native macOS CodeAssistant.app bundle from macos/ Swift Package.
# Usage: bash scripts/build_macos_app.sh [release|debug]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MACOS_DIR="$ROOT_DIR/macos"
BUILD_CONFIG="${1:-${BUILD_CONFIG:-release}}"

if [[ "$BUILD_CONFIG" != "release" && "$BUILD_CONFIG" != "debug" ]]; then
  echo "Usage: bash scripts/build_macos_app.sh [release|debug]" >&2
  exit 2
fi

APP_NAME="CodeAssistant"
BUNDLE_ID="com.codeassisant.macos"
APP_VERSION="0.1.0"
APP_BUNDLE="$MACOS_DIR/build/${APP_NAME}.app"
CONTENTS_DIR="$APP_BUNDLE/Contents"
MACOS_BIN_DIR="$CONTENTS_DIR/MacOS"
RESOURCES_DIR="$CONTENTS_DIR/Resources"

echo "[build_macos_app] Building SwiftPM executable ($BUILD_CONFIG)..."
(cd "$MACOS_DIR" && swift build -c "$BUILD_CONFIG" --product CodeAssistantApp)

BIN_DIR="$(cd "$MACOS_DIR" && swift build -c "$BUILD_CONFIG" --show-bin-path)"
EXECUTABLE="$BIN_DIR/CodeAssistantApp"
if [[ ! -x "$EXECUTABLE" ]]; then
  echo "[build_macos_app] Built executable not found at $EXECUTABLE" >&2
  exit 1
fi

echo "[build_macos_app] Assembling $APP_BUNDLE..."
rm -rf "$APP_BUNDLE"
mkdir -p "$MACOS_BIN_DIR" "$RESOURCES_DIR"
cp "$EXECUTABLE" "$MACOS_BIN_DIR/$APP_NAME"
chmod +x "$MACOS_BIN_DIR/$APP_NAME"

# Generate native macOS AppIcon.icns using Swift CoreGraphics + iconutil
ICON_TMP="$(mktemp -d)"
trap 'rm -rf "$ICON_TMP"' EXIT
ICONSET_DIR="$ICON_TMP/AppIcon.iconset"
mkdir -p "$ICONSET_DIR"

swift - "$ICONSET_DIR" <<'SWIFT'
import AppKit
import CoreGraphics
import Foundation

let outputDir = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let sizes: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]

func renderIcon(pixelSize: Int) -> Data? {
    let s = CGFloat(pixelSize)
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: pixelSize,
        pixelsHigh: pixelSize,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else { return nil }

    NSGraphicsContext.saveGraphicsState()
    guard let ctx = NSGraphicsContext(bitmapImageRep: rep) else { return nil }
    NSGraphicsContext.current = ctx
    let cg = ctx.cgContext

    // Subtle macOS squircle inset
    let inset = s * 0.08
    let rect = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let cornerRadius = rect.width * 0.225
    let squircle = CGPath(roundedRect: rect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

    // Refined deep slate gradient background
    cg.saveGState()
    cg.addPath(squircle)
    cg.clip()
    let colors = [
        NSColor(calibratedRed: 0.14, green: 0.17, blue: 0.23, alpha: 1.0).cgColor,
        NSColor(calibratedRed: 0.09, green: 0.11, blue: 0.15, alpha: 1.0).cgColor,
    ] as CFArray
    if let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0.0, 1.0]) {
        cg.drawLinearGradient(
            gradient,
            start: CGPoint(x: rect.midX, y: rect.maxY),
            end: CGPoint(x: rect.midX, y: rect.minY),
            options: []
        )
    }
    cg.restoreGState()

    // Crisp hairline border
    cg.addPath(squircle)
    cg.setStrokeColor(NSColor(calibratedWhite: 1.0, alpha: 0.16).cgColor)
    cg.setLineWidth(max(1.0, s * 0.012))
    cg.strokePath()

    // Connected architecture nodes motif (3 nodes + smooth curves)
    let leftNode = CGPoint(x: s * 0.30, y: s * 0.50)
    let topRight = CGPoint(x: s * 0.68, y: s * 0.67)
    let bottomRight = CGPoint(x: s * 0.68, y: s * 0.33)

    let edgeColor = NSColor(calibratedRed: 0.36, green: 0.67, blue: 1.0, alpha: 0.92).cgColor
    cg.setStrokeColor(edgeColor)
    cg.setLineWidth(max(1.2, s * 0.042))
    cg.setLineCap(.round)

    for target in [topRight, bottomRight] {
        cg.beginPath()
        cg.move(to: leftNode)
        cg.addCurve(
            to: target,
            control1: CGPoint(x: s * 0.49, y: leftNode.y),
            control2: CGPoint(x: s * 0.50, y: target.y)
        )
        cg.strokePath()
    }

    let nodeSpecs: [(CGPoint, CGFloat, NSColor)] = [
        (leftNode, s * 0.105, NSColor(calibratedRed: 0.32, green: 0.64, blue: 1.0, alpha: 1.0)),
        (topRight, s * 0.088, NSColor(calibratedRed: 0.95, green: 0.97, blue: 1.0, alpha: 1.0)),
        (bottomRight, s * 0.088, NSColor(calibratedRed: 0.32, green: 0.84, blue: 0.56, alpha: 1.0)),
    ]
    for (pt, radius, color) in nodeSpecs {
        let dotRect = CGRect(x: pt.x - radius, y: pt.y - radius, width: radius * 2, height: radius * 2)
        cg.setFillColor(color.cgColor)
        cg.fillEllipse(in: dotRect)
        cg.setStrokeColor(NSColor(calibratedWhite: 1.0, alpha: 0.28).cgColor)
        cg.setLineWidth(max(0.8, s * 0.012))
        cg.strokeEllipse(in: dotRect)
    }

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])
}

for (filename, px) in sizes {
    if let data = renderIcon(pixelSize: px) {
        try data.write(to: outputDir.appendingPathComponent(filename))
    }
}
SWIFT

iconutil -c icns "$ICONSET_DIR" -o "$RESOURCES_DIR/AppIcon.icns"

cat > "$CONTENTS_DIR/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>zh_CN</string>
    <key>CFBundleDisplayName</key>
    <string>CodeAssistant</string>
    <key>CFBundleExecutable</key>
    <string>${APP_NAME}</string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>CFBundleIdentifier</key>
    <string>${BUNDLE_ID}</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>${APP_NAME}</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>${APP_VERSION}</string>
    <key>CFBundleVersion</key>
    <string>1</string>
    <key>LSMinimumSystemVersion</key>
    <string>14.0</string>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>NSSupportsAutomaticGraphicsSwitching</key>
    <true/>
    <key>CodeAssistantRepoRoot</key>
    <string>${ROOT_DIR}</string>
</dict>
</plist>
PLIST

if command -v codesign >/dev/null 2>&1; then
  codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true
fi

echo "[build_macos_app] Built $APP_BUNDLE"
