// Builds the prompt text handed to `claude -r/-p` for each turn reason.
// The agent's only way to change task state or reach the human is the MCP tools
// (design/mcp-contract.md); these prompts steer it toward that contract.

export function buildPrompt(reason, task, extra = {}) {
  const base = task.base_branch;
  const guardrails =
    `You are an autonomous coding agent in the git repo at /workspace/repo, ` +
    `already on branch task/${task.id}. Never commit to the base branch "${base}". ` +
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
        `3. When done, call submit_for_review with: summary, base_branch "${base}", ` +
        `head_commit (\`git rev-parse HEAD\`), commits (sha+subject list), reason "initial".`
      );
    case 'clarify_answers':
      return (
        guardrails +
        `\n\nThe human answered your questions:\n${extra.answers}\n\n` +
        `Continue: implement the request, commit, then call submit_for_review (reason "initial").`
      );
    case 'review_batch':
      return (
        guardrails +
        `\n\nThe human submitted review comments:\n${extra.comments}\n\n` +
        `For each comment, at your discretion: reply_to_comment, dispute_comment, or ` +
        `make a change and resolve_comment (with the fixing commit shas). You need not act ` +
        `on every comment. When done, call submit_for_review (reason "addressed_comments").`
      );
    case 'rebase':
      return (
        guardrails +
        `\n\nThe base branch has moved. Run \`git fetch origin\` and ` +
        `\`git rebase origin/${base}\`, resolve any conflicts, verify, then call ` +
        `submit_for_review (reason "rebased").`
      );
    default:
      throw new Error(`unknown turn reason: ${reason}`);
  }
}
