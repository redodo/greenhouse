#!/usr/bin/env node
// A stand-in language server for orchestrator/test/lsp.test.ts. Speaks the same
// Content-Length-framed JSON-RPC a real one does, so the tests drive the real
// LspClient/LspManager rather than a mock of them — but with each failure mode
// this file cares about (a slow project load, a declaration-only cold answer, a
// server that dies mid-request, a server that won't work until its
// configuration request is answered) made deterministic instead of hoping a real
// tsserver reproduces it.
//
// Only runs as a server when invoked with `--serve <configJson>`; without that
// it's inert, because Node's test runner treats every .js file under test/ as a
// test file and would otherwise hang running this one.
//
// Config keys (all optional):
//   statePath           file to record what the server saw (opened files, the
//                       initialize params, whether configuration was answered)
//   progressMs          emit a workDoneProgress begin on initialize and end it
//                       after this long — i.e. "the project is loading"
//   refs                [[relPath, line], …] the full reference set
//   refsWhileBusy       how many of them to return while progress is open
//   thinRefsForCalls    return only the first location for this many calls
//                       (a server that reports no progress at all)
//   needsConfiguration  send workspace/configuration on initialize and return
//                       nothing from references until it has been answered
//   defEchoes           answer every textDocument/definition with the position it
//                       was asked about, i.e. never resolve past a binding — what
//                       tsserver does for an unresolvable import. Calls counted
//                       in state as `defCalls`.
//   emptyDefsForCalls   answer this many textDocument/definition calls with an
//                       empty result before answering properly — a server that
//                       indexes the tree in the background and announces nothing
//                       while it does (bash-language-server). Also counted in
//                       `defCalls`.
//   defBinding          [line, character] to answer every definition with instead
//                       of the queried position: the import binding a usage
//                       resolves to, which then resolves no further (it answers
//                       itself, so it's an echo from there on).
//   diagnostics         [[relPath, line, message], …] published as errors for
//                       those files, `diagnosticsAfterMs` after each is opened —
//                       how a real server reports an import it cannot resolve, and
//                       the only place the engine's explanation comes from.
//   diagnosticsAfterMs  delay before publishing them (default 0), so a test can
//                       make the lookup arrive before the server's verdict.
//   dieOnFirstLaunchAfterRequests  the first process to start exits (code 1)
//                       after this many requests, later ones behave normally
//   exitCode            exit with this code the instant we start, before saying
//                       anything — stands in for a server binary that isn't in
//                       the image at all (`podman exec` of a missing command
//                       exits 127). The launch is still counted, so a test can
//                       assert it was NOT retried.
import fs from 'node:fs';

if (process.argv[2] !== '--serve') process.exit(0);
const cfg = JSON.parse(process.argv[3] || '{}');

const state = { opened: [], languageIds: {}, initialize: null, configReplied: false, launches: 0 };
function loadState() {
  if (!cfg.statePath) return state;
  try {
    return { ...state, ...JSON.parse(fs.readFileSync(cfg.statePath, 'utf8')) };
  } catch {
    return state;
  }
}
let s = loadState();
const saveState = () => {
  if (cfg.statePath) fs.writeFileSync(cfg.statePath, JSON.stringify(s));
};
s.launches += 1;
const isFirstLaunch = s.launches === 1;
saveState();
if (cfg.exitCode != null) process.exit(cfg.exitCode);

const send = (obj: { jsonrpc: string; id?: any; result?: any; method?: string; params?: { items: { section: string; }[]; } | { token: string; } | { token: string; value: { kind: string; title: string; }; } | { token: string; value: { kind: string; }; } | { uri: any; diagnostics: any; }; }) => {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};

let rootUri = '';
let progressOpen = false;
let requests = 0;
let thinLeft = cfg.thinRefsForCalls || 0;
let emptyDefsLeft = cfg.emptyDefsForCalls || 0;

function refLocations() {
  const all = ((cfg.refs || []) as [string, number][]).map(([p, line]) => ({
    uri: `${rootUri}/${p}`,
    range: { start: { line, character: 0 }, end: { line, character: 1 } },
  }));
  if (cfg.needsConfiguration && !s.configReplied) return [];
  if (progressOpen) return all.slice(0, cfg.refsWhileBusy ?? 1);
  if (thinLeft > 0) {
    thinLeft -= 1;
    return all.slice(0, 1);
  }
  return all;
}

function onMessage(msg: { method: string | null; params: { rootUri: string; textDocument: { uri: any; languageId?: any; }; position: any; }; id: number | null; result: string | any[]; }) {
  if (msg.method === 'initialize') {
    rootUri = msg.params.rootUri;
    s.initialize = msg.params;
    saveState();
    send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { referencesProvider: true } } });
    if (cfg.needsConfiguration) {
      send({
        jsonrpc: '2.0',
        id: 9001,
        method: 'workspace/configuration',
        params: { items: [{ section: 'stub' }] },
      });
    }
    if (cfg.progressMs) {
      progressOpen = true;
      send({ jsonrpc: '2.0', id: 9002, method: 'window/workDoneProgress/create', params: { token: 'tok' } });
      send({ jsonrpc: '2.0', method: '$/progress', params: { token: 'tok', value: { kind: 'begin', title: 'Loading…' } } });
      setTimeout(() => {
        progressOpen = false;
        send({ jsonrpc: '2.0', method: '$/progress', params: { token: 'tok', value: { kind: 'end' } } });
      }, cfg.progressMs);
    }
    return;
  }
  if (msg.method === 'textDocument/didOpen') {
    const rel = msg.params.textDocument.uri.replace(`${rootUri}/`, '');
    s.opened.push(rel);
    s.languageIds[rel] = msg.params.textDocument.languageId;
    saveState();
    const mine = ((cfg.diagnostics || []) as [string, number, string][]).filter(([p]) => p === rel);
    if (mine.length) {
      const uri = msg.params.textDocument.uri;
      setTimeout(() => {
        send({
          jsonrpc: '2.0',
          method: 'textDocument/publishDiagnostics',
          params: {
            uri,
            diagnostics: mine.map(([, line, message]) => ({
              severity: 1,
              message,
              range: { start: { line, character: 0 }, end: { line, character: 1 } },
            })),
          },
        });
      }, cfg.diagnosticsAfterMs || 0);
    }
    return;
  }
  // A reply to one of our own server→client requests.
  if (msg.method == null && msg.id === 9001) {
    s.configReplied = Array.isArray(msg.result) && msg.result.length === 1;
    saveState();
    return;
  }
  if (msg.method == null) return;

  requests += 1;
  if (isFirstLaunch && cfg.dieOnFirstLaunchAfterRequests && requests >= cfg.dieOnFirstLaunchAfterRequests) {
    process.exit(1); // die without answering — exactly what a killed server does
  }
  if (msg.method === 'textDocument/references') {
    send({ jsonrpc: '2.0', id: msg.id, result: refLocations() });
  } else if (msg.method === 'textDocument/definition') {
    if (emptyDefsLeft > 0) {
      emptyDefsLeft -= 1;
      s.defCalls = (s.defCalls || 0) + 1;
      saveState();
      send({ jsonrpc: '2.0', id: msg.id, result: [] });
      return;
    }
    if (cfg.defEchoes) {
      // Answer every definition with the position it was asked about — what
      // tsserver does for a symbol whose module it cannot resolve (and, while
      // loading a project, for one it can). Counted so a test can assert how
      // many times the engine asked before giving up.
      s.defCalls = (s.defCalls || 0) + 1;
      saveState();
      const { uri } = msg.params.textDocument;
      const at = cfg.defBinding
        ? { line: cfg.defBinding[0], character: cfg.defBinding[1] }
        : msg.params.position;
      send({ jsonrpc: '2.0', id: msg.id, result: [{ uri, range: { start: at, end: at } }] });
      return;
    }
    const all = refLocations();
    send({ jsonrpc: '2.0', id: msg.id, result: all.length ? [all[0]] : [] });
  } else if (msg.method === 'textDocument/hover') {
    send({ jsonrpc: '2.0', id: msg.id, result: { contents: { kind: 'plaintext', value: 'stub' } } });
  } else if (msg.id != null) {
    send({ jsonrpc: '2.0', id: msg.id, result: null });
  }
}

let buf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const headerEnd = buf.indexOf('\r\n\r\n');
    if (headerEnd < 0) return;
    const m = /Content-Length:\s*(\d+)/i.exec(buf.slice(0, headerEnd).toString('ascii'));
    if (!m) {
      buf = buf.slice(headerEnd + 4);
      continue;
    }
    const len = Number(m[1]);
    if (buf.length < headerEnd + 4 + len) return;
    const body = buf.slice(headerEnd + 4, headerEnd + 4 + len).toString('utf8');
    buf = buf.slice(headerEnd + 4 + len);
    try {
      onMessage(JSON.parse(body));
    } catch { /* malformed frame — ignore, like a real server would */ }
  }
});
process.stdin.on('end', () => process.exit(0));
