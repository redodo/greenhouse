// The Greenhouse API: a small, local, versioned surface other programs on this
// machine can drive an install's requests through (design/greenhouse-api.md).
// Nothing in this repo consumes it — it is here for the tools around an install,
// which are not ours and are not shipped with it.
//
// It is deliberately NOT the app's protocol. bin/server.js exposes ~110 commands
// over its stdio pipe to a client that ships with it and can be changed in the
// same commit; this file has its own small verb table so that protocol stays free
// to move without breaking a separately released client. Every reply is a
// projection built here, never a raw task row.
//
// Transport is a unix socket at `~/.greenhouse/api.sock`, mode 0600, speaking the
// same newline-JSON framing the app already uses:
//
//   in  : {"id":<n>,"cmd":"<verb>","args":{...}}
//   out : {"type":"reply","id":<n>,"ok":true,"data":...}
//         {"type":"reply","id":<n>,"ok":false,"error":"..."}
//
// The socket's mode is the authorization: connecting takes write permission on
// it, so it is this uid or nobody. There is no token to leak and — unlike a
// loopback port — nothing else on the machine, browser pages included, can reach
// it by accident.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

// Bumped only for a breaking change to the shapes below. A client asks `hello`
// first and refuses a major it does not know; so do we, if it names one.
export const API_VERSION = 0;

/**
 * A request as the API describes one: no diff, no conversation, no payloads.
 *
 * `task.text` is the filed text when the row came from `listRequestRows`, which
 * resolves it in SQL; a plain task row hasn't got one, so it is read per row.
 */
function requestView(orch, task) {
  return {
    id: task.id,
    projectId: task.project_id,
    title: task.title || '',
    text: task.text != null ? task.text : requestText(orch, task),
    lifecycle: task.lifecycle,
    baseBranch: task.base_branch,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
  };
}

/**
 * The request as it was filed, whatever lifecycle it is in now.
 *
 * `request_text` is only carried on the row while it is a DRAFT (appTaskRow) —
 * past that the same text is the conversation's first message, which is where
 * `filedRequestText` reads it from. A client that shows a request's text wants it
 * whatever lifecycle the request is in, so "started" must not read as "blank".
 */
function requestText(orch, task) {
  return orch.filedRequestText(task.id);
}

// How many activity steps `request_activity` hands over by default, and the most
// it ever will. The newest few are the whole of what a client showing progress
// wants — and an unbounded answer would put a task's entire tool log on a
// socket.
const ACTIVITY_STEPS = 12;
const ACTIVITY_STEPS_MAX = 200;

/**
 * The verb table. Each entry takes `(orch, args)` and answers plain data.
 *
 * Adding to this is a contract change, not an implementation detail — see
 * design/greenhouse-api.md §"What is deliberately absent" before you do.
 */
export function apiVerbs() {
  return {
    // Version handshake. A client that skips it still works; one that calls it
    // finds out whether it is talking to an API it understands.
    hello: (orch, { api } = {}) => {
      if (api != null && Number(api) !== API_VERSION) {
        throw new Error(`this client speaks api ${api}, this Greenhouse speaks ${API_VERSION}`);
      }
      return { api: API_VERSION, verbs: Object.keys(apiVerbs()) };
    },

    // Which projects exist, so a client can name one. Just enough to pick from.
    list_projects: (orch) => orch.listProjects().map((p) => ({ id: p.id, name: p.name })),

    // Requests, newest first — **across every project** unless one is named, since
    // a client is not expected to care which project a request is in (it holds one
    // install's requests, not one project's). Each answer carries its `projectId`,
    // which is all `create_request` needs to file alongside it.
    //
    // `since` is the polling client's whole optimisation: an `updatedAt` watermark
    // (epoch ms, as this projection hands them out) below which requests are not
    // answered at all, so a client following an install asks for the delta rather
    // than for every request it already holds every few seconds. It is inclusive,
    // so the one request whose `updatedAt` *is* the watermark comes back each time
    // — see `Orchestrator#listRequestRows` for why that beats losing one.
    //
    // Two things a delta cannot tell a client, both by design: a request that was
    // *deleted* has no row left to answer with, and an in-app edit to a draft
    // deliberately does not bump `updated_at` (`updateDraft` leaves the sidebar's
    // ordering alone). A client that has to be sure asks without `since`.
    //
    // The caller keeps its own idea of where each request *is* in its own UI —
    // Greenhouse has no place to store that and will never answer it.
    list_requests: (orch, { projectId, since, limit } = {}) => {
      const rows = orch.listRequestRows({
        projectId,
        since: Number.isFinite(Number(since)) ? Number(since) : null,
        limit: Number.isFinite(Number(limit)) ? Number(limit) : null,
      });
      return rows.map((task) => requestView(orch, task));
    },

    get_request: (orch, { id } = {}) => {
      const task = orch.getTask(String(id ?? ''));
      if (!task) throw new Error('no such request');
      return requestView(orch, task);
    },

    // Create one. It lands as a *saved DRAFT*: it shows in the app's Draft
    // section, nothing is queued, no container starts, and the human still
    // presses send. That is the whole reason a client may call this at all — see
    // design/greenhouse-api.md §"Why creating is safe".
    create_request: (orch, { projectId, title, text } = {}) => {
      if (!projectId) throw new Error('projectId required');
      const id = orch.createDraft({ projectId });
      orch.updateDraft(id, {
        title: String(title ?? ''),
        requestText: String(text ?? ''),
        saved: true,
      });
      return requestView(orch, orch.getTask(id));
    },

    // Edit one, which is only ever a draft: a started request's text is
    // immutable (updateDraft enforces that, and says so).
    update_request: (orch, { id, title, text } = {}) => {
      const task = orch.getTask(String(id ?? ''));
      if (!task) throw new Error('no such request');
      const patch = { saved: true };
      if (title != null) patch.title = String(title);
      if (text != null) patch.requestText = String(text);
      return requestView(orch, orch.updateDraft(task.id, patch));
    },

    // Submit one: promote a draft into real, running work. The only verb here
    // that costs anything (a container, a turn, tokens), which is why it is
    // deliberately narrow: a DRAFT only, and `startDraft` refuses one with no text
    // of its own. See design/greenhouse-api.md §4.
    submit_request: (orch, { id } = {}) => {
      const task = orch.getTask(String(id ?? ''));
      if (!task) throw new Error('no such request');
      if (task.lifecycle !== 'DRAFT') throw new Error(`already submitted (${task.lifecycle})`);
      orch.startDraft(task.id);
      return requestView(orch, orch.getTask(task.id));
    },

    // What the agent working on a request is doing, as the same distilled steps
    // the app's activity peek box shows (orchestrator/src/activity.js): the
    // newest `limit` of them, oldest first. A client following along wants the
    // tail rather than the log.
    request_activity: (orch, { id, limit } = {}) => {
      const task = orch.getTask(String(id ?? ''));
      if (!task) throw new Error('no such request');
      const want = Number.isFinite(Number(limit)) ? Number(limit) : ACTIVITY_STEPS;
      const keep = Math.min(Math.max(0, want), ACTIVITY_STEPS_MAX);
      const items = orch.getActivity({ taskId: task.id }).items.slice(-keep);
      return {
        id: task.id,
        lifecycle: task.lifecycle,
        // one shape per step, and only the four fields the feed itself carries
        steps: items.map((it) => ({
          kind: String(it.kind ?? ''),
          tool: String(it.tool ?? ''),
          text: String(it.text ?? ''),
          error: Boolean(it.error),
        })),
      };
    },

    // Delete one, whatever lifecycle it is in — the destructive verb, and the
    // only one. deleteTask tears the container and workspace down with it, and a
    // socket cannot ask "are you sure", so the client is expected to make this a
    // deliberate act rather than a keypress.
    delete_request: async (orch, { id } = {}) => {
      const task = orch.getTask(String(id ?? ''));
      if (!task) throw new Error('no such request');
      const deleted = await orch.deleteTask(task.id);
      return { id: task.id, deleted: Boolean(deleted) };
    },
  };
}

/**
 * Listen on `socketPath` and serve `orch` through it. Returns `{ close }`.
 *
 * Nothing in here may take the orchestrator server down: it *is* the app's
 * server, so a malformed line, an unknown verb or a client that dies mid-write
 * are all replies or no-ops, never throws.
 */
export function startApiServer({ orch, socketPath, log = () => {} }) {
  const verbs = apiVerbs();
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  // A socket file left behind by a killed server would make bind fail with
  // EADDRINUSE; nobody is listening on it, so it is ours to clear.
  try {
    fs.unlinkSync(socketPath);
  } catch {
    // it wasn't there, which is the normal case
  }

  const server = net.createServer((socket) => {
    socket.on('error', () => socket.destroy()); // a client that vanished mid-reply
    let buffer = '';
    socket.on('data', async (chunk) => {
      buffer += chunk.toString('utf8');
      // A client that never sends a newline must not grow our heap.
      if (buffer.length > 1_000_000) {
        socket.destroy();
        return;
      }
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const s = line.trim();
        if (!s) continue;
        let msg;
        try {
          msg = JSON.parse(s);
        } catch {
          socket.write(`${JSON.stringify({ type: 'reply', id: null, ok: false, error: 'bad json' })}\n`);
          continue;
        }
        const { id = null, cmd, args } = msg || {};
        const fn = verbs[cmd];
        if (!fn) {
          socket.write(
            `${JSON.stringify({ type: 'reply', id, ok: false, error: `unknown cmd: ${cmd}` })}\n`,
          );
          continue;
        }
        try {
          const data = await fn(orch, args || {});
          socket.write(`${JSON.stringify({ type: 'reply', id, ok: true, data })}\n`);
        } catch (e) {
          const error = String(e && e.message ? e.message : e);
          socket.write(`${JSON.stringify({ type: 'reply', id, ok: false, error })}\n`);
        }
      }
    });
  });

  server.on('error', (e) => log(`[greenhouse-api] not listening: ${e.message}\n`));
  server.listen(socketPath, () => {
    // Between bind and this chmod the socket carries the umask's mode, so do it
    // first thing rather than lazily.
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch {
      // a platform without unix modes; the socket still only serves this session
    }
    log(`[greenhouse-api] listening on ${socketPath} (api ${API_VERSION})\n`);
  });

  return {
    close() {
      server.close();
      try {
        fs.unlinkSync(socketPath);
      } catch {
        // already gone
      }
    },
  };
}
