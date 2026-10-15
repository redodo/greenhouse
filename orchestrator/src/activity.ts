// Distill Claude Code stream-json events into a compact, human-readable
// activity feed for the UI (what the agent is doing right now): assistant text,
// tool calls, tool results, and the final result. Thinking blocks are dropped:
// the reasoning phase is reported as live status instead (ClaudeSession's
// `thinking` AgentEvent, off the `system`/`thinking_tokens` events), because a
// feed row per thought would put the model's scratch work in the human's log.

function truncate(value: unknown, n: number): string {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// One-line summary of a tool call's input (command / path / else short JSON).
function summarizeTool(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const i = input as Record<string, unknown>;
  if (typeof i.command === 'string') return truncate(i.command, 160);
  if (typeof i.file_path === 'string') return i.file_path;
  if (typeof i.path === 'string') return i.path;
  if (typeof i.pattern === 'string') return i.pattern;
  if (typeof i.prompt === 'string') return truncate(i.prompt, 120);
  return truncate(JSON.stringify(input), 120);
}

// One Claude Code stream-json event, as far as this file reads it. The stream is
// the CLI's, not ours, so everything is optional and the walk below checks what
// it uses rather than assuming the schema.
export type StreamEvent = {
  type?: string;
  message?: { content?: ContentBlock[] };
  content?: ContentBlock[] | string;
  result?: unknown;
  is_error?: boolean;
};

export type ContentBlock = {
  type?: string;
  text?: string;
  name?: string;
  id?: string;
  input?: unknown;
  content?: ContentBlock[] | string;
  is_error?: boolean;
  tool_use_id?: string;
  source?: { type?: string; data?: string; media_type?: string };
};

// One row of the activity feed the app renders.
export type ActivityItem = {
  kind: 'text' | 'tool' | 'result' | 'done';
  text: string;
  tool?: string;
  error?: boolean;
  image?: string;
};

function contentOf(ev: StreamEvent): ContentBlock[] {
  const c = ev.message?.content ?? ev.content ?? [];
  return Array.isArray(c) ? c : [];
}

// The distiller's per-turn state, and the whole of what it needs beyond one
// event: `saveImage` is where a **visual image read**'s bytes go (the
// orchestrator passes attachments.ts's storeActivityImage; without one the
// picture is simply not kept), and `reads` remembers the file each pending
// `Read` names so its result can say which picture it is.
//
// It is state because the two halves of a visual read arrive as two events — the
// call names the file, the result carries the pixels — and `tool_use_id` is what
// pairs them, which is what keeps parallel reads from being attributed to each
// other's files. One per turn (orchestrator.ts) or per log (distillLog); an entry
// is dropped as soon as its result consumes it, so an interrupted turn's
// unanswered reads are all that can ever be left in it.
export type DistillCtx = {
  saveImage: ((data: string, mediaType: string) => string | null) | null;
  reads: Map<string, string>;
};

export function distillCtx({ saveImage = null }: Partial<DistillCtx> = {}): DistillCtx {
  return { saveImage, reads: new Map() };
}

// The one tool whose *result* can be a picture rather than text — the agent
// looking at a file rather than reading it. Anything else answering with an
// image (an MCP screenshot tool, say) still gets its picture kept below; it just
// has no path to be labelled with.
const IMAGE_READ_TOOL = 'Read';

// The name Claude Code gives its server-side advisor tool.
const ADVISOR_TOOL = 'advisor';

// Returns an array of {kind, tool?, text, error?, image?} items for one event (an
// assistant turn may carry several content blocks). Uninteresting events → [].
// `ctx` (distillCtx) is what makes a visual image read's picture come out on the
// item; without it the walk is exactly as it was.
export function distillEvent(ev: StreamEvent, ctx: DistillCtx | null = null): ActivityItem[] {
  if (!ev || typeof ev !== 'object') return [];
  switch (ev.type) {
    case 'assistant': {
      const out: ActivityItem[] = [];
      for (const b of contentOf(ev)) {
        if (b.type === 'text' && b.text?.trim()) out.push({ kind: 'text', text: b.text.trim() });
        else if (b.type === 'tool_use') {
          if (ctx && b.name === IMAGE_READ_TOOL && typeof (b.input as { file_path?: unknown })?.file_path === 'string')
            ctx.reads.set(b.id!, (b.input as { file_path: string }).file_path);
          out.push({ kind: 'tool', tool: b.name, text: summarizeTool(b.input) });
        }
        // The advisor tool (design/advisor-spike.md) runs on the API's side, so
        // its call is a `server_tool_use` block and its result arrives in the
        // same assistant message as an encrypted `advisor_tool_result`. The call
        // takes no input and the advice cannot be read, so the row only records
        // that the agent consulted it.
        else if (b.type === 'server_tool_use' && b.name === ADVISOR_TOOL) {
          out.push({ kind: 'tool', tool: b.name, text: 'consulted the advisor model' });
        }
      }
      return out;
    }
    case 'user': {
      for (const b of contentOf(ev)) {
        if (b.type === 'tool_result') {
          const blocks = Array.isArray(b.content) ? b.content : [];
          const txt = typeof b.content === 'string' ? b.content : blocks.map((c: ContentBlock) => c.text || '').join('');
          const item: ActivityItem = { kind: 'result', text: truncate(txt, 240), error: !!b.is_error };
          const readPath = b.tool_use_id ? ctx?.reads.get(b.tool_use_id) : undefined;
          if (b.tool_use_id) ctx?.reads.delete(b.tool_use_id);
          const picture = blocks.find((c: ContentBlock) => c?.type === 'image' && c.source?.type === 'base64');
          if (picture) {
            // A visual read's result has no text — the picture *is* it, which is
            // why this step used to render as a blank line. Name the file it is
            // of instead: that reads as the result of the `Read` above it, and it
            // is also what pairs the two rows in the app's feed, where the
            // picture is shown on the path (ActivityPane's mergeImageReads).
            if (!item.text && readPath) item.text = readPath;
            const url = ctx?.saveImage?.(picture.source!.data!, picture.source!.media_type!);
            if (url) item.image = url;
          }
          return [item];
        }
      }
      return [];
    }
    case 'result':
      return [{ kind: 'done', text: truncate(ev.result, 240), error: !!ev.is_error }];
    default:
      return [];
  }
}

// Distill a whole stream-json log (newline-delimited) into a feed. Caps output
// to the last `limit` items so the payload stays bounded on long turns.
//
// Its own ctx, with no `saveImage`: this runs on a *read* (backfilling a task
// whose activity.jsonl predates it — orchestrator.ts's readActivityItems), and a
// read must not write into the attachments store. Visual reads still name their
// file, they just have no picture to show.
export function distillLog(text: unknown, limit = 400): ActivityItem[] {
  const ctx = distillCtx();
  const items: ActivityItem[] = [];
  for (const line of String(text).split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let ev: StreamEvent;
    try {
      ev = JSON.parse(s);
    } catch {
      continue;
    }
    for (const it of distillEvent(ev, ctx)) items.push(it);
  }
  return items.length > limit ? items.slice(-limit) : items;
}
