#!/usr/bin/env bash
#
# Bundle a portable VS Code (macOS ARM64) with Canvas pre-installed and Copilot disabled.
#
# Usage:
#   ./scripts/bundle-vscode.sh                     # auto-finds or builds canvas-*.vsix
#   ./scripts/bundle-vscode.sh --vsix path/to.vsix # explicit vsix path
#
# Output:
#   dist/canvas-ide-darwin-arm64.zip

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
STAGING="$(mktemp -d)"
BUNDLE="$STAGING/bundle"
VSCODE_URL="https://update.code.visualstudio.com/latest/darwin-arm64/stable"
OUTPUT_DIR="$PROJECT_ROOT/dist"
OUTPUT_FILE="$OUTPUT_DIR/canvas-ide-darwin-arm64.zip"

cleanup() {
  if [[ -d "$STAGING" ]]; then
    rm -rf "$STAGING"
  fi
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# 1. Resolve the Canvas .vsix
# ---------------------------------------------------------------------------

VSIX_PATH=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --vsix)
      VSIX_PATH="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$VSIX_PATH" ]]; then
  VSIX_PATH="$(ls "$PROJECT_ROOT"/canvas-*.vsix 2>/dev/null | head -n1 || true)"
fi

if [[ -z "$VSIX_PATH" || ! -f "$VSIX_PATH" ]]; then
  echo "==> No .vsix found, building one…"
  (cd "$PROJECT_ROOT" && pnpm run package:vsix)
  VSIX_PATH="$(ls "$PROJECT_ROOT"/canvas-*.vsix 2>/dev/null | head -n1)"
fi

if [[ ! -f "$VSIX_PATH" ]]; then
  echo "Error: Could not find or build a .vsix file." >&2
  exit 1
fi

VSIX_PATH="$(cd "$(dirname "$VSIX_PATH")" && pwd)/$(basename "$VSIX_PATH")"
echo "==> Using VSIX: $VSIX_PATH"

# ---------------------------------------------------------------------------
# 2. Download VS Code for macOS ARM64
# ---------------------------------------------------------------------------

echo "==> Downloading VS Code (macOS ARM64)…"
curl -L --progress-bar -o "$STAGING/vscode.zip" "$VSCODE_URL"

# ---------------------------------------------------------------------------
# 3. Extract .app from zip
# ---------------------------------------------------------------------------

echo "==> Extracting Visual Studio Code.app…"
mkdir -p "$BUNDLE"
unzip -q "$STAGING/vscode.zip" -d "$BUNDLE"

# ---------------------------------------------------------------------------
# 4. Set up portable mode (code-portable-data)
# ---------------------------------------------------------------------------

echo "==> Setting up portable mode…"
PORTABLE="$BUNDLE/code-portable-data"
mkdir -p "$PORTABLE/user-data/User"
mkdir -p "$PORTABLE/tmp"

cat > "$PORTABLE/user-data/User/settings.json" <<'SETTINGS'
{
  "chat.disableAIFeatures": true,
  "github.copilot.enable": {
    "*": false
  },
  "github.copilot.editor.enableAutoCompletions": false,
  "chat.commandCenter.enabled": false,
  "chat.agent.enabled": false,
  "extensions.autoCheckUpdates": false,
  "extensions.autoUpdate": false,
  "update.mode": "none"
}
SETTINGS

# ---------------------------------------------------------------------------
# 5. Remove quarantine (required before CLI can run)
# ---------------------------------------------------------------------------

echo "==> Removing quarantine attribute…"
xattr -dr com.apple.quarantine "$BUNDLE/Visual Studio Code.app"

# ---------------------------------------------------------------------------
# 6. Install Canvas extension via VS Code CLI
# ---------------------------------------------------------------------------

VSCODE_CLI="$BUNDLE/Visual Studio Code.app/Contents/Resources/app/bin/code"

echo "==> Installing Canvas extension…"
"$VSCODE_CLI" --install-extension "$VSIX_PATH" --force 2>&1 | tail -1

# ---------------------------------------------------------------------------
# 7. Disable Copilot extensions via VS Code CLI
# ---------------------------------------------------------------------------

echo "==> Disabling Copilot extensions…"
"$VSCODE_CLI" --disable-extension GitHub.copilot 2>/dev/null || true
"$VSCODE_CLI" --disable-extension GitHub.copilot-chat 2>/dev/null || true

# ---------------------------------------------------------------------------
# 8. Package into zip
# ---------------------------------------------------------------------------

echo "==> Packaging into zip…"
mkdir -p "$OUTPUT_DIR"
rm -f "$OUTPUT_FILE"
# Exclude socket files left behind by Electron/VS Code CLI processes
(cd "$BUNDLE" && find . -type s -delete 2>/dev/null || true)
(cd "$BUNDLE" && zip -r -y -q "$OUTPUT_FILE" .)

SIZE=$(du -h "$OUTPUT_FILE" | cut -f1)
echo ""
echo "Done! Created $OUTPUT_FILE ($SIZE)"
echo ""
echo "To use:"
echo "  1. Unzip canvas-ide-darwin-arm64.zip"
echo '  2. Run: xattr -dr com.apple.quarantine "Visual Studio Code.app"'
echo '  3. Open Visual Studio Code.app'
