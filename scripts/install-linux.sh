#!/usr/bin/env sh
set -eu

REPO="oscar-tung/CliSessionManager"
BIN_DIR="${XDG_BIN_HOME:-$HOME/.local/bin}"
BIN_PATH="$BIN_DIR/cli-session-manager"
DESKTOP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
DESKTOP_PATH="$DESKTOP_DIR/cli-session-manager.desktop"

ACTION="install"
VERSION=""

while [ $# -gt 0 ]; do
  case "$1" in
    --uninstall|uninstall)
      ACTION="uninstall"
      ;;
    --version)
      shift
      VERSION="${1:-}"
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
  shift
done

if [ "$ACTION" = "uninstall" ]; then
  rm -f "$BIN_PATH" "$DESKTOP_PATH"
  echo "Removed $BIN_PATH and $DESKTOP_PATH."
  echo "User config (if any) remains in ${XDG_CONFIG_HOME:-$HOME/.config}/cli-session-manager"
  exit 0
fi

if [ -n "$VERSION" ]; then
  TAG="$VERSION"
  case "$TAG" in v*) ;; *) TAG="v$TAG" ;; esac
  API_URL="https://api.github.com/repos/$REPO/releases/tags/$TAG"
else
  API_URL="https://api.github.com/repos/$REPO/releases/latest"
fi

JSON=$(curl -fsSL "$API_URL")
APPIMAGE_URL=$(printf '%s\n' "$JSON" | grep -oE '"browser_download_url":[[:space:]]*"[^"]*linux[^"]*\.AppImage"' | head -n1 | sed -E 's/.*"([^"]+)"$/\1/')
SHA_URL=$(printf '%s\n' "$JSON" | grep -oE '"browser_download_url":[[:space:]]*"[^"]*SHA256SUMS\.txt"' | head -n1 | sed -E 's/.*"([^"]+)"$/\1/' || true)

if [ -z "$APPIMAGE_URL" ]; then
  echo "Could not find Linux AppImage in release ($API_URL)." >&2
  exit 1
fi

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT
FILENAME=$(basename "$APPIMAGE_URL")

echo "Downloading $FILENAME..."
curl -fL "$APPIMAGE_URL" -o "$TMP_DIR/$FILENAME"

if [ -n "$SHA_URL" ] && command -v sha256sum >/dev/null 2>&1; then
  echo "Verifying SHA-256..."
  curl -fsSL "$SHA_URL" -o "$TMP_DIR/SHA256SUMS.txt"
  (cd "$TMP_DIR" && grep "  $FILENAME\$" SHA256SUMS.txt | sha256sum -c -)
fi

mkdir -p "$BIN_DIR" "$DESKTOP_DIR"
install -m 755 "$TMP_DIR/$FILENAME" "$BIN_PATH"

cat > "$DESKTOP_PATH" <<EOF
[Desktop Entry]
Type=Application
Name=CLI Session Manager
Comment=Manage Claude Code, Antigravity, and Codex CLI sessions
Exec=$BIN_PATH %U
Terminal=false
Categories=Development;Utility;
EOF

echo "Installed CLI Session Manager to $BIN_PATH"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Note: Add $BIN_DIR to your PATH to run 'cli-session-manager' directly." ;;
esac
