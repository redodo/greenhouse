#!/usr/bin/env bash
# Click a web link in a real Electron window: does the human's own browser get
# it, or does the app open a window of its own?
#
# The browser here is a stub `xdg-open` first on PATH, which is what
# `shell.openExternal` reaches for on Linux — so the file it writes is the
# evidence that the URL really left the app, rather than a mock of ours saying
# it did. Both markups a link can have are clicked: `target="_blank"`, which
# Electron used to answer with a second BrowserWindow, and a plain one, which
# used to navigate the app's own window away to the website.
#
# Usage: scripts/check-external-link.sh
set -euo pipefail
cd "$(dirname "$0")/.."

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }

STATE="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
cleanup() {
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null || true
  rm -rf "$STATE"
}
trap cleanup EXIT

mkdir -p "$STATE/bin"
cat > "$STATE/bin/xdg-open" <<SH
#!/usr/bin/env bash
echo "\$1" >> "$STATE/opened.txt"
SH
chmod +x "$STATE/bin/xdg-open"

node_modules/.bin/esbuild scripts/check-external-link.ts \
  --bundle --platform=node --format=cjs --external:electron \
  --outfile="$STATE/main.js" --log-level=warning >/dev/null
printf '{"name":"check-external-link","main":"main.js"}' > "$STATE/package.json"

Xvfb ":$DISPLAY_NUM" -screen 0 800x600x24 >/dev/null 2>&1 &
XVFB_PID=$!
disown # so the kill in the trap does not print a job notice of its own
sleep 1
PATH="$STATE/bin:$PATH" STATE_DIR="$STATE" DISPLAY=":$DISPLAY_NUM" \
  "$EL" --no-sandbox --disable-gpu --user-data-dir="$STATE/profile" "$STATE" \
  >"$STATE/electron.log" 2>&1 &
for _ in $(seq 1 80); do [ -f "$STATE/done" ] && break; sleep 0.5; done
[ -f "$STATE/done" ] || { echo "the window never finished its clicks" >&2; cat "$STATE/electron.log" >&2; exit 1; }

echo "handed to the OS browser:"
sed 's/^/  /' "$STATE/opened.txt" 2>/dev/null || echo "  (nothing)"
echo
cat "$STATE/result.txt"
echo

grep -qx 'https://example.com/docs' "$STATE/opened.txt" 2>/dev/null || {
  echo "FAIL: the target=_blank link never reached the OS browser" >&2; exit 1; }
grep -qx 'https://example.com/inplace' "$STATE/opened.txt" 2>/dev/null || {
  echo "FAIL: the plain link never reached the OS browser" >&2; exit 1; }
grep -q 'windows after target=_blank   1' "$STATE/result.txt" || {
  echo "FAIL: the app opened a window of its own for the link" >&2; exit 1; }
grep -q 'still showing the app         yes' "$STATE/result.txt" || {
  echo "FAIL: the plain link navigated the app's own window away" >&2; exit 1; }
echo "PASS: both links went to the OS browser; no window of ours opened or left the app."
