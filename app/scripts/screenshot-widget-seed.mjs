// Seeds a throwaway ~/.greenhouse for scripts/screenshot-widget.sh: one
// submitted request whose submission carries a **widget demo**
// (design/widget-demos-spike.md) — a real row in the real `widget` table, and a
// real bundle in the real attachments store, so the launched app frames it over
// the real `widget:` scheme with nothing stubbed.
//
// The bundle itself is written here rather than checked in: it is demo content,
// and writing it makes the one property a widget must have — self-contained,
// no external requests — visible in the source of the thing being captured.
//
// Usage: node scripts/screenshot-widget-seed.mjs <homeDir> [submission|clarify]
//   submission (default) — the turn ended with submit_for_review
//   clarify              — the same turn ended with ask_human instead, which is
//                          the other half of the same rule: a widget served to
//                          illustrate a question rides under the question.
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../../orchestrator/src/db.js';

const home = process.argv[2];
const mode = process.argv[3] || 'submission';
if (!home || !['submission', 'clarify'].includes(mode)) {
  console.error('usage: node scripts/screenshot-widget-seed.mjs <homeDir> [submission|clarify]');
  process.exit(1);
}
const dir = path.join(home, '.greenhouse');
const attachments = path.join(dir, 'attachments');
fs.mkdirSync(attachments, { recursive: true });
const dbPath = path.join(dir, 'orchestrator.db');
fs.rmSync(dbPath, { force: true });
const db = openDb(dbPath);

const REPO = path.resolve(import.meta.dirname, '..', '..');
const now = Date.now();
const TASK = 'w1demo01';
const TURN = 'turn-w1';
const PROJECT = 'proj-w1';
const BUNDLE_UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

// A self-contained widget: inline CSS, inline JS, no requests of any kind —
// which is what the CSP the bundle is served under actually enforces. Web Audio
// is the point of this one (a sound is the thing a screenshot can't carry, and
// the widget is how a human hears it without launching anything).
const BUNDLE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Sound palette</title><style>
  :root { color-scheme: dark; --bg:#131a24; --panel:#1a2432; --border:#2c3a4c; --text:#e6ecf4;
          --muted:#93a3b6; --accent:#7ea6ff; }
  html.light { color-scheme: light; --bg:#f7f9fc; --panel:#fff; --border:#dde3ec; --text:#1b2430;
               --muted:#667085; --accent:#2f5bd7; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); height:100vh;
         font:13px/1.45 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
         display:flex; flex-direction:column; }
  .head { display:flex; align-items:baseline; gap:8px; padding:8px 10px;
          border-bottom:1px solid var(--border); flex:none; }
  .hint { color:var(--muted); font-size:11px; }
  .scroll { overflow:auto; padding:8px 10px 12px; flex:1; }
  .group { color:var(--muted); font-size:11px; text-transform:uppercase;
           letter-spacing:.04em; margin:8px 0 5px; }
  .group:first-child { margin-top:0; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(104px, 1fr)); gap:5px; }
  button { font:inherit; color:var(--text); background:var(--panel);
           border:1px solid var(--border); border-radius:7px; padding:6px 8px;
           cursor:pointer; text-align:left; overflow:hidden; text-overflow:ellipsis;
           white-space:nowrap; }
  button:hover { border-color:var(--accent); }
  button.playing { border-color:var(--accent);
                   box-shadow:0 0 0 2px color-mix(in srgb, var(--accent) 30%, transparent); }
</style></head>
<body>
  <div class="head"><strong>Sound palette</strong><span class="hint">click to hear · 12 sounds</span></div>
  <div class="scroll" id="root"></div>
<script>
  // The host passes the app's light/dark mode on the frame URL — a widget is its
  // own document and inherits none of Greenhouse's CSS, so this is the only way
  // a bundle can match the window around it.
  if (new URLSearchParams(location.search).get('theme') === 'light') {
    document.documentElement.className = 'light';
  }
</script>
<script>
  // Deliberately tiny stand-ins for the app's own synthesis: two oscillators and
  // an envelope each, enough that every button makes its own distinct sound.
  var GROUPS = [
    ['Tones & bells', [['Ping',880,0],['Chime',1320,3],['Bell',660,7],['Glass',1760,0],
                       ['Chord',523,4],['Sonar',330,0]]],
    ['Playful',       [['Bubble',440,-5],['Pop',700,2],['Coin',988,5],['Warp',220,9],
                       ['Chirp',1500,-3],['Boing',300,12]]],
  ];
  var ctx = null;
  function play(freq, bend) {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    var t = ctx.currentTime;
    var osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(60, freq * Math.pow(2, bend / 12)), t + 0.18);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.22, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t); osc.stop(t + 0.36);
  }
  var root = document.getElementById('root');
  GROUPS.forEach(function (g) {
    var h = document.createElement('div'); h.className = 'group'; h.textContent = g[0];
    root.appendChild(h);
    var grid = document.createElement('div'); grid.className = 'grid';
    g[1].forEach(function (s) {
      var b = document.createElement('button');
      b.textContent = s[0];
      b.onclick = function () {
        play(s[1], s[2]);
        Array.prototype.forEach.call(root.querySelectorAll('button'), function (o) {
          o.classList.remove('playing');
        });
        b.classList.add('playing');
      };
      grid.appendChild(b);
    });
    root.appendChild(grid);
  });
</script>
</body></html>`;
fs.writeFileSync(path.join(attachments, `${BUNDLE_UUID}.html`), BUNDLE);

db.prepare(
  `INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES (?,?,?,?,?)`,
).run(PROJECT, 'greenhouse', path.join(REPO, '.git'), now - 90_000, now - 90_000);

const clarifying = mode === 'clarify';

db.prepare(
  `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
     workspace_dir,lifecycle,run_state,waiting_for,head_commit,mergeability,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?, 'idle', ?, ?, 'CLEAN', ?, ?)`,
).run(
  TASK, 'more expressive sounds',
  "Let's add a bunch more sounds. The current ones aren't super expressive (except for the jingle).",
  'main', path.join(REPO, '.git'), PROJECT, 'sess-w1',
  path.join(home, 'tasks', TASK),
  clarifying ? 'CLARIFYING' : 'AWAITING_REVIEW',
  clarifying ? 'human' : null,
  clarifying ? null : 'deadbee',
  now - 80_000, now - 10_000,
);

db.prepare(
  `INSERT INTO turn (id,task_id,reason,prompt,status,enqueued_at) VALUES (?,?,?,?,?,?)`,
).run(TURN, TASK, 'initial', 'do the thing', 'done', now - 60_000);

db.prepare(
  `INSERT INTO message (id,task_id,author,kind,body,payload,turn_id,created_at)
   VALUES (?,?,?,?,?,?,?,?)`,
).run(
  'msg-w1', TASK, 'agent',
  clarifying ? 'questions' : 'submission',
  clarifying
    ? 'Here are two families of sounds to pick from before I write any of them — ' +
      'click through the palette below and tell me which direction you want.'
    : 'Widened the palette and gave each family its own shape. No need to launch anything, ' +
      'the whole set is right here, click any of them.',
  JSON.stringify(
    clarifying
      ? { questions: [{ id: 'q1', text: 'Which family should the defaults come from?' }] }
      : { reason: 'initial' },
  ),
  TURN, now - 30_000,
);

db.prepare(
  `INSERT INTO widget (id,task_id,turn_id,label,url,height,created_at) VALUES (?,?,?,?,?,?,?)`,
).run('wg1', TASK, TURN, 'Sound palette', `attachment://widget/${BUNDLE_UUID}.html`, 300, now - 29_000);

console.log(`seeded ${dbPath}`);
