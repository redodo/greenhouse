// Builds the prompt text handed to `claude -r/-p` for each turn reason.
// The agent's only way to change task state or reach the human is the MCP tools
// (design/mcp-contract.md); these prompts steer it toward that contract.

export function buildPrompt(reason, task, extra = {}) {
  const base = task.base_branch;
  let hasContext = false;
  try {
    hasContext = JSON.parse(task.context_dirs || '[]').length > 0;
  } catch {
    hasContext = false;
  }
  const guardrails =
    `You are an autonomous coding agent in the git repo at /workspace/repo, ` +
    `already on branch task/${task.id}. Never commit to the base branch "${base}". ` +
    (hasContext
      ? `Additional read-only reference material is mounted under /context/ (ls it) — ` +
        `use it for context but you cannot modify it. `
      : '') +
    `Docker is available: a dockerd is running in this sandbox, so you can use ` +
    `\`docker\` and \`docker compose\` to build/run/test the project. ` +
    `You have network access (e.g. to fetch dependencies or documentation) — ` +
    `don't waste a turn probing for connectivity, just use it. ` +
    `Use report_progress for major steps. `;

  switch (reason) {
    case 'initial':
      return (
        guardrails +
        `\n\nFeature request:\n${task.request_text}\n\n` +
        `Do this:\n` +
        `1. If the request is ambiguous enough that proceeding risks the wrong result, ` +
        `call the ask_human MCP tool with specific questions and STOP.\n` +
        `2. Otherwise implement it with minimal, focused changes and commit on the task branch.\n` +
        `3. When done, call submit_for_review with: a **Markdown** \`summary\` that explains ` +
        `WHAT you changed and WHY (rationale, key decisions, notable trade-offs, anything the ` +
        `reviewer should know) — it must cover the ENTIRE change-set on the branch, and on any ` +
        `later re-submission still describe all the work, not just the latest changes; ` +
        `use headings/bullets/code as helpful; a short \`reply\` (1–3 sentences) addressed ` +
        `directly to the human — it is posted as your comment in the conversation; ` +
        `base_branch "${base}", ` +
        `head_commit (\`git rev-parse HEAD\`), commits (sha+subject list), reason "initial".`
      );
    case 'clarify_answers':
      return (
        guardrails +
        `\n\nThe human answered your questions:\n${extra.answers}\n\n` +
        `Continue: implement the request, commit, then call submit_for_review (reason "initial", ` +
        `with a Markdown summary and a short \`reply\` addressed to the human).`
      );
    case 'review_batch':
      return (
        guardrails +
        `\n\nThe human submitted review comments:\n${extra.comments}\n\n` +
        `For each comment, at your discretion: reply_to_comment, dispute_comment, or ` +
        `make a change and resolve_comment (with the fixing commit shas). You need not act ` +
        `on every comment. When done, call submit_for_review (reason "addressed_comments") ` +
        `including a short \`reply\` to the human summarizing how you handled their review. ` +
        `The summary describes the ENTIRE change-set on this branch — everything done since ` +
        `the base, not just this turn's changes. If you changed code, update it so it still ` +
        `covers all the work including the new changes; if you only replied to comments, ` +
        `re-send the previous summary unchanged.`
      );
    case 'rebase':
      return (
        guardrails +
        `\n\nThe base "${base}" has moved. Run \`git fetch origin\`, then ` +
        `\`git rebase ${base}\` (rebase your task branch onto the base), resolve any ` +
        `conflicts, verify the build/tests, then call submit_for_review (reason "rebased", ` +
        `with a short \`reply\` to the human).`
      );
    default:
      throw new Error(`unknown turn reason: ${reason}`);
  }
}
