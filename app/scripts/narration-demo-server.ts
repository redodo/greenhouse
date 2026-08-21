// HTTP half of scripts/serve-narration-demo.sh: the harness page, plus a
// /narrate endpoint answered by the app's OWN synthesis module
// (app/src/main/narrate.ts — imported, not reimplemented). So the voice the demo
// plays is the voice the app plays, down to the Piper flags; the only thing
// standing in for Electron is the transport.
//
// Run with `bun` (it reads the TypeScript directly) — see the shell script, which
// is what a human or a review preview actually launches.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { installNarration, narrationStatus, removeNarrationVoice, speak } from '../src/main/narrate';

const PORT = Number(process.env.PORT || 30000);
const root = process.cwd(); // app/, so the page's relative links resolve
const PAGE = '/scripts/harness-narration.html?demo=1';

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// The same one-time download the Configuration checkbox triggers, into the same
// ~/.greenhouse/piper. Already there (the app installed it, or a previous run of
// this script did) and it's a no-op; missing and it costs ~90 MB once. Either way
// the server comes up — a demo with no voice still shows the row, it just can't
// say anything.
let last = 0;
const status = await installNarration(undefined, (s) => {
  if (s.state === 'installing' && Date.now() - last > 1000) {
    last = Date.now();
    console.log(`  downloading the Alba voice… ${Math.round(s.received / 1e6)} of ${s.downloadMb} MB`);
  }
});
console.log(
  status.state === 'ready'
    ? `voice ready: ${status.voice}`
    : `no voice (${status.state}${status.error ? `: ${status.error}` : ''}) — the page will be silent`,
);

http
  .createServer(async (req, res) => {
    const [urlPath, query] = (req.url || '/').split('?');
    const url = decodeURIComponent(urlPath);
    const q = new URLSearchParams(query || '');
    const voice = q.get('voice') || undefined;
    if (url === '/narrate') {
      const text = q.get('text') || '';
      const speed = Number(q.get('speed')) || undefined;
      const wav = await speak(text, { voice, speed });
      if (!wav) {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        res.end(`cannot speak: ${narrationStatus(voice).state}`);
        return;
      }
      console.log(`said (${voice ?? 'default voice'}, ${speed ?? 1}x): ${text}`);
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
      res.end(wav);
      return;
    }
    // The three the picker needs: what's on disk for a voice, fetch it (a real
    // ~63 MB download, so the page polls /status while this one is open), and give
    // it back again. All three are narrate.ts's own functions — the same ones the
    // app's IPC handlers call.
    if (url === '/status' || url === '/install' || url === '/remove') {
      if (url === '/install') console.log(`installing ${voice ?? 'the default voice'}…`);
      if (url === '/remove') console.log(`removing ${voice}`);
      const status =
        url === '/status'
          ? narrationStatus(voice)
          : url === '/install'
            ? await installNarration(voice)
            : removeNarrationVoice(voice ?? '');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(status));
      return;
    }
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
  .listen(PORT, '0.0.0.0', () => {
    console.log(`narration demo on http://0.0.0.0:${PORT}/`);
  });
