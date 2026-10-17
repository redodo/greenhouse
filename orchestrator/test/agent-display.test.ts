// The agent display (Configuration → Agent settings, settings.agentDisplay):
// the capture's stdout lines become frames, the video recording's stdout, a
// fragmented MP4, is split into its init segment and keyframe-tagged
// fragments, each capture is stopped by closing its stdin (killing the podman
// client alone leaves the script running in the container), the Orchestrator
// keeps the last frame and what a video player that opens mid-stream needs,
// records video only while someone says they are watching, and the prompt
// names the display only when the setting is on.
//
// Run with:  node --experimental-test-module-mocks --test
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// An ISO BMFF box: a 32-bit size, a four-character type, and the payload.
const box = (type: string, ...payload: Buffer[]): Buffer => {
  const body = Buffer.concat(payload);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};
const u32 = (...ns: number[]): Buffer => {
  const b = Buffer.alloc(4 * ns.length);
  ns.forEach((n, i) => b.writeUInt32BE(n >>> 0, 4 * i));
  return b;
};
const SYNC = 0x02000000;
const NON_SYNC = 0x01010000;
// A `moof` as ffmpeg writes one: the video track's traf, whose `tfhd` has
// default sample flags (0x20) saying "not a keyframe", and whose `trun` (data
// offset 0x1, sample size 0x200) overrides the first sample's flags (0x4) only
// in a fragment that starts with a keyframe; then the audio track's traf.
const moof = (keyframe: boolean): Buffer =>
  box('moof',
    box('mfhd', u32(0, 1)),
    box('traf',
      box('tfhd', u32(0x20038, 1, 40, 100, NON_SYNC)),
      keyframe ? box('trun', u32(0x205, 1, 120, SYNC, 100)) : box('trun', u32(0x201, 1, 120, 100))),
    box('traf', box('tfhd', u32(0x20038, 2, 960, 50, 0)), box('trun', u32(0x201, 1, 220, 50))));
const HEADER = Buffer.concat([box('ftyp', Buffer.from('isom')), box('moov', Buffer.from('tracks'))]);
const KEY = Buffer.concat([moof(true), box('mdat', Buffer.from('key'))]);
const DELTA = Buffer.concat([moof(false), box('mdat', Buffer.from('delta'))]);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-agent-display-test-'));
const stdinClosed = path.join(dir, 'stdin-closed');
const framesClosed = `${stdinClosed}-frames`;
const videoClosed = `${stdinClosed}-video`;
const stream = path.join(dir, 'stream.mp4');
fs.writeFileSync(stream, Buffer.concat([HEADER, KEY, DELTA, box('mfra')]));
// Stands in for `podman exec -i <container> python3 -c <script>`: for the video
// script (the only one that runs x11grab) the stream, and for the frame
// capture one frame then a blank screen; then it waits for stdin to close and
// records that it did, in a file per kind of script.
const shim = path.join(dir, 'podman');
fs.writeFileSync(
  shim,
  `#!/bin/sh\ncase "$*" in *x11grab*) cat '${stream}'; kind=video ;; *) printf 'QUJD\\n\\n'; kind=frames ;; esac\ncat >/dev/null\ntouch '${stdinClosed}'-$kind\n`,
  { mode: 0o755 },
);
// Read once, when podman.ts is first imported, so it has to be set before any
// module that imports it is loaded.
process.env.GREENHOUSE_PODMAN = shim;
const { captureAgentDisplay, captureDisplayVideo, Mp4Fragmenter, startsWithKeyframe } = await import('../src/agent-display.ts');
const { buildPrompt } = await import('../src/prompts.ts');
const { Orchestrator } = await import('../src/orchestrator.ts');

const flat = (s: string) => s.replace(/\s+/g, ' ');

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const open = async () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  return Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
};

test('each line is a frame, an empty line is a blank screen, and stopping closes stdin', async () => {
  fs.rmSync(framesClosed, { force: true });
  const frames: (string | null)[] = [];
  const stop = captureAgentDisplay('greenhouse-t1', (f) => frames.push(f));
  await until(() => frames.length === 2, 'two frames');
  assert.deepEqual(frames, ['data:image/jpeg;base64,QUJD', null]);
  assert.equal(fs.existsSync(framesClosed), false);
  stop();
  await until(() => fs.existsSync(framesClosed), 'the capture to see EOF');
});

test('the Orchestrator emits each frame, keeps the last one, and clears it when the turn ends', async () => {
  const orch = await open();
  const events: unknown[] = [];
  orch.on('task:display', (e) => events.push(e));

  orch.startDisplayCapture('t1', 'greenhouse-t1');
  await until(() => events.length === 2, 'two events');
  assert.deepEqual(events, [
    { taskId: 't1', frame: 'data:image/jpeg;base64,QUJD' },
    { taskId: 't1', frame: null },
  ]);
  // The screen went blank, so there is no frame to seed a new window with.
  assert.equal(orch.displayFrame('t1'), null);

  orch.displayCaptures.get('t1')!.frame = 'data:image/jpeg;base64,REVG';
  assert.equal(orch.displayFrame('t1'), 'data:image/jpeg;base64,REVG');
  orch.stopDisplayCapture('t1');
  assert.equal(orch.displayFrame('t1'), null);
  // A tile that was showing a frame is told the turn is over.
  assert.deepEqual(events.at(-1), { taskId: 't1', frame: null });
});

test('the stream splits into the init segment and keyframe-tagged fragments however it arrives', () => {
  for (const step of [1, 7, 1000]) {
    const headers: Buffer[] = [];
    const fragments: [Buffer, boolean][] = [];
    const split = new Mp4Fragmenter((h) => headers.push(h), (f, k) => fragments.push([f, k]));
    const all = fs.readFileSync(stream);
    for (let at = 0; at < all.length; at += step) split.push(all.subarray(at, at + step));
    assert.deepEqual(headers, [HEADER], `in ${step}-byte chunks`);
    assert.deepEqual(fragments, [[KEY, true], [DELTA, false]], `in ${step}-byte chunks`);
  }
});

test('a keyframe is read from first-sample flags, per-sample flags or the tfhd defaults', () => {
  const withSampleFlags = (flags: number) =>
    box('moof', box('traf', box('tfhd', u32(0x20000, 1)), box('trun', u32(0x701, 1, 120, 40, 100, flags))));
  assert.equal(startsWithKeyframe(withSampleFlags(SYNC)), true);
  assert.equal(startsWithKeyframe(withSampleFlags(NON_SYNC)), false);
  const withDefaults = (flags: number) =>
    box('moof', box('traf', box('tfhd', u32(0x20020, 1, flags)), box('trun', u32(0x1, 1, 120))));
  assert.equal(startsWithKeyframe(withDefaults(SYNC)), true);
  assert.equal(startsWithKeyframe(withDefaults(NON_SYNC)), false);
  assert.equal(startsWithKeyframe(moof(true)), true);
  assert.equal(startsWithKeyframe(moof(false)), false);
});

test('the video recording reports its stream, and stopping closes stdin', async () => {
  fs.rmSync(videoClosed, { force: true });
  const headers: Buffer[] = [];
  const fragments: boolean[] = [];
  const stop = captureDisplayVideo('greenhouse-t1', (h) => headers.push(h), (_, k) => fragments.push(k));
  await until(() => fragments.length === 2, 'the stream');
  assert.deepEqual(headers, [HEADER]);
  assert.deepEqual(fragments, [true, false]);
  assert.equal(fs.existsSync(videoClosed), false);
  stop();
  await until(() => fs.existsSync(videoClosed), 'the recording to see EOF');
});

test('the Orchestrator records video only while watched, and keeps what a late player needs', async () => {
  const orch = await open();
  const video: { taskId: string; stream: number; seq: number; data: string; keyframe: boolean }[] = [];
  orch.on('task:display_video', (e) => video.push(e));
  // No turn is running, so there is nothing to watch.
  assert.equal(orch.watchDisplayVideo('t1'), false);

  orch.startDisplayCapture('t1', 'greenhouse-t1');
  assert.deepEqual(orch.displayVideo('t1'), { stream: 0, header: null, fragments: [] });
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  try {
    assert.equal(orch.watchDisplayVideo('t1'), true);
    await until(() => video.length === 2, 'the stream');
    const b64 = (b: Buffer) => b.toString('base64');
    assert.deepEqual(video.map((v) => [v.seq, v.data, v.keyframe]), [[1, b64(KEY), true], [2, b64(DELTA), false]]);
    const first = video[0].stream;
    assert.deepEqual(orch.displayVideo('t1'), {
      stream: first,
      header: b64(HEADER),
      fragments: [{ seq: 1, data: b64(KEY) }, { seq: 2, data: b64(DELTA) }],
    });

    // Watching again within the lease keeps the same recording going.
    mock.timers.tick(4000);
    orch.watchDisplayVideo('t1');
    mock.timers.tick(4000);
    assert.equal(orch.displayVideo('t1').stream, first);
    // Nobody has said so for longer than the lease: the recording stops.
    mock.timers.tick(4000);
    assert.deepEqual(orch.displayVideo('t1'), { stream: 0, header: null, fragments: [] });

    // Watching later starts a new recording, numbered apart from the last.
    orch.watchDisplayVideo('t1');
    await until(() => video.length === 4, 'the second stream');
    assert.ok(video[2].stream > first);
    assert.equal(video[2].seq, 1);
  } finally {
    mock.timers.reset();
  }
  // The end of the turn ends the recording with it.
  orch.stopDisplayCapture('t1');
  assert.deepEqual(orch.displayVideo('t1'), { stream: 0, header: null, fragments: [] });
  assert.equal(orch.watchDisplayVideo('t1'), false);
});

test('the prompt names the display only when the setting is on', () => {
  const task = { id: 'disp0001', base_branch: 'main', title: 't', request_text: 'r' };
  const on = flat(buildPrompt('initial', task, { agentDisplay: true }));
  const off = flat(buildPrompt('initial', task, {}));
  assert.match(on, /A virtual display is running in this container at `DISPLAY=:99` \(1280x800\)/);
  assert.match(on, /headless: false/);
  assert.match(on, /ignoreDefaultArgs: \['--mute-audio'\]/);
  assert.doesNotMatch(off, /DISPLAY=/);
  assert.doesNotMatch(on, /GNOME desktop/);
});

test('the prompt describes the desktop only with both settings on', () => {
  const task = { id: 'disp0002', base_branch: 'main', title: 't', request_text: 'r' };
  const both = flat(buildPrompt('initial', task, { agentDisplay: true, agentDesktop: true }));
  const desktopOnly = flat(buildPrompt('initial', task, { agentDesktop: true }));
  assert.match(both, /The display runs a GNOME desktop with Chromium and Firefox installed/);
  assert.match(both, /DBUS_SESSION_BUS_ADDRESS=unix:path=\/tmp\/greenhouse-desktop\/bus/);
  assert.doesNotMatch(desktopOnly, /GNOME desktop/);
});

test('the capture asks for the desktop by an argument after the script', async () => {
  const argsFile = path.join(dir, 'args');
  const prev = fs.readFileSync(shim, 'utf8');
  fs.writeFileSync(shim, `#!/bin/sh\necho "$1 $2 $3 $4 $5 \${7:-none}" > '${argsFile}'\ncat >/dev/null\n`, { mode: 0o755 });
  try {
    for (const [desktop, expected] of [[true, 'desktop'], [false, 'none']] as const) {
      fs.rmSync(argsFile, { force: true });
      const stop = captureAgentDisplay('greenhouse-t2', () => {}, { desktop });
      await until(() => fs.existsSync(argsFile) && fs.readFileSync(argsFile, 'utf8').endsWith('\n'), 'the exec');
      assert.equal(fs.readFileSync(argsFile, 'utf8').trim(), `exec -i greenhouse-t2 python3 -c ${expected}`);
      stop();
    }
  } finally {
    fs.writeFileSync(shim, prev, { mode: 0o755 });
  }
});
