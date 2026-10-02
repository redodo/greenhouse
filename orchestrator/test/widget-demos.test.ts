// Widget demos (design/widget-demos-spike.md, and design/widget-attachment-spike.md
// for why they are a Markdown attachment rather than a tool call), both legs:
// the in-container pre-validation of a bundle reference, and the host-side
// copy-out that turns it into an `attachment://widget/` URL the review frames
// where the agent wrote it.
//
// A widget is the one attachment that gets *executed* rather than displayed, so
// what's checked here is mostly the narrowing: one `.html` file behind a scheme
// the agent writes, its own bucket, its own (smaller) ceiling, and a height the
// host clamps rather than trusts.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractAttachments, widgetHeight } from '../src/attachments.ts';

const SRC = new URL('../sandbox/mcp-server/server.js', import.meta.url).pathname;
let root: string;
let serverJs: string;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-widget-test-'));
  serverJs = path.join(root, 'server.js');
  fs.copyFileSync(SRC, serverJs);
  fs.mkdirSync(path.join(root, 'repo', '.agent'), { recursive: true });
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const signalFile = () => path.join(root, 'repo', '.agent', 'signals.jsonl');

function rpc(method: string, params: unknown) {
  return new Promise<any>((resolve, reject) => {
    const p = spawn('node', [serverJs], {
      env: { ...process.env, SIGNAL_FILE: signalFile(), TASK_ID: 'task1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buf = '';
    p.stdout!.on('data', (d: Buffer) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop()!;
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.id !== 1) continue;
        p.kill();
        resolve(msg.error ? { error: msg.error } : { result: msg.result });
      }
    });
    p.on('error', reject);
    p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
  });
}

const callTool = (name: string, args: Record<string, unknown>) => rpc('tools/call', { name, arguments: args });
const submit = (reply: string) =>
  callTool('submit_for_review', { base_branch: 'main', reason: 'initial', reply });
const BUNDLE = '<!doctype html><body><script>document.title="hi"</script>';

test('a bundle attached mid-sentence validates, wherever it sits in the container', async () => {
  fs.rmSync(signalFile(), { force: true });
  const bundle = path.join(root, 'widget.html');
  fs.writeFileSync(bundle, BUNDLE);

  // The whole point of the form: prose, then the demo, then more prose.
  const reply = `Try it: ![Sound palette](widget:${bundle}?height=380) and note the third row.`;
  const ok = await submit(reply);
  assert.ok(!ok.error, ok.error && ok.error.message);

  // The reference travels in the reply itself — there is no widget signal, and
  // no field of its own for it to ride in.
  const signal = JSON.parse(fs.readFileSync(signalFile(), 'utf8').trim().split('\n').pop()!);
  assert.equal(signal.type, 'submit_for_review');
  assert.equal(signal.payload.reply, reply);

  // The height is optional, and the empty-authority spelling names the same
  // file: `widget:/tmp/x.html` and `widget:///tmp/x.html` both parse to the path
  // `/tmp/x.html`, exactly as `file:` does.
  assert.ok(!(await submit(`![P](widget:${bundle})`)).error);
  assert.ok(!(await submit(`![P](widget://${bundle})`)).error);
  assert.ok(!(await submit(`![P](widget:${bundle}?height=)`)).error);
});

// The reference is parsed as the URI it is, not by cutting the string at the
// first `?`, which is what keeps one spelling meaning one thing. The case worth
// a test is the one a URI parser and a naive split disagree about.
test('a reference with an authority is refused, not quietly re-read as a path', async () => {
  const bundle = path.join(root, 'widget.html');
  fs.writeFileSync(bundle, BUNDLE);

  // `widget://tmp/widget.html` really means the host `tmp` and the path
  // `/widget.html`. Guessing that the agent meant `/tmp/widget.html` would make
  // `widget://` a spelling with two meanings, so it says what is wrong instead.
  const authority = await submit('![P](widget://tmp/widget.html)');
  assert.match(authority.error.message, /reads "tmp" as a host name/);
  assert.match(authority.error.message, /widget:\/tmp\/widget\.html/); // the fix, spelled out

  // A `#fragment` belongs to the reference, not to the filename: cutting the
  // string would look for a file called `widget.html#frag`.
  const frag = await submit(`![P](widget:${bundle}#frag)`);
  assert.ok(!frag.error, frag.error && frag.error.message);
});

test('the mistakes this form invites are refused in-turn, and named', async () => {
  const bundle = path.join(root, 'widget.html');

  const missing = await submit(`![P](widget:${path.join(root, 'gone.html')})`);
  assert.match(missing.error.message, /widget bundle not found/);

  const relative = await submit('![P](widget:dist/widget.html)');
  assert.match(relative.error.message, /must be absolute/);

  // The two shapes a build actually produces: a directory, and a bare JS bundle.
  // Neither can be framed on its own, and the error says what to do instead.
  const dir = await submit(`![P](widget:${path.join(root, 'dist')})`);
  assert.match(dir.error.message, /single \.html file/);
  const js = await submit(`![P](widget:${path.join(root, 'widget.bundle.js')})`);
  assert.match(js.error.message, /single \.html file/);

  // A height that is not a number, rather than one out of range: the range is
  // the host's to clamp, but "tall" can only be a mistake.
  const height = await submit(`![P](widget:${bundle}?height=tall)`);
  assert.match(height.error.message, /not a number of CSS pixels/);

  // Written as a *link*, which would otherwise pass every check and reach the
  // human as literal Markdown source — worse than an error.
  const asLink = await submit(`[P](widget:${bundle})`);
  assert.match(asLink.error.message, /shown rather than handed over/);
});

// The guess the mechanism invites now that the scheme is required: writing the
// bundle as a plain image, the way every other artifact is written. It cannot
// work (`.html` alone does not say what to do with the file), so the error says
// what the agent almost certainly meant rather than listing the image types.
test('a bundle attached without its scheme is pointed at the scheme', async () => {
  const bundle = path.join(root, 'widget.html');
  for (const src of [bundle, path.join(root, 'widget.htm')]) {
    const r = await submit(`Here it is: ![Sound palette](${src}), and a word after it.`);
    assert.match(r.error.message, /widget:/);
    assert.doesNotMatch(r.error.message, /unsupported image type/);
  }
  // Linked rather than shown, which no other check catches: the reply would
  // reach the human with a dead link where the widget should be.
  const linked = await submit(`[widget.html](${bundle}) is the widget.`);
  assert.match(linked.error.message, /widget:/);
  // An http(s) page is still an ordinary link.
  const page = await submit('[the spec](https://example.test/spec.html)');
  assert.ok(!page.error, page.error && page.error.message);
  // The types that really are images still answer the way they did.
  const bmp = await submit(`![shot](${path.join(root, 'shot.bmp')})`);
  assert.match(bmp.error.message, /unsupported image type/);
});

test('a bundle over the widget ceiling is refused, well under the attachment one', async () => {
  const big = path.join(root, 'big.html');
  // 3 MB: fine as a screenshot (15 MB), too big to parse and run on render.
  fs.writeFileSync(big, Buffer.alloc(3 * 1024 * 1024, 'x'));
  const r = await submit(`![P](widget:${big})`);
  assert.match(r.error.message, /widget bundle too large/);
  assert.match(r.error.message, /2 MB/);
});

test('every attaching field tells the agent the box it has to lay out for', async () => {
  const { result } = await rpc('tools/list', {});
  // The tool is gone: there is one way to attach a widget now, and it is the
  // same Markdown image every other artifact uses.
  assert.equal(result.tools.find((t: { name: string; }) => t.name === 'serve_widget'), undefined);

  const mechanics = result.tools.find((t: { name: string; }) => t.name === 'submit_for_review').description;
  // The syntax, since it is the one an agent has to write rather than read.
  assert.match(mechanics, /widget:\/tmp\/widget\.html/);
  // The size is the thing an agent needs *before* it lays anything out, so it
  // belongs in the tool's own description rather than only in a doc it may not
  // read — and the range in the same breath, since an agent that only reads the
  // headline would otherwise take the default for a law.
  assert.match(mechanics, /about 828 CSS pixels wide/);
  assert.match(mechanics, /300 tall unless you ask otherwise/);
  assert.match(mechanics, /180-420/);
  assert.match(mechanics, /never fullscreened and cannot ask to be/);
  assert.match(mechanics, /NO network/);
  // Every free-text field names widget demos among what attaches and points at
  // that note, so a widget can still be attached from a mid-review reply as
  // readily as from a submission.
  for (const name of ['ask_human', 'reply_to_comment', 'answer_side_question']) {
    const tool = result.tools.find((t: { name: string; }) => t.name === name);
    const field = Object.values<any>(tool.inputSchema.properties).find(
      (p) => typeof p.description === 'string' && /widget demos/.test(p.description)
        && p.description.includes('`submit_for_review` tool'),
    );
    assert.ok(field, `${name} has no field that mentions the widget form`);
  }
});

test('the copy-out reads the reference as a URI, fragment and escapes included', () => {
  const attachmentsDir = path.join(root, 'store3');
  const copied: string[] = [];
  const ctx = {
    container: 'task-1',
    attachmentsDir,
    copyOut: (_c: string, from: string, dest: string) => {
      copied.push(from);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, BUNDLE);
    },
  };
  extractAttachments('![P](widget:/tmp/sound%20palette.html#top?height=200)', ctx);
  // The escape decoded, and neither the fragment nor the query in the filename.
  assert.deepEqual(copied, ['/tmp/sound palette.html']);
  // An authority never reaches podman cp: it is refused in-container, and this
  // is the belt to that.
  const out = extractAttachments('![P](widget://tmp/x.html)', ctx);
  assert.match(out, /\(attachment error: not a usable widget reference/);
});

test('the copy-out stores a bundle in its own widget bucket, height and all', () => {
  const attachmentsDir = path.join(root, 'store');
  const copied: string[] = [];
  const ctx = {
    container: 'task-1',
    attachmentsDir,
    copyOut: (_c: string, from: string, dest: string) => {
      copied.push(from);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, BUNDLE);
    },
  };
  const out = extractAttachments('Try it: ![Palette](widget:/tmp/widget.html?height=380) then.', ctx);
  assert.deepEqual(copied, ['/tmp/widget.html']);
  const m = /!\[Palette\]\((attachment:\/\/widget\/[0-9a-f-]+\.html\?height=380)\)/.exec(out);
  assert.ok(m, out);
  // The sentence around it is untouched.
  assert.match(out, /^Try it: /);
  assert.match(out, / then\.$/);
  const name = path.basename(m[1].split('?')[0]);
  assert.equal(fs.readFileSync(path.join(attachmentsDir, name), 'utf8'), BUNDLE);
});

test('a bundle that cannot be copied out leaves an error, not a dead container path', () => {
  const out = extractAttachments('Try it: ![P](widget:/tmp/widget.html)', {
    container: 'task-1',
    attachmentsDir: path.join(root, 'store2'),
    copyOut: () => {
      throw new Error('no such file in container');
    },
  });
  assert.match(out, /\(attachment error: could not read the widget bundle/);
  assert.doesNotMatch(out, /widget:/);
});

// The frame lives in a conversation card, so the height an agent asks for is
// clamped rather than trusted — a widget that asked for 4000px would turn the
// timeline into a scroll trap. Clamped host-side, at rewrite time, so the
// renderer can read the stored URL at face value.
test('the host clamps the height, and reads silence as the default', () => {
  assert.equal(widgetHeight('380'), 380);
  assert.equal(widgetHeight('4000'), 420);
  assert.equal(widgetHeight('10'), 180);
  assert.equal(widgetHeight('300.4'), 300);
  // Nothing said is the default, not zero: `Number('')` is 0, which would
  // otherwise clamp every silent reference to the minimum.
  assert.equal(widgetHeight(null), 300);
  assert.equal(widgetHeight(''), 300);
  assert.equal(widgetHeight('tall'), 300);
});
