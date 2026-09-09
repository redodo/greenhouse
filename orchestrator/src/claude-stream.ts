// Reading Claude Code's stream-json events for the two things the orchestrator
// derives from them beyond the activity feed: how much context the session is
// holding, and whether a turn came back rate-limited. Kept apart from
// orchestrator.ts so ClaudeSession (claude-session.ts) can classify its own
// turns without importing the orchestrator, and re-exported from orchestrator.ts
// for the tests that pin these two rules.
import { RATE_LIMIT_DEFAULT_BACKOFF_MS, RATE_LIMIT_RESET_MARGIN_MS } from './agent-session.ts';
import type { StreamEvent } from './activity.ts';

const now = () => Date.now();

// A Claude Code `assistant`/`result`/`init` event, as the usage accounting and
// rate-limit classification read it: activity.ts's StreamEvent plus the token
// counts and cost only these read.
export type UsageEvent = StreamEvent & {
  parent_tool_use_id?: string;
  message?: { id?: string; usage?: Record<string, number>; model?: string };
  // On the `system`/`init` event: which model this session resolved to.
  subtype?: string;
  model?: string;
  // On a `system`/`thinking_tokens` event: the CLI's running estimate of the
  // tokens the model has thought so far on the step it is reasoning about.
  estimated_tokens?: number;
  // On the terminal `result` event: what the whole turn cost, cumulatively.
  total_cost_usd?: number;
  session_id?: string;
  api_error_status?: number;
};

// The session's current context length, off one `assistant` event: every token
// that message's request carried in its prompt, cached or not. That sum is the
// prompt's length, the same number Claude Code's own /context reports. null
// when the event says nothing about it: a subagent message (parent_tool_use_id
// set) carries its own much smaller context, and an event with no usage (the
// terminal `result`) measures nothing.
export function sessionContext(ev: UsageEvent) {
  if (ev.parent_tool_use_id) return null;
  const u = ev.message?.usage || {};
  const context = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  return context > 0 ? context : null;
}

// The reset time a rate-limit message states, as epoch ms, or null. Claude Code
// writes the clock with minutes ("resets 4:30pm (UTC)") and, when they are zero,
// without them ("resets 6pm (UTC)"). An hour with neither minutes nor a meridiem
// ("resets 6") is genuinely ambiguous, so it returns null and the caller backs
// off. The clock is UTC and the answer is its next occurrence.
export function parseResetClock(msg: string, at = now()) {
  const m = msg.match(/resets\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (!m) return null;
  const [, hh, mm, ap] = m;
  if (mm === undefined && ap === undefined) return null;
  let h = Number(hh);
  const min = mm === undefined ? 0 : Number(mm);
  if (ap) {
    const pm = ap.toLowerCase() === 'pm';
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  if (h > 23 || min > 59) return null;
  const d = new Date(at);
  d.setUTCHours(h, min, 0, 0);
  const t = d.getTime();
  return t <= at ? t + 24 * 60 * 60 * 1000 : t; // already passed today → tomorrow
}

// Classify a `result` event as rate-limited (api_error_status 429 / "…limit…"),
// answering {resetAt, message}, or not (null). Only an errored result counts:
// the /limit/i fallback is tested against whatever the agent last wrote, and a
// turn that ended fine after a reply mentioning a limit must not be requeued.
export function rateLimitFromResult(ev: StreamEvent, at = now()) {
  if (!ev || ev.type !== 'result' || !ev.is_error) return null;
  const msg = String(ev.result || '');
  const isRl = (ev as UsageEvent).api_error_status === 429 || /limit/i.test(msg);
  if (!isRl) return null;
  const stated = parseResetClock(msg, at);
  const resetAt = stated === null ? at + RATE_LIMIT_DEFAULT_BACKOFF_MS : stated + RATE_LIMIT_RESET_MARGIN_MS;
  return { resetAt, message: msg || 'rate limited' };
}
