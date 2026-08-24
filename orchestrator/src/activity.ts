// Distill Claude Code stream-json events into a compact, human-readable
// activity feed for the UI (what the agent is doing right now): assistant text,
// tool calls, tool results, and the final result.

function truncate(s, n) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// One-line summary of a tool call's input (command / path / else short JSON).
function summarizeTool(name, input) {
  if (!input || typeof input !== 'object') return '';
  if (typeof input.command === 'string') return truncate(input.command, 160);
  if (typeof input.file_path === 'string') return input.file_path;
  if (typeof input.path === 'string') return input.path;
  if (typeof input.pattern === 'string') return input.pattern;
  if (typeof input.prompt === 'string') return truncate(input.prompt, 120);
  return truncate(JSON.stringify(input), 120);
}

function contentOf(ev) {
  return ev.message?.content ?? ev.content ?? [];
}

// The distiller's per-turn state, and the whole of what it needs beyond one
// event: `saveImage` is where a **visual image read**'s bytes go (the
// orchestrator passes attachments.js's storeActivityImage; without one the
// picture is simply not kept), and `reads` remembers the file each pending
// `Read` names so its result can say which picture it is.
//
// It is state because the two halves of a visual read arrive as two events — the
// call names the file, the result carries the pixels — and `tool_use_id` is what
// pairs them, which is what keeps parallel reads from being attributed to each
// other's files. One per turn (orchestrator.js) or per log (distillLog); an entry
// is dropped as soon as its result consumes it, so an interrupted turn's
// unanswered reads are all that can ever be left in it.
export function distillCtx({ saveImage = null } = {}) {
  return { saveImage, reads: new Map() };
}

// The one tool whose *result* can be a picture rather than text — the agent
// looking at a file rather than reading it. Anything else answering with an
// image (an MCP screenshot tool, say) still gets its picture kept below; it just
// has no path to be labelled with.
const IMAGE_READ_TOOL = 'Read';

// Returns an array of {kind, tool?, text, error?, image?} items for one event (an
// assistant turn may carry several content blocks). Uninteresting events → [].
// `ctx` (distillCtx) is what makes a visual image read's picture come out on the
// item; without it the walk is exactly as it was.
export function distillEvent(ev, ctx = null) {
  if (!ev || typeof ev !== 'object') return [];
  switch (ev.type) {
    case 'assistant': {
      const out = [];
      for (const b of contentOf(ev)) {
        if (b.type === 'text' && b.text?.trim()) out.push({ kind: 'text', text: b.text.trim() });
        else if (b.type === 'tool_use') {
          if (ctx && b.name === IMAGE_READ_TOOL && typeof b.input?.file_path === 'string')
            ctx.reads.set(b.id, b.input.file_path);
          out.push({ kind: 'tool', tool: b.name, text: summarizeTool(b.name, b.input) });
        }
      }
      return out;
    }
    case 'user': {
      for (const b of contentOf(ev)) {
        if (b.type === 'tool_result') {
          const blocks = Array.isArray(b.content) ? b.content : [];
          const txt = typeof b.content === 'string' ? b.content : blocks.map((c) => c.text || '').join('');
          const item = { kind: 'result', text: truncate(txt, 240), error: !!b.is_error };
          const readPath = ctx?.reads.get(b.tool_use_id);
          ctx?.reads.delete(b.tool_use_id);
          const picture = blocks.find((c) => c?.type === 'image' && c.source?.type === 'base64');
          if (picture) {
            // A visual read's result has no text — the picture *is* it, which is
            // why this step used to render as a blank line. Name the file it is
            // of instead: that reads as the result of the `Read` above it, and it
            // is also what pairs the two rows in the app's feed, where the
            // picture is shown on the path (ActivityPane's mergeImageReads).
            if (!item.text && readPath) item.text = readPath;
            const url = ctx?.saveImage?.(picture.source.data, picture.source.media_type);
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
// whose activity.jsonl predates it — orchestrator.js's readActivityItems), and a
// read must not write into the attachments store. Visual reads still name their
// file, they just have no picture to show.
export function distillLog(text, limit = 400) {
  const ctx = distillCtx();
  const items = [];
  for (const line of String(text).split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let ev;
    try {
      ev = JSON.parse(s);
    } catch {
      continue;
    }
    for (const it of distillEvent(ev, ctx)) items.push(it);
  }
  return items.length > limit ? items.slice(-limit) : items;
}
