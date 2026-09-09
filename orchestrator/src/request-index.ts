// The per-project **request index** (design/mcp-contract.md §4.7): a snapshot of
// the other requests filed against this project, handed to a task's container as
// a plain JSON file so the agent can look up earlier work — "was this done
// before?", "which request produced this commit?" — instead of guessing or being
// handed the whole `~/.greenhouse` directory as a context mount.
//
// Why a file and not a call back to the host: the MCP channel is one-way by
// design (every tool appends a line to `.agent/signals.jsonl`, which the host
// tails — mcp-contract.md §3), so an in-container tool has no way to *ask* the
// orchestrator anything. `/workspace` is a host bind mount, though, so the host
// can put the answer there before the turn starts, exactly the way it already
// drops `turn.json` for the per-turn tool gate. The searching happens
// in-container (sandbox/mcp-server/server.js) against this snapshot, so a query
// costs the agent no round-trip and the host no request handler.
//
// This module is the *building* half, kept out of orchestrator.ts because it's
// pure data shaping with a couple of interesting rules (what counts as a
// request, which commits are attributable to it, how much text to carry) that
// are worth testing on their own.

// How much of each text field the snapshot carries. The file is never read into
// the agent's context whole — only the matches of a query are — so these are
// about keeping the *result* of a query readable, not about the file size.
const REQUEST_CHARS = 4000;
const SUMMARY_CHARS = 2000;

// A DRAFT is a compose form the human hasn't sent yet: no agent has seen it, it
// has no commits, and its text is mid-sentence as often as not. Everything else
// is real history worth finding, including the requests that were abandoned or
// failed — "we tried that and dropped it" is context too, and `status` says so.
import type { TaskRow } from './rows.ts';

const EXCLUDED_LIFECYCLES = new Set(['DRAFT']);

// Free text in the DB references attachments (mcp-contract.md §7): a screenshot
// or a file is an `attachment://` URL, a linked doc a `repo-file://` one, and a
// screenshot pasted before those went into the store an inline `data:` URI. All
// of them are noise to a reader that only wants the words, and the last would
// blow the snapshot up on its own — the request texts of this repo's own 220
// requests were 5.5 MB, nearly all of it base64. Collapse each to a short
// marker.
export function stripAttachments(text: unknown): string {
  return String(text || '')
    .replace(/!\[[^\]]*\]\(\s*(?:data:|attachment:|repo-file:)[^)]*\)/gi, '[image]')
    .replace(/\[([^\]]*)\]\(\s*(?:data:|attachment:|repo-file:)[^)]*\)/gi, '[$1]')
    .replace(/data:[a-z0-9/+.-]+;base64,[A-Za-z0-9+/=]+/gi, '[data]')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function excerpt(text: unknown, max: number): string {
  const s = stripAttachments(text);
  return s.length > max ? s.slice(0, max).trimEnd() + '…' : s;
}

// Which commits in the *host repo* are this request's. Only integrated work
// qualifies: a MERGED request's commits are the range its merge fast-forwarded
// the base over (adopted_base_sha..adopted_sha), an ADOPTED one's are represented
// by the branch tip that was fetched in. A request still in flight has its
// commits only in its own clone — not reachable from the host repo, and rewritten
// by every force-push — so it reports none, and `status` is what tells a reader
// why.
//
// `commitsInRange` is supplied by the caller (Orchestrator#writeRequestIndex
// derives it from one `git log` over the base branch); a request whose range
// isn't on that branch — adopted to a side branch, or merged before the base was
// this branch — falls back to its recorded tip.
export function requestCommits(
  task: Pick<TaskRow, 'adopted_sha' | 'adopted_base_sha'>,
  commitsInRange: ((from: string | null, to: string) => string[]) | null | undefined,
): string[] {
  if (!task.adopted_sha) return [];
  const range = commitsInRange
    ? commitsInRange(task.adopted_base_sha, task.adopted_sha)
    : null;
  return range && range.length ? range : [task.adopted_sha];
}

// Build the snapshot for one task's container. `tasks` are the project's task
// rows (raw, so with request_text), `summaryFor(id)` returns that request's last
// agent submission reply, and `selfId` is the task the snapshot is *for* — it is
// left out entirely, so an agent can never find its own request in here and
// mistake it for prior art.
// One request as the in-container `find_requests` tool sees it
// (design/mcp-contract.md §4.7).
export type IndexedRequest = {
  id: string;
  title: string;
  status: string;
  base: string;
  branch: string | null;
  created: number;
  updated: number;
  request: string;
  summary: string;
  commits: string[];
};

// The task-row columns buildRequestIndex actually reads. writeRequestIndex
// (orchestrator.ts) runs on every turn's start path and used to hand this a
// `SELECT *` row. That row's `activity_log` column alone measured 23 MB across
// one project's 438 requests, read from SQLite and discarded on every turn.
// Naming the subset it needs keeps that column (and the other bulky ones) out of
// the query, and keeps the function honest about its inputs.
export type IndexInputTask = Pick<
  TaskRow,
  | 'id'
  | 'title'
  | 'lifecycle'
  | 'base_branch'
  | 'adopted_branch'
  | 'adopted_sha'
  | 'adopted_base_sha'
  | 'request_text'
  | 'created_at'
  | 'updated_at'
>;

export function buildRequestIndex({ tasks, summaryFor, commitsInRange, selfId, projectId }: {
  tasks: IndexInputTask[];
  summaryFor?: (id: string) => string | null;
  commitsInRange?: (from: string | null, to: string) => string[];
  selfId: string;
  projectId: string;
}) {
  const requests: IndexedRequest[] = [];
  for (const t of tasks) {
    if (t.id === selfId) continue;
    if (EXCLUDED_LIFECYCLES.has(t.lifecycle)) continue;
    requests.push({
      id: t.id,
      title: t.title,
      status: t.lifecycle,
      base: t.base_branch,
      branch: t.adopted_branch || null,
      created: t.created_at,
      updated: t.updated_at,
      request: excerpt(t.request_text, REQUEST_CHARS),
      summary: excerpt(summaryFor ? summaryFor(t.id) : '', SUMMARY_CHARS),
      commits: requestCommits(t, commitsInRange),
    });
  }
  // Newest first: the order a reader wants when a query matches broadly, and the
  // order `find_requests` falls back to when it isn't given anything to match.
  requests.sort((a, b) => b.updated - a.updated);
  return { project: projectId, self: selfId, requests };
}
