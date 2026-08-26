// The Greenhouse API: a small, local, versioned surface other programs on this
// machine can drive an install's requests through (design/greenhouse-api.md).
// Nothing in this repo consumes it — it is here for the tools around an install,
// which are not ours and are not shipped with it.
//
// It is deliberately NOT the app's protocol. bin/server.ts exposes ~110 commands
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
// A connection that called `watch` also gets unsolicited frames, told apart from
// a reply by `type` — the same shape the app's protocol streams:
//
//         {"type":"event","name":"activity","data":{...}}
//
// The socket's mode is the authorization: connecting takes write permission on
// it, so it is this uid or nobody. There is no token to leak and — unlike a
// loopback port — nothing else on the machine, browser pages included, can reach
// it by accident.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { activityImageId } from './attachments.ts';
import type { ActivityItem } from './activity.ts';
import type { EventPayload } from './event-stream.ts';

// Which project a task belongs to, resolved once per fan-out rather than per
// watcher.
// One verb's arguments, off the socket. The client is not ours and ships on its
// own schedule, so nothing here is trusted: every verb coerces what it reads
// (`String(id ?? '')`) rather than assuming a shape, and `unknown` is what makes
// the compiler insist on that.
type ApiArgs = Record<string, unknown>;

type ProjectOf = (taskId: string) => string | null;

// The two calls a streaming verb reaches its own connection through. Absent for
// a transport that cannot stream, which is what `watch` checks.
// One kind of frame a `watch` connection is sent: which orchestrator events
// produce it, what it is about (so a filter can match), and its payload.
type StreamFrame = {
  on: string[];
  subject: (orch: Orchestrator, ev: any, projectOf: ProjectOf) => FrameSubject;
  data: (orch: Orchestrator, ev: any, subject: FrameSubject) => unknown;
};

// What a frame is about, which is the whole of what a watcher's filter matches
// on: one request, one project, or neither.
type FrameSubject = { id: string | null; projectId: string | null };

type VerbCtx = {
  watch?: (filter: { events: string[] | null; id: string | null; projectId: string | null }) => void;
  unwatch?: () => void;
};
import type { Orchestrator } from './orchestrator.ts';
import type { ProjectRow, TaskRow } from './rows.ts';
import { errorMessage } from './errors.ts';
import type { Settings } from './settings.ts';

// A task row as listRequestRows returns it: exactly the columns that query
// selects, derived from its return type rather than restated, so removing a
// column from the projection makes every reader of it a compile error here.
//
// `text` is optional because the other caller is `get_request`, which passes a
// whole task row from `getTask` and has no such column; `requestView` reads the
// filed text separately in that case.
type RequestRow =
  Omit<ReturnType<Orchestrator['listRequestRows']>[number], 'text'> & { text?: string | null };

// Bumped only for a breaking change to the shapes below. A client asks `hello`
// first and refuses a major it does not know; so do we, if it names one.
export const API_VERSION = 0;

/**
 * A request as the API describes one, without its text: the fields that are
 * cheap, and the ones that actually move as work happens.
 *
 * Reads a task row or a `task:updated` payload interchangeably — both are
 * snake_case task columns — which is what lets a `request` stream frame be built
 * from an event with no query of its own. (Every column here is one the payload
 * always carries: the two it may withhold are the bulk text ones, and neither is
 * in this projection.)
 *
 * `mergeability` and the two `integrated*` fields are what make the integration
 * verbs drivable: whether merging into the base would work right now, and — once
 * it has — where the work landed. Without them a client could only find out by
 * trying.
 */
// A request as the API describes one, and the whole of what its verbs answer
// with about a request. Named so a client — and this repo's own tests — can hold
// the API to its own projection rather than to whatever a row happens to carry.
export type RequestView = {
  id: string;
  projectId: string;
  title: string;
  lifecycle: string;
  baseBranch: string;
  mergeability: string;
  integratedBranch: string | null;
  integratedSha: string | null;
  createdAt: number;
  updatedAt: number;
  text?: string;
};

function requestFacts(task: RequestRow): RequestView {
  return {
    id: task.id,
    projectId: task.project_id,
    title: task.title || '',
    lifecycle: task.lifecycle,
    baseBranch: task.base_branch,
    mergeability: task.mergeability || 'UNKNOWN',
    integratedBranch: task.adopted_branch || null,
    integratedSha: task.adopted_sha || null,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
  };
}

/**
 * A request as the API describes one: no diff, no conversation, no payloads.
 *
 * `task.text` is the filed text when the row came from `listRequestRows`, which
 * resolves it in SQL; a plain task row hasn't got one, so it is read per row.
 */
function requestView(orch: Orchestrator, task: RequestRow) {
  return {
    ...requestFacts(task),
    text: task.text != null ? task.text : requestText(orch, task),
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
function requestText(orch: Orchestrator, task: RequestRow) {
  return orch.filedRequestText(task.id);
}

// How many activity steps `request_activity` hands over by default, and the most
// it ever will. The newest few are the whole of what a client showing progress
// wants — and an unbounded answer would put a task's entire tool log on a
// socket.
const ACTIVITY_STEPS = 12;
const ACTIVITY_STEPS_MAX = 200;

// How much unwritten stream may pile up for one watching client before the
// connection goes. Same ceiling, and same answer, as the inbound buffer's: a
// client that has stopped reading must not grow the heap of the process that is
// also the app's server.
const WATCH_QUEUE_BYTES = 1_000_000;

/**
 * One activity step as the API describes one: the five fields worth handing over
 * of what the distilled feed carries (orchestrator/src/activity.ts), and none of
 * the internals it also stamps on an item (`ts`, `turn`).
 *
 * Shared by `request_activity` and the stream's `activity` frame on purpose — a
 * client renders one feed out of both, so the tail and the live steps must be the
 * same shape.
 *
 * `imageId` is the picture a **visual image read** looked at (the agent looking
 * at a screenshot or a frame rather than reading a file), and it is an *id*
 * rather than the item's own `attachment://` URL, which resolves inside the app
 * and nowhere else. It is empty on every other step — which is what keeps this
 * additive: filling in a field that was absent does not bump `api` (§3).
 *
 * The bytes are deliberately not here: the tail is 12 steps by default and a
 * picture is ~100 KB to a few MB, and this stream must never re-send megabytes.
 * A client that actually shows one asks `read_activity_image` for it, one round
 * trip per picture — design/greenhouse-api.md §3.
 */
function stepView(it: ActivityItem) {
  return {
    kind: String(it.kind ?? ''),
    tool: String(it.tool ?? ''),
    text: String(it.text ?? ''),
    error: Boolean(it.error),
    imageId: activityImageId(it.image),
  };
}

/**
 * The stream's vocabulary: what `watch` (§3 of design/greenhouse-api.md) can send,
 * and the whole of the mapping from the orchestrator's own events onto it.
 *
 * Two rules keep this table honest, and both are the reason it is a table:
 *
 *   - **A frame is named and shaped by the API, not by the orchestrator.** The
 *     ~30 events `bin/server.ts` relays to the app are the app's protocol and stay
 *     ours to rename; `on` is the only place their names appear here.
 *   - **The stream says nothing the verbs cannot already answer.** It carries the
 *     API's own world — requests, projects, and the activity of the agents working
 *     on them — as it happens, rather than opening a second, wider read surface
 *     through the back door. So there is no frame for containers, tokens, usage,
 *     checks or config: those are absent from the verbs on purpose (§5).
 *
 * `subject` is what a `watch` filter matches on — the request and project a frame
 * is *about*, so "follow this one request" drops everything else, project frames
 * included. `data` is the frame's payload; it may return null to send nothing.
 */
const STREAM_FRAMES: Record<string, StreamFrame> = {
  // What the agent working on a request is doing, step by step: the same distilled
  // feed `request_activity` answers the tail of.
  activity: {
    on: ['agent:activity'],
    subject: (_orch: Orchestrator, { taskId }: { taskId: string }, projectOf: ProjectOf) => ({ id: taskId, projectId: projectOf(taskId) }),
    data: (_orch: Orchestrator, { item }: { item: ActivityItem }, subject: FrameSubject) => ({ ...subject, step: stepView(item) }),
  },
  // A request moved: filed, started, a commit landed, a lifecycle change, a
  // mergeability recompute. Everything `list_requests` answers **except the
  // text**, which is immutable once the request is filed and can be megabytes of
  // pasted screenshots — re-sending it per commit is the one thing this stream
  // must not do. A client that wants it asks `get_request` once.
  request: {
    on: ['task:updated'],
    subject: (_orch: Orchestrator, task: TaskRow) => ({ id: task.id, projectId: task.project_id }),
    data: (_orch: Orchestrator, task: TaskRow) => requestFacts(task),
  },
  // …and a request that is gone, which a `list_requests {since}` delta can never
  // report (there is no row left to answer with). Its project is whatever this
  // connection last saw the request under: the row is already deleted by the time
  // this fires, so a request never streamed before is reported with a null one.
  request_deleted: {
    on: ['task:deleted'],
    subject: (_orch: Orchestrator, { taskId }: { taskId: string }, projectOf: ProjectOf) => ({ id: taskId, projectId: projectOf(taskId) }),
    data: (_orch: Orchestrator, _ev: EventPayload, subject: FrameSubject) => subject,
  },
  // A project appeared or was renamed — the same two fields `list_projects` has.
  project: {
    on: ['project:created', 'project:updated'],
    subject: (_orch: Orchestrator, project: ProjectRow) => ({ id: null, projectId: project?.id ?? null }),
    data: (_orch: Orchestrator, project: ProjectRow) => (project ? { id: project.id, name: project.name } : null),
  },
  project_deleted: {
    on: ['project:deleted'],
    subject: (_orch: Orchestrator, { projectId }: { projectId: string }) => ({ id: null, projectId }),
    data: (_orch: Orchestrator, { projectId }: { projectId: string }) => ({ id: projectId }),
  },
};

export const STREAM_FRAME_NAMES = Object.keys(STREAM_FRAMES);

// A request whose work has already been integrated: Adopt and Merge both land
// here, and both take the container and the clone with them on the way.
const INTEGRATED = ['ADOPTED', 'MERGED'];

/**
 * The request `rebase_request`, `merge_request` and `adopt_request` are about —
 * or the reason none of them may act on it (design/greenhouse-api.md §4).
 *
 * All three drive the clone the agent is still working in, so all three want the
 * same four things to be true:
 *
 *   - it exists;
 *   - an agent has actually handed work over. `head_commit` is only set by
 *     `submit_for_review`, so this is the difference between a request with a
 *     branch to integrate and one that is merely queued;
 *   - it is not already integrated (there is no clone left) and not abandoned —
 *     the human put that one down, and picking it back up is the app's Unabandon
 *     rather than a verb here;
 *   - no turn is running. Merge rebases inside the clone's live working tree,
 *     which is the same tree an agent mid-turn is editing, and a rebase queued
 *     behind another turn would run against a request that has since moved. This
 *     is the same "the agent is working" the app disables all three buttons on.
 */
function integrableRequest(orch: Orchestrator, id: string) {
  const task = orch.getTask(String(id ?? ''));
  if (!task) throw new Error('no such request');
  if (INTEGRATED.includes(task.lifecycle)) {
    throw new Error(`already integrated (${task.lifecycle} → ${task.adopted_branch})`);
  }
  if (task.lifecycle === 'ABANDONED') throw new Error('abandoned — un-abandon it in Greenhouse first');
  if (!task.head_commit) throw new Error('nothing has been submitted for review yet');
  if (task.run_state !== 'idle') {
    throw new Error(`the agent is mid-turn (${task.run_state}) — try again once it hands the turn back`);
  }
  return task;
}

/**
 * The verb table. Each entry takes `(orch, args, ctx)` and answers plain data —
 * `ctx` is the calling connection, which only the streaming verbs need (it is how
 * `watch` subscribes the socket it was called on).
 *
 * Adding to this is a contract change, not an implementation detail — see
 * design/greenhouse-api.md §"What is deliberately absent" before you do.
 */
export function apiVerbs() {
  return {
    // Version handshake. A client that skips it still works; one that calls it
    // finds out whether it is talking to an API it understands.
    hello: (_orch: Orchestrator, { api }: ApiArgs = {}) => {
      if (api != null && Number(api) !== API_VERSION) {
        throw new Error(`this client speaks api ${api}, this Greenhouse speaks ${API_VERSION}`);
      }
      return { api: API_VERSION, verbs: Object.keys(apiVerbs()), events: STREAM_FRAME_NAMES };
    },

    // Which projects exist, so a client can name one. Just enough to pick from.
    list_projects: (orch: Orchestrator) => orch.listProjects().map((p) => ({ id: p.id, name: p.name })),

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
    list_requests: (orch: Orchestrator, { projectId, since, limit }: ApiArgs = {}) => {
      const rows = orch.listRequestRows({
        projectId,
        since: Number.isFinite(Number(since)) ? Number(since) : null,
        limit: Number.isFinite(Number(limit)) ? Number(limit) : null,
      });
      return rows.map((task) => requestView(orch, task));
    },

    get_request: (orch: Orchestrator, { id }: ApiArgs = {}) => {
      const task = orch.getTask(String(id ?? ''));
      if (!task) throw new Error('no such request');
      return requestView(orch, task);
    },

    // Create one. It lands as a *saved DRAFT*: it shows in the app's Draft
    // section, nothing is queued, no container starts, and the human still
    // presses send. That is the whole reason a client may call this at all — see
    // design/greenhouse-api.md §"Why creating is safe".
    create_request: (orch: Orchestrator, { projectId, title, text }: ApiArgs = {}) => {
      if (!projectId) throw new Error('projectId required');
      const id = orch.createDraft({ projectId: String(projectId) });
      orch.updateDraft(id, {
        title: String(title ?? ''),
        requestText: String(text ?? ''),
        saved: true,
      });
      return requestView(orch, orch.requireTask(id));
    },

    // Edit one, which is only ever a draft: a started request's text is
    // immutable (updateDraft enforces that, and says so).
    update_request: (orch: Orchestrator, { id, title, text }: ApiArgs = {}) => {
      const task = orch.getTask(String(id ?? ''));
      if (!task) throw new Error('no such request');
      const patch: { saved: boolean; title?: string; requestText?: string } = { saved: true };
      if (title != null) patch.title = String(title);
      if (text != null) patch.requestText = String(text);
      return requestView(orch, orch.updateDraft(task.id, patch));
    },

    // Submit one: promote a draft into real, running work. One of the two verbs
    // here that cost a turn (a container, tokens), which is why it is
    // deliberately narrow: a DRAFT only, and `startDraft` refuses one with no text
    // of its own. See design/greenhouse-api.md §4.
    submit_request: (orch: Orchestrator, { id }: ApiArgs = {}) => {
      const task = orch.getTask(String(id ?? ''));
      if (!task) throw new Error('no such request');
      if (task.lifecycle !== 'DRAFT') throw new Error(`already submitted (${task.lifecycle})`);
      orch.startDraft(task.id);
      return requestView(orch, orch.requireTask(task.id));
    },

    // Ask the agent to rebase its branch onto the latest base — the review's
    // "Rebase onto {base}" button, and what a client does when `mergeability`
    // says CONFLICTS. Like `submit_request` this **costs a turn**: it is the
    // agent that rebases, in its own container, and the request moves to
    // REBASING and back on its own time. Nothing is written into the human's
    // repo, and nothing here waits for the result — a client that wants to know
    // watches `lifecycle` and `mergeability` move.
    rebase_request: (orch: Orchestrator, { id }: ApiArgs = {}) => {
      const task = integrableRequest(orch, String(id ?? ''));
      orch.rebaseWithAgent(task.id);
      return requestView(orch, orch.requireTask(task.id));
    },

    // Merge one into its base branch: the first of the two verbs that write into
    // the human's own repository, and the one that *advances* it. The task
    // branch is rebased onto the base tip first so the result is a clean
    // fast-forward, and the request ends up MERGED with its container and clone
    // torn down (Orchestrator#mergeTask).
    //
    // Refused on CONFLICTS — the same gate the app's Merge button is disabled by
    // — so a client is told to `rebase_request` rather than spending a turn
    // finding out. A check that has gone stale in the other direction (CLEAN,
    // but the base moved since) is caught by the real merge, which asks the
    // agent to rebase and reports that as the error.
    merge_request: async (orch: Orchestrator, { id }: ApiArgs = {}) => {
      const task = integrableRequest(orch, String(id ?? ''));
      if (task.mergeability === 'CONFLICTS') {
        throw new Error(`conflicts with ${task.base_branch} — rebase_request first`);
      }
      await orch.mergeTask(task.id);
      return requestView(orch, orch.requireTask(task.id));
    },

    // Adopt one as a new branch: the other write into the human's repository,
    // and the gentler one — it creates a branch at the work's tip and never
    // touches the base, so it is deliberately *not* gated by mergeability (there
    // is nothing for the work to conflict with). `branch` defaults to a name
    // derived from the request's title, and an existing branch is never
    // clobbered: `materializeBranch` refuses the name instead.
    adopt_request: async (orch: Orchestrator, { id, branch }: ApiArgs = {}) => {
      const task = integrableRequest(orch, String(id ?? ''));
      await orch.adoptTask(task.id, branch == null ? '' : String(branch));
      return requestView(orch, orch.requireTask(task.id));
    },

    // What the agent working on a request is doing, as the same distilled steps
    // the app's activity peek box shows (orchestrator/src/activity.ts): the
    // newest `limit` of them, oldest first. A client following along wants the
    // tail rather than the log.
    request_activity: (orch: Orchestrator, { id, limit }: ApiArgs = {}) => {
      const task = orch.getTask(String(id ?? ''));
      if (!task) throw new Error('no such request');
      const want = Number.isFinite(Number(limit)) ? Number(limit) : ACTIVITY_STEPS;
      const keep = Math.min(Math.max(0, want), ACTIVITY_STEPS_MAX);
      const items = orch.getActivity({ taskId: task.id }).items.slice(-keep);
      return {
        id: task.id,
        lifecycle: task.lifecycle,
        steps: items.map(stepView),
      };
    },

    // The picture behind one step: the bytes of a **visual image read**, base64,
    // for the `imageId` a step (or an `activity` frame) carried. One round trip
    // per picture a client actually shows, which is what keeps the tail and the
    // stream cheap — see `stepView` above.
    //
    // The id is the picture's content address and not a path, so this stays
    // inside §5: there is nothing here for a client to walk, and the 64-hex shape
    // only ever names an image a step looked at.
    //
    // It answers for as long as the request that read the picture is alive, and
    // no longer: a picture is kept in that request's own workspace, which
    // Adopt/Merge wipe (attachments.ts's storeActivityImage). A client that wants
    // one reads it while the agent is working, which is when it is worth having.
    read_activity_image: (orch: Orchestrator, { imageId }: ApiArgs = {}) => {
      const image = orch.activityImage(String(imageId ?? ''));
      if (!image) throw new Error('no such image');
      return image;
    },

    // Everything that happens, as it happens. A client that wants to *follow* an
    // install rather than sample it holds this connection open, and each thing
    // the filter matches arrives on it as its own frame:
    //
    //   {"type":"event","name":"activity","data":{id, projectId, step}}
    //   {"type":"event","name":"request","data":{id, projectId, lifecycle, …}}
    //
    // Replies keep coming back on the same connection, so a client tells the two
    // apart by `type` — the framing the app's protocol already uses. The frames
    // are STREAM_FRAMES above, which is also what `hello` lists under `events`.
    //
    // Three optional filters, all narrowing:
    //   - `events`: which frames to send; every kind by default.
    //   - `id`: one request — its activity, its moves, its deletion, nothing else
    //     (project frames included, since those are not about it).
    //   - `projectId`: one project's requests, and that project.
    // Neither `id` nor `projectId` means the whole install — the same widening
    // default `list_requests` has, for the same reason (a client holds an install,
    // not a project). Calling `watch` again replaces the filter, so following
    // whatever the human just picked is one call rather than a reconnect;
    // `unwatch`, or just closing the socket, ends it.
    //
    // There is deliberately **no backfill**: this streams what happens after it
    // is called, and `request_activity`/`list_requests` answer what happened
    // before it. A client that wants both calls both — on this same connection,
    // in either order — and an `activity` frame's `step` is deliberately the same
    // shape `request_activity` answers with, so the tail and the stream
    // concatenate.
    watch: (orch: Orchestrator, { events, id, projectId }: any = {}, ctx?: VerbCtx) => {
      if (!ctx?.watch) throw new Error('this transport cannot stream');
      let names: string[] | null = null;
      if (events != null) {
        names = (Array.isArray(events) ? events : [events]).map(String);
        const unknown = names.filter((n: string) => !(n in STREAM_FRAMES));
        if (unknown.length || !names.length) {
          throw new Error(`events must name some of: ${STREAM_FRAME_NAMES.join(', ')}`);
        }
      }
      let taskId = null;
      if (id != null && String(id) !== '') {
        const task = orch.getTask(String(id));
        if (!task) throw new Error('no such request');
        taskId = task.id;
      }
      let pid = null;
      if (projectId != null && String(projectId) !== '') {
        const project = orch.getProject(String(projectId));
        if (!project) throw new Error('no such project');
        pid = project.id;
      }
      ctx.watch({ id: taskId, projectId: pid, events: names });
      return { watching: { events: names ?? STREAM_FRAME_NAMES, id: taskId, projectId: pid } };
    },

    // Stop streaming, keeping the connection for ordinary calls. Not watching is
    // not an error: this is what a client calls to be sure it isn't.
    unwatch: (_orch: Orchestrator, _args: unknown, ctx?: VerbCtx) => {
      ctx?.unwatch?.();
      return { watching: null };
    },

    // Delete one, whatever lifecycle it is in — the one verb that *erases* a
    // request rather than moving it on. deleteTask tears the container and
    // workspace down with it, and a socket cannot ask "are you sure", so the
    // client is expected to make this a deliberate act rather than a keypress.
    delete_request: async (orch: Orchestrator, { id }: ApiArgs = {}) => {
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
// A held-open `watch` connection: what to write frames to it with, and the
// filter it asked for. The filter rides on the connection because the
// connection *is* the subscription.
type Watcher = {
  id: string | null;
  projectId: string | null;
  events: string[] | null;
  destroy(): void;
  write(line: string): void;
};

export function startApiServer(
  { orch, socketPath, log = (_line: string) => {} }:
    { orch: Orchestrator; socketPath: string; log?: (line: string) => void },
) {
  const verbs = apiVerbs();

  // The connections that asked to be streamed (`watch`), each with the filter it
  // asked for. One listener per orchestrator event fans out to all of them,
  // rather than one set of listeners per connection: a client is free to open
  // several, and EventEmitter starts warning about a leak at eleven.
  const watchers = new Set<Watcher>();
  // Which project a request belongs to, for the frames whose event does not say:
  // an activity step carries only its taskId, and a deletion fires once the row is
  // already gone. A task's project never changes, so this is cached — and dropped
  // wholesale once nobody is watching, which is also what keeps a deleted task's
  // entry from outliving it.
  const projects = new Map<string, string | null>();
  const projectOf: ProjectOf = (taskId: string) => {
    if (!projects.has(taskId)) projects.set(taskId, orch.getTask(taskId)?.project_id ?? null);
    return projects.get(taskId) ?? null;
  };

  const emit = (name: string, spec: StreamFrame, ev?: unknown) => {
    if (!watchers.size) return;
    const subject = spec.subject(orch, ev ?? {}, projectOf);
    const targets = [];
    for (const w of watchers) {
      if (w.events && !w.events.includes(name)) continue;
      if (w.id && w.id !== subject.id) continue;
      if (w.projectId && w.projectId !== subject.projectId) continue;
      targets.push(w);
    }
    if (!targets.length) return;
    const data = spec.data(orch, ev ?? {}, subject);
    if (!data) return;
    // Remember the project of a request we have just spoken about, so its
    // deletion — whose event carries nothing but an id — can still name one.
    if (subject.id && subject.projectId) projects.set(subject.id, subject.projectId);
    const frame = `${JSON.stringify({ type: 'event', name, data })}\n`;
    for (const w of targets) w.write(frame);
  };

  // One listener per (event, frame) pair in the table, and nothing else in here
  // knows the orchestrator's event names.
  const listeners: [string, (ev?: unknown) => void][] = [];
  for (const [name, spec] of Object.entries(STREAM_FRAMES)) {
    for (const event of spec.on) {
      const fn = (ev?: unknown) => emit(name, spec, ev);
      orch.on(event, fn);
      listeners.push([event, fn]);
    }
  }

  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  // A socket file left behind by a killed server would make bind fail with
  // EADDRINUSE; nobody is listening on it, so it is ours to clear.
  removeSocketFile(socketPath);

  const server = net.createServer((socket) => {
    socket.on('error', () => socket.destroy()); // a client that vanished mid-reply
    // This connection's subscription, and the two calls the watch verbs reach it
    // through. It is only in `watchers` while it is actually watching.
    const watcher = {
      id: null,
      projectId: null,
      events: null, // null: every kind of frame
      destroy() {
        socket.destroy();
      },
      write(line: string) {
        if (socket.writableLength > WATCH_QUEUE_BYTES) {
          socket.destroy(); // stopped reading: 'close' below takes it out of the set
          return;
        }
        socket.write(line);
      },
    };
    const ctx = {
      watch(filter: Partial<Watcher>) {
        Object.assign(watcher, filter);
        watchers.add(watcher);
      },
      unwatch() {
        watchers.delete(watcher);
        if (!watchers.size) projects.clear();
      },
    };
    socket.on('close', () => ctx.unwatch());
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
        const fn = verbs[cmd as keyof typeof verbs] as
          ((orch: Orchestrator, args: any, ctx?: VerbCtx) => unknown) | undefined;
        if (!fn) {
          socket.write(
            `${JSON.stringify({ type: 'reply', id, ok: false, error: `unknown cmd: ${cmd}` })}\n`,
          );
          continue;
        }
        try {
          const data = await fn(orch, args || {}, ctx);
          socket.write(`${JSON.stringify({ type: 'reply', id, ok: true, data })}\n`);
        } catch (e) {
          const error = errorMessage(e);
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
      for (const [event, fn] of listeners) orch.off(event, fn);
      // A streaming client is by definition still connected, and server.close()
      // only stops accepting — it waits for the open ones. Ours is going away
      // with the process, so end them rather than leave a client reading a socket
      // nobody serves.
      for (const w of watchers) w.destroy();
      watchers.clear();
      server.close();
      removeSocketFile(socketPath);
    },
  };
}

// The socket file, gone: on the way up because a killed server's leftover would
// make bind fail with EADDRINUSE, and on the way down so nothing advertises an
// API that is no longer served. Never an error, since not being there is the
// case this is aiming for.
function removeSocketFile(socketPath: string) {
  try {
    fs.unlinkSync(socketPath);
  } catch {
    // it wasn't there
  }
}

/**
 * The socket, but only while the human wants one. Returns `{ close }`, whichever
 * state it is in.
 *
 * The API is off on a fresh install (settings.ts's `apiEnabled`), because
 * nothing that ships with Greenhouse opens it: it exists for the tools *around*
 * an install (§1), and a machine running none of them is better served by no
 * socket than by one nobody connects to. Configuration → Development is the
 * switch.
 *
 * It is live in both directions. Every settings save emits `config:updated`, so
 * switching the API on starts listening there and then, and switching it off
 * closes the socket and takes its file with it, neither costing a restart of
 * the app nor of anything else this process is doing.
 */
export function serveApiWhileEnabled(
  { orch, socketPath, log = (_line: string) => {} }:
    { orch: Orchestrator; socketPath: string; log?: (line: string) => void },
) {
  let api: ReturnType<typeof startApiServer> | null = null;

  const apply = (settings: Settings | null | undefined) => {
    const wanted = settings?.apiEnabled === true;
    if (wanted === Boolean(api)) return;
    if (wanted) {
      api = startApiServer({ orch, socketPath, log });
    } else {
      api!.close();
      api = null;
      log(`[greenhouse-api] switched off, ${socketPath} removed\n`);
    }
  };

  // A payload carrying no settings says nothing about the switch, so it leaves it
  // alone rather than reading as "off".
  const onConfig = (cfg: { settings?: Settings }) => cfg?.settings && apply(cfg.settings);
  orch.on('config:updated', onConfig);
  apply(orch.getConfig().settings);
  // Starting up switched off, after a run that was switched on and was killed
  // rather than shut down, would otherwise leave that run's socket file sitting
  // there for a client to be refused by.
  if (!api) removeSocketFile(socketPath);

  return {
    close() {
      orch.off('config:updated', onConfig);
      api?.close();
      api = null;
    },
  };
}
