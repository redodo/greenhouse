// Builds the prompt text handed to `claude -r/-p` for each turn reason. The
// agent's only way to change task state or reach the human is the MCP tools
// (design/mcp-contract.md); these prompts steer it toward that contract.
//
// The text itself lives in `orchestrator/prompts/`, rendered by nunjucks: one
// template per turn reason under `reasons/`, and the fragments those pull in
// under `subprompts/`. Everything below only works out the values a template
// asks for. Four bits of syntax are worth knowing before editing one:
//
//   {{ var }}                             a value passed in from here
//   {% include "subprompts/name.njk" %}   splice a subprompt in
//   {% if var %} … {% endif %}            include it only when the fact holds
//   {# … #}                               a note to whoever edits the template
//
// `trimBlocks`/`lstripBlocks` mean a tag on a line of its own leaves no blank
// line behind, so the file reads as the prompt reads: one paragraph per
// subprompt, blank lines where the agent sees blank lines, and text wrapped
// wherever it is wrapped there.

import nunjucks from 'nunjucks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SideQuestionRow, TaskRow } from './rows.ts';
import { AGENT_DISPLAY, AGENT_DISPLAY_SIZE, DESKTOP_BUS } from './agent-display.ts';
import { LIVE_VIEW_PID_FILE, LIVE_VIEW_RESTART_FILE } from './live-view.ts';

const TEMPLATE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts');

const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(TEMPLATE_DIR), {
  // Prompts are plain text: HTML escaping would mangle the Markdown and the
  // human's own words.
  autoescape: false,
  trimBlocks: true,
  lstripBlocks: true,
});

/** Render `prompts/reasons/<name>.njk` with `vars`. */
function renderPrompt(name: string, vars: Record<string, unknown> = {}) {
  return env.render(`reasons/${name}.njk`, vars).trim();
}

// Handed to a session (via `claude -r`) that exited cleanly without calling a
// terminal MCP tool. See prompts/reasons/nudge.njk and runTurn's classify loop.
export const NUDGE_PROMPT = renderPrompt('nudge');

// The side-question flavour of the same situation.
export const SIDE_QUESTION_NUDGE = renderPrompt('side_question_nudge');

// A human message written into a turn that is already running
// (AgentSession#injectMessage). Not a turn reason and not under `reasons/`:
// it is a second message inside someone else's turn, so it opens with none of
// the framing a turn's first prompt needs. The wording is vendor-neutral: both
// CLIs deliver it into the running turn (Claude Code at the next tool result,
// Codex via turn/steer), so the message only says it arrived mid-work.
export function buildInjectedMessage(body: string) {
  return env.render('injected_message.njk', { body }).trim();
}

// A side question is not a work request, so it skips the guardrails entirely —
// prompts/reasons/side_question.njk says why.
export function buildSideQuestionPrompt(
  { question, conversation }: {
    question: Partial<Pick<SideQuestionRow, 'id' | 'file' | 'start_line' | 'end_line' | 'snippet'>>;
    conversation: string;
  },
) {
  return renderPrompt('side_question', {
    location:
      question.start_line === question.end_line
        ? `${question.file}:${question.start_line}`
        : `${question.file}:${question.start_line}-${question.end_line}`,
    snippet: question.snippet,
    conversation,
    questionId: question.id,
  });
}

// The turn reasons that have a template of their own. Anything else is a bug in
// the caller, not a prompt we should improvise.
const REASONS = new Set(['initial', 'clarify_answers', 'review_batch', 'rebase', 'human_message']);

// Everything a turn's template needs that is not on the task row.
export type PromptExtra = {
  canFindRequests?: boolean;
  memoriesEnabled?: boolean;
  // Configuration → Agent settings → "Show the agent display": tell the agent
  // which display the human is watching.
  agentDisplay?: boolean;
  // "Give the agent a desktop": the display runs a GNOME session.
  agentDesktop?: boolean;
  // The project's live view (live-view.ts), when it has one: the human can run
  // this command in the agent's container at any time, and the agent restarts it.
  liveView?: { command: string; kind: 'wayland' | 'web' } | null;
  uiMode?: string;
  additionalPrompt?: string;
  answers?: unknown;
  comments?: string;
  // human_message: the message itself, and whether it ended the previous turn
  // (sendMessage with interrupt) rather than waiting for it to finish.
  body?: string;
  interrupted?: boolean;
  // Which CLI runs this task, for the two sentences whose wording is the CLI's
  // (workspace.njk names where it keeps its state; injected_message.njk names
  // how it delivered a mid-turn message).
  agent?: 'claude' | 'codex';
};

export function buildPrompt(
  reason: string,
  task: Partial<Pick<TaskRow, 'id' | 'base_branch' | 'tip' | 'title' | 'request_text' | 'context_dirs'>>,
  extra: PromptExtra = {},
) {
  if (!REASONS.has(reason)) throw new Error(`unknown turn reason: ${reason}`);
  let hasContext = false;
  try {
    hasContext = JSON.parse(task.context_dirs || '[]').length > 0;
  } catch {
    hasContext = false;
  }
  return renderPrompt(reason, {
    taskId: task.id,
    base: task.base_branch,
    // Set when the branch was forked from existing work rather than from the
    // base tip, which the agent has to be told before it assumes a clean slate.
    tip: task.tip,
    title: task.title,
    requestText: task.request_text,
    hasContext,
    canFindRequests: !!extra.canFindRequests,
    memoriesEnabled: !!extra.memoriesEnabled,
    // The display's name when the setting is on, and empty (so the subprompt is
    // left out) when it is off.
    agentDisplay: extra.agentDisplay ? AGENT_DISPLAY : '',
    agentDisplaySize: AGENT_DISPLAY_SIZE,
    agentDesktop: !!(extra.agentDisplay && extra.agentDesktop),
    desktopBus: DESKTOP_BUS,
    liveView: extra.liveView ?? null,
    liveViewPidFile: LIVE_VIEW_PID_FILE,
    liveViewRestartFile: LIVE_VIEW_RESTART_FILE,
    // The human's light/dark mode (Configuration → Fonts and theme,
    // `settings.mode`), read live per turn like the standing instructions. It's a
    // *nudge* about the artifacts a turn produces — screenshots, diagrams,
    // widgets — not a rule: the agent is told when to override it. Anything but
    // 'dark' means light, so an unset/garbled setting can't produce a third mode.
    uiMode: extra.uiMode === 'dark' ? 'dark' : 'light',
    standing: String(extra.additionalPrompt || '').trim(),
    answers: extra.answers,
    comments: extra.comments,
    body: extra.body,
    interrupted: !!extra.interrupted,
    agent: extra.agent === 'codex' ? 'codex' : 'claude',
    agentName: extra.agent === 'codex' ? 'Codex' : 'Claude Code',
  });
}
