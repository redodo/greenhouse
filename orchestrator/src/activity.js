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

// Returns an array of {kind, tool?, text, error?} items for one event (an
// assistant turn may carry several content blocks). Uninteresting events → [].
export function distillEvent(ev) {
  if (!ev || typeof ev !== 'object') return [];
  switch (ev.type) {
    case 'assistant': {
      const out = [];
      for (const b of contentOf(ev)) {
        if (b.type === 'text' && b.text?.trim()) out.push({ kind: 'text', text: b.text.trim() });
        else if (b.type === 'tool_use')
          out.push({ kind: 'tool', tool: b.name, text: summarizeTool(b.name, b.input) });
      }
      return out;
    }
    case 'user': {
      for (const b of contentOf(ev)) {
        if (b.type === 'tool_result') {
          const txt =
            typeof b.content === 'string'
              ? b.content
              : Array.isArray(b.content)
                ? b.content.map((c) => c.text || '').join('')
                : '';
          return [{ kind: 'result', text: truncate(txt, 240), error: !!b.is_error }];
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
export function distillLog(text, limit = 400) {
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
    for (const it of distillEvent(ev)) items.push(it);
  }
  return items.length > limit ? items.slice(-limit) : items;
}
