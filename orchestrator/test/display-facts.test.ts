// The facts an agent is told about how its attachments render (the widget's
// box, the size ceilings) are declared independently in three code sites: the
// in-container MCP server pre-checks them (sandbox/mcp-server/server.js), the
// host enforces them (src/attachments.ts), and the renderer applies them again
// (app/.../WidgetCard.tsx). Nothing at run time ever holds two of those files
// at once, so nothing could notice them drifting apart; the prompt audit found
// exactly that (design/prompt-revisit.md). This test is the missing check: it
// parses each declaration out of the source the way row-types.test.ts parses
// the schema, and fails naming the two sides the moment one moves alone.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8');

const SERVER = 'orchestrator/sandbox/mcp-server/server.js';
const HOST = 'orchestrator/src/attachments.ts';
const RENDERER = 'app/src/renderer/src/WidgetCard.tsx';
const STYLES = 'app/src/renderer/src/styles.css';

// A named number pulled out of a source file. Failing to find it is itself a
// finding: the constant was renamed or moved, and this test's regex is the
// list of places that need to hear about it.
function num(rel: string, re: RegExp): number {
  const m = re.exec(read(rel));
  assert.ok(m, `${re} not found in ${rel}: renamed or moved? update this test's regexes`);
  return Number(m![1]);
}

test('the widget height clamp is the same number in all three declarations', () => {
  for (const name of ['MIN', 'MAX', 'DEFAULT'] as const) {
    const server = num(SERVER, new RegExp(`const WIDGET_HEIGHT_${name} = (\\d+);`));
    const host = num(HOST, new RegExp(`const WIDGET_HEIGHT_${name} = (\\d+);`));
    const renderer = num(RENDERER, new RegExp(`const HEIGHT_${name} = (\\d+);`));
    assert.equal(server, host, `WIDGET_HEIGHT_${name}: server pre-check vs host clamp`);
    assert.equal(host, renderer, `WIDGET_HEIGHT_${name}: host clamp vs renderer clamp`);
  }
});

test('the size ceilings the server pre-checks are the ones the host enforces', () => {
  // Each pair: the in-container early error and the host-side rejection it
  // predicts. If they differ, an attachment can pass the pre-check and still
  // be refused at signal time, which the pre-check exists to prevent.
  assert.equal(
    num(SERVER, /const WIDGET_MAX_MB = (\d+);/),
    num(HOST, /const WIDGET_MAX_BYTES = (\d+) \* 1024 \* 1024;/),
    'widget bundle ceiling (MB): server vs host',
  );
  assert.equal(
    num(SERVER, /const CAST_MAX_BYTES = (\d+) \* 1024 \* 1024;/),
    num(HOST, /const CAST_MAX_BYTES = (\d+) \* 1024 \* 1024;/),
    'terminal recording ceiling (MB): server vs host',
  );
  assert.equal(
    num(SERVER, /const ATTACHMENT_MAX_BYTES = (\d+) \* 1024 \* 1024;/),
    num(HOST, /^const MAX_BYTES = (\d+) \* 1024 \* 1024;/m),
    'general attachment ceiling (MB): server vs host',
  );
});

test('the width the tool list advertises still fits the conversation column', () => {
  // WIDGET_WIDTH_PX is a *measured* number: the content width of a message
  // card inside the column (design/widget-demos-spike.md §4), which is the
  // column's max-width minus 32px of card chrome (borders and padding). The
  // chrome cannot be summed reliably from the stylesheet, so this pins the
  // relationship instead: if either side moves, re-measure the real card and
  // update WIDGET_WIDTH_PX (and this constant) together.
  const CARD_CHROME_PX = 32;
  const advertised = num(SERVER, /const WIDGET_WIDTH_PX = (\d+);/);
  const column = num(STYLES, /\.convo-timeline \{[^}]*max-width: (\d+)px/s);
  assert.equal(advertised, column - CARD_CHROME_PX,
    'WIDGET_WIDTH_PX no longer matches .convo-timeline max-width minus the card chrome');
});
