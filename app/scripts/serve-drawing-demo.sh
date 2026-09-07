#!/usr/bin/env bash
# The Excalidraw drawing round trip (design/excalidraw-spike.md) as a *live*
# demo, for an attached live demo: the same harness scripts/screenshot-drawing.sh
# captures — real Markdown renderer, real drawing editor, real attachment strip,
# in-memory stand-in for the attachments store — served over HTTP so the whole
# open → edit → Copy to message → re-open → send loop can actually be clicked
# through instead of looked at.
#
# Add `?ear=1` to the page's URL for the "what the app heard" readout: an open
# editor keeps the keyboard and the wheel to itself (src/renderer/src/
# drawing-input.ts), and that panel is how you see the app under it *not*
# answering — ctrl+scroll and a bare `r` inside the editor, then the same two
# with it closed. scripts/screenshot-drawing-keys.sh captures the same thing.
#
# Usage: scripts/serve-drawing-demo.sh [port]   (needs `bun install`)
# Binds 0.0.0.0 (a localhost bind is unreachable through the published port).
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${1:-${PORT:-30000}}"

[ -x node_modules/.bin/esbuild ] || { echo "run 'bun install' in app/ first" >&2; exit 1; }
node_modules/.bin/esbuild scripts/harness-drawing.tsx \
  --bundle --format=iife --jsx=automatic --loader:.css=empty \
  --conditions=production --outfile=scripts/harness-drawing.bundle.js  # see lib/harness.sh

# A static file server rooted at app/, so the harness page's own relative links
# (../src/renderer/src/styles.css and vendor/excalidraw.css, the Excalidraw
# stylesheet and fonts under ../node_modules those import) resolve exactly as
# they do under file://.
PORT="$PORT" node --input-type=module <<'EOF'
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const PAGE = '/scripts/harness-drawing.html';

http
  .createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    // Redirect rather than *serve* the harness at `/`: the page's own links are
    // relative to scripts/, so serving it at the root would resolve
    // `./harness-drawing.bundle.js` to `/harness-drawing.bundle.js` and 404 the
    // whole app (`../src/…` and `../node_modules/…` survive only because `..`
    // collapses at the root, which is what made it look like it worked).
    // The query rides along, so `/?ear=1` reaches the page as `?ear=1`.
    const query = req.url.includes('?') ? `?${req.url.split('?')[1]}` : '';
    if (url === '/') return res.writeHead(302, { Location: PAGE + query }).end();
    if (url === '/favicon.ico') return res.writeHead(204).end(); // opened top-level, not in the iframe
    const file = path.join(root, url);
    if (!path.resolve(file).startsWith(root)) return res.writeHead(403).end();
    fs.readFile(file, (err, data) => {
      if (err) return res.writeHead(404).end('not found');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  })
  .listen(Number(process.env.PORT), '0.0.0.0', () => {
    console.log(`drawing demo on http://0.0.0.0:${process.env.PORT}/`);
  });
EOF
