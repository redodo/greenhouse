// The in-container MCP server's image pre-validation (design/mcp-contract.md §7),
// specifically the vector case: an SVG is a first-class attachment type and an
// agent that already has one must not feel pushed to rasterize it. Three halves
// are checked here — the validator accepts a real `.svg`, every free-text
// field that takes an image says `svg` is supported and that rasterizing is
// wrong (the descriptions used to show `.png` only, and agents duly rendered
// SVGs through a browser to screenshot them), and the rasterizer the guardrails
// point at for the one legitimate conversion (looking at your own drawing) is
// actually installed in the image.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// Driven as a real subprocess over stdio JSON-RPC against a copy of the server
// the container actually runs, for the same reasons as mcp-server.test.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPrompt } from '../src/prompts.ts';

const SRC = new URL('../sandbox/mcp-server/server.js', import.meta.url).pathname;
const CONTAINERFILE = new URL('../sandbox/Containerfile', import.meta.url).pathname;
let root: string;
let serverJs: string;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-attach-test-'));
  serverJs = path.join(root, 'server.js');
  fs.copyFileSync(SRC, serverJs);
  fs.mkdirSync(path.join(root, 'repo', '.agent'), { recursive: true });
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const signalFile = () => path.join(root, 'repo', '.agent', 'signals.jsonl');

// One JSON-RPC request against a fresh server, resolving its raw result/error.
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

test('an SVG attachment passes validation, an unsupported type does not', async () => {
  fs.rmSync(signalFile(), { force: true });
  const svg = path.join(root, 'repo', 'design', 'flow.svg');
  fs.mkdirSync(path.dirname(svg), { recursive: true });
  fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>');

  const ok = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `Here's the flow:\n\n![flow](${svg})`,
  });
  assert.ok(!ok.error, ok.error && ok.error.message);

  const bad = await callTool('reply_to_comment', {
    comment_id: 'c1',
    text: `![flow](${svg.replace(/\.svg$/, '.bmp')})`,
  });
  assert.match(bad.error.message, /unsupported image type/);
  assert.match(bad.error.message, /svg/, 'the error lists svg among the usable types');
});

test('every image-bearing field says svg is supported and must not be rasterized', async () => {
  const { result } = await rpc('tools/list', {});
  const desc = (tool: string, field: string) =>
    result.tools.find((t: { name: string; }) => t.name === tool).inputSchema.properties[field].description;
  // The svg rule is stated once, in the submit_for_review tool description that
  // carries the full attachment mechanics; the other §4 free-text fields point
  // there rather than repeat it. suggest_task's request_text deliberately takes
  // no attachments.
  const mechanics = result.tools.find((t: { name: string; }) => t.name === 'submit_for_review').description;
  assert.match(mechanics, /`svg`/, 'the mechanics name svg as a supported type');
  assert.match(mechanics, /rasterize/i, 'the mechanics warn against rasterizing an SVG');
  for (const [tool, field] of [
    ['ask_human', 'context'],
    ['answer_side_question', 'answer'],
    ['reply_to_comment', 'text'],
    ['dispute_comment', 'reasoning'],
  ]) {
    assert.match(desc(tool, field), /images/, `${tool}.${field} says images attach here`);
    assert.match(desc(tool, field), /`submit_for_review` tool/, `${tool}.${field} points at the mechanics`);
  }
});

// The two schemes an agent has to *write* rather than infer from an extension.
// Pinned because the tool description that carries the attachment mechanics is
// now the only place they are stated, so an omission there reads to an agent as
// "there is no way to attach a live demo", which is how one ends up attaching a
// screenshot of one instead.
test('the attachment mechanics explain the widget and demo schemes', async () => {
  const { result } = await rpc('tools/list', {});
  const mechanics = result.tools.find((t: { name: string; }) => t.name === 'submit_for_review').description;
  assert.match(mechanics, /widget:/, 'it names the widget scheme');
  assert.match(mechanics, /demo:/, 'it names the demo scheme');
  assert.match(mechanics, /\$DEMO_PORT/, 'it says which port a demo must serve');
  assert.match(mechanics, /tar czf/, 'it says how to build the archive');
});

// "Never rasterize" governs what gets *attached*; an agent still has to see the
// SVG it just wrote, and the Read tool takes raster images only. So the base
// image installs one rasterizer and the guardrails name it, instead of every
// such turn probing for tools and then scripting a browser. Pinned as a pair on
// purpose: a prompt naming a tool the Containerfile doesn't install is the exact
// drift this doc/image pairing already hit once (nudges naming a Structurizr
// install that commit 7c027ea never landed).
test('the base image installs the rasterizer the guardrails name', () => {
  assert.match(
    fs.readFileSync(CONTAINERFILE, 'utf8'),
    /librsvg2-bin/,
    'the base sandbox image installs librsvg2-bin, which provides rsvg-convert',
  );
  const prompt = buildPrompt('initial', {
    id: 'ras00001',
    base_branch: 'main',
    request_text: 'draw me a diagram',
  });
  assert.match(prompt, /rsvg-convert/, 'the guardrails name the command to use');
  // The rule is stated fact-first (the SVG renders directly and stays sharp,
  // so a raster of it is strictly worse), but it is still the rule.
  assert.match(prompt, /rasterized copy of one is strictly worse/, 'without weakening the rule');
  assert.match(prompt, /PNG is for your eyes\s+only/, 'and the check output stays unattached');
});
