// The orchestrator → app half of the stdio protocol (bin/server.ts): one JSON
// line per reply or event on stdout, and — this file's actual job — what happens
// when the app can't read them as fast as we write them.
//
// Nothing about writing to a pipe is synchronous. The Electron main process
// JSON.parses every line and re-serializes it over IPC to each window, so when
// it falls behind, `stdout.write()` returns false and Node queues everything
// written after that *in this process's heap*, with no ceiling. Meanwhile the
// producer is a firehose: one `agent:activity` per stream-json line of a turn,
// and (before the throttle in orchestrator.ts's `emitUsage`) one whole task row
// per assistant message — a row that carries `request_text`, i.e. the human's
// pasted screenshots as inline `data:` URIs. That is how the process reaches its
// 4 GiB heap cap without anything holding a single big object; same family of
// bug as the unbounded stream captures (see podman.ts's `run`).
//
// So every write goes through a queue that is bounded by construction:
//
//   - A **reply** is never coalesced and never dropped — a renderer promise is
//     awaiting each one, forever if it goes missing.
//   - A **snapshot** event ("X changed, here it is / reload it": `task:updated`,
//     `checks:updated`, `thread:updated`, …) has a `key`, and a newer payload
//     replaces the queued one *in place* — collapsing a congested burst to one
//     event per key. In place, not appended at the tail, so a task row can never
//     overtake an append or a delete that was queued after it.
//   - A snapshot event marked `merge` carries a **partial** payload
//     (`task:updated`: the task row minus the fat columns that didn't change —
//     see the orchestrator's emitTask), so "newer wins" is per *field*: the
//     queued payload is merged into, not substituted, or the one event that
//     carried the megabyte `request_text` would be the one thrown away.
//   - An **append** event (`message:added`, `agent:activity`) has no key: kept,
//     in order, never merged.
//   - A **delete** clears everything still queued for that entity and tombstones
//     it for the rest of the congested period, so no coalesced update can land
//     after it and resurrect a row the app has already forgotten.
//   - A hard byte ceiling sheds the oldest `droppable` entries (the ones with
//     another way to reach the app) and the flush then announces the gap as
//     `stream:dropped`, which the activity feed answers by refetching.

const MAX_QUEUE_BYTES = 8 * 1024 * 1024;
// Queue slots (holes included) tolerated before the queue is compacted — see
// `compact`. Bounds the array itself, not just what it points at.
const MAX_QUEUE_SLOTS = 64 * 1024;

// Emitted by this writer itself (no orchestrator event of this name): the byte
// ceiling shed `count` events, so a listener whose feed has a gap should refetch
// from the authoritative source instead of trusting what it accumulated.
export const STREAM_DROPPED = 'stream:dropped';

// How each event behaves under congestion; anything absent from this table is a
// plain append. `key` marks a snapshot event (latest payload per key wins),
// `merge` marks one whose payload is a partial of what it describes (so
// coalescing merges field-by-field instead of substituting), `scope` names the
// task/project it belongs to (so that entity's delete can clear it), `tombstone`
// marks the delete itself, `droppable` marks an event the byte ceiling may shed —
// only ones the app can recover by refetching: an activity item is also a line in
// the task's activity.jsonl, a check's output snapshot is also a column
// `getReview` returns, an image build's log tail is also what
// `taskImageBuildLog` answers.
// The payload of any event this table describes: the fields it reads off one to
// coalesce it, all optional because each event carries only its own.
export type EventPayload = {
  id?: string;
  taskId?: string;
  projectId?: string;
  threadId?: string;
  questionId?: string;
  checkId?: string;
  queryId?: string;
  message?: { id?: string; [key: string]: unknown };
  suggestion?: { id?: string; [key: string]: unknown };
  // Whatever else the event is about. Only the fields above are read here —
  // everything else rides through to the app untouched, and an event is free to
  // carry it without this table having to know.
  [key: string]: unknown;
};

// How one event behaves under congestion.
export type EventBehavior = {
  key?: (d?: EventPayload) => string | undefined;
  scope?: (d?: EventPayload) => string | undefined;
  merge?: boolean;
  tombstone?: boolean;
  droppable?: boolean;
};

export const EVENT_BEHAVIOR: Record<string, EventBehavior> = {
  'task:updated': { key: (d?: EventPayload) => d?.id, scope: (d?: EventPayload) => d?.id, merge: true },
  'task:usage': { key: (d?: EventPayload) => d?.taskId, scope: (d?: EventPayload) => d?.taskId },
  'task:image_build': { key: (d?: EventPayload) => d?.taskId, scope: (d?: EventPayload) => d?.taskId, droppable: true },
  // The agent display's newest frame (agent-display.ts): only the latest is worth
  // showing, and a shed one is what `taskDisplayFrame` answers.
  'task:display': { key: (d?: EventPayload) => d?.taskId, scope: (d?: EventPayload) => d?.taskId, droppable: true },
  // A fragment of the agent display's video: an append, since a player needs
  // every one, but droppable, since a player that misses one restarts from
  // `taskDisplayVideo`, which holds the fragments since the last keyframe.
  'task:display_video': { scope: (d?: EventPayload) => d?.taskId, droppable: true },
  'task:deleted': { scope: (d?: EventPayload) => d?.taskId, tombstone: true },
  'thread:updated': { key: (d?: EventPayload) => `${d?.taskId}/${d?.threadId ?? ''}`, scope: (d?: EventPayload) => d?.taskId },
  'side_question:updated': {
    key: (d?: EventPayload) => `${d?.taskId}/${d?.questionId ?? ''}`,
    scope: (d?: EventPayload) => d?.taskId,
  },
  'checks:updated': { key: (d?: EventPayload) => d?.taskId, scope: (d?: EventPayload) => d?.taskId },
  'checks:output': { key: (d?: EventPayload) => `${d?.taskId}/${d?.checkId}`, scope: (d?: EventPayload) => d?.taskId, droppable: true },
  'agent:activity': { scope: (d?: EventPayload) => d?.taskId, droppable: true },
  // The reasoning phase's running token estimate, one to two a second while
  // the model thinks: only the newest is worth delivering, and one shed under
  // congestion is replaced by the next before anyone reads it (or by the step
  // that ends the phase, which the app treats as its end).
  'agent:thinking': { key: (d?: EventPayload) => d?.taskId, scope: (d?: EventPayload) => d?.taskId, droppable: true },
  'message:added': { scope: (d?: EventPayload) => d?.taskId },
  'message:updated': { key: (d?: EventPayload) => d?.message?.id, scope: (d?: EventPayload) => d?.taskId },
  'preview:added': { scope: (d?: EventPayload) => d?.taskId },
  'task_suggestion:added': { scope: (d?: EventPayload) => d?.taskId },
  'task_suggestion:updated': { key: (d?: EventPayload) => d?.suggestion?.id, scope: (d?: EventPayload) => d?.taskId },
  'lsp:status': { key: (d?: EventPayload) => d?.queryId },
  'project:updated': { key: (d?: EventPayload) => d?.id, scope: (d?: EventPayload) => d?.id },
  'project:deleted': { scope: (d?: EventPayload) => d?.projectId, tombstone: true },
  // Process-wide singletons: the payload is the whole current state each time.
  'usage:updated': { key: () => '' },
  'token:updated': { key: () => '' },
  'accounts:updated': { key: () => '' },
  'claude:updated': { key: () => '' },
  'config:updated': { key: () => '' },
};

const APPEND: EventBehavior = {};

// `stream` is anything with Node's writable contract (process.stdout in the
// server, a socket/fake in the tests). `onOverflow` is called once per congested
// period if the ceiling is reached and nothing droppable is left to shed — the
// queue then grows, because the alternative is losing a reply.
// Anything with the part of Node's writable contract this uses.
export type EventStream = {
  write(chunk: string): boolean;
  once(event: 'drain', listener: () => void): unknown;
};

// A frame on the way out. `ready` is the one-off handshake, `event` is something
// the orchestrator raised, `reply` answers a command. Only an event is ever
// coalesced or shed; a reply is never dropped, merged or reordered.
export type OutgoingFrame = {
  type: 'ready' | 'event' | 'reply';
  name?: string;
  // An event's payload is one of the shapes above; a reply's is whatever the
  // command answered with, which only the app knows how to read.
  data?: unknown;
  id?: number | null;
  ok?: boolean;
  error?: string;
};

// One queued line: the frame to write, and what it was about.
type Entry = {
  // The whole frame, newline included: what goes on the wire, and what its
  // length is charged against the byte ceiling.
  line: string;
  // Set for a snapshot event, so a newer one can replace it in place.
  mapKey: string | null;
  // The task or project it belongs to, so that entity's delete can clear it.
  scope?: string;
  droppable?: boolean;
  // Set on `task:updated`, whose payload is a partial row rather than a whole one.
  merge?: boolean;
  data?: EventPayload;
};

export function createEventWriter(
  stream: EventStream,
  { maxQueueBytes = MAX_QUEUE_BYTES, onOverflow }:
    { maxQueueBytes?: number; onOverflow?: (bytes: number) => void } = {},
) {
  // Entries oldest-first; a removed one becomes a null hole rather than a splice
  // (removals happen mid-queue and a shift/splice per event is O(n) memmove on a
  // queue this long). `head` is the next entry to write; both reset on drain.
  const queue: (Entry | null)[] = [];
  let head = 0;
  // How far `shed` has already looked. Only ever forward: an entry it passed is
  // written, a hole, or not droppable, and none of those can change — without
  // this, a long congested period rescans the growing null prefix per drop.
  let shedFrom = 0;
  const keyed = new Map<string, Entry>(); // `${name} ${key}` → entry, for in-place coalescing
  const tombstoned = new Set<string>();
  let bytes = 0;
  let blocked = false;
  let dropped = 0;
  let warned = false;

  const forget = (entry: Entry) => {
    bytes -= entry.line.length;
    if (entry.mapKey && keyed.get(entry.mapKey) === entry) keyed.delete(entry.mapKey);
  };

  // Everything still queued for a deleted entity: the app is about to forget the
  // row, so these are pure waste (and, for a task, the fattest waste there is).
  // Not counted as dropped — there's nothing for anyone to refetch.
  const clearScope = (scope: string) => {
    for (let i = head; i < queue.length; i++) {
      const e = queue[i];
      if (e && e.scope === scope) {
        forget(e);
        queue[i] = null;
      }
    }
  };

  const shed = () => {
    let i = Math.max(head, shedFrom);
    for (; i < queue.length && bytes > maxQueueBytes; i++) {
      const e = queue[i];
      if (!e || !e.droppable) continue;
      forget(e);
      queue[i] = null;
      dropped++;
    }
    shedFrom = i;
    if (queue.length - head > MAX_QUEUE_SLOTS) compact();
    if (bytes > maxQueueBytes && !warned) {
      warned = true;
      onOverflow?.(bytes);
    }
  };

  // Written and shed entries leave holes that only the drain clears, and a
  // congestion long enough to shed is long enough for the holes alone to be
  // worth something. Squeeze them out; the queued entries keep their order and
  // identity (`keyed` points at the same objects).
  const compact = () => {
    const kept = [];
    for (let i = head; i < queue.length; i++) if (queue[i]) kept.push(queue[i]);
    queue.length = 0;
    for (const e of kept) queue.push(e);
    head = 0;
    shedFrom = 0; // re-examining a kept entry is harmless, and there are few
  };

  const enqueue = (entry: Entry) => {
    queue.push(entry);
    bytes += entry.line.length;
    if (entry.mapKey) keyed.set(entry.mapKey, entry);
  };

  const flush = () => {
    for (;;) {
      if (head >= queue.length && dropped) {
        enqueue({
          line: JSON.stringify({ type: 'event', name: STREAM_DROPPED, data: { count: dropped } }) + '\n',
          mapKey: null,
        });
        dropped = 0;
      }
      if (head >= queue.length) break;
      const e = queue[head++];
      if (!e) continue;
      forget(e);
      if (!stream.write(e.line)) {
        stream.once('drain', flush);
        return;
      }
    }
    // Fully drained: back to writing straight through, and the tombstones that
    // only existed to order the queue go with it.
    queue.length = 0;
    head = 0;
    shedFrom = 0;
    bytes = 0;
    keyed.clear();
    tombstoned.clear();
    warned = false;
    blocked = false;
  };

  // Either half of the protocol: an event the orchestrator raised, or a reply to
  // a command the app sent. Coalescing only ever applies to the first — a reply
  // is never dropped, merged or reordered.
  const send = (obj: OutgoingFrame) => {
    const behavior = (obj.type === 'event' && obj.name ? EVENT_BEHAVIOR[obj.name] : undefined) || APPEND;
    const payload = obj.data as EventPayload | undefined;
    const scope = behavior.scope ? behavior.scope(payload) : undefined;
    if (blocked && scope !== undefined) {
      if (behavior.tombstone) {
        tombstoned.add(scope);
        clearScope(scope);
      } else if (tombstoned.has(scope)) {
        return; // deleted mid-congestion; this update would resurrect it
      }
    }
    const line = JSON.stringify(obj) + '\n';
    if (!blocked) {
      if (!stream.write(line)) {
        blocked = true;
        stream.once('drain', flush);
      }
      return;
    }
    const mapKey = behavior.key ? `${obj.name} ${behavior.key(payload)}` : null;
    const prev = mapKey ? keyed.get(mapKey) : null;
    if (prev) {
      // Same key, still unsent: this payload supersedes it, at its queue slot.
      // Unless it's a partial one (`merge`), which only supersedes the fields it
      // actually carries — the rest of the queued payload still stands, and
      // substituting it wholesale would throw away the one event that carried
      // the fat column.
      let next = line;
      if (behavior.merge) {
        prev.data = { ...prev.data, ...payload };
        next = JSON.stringify({ ...obj, data: prev.data }) + '\n';
      }
      bytes += next.length - prev.line.length;
      prev.line = next;
      return;
    }
    // `data` is kept for a mergeable entry only: the next payload for that key
    // has to be merged into the fields this one carries. Everything else holds
    // nothing but its serialized line. (The retained object doesn't count toward
    // `bytes` — a partial row is a few hundred bytes, and there's at most one
    // queued per task.)
    enqueue({ line, mapKey, scope, droppable: !!behavior.droppable, data: behavior.merge ? payload : undefined });
    if (bytes > maxQueueBytes) shed();
  };

  // For the bench/tests: what the queue is holding right now.
  const stats = () => {
    let queued = 0;
    for (let i = head; i < queue.length; i++) if (queue[i]) queued++;
    return { blocked, queued, bytes, dropped };
  };

  return { send, stats };
}
