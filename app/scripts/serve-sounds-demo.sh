#!/usr/bin/env bash
# Configuration → Sounds as a *live* demo, for an attached live demo: the same harness
# scripts/screenshot-sounds.sh captures — the real Configuration popout, the real
# per-action settings, the real synthesized sounds — served over HTTP with
# `?demo=1`, which adds a button per action and a board of every sound in the
# palette so each one can actually be *heard* instead of looked at. A screenshot
# can't carry a sound; this is the artifact that can.
#
# Toggle a checkbox off and its button goes silent; pick a different sound and it
# plays as you pick. Nothing here is stubbed but the IPC layer.
#
# Usage: scripts/serve-sounds-demo.sh [port]   (needs `bun install`)
# Binds 0.0.0.0 (a localhost bind is unreachable through the published port).
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${1:-${PORT:-30000}}"

[ -x node_modules/.bin/esbuild ] || { echo "run 'bun install' in app/ first" >&2; exit 1; }
node_modules/.bin/esbuild scripts/harness-sounds.tsx \
  --bundle --format=iife --jsx=automatic --loader:.css=empty \
  --conditions=production --outfile=scripts/harness-sounds.bundle.js  # see lib/harness.sh

# A static file server rooted at app/, so the harness page's own relative links
# (../src/renderer/src/styles.css and the fonts beside it) resolve exactly as
# they do under file:// — same server as scripts/serve-drawing-demo.sh.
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

const PAGE = '/scripts/harness-sounds.html?demo=1';

http
  .createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    // Redirect rather than serve the harness at `/`: its own links are relative
    // to scripts/, so serving it at the root would 404 the bundle beside it.
    if (url === '/') return res.writeHead(302, { Location: PAGE }).end();
    if (url === '/favicon.ico') return res.writeHead(204).end();
    const file = path.join(root, url);
    if (!path.resolve(file).startsWith(root)) return res.writeHead(403).end();
    fs.readFile(file, (err, data) => {
      if (err) return res.writeHead(404).end('not found');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  })
  .listen(Number(process.env.PORT), '0.0.0.0', () => {
    console.log(`sounds demo on http://0.0.0.0:${process.env.PORT}/`);
  });
EOF
