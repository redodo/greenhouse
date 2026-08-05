// Seeds a throwaway ~/.greenhouse for scripts/screenshot-media.sh: a real
// orchestrator SQLite DB (same openDb/migrations the server uses) holding one
// submitted request whose conversation carries an audio/video attachment of each
// supported type, plus the clips themselves in the attachments store the
// `attachment:` protocol serves from.
//
// It seeds the REAL store and the REAL DB rather than stubbing `window.api`
// because the whole point of this capture is the leg a component harness can't
// reach: the main process serving `attachment://media/<uuid>.<ext>` off disk with
// a media MIME, under the renderer's own CSP, into a `<video>`/`<audio>` the
// production Markdown renderer emitted (mcp-contract.md §7 "Audio & video").
//
// The clips are generated with ffmpeg (lavfi test sources — no fixture bytes
// checked in, nothing downloaded): a VP9+Opus webm, a PCM wav and an MP3, which
// is one of each type Greenhouse accepts.
//
// Usage: node scripts/screenshot-media-seed.mjs <homeDir>   (writes <homeDir>/.greenhouse)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb } from '../../orchestrator/src/db.js';

const home = process.argv[2];
if (!home) {
  console.error('usage: node scripts/screenshot-media-seed.mjs <homeDir>');
  process.exit(1);
}
const dir = path.join(home, '.greenhouse');
const attachments = path.join(dir, 'attachments');
fs.mkdirSync(attachments, { recursive: true });

const REPO = path.resolve(import.meta.dirname, '..', '..');
// Fixed, uuid-shaped names (no Math.random: two runs seed identical state, and
// the store only serves `<uuid>.<ext>` — see main/attachment-store.ts).
const CLIPS = {
  webm: 'b41d0a7e-0000-4000-8000-000000000001.webm',
  wav: 'b41d0a7e-0000-4000-8000-000000000002.wav',
  mp3: 'b41d0a7e-0000-4000-8000-000000000003.mp3',
};

const ffmpeg = (args) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });

// A moving picture with a real soundtrack, so the player has something to show
// AND something to decode; deliberately small and short (the capture waits for it
// to load).
ffmpeg([
  '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
  '-t', '6',
  '-c:v', 'libvpx-vp9', '-b:v', '350k', '-deadline', 'realtime', '-cpu-used', '8',
  '-c:a', 'libopus', '-b:a', '48k', '-shortest',
  path.join(attachments, CLIPS.webm),
]);
ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=9', path.join(attachments, CLIPS.wav)]);
ffmpeg([
  '-f', 'lavfi', '-i', 'sine=frequency=300:duration=23',
  '-c:a', 'libmp3lame', '-b:a', '128k',
  path.join(attachments, CLIPS.mp3),
]);

const dbPath = path.join(dir, 'orchestrator.db');
fs.rmSync(dbPath, { force: true });
const db = openDb(dbPath);

const now = Date.parse('2026-08-05T10:00:00Z');
const TASK = 'task-media';
db.prepare(
  `INSERT INTO project (id, name, host_gitdir, last_used_branch, created_at, updated_at, sort_order,
                        last_selected_task_id)
   VALUES ('proj-media', 'Greenhouse', ?, 'main', ?, ?, 0, ?)`,
).run(path.join(REPO, '.git'), now - 86400_000, now, TASK);

db.prepare(
  `INSERT INTO task (id, title, request_text, base_branch, host_gitdir, project_id, session_id,
                     workspace_dir, lifecycle, run_state, created_at, updated_at, tokens_used,
                     cost_usd, draft_saved, mergeability, head_commit)
   VALUES (?, ?, ?, 'main', ?, 'proj-media', 'sess-media', ?, 'AWAITING_REVIEW', 'idle', ?, ?,
           148000, 2.4, 0, 'CLEAN', 'deadbeef')`,
).run(
  TASK,
  'audio/webm share support',
  'Allow the agent to share a video (webm) or audio file (mp3, wave) with the user. ' +
    'Audio and video should be directly playable from the message using a player.',
  path.join(REPO, '.git'),
  path.join(dir, 'tasks', TASK),
  now - 3600_000,
  now,
);

// The conversation this capture is of: one agent message carrying a clip of each
// supported type, in both reference forms (the image form for the video, the link
// form for the two audio files) — what the renderer has to turn into players.
const messages = [
  [
    'human',
    'review',
    'Allow the agent to share a video (webm) or audio file (mp3, wave) with the user. ' +
      'Audio and video should be directly playable from the message using a player.',
  ],
  [
    'agent',
    'submission',
    'Clips now ride along like screenshots do, and play where they are written. ' +
      'Three fixture clips, one of each accepted type — the video is referenced in the ' +
      'image form, the two audio files in the link form:\n\n' +
      `![testsrc2, 6s of VP9 + Opus](attachment://media/${CLIPS.webm})\n\n` +
      `[sine-sweep.wav](attachment://media/${CLIPS.wav})\n\n` +
      `[tone-300hz.mp3](attachment://media/${CLIPS.mp3})\n\n` +
      'A file that is not audio or video still renders as the inert chip it always ' +
      'did: [counts.json](attachment://file/b41d0a7e-0000-4000-8000-000000000009.json)',
  ],
];
messages.forEach(([author, kind, body], i) => {
  db.prepare(
    `INSERT INTO message (id, task_id, author, kind, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(`msg-${i}`, TASK, author, kind, body, now - (messages.length - i) * 60_000);
});

fs.writeFileSync(
  path.join(dir, 'settings.json'),
  JSON.stringify({
    lastProjectId: 'proj-media',
    lastProjectPage: 'requests',
    theme: 'blue',
    mode: 'dark',
  }),
);
db.close();
for (const name of Object.values(CLIPS)) {
  const kb = (fs.statSync(path.join(attachments, name)).size / 1024).toFixed(0);
  console.error(`seeded ${name} (${kb} KB)`);
}
