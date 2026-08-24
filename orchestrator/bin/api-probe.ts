#!/usr/bin/env node
// A one-shot client for the Greenhouse API (src/api-server.ts), so the socket can
// be driven — and demonstrated — with no other client attached.
//
//   node bin/api-probe.ts hello
//   node bin/api-probe.ts list_projects
//   node bin/api-probe.ts list_requests '{"projectId":"ab12cd34"}'
//   node bin/api-probe.ts list_requests '{"since":1786988059851}'   # only what moved
//   node bin/api-probe.ts request_activity '{"id":"0a9b87c6"}'
//   node bin/api-probe.ts read_activity_image '{"imageId":"3f6a….png"}'  # a step's picture
//   node bin/api-probe.ts create_request '{"projectId":"ab12cd34","title":"t","text":"…"}'
//   node bin/api-probe.ts delete_request '{"id":"0a9b87c6"}'
//
// The three that finish a request off — the first spends a turn, the other two
// write into the human's own repo (design/greenhouse-api.md §4):
//
//   node bin/api-probe.ts rebase_request '{"id":"0a9b87c6"}'   # the agent rebases
//   node bin/api-probe.ts merge_request '{"id":"0a9b87c6"}'    # into its base branch
//   node bin/api-probe.ts adopt_request '{"id":"0a9b87c6","branch":"feature/x"}'
//
// `watch` is the one verb that does not end after its reply: the probe stays
// connected and prints each frame as it arrives, until Ctrl-C.
//
//   node bin/api-probe.ts watch                             # the whole install
//   node bin/api-probe.ts watch '{"id":"0a9b87c6"}'         # one request
//   node bin/api-probe.ts watch '{"events":["activity"]}'   # one kind of frame
//
// There is only a socket to drive while the API is switched on in Greenhouse's
// Configuration → Development; a fresh install serves none (design/greenhouse-api.md §2).
//
// GREENHOUSE_API_SOCKET picks a socket other than the default in ~/.greenhouse.
import net from 'node:net';
import { config } from '../src/config.ts';
import { errorMessage } from '../src/errors.ts';

const [cmd, rawArgs] = process.argv.slice(2);
if (!cmd) {
  console.error('usage: api-probe.js <verb> [json-args]');
  process.exit(2);
}
let args: any = {};
try {
  args = rawArgs ? JSON.parse(rawArgs) : {};
} catch (e) {
  console.error(`args must be JSON: ${errorMessage(e)}`);
  process.exit(2);
}

const socketPath = config.apiSocket;
const socket = net.createConnection(socketPath);
socket.on('error', (e: NodeJS.ErrnoException) => {
  // The ordinary reason for both ENOENT and ECONNREFUSED is that this install has
  // never been asked to serve an API, so say where the switch is rather than
  // leaving a first-time client to work out whether it is a bug.
  console.error(`no Greenhouse API at ${socketPath}: ${e.code || e.message}`);
  console.error(
    'is it switched on? Greenhouse → Configuration → Development → Serve the Greenhouse API',
  );
  process.exit(1);
});
// A streaming verb's reply is followed by frames, so the probe reads lines until
// the socket closes instead of exiting on the first one.
const streaming = cmd === 'watch';
let buffer = '';
socket.on('data', (chunk: Buffer) => {
  buffer += chunk.toString('utf8');
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.type === 'event') {
      console.log(`${msg.name} ${JSON.stringify(msg.data)}`);
      continue;
    }
    console.log(JSON.stringify(msg.ok ? msg.data : { error: msg.error }, null, 2));
    if (streaming && msg.ok) continue; // …and now wait for the frames
    socket.end();
    process.exit(msg.ok ? 0 : 1);
  }
});
socket.on('close', () => process.exit(0));
socket.on('connect', () => socket.write(`${JSON.stringify({ id: 1, cmd, args })}\n`));
