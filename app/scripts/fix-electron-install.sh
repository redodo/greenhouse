#!/usr/bin/env bash
# Work around a Node ≥26 bug where Electron's postinstall extractor (extract-zip
# / yauzl) silently extracts only part of the archive and exits 0, leaving no
# `dist/electron` or `path.txt` — so electron-vite reports "Electron uninstall".
#
# The downloaded zip itself is fine and cached by @electron/get; this just
# unpacks it with the system `unzip` and writes path.txt, exactly like
# electron's install.js would. Run AFTER `bun install` if `dist/electron` is
# missing. Idempotent. Linux/x64.
#
# Proper long-term fix: run the install step under Node 22 LTS (extract-zip
# works there). This script is the escape hatch when staying on Node ≥26.
set -euo pipefail
cd "$(dirname "$0")/.."

EL=node_modules/electron
[ -d "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }

if [ -x "$EL/dist/electron" ] && [ -f "$EL/path.txt" ]; then
  echo "electron binary already present ($($EL/dist/electron --version 2>/dev/null)) — nothing to do"
  exit 0
fi

VERSION=$(node -p "require('./$EL/package.json').version")
ZIP=$(ls "$HOME"/.cache/electron/*/electron-v"$VERSION"-linux-x64.zip 2>/dev/null | head -1 || true)
[ -n "$ZIP" ] || {
  echo "no cached zip for electron v$VERSION — run 'bun install' (it downloads even if extraction fails)" >&2
  exit 1
}

echo "extracting $ZIP"
rm -rf "$EL/dist"
mkdir -p "$EL/dist"
unzip -q "$ZIP" -d "$EL/dist"
printf 'electron' > "$EL/path.txt"
chmod +x "$EL/dist/electron" "$EL/dist/chrome_crashpad_handler" 2>/dev/null || true

echo "done: $("$EL/dist/electron" --version 2>/dev/null) (path.txt=$(cat "$EL/path.txt"))"
