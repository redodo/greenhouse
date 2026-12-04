// Dummy data for this repo's own Live Revision (design/live-revision-spike.md).
//
// Everything a human needs to exercise the app is fabricated here, on first
// boot, from nothing: a git repository to be the project, two clones with a
// task branch each so a review has a real diff to render, the screenshots one
// of them talks in (painted below, since this base ships no image tool), the
// unsent review comments that give the submit form's pending list something to
// list, and the rows that make them requests. Then, at the bottom, the rest of
// an install's worth of it — twenty projects and a thousand requests — so the
// surfaces that only misbehave at scale (a rail that has to scroll, a list two
// hundred rows long, a badge that runs out of digits) can be tried here at all.
// There are no secrets in it and no account: the Live Revision runs without
// network (see the Containerfile), so a login could not complete there anyway.
//
// The repo's live view (.greenhouse/live-view.json) runs it too, from the
// task's clone rather than from /src, which is why the import below is
// relative and why the demo repositories' directory can be set with
// GREENHOUSE_DEMO_DIR.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { openDb } from '../../orchestrator/src/db.ts';

const HOME = process.env.HOME || '/root';
const STATE = path.join(HOME, '.greenhouse');
const DEMO = process.env.GREENHOUSE_DEMO_DIR || '/var/lib/greenhouse-demo';
const now = Date.now();

// Seeded once: an install that has a project is left alone. One with a
// database but no project, which is what the app writes when it starts on an
// empty home, is seeded, after removing whatever an interrupted seed left in
// the directories it writes.
if (fs.existsSync(path.join(STATE, 'orchestrator.db'))) {
  const existing = await openDb(path.join(STATE, 'orchestrator.db'));
  const { n } = existing.prepare('SELECT count(*) AS n FROM project').get();
  existing.close();
  if (n > 0) {
    console.log('[seed] already seeded');
    process.exit(0);
  }
}
fs.rmSync(DEMO, { recursive: true, force: true });
fs.rmSync(path.join(STATE, 'tasks'), { recursive: true, force: true });

// Whatever `git config user.*` each repository below sets is meant to author
// that repository's commits, and an ambient GIT_AUTHOR_NAME/GIT_COMMITTER_NAME
// beats config. Nothing sets those in the Live Revision container, but a
// Greenhouse task container sets all four, so seeding from inside one to check
// this file authors the whole demo history as whoever is working on the repo.
// Drop them, and the per-repository config decides as intended.
const gitEnv = { ...process.env };
for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
  delete gitEnv[k];
}
const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: gitEnv }).trim();

// ---- the project: a small repo with a history worth browsing ---------------
const repo = path.join(DEMO, 'acme-web');
fs.mkdirSync(repo, { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
git(repo, 'config', 'user.email', 'dev@acme.example');
git(repo, 'config', 'user.name', 'Acme Developer');

const write = (rel, body) => {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
};

write('README.md', '# acme-web\n\nA sample storefront, here so the Live Revision has a project to open.\n');
write('src/cart.js', `export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

export function total(items, taxRate) {
  return subtotal(items) * (1 + taxRate);
}
`);
write('src/checkout.js', `import { total } from './cart.js';

export function checkout(items, taxRate) {
  const amount = total(items, taxRate);
  if (amount <= 0) throw new Error('nothing to pay for');
  return { amount, currency: 'EUR' };
}
`);
// The catalogue as a CSV, so the Codebase tab has a file it shows as a table
// with column filters (csv-table.tsx). One name holds a quoted comma.
write('data/products.csv', `sku,name,category,price,stock,supplier
A-1001,Canvas tote,Bags,18.00,140,Northwind
A-1002,Leather wallet,Accessories,45.00,62,Contoso
A-1003,"Mug, enamel",Kitchen,12.50,300,Fabrikam
A-1004,Wool beanie,Apparel,22.00,85,Northwind
A-1005,Water bottle,Kitchen,16.00,0,Fabrikam
A-1006,Linen shirt,Apparel,58.00,41,Contoso
A-1007,Notebook A5,Stationery,9.00,520,Tailspin
A-1008,Fountain pen,Stationery,64.00,18,Tailspin
A-1009,Backpack 20L,Bags,89.00,27,Northwind
A-1010,Sunglasses,Accessories,72.00,0,Contoso
A-1011,Tea towel set,Kitchen,14.00,96,Fabrikam
A-1012,Rain jacket,Apparel,120.00,12,Northwind
`);
// A year of orders, 10,000 rows, so the table is tried at a size where it
// draws only the first 1000 matching rows. Generated from a fixed seed, so
// every Live Revision has the same file.
{
  // mulberry32: 32-bit integer arithmetic, so the sequence is exact.
  let state = 1;
  const pick = (list) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return list[((t ^ (t >>> 14)) >>> 0) % list.length];
  };
  const customers = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Katherine Johnson', 'Edsger Dijkstra',
    'Barbara Liskov', 'Donald Knuth', 'Margaret Hamilton', 'Frances Allen', 'Radia Perlman'];
  const cities = ['London', 'New York', 'Boston', 'Austin', 'Hampton', 'Stanford', '"Arlington, VA"'];
  const skus = ['A-1001', 'A-1002', 'A-1003', 'A-1004', 'A-1005', 'A-1006', 'A-1007', 'A-1008', 'A-1009',
    'A-1010', 'A-1011', 'A-1012'];
  const statuses = ['paid', 'paid', 'paid', 'shipped', 'shipped', 'refunded', 'cancelled'];
  const days = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
  const rows = ['order_id,date,customer,city,sku,qty,total,status'];
  for (let i = 1; i <= 10000; i++) {
    const qty = pick([1, 1, 1, 2, 2, 3, 4, 5]);
    const cents = pick([900, 1250, 1400, 1600, 1800, 2200, 4500, 5800, 6400, 7200, 8900, 12000]);
    rows.push([`O-${String(i).padStart(5, '0')}`, days[Math.floor(((i - 1) * 365) / 10000)], pick(customers),
      pick(cities), pick(skus), qty, ((qty * cents) / 100).toFixed(2), pick(statuses)].join(','));
  }
  write('data/orders.csv', rows.join('\n') + '\n');
}
write('test/cart.test.js', `import { subtotal } from '../src/cart.js';

test('subtotal adds the line items up', () => {
  expect(subtotal([{ price: 2, qty: 3 }])).toBe(6);
});
`);
git(repo, 'add', '-A');
git(repo, 'commit', '-qm', 'acme-web: the storefront skeleton');
write('src/cart.js', fs.readFileSync(path.join(repo, 'src/cart.js'), 'utf8') +
  `
export function itemCount(items) {
  return items.reduce((n, item) => n + item.qty, 0);
}
`);
git(repo, 'add', '-A');
git(repo, 'commit', '-qm', 'cart: count the items in a basket');

// ---- one request with a real branch, so the review renders a real diff ------
const reviewing = 'a1b2c3d4';
const workspace = path.join(STATE, 'tasks', reviewing);
const clone = path.join(workspace, 'repo');
fs.mkdirSync(workspace, { recursive: true });
execFileSync('git', ['clone', '-q', repo, clone]);
git(clone, 'config', 'user.email', 'dev@acme.example');
git(clone, 'config', 'user.name', 'Acme Developer');
git(clone, 'checkout', '-qb', `task/${reviewing}`);
// Two commits rather than one. A review comment stores the commit that was on
// screen when it was written (Orchestrator#addComment), and the review reads a
// comment on the branch head as one written in the whole diff, so a branch of a
// single commit cannot produce a comment that belongs to one commit's own diff.
// The pending comments seeded below need both kinds.
const cartWithDiscountTable = `export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

export function discountFor(code) {
  return code === 'SPRING' ? 0.1 : 0;
}

export function total(items, taxRate) {
  return subtotal(items) * (1 + taxRate);
}

export function itemCount(items) {
  return items.reduce((n, item) => n + item.qty, 0);
}
`;
fs.writeFileSync(path.join(clone, 'src/cart.js'), cartWithDiscountTable);
git(clone, 'add', '-A');
git(clone, 'commit', '-qm', 'cart: work out the discount a code is worth');
const discountCommit = git(clone, 'rev-parse', 'HEAD');

const cartAtHead = `export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

export function discountFor(code) {
  return code === 'SPRING' ? 0.1 : 0;
}

export function total(items, taxRate, code) {
  const gross = subtotal(items) * (1 - discountFor(code));
  return gross * (1 + taxRate);
}

export function itemCount(items) {
  return items.reduce((n, item) => n + item.qty, 0);
}
`;
fs.writeFileSync(path.join(clone, 'src/cart.js'), cartAtHead);
git(clone, 'add', '-A');
git(clone, 'commit', '-qm', 'cart: apply a discount code to the total');
const head = git(clone, 'rev-parse', 'HEAD');

// ---- a second branch, for the long request further down --------------------
const scrolling = 'e5f60718';
const scrollClone = path.join(STATE, 'tasks', scrolling, 'repo');
fs.mkdirSync(path.dirname(scrollClone), { recursive: true });
execFileSync('git', ['clone', '-q', repo, scrollClone]);
git(scrollClone, 'config', 'user.email', 'dev@acme.example');
git(scrollClone, 'config', 'user.name', 'Acme Developer');
git(scrollClone, 'checkout', '-qb', `task/${scrolling}`);
fs.writeFileSync(path.join(scrollClone, 'src/basket.js'), `import { itemCount, subtotal } from './cart.js';

// One line of the basket, as the page renders it.
export function line(item) {
  return { name: item.name, qty: item.qty, amount: item.price * item.qty };
}

export function summary(items) {
  return { lines: items.map(line), count: itemCount(items), subtotal: subtotal(items) };
}
`);
fs.writeFileSync(path.join(scrollClone, 'test/basket.test.js'), `import { summary } from '../src/basket.js';

test('the summary counts every line', () => {
  const items = [{ name: 'Mug', price: 8, qty: 2 }, { name: 'Tote', price: 14, qty: 1 }];
  expect(summary(items).count).toBe(3);
  expect(summary(items).subtotal).toBe(30);
});
`);
git(scrollClone, 'add', '-A');
git(scrollClone, 'commit', '-qm', 'basket: summarise a basket in one place');
const scrollHead = git(scrollClone, 'rev-parse', 'HEAD');

// ---- the rows -------------------------------------------------------------
fs.mkdirSync(STATE, { recursive: true });
const db = await openDb(path.join(STATE, 'orchestrator.db'));

const projectId = 'p1demo00';
db.prepare(
  `INSERT INTO project (id,name,host_gitdir,last_used_branch,context_dirs,request_query_enabled,sort_order,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?)`,
).run(projectId, 'acme-web', path.join(repo, '.git'), 'main', '[]', 1, 0, now - 8.64e7, now);

const task = (row) => {
  const cols = {
    title: '', request_text: '', base_branch: 'main', host_gitdir: path.join(repo, '.git'),
    project_id: projectId, session_id: `s-${row.id}`, workspace_dir: path.join(STATE, 'tasks', row.id),
    lifecycle: 'AWAITING_REVIEW', run_state: 'idle', mergeability: 'CLEAN',
    created_at: now - 3.6e6, updated_at: now - 6e5, ...row,
  };
  const keys = Object.keys(cols);
  db.prepare(
    `INSERT INTO task (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
  ).run(...keys.map((k) => cols[k]));
};

const message = (taskId, author, kind, body, at) =>
  db.prepare(`INSERT INTO message (id,task_id,author,kind,body,created_at) VALUES (?,?,?,?,?,?)`)
    .run(`m${Math.random().toString(16).slice(2, 10)}`, taskId, author, kind, body, at);

task({
  id: reviewing,
  title: 'Apply a discount code at checkout',
  request_text: 'Customers with a SPRING code should get 10% off the basket before tax is added.',
  head_commit: head,
  tokens_used: 48213, cost_usd: 0.42, unread: 1,
});
message(reviewing, 'human', 'request',
  'Customers with a SPRING code should get 10% off the basket before tax is added.', now - 3.6e6);
// A widget in the submission, so a widget card (WidgetCard.tsx) and its camera
// button can be tried here: change the basket, press the camera, and the
// screenshot lands on this request's reply box. The bundle goes into the
// attachments store under the uuid its `attachment://widget/` reference names,
// which is where the app's `widget:` scheme reads it from.
const WIDGET_UUID = 'd15c0de0-0000-4000-8000-00000000a11e';
fs.mkdirSync(path.join(STATE, 'attachments'), { recursive: true });
fs.writeFileSync(path.join(STATE, 'attachments', `${WIDGET_UUID}.html`), `<!doctype html>
<html><head><meta charset="utf-8"><style>
  :root { color-scheme: dark; --bg:#131a24; --panel:#1a2432; --border:#2c3a4c; --text:#e6ecf4;
          --muted:#93a3b6; --accent:#7ea6ff; --good:#5fd38d; }
  html.light { color-scheme: light; --bg:#f7f9fc; --panel:#fff; --border:#dde3ec; --text:#1b2430;
               --muted:#667085; --accent:#2f5bd7; --good:#178a4c; }
  body { margin:0; padding:14px 16px; background:var(--bg); color:var(--text);
         font:13px/1.5 system-ui, sans-serif; }
  label { display:flex; align-items:center; gap:10px; margin-bottom:10px; }
  label span { width:90px; color:var(--muted); }
  input[type=range] { flex:1; accent-color:var(--accent); }
  select { font:inherit; color:var(--text); background:var(--panel);
           border:1px solid var(--border); border-radius:6px; padding:4px 6px; }
  table { width:100%; border-collapse:collapse; margin-top:6px; }
  td { padding:5px 0; border-top:1px solid var(--border); }
  td:last-child { text-align:right; font-variant-numeric:tabular-nums; }
  tr.off td { color:var(--good); }
  tr.total td { font-weight:600; font-size:15px; }
</style></head><body>
  <label><span>Basket</span><input id="sub" type="range" min="0" max="300" step="5" value="120">
    <b id="subv"></b></label>
  <label><span>Code</span><select id="code"><option value="">none</option>
    <option selected>SPRING</option><option>TYPO</option></select></label>
  <label><span>Tax</span><select id="tax"><option value="0.21">21%</option>
    <option value="0.09">9%</option><option value="0">0%</option></select></label>
  <table>
    <tr><td>Subtotal</td><td id="r-sub"></td></tr>
    <tr class="off"><td>Discount (before tax)</td><td id="r-off"></td></tr>
    <tr><td>Tax</td><td id="r-tax"></td></tr>
    <tr class="total"><td>Total</td><td id="r-total"></td></tr>
  </table>
<script>
  if (new URLSearchParams(location.search).get('theme') === 'light') {
    document.documentElement.className = 'light';
  }
  var eur = function (n) { return '\u20ac' + n.toFixed(2); };
  var $ = function (id) { return document.getElementById(id); };
  function render() {
    var sub = +$('sub').value, rate = $('code').value === 'SPRING' ? 0.1 : 0;
    var off = sub * rate, tax = (sub - off) * +$('tax').value;
    $('subv').textContent = eur(sub);
    $('r-sub').textContent = eur(sub);
    $('r-off').textContent = '-' + eur(off);
    $('r-tax').textContent = eur(tax);
    $('r-total').textContent = eur(sub - off + tax);
  }
  ['sub', 'code', 'tax'].forEach(function (id) { $(id).addEventListener('input', render); });
  render();
</script></body></html>
`);
message(reviewing, 'agent', 'submission',
  'Added `discountFor` and threaded the code through `total`, so the discount lands before tax rather than after. The existing subtotal test still passes.\n\n' +
  `![Discount at checkout](attachment://widget/${WIDGET_UUID}.html?height=300)\n\n` +
  'Move the basket and switch the code: an unknown code takes nothing off.',
  now - 6e5);

// ---- four unsent review comments, one of every anchor ----------------------
// They make the review's Submit button read "Submit review (4)", and the list
// the count opens holds one row of each kind it can draw. That list is also how
// a comment is reached again, and where it sends you depends on the anchor: a
// comment on a whole commit is only drawn in Commits, a comment written on one
// commit's diff sends Files changed to that commit, and a comment written in
// the whole diff stays in the whole diff. Without these you would have to write
// four comments by hand before any of that could be tried here.
let threadSerial = 0;
const pending = (body, anchor) => {
  const id = `thpend${++threadSerial}`;
  const row = {
    id, task_id: reviewing, anchor_commit: head, anchor_file: null, anchor_side: 'RIGHT',
    anchor_line: null, display_line: null, status: 'open', submitted: 0,
    created_at: now - 5e5 + threadSerial * 6e4, ...anchor,
  };
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO thread (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .run(...keys.map((k) => row[k]));
  db.prepare(`INSERT INTO comment (id,thread_id,author,body,created_at) VALUES (?,?,?,?,?)`)
    .run(`c${id}`, id, 'human', body, row.created_at);
};

// Line numbers are read out of the files rather than written down here, where
// an edit to either version above would leave a comment on the wrong line
// without anything failing. A comment's display line is its anchor line
// migrated onto the branch head, so the two come from different versions.
const lineOf = (body, needle) => body.split('\n').findIndex((l) => l.includes(needle)) + 1;
const grossLine = lineOf(cartAtHead, 'const gross =');
const discountFnAtCommit = lineOf(cartWithDiscountTable, 'export function discountFor');
const discountFnAtHead = lineOf(cartAtHead, 'export function discountFor');

pending('`taxRate` still comes before `code`, so every existing caller keeps working. Worth a line in the commit message?',
  { anchor_file: 'src/cart.js', anchor_line: grossLine, display_line: grossLine });
pending('This file does enough now to want tests of its own, rather than only the subtotal one.',
  { anchor_file: 'src/cart.js' });
pending('An unknown code returns 0 rather than raising. Is that deliberate, or should a typo be loud?',
  { anchor_commit: discountCommit, anchor_file: 'src/cart.js',
    anchor_line: discountFnAtCommit, display_line: discountFnAtHead });
pending('Squash this into the commit after it: on its own it adds a function nothing calls.',
  { anchor_commit: discountCommit });

// ---- fabricated screenshots ------------------------------------------------
// The long request below is here to be scrolled, so its messages hold real
// images rather than prose alone: an <img> takes up its height only once its
// bytes have been read, and that late growth is what a restored scroll position
// has to survive. This base ships no image tool, so the PNGs are painted here
// (zlib plus a CRC is the whole format for an unfiltered truecolour image) and
// written straight into the attachments store the app serves `attachment://`
// URLs from, the same place the orchestrator copies an agent's screenshot to.
const attachments = path.join(STATE, 'attachments');
fs.mkdirSync(attachments, { recursive: true });

const crc32 = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return (buf) => {
    let c = -1;
    for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
})();

const chunk = (type, body) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([len, typed, crc]);
};

// A painter over one 8-bit truecolour bitmap: `fill` paints a rectangle, `save`
// deflates the scanlines into a PNG in the attachments store and answers the
// URL a message body references it by.
const canvas = (w, h, bg) => {
  const stride = w * 3 + 1; // each scanline is prefixed with its filter type (0)
  const raw = Buffer.alloc(stride * h);
  const fill = (x0, y0, cw, ch, [r, g, b]) => {
    for (let y = Math.max(0, y0); y < Math.min(h, y0 + ch); y++) {
      for (let x = Math.max(0, x0); x < Math.min(w, x0 + cw); x++) {
        const i = y * stride + 1 + x * 3;
        raw[i] = r;
        raw[i + 1] = g;
        raw[i + 2] = b;
      }
    }
  };
  fill(0, 0, w, h, bg);
  const save = () => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // colour type: truecolour
    const id = randomUUID();
    fs.writeFileSync(path.join(attachments, `${id}.png`), Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ]));
    return `attachment://img/${id}.png`;
  };
  return { fill, save };
};

// One mock of the acme-web basket page: window chrome, a column of basket rows
// and a totals panel. `n` picks the accent and the number of rows, so
// consecutive shots read as different screens at a glance.
const ACCENTS = [[228, 126, 60], [86, 150, 224], [110, 186, 128], [198, 118, 192], [214, 178, 74]];
const shot = (n) => {
  const [W, H] = [1180, 720];
  const accent = ACCENTS[n % ACCENTS.length];
  const c = canvas(W, H, [15, 18, 23]);
  c.fill(0, 0, W, 54, [26, 31, 39]); // window chrome
  for (let i = 0; i < 3; i++) c.fill(24 + i * 26, 22, 14, 14, [58, 66, 78]);
  c.fill(120, 20, 420, 18, [36, 42, 52]); // address bar
  c.fill(0, 54, 240, H - 54, [20, 24, 31]); // sidebar
  for (let i = 0; i < 7; i++) {
    c.fill(28, 92 + i * 44, 184, 12, i === n % 7 ? accent : [45, 52, 63]);
  }
  c.fill(288, 96, 520, 34, [58, 66, 80]); // page heading
  const rows = 4 + (n % 3);
  for (let i = 0; i < rows; i++) {
    const y = 168 + i * 96;
    c.fill(288, y, 520, 76, [24, 29, 37]); // basket row
    c.fill(304, y + 16, 44, 44, [40, 47, 58]); // thumbnail
    c.fill(364, y + 20, 260, 14, [70, 80, 95]); // product name
    c.fill(364, y + 44, 150, 10, [46, 53, 65]); // variant line
    c.fill(700, y + 30, 92, 16, accent); // price
  }
  c.fill(852, 96, 300, 260, [24, 29, 37]); // totals panel
  c.fill(876, 128, 180, 16, [70, 80, 95]);
  for (let i = 0; i < 4; i++) c.fill(876, 172 + i * 34, 252 - i * 40, 12, [46, 53, 65]);
  c.fill(876, 312, 252, 32, accent); // checkout button
  return c.save();
};

// ---- a long request, for scrolling through ---------------------------------
// Long conversations are where the app's own scroll handling shows: leave this
// one half way down, open another request, come back, and it belongs exactly
// where it was left even though the messages and every screenshot in them land
// after the pane has already mounted.
task({
  id: scrolling,
  title: 'Redesign the basket page',
  request_text: 'The basket page is a wall of small text. Give each line room, keep the totals in view while scrolling, and show what a discount code took off.',
  head_commit: scrollHead,
  tokens_used: 214_657, cost_usd: 1.83,
  created_at: now - 2.4e5 * 30, updated_at: now - 4e5,
});

const para = (...sentences) => sentences.join(' ');
const talk = [
  ['human', 'request', para(
    'The basket page is a wall of small text: every line, the quantity stepper and the totals are all the same size, and on a laptop the totals sit below the fold so the number you care about is the one you cannot see.',
    'Give each line room to breathe, keep the totals panel in view while the list scrolls, and show what a discount code actually took off rather than only the final figure.',
    'Anything that changes the arithmetic belongs in `src/cart.js`; the page should read it, not repeat it.',
  )],
  ['agent', 'reply', para(
    'Reading `src/cart.js` and `src/checkout.js` first: `subtotal` and `total` already answer everything the page needs, and `itemCount` is only used by the header badge.',
    'So the page can stay presentational and the one new piece is a summary that names the lines, which is what I would put in `src/basket.js`.',
    'Here is the page as it stands today, for the before shot.',
  ), 1],
  ['human', 'answer', para(
    'That matches how I think about it. One thing to hold onto: the discount line should read as money taken off, not as a smaller total, so please keep the gross figure visible above it.',
  )],
  ['agent', 'reply', para(
    'Done. The summary panel now lists gross, discount and tax as their own rows, and the total sits under a rule at the bottom.',
    'The rows themselves went from 48px to 76px, which is enough for the product name, the variant and the stepper without any of them wrapping at 1280px.',
  ), 2],
  ['agent', 'reply', para(
    'The sticky part took a second attempt. Pinning the panel to the viewport left it overlapping the footer on short baskets, so it is pinned inside its own column instead and releases when the column ends.',
    'Both states below: a long basket mid-scroll, then the same basket scrolled to the end.',
  ), 3, 4],
  ['human', 'answer', para(
    'Better. The discount row is doing the right thing, though on my screen the panel and the last basket line end up sharing an edge, which reads as one block.',
  )],
  ['agent', 'reply', para(
    'That was the column gap collapsing under 1100px. It is a fixed 24px gutter now, so the panel keeps its own edge at every width I tried.',
    'While I was in there I gave the empty basket a state of its own rather than an empty panel with a total of zero.',
  ), 5, 6],
  ['human', 'answer', para(
    'Good catch on the empty state. Can the quantity stepper keep the row height it has when a line goes to two digits?',
  )],
  ['agent', 'reply', para(
    'It can: the stepper has a fixed width sized for three digits, so 1, 12 and 120 all leave the row exactly where it is.',
    'The screenshot has one of each so the alignment is visible without counting pixels.',
  ), 7],
  ['human', 'answer', para(
    'Nice. Now the prices: they are set in the markup as plain numbers, and a basket in GBP shows the euro sign anyway.',
    'Since the currency switcher is already someone else\'s request, please leave the picker alone and just take the symbol from the amount you are handed.',
  )],
  ['agent', 'reply', para(
    'The line renders whatever `checkout` reports, so a basket in GBP reads in GBP and the switcher stays out of this branch.',
    'Amounts are right-aligned on a tabular figure width, which keeps the column straight when one line runs to four digits.',
  ), 8, 9],
  ['human', 'answer', para(
    'The alignment is exactly it. What happens to the keyboard here: can I get from a quantity field to the checkout button without collecting every link on the page on the way?',
  )],
  ['agent', 'reply', para(
    'The panel comes after the list in the DOM as well as on screen, so tabbing runs line by line and then lands on checkout.',
    'The remove buttons sit after their own quantity field, which is the order somebody reading the row expects.',
    'Focus rings are drawn on the row rather than on the control alone, so the line you are editing is obvious at a glance.',
  ), 10],
  ['agent', 'reply', para(
    'Test pass: `test/basket.test.js` covers the summary, and the existing `test/cart.test.js` still passes untouched, which is the point of leaving the arithmetic where it was.',
    'The diff is `src/basket.js` (new), `test/basket.test.js` (new) and nothing else.',
  )],
  ['human', 'answer', para(
    'Good. One thing I want to see before we call it: a basket with a lot in it, since that is the case the totals panel exists for.',
  )],
  ['agent', 'reply', para(
    'Thirty lines, which is the most anyone has had in a basket here, at two widths.',
    'The panel stays put for the whole scroll and releases at the end of the column, and the list keeps its rhythm the whole way down.',
  ), 11, 12],
  ['human', 'answer', para(
    'That is the behaviour I wanted. The discount row reads well at thirty lines too.',
    'Last question and then I will stop: how does the page feel while the basket is still loading?',
  )],
  ['agent', 'reply', para(
    'The list holds its own height while the lines are on the way, so the panel does not jump once they land.',
    'Placeholders are drawn at the real row height rather than a thin bar, which is the same trick that keeps the totals in place.',
  ), 13, 14],
  ['human', 'answer', para(
    'Perfect. Wrap it up whenever you are ready.',
  )],
  ['agent', 'reply', para(
    'One more pass over the states nobody asks for: a line whose stock ran out while the basket sat open, and a basket where the discount covers the whole amount.',
    'Both are the panel doing its ordinary job, which is what I wanted to check rather than special-case.',
  ), 15, 16],
  ['human', 'answer', para(
    'Both look right. Ship it.',
  )],
  ['agent', 'submission', para(
    'The basket page now gives each line 76px, keeps the totals in their own sticky column beside the list, and spells the discount out as its own row above the total.',
    'The arithmetic is still `src/cart.js`; `src/basket.js` only names the lines and hands them over.',
    'Before and after, at the same basket and the same width:',
  ), 17, 18],
];

let at = now - 2.4e5 * 30;
for (const [author, kind, text, ...shots] of talk) {
  at += 2.4e5;
  const images = shots.map((n) => `![basket](${shot(n)})`).join('\n');
  message(scrolling, author, kind, images ? `${text}\n\n${images}\n` : text, at);
}

task({
  id: 'b2c3d4e5',
  title: 'Speed up the basket page',
  request_text: 'The basket re-renders on every keystroke in the quantity field.',
  lifecycle: 'WORKING', run_state: 'running', mergeability: 'UNKNOWN',
  tokens_used: 12907, cost_usd: 0.11,
});
message('b2c3d4e5', 'human', 'request', 'The basket re-renders on every keystroke in the quantity field.', now - 9e5);

task({
  id: 'c3d4e5f6',
  title: 'Add a currency switcher',
  request_text: 'Let the customer pick EUR, GBP or USD in the header.',
  lifecycle: 'QUEUED', run_state: 'idle', mergeability: 'UNKNOWN',
});
message('c3d4e5f6', 'human', 'request', 'Let the customer pick EUR, GBP or USD in the header.', now - 3e5);

task({
  id: 'd4e5f607',
  title: 'Retire the legacy coupon table',
  request_text: 'Nothing has written to `coupons_v1` since the migration.',
  lifecycle: 'MERGED', run_state: 'idle',
  adopted_branch: 'greenhouse/d4e5f607', adopted_sha: head, adopted_base_sha: git(repo, 'rev-parse', 'HEAD'),
  created_at: now - 1.7e8, updated_at: now - 1.6e8,
});

// ---- and the rest of an install: twenty projects, a thousand requests -------
// One project with five requests exercises the panes. It does not exercise the
// rail once it has more projects than fit, the request list at two hundred rows,
// the unread badge past the hundred it stops counting at, or a project with
// nothing in it at all — so the rest of the install is generated: nineteen more
// projects, each with a repository of its own so the Codebase tab, the revision
// picker and mergeability have something real to read per project, and requests
// spread over six months across the lifecycles an install accumulates.
//
// Deterministic — a seeded PRNG, no Math.random — so every boot of a revision
// seeds the same install and anything found in it can be found again.
const rand = (() => {
  let s = 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

// A project's repository: a few files and two commits, which is all the Codebase
// tab needs to draw a tree, `scc` to have something to count and the revision
// picker to have more than one revision to offer.
const projectRepo = (name) => {
  const dir = path.join(DEMO, name);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const g = (...args) => git(dir, ...args);
  g('config', 'user.email', 'dev@acme.example');
  g('config', 'user.name', 'Acme Developer');
  const put = (rel, body) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  };
  const module_ = name.replace(/[^a-z0-9]+/g, '_');
  put('README.md', `# ${name}\n\nOne of the twenty services this install is made of.\n`);
  put('src/index.js', `import { settings } from './config.js';\n\nexport function start(port = settings.port) {\n  return { name: '${name}', port };\n}\n`);
  put('src/config.js', `export const settings = {\n  port: ${between(3000, 9000)},\n  timeoutMs: ${between(200, 5000)},\n  retries: ${between(0, 5)},\n};\n`);
  put(`test/${module_}.test.js`, `import { start } from '../src/index.js';\n\ntest('${name} starts on its configured port', () => {\n  expect(start().name).toBe('${name}');\n});\n`);
  g('add', '-A');
  g('commit', '-qm', `${name}: the service skeleton`);
  put('src/health.js', `import { settings } from './config.js';\n\nexport function health() {\n  return { ok: true, timeoutMs: settings.timeoutMs };\n}\n`);
  g('add', '-A');
  g('commit', '-qm', `${name}: report health on its own endpoint`);
  return path.join(dir, '.git');
};

// One clone per project with a change committed on a branch, shared by every one
// of that project's requests that is awaiting review. The review reads the branch
// named after the request out of the request's own clone (taskReviewRefs), so
// each of them gets a `task/<id>` ref pointed at this one commit: they show the
// same diff, which is the price of every request in a list this long opening on a
// real one instead of an error where its workspace should be.
const reviewSpot = (repoDir, name) => {
  const workspace = path.join(STATE, 'tasks', `${name}-review`);
  const clone = path.join(workspace, 'repo');
  fs.mkdirSync(workspace, { recursive: true });
  execFileSync('git', ['clone', '-q', repoDir, clone]);
  git(clone, 'config', 'user.email', 'agent@greenhouse.local');
  git(clone, 'config', 'user.name', 'Greenhouse Agent');
  git(clone, 'checkout', '-qb', 'task/seed');
  const readme = path.join(clone, 'README.md');
  fs.writeFileSync(readme, `${fs.readFileSync(readme, 'utf8')}
## Retries

Every outbound call retries three times, with a delay that doubles each time and
a cap so a slow dependency can never hold a request open indefinitely.
`);
  fs.writeFileSync(path.join(clone, 'src/retry.js'), `const CAP_MS = 5_000;

// Wait a little longer each time, and never longer than the cap allows.
export function backoffMs(attempt) {
  return Math.min(CAP_MS, 100 * 2 ** attempt);
}

export async function withRetries(work, attempts = 3) {
  let last;
  for (let i = 0; i <= attempts; i++) {
    try {
      return await work(i);
    } catch (e) {
      last = e;
      await new Promise((done) => setTimeout(done, backoffMs(i)));
    }
  }
  throw last;
}
`);
  git(clone, 'add', '-A');
  git(clone, 'commit', '-qm', 'retry: back off between attempts, and cap the wait');
  return { workspace, clone, head: git(clone, 'rev-parse', 'HEAD') };
};

// How many requests each project carries. Three of them are past the two hundred
// the list has to stay quick at, one has none at all, and the rest fill in the
// long tail an install really has. acme-web's count is on top of the five written
// out by hand above.
const PROJECTS = [
  { name: 'acme-api', requests: 240, unread: 128 }, // more unread than the badge counts
  { name: 'design-system', requests: 212, unread: 6 },
  { name: 'edge-router', requests: 201, unread: 2 },
  { name: 'docs-site', requests: 0 }, // a project nobody has filed anything against
  { name: 'acme-mobile', requests: 64, unread: 3 },
  { name: 'billing-service', requests: 56, unread: 1 },
  { name: 'checkout-api', requests: 48, unread: 4 },
  { name: 'fulfilment', requests: 40 },
  { name: 'identity', requests: 32, unread: 2 },
  { name: 'inventory', requests: 26 },
  { name: 'ledger', requests: 20, unread: 1 },
  { name: 'notifications', requests: 16 },
  { name: 'pricing-engine', requests: 12, unread: 5 },
  { name: 'search-index', requests: 9 },
  { name: 'support-tools', requests: 7, unread: 1 },
  { name: 'telemetry', requests: 5 },
  { name: 'warehouse', requests: 3 },
  { name: 'growth-experiments', requests: 2 },
  { name: 'marketing-site', requests: 1, unread: 1 },
];

// What a generated request says. A verb, something to do it to and a reason,
// which is enough for a thousand titles that read like requests rather than like
// filler — and long enough, in the odd one, to be a title the row has to ellipse.
const VERBS = ['Fix', 'Speed up', 'Add', 'Rework', 'Simplify', 'Document', 'Retire',
  'Cache', 'Paginate', 'Rate-limit', 'Log', 'Validate', 'Batch', 'Debounce'];
const SUBJECTS = ['the basket page', 'the login flow', 'the search box', 'the order webhook',
  'the settings sheet', 'the export job', 'the address form', 'the price cache',
  'the audit trail', 'the retry loop', 'the session cookie', 'the image pipeline',
  'the invoice PDF', 'the stock counter', 'the refund path', 'the sitemap',
  'the health check', 'the feature flags', 'the CSV import', 'the email templates'];
const BECAUSE = ['it times out on large accounts', 'nobody can tell what it did',
  'it fires twice on a slow connection', 'the numbers disagree with the ledger',
  'it has been on the list for a year', 'support asks about it every week',
  'it falls over at the end of the month', 'the old one predates the rewrite',
  'it is the slowest thing on the page', 'it loses the last row every time'];

// The lifecycles an install accumulates, in the proportions it accumulates them:
// mostly finished work, a handful in flight, a few that were given up on. Each
// carries the columns that lifecycle really has — a MERGED request its adopted
// sha, a FAILED one its error, a CLARIFYING one the questions it is waiting on —
// so the rows exercise the panes rather than only the list.
const LIFECYCLES = [
  ...Array(26).fill('MERGED'),
  ...Array(9).fill('ADOPTED'),
  ...Array(8).fill('AWAITING_REVIEW'),
  ...Array(7).fill('ABANDONED'),
  ...Array(6).fill('CLARIFYING'),
  ...Array(5).fill('WORKING'),
  ...Array(2).fill('DRAFT'),
  ...Array(3).fill('QUEUED'),
  ...Array(3).fill('FAILED'),
];

const insertTask = (() => {
  const cols = ['id', 'title', 'request_text', 'base_branch', 'host_gitdir', 'project_id',
    'session_id', 'workspace_dir', 'lifecycle', 'run_state', 'is_waiting_on_user', 'phase',
    'mergeability', 'unread', 'paused', 'draft_saved', 'abandoned_from', 'error',
    'head_commit', 'pending_payload', 'adopted_branch', 'adopted_sha', 'adopted_base_sha',
    'tokens_used', 'cache_read_tokens', 'context_tokens', 'cost_usd', 'created_at', 'updated_at'];
  const stmt = db.prepare(
    `INSERT INTO task (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
  );
  return (row) => stmt.run(...cols.map((c) => row[c] ?? null));
})();
const insertMessage = db.prepare(
  `INSERT INTO message (id,task_id,author,kind,body,created_at) VALUES (?,?,?,?,?,?)`,
);

const mainSha = git(repo, 'rev-parse', 'HEAD');
let serial = 0x10000000; // ids that look like the eight hex characters a real one is
const DAY = 8.64e7;

// One generated request, in the shape its lifecycle really has.
const generate = (project, gitdir, review, ageDays, unread) => {
  const id = (serial++).toString(16);
  const lifecycle = pick(LIFECYCLES);
  const title = `${pick(VERBS)} ${pick(SUBJECTS)}`;
  const text = `${title}: ${pick(BECAUSE)}.`;
  const created = now - ageDays * DAY - between(0, 20) * 3.6e6;
  const finished = ['MERGED', 'ADOPTED', 'ABANDONED'].includes(lifecycle);
  const row = {
    id,
    title: lifecycle === 'DRAFT' && rand() < 0.3 ? '' : title,
    request_text: text,
    base_branch: 'main',
    host_gitdir: gitdir,
    project_id: project,
    session_id: `s-${id}`,
    // A request awaiting review borrows its project's review clone, which is
    // where its `task/<id>` branch is about to be created; every other lifecycle
    // either never had a workspace or has had it destroyed.
    workspace_dir: lifecycle === 'AWAITING_REVIEW' ? review.workspace : path.join(STATE, 'tasks', id),
    lifecycle,
    run_state: lifecycle === 'WORKING' ? 'running' : 'idle',
    is_waiting_on_user: lifecycle === 'CLARIFYING' ? 1 : 0,
    mergeability: lifecycle === 'AWAITING_REVIEW' ? (rand() < 0.2 ? 'CONFLICTS' : 'CLEAN') : 'UNKNOWN',
    unread: unread ? 1 : 0,
    paused: lifecycle === 'WORKING' && rand() < 0.15 ? 1 : 0,
    draft_saved: lifecycle === 'DRAFT' ? 1 : 0,
    abandoned_from: lifecycle === 'ABANDONED' ? pick(['WORKING', 'AWAITING_REVIEW', 'CLARIFYING']) : null,
    error: lifecycle === 'FAILED'
      ? pick(['the agent stopped without submitting', 'container exited during the turn',
          'the rebase left conflicts the agent could not resolve'])
      : null,
    tokens_used: finished || lifecycle === 'AWAITING_REVIEW' ? between(8_000, 480_000) : between(0, 60_000),
    cache_read_tokens: between(0, 2_000_000),
    context_tokens: lifecycle === 'WORKING' ? between(20_000, 160_000) : 0,
    cost_usd: Number((rand() * 3).toFixed(2)),
    created_at: created,
    updated_at: created + between(1, 6) * 3.6e6,
  };
  if (lifecycle === 'AWAITING_REVIEW') {
    row.head_commit = review.head;
    review.ids.push(id);
  }
  if (lifecycle === 'MERGED' || lifecycle === 'ADOPTED') {
    row.adopted_branch = `greenhouse/${id}`;
    row.adopted_sha = mainSha;
    row.adopted_base_sha = mainSha;
  }
  if (lifecycle === 'CLARIFYING') {
    row.pending_payload = JSON.stringify({
      questions: [{ id: 'q1', text: `Should this cover ${pick(SUBJECTS)} as well, or only what the request names?` }],
      context: 'Two ways to read the request, and they lead to different diffs.',
    });
  }
  insertTask(row);
  const mid = () => `m${(serial++).toString(16)}`;
  insertMessage.run(mid(), id, 'human', 'request', text, created);
  if (lifecycle === 'CLARIFYING') {
    insertMessage.run(mid(), id, 'agent', 'questions',
      JSON.parse(row.pending_payload).questions[0].text, created + 6e5);
  } else if (finished || lifecycle === 'AWAITING_REVIEW') {
    insertMessage.run(mid(), id, 'agent', 'submission',
      `Done: ${text.slice(0, 1).toLowerCase()}${text.slice(1, -1)}, and the existing tests still pass.`,
      row.updated_at);
  }
  return row;
};

// Every `task/<id>` branch a generated review row needs, written into its
// project's review clone in one pass rather than one `git branch` per request.
const pointBranchesAt = (review) => {
  if (!review.ids.length) return;
  execFileSync('git', ['-C', review.clone, 'update-ref', '--stdin'], {
    input: review.ids.map((id) => `create refs/heads/task/${id} ${review.head}\n`).join(''),
  });
};

db.exec('BEGIN');
// acme-web's own long tail, under the five hand-written requests above.
const acmeReview = { ...reviewSpot(repo, 'acme-web'), ids: [] };
for (let i = 0; i < 60; i++) {
  generate(projectId, path.join(repo, '.git'), acmeReview, 3 + i * 3, i % 17 === 0);
}
let order = 1;
const reviews = [acmeReview];
for (const spec of PROJECTS) {
  const gitdir = projectRepo(spec.name);
  const review = { ...reviewSpot(path.dirname(gitdir), spec.name), ids: [] };
  reviews.push(review);
  const id = `p${String(order).padStart(2, '0')}demo`;
  db.prepare(
    `INSERT INTO project (id,name,host_gitdir,last_used_branch,context_dirs,request_query_enabled,sort_order,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(id, spec.name, gitdir, 'main', '[]', 1, order, now - 200 * DAY, now - between(0, 40) * DAY);
  // Newest first, so the ages fan out from today the way a real list does.
  for (let i = 0; i < spec.requests; i++) {
    generate(id, gitdir, review, 1 + i * (180 / Math.max(1, spec.requests)), i < (spec.unread ?? 0));
  }
  order++;
}
db.exec('COMMIT');
for (const review of reviews) pointBranchesAt(review);

// `editorCommand` is set because this image has an editor to name (gedit, on the
// GNOME session start.sh brings up), so "Open in editor" on a file header opens
// a real window here. Clearing the field in Configuration → Code review is worth
// trying too: the file then goes to the desktop's own handler for its type,
// which the image points at gedit as well.
fs.writeFileSync(
  path.join(STATE, 'settings.json'),
  JSON.stringify(
    { maxConcurrent: 2, theme: 'blue', mode: 'dark', editorCommand: 'gedit {file}' },
    null,
    2,
  ),
);

const counted = (sql) => db.prepare(sql).get().n;
console.log(
  `[seed] ${os.hostname()}: ${counted('SELECT count(*) n FROM project')} projects, ` +
    `${counted('SELECT count(*) n FROM task')} requests, ` +
    `${counted('SELECT count(*) n FROM message')} messages, ` +
    `${counted('SELECT count(*) n FROM thread WHERE submitted=0')} pending review comments, ` +
    `review head ${head.slice(0, 8)}, ${fs.readdirSync(attachments).filter((f) => f.endsWith('.png')).length} screenshots`,
);
