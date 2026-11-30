#!/bin/sh
# Installs the kex command on macOS (Apple silicon) and Linux (x64). No Node.js needed (Git is).
#
#   curl -fsSL https://raw.githubusercontent.com/ram-ft/kex/main/install.sh | sh
#
# Downloads kex from the latest GitHub release, checks its SHA-256 against the release's
# SHA256SUMS.txt and installs it to ~/.local/bin (override with KEX_INSTALL_DIR).
set -eu

REPO="ram-ft/kex"
BASE="https://github.com/$REPO/releases/latest/download"

os=$(uname -s)
arch=$(uname -m)
case "$os-$arch" in
  Linux-x86_64 | Linux-amd64) asset="kex-linux-x64" ;;
  Darwin-arm64) asset="kex-macos-arm64" ;;
  *)
    echo "There is no ready-made kex for $os $arch yet."
    echo "With Node.js 18 or newer, install it with:  npm install -g kex-git-cli"
    exit 1
    ;;
esac

dir="${KEX_INSTALL_DIR:-$HOME/.local/bin}"
mkdir -p "$dir"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

echo "Downloading kex..."
curl -fsSL "$BASE/$asset" -o "$tmp"
expected=$(curl -fsSL "$BASE/SHA256SUMS.txt" | awk -v f="$asset" '{ n = $2; sub(/^\*/, "", n); if (n == f) print $1 }')
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$tmp" | awk '{ print $1 }')
else
  actual=$(shasum -a 256 "$tmp" | awk '{ print $1 }')
fi
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  echo "Checksum check failed for $asset; nothing was installed." >&2
  exit 1
fi

chmod +x "$tmp"
mv "$tmp" "$dir/kex"
trap - EXIT

echo "Installed kex $("$dir/kex" --version) to $dir/kex"
case ":$PATH:" in
  *":$dir:"*) ;;
  *) echo "Add it to your PATH (then open a new terminal):"
     echo "  echo 'export PATH=\"$dir:\$PATH\"' >> ~/.profile" ;;
esac
command -v git >/dev/null 2>&1 || echo "Warning: Git is not installed. kex needs it (https://git-scm.com)."
echo "Next: kex help"
