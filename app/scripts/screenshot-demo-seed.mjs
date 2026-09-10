// Seeds a throwaway ~/.greenhouse for scripts/screenshot-demo.sh: one submitted
// request whose reply carries a **live demo** (design/live-preview.md): a real
// reference in the real message body and a real archive in the real attachments
// store, so the launched app builds and serves the real thing with nothing
// stubbed.
//
// The archive is written here rather than checked in, for the same reason the
// widget seed writes its bundle: it is demo content, and writing it out makes the
// two properties a demo archive must have visible in the source of the thing
// being captured: a standalone Containerfile in the root, and a CMD that serves
// $DEMO_PORT on 0.0.0.0.
//
// What it serves is deliberately something a widget could NOT be: the page asks a
// real HTTP endpoint in the same container for its rows. That is the line between
// the two kinds, so it is what the capture should show.
//
// Usage: node scripts/screenshot-demo-seed.mjs <homeDir> [dark|light]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb } from '../../orchestrator/src/db.ts';

const home = process.argv[2];
const theme = process.argv[3] || 'dark';
if (!home || !['dark', 'light'].includes(theme)) {
  console.error('usage: node scripts/screenshot-demo-seed.mjs <homeDir> [dark|light]');
  process.exit(1);
}
const dir = path.join(home, '.greenhouse');
const attachments = path.join(dir, 'attachments');
fs.mkdirSync(attachments, { recursive: true });
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ mode: theme }, null, 2));
const dbPath = path.join(dir, 'orchestrator.db');
fs.rmSync(dbPath, { force: true });
const db = await openDb(dbPath);

const REPO = path.resolve(import.meta.dirname, '..', '..');
const now = Date.now();
const TASK = 'd1demo01';
const TURN = 'turn-d1';
const PROJECT = 'proj-d1';
// Fixed rather than random so a re-seed reuses the builder's layer cache, which is the
// difference between a 2s capture and a 12s one.
const ARCHIVE_UUID = 'dddddddd-1111-2222-3333-444444444444';
const POSTER_UUID = 'dddddddd-5555-6666-7777-888888888888';

// A standalone Containerfile: its own FROM, its own CMD, serving $DEMO_PORT bound
// to 0.0.0.0. python:alpine because the base layer is small and the image needs no
// package install, so a first build is a pull rather than a pull plus a compile.
const CONTAINERFILE = `FROM docker.io/library/python:3.12-alpine
WORKDIR /app
COPY index.html serve.py ./
CMD ["sh", "-c", "python serve.py"]
`;

// The half a widget cannot do: a real server, answering a real request. Rows come
// from the process, not from the page.
const SERVE_PY = `import http.server, json, os, socketserver

ROWS = [
    {"id": "4f2a", "title": "narrator voice picker", "state": "in review", "checks": "3 passed"},
    {"id": "91bd", "title": "scroll jank on large diffs", "state": "working", "checks": "running"},
    {"id": "c07e", "title": "attachable live demos", "state": "in review", "checks": "3 passed"},
]

class H(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/api/rows"):
            body = json.dumps(ROWS).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        return super().do_GET()

    def log_message(self, *a):
        print("request", self.path, flush=True)

port = int(os.environ["DEMO_PORT"])
with socketserver.TCPServer(("0.0.0.0", port), H) as httpd:
    print(f"serving on 0.0.0.0:{port}", flush=True)
    httpd.serve_forever()
`;

const INDEX_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Inbox</title><style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; background:#12161c; color:#e7ecf3;
         font:14px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; padding:28px 32px; }
  h1 { margin:0 0 4px; font-size:19px; }
  .sub { color:#8fa0b4; font-size:12.5px; margin-bottom:20px; }
  .sub code { background:#1b2230; border:1px solid #2b3646; border-radius:4px; padding:1px 5px; }
  table { border-collapse:collapse; width:100%; max-width:720px; }
  th { text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em;
       color:#8fa0b4; font-weight:600; padding:0 12px 8px 0; }
  td { padding:9px 12px 9px 0; border-top:1px solid #232c39; }
  td.id { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; color:#8fa0b4; }
  .pill { display:inline-block; font-size:11.5px; padding:2px 9px; border-radius:999px;
          border:1px solid #2b3646; }
  .pill.review { color:#8fd0a0; border-color:#2f6f4f; }
  .pill.working { color:#f0c274; border-color:#7a5c28; }
</style></head>
<body>
  <h1>Inbox</h1>
  <div class="sub">Rows fetched from <code>GET /api/rows</code> in this container, not baked into the page.</div>
  <table><thead><tr><th>id</th><th>request</th><th>state</th><th>checks</th></tr></thead>
  <tbody id="rows"><tr><td colspan="4" class="id">loading…</td></tr></tbody></table>
<script>
  fetch('/api/rows').then((r) => r.json()).then((rows) => {
    document.getElementById('rows').innerHTML = rows.map((r) =>
      '<tr><td class="id">' + r.id + '</td><td>' + r.title +
      '</td><td><span class="pill ' + (r.state === 'working' ? 'working' : 'review') + '">' +
      r.state + '</span></td><td class="id">' + r.checks + '</td></tr>').join('');
  });
</script>
</body></html>
`;

// The poster: what the card shows before the first build and if a build fails. An
// SVG, because a poster is just an image attachment and a vector one stays sharp
// when the human enlarges the card.
const POSTER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="880" height="300" viewBox="0 0 880 300"
     font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif">
  <rect width="880" height="300" fill="#12161c"/>
  <text x="32" y="52" fill="#e7ecf3" font-size="19" font-weight="600">Inbox</text>
  <text x="32" y="74" fill="#8fa0b4" font-size="12.5">Rows fetched from GET /api/rows in this container.</text>
  <g font-size="11" fill="#8fa0b4" font-weight="600" letter-spacing="0.6">
    <text x="32" y="112">ID</text><text x="110" y="112">REQUEST</text>
    <text x="470" y="112">STATE</text><text x="620" y="112">CHECKS</text>
  </g>
  <g font-size="13.5">
    <line x1="32" y1="126" x2="848" y2="126" stroke="#232c39"/>
    <text x="32" y="150" fill="#8fa0b4" font-family="ui-monospace, monospace">4f2a</text>
    <text x="110" y="150" fill="#e7ecf3">narrator voice picker</text>
    <rect x="470" y="136" width="86" height="20" rx="10" fill="none" stroke="#2f6f4f"/>
    <text x="482" y="150" fill="#8fd0a0" font-size="11.5">in review</text>
    <text x="620" y="150" fill="#8fa0b4" font-family="ui-monospace, monospace" font-size="12">3 passed</text>
    <line x1="32" y1="166" x2="848" y2="166" stroke="#232c39"/>
    <text x="32" y="190" fill="#8fa0b4" font-family="ui-monospace, monospace">91bd</text>
    <text x="110" y="190" fill="#e7ecf3">scroll jank on large diffs</text>
    <rect x="470" y="176" width="78" height="20" rx="10" fill="none" stroke="#7a5c28"/>
    <text x="482" y="190" fill="#f0c274" font-size="11.5">working</text>
    <text x="620" y="190" fill="#8fa0b4" font-family="ui-monospace, monospace" font-size="12">running</text>
    <line x1="32" y1="206" x2="848" y2="206" stroke="#232c39"/>
    <text x="32" y="230" fill="#8fa0b4" font-family="ui-monospace, monospace">c07e</text>
    <text x="110" y="230" fill="#e7ecf3">attachable live demos</text>
    <rect x="470" y="216" width="86" height="20" rx="10" fill="none" stroke="#2f6f4f"/>
    <text x="482" y="230" fill="#8fd0a0" font-size="11.5">in review</text>
    <text x="620" y="230" fill="#8fa0b4" font-family="ui-monospace, monospace" font-size="12">3 passed</text>
    <line x1="32" y1="246" x2="848" y2="246" stroke="#232c39"/>
  </g>
</svg>
`;

// Build the archive the way the tool description tells an agent to build one, with
// the system tar, so what the app reads is a real tar and not a fixture shaped to
// match the reader.
const stage = fs.mkdtempSync(path.join(home, 'demo-stage-'));
fs.writeFileSync(path.join(stage, 'Containerfile'), CONTAINERFILE);
fs.writeFileSync(path.join(stage, 'serve.py'), SERVE_PY);
fs.writeFileSync(path.join(stage, 'index.html'), INDEX_HTML);
fs.writeFileSync(path.join(stage, 'poster.svg'), POSTER_SVG);
const archive = path.join(attachments, `${ARCHIVE_UUID}.tgz`);
execFileSync('tar', ['-czf', archive, '-C', stage, 'Containerfile', 'serve.py', 'index.html', 'poster.svg']);
// The poster is lifted out of the archive host-side at signal time
// (attachments.ts's storeDemoPoster); this seed stands in for that step, so the
// store ends up in exactly the state a real submission leaves it in.
fs.writeFileSync(path.join(attachments, `${POSTER_UUID}.svg`), POSTER_SVG);
fs.rmSync(stage, { recursive: true, force: true });

db.prepare(
  `INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES (?,?,?,?,?)`,
).run(PROJECT, 'greenhouse', path.join(REPO, '.git'), now - 90_000, now - 90_000);

db.prepare(
  `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
     workspace_dir,lifecycle,run_state,head_commit,mergeability,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?, 'AWAITING_REVIEW', 'idle', 'deadbee', 'CLEAN', ?, ?)`,
).run(
  TASK, 'inbox rows from the API',
  'The inbox should read its rows from the API instead of the bundled fixture.',
  'main', path.join(REPO, '.git'), PROJECT, 'sess-d1',
  path.join(home, 'tasks', TASK), now - 80_000, now - 10_000,
);

db.prepare(
  `INSERT INTO turn (id,task_id,reason,prompt,status,enqueued_at) VALUES (?,?,?,?,?,?)`,
).run(TURN, TASK, 'initial', 'do the thing', 'done', now - 60_000);

// The reference sits mid-reply with prose on both sides of it, which is the thing
// the capture is meant to show: a demo is placed in the sentence that introduces
// it, not stacked in a strip under the whole message.
const demoRef =
  `![The new inbox](attachment://demo/${ARCHIVE_UUID}.tgz` +
  `?poster=attachment://img/${POSTER_UUID}.svg&path=%2Findex.html)`;

db.prepare(
  `INSERT INTO message (id,task_id,author,kind,body,payload,turn_id,created_at)
   VALUES (?,?,?,?,?,?,?,?)`,
).run(
  'msg-d1', TASK, 'agent', 'submission',
  'The rows come from the API now, so here it is running:\n\n' +
    `${demoRef}\n\n` +
    'Press **Launch** and the archive is built and served; nothing had to be running when I ' +
    'attached it, and this keeps working after you merge, since the demo is a file in the store ' +
    'rather than a command in my container.',
  JSON.stringify({ reason: 'initial' }),
  TURN, now - 30_000,
);

console.log(`seeded ${dbPath}`);
