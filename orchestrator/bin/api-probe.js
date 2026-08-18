#!/usr/bin/env node
// A one-shot client for the Greenhouse API (src/api-server.js), so the socket can
// be driven — and demonstrated — with no other client attached.
//
//   node bin/api-probe.js hello
//   node bin/api-probe.js list_projects
//   node bin/api-probe.js list_requests '{"projectId":"ab12cd34"}'
//   node bin/api-probe.js list_requests '{"since":1786988059851}'   # only what moved
//   node bin/api-probe.js create_request '{"projectId":"ab12cd34","title":"t","text":"…"}'
//   node bin/api-probe.js delete_request '{"id":"0a9b87c6"}'
//
// GREENHOUSE_API_SOCKET picks a socket other than the default in ~/.greenhouse.
import net from 'node:net';
import { config } from '../src/config.js';

const [cmd, rawArgs] = process.argv.slice(2);
if (!cmd) {
  console.error('usage: api-probe.js <verb> [json-args]');
  process.exit(2);
}
let args = {};
try {
  args = rawArgs ? JSON.parse(rawArgs) : {};
} catch (e) {
  console.error(`args must be JSON: ${e.message}`);
  process.exit(2);
}

const socketPath = config.apiSocket;
const socket = net.createConnection(socketPath);
socket.on('error', (e) => {
  console.error(`no Greenhouse API at ${socketPath}: ${e.code || e.message}`);
  process.exit(1);
});
let buffer = '';
socket.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  const line = buffer.split('\n')[0];
  if (buffer.includes('\n')) {
    const reply = JSON.parse(line);
    console.log(JSON.stringify(reply.ok ? reply.data : { error: reply.error }, null, 2));
    socket.end();
    process.exit(reply.ok ? 0 : 1);
  }
});
socket.on('connect', () => socket.write(`${JSON.stringify({ id: 1, cmd, args })}\n`));
