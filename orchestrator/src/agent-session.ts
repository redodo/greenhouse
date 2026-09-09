// The boundary between the orchestrator and the CLI that runs a task's agent.
//
// Everything the orchestrator does between "a turn is due" and "the turn ended"
// goes through an AgentSession: one long-lived process per task, spawned into
// the task's container, kept alive between turns (frozen with `podman pause`)
// and driven turn by turn. Two implementations exist, one per vendor:
// ClaudeSession (claude-session.ts) over Claude Code's stream-json stdio, and
// CodexSession (codex-session.ts) over Codex's JSON-RPC app-server. Each reads
// its own CLI's stream and reports the same normalised events, so runTurn in
// orchestrator.ts has no idea which CLI it is talking to. design/codex-support.md
// §3 is the design this implements.
import type { ChildProcess } from 'node:child_process';
import type { ActivityItem } from './activity.ts';

// Which CLI an account signs into and a task runs under. A task's vendor is
// copied from its account at creation (createTask) because an account can be
// removed later while the task's on-disk conversation stays one CLI's and
// cannot be handed to the other. `null` on a row from before the column
// existed means Claude, the only vendor there was.
export type Vendor = 'claude' | 'codex';
export const VENDORS: readonly Vendor[] = ['claude', 'codex'];
export const VENDOR_LABEL: Record<Vendor, string> = { claude: 'Claude Code', codex: 'Codex' };

export function isVendor(v: unknown): v is Vendor {
  return v === 'claude' || v === 'codex';
}

export function vendorOf(row: { vendor?: string | null } | null | undefined): Vendor {
  return row?.vendor === 'codex' ? 'codex' : 'claude';
}

// What a session reports while a turn runs, in vendor-neutral terms.
export type AgentEvent =
  // The CLI is running this turn rather than still being launched, so runTurn
  // drops the launching phase. Each driver reports it at its own first proof of
  // that: the first stream line of the turn (Claude), or the reply accepting
  // turn/start (Codex).
  | { kind: 'started' }
  // Which model the CLI resolved this session to, with its display name when
  // the CLI knows one (Codex's catalogue); null leaves the naming to the
  // orchestrator (Claude's ids are parsed by model-name.ts).
  | { kind: 'model'; id: string; name: string | null }
  // One request's worth of tokens, as a delta: `input` is the uncached part of
  // the prompt, `cacheRead`/`cacheWrite` the cached parts, `output` everything
  // generated (reasoning included). `context` is a level rather than a delta:
  // the whole prompt of the latest main-thread request, or null when this event
  // says nothing about it (a subagent's request, an event without usage).
  | { kind: 'usage'; input: number; output: number; cacheRead: number; cacheWrite: number; context: number | null }
  // Money, where the CLI reports any (Claude Code does; Codex reports none).
  | { kind: 'cost'; usd: number }
  // The model is reasoning before its next step, and this is how far it has
  // got. Reasoning is the one phase of a turn the activity feed has no row for
  // (activity.ts drops thinking blocks, codexActivity drops reasoning items), so
  // a turn that spends a minute reading its context before its first tool call
  // showed nothing at all. `tokens` is the CLI's running estimate of the tokens
  // thought so far on this step (Claude Code's `system`/`thinking_tokens`
  // events, one every 50 to 100 tokens), or null from a CLI that reports the
  // phase but not its size (Codex's `reasoning` item). Nothing reports the
  // phase over: the step it produces follows as activity, and that is what
  // replaces it.
  | { kind: 'thinking'; tokens: number | null }
  // Activity-feed rows distilled from the stream (activity.ts's shape).
  | { kind: 'activity'; items: ActivityItem[] };

// A rate limit the turn ran into: when to try again, and the CLI's own words.
export type RateLimitHit = { resetAt: number; message: string };

// The turn ended on an error the agent's CLI reported, rather than on the
// agent stopping. `rateLimit` is set when that error was a usage limit, which
// runTurn turns into BLOCKED plus a requeue instead of FAILED.
export type TurnFailure = { message: string; rateLimit: RateLimitHit | null };

// How long to wait before replaying a rate-limited turn when nothing states a
// reset time we can read. Short on purpose: it is a guess, and the common case
// is a stated reset time rather than this.
export const RATE_LIMIT_DEFAULT_BACKOFF_MS = 15 * 60 * 1000;

// How far past a stated reset time to schedule the replay. Resuming on the exact
// second the window ends can be refused again by a server whose clock or
// accounting rounds the other way, and a one-second disagreement would block
// the request for a further window.
export const RATE_LIMIT_RESET_MARGIN_MS = 60 * 1000;

// How a turn ended.
export type TurnOutcome = {
  // Set when the turn ended on an error (see TurnFailure). Absent or null on a
  // turn that ended because the agent stopped, however it stopped.
  failure?: TurnFailure | null;
  // Set when the process went away rather than the turn ending on its own.
  exited?: boolean;
  code?: number | null;
  err?: string;
  // Set when the human ended this turn (interruptTurn); runTurn classifies
  // that as a deliberate end, not a failure or a turn that stopped short.
  interrupted?: boolean;
  // Human messages injected into this turn (injectMessage) whose delivery the
  // turn's end did not confirm: the process died, the turn ended on an error,
  // or the CLI refused the injection after the fact. runTurn re-enqueues each
  // as a `human_message` turn, so a message cannot be lost with the session
  // that was holding it.
  unreadInjections?: string[];
  // Claude Code only: the process was spawned to create a session that turned
  // out to exist on disk already (a failed earlier attempt made it). runTurn
  // respawns with --resume.
  sessionExists?: boolean;
};

export type TurnOptions = {
  onEvent: (ev: AgentEvent) => void;
  // Where the raw stream goes, verbatim, for the diagnostics readers; '' for
  // none. Per turn, because one process serves many turns.
  logFile: string;
  // Where the bytes of a picture the agent looked at go (attachments.ts's
  // storeActivityImage); without one the picture is not kept.
  saveImage?: ((data: string, mediaType: string) => string | null) | null;
  // The same picture for a CLI that reports the file it read rather than the
  // bytes it was shown (Codex's `imageView`): the container path in, the URL
  // the renderer loads the picture by out, null for one that cannot be read.
  // Asynchronous because getting those bytes means copying the file out of the
  // container (attachments.ts's storeActivityImageFile).
  saveImageFile?: ((containerPath: string) => Promise<string | null>) | null;
};

// One task's live agent process. ClaudeSession and CodexSession both have
// exactly this surface, and runTurn, sendMessage, endTurnSoon, killSession and
// stop() in orchestrator.ts are written against it.
export interface AgentSession {
  readonly proc: ChildProcess;
  readonly alive: boolean;
  // Whether this process established the conversation on disk, so a later
  // spawn must resume it rather than create it again.
  readonly sawOutput: boolean;
  // Is a turn currently awaiting its end (or the process's death)?
  readonly turnInFlight: boolean;
  // Hand the agent one turn's prompt and resolve when the turn ends or the
  // process dies first.
  runTurn(text: string, opts: TurnOptions): Promise<TurnOutcome>;
  // Write a human message into the turn that is already running. Answers
  // whether the write happened: false means the caller must fall back to a
  // queued `human_message` turn. `body` is the human's own text, kept so an
  // unconfirmed delivery can be re-enqueued; `prompt` is what the agent reads.
  injectMessage(prompt: string, body: string): boolean;
  // End the current turn after a grace period, without killing the process,
  // with a kill as the backstop. No-op unless a turn is in flight.
  scheduleTurnEnd(graceMs: number): void;
  // End the in-flight turn now because the human asked to, marking the
  // outcome `interrupted`; same kill backstop.
  interruptTurn(killAfterMs: number): void;
  kill(sig?: NodeJS.Signals): void;
}
