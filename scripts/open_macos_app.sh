#!/usr/bin/env bash
# Check/build and launch the native macOS CodeAssistant.app.
# Usage: bash scripts/open_macos_app.sh [--rebuild]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_BUNDLE="$ROOT_DIR/macos/build/CodeAssistant.app"
APP_BIN="$APP_BUNDLE/Contents/MacOS/CodeAssistant"

NEEDS_BUILD=0
if [[ "${1:-}" == "--rebuild" || ! -x "$APP_BIN" ]]; then
  NEEDS_BUILD=1
elif [[ -n "$(find "$ROOT_DIR/macos/Sources" "$ROOT_DIR/macos/Package.swift" -type f -newer "$APP_BIN" 2>/dev/null | head -n 1)" ]]; then
  NEEDS_BUILD=1
fi

if [[ "$NEEDS_BUILD" -eq 1 ]]; then
  bash "$ROOT_DIR/scripts/build_macos_app.sh"
fi

echo "[open_macos_app] Opening $APP_BUNDLE..."
open "$APP_BUNDLE"
